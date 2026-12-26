//! Génération rapide de chaînes de chemins SVG et regroupement de segments PDF en ASCII pur
//! sans formatage `alloc::fmt` coûteux. Aligné sur `buildStrokePathData` (`src/03-geometry-shapes.js`)
//! et `buildPdfBytesForPages` (`src/08-input-lasso-pdf.js`).

use crate::hash::js_round_f64;
use crate::stroke_geom::prepare_smoothed_samples;

/// Formate un `f64` avec 2 décimales exactes (sans `-0.00`).
#[inline]
fn push_f2(buf: &mut Vec<u8>, v: f64) {
    if !v.is_finite() {
        buf.extend_from_slice(b"0.00");
        return;
    }
    let scaled = (v.abs() * 100.0 + 0.5).floor() as i64;
    if scaled == 0 {
        buf.extend_from_slice(b"0.00");
        return;
    }
    if v < 0.0 {
        buf.push(b'-');
    }
    let whole = scaled / 100;
    let frac = (scaled % 100) as u8;
    if whole == 0 {
        buf.push(b'0');
    } else {
        let mut tmp = [0u8; 20];
        let mut pos = 20;
        let mut w = whole;
        while w > 0 {
            pos -= 1;
            tmp[pos] = b'0' + (w % 10) as u8;
            w /= 10;
        }
        buf.extend_from_slice(&tmp[pos..]);
    }
    buf.push(b'.');
    buf.push(b'0' + (frac / 10));
    buf.push(b'0' + (frac % 10));
}

/// Port exact de `buildStrokePathData` (`src/03-geometry-shapes.js:609-650`).
#[allow(clippy::too_many_arguments)]
pub fn build_stroke_svg_path_data(
    raw_flat: &[f64],
    size: f64,
    smoothing: f64,
    thinning: f64,
    live_stabilized: bool,
    is_hl: bool,
    is_ballpoint: bool,
    tip_sharpness: f64,
) -> Vec<u8> {
    let samples = prepare_smoothed_samples(
        raw_flat,
        size,
        smoothing,
        thinning,
        live_stabilized,
        is_hl,
        is_ballpoint,
        tip_sharpness,
    );
    let n = samples.len() / 3;
    if n == 0 {
        return Vec::new();
    }
    let mut buf = Vec::with_capacity(n * 140);
    for i in 0..n {
        if i > 0 {
            buf.push(b' ');
        }
        let b1 = i * 3;
        let x1 = samples[b1];
        let y1 = samples[b1 + 1];
        let r1 = samples[b1 + 2];

        buf.extend_from_slice(b"M ");
        push_f2(&mut buf, x1 + r1);
        buf.push(b' ');
        push_f2(&mut buf, y1);
        buf.extend_from_slice(b" A ");
        push_f2(&mut buf, r1);
        buf.push(b' ');
        push_f2(&mut buf, r1);
        buf.extend_from_slice(b" 0 1 0 ");
        push_f2(&mut buf, x1 - r1);
        buf.push(b' ');
        push_f2(&mut buf, y1);
        buf.extend_from_slice(b" A ");
        push_f2(&mut buf, r1);
        buf.push(b' ');
        push_f2(&mut buf, r1);
        buf.extend_from_slice(b" 0 1 0 ");
        push_f2(&mut buf, x1 + r1);
        buf.push(b' ');
        push_f2(&mut buf, y1);
        buf.extend_from_slice(b" Z");

        if i + 1 < n {
            let b2 = b1 + 3;
            let x2 = samples[b2];
            let y2 = samples[b2 + 1];
            let r2 = samples[b2 + 2];
            let dx = x2 - x1;
            let dy = y2 - y1;
            let d = dx.hypot(dy);
            if d > 1e-3 {
                let ux = dx / d;
                let uy = dy / d;
                let px = uy;
                let py = -ux;
                let mut nlx = px;
                let mut nly = py;
                let mut nrx = -px;
                let mut nry = -py;
                if (r1 - r2).abs() < d * 0.96 {
                    let sin_a = (r1 - r2) / d;
                    let cos_a = (1.0 - sin_a * sin_a).max(0.0).sqrt();
                    nlx = ux * sin_a + px * cos_a;
                    nly = uy * sin_a + py * cos_a;
                    nrx = ux * sin_a - px * cos_a;
                    nry = uy * sin_a - py * cos_a;
                }
                let ax = x1 + r1 * nlx;
                let ay = y1 + r1 * nly;
                let bx = x2 + r2 * nlx;
                let by = y2 + r2 * nly;
                let cx = x2 + r2 * nrx;
                let cy = y2 + r2 * nry;
                let ex = x1 + r1 * nrx;
                let ey = y1 + r1 * nry;
                let cross = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
                buf.extend_from_slice(b" M ");
                push_f2(&mut buf, ax);
                buf.push(b' ');
                push_f2(&mut buf, ay);
                if cross >= 0.0 {
                    buf.extend_from_slice(b" L ");
                    push_f2(&mut buf, bx);
                    buf.push(b' ');
                    push_f2(&mut buf, by);
                    buf.extend_from_slice(b" L ");
                    push_f2(&mut buf, cx);
                    buf.push(b' ');
                    push_f2(&mut buf, cy);
                    buf.extend_from_slice(b" L ");
                    push_f2(&mut buf, ex);
                    buf.push(b' ');
                    push_f2(&mut buf, ey);
                } else {
                    buf.extend_from_slice(b" L ");
                    push_f2(&mut buf, ex);
                    buf.push(b' ');
                    push_f2(&mut buf, ey);
                    buf.extend_from_slice(b" L ");
                    push_f2(&mut buf, cx);
                    buf.push(b' ');
                    push_f2(&mut buf, cy);
                    buf.extend_from_slice(b" L ");
                    push_f2(&mut buf, bx);
                    buf.push(b' ');
                    push_f2(&mut buf, by);
                }
                buf.extend_from_slice(b" Z");
            }
        }
    }
    buf
}

/// Port exact du regroupement de chemins PDF dans `buildPdfBytesForPages`
/// (`src/08-input-lasso-pdf.js:5012-5070`).
/// `pts_flat` : `[x, y, pressure, ...]`.
/// Retourne `(ascii_bytes, meta_f64)` avec `meta_f64 = [run_count, (width, offset, len)*]`.
pub fn group_pdf_stroke_runs(
    pts_flat: &[f64],
    base_size: f64,
    scale_x: f64,
    scale_y: f64,
    scale_len: f64,
    is_dynamic: bool,
) -> (Vec<u8>, Vec<f64>) {
    let n = pts_flat.len() / 3;
    if n < 2 {
        return (Vec::new(), vec![0.0]);
    }
    let mut bytes = Vec::with_capacity(n * 18);
    let mut meta = Vec::with_capacity(16);
    meta.push(0.0);

    if !is_dynamic {
        let thickness = (base_size * 0.78 * scale_len).max(0.65);
        bytes.extend_from_slice(b"M ");
        push_f2(&mut bytes, pts_flat[0] * scale_x);
        bytes.push(b' ');
        push_f2(&mut bytes, pts_flat[1] * scale_y);
        let mut last_x = pts_flat[0];
        let mut last_y = pts_flat[1];
        for i in 1..n {
            let px = pts_flat[i * 3];
            let py = pts_flat[i * 3 + 1];
            if i < n - 1 && (px - last_x).hypot(py - last_y) < 1.5 {
                continue;
            }
            bytes.extend_from_slice(b" L ");
            push_f2(&mut bytes, px * scale_x);
            bytes.push(b' ');
            push_f2(&mut bytes, py * scale_y);
            last_x = px;
            last_y = py;
        }
        meta[0] = 1.0;
        meta.push(thickness);
        meta.push(0.0);
        meta.push(bytes.len() as f64);
        return (bytes, meta);
    }

    let mut run_start: usize = 0;
    let mut has_run = false;
    let mut run_width: f64 = -1.0;
    let mut run_count: usize = 0;
    let mut prev_x = pts_flat[0];
    let mut prev_y = pts_flat[1];
    let mut prev_p = pts_flat[2];

    for i in 1..n {
        let px = pts_flat[i * 3];
        let py = pts_flat[i * 3 + 1];
        let pp = pts_flat[i * 3 + 2];
        if i < n - 1 && (px - prev_x).hypot(py - prev_y) < 1.8 {
            continue;
        }
        let avg_p = (prev_p + pp) * 0.5;
        let width_factor = 0.36 + avg_p * 0.88;
        let seg_w = js_round_f64((base_size * width_factor * scale_len).max(0.65) * 4.0) / 4.0;
        if !has_run {
            has_run = true;
            run_start = bytes.len();
            run_width = seg_w;
            bytes.extend_from_slice(b"M ");
            push_f2(&mut bytes, prev_x * scale_x);
            bytes.push(b' ');
            push_f2(&mut bytes, prev_y * scale_y);
            bytes.extend_from_slice(b" L ");
            push_f2(&mut bytes, px * scale_x);
            bytes.push(b' ');
            push_f2(&mut bytes, py * scale_y);
        } else if (seg_w - run_width).abs() <= 0.35 {
            bytes.extend_from_slice(b" L ");
            push_f2(&mut bytes, px * scale_x);
            bytes.push(b' ');
            push_f2(&mut bytes, py * scale_y);
        } else {
            meta.push(run_width);
            meta.push(run_start as f64);
            meta.push((bytes.len() - run_start) as f64);
            run_count += 1;
            run_start = bytes.len();
            run_width = seg_w;
            bytes.extend_from_slice(b"M ");
            push_f2(&mut bytes, prev_x * scale_x);
            bytes.push(b' ');
            push_f2(&mut bytes, prev_y * scale_y);
            bytes.extend_from_slice(b" L ");
            push_f2(&mut bytes, px * scale_x);
            bytes.push(b' ');
            push_f2(&mut bytes, py * scale_y);
        }
        prev_x = px;
        prev_y = py;
        prev_p = pp;
    }

    if has_run {
        meta.push(run_width);
        meta.push(run_start as f64);
        meta.push((bytes.len() - run_start) as f64);
        run_count += 1;
    }
    meta[0] = run_count as f64;
    (bytes, meta)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn push_f2_avoids_negative_zero() {
        let mut b = Vec::new();
        push_f2(&mut b, -0.001);
        assert_eq!(&b, b"0.00");
        b.clear();
        push_f2(&mut b, -12.346);
        assert_eq!(&b, b"-12.35");
        b.clear();
        push_f2(&mut b, 0.05);
        assert_eq!(&b, b"0.05");
    }

    #[test]
    fn pdf_runs_group_uniform_and_dynamic() {
        let uni_pts = [0.0, 0.0, 0.5, 0.5, 0.5, 0.5, 20.0, 0.0, 0.5];
        let (bytes, meta) = group_pdf_stroke_runs(&uni_pts, 4.0, 1.0, 1.0, 1.0, false);
        assert_eq!(meta[0] as usize, 1);
        assert_eq!(std::str::from_utf8(&bytes).unwrap(), "M 0.00 0.00 L 20.00 0.00");

        let dyn_pts = [
            0.0, 0.0, 0.1, 10.0, 0.0, 0.1, 20.0, 0.0, 0.9, 30.0, 0.0, 0.9,
        ];
        let (dbytes, dmeta) = group_pdf_stroke_runs(&dyn_pts, 5.0, 1.0, 1.0, 1.0, true);
        let rc = dmeta[0] as usize;
        assert!(rc >= 2);
        let s0 = dmeta[2] as usize;
        let l0 = dmeta[3] as usize;
        assert!(std::str::from_utf8(&dbytes[s0..s0 + l0]).unwrap().starts_with("M "));
    }
}
