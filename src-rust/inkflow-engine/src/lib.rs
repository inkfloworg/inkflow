//! ABI WebAssembly à tampons réutilisables pour le moteur de calcul InkFlow.
//! Zéro dépendance externe, compatible navigateur/PWA, WebView2/Tauri v2 et Node.js.

pub mod hash;
pub mod paint_fill;
pub mod stroke_geom;

use std::cell::RefCell;

struct Scratch {
    input_f64: Vec<f64>,
    input_u16: Vec<u16>,
    output_f64: Vec<f64>,
    output_u32: Vec<u32>,
    paint_mask: Vec<u8>,
}

impl Scratch {
    const fn new() -> Self {
        Self {
            input_f64: Vec::new(),
            input_u16: Vec::new(),
            output_f64: Vec::new(),
            output_u32: Vec::new(),
            paint_mask: Vec::new(),
        }
    }
}

thread_local! {
    static SCRATCH: RefCell<Scratch> = const { RefCell::new(Scratch::new()) };
}

#[no_mangle]
pub extern "C" fn inkflow_engine_version() -> u32 {
    1
}

#[no_mangle]
pub extern "C" fn wasm_input_f64_ptr(len: usize) -> *mut f64 {
    SCRATCH.with(|s| {
        let mut s = s.borrow_mut();
        if s.input_f64.len() < len {
            s.input_f64.resize(len, 0.0);
        }
        s.input_f64.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn wasm_input_u16_ptr(len: usize) -> *mut u16 {
    SCRATCH.with(|s| {
        let mut s = s.borrow_mut();
        if s.input_u16.len() < len {
            s.input_u16.resize(len, 0);
        }
        s.input_u16.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn wasm_output_f64_ptr() -> *const f64 {
    SCRATCH.with(|s| s.borrow().output_f64.as_ptr())
}

#[no_mangle]
pub extern "C" fn wasm_output_f64_len() -> usize {
    SCRATCH.with(|s| s.borrow().output_f64.len())
}

#[no_mangle]
pub extern "C" fn wasm_output_u32_ptr() -> *const u32 {
    SCRATCH.with(|s| s.borrow().output_u32.as_ptr())
}

#[no_mangle]
pub extern "C" fn wasm_output_u32_len() -> usize {
    SCRATCH.with(|s| s.borrow().output_u32.len())
}

/// Format d'entrée (`input_f64`):
/// `[x0, y0, W, H, wx, wy, polyline_count, (radius, pt_count, px0, py0, ...)*]`
/// Format de sortie (`output_f64`):
/// `[status, cells, vertex_count, vx0, vy0, ...]`
#[no_mangle]
pub extern "C" fn wasm_paint_fill_compute(input_len: usize) -> usize {
    SCRATCH.with(|s| {
        let mut s = s.borrow_mut();
        s.output_f64.clear();
        if input_len < 7 || input_len > s.input_f64.len() {
            s.output_f64.extend_from_slice(&[0.0, 0.0, 0.0]);
            return 3;
        }
        let Scratch {
            ref input_f64,
            ref mut output_f64,
            ref mut paint_mask,
            ..
        } = *s;
        let inp = &input_f64[..input_len];
        let x0 = inp[0] as i32;
        let y0 = inp[1] as i32;
        let w = if inp[2] >= 0.0 { inp[2] as usize } else { 0 };
        let h = if inp[3] >= 0.0 { inp[3] as usize } else { 0 };
        let wx = inp[4];
        let wy = inp[5];
        let pl_count = if inp[6] >= 0.0 { inp[6] as usize } else { 0 };

        let mut polylines = Vec::with_capacity(pl_count);
        let mut cursor = 7usize;
        for _ in 0..pl_count {
            if cursor + 2 > inp.len() {
                break;
            }
            let radius = inp[cursor];
            let pt_count = if inp[cursor + 1] >= 0.0 {
                inp[cursor + 1] as usize
            } else {
                0
            };
            cursor += 2;
            let float_len = pt_count.saturating_mul(2);
            if cursor + float_len > inp.len() {
                break;
            }
            polylines.push(paint_fill::BarrierPolyline {
                radius,
                pts: &inp[cursor..cursor + float_len],
            });
            cursor += float_len;
        }

        let res = paint_fill::compute_region(paint_mask, x0, y0, w, h, wx, wy, &polylines);
        let v_count = res.vertices.len() / 2;
        output_f64.reserve(3 + res.vertices.len());
        output_f64.push(res.status as u8 as f64);
        output_f64.push(res.cells as f64);
        output_f64.push(v_count as f64);
        output_f64.extend_from_slice(&res.vertices);
        output_f64.len()
    })
}

/// Format d'entrée (`input_f64`):
/// `[size, smoothing, thinning, live_stabilized, is_hl, is_ballpoint, tip_sharpness, point_count, (x, y, pressure, t)*]`
/// Format de sortie (`output_f64`):
/// `[sample_count, x0, y0, r0, ...]`
#[no_mangle]
pub extern "C" fn wasm_prepare_smoothed_samples(input_len: usize) -> usize {
    SCRATCH.with(|s| {
        let mut s = s.borrow_mut();
        s.output_f64.clear();
        if input_len < 8 || input_len > s.input_f64.len() {
            s.output_f64.push(0.0);
            return 1;
        }
        let inp = &s.input_f64[..input_len];
        let pt_count = if inp[7] >= 0.0 { inp[7] as usize } else { 0 };
        let needed = 8 + pt_count.saturating_mul(4);
        if needed > inp.len() {
            s.output_f64.push(0.0);
            return 1;
        }
        let samples = stroke_geom::prepare_smoothed_samples(
            &inp[8..needed],
            inp[0],
            inp[1],
            inp[2],
            inp[3] != 0.0,
            inp[4] != 0.0,
            inp[5] != 0.0,
            inp[6],
        );
        let sc = samples.len() / 3;
        s.output_f64.reserve(1 + samples.len());
        s.output_f64.push(sc as f64);
        s.output_f64.extend_from_slice(&samples);
        s.output_f64.len()
    })
}

/// Même entrée que `wasm_prepare_smoothed_samples`.
/// Format de sortie (`output_f64`):
/// `[sample_count, x0, y0, r0, ..., quad_count, ax, ay, bx, by, cx, cy, ex, ey, ...]`
#[no_mangle]
pub extern "C" fn wasm_build_stroke_ribbon_geometry(input_len: usize) -> usize {
    SCRATCH.with(|s| {
        let mut s = s.borrow_mut();
        s.output_f64.clear();
        if input_len < 8 || input_len > s.input_f64.len() {
            s.output_f64.extend_from_slice(&[0.0, 0.0]);
            return 2;
        }
        let inp = &s.input_f64[..input_len];
        let pt_count = if inp[7] >= 0.0 { inp[7] as usize } else { 0 };
        let needed = 8 + pt_count.saturating_mul(4);
        if needed > inp.len() {
            s.output_f64.extend_from_slice(&[0.0, 0.0]);
            return 2;
        }
        let samples = stroke_geom::prepare_smoothed_samples(
            &inp[8..needed],
            inp[0],
            inp[1],
            inp[2],
            inp[3] != 0.0,
            inp[4] != 0.0,
            inp[5] != 0.0,
            inp[6],
        );
        let quads = stroke_geom::compute_ribbon_quads(&samples);
        let sc = samples.len() / 3;
        let qc = quads.len() / 8;
        s.output_f64.reserve(2 + samples.len() + quads.len());
        s.output_f64.push(sc as f64);
        s.output_f64.extend_from_slice(&samples);
        s.output_f64.push(qc as f64);
        s.output_f64.extend_from_slice(&quads);
        s.output_f64.len()
    })
}

/// Simplifie `point_count` points `[x, y]` présents dans `input_f64` et écrit les indices triés dans `output_u32`.
#[no_mangle]
pub extern "C" fn wasm_rdp_simplify(point_count: usize, eps: f64) -> usize {
    SCRATCH.with(|s| {
        let mut s = s.borrow_mut();
        s.output_u32.clear();
        let needed = point_count.saturating_mul(2);
        if needed > s.input_f64.len() {
            return 0;
        }
        let indices = stroke_geom::rdp_simplify_indices(&s.input_f64[..needed], eps);
        let len = indices.len();
        s.output_u32 = indices;
        len
    })
}

/// Retourne `((h1 as u64) << 32) | (h2 as u64)` pour `len` unités UTF-16 dans `input_u16`.
#[no_mangle]
pub extern "C" fn wasm_fnv1a_dual_utf16(len: usize) -> u64 {
    SCRATCH.with(|s| {
        let s = s.borrow();
        let safe_len = len.min(s.input_u16.len());
        let (h1, h2) = hash::fnv1a_dual_utf16(&s.input_u16[..safe_len]);
        ((h1 as u64) << 32) | (h2 as u64)
    })
}

/// Met à jour `(h1, h2, idx)` avec `point_count` triplets `[x, y, pressure]` dans `input_f64`
/// et écrit `[new_h1, new_h2, new_idx]` dans `output_u32`.
#[no_mangle]
pub extern "C" fn wasm_hash_stroke_points(h1: u32, h2: u32, idx: u32, point_count: usize) -> usize {
    SCRATCH.with(|s| {
        let mut s = s.borrow_mut();
        s.output_u32.clear();
        let needed = point_count.saturating_mul(3);
        let safe_needed = needed.min(s.input_f64.len());
        let (nh1, nh2, nidx) = hash::hash_stroke_points(h1, h2, idx, &s.input_f64[..safe_needed]);
        s.output_u32.extend_from_slice(&[nh1, nh2, nidx]);
        3
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wasm_abi_version_and_hash_roundtrip() {
        assert_eq!(inkflow_engine_version(), 1);
        let text: Vec<u16> = "Bonjour InkFlow !".encode_utf16().collect();
        unsafe {
            let ptr = wasm_input_u16_ptr(text.len());
            std::ptr::copy_nonoverlapping(text.as_ptr(), ptr, text.len());
        }
        let packed = wasm_fnv1a_dual_utf16(text.len());
        let (e1, e2) = hash::fnv1a_dual_utf16(&text);
        assert_eq!((packed >> 32) as u32, e1);
        assert_eq!(packed as u32, e2);
    }
}
