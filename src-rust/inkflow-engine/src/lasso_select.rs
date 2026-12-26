//! Sélection lasso par lot sur un polygone arbitraire (ray-casting avec pentes précalculées
//! et filtrage AABB). Aligné sur `handleLassoPointerUp` / `pointInPolygon` (`src/08-input-lasso-pdf.js`).

#[derive(Clone, Copy)]
struct PolyEdge {
    xi: f64,
    yi: f64,
    yj: f64,
    slope: f64,
}

/// `poly_flat` : `[px0, py0, ...]`.
/// `strokes_packed` : `[stroke_count, len0, x0, y0, ..., len1, x0, y0, ...]`.
/// Retourne les indices des traits sélectionnés (`inside > 0 && inside >= min(2, len * 0.25)`).
pub fn select_strokes_in_polygon(poly_flat: &[f64], strokes_packed: &[f64]) -> Vec<u32> {
    let pn = poly_flat.len() / 2;
    if pn < 3 || strokes_packed.is_empty() {
        return Vec::new();
    }

    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut edges = Vec::with_capacity(pn);
    let mut j = pn - 1;
    for i in 0..pn {
        let xi = poly_flat[i * 2];
        let yi = poly_flat[i * 2 + 1];
        let xj = poly_flat[j * 2];
        let yj = poly_flat[j * 2 + 1];
        if xi < min_x {
            min_x = xi;
        }
        if xi > max_x {
            max_x = xi;
        }
        if yi < min_y {
            min_y = yi;
        }
        if yi > max_y {
            max_y = yi;
        }
        edges.push(PolyEdge {
            xi,
            yi,
            yj,
            slope: (xj - xi) / (yj - yi + 1e-9),
        });
        j = i;
    }

    let stroke_count = if strokes_packed[0] >= 0.0 {
        strokes_packed[0] as usize
    } else {
        0
    };
    let mut selected = Vec::new();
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
        if pt_count == 0 {
            continue;
        }
        let threshold = (pt_count as f64 * 0.25).min(2.0);
        let pts = &strokes_packed[cursor..cursor + needed];
        cursor += needed;

        let mut inside_count = 0usize;
        for chunk in pts.chunks_exact(2) {
            let x = chunk[0];
            let y = chunk[1];
            if x < min_x || x > max_x || y < min_y || y > max_y {
                continue;
            }
            let mut inside = false;
            for e in &edges {
                if (e.yi > y) != (e.yj > y) && x < e.slope * (y - e.yi) + e.xi {
                    inside = !inside;
                }
            }
            if inside {
                inside_count += 1;
                if (inside_count as f64) >= threshold {
                    selected.push(s_idx as u32);
                    break;
                }
            }
        }
    }
    selected
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selects_inside_and_threshold_strokes() {
        let poly = [0.0, 0.0, 100.0, 0.0, 100.0, 100.0, 0.0, 100.0];
        let packed = [
            4.0,
            // 0: complètement dedans (2/2)
            2.0, 20.0, 20.0, 40.0, 40.0,
            // 1: complètement dehors (0/2)
            2.0, 200.0, 200.0, 220.0, 220.0,
            // 2: 2/10 dedans (>= min(2, 2.5)) -> sélectionné
            10.0,
            10.0, 10.0, 20.0, 20.0,
            150.0, 150.0, 160.0, 160.0, 170.0, 170.0, 180.0, 180.0,
            190.0, 190.0, 200.0, 200.0, 210.0, 210.0, 220.0, 220.0,
            // 3: 1/10 dedans (< min(2, 2.5)) -> ignoré
            10.0,
            10.0, 10.0,
            150.0, 150.0, 160.0, 160.0, 170.0, 170.0, 180.0, 180.0,
            190.0, 190.0, 200.0, 200.0, 210.0, 210.0, 220.0, 220.0, 230.0, 230.0,
        ];
        assert_eq!(select_strokes_in_polygon(&poly, &packed), vec![0, 2]);
        assert!(select_strokes_in_polygon(&[0.0, 0.0, 10.0, 10.0], &packed).is_empty());
    }
}
