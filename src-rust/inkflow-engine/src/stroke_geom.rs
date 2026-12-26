//! Géométrie de traits vectoriels (filtres One-Euro, Catmull-Rom, profil de rayon,
//! rubans de quadrilatères coniques et simplification Douglas-Peucker itérative).
//! Aligné sur `src/03-geometry-shapes.js`.

#[inline]
fn get_stroke_radius(size: f64, thinning: f64, pressure: f64) -> f64 {
    size * (0.5 - thinning * (0.5 - pressure))
}

#[inline]
fn catmull_rom_value(p0: f64, p1: f64, p2: f64, p3: f64, t: f64) -> f64 {
    let t2 = t * t;
    let t3 = t2 * t;
    0.5 * (2.0 * p1
        + (-p0 + p2) * t
        + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2
        + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3)
}

#[derive(Clone, Copy)]
struct OneEuroState {
    initialized: bool,
    min_cutoff: f64,
    beta: f64,
    d_cutoff: f64,
    x_prev: f64,
    dx_prev: f64,
    t_prev: f64,
}

impl OneEuroState {
    fn new(min_cutoff: f64, beta: f64) -> Self {
        Self {
            initialized: false,
            min_cutoff,
            beta,
            d_cutoff: 1.0,
            x_prev: 0.0,
            dx_prev: 0.0,
            t_prev: 0.0,
        }
    }

    #[inline]
    fn step(&mut self, val: f64, t_sec: f64) -> f64 {
        if !self.initialized {
            self.initialized = true;
            self.x_prev = val;
            self.dx_prev = 0.0;
            self.t_prev = t_sec;
            return val;
        }
        let raw_dt = t_sec - self.t_prev;
        let dt = if raw_dt > 0.0005 {
            raw_dt.min(0.05)
        } else {
            0.004
        };
        self.t_prev = if raw_dt > 0.0005 {
            t_sec
        } else {
            self.t_prev + dt
        };
        let r_d = 6.283_185_307_179_586 * self.d_cutoff * dt;
        let alpha_d = r_d / (r_d + 1.0);
        let dx = (val - self.x_prev) / dt;
        let dx_hat = dx * alpha_d + self.dx_prev * (1.0 - alpha_d);
        self.dx_prev = dx_hat;
        let fc = self.min_cutoff + self.beta * dx_hat.abs();
        let r = 6.283_185_307_179_586 * fc * dt;
        let alpha = r / (r + 1.0);
        let x_hat = alpha * val + (1.0 - alpha) * self.x_prev;
        self.x_prev = x_hat;
        x_hat
    }
}

#[derive(Clone, Copy)]
struct RawPt {
    x: f64,
    y: f64,
    p: f64,
    t: f64,
}

#[derive(Clone, Copy)]
struct DensePt {
    x: f64,
    y: f64,
    p: f64,
    dist: f64,
    running_length: f64,
}

/// Port exact de `prepareSmoothedSamples` (`src/03-geometry-shapes.js:317-471`).
/// `raw_flat` contient `[x, y, pressure, t]` par point.
/// Retourne `[x0, y0, r0, x1, y1, r1, ...]`.
#[allow(clippy::too_many_arguments)]
pub fn prepare_smoothed_samples(
    raw_flat: &[f64],
    size: f64,
    smoothing: f64,
    thinning: f64,
    live_stabilized: bool,
    is_hl: bool,
    is_ballpoint: bool,
    tip_sharpness: f64,
) -> Vec<f64> {
    let raw_count = raw_flat.len() / 4;
    if raw_count == 0 {
        return Vec::new();
    }
    let size = size.max(1.0);
    let smoothing = smoothing.clamp(0.0, 1.0);

    // 1. Décimation (< 1.15 px)
    let mut filtered = Vec::with_capacity(raw_count);
    let min_filter_dist = 1.15;
    for i in 0..raw_count {
        let base = i * 4;
        let x = raw_flat[base];
        let y = raw_flat[base + 1];
        if !x.is_finite() || !y.is_finite() {
            continue;
        }
        let raw_p = raw_flat[base + 2];
        let p = if raw_p.is_finite() {
            raw_p.clamp(0.05, 1.0)
        } else {
            0.5
        };
        let raw_t = raw_flat[base + 3];
        let t = if raw_t.is_finite() {
            raw_t
        } else {
            (i * 4) as f64
        };
        if let Some(last) = filtered.last() {
            let last: &RawPt = last;
            let d = (x - last.x).hypot(y - last.y);
            if d >= min_filter_dist || i == raw_count - 1 {
                filtered.push(RawPt { x, y, p, t });
            }
        } else {
            filtered.push(RawPt { x, y, p, t });
        }
    }

    if filtered.is_empty() {
        return Vec::new();
    }
    if filtered.len() == 1 {
        let r = if thinning != 0.0 {
            get_stroke_radius(size, thinning, filtered[0].p)
        } else {
            size * 0.5
        }
        .max(0.45);
        return vec![filtered[0].x, filtered[0].y, r];
    }

    // 2. Filtre adaptatif One-Euro + amortissement d'angles vifs
    let mut pts = filtered;
    if !live_stabilized && smoothing > 0.12 && pts.len() >= 4 {
        let min_cutoff = (4.4 - smoothing * 3.3).max(0.85);
        let beta = 0.016 + (1.0 - smoothing) * 0.045;
        let mut fx_state = OneEuroState::new(min_cutoff, beta);
        let mut fy_state = OneEuroState::new(min_cutoff, beta);
        let w_base = (smoothing * 0.22).min(0.22);
        let mut next_pts = Vec::with_capacity(pts.len());
        next_pts.push(pts[0]);
        fx_state.step(pts[0].x, pts[0].t * 0.001);
        fy_state.step(pts[0].y, pts[0].t * 0.001);

        for i in 1..(pts.len() - 1) {
            let a = pts[i - 1];
            let b = pts[i];
            let c = pts[i + 1];
            let t_sec = (if b.t != 0.0 { b.t } else { (i * 4) as f64 }) * 0.001;
            let euro_x = fx_state.step(b.x, t_sec);
            let euro_y = fy_state.step(b.y, t_sec);

            let ux = b.x - a.x;
            let uy = b.y - a.y;
            let vx = c.x - b.x;
            let vy = c.y - b.y;
            let lu = ux.hypot(uy);
            let lv = vx.hypot(vy);
            let mut turn_damp = 1.0;
            if lu > 0.3 && lv > 0.3 {
                let cos_theta = (ux * vx + uy * vy) / (lu * lv);
                if cos_theta < -0.766_044 {
                    turn_damp = (((cos_theta + 1.0) / -0.233_956) * 0.25 + 0.95).clamp(0.70, 0.95);
                }
            }
            let w = w_base * turn_damp;
            let sym_x = b.x * (1.0 - 2.0 * w) + (a.x + c.x) * w;
            let sym_y = b.y * (1.0 - 2.0 * w) + (a.y + c.y) * w;
            let blend_euro = (smoothing * 0.35).min(0.35) * turn_damp;
            let p_damp = if turn_damp < 1.0 {
                0.85 + 0.15 * turn_damp
            } else {
                1.0
            };
            next_pts.push(RawPt {
                x: sym_x * (1.0 - blend_euro) + euro_x * blend_euro,
                y: sym_y * (1.0 - blend_euro) + euro_y * blend_euro,
                p: (b.p * 0.52 + (a.p + c.p) * 0.24) * p_damp,
                t: b.t,
            });
        }
        next_pts.push(pts[pts.len() - 1]);
        pts = next_pts;
    }

    // 3. Subdivision Catmull-Rom fluide
    let mut dense = Vec::with_capacity(pts.len() * 2);
    dense.push(DensePt {
        x: pts[0].x,
        y: pts[0].y,
        p: pts[0].p,
        dist: 0.0,
        running_length: 0.0,
    });
    let mut running_length = 0.0;
    let max_step = (size * 0.65).clamp(2.2, 5.5);
    let n_pts = pts.len();

    for i in 0..(n_pts - 1) {
        let p0 = pts[i.saturating_sub(1)];
        let p1 = pts[i];
        let p2 = pts[i + 1];
        let p3 = pts[(i + 2).min(n_pts - 1)];

        let seg_dist = (p2.x - p1.x).hypot(p2.y - p1.y);
        let mut is_sharp_curve = false;
        if i > 0 && i < n_pts - 2 {
            let v1x = p1.x - p0.x;
            let v1y = p1.y - p0.y;
            let v2x = p2.x - p1.x;
            let v2y = p2.y - p1.y;
            let l1 = v1x.hypot(v1y);
            let l2 = v2x.hypot(v2y);
            if l1 > 0.4 && l2 > 0.4 && (v1x * v2x + v1y * v2y) / (l1 * l2) < 0.90 {
                is_sharp_curve = true;
            }
        }

        let sub_steps = if seg_dist > max_step || is_sharp_curve {
            ((seg_dist / max_step).ceil() as usize).clamp(2, 5)
        } else {
            1
        };

        for s in 1..=sub_steps {
            let t = s as f64 / sub_steps as f64;
            let cx = if s == sub_steps {
                p2.x
            } else {
                catmull_rom_value(p0.x, p1.x, p2.x, p3.x, t)
            };
            let cy = if s == sub_steps {
                p2.y
            } else {
                catmull_rom_value(p0.y, p1.y, p2.y, p3.y, t)
            };
            let cp = p1.p + (p2.p - p1.p) * t;
            let prev = dense[dense.len() - 1];
            let d = (cx - prev.x).hypot(cy - prev.y);
            if d < 0.45 && !(i == n_pts - 2 && s == sub_steps) {
                continue;
            }
            running_length += d;
            dense.push(DensePt {
                x: cx,
                y: cy,
                p: cp,
                dist: d,
                running_length,
            });
        }
    }

    // 4. Profil de rayon avec effilage aux extrémités
    let total_length = running_length;
    let taper_scale = if is_ballpoint {
        0.25
    } else {
        0.35 + tip_sharpness * 0.75
    };
    let taper_start = if is_hl || total_length < size * 2.8 {
        0.0
    } else {
        (size * 0.45 * taper_scale).min(6.0)
    };
    let taper_end = if is_hl || total_length < size * 2.8 {
        0.0
    } else {
        (size * 0.60 * taper_scale).min(8.0)
    };

    let mut prev_r = if thinning != 0.0 {
        get_stroke_radius(size, thinning, dense[0].p)
    } else {
        size * 0.5
    };

    let mut out = Vec::with_capacity(dense.len() * 3);
    for (i, pt) in dense.iter().enumerate() {
        let raw_r = if thinning != 0.0 {
            get_stroke_radius(size, thinning, pt.p)
        } else {
            size * 0.5
        };
        let mut r = if i == 0 {
            raw_r
        } else {
            prev_r * 0.4 + raw_r * 0.6
        };
        if taper_start > 0.0 && pt.running_length < taper_start {
            r *= (pt.running_length / taper_start).max(0.45);
        }
        if taper_end > 0.0 && total_length - pt.running_length < taper_end {
            r *= ((total_length - pt.running_length) / taper_end).max(0.40);
        }
        r = r.max(0.45);
        if i > 0 && pt.dist > 0.0 {
            let max_delta_r = (pt.dist * 0.45).max(0.18);
            let diff = r - prev_r;
            if diff.abs() > max_delta_r {
                let sign = if diff > 0.0 { 1.0 } else { -1.0 };
                r = prev_r + sign * max_delta_r;
            }
        }
        prev_r = r;
        out.push(pt.x);
        out.push(pt.y);
        out.push(r);
    }
    out
}

/// Port exact de `addSegmentQuadToPath2D` (`src/03-geometry-shapes.js:473-514`).
/// `samples_flat` contient `[x, y, r]` par échantillon.
/// Émet 8 `f64` par segment valide : `[ax, ay, bx, by, cx, cy, ex, ey]` (enroulement horaire `cross >= 0`).
pub fn compute_ribbon_quads(samples_flat: &[f64]) -> Vec<f64> {
    let n = samples_flat.len() / 3;
    if n < 2 {
        return Vec::new();
    }
    let mut quads = Vec::with_capacity((n - 1) * 8);
    for i in 0..(n - 1) {
        let b1 = i * 3;
        let b2 = b1 + 3;
        let x1 = samples_flat[b1];
        let y1 = samples_flat[b1 + 1];
        let r1 = samples_flat[b1 + 2];
        let x2 = samples_flat[b2];
        let y2 = samples_flat[b2 + 1];
        let r2 = samples_flat[b2 + 2];

        let dx = x2 - x1;
        let dy = y2 - y1;
        let d = dx.hypot(dy);
        if d <= 1e-3 {
            continue;
        }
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
        if cross >= 0.0 {
            quads.extend_from_slice(&[ax, ay, bx, by, cx, cy, ex, ey]);
        } else {
            quads.extend_from_slice(&[ax, ay, ex, ey, cx, cy, bx, by]);
        }
    }
    quads
}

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

/// Simplification Douglas-Peucker itérative sur une polyligne plate `[x0, y0, ...]`.
/// Retourne les indices triés des sommets conservés (aligné sur `rdpSimplify`, `src/03-geometry-shapes.js:699-717`).
pub fn rdp_simplify_indices(pts_flat: &[f64], eps: f64) -> Vec<u32> {
    let n = pts_flat.len() / 2;
    if n == 0 {
        return Vec::new();
    }
    if n <= 2 {
        return (0..n as u32).collect();
    }
    let mut keep = vec![0u8; n];
    keep[0] = 1;
    keep[n - 1] = 1;
    let mut stack: Vec<(usize, usize)> = Vec::with_capacity(64);
    stack.push((0, n - 1));
    while let Some((lo, hi)) = stack.pop() {
        if hi <= lo + 1 {
            continue;
        }
        let ax = pts_flat[lo * 2];
        let ay = pts_flat[lo * 2 + 1];
        let bx = pts_flat[hi * 2];
        let by = pts_flat[hi * 2 + 1];
        let mut max_dist = 0.0;
        let mut max_idx = lo;
        for i in (lo + 1)..hi {
            let d = point_to_segment_dist(pts_flat[i * 2], pts_flat[i * 2 + 1], ax, ay, bx, by);
            if d > max_dist {
                max_dist = d;
                max_idx = i;
            }
        }
        if max_dist > eps {
            keep[max_idx] = 1;
            stack.push((max_idx, hi));
            stack.push((lo, max_idx));
        }
    }
    let mut out = Vec::new();
    for (i, &k) in keep.iter().enumerate() {
        if k != 0 {
            out.push(i as u32);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn smoothed_samples_single_and_two_points() {
        let one = prepare_smoothed_samples(&[10.0, 20.0, 0.5, 0.0], 6.0, 0.65, 0.5, false, false, false, 0.5);
        assert_eq!(one.len(), 3);
        assert_eq!((one[0], one[1], one[2]), (10.0, 20.0, 3.0));

        let two = prepare_smoothed_samples(
            &[0.0, 0.0, 0.5, 0.0, 20.0, 0.0, 0.8, 16.0],
            6.0,
            0.65,
            0.5,
            false,
            false,
            false,
            0.5,
        );
        assert!(two.len() >= 6 && two.len() % 3 == 0);
        let quads = compute_ribbon_quads(&two);
        assert!(quads.len() >= 8 && quads.len() % 8 == 0);
        for q in quads.chunks_exact(8) {
            let cross = (q[2] - q[0]) * (q[5] - q[1]) - (q[3] - q[1]) * (q[4] - q[0]);
            assert!(cross >= 0.0, "quad must have clockwise winding");
        }
    }

    #[test]
    fn smoothed_samples_fifty_points_with_taper() {
        let mut raw = Vec::with_capacity(50 * 4);
        for i in 0..50 {
            let x = i as f64 * 4.0;
            let y = (i as f64 * 0.2).sin() * 12.0;
            let p = 0.2 + (i % 10) as f64 * 0.07;
            raw.push(x);
            raw.push(y);
            raw.push(p);
            raw.push(i as f64 * 8.0);
        }
        let samples = prepare_smoothed_samples(&raw, 5.0, 0.65, 0.55, false, false, false, 0.6);
        assert!(samples.len() >= 50 * 3);
        assert!(samples[2] >= 0.45);
        assert!(samples[samples.len() - 1] >= 0.45);
    }

    #[test]
    fn rdp_keeps_corners_only() {
        let mut pts = Vec::new();
        for i in 0..=20 {
            pts.push(i as f64 * 5.0);
            pts.push(0.0);
        }
        for i in 1..=20 {
            pts.push(100.0);
            pts.push(i as f64 * 5.0);
        }
        let idx = rdp_simplify_indices(&pts, 0.5);
        assert_eq!(idx, vec![0, 20, 40]);
    }
}
