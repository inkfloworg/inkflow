//! Estimateurs géométriques pour Hold-to-Shape : distance de Chamfer bidirectionnelle,
//! erreur RMS d'un polygone, rééchantillonnage uniforme et ajustement cubique de Bézier.
//! Aligné sur `src/03-geometry-shapes.js`.

#[inline]
fn point_to_segment_dist(px: f64, py: f64, ax: f64, ay: f64, bx: f64, by: f64) -> f64 {
    let dx = bx - ax;
    let dy = by - ay;
    let len_sq = dx * dx + dy * dy;
    if len_sq < 1e-6 {
        return (px - ax).hypot(py - ay);
    }
    let t = (((px - ax) * dx + (py - ay) * dy) / len_sq).clamp(0.0, 1.0);
    (px - (ax + t * dx)).hypot(py - (ay + t * dy))
}

/// Port exact de `computeBidirectionalChamferError` (`src/03-geometry-shapes.js:834-859`).
pub fn bidirectional_chamfer_error(a_flat: &[f64], b_flat: &[f64], diag: f64) -> f64 {
    let na = a_flat.len() / 2;
    let nb = b_flat.len() / 2;
    if na == 0 || nb == 0 {
        return f64::INFINITY;
    }
    let mut sum_a = 0.0;
    for i in 0..na {
        let px = a_flat[i * 2];
        let py = a_flat[i * 2 + 1];
        let mut best = f64::INFINITY;
        for j in 0..nb {
            let dx = px - b_flat[j * 2];
            let dy = py - b_flat[j * 2 + 1];
            let d_sq = dx * dx + dy * dy;
            if d_sq < best {
                best = d_sq;
            }
        }
        sum_a += best.sqrt();
    }
    let mut sum_b = 0.0;
    for j in 0..nb {
        let qx = b_flat[j * 2];
        let qy = b_flat[j * 2 + 1];
        let mut best = f64::INFINITY;
        for i in 0..na {
            let dx = a_flat[i * 2] - qx;
            let dy = a_flat[i * 2 + 1] - qy;
            let d_sq = dx * dx + dy * dy;
            if d_sq < best {
                best = d_sq;
            }
        }
        sum_b += best.sqrt();
    }
    ((sum_a / na as f64) + (sum_b / nb as f64)) * 0.5 / diag.max(1.0)
}

/// Port exact de `computePolygonRmsError` (`src/03-geometry-shapes.js:760-772`).
pub fn polygon_rms_error(samples_flat: &[f64], verts_flat: &[f64], diag: f64) -> f64 {
    let ns = samples_flat.len() / 2;
    let nv = verts_flat.len() / 2;
    if ns == 0 || nv == 0 {
        return f64::INFINITY;
    }
    let mut sum_sq = 0.0;
    for i in 0..ns {
        let px = samples_flat[i * 2];
        let py = samples_flat[i * 2 + 1];
        let mut best = f64::INFINITY;
        for j in 0..nv {
            let j_next = (j + 1) % nv;
            let d = point_to_segment_dist(
                px,
                py,
                verts_flat[j * 2],
                verts_flat[j * 2 + 1],
                verts_flat[j_next * 2],
                verts_flat[j_next * 2 + 1],
            );
            if d < best {
                best = d;
            }
        }
        sum_sq += best * best;
    }
    (sum_sq / ns as f64).sqrt() / diag.max(1.0)
}

/// Port exact de `resamplePolyline` (`src/03-geometry-shapes.js:656-682`).
pub fn resample_polyline(pts_flat: &[f64], count: usize) -> Vec<f64> {
    let n = pts_flat.len() / 2;
    if n == 0 || count == 0 {
        return Vec::new();
    }
    if n == 1 {
        return vec![pts_flat[0], pts_flat[1]];
    }
    let mut cum_len = Vec::with_capacity(n);
    cum_len.push(0.0);
    let mut total = 0.0;
    for i in 1..n {
        total += (pts_flat[i * 2] - pts_flat[(i - 1) * 2])
            .hypot(pts_flat[i * 2 + 1] - pts_flat[(i - 1) * 2 + 1]);
        cum_len.push(total);
    }
    if total < 1.0 {
        return vec![pts_flat[0], pts_flat[1]];
    }
    let mut out = Vec::with_capacity(count * 2);
    out.push(pts_flat[0]);
    out.push(pts_flat[1]);
    let mut seg_idx = 0usize;
    let denom_count = (count - 1).max(1) as f64;
    for k in 1..(count.saturating_sub(1)) {
        let target = (k as f64 / denom_count) * total;
        while seg_idx < cum_len.len() - 2 && cum_len[seg_idx + 1] < target {
            seg_idx += 1;
        }
        let seg_start = cum_len[seg_idx];
        let seg_end = cum_len[seg_idx + 1];
        let denom = (seg_end - seg_start).max(1e-6);
        let t = (target - seg_start) / denom;
        let ax = pts_flat[seg_idx * 2];
        let ay = pts_flat[seg_idx * 2 + 1];
        let bx = pts_flat[(seg_idx + 1) * 2];
        let by = pts_flat[(seg_idx + 1) * 2 + 1];
        out.push(ax + (bx - ax) * t);
        out.push(ay + (by - ay) * t);
    }
    if count >= 2 {
        out.push(pts_flat[(n - 1) * 2]);
        out.push(pts_flat[(n - 1) * 2 + 1]);
    }
    out
}

/// Port exact de `fitSmoothCubicCurve` (`src/03-geometry-shapes.js:862-925`).
/// Retourne `[p0x, p0y, c1x, c1y, c2x, c2y, p3x, p3y]`.
pub fn fit_cubic_bezier(pts_flat: &[f64], diag: f64) -> [f64; 8] {
    let n = pts_flat.len() / 2;
    if n == 0 {
        return [0.0; 8];
    }
    let p0x = pts_flat[0];
    let p0y = pts_flat[1];
    let p3x = pts_flat[(n - 1) * 2];
    let p3y = pts_flat[(n - 1) * 2 + 1];
    if n < 4 {
        return [
            p0x,
            p0y,
            p0x + (p3x - p0x) / 3.0,
            p0y + (p3y - p0y) / 3.0,
            p0x + (p3x - p0x) * 2.0 / 3.0,
            p0y + (p3y - p0y) * 2.0 / 3.0,
            p3x,
            p3y,
        ];
    }
    let mut cum = Vec::with_capacity(n);
    cum.push(0.0);
    for i in 1..n {
        let step = (pts_flat[i * 2] - pts_flat[(i - 1) * 2])
            .hypot(pts_flat[i * 2 + 1] - pts_flat[(i - 1) * 2 + 1]);
        cum.push(cum[i - 1] + step);
    }
    let total = cum[n - 1].max(1e-5);
    let mut a11 = 1e-4;
    let mut a12 = 0.0;
    let mut a22 = 1e-4;
    let mut r1x = 0.0;
    let mut r1y = 0.0;
    let mut r2x = 0.0;
    let mut r2y = 0.0;
    for i in 0..n {
        let t = cum[i] / total;
        let mt = 1.0 - t;
        let b0 = mt * mt * mt;
        let b1 = 3.0 * mt * mt * t;
        let b2 = 3.0 * mt * t * t;
        let b3 = t * t * t;
        a11 += b1 * b1;
        a12 += b1 * b2;
        a22 += b2 * b2;
        let rx = pts_flat[i * 2] - b0 * p0x - b3 * p3x;
        let ry = pts_flat[i * 2 + 1] - b0 * p0y - b3 * p3y;
        r1x += b1 * rx;
        r1y += b1 * ry;
        r2x += b2 * rx;
        r2y += b2 * ry;
    }
    let det = a11 * a22 - a12 * a12;
    let (c1x, c1y, c2x, c2y) = if det.abs() < 1e-6 {
        let mid_idx = n / 2;
        let mx = pts_flat[mid_idx * 2];
        let my = pts_flat[mid_idx * 2 + 1];
        (
            p0x + (mx - p0x) * 0.9,
            p0y + (my - p0y) * 0.9,
            p3x + (mx - p3x) * 0.9,
            p3y + (my - p3y) * 0.9,
        )
    } else {
        (
            (a22 * r1x - a12 * r2x) / det,
            (a22 * r1y - a12 * r2y) / det,
            (a11 * r2x - a12 * r1x) / det,
            (a11 * r2y - a12 * r1y) / det,
        )
    };
    let max_arm = (diag * 1.45).max(40.0);
    let clamp_pt = |ax: f64, ay: f64, cx: f64, cy: f64| -> (f64, f64) {
        let d = (cx - ax).hypot(cy - ay);
        if d > max_arm {
            let sc = max_arm / d;
            (ax + (cx - ax) * sc, ay + (cy - ay) * sc)
        } else {
            (cx, cy)
        }
    };
    let (fc1x, fc1y) = clamp_pt(p0x, p0y, c1x, c1y);
    let (fc2x, fc2y) = clamp_pt(p3x, p3y, c2x, c2y);
    [p0x, p0y, fc1x, fc1y, fc2x, fc2y, p3x, p3y]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chamfer_and_rms_zero_on_identical_shape() {
        let sq = [0.0, 0.0, 100.0, 0.0, 100.0, 100.0, 0.0, 100.0];
        assert!(bidirectional_chamfer_error(&sq, &sq, 141.4) < 1e-12);
        assert!(polygon_rms_error(&sq, &sq, 141.4) < 1e-12);
    }

    #[test]
    fn resample_and_cubic_fit_endpoints_exact() {
        let mut pts = Vec::new();
        for i in 0..20 {
            let x = i as f64 * 5.0;
            pts.push(x);
            pts.push((i as f64 * 0.2).sin() * 20.0);
        }
        let res = resample_polyline(&pts, 48);
        assert_eq!(res.len(), 96);
        assert_eq!((res[0], res[1]), (pts[0], pts[1]));
        let fit = fit_cubic_bezier(&pts, 120.0);
        assert_eq!((fit[0], fit[1]), (pts[0], pts[1]));
        assert_eq!((fit[6], fit[7]), (pts[38], pts[39]));
    }
}
