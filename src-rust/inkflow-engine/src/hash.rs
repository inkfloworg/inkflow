//! Hachage déterministe haute performance aligné au bit près sur le JS d'InkFlow
//! (`src/10b-gdrive-incremental-sync.js`).

/// Arrondi équivalent à `Math.round(v) | 0` en JavaScript (y compris pour les demi-entiers négatifs).
#[inline]
pub fn js_round_i32(v: f64) -> i32 {
    if !v.is_finite() {
        return 0;
    }
    (v + 0.5).floor() as i64 as i32
}

/// Arrondi équivalent à `Math.round(v)` en JavaScript (retourné en `f64`).
#[inline]
pub fn js_round_f64(v: f64) -> f64 {
    if !v.is_finite() {
        return 0.0;
    }
    (v + 0.5).floor()
}

/// Double hachage FNV-1a 32 bits sur unités UTF-16 (`str.charCodeAt(i)` côté JS).
pub fn fnv1a_dual_utf16(units: &[u16]) -> (u32, u32) {
    let mut h1: u32 = 0x811c_9dc5;
    let mut h2: u32 = 0x9e37_79b9;
    for (i, &c) in units.iter().enumerate() {
        let c32 = c as u32;
        h1 ^= c32;
        h1 = h1.wrapping_mul(0x0100_0193);
        h2 ^= c32.wrapping_add(i as u32) & 0xffff;
        h2 = h2.wrapping_mul(0x85eb_ca6b);
    }
    (h1, h2)
}

#[inline]
fn feed_int(h1: &mut u32, h2: &mut u32, idx: &mut u32, v: i32) {
    let n = v as u32;
    *h1 ^= n & 0xffff;
    *h1 = h1.wrapping_mul(0x0100_0193);
    *h2 ^= ((n >> 16) ^ *idx) & 0xffff;
    *h2 = h2.wrapping_mul(0x85eb_ca6b);
    *idx = idx.wrapping_add(1);
}

/// Alimente l'état `(h1, h2, idx)` de `computeNotebookContentHash` avec un tableau plat `[x, y, pressure, ...]`.
pub fn hash_stroke_points(mut h1: u32, mut h2: u32, mut idx: u32, pts_flat: &[f64]) -> (u32, u32, u32) {
    for chunk in pts_flat.chunks_exact(3) {
        feed_int(&mut h1, &mut h2, &mut idx, js_round_i32(chunk[0] * 100.0));
        feed_int(&mut h1, &mut h2, &mut idx, js_round_i32(chunk[1] * 100.0));
        feed_int(&mut h1, &mut h2, &mut idx, js_round_i32(chunk[2] * 1000.0));
    }
    (h1, h2, idx)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn js_round_matches_math_round() {
        assert_eq!(js_round_i32(0.5), 1);
        assert_eq!(js_round_i32(1.5), 2);
        assert_eq!(js_round_i32(-0.5), 0);
        assert_eq!(js_round_i32(-1.5), -1);
        assert_eq!(js_round_i32(-2.5), -2);
        assert_eq!(js_round_i32(f64::NAN), 0);
    }

    #[test]
    fn fnv1a_dual_utf16_matches_reference() {
        let units: Vec<u16> = "Équation InkFlow".encode_utf16().collect();
        let (h1, h2) = fnv1a_dual_utf16(&units);
        let mut r1: u32 = 0x811c_9dc5;
        let mut r2: u32 = 0x9e37_79b9;
        for (i, &c) in units.iter().enumerate() {
            r1 ^= c as u32;
            r1 = r1.wrapping_mul(0x0100_0193);
            r2 ^= (c as u32 + i as u32) & 0xffff;
            r2 = r2.wrapping_mul(0x85eb_ca6b);
        }
        assert_eq!((h1, h2), (r1, r2));
    }

    #[test]
    fn hash_stroke_points_handles_negative_halves() {
        let pts = [-0.005, -0.015, 0.5, 12.345, -98.765, 0.8755];
        let (h1, h2, idx) = hash_stroke_points(0x811c_9dc5, 0x9e37_79b9, 7, &pts);
        assert_eq!(idx, 13);
        let mut e1: u32 = 0x811c_9dc5;
        let mut e2: u32 = 0x9e37_79b9;
        let mut ei: u32 = 7;
        for v in [0, -1, 500, 1235, -9876, 876] {
            feed_int(&mut e1, &mut e2, &mut ei, v);
        }
        assert_eq!((h1, h2, idx), (e1, e2, ei));
    }
}
