//! Moteur de gomme (trait entier par lot, découpe de précision avec interpolation de pression,
//! et découpe du contour des formes vectorielles).
//! Aligné sur `applyEraserAtPoint` et `cutShapeAtPoint` (`src/08-input-lasso-pdf.js`).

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

/// Détection de collision gomme « trait entier » par lot.
/// `strokes_packed` : `[stroke_count, len0, x0, y0, ..., len1, x0, y0, ...]`.
pub fn hit_strokes_circle(wx: f64, wy: f64, radius: f64, strokes_packed: &[f64]) -> Vec<u32> {
    if strokes_packed.is_empty() {
        return Vec::new();
    }
    let r_sq = radius * radius;
    let stroke_count = if strokes_packed[0] >= 0.0 {
        strokes_packed[0] as usize
    } else {
        0
    };
    let mut hits = Vec::new();
    let mut cursor = 1usize;

    for s_idx in 0..stroke_count {
        if cursor >= strokes_packed.len() {
            break;
        }
        let pt_count = if strokes_packed[cursor] >= 0.0 {
            strokes_packed[cursor] as usize
        } else {
            0
        };
        cursor += 1;
        let needed = pt_count.saturating_mul(2);
        if cursor + needed > strokes_packed.len() {
            break;
        }
        let pts = &strokes_packed[cursor..cursor + needed];
        cursor += needed;

        for i in 0..pt_count {
            let x = pts[i * 2];
            let y = pts[i * 2 + 1];
            let dx = x - wx;
            let dy = y - wy;
            if dx * dx + dy * dy <= r_sq {
                hits.push(s_idx as u32);
                break;
            }
            if i > 0
                && point_to_segment_dist(wx, wy, pts[(i - 1) * 2], pts[(i - 1) * 2 + 1], x, y)
                    <= radius
            {
                hits.push(s_idx as u32);
                break;
            }
        }
    }
    hits
}

/// Découpe de précision d'un trait par un disque `(wx, wy, radius)`.
/// `pts_flat` : `[x, y, pressure, ...]`.
/// Retourne `(modified, sub_strokes)` où chaque sous-trait est plat `[x, y, pressure, ...]` (>= 2 points).
pub fn split_stroke_by_circle(
    wx: f64,
    wy: f64,
    radius: f64,
    pts_flat: &[f64],
) -> (bool, Vec<Vec<f64>>) {
    let n = pts_flat.len() / 3;
    if n == 0 {
        return (false, Vec::new());
    }
    let r_sq = radius * radius;
    let mut seg: Vec<(f64, f64, f64)> = Vec::new();
    let mut modified = false;
    let mut out: Vec<Vec<f64>> = Vec::new();

    let push_sub = |s: &[(f64, f64, f64)], target: &mut Vec<Vec<f64>>| {
        if s.len() < 2 {
            return;
        }
        let mut flat = Vec::with_capacity(s.len() * 3);
        for &(x, y, p) in s {
            flat.push(x);
            flat.push(y);
            flat.push(p);
        }
        target.push(flat);
    };

    for i in 0..n {
        let px = pts_flat[i * 3];
        let py = pts_flat[i * 3 + 1];
        let pp = pts_flat[i * 3 + 2];
        let ddx = px - wx;
        let ddy = py - wy;
        let pt_inside = ddx * ddx + ddy * ddy <= r_sq;

        if !pt_inside && !seg.is_empty() {
            let prev = seg[seg.len() - 1];
            let dist_seg = point_to_segment_dist(wx, wy, prev.0, prev.1, px, py);
            if dist_seg <= radius {
                let dx = px - prev.0;
                let dy = py - prev.1;
                let fx = prev.0 - wx;
                let fy = prev.1 - wy;
                let a = dx * dx + dy * dy;
                let b_coef = 2.0 * (fx * dx + fy * dy);
                let c_coef = fx * fx + fy * fy - r_sq;
                let disc = b_coef * b_coef - 4.0 * a * c_coef;
                modified = true;
                if disc > 0.0 && a > 1e-6 {
                    let sqrt_d = disc.sqrt();
                    let t1 = ((-b_coef - sqrt_d) / (2.0 * a)).clamp(0.0, 1.0);
                    let t2 = ((-b_coef + sqrt_d) / (2.0 * a)).clamp(0.0, 1.0);
                    if t1 > 0.02 {
                        seg.push((
                            prev.0 + dx * t1,
                            prev.1 + dy * t1,
                            prev.2 * (1.0 - t1) + pp * t1,
                        ));
                    }
                    push_sub(&seg, &mut out);
                    seg.clear();
                    if t2 < 0.98 {
                        seg.push((
                            prev.0 + dx * t2,
                            prev.1 + dy * t2,
                            prev.2 * (1.0 - t2) + pp * t2,
                        ));
                    }
                } else {
                    push_sub(&seg, &mut out);
                    seg.clear();
                }
                seg.push((px, py, pp));
                continue;
            }
        }

        if pt_inside {
            modified = true;
            if seg.len() >= 2 {
                push_sub(&seg, &mut out);
            }
            seg.clear();
        } else {
            seg.push((px, py, pp));
        }
    }

    if modified && seg.len() >= 2 {
        push_sub(&seg, &mut out);
    }
    (modified, out)
}

/// Découpe du contour d'une forme par un disque `(wx, wy, r)` (aligné sur `cutShapeAtPoint`).
/// `pts_flat` : `[x, y, ...]`.
/// Retourne `(cut, first_untouched, last_untouched, pieces)`.
pub fn cut_polyline_by_circle(
    wx: f64,
    wy: f64,
    r: f64,
    closed: bool,
    pts_flat: &[f64],
) -> (bool, bool, bool, Vec<Vec<f64>>) {
    let n = pts_flat.len() / 2;
    if n < 2 {
        return (false, false, false, Vec::new());
    }
    let mut pieces: Vec<(Vec<(f64, f64)>, bool, bool)> = Vec::new();
    let mut part: Vec<(f64, f64)> = vec![(pts_flat[0], pts_flat[1])];
    let mut part_starts_first = true;
    let mut part_ends_last = false;
    let mut cut = false;

    for i in 1..n {
        let ax = pts_flat[(i - 1) * 2];
        let ay = pts_flat[(i - 1) * 2 + 1];
        let bx = pts_flat[i * 2];
        let by = pts_flat[i * 2 + 1];
        let dx = bx - ax;
        let dy = by - ay;
        let len = dx.hypot(dy);
        if len == 0.0 {
            if i == n - 1 {
                part_ends_last = false;
            }
            continue;
        }
        let ux = dx / len;
        let uy = dy / len;
        let along = (wx - ax) * ux + (wy - ay) * uy;
        let across = (wx - ax) * uy - (wy - ay) * ux;
        let half = (r * r - across * across).max(0.0).sqrt();
        let enter = along - half;
        let exit = along + half;
        if half == 0.0 || exit <= 1e-8 || enter >= len - 1e-8 {
            part.push((bx, by));
            if i == n - 1 {
                part_ends_last = true;
            }
            continue;
        }
        cut = true;
        if enter > 1e-8 {
            part.push((ax + enter * ux, ay + enter * uy));
        }
        if part.len() > 1 {
            pieces.push((part, part_starts_first, false));
        }
        part_starts_first = false;
        part_ends_last = i == n - 1;
        if exit < len - 1e-8 {
            part = vec![(ax + exit * ux, ay + exit * uy), (bx, by)];
        } else {
            part = vec![(bx, by)];
        }
    }

    if !cut {
        return (false, false, false, Vec::new());
    }
    if part.len() > 1 {
        pieces.push((part, part_starts_first, part_ends_last));
    }

    // Le premier sommet d'un contour fermé ne doit pas créer une deuxième coupure.
    if closed && pieces.len() > 1 && pieces[0].1 && pieces[pieces.len() - 1].2 {
        let mut merged = pieces.pop().unwrap().0;
        let first_piece = pieces.remove(0).0;
        merged.extend_from_slice(&first_piece[1..]);
        pieces.insert(0, (merged, false, false));
    }

    let first_untouched = pieces.first().map(|p| p.1).unwrap_or(false);
    let last_untouched = pieces.last().map(|p| p.2).unwrap_or(false);
    let out = pieces
        .into_iter()
        .map(|(pts, _, _)| {
            let mut flat = Vec::with_capacity(pts.len() * 2);
            for (x, y) in pts {
                flat.push(x);
                flat.push(y);
            }
            flat
        })
        .collect();
    (true, first_untouched, last_untouched, out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hit_strokes_detects_segment_crossing() {
        let packed = [
            2.0,
            2.0, 0.0, 50.0, 100.0, 50.0,
            2.0, 0.0, 150.0, 100.0, 150.0,
        ];
        assert_eq!(hit_strokes_circle(50.0, 55.0, 10.0, &packed), vec![0]);
    }

    #[test]
    fn split_stroke_splits_crossing_segment() {
        let pts = [0.0, 0.0, 0.2, 100.0, 0.0, 0.8];
        let (modified, subs) = split_stroke_by_circle(50.0, 0.0, 10.0, &pts);
        assert!(modified);
        assert_eq!(subs.len(), 2);
        assert!((subs[0][3] - 40.0).abs() < 1e-9);
        assert!((subs[0][5] - 0.44).abs() < 1e-9);
        assert!((subs[1][0] - 60.0).abs() < 1e-9);
        assert!((subs[1][2] - 0.56).abs() < 1e-9);
    }

    #[test]
    fn cut_polyline_merges_closed_seam_and_tracks_open_ends() {
        let sq = [0.0, 0.0, 100.0, 0.0, 100.0, 100.0, 0.0, 100.0, 0.0, 0.0];
        let (cut, _, _, pieces) = cut_polyline_by_circle(50.0, 0.0, 10.0, true, &sq);
        assert!(cut);
        assert_eq!(pieces.len(), 1);

        let line = [0.0, 0.0, 50.0, 0.0, 100.0, 0.0];
        let (ocut, first_u, last_u, opieces) = cut_polyline_by_circle(50.0, 0.0, 10.0, false, &line);
        assert!(ocut && first_u && last_u);
        assert_eq!(opieces.len(), 2);
    }
}
