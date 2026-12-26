//! Outil Remplissage (pot de peinture) : rasterisation locale, flood-fill par lignes,
//! dilatation, Marching Squares sur table plate sans allocation par sommet,
//! Douglas-Peucker adaptatif sur boucle fermée et raccord des trous.
//! Aligné sur `src/15-remplissage.js`.

use crate::hash::js_round_f64;

pub struct BarrierPolyline<'a> {
    pub radius: f64,
    pub pts: &'a [f64],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum PaintFillStatus {
    None = 0,
    Ok = 1,
    Open = 2,
}

#[derive(Debug)]
pub struct PaintFillResult {
    pub status: PaintFillStatus,
    pub cells: u32,
    pub vertices: Vec<f64>,
}

#[derive(Clone, Copy)]
struct FloodBox {
    count: u32,
    min_x: usize,
    max_x: usize,
    min_y: usize,
    max_y: usize,
}

fn build_disk_offsets(radius: f64) -> (Vec<(i32, i32)>, i32) {
    let key = js_round_f64(radius * 4.0) as i32;
    let r = key as f64 / 4.0;
    let big_r = r.ceil() as i32;
    let limit = r * r + 0.25;
    let mut offs = Vec::new();
    for dy in -big_r..=big_r {
        for dx in -big_r..=big_r {
            let fdx = dx as f64;
            let fdy = dy as f64;
            if fdx * fdx + fdy * fdy <= limit {
                offs.push((dx, dy));
            }
        }
    }
    (offs, big_r)
}

#[inline]
fn stamp_at(
    mask: &mut [u8],
    w: usize,
    h: usize,
    x0: f64,
    y0: f64,
    px: f64,
    py: f64,
    offs: &[(i32, i32)],
    big_r: i32,
) {
    let ci = (px - x0).floor() as i32;
    let cj = (py - y0).floor() as i32;
    let wi = w as i32;
    let hi = h as i32;
    if ci < -big_r || cj < -big_r || ci >= wi + big_r || cj >= hi + big_r {
        return;
    }
    if ci >= big_r && cj >= big_r && ci + big_r < wi && cj + big_r < hi {
        // Chemin rapide intérieur sans test de bornes par pixel
        for &(dx, dy) in offs {
            let x = (ci + dx) as usize;
            let y = (cj + dy) as usize;
            mask[y * w + x] = 1;
        }
    } else {
        for &(dx, dy) in offs {
            let x = ci + dx;
            let y = cj + dy;
            if x >= 0 && y >= 0 && x < wi && y < hi {
                mask[y as usize * w + x as usize] = 1;
            }
        }
    }
}

fn stamp_polyline(
    mask: &mut [u8],
    w: usize,
    h: usize,
    x0: f64,
    y0: f64,
    pts: &[f64],
    radius: f64,
    offs: &[(i32, i32)],
    big_r: i32,
) {
    let n = pts.len() / 2;
    if n == 0 {
        return;
    }
    if n == 1 {
        stamp_at(mask, w, h, x0, y0, pts[0], pts[1], offs, big_r);
        return;
    }
    let wf = w as f64;
    let hf = h as f64;
    for i in 1..n {
        let ax = pts[(i - 1) * 2];
        let ay = pts[(i - 1) * 2 + 1];
        let bx = pts[i * 2];
        let by = pts[i * 2 + 1];
        if ax.max(bx) + radius < x0
            || ax.min(bx) - radius > x0 + wf
            || ay.max(by) + radius < y0
            || ay.min(by) - radius > y0 + hf
        {
            continue;
        }
        let dx = bx - ax;
        let dy = by - ay;
        let len = dx.hypot(dy);
        let steps = (len.ceil() as usize).max(1);
        let inv_steps = 1.0 / steps as f64;
        for s in 0..=steps {
            let t = s as f64 * inv_steps;
            stamp_at(
                mask,
                w,
                h,
                x0,
                y0,
                ax + dx * t,
                ay + dy * t,
                offs,
                big_r,
            );
        }
    }
}

fn scanline_flood(mask: &mut [u8], w: usize, h: usize, sx: usize, sy: usize) -> Option<FloodBox> {
    let mut stack: Vec<(usize, usize)> = Vec::with_capacity(2048);
    let mut count: u32 = 0;
    let mut min_x = sx;
    let mut max_x = sx;
    let mut min_y = sy;
    let mut max_y = sy;

    stack.push((sx, sy));
    while let Some((x, y)) = stack.pop() {
        let row = y * w;
        if mask[row + x] != 0 {
            continue;
        }
        let mut xl = x;
        while xl > 0 && mask[row + xl - 1] == 0 {
            xl -= 1;
        }
        let mut xr = x;
        while xr < w - 1 && mask[row + xr + 1] == 0 {
            xr += 1;
        }
        if xl == 0 || xr == w - 1 || y == 0 || y == h - 1 {
            return None;
        }
        for cell in &mut mask[(row + xl)..=(row + xr)] {
            *cell = 2;
        }
        count += (xr - xl + 1) as u32;
        if xl < min_x {
            min_x = xl;
        }
        if xr > max_x {
            max_x = xr;
        }
        if y < min_y {
            min_y = y;
        }
        if y > max_y {
            max_y = y;
        }
        if y > 0 {
            let ny = y - 1;
            let nrow = ny * w;
            let mut in_span = false;
            for i in xl..=xr {
                if mask[nrow + i] == 0 {
                    if !in_span {
                        stack.push((i, ny));
                        in_span = true;
                    }
                } else {
                    in_span = false;
                }
            }
        }
        if y + 1 < h {
            let ny = y + 1;
            let nrow = ny * w;
            let mut in_span = false;
            for i in xl..=xr {
                if mask[nrow + i] == 0 {
                    if !in_span {
                        stack.push((i, ny));
                        in_span = true;
                    }
                } else {
                    in_span = false;
                }
            }
        }
    }
    Some(FloodBox {
        count,
        min_x,
        max_x,
        min_y,
        max_y,
    })
}

fn dilate_filled(mask: &mut [u8], w: usize, h: usize, mut b: FloodBox, passes: usize) -> FloodBox {
    for _ in 0..passes {
        let x0 = b.min_x.saturating_sub(1);
        let x1 = (b.max_x + 1).min(w - 1);
        let y0 = b.min_y.saturating_sub(1);
        let y1 = (b.max_y + 1).min(h - 1);
        for y in y0..=y1 {
            let row = y * w;
            for x in x0..=x1 {
                let idx = row + x;
                let v = mask[idx];
                if v == 2 || v == 3 {
                    continue;
                }
                if (x > 0 && mask[idx - 1] == 2)
                    || (x + 1 < w && mask[idx + 1] == 2)
                    || (y > 0 && mask[idx - w] == 2)
                    || (y + 1 < h && mask[idx + w] == 2)
                {
                    mask[idx] = 3;
                }
            }
        }
        for y in y0..=y1 {
            let row = y * w;
            for cell in &mut mask[(row + x0)..=(row + x1)] {
                if *cell == 3 {
                    *cell = 2;
                }
            }
        }
        b.min_x = x0;
        b.max_x = x1;
        b.min_y = y0;
        b.max_y = y1;
    }
    b
}

/// Table de hachage ouverte plate pour Marching Squares (zéro `Vec` alloué par sommet).
struct EdgeGraph {
    keys: Vec<u64>,
    n0: Vec<u64>,
    n1: Vec<u64>,
    deg: Vec<u8>,
    visited: Vec<u8>,
    order: Vec<usize>,
    mask: usize,
    count: usize,
}

const EMPTY_KEY: u64 = u64::MAX;

#[inline]
fn mix64(mut k: u64) -> usize {
    k = (k ^ (k >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    k = (k ^ (k >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    (k ^ (k >> 31)) as usize
}

impl EdgeGraph {
    fn new(initial_cap: usize) -> Self {
        let cap = initial_cap.max(64).next_power_of_two();
        Self {
            keys: vec![EMPTY_KEY; cap],
            n0: vec![EMPTY_KEY; cap],
            n1: vec![EMPTY_KEY; cap],
            deg: vec![0u8; cap],
            visited: vec![0u8; cap],
            order: Vec::with_capacity(cap / 2),
            mask: cap - 1,
            count: 0,
        }
    }

    fn grow(&mut self) {
        let new_cap = self.keys.len() * 2;
        let new_mask = new_cap - 1;
        let mut new_keys = vec![EMPTY_KEY; new_cap];
        let mut new_n0 = vec![EMPTY_KEY; new_cap];
        let mut new_n1 = vec![EMPTY_KEY; new_cap];
        let mut new_deg = vec![0u8; new_cap];
        let new_visited = vec![0u8; new_cap];
        let mut new_order = Vec::with_capacity(self.order.len() * 2);

        for &old_slot in &self.order {
            let key = self.keys[old_slot];
            let mut slot = mix64(key) & new_mask;
            while new_keys[slot] != EMPTY_KEY {
                slot = (slot + 1) & new_mask;
            }
            new_keys[slot] = key;
            new_n0[slot] = self.n0[old_slot];
            new_n1[slot] = self.n1[old_slot];
            new_deg[slot] = self.deg[old_slot];
            new_order.push(slot);
        }
        self.keys = new_keys;
        self.n0 = new_n0;
        self.n1 = new_n1;
        self.deg = new_deg;
        self.visited = new_visited;
        self.order = new_order;
        self.mask = new_mask;
    }

    #[inline]
    fn get_or_insert(&mut self, key: u64) -> usize {
        if self.count * 10 >= self.keys.len() * 6 {
            self.grow();
        }
        let mut slot = mix64(key) & self.mask;
        loop {
            let k = self.keys[slot];
            if k == key {
                return slot;
            }
            if k == EMPTY_KEY {
                self.keys[slot] = key;
                self.order.push(slot);
                self.count += 1;
                return slot;
            }
            slot = (slot + 1) & self.mask;
        }
    }

    #[inline]
    fn find(&self, key: u64) -> Option<usize> {
        let mut slot = mix64(key) & self.mask;
        loop {
            let k = self.keys[slot];
            if k == key {
                return Some(slot);
            }
            if k == EMPTY_KEY {
                return None;
            }
            slot = (slot + 1) & self.mask;
        }
    }

    #[inline]
    fn add_nbr(&mut self, a: u64, b: u64) {
        let s = self.get_or_insert(a);
        match self.deg[s] {
            0 => {
                self.n0[s] = b;
                self.deg[s] = 1;
            }
            1 => {
                self.n1[s] = b;
                self.deg[s] = 2;
            }
            _ => {}
        }
    }

    #[inline]
    fn link(&mut self, a: u64, b: u64) {
        self.add_nbr(a, b);
        self.add_nbr(b, a);
    }
}

#[inline]
fn edge_key(big_x: i32, big_y: i32) -> u64 {
    (((big_x + 4) as u64) << 32) | ((big_y + 4) as u32 as u64)
}

#[inline]
fn edge_point(key: u64) -> (f64, f64) {
    let big_x = ((key >> 32) as i32) - 4;
    let big_y = ((key & 0xffff_ffff) as i32) - 4;
    (big_x as f64 * 0.5 + 0.5, big_y as f64 * 0.5 + 0.5)
}

fn marching_squares(mask: &[u8], w: usize, h: usize, b: FloodBox) -> Vec<Vec<(f64, f64)>> {
    let wi = w as i32;
    let hi = h as i32;
    let inside = |x: i32, y: i32| -> u8 {
        if x >= 0 && y >= 0 && x < wi && y < hi && mask[y as usize * w + x as usize] == 2 {
            1
        } else {
            0
        }
    };
    let est_cap = ((b.max_x - b.min_x + 2) + (b.max_y - b.min_y + 2)) * 8;
    let mut graph = EdgeGraph::new(est_cap);

    let j_start = b.min_y as i32 - 1;
    let j_end = b.max_y as i32;
    let i_start = b.min_x as i32 - 1;
    let i_end = b.max_x as i32;

    for j in j_start..=j_end {
        for i in i_start..=i_end {
            let a = inside(i, j);
            let bb = inside(i + 1, j);
            let c = inside(i + 1, j + 1);
            let d = inside(i, j + 1);
            let idx = a | (bb << 1) | (c << 2) | (d << 3);
            if idx == 0 || idx == 15 {
                continue;
            }
            let top = edge_key(2 * i + 1, 2 * j);
            let right = edge_key(2 * i + 2, 2 * j + 1);
            let bottom = edge_key(2 * i + 1, 2 * j + 2);
            let left = edge_key(2 * i, 2 * j + 1);
            match idx {
                1 | 14 => graph.link(left, top),
                2 | 13 => graph.link(top, right),
                4 | 11 => graph.link(right, bottom),
                8 | 7 => graph.link(bottom, left),
                3 | 12 => graph.link(left, right),
                6 | 9 => graph.link(top, bottom),
                5 => {
                    graph.link(left, top);
                    graph.link(right, bottom);
                }
                10 => {
                    graph.link(top, right);
                    graph.link(bottom, left);
                }
                _ => {}
            }
        }
    }

    let mut loops = Vec::new();
    for oi in 0..graph.order.len() {
        let start_slot = graph.order[oi];
        if graph.visited[start_slot] != 0 || graph.deg[start_slot] == 0 {
            continue;
        }
        let start_key = graph.keys[start_slot];
        let mut lp = Vec::new();
        let mut prev_key = EMPTY_KEY;
        let mut cur_slot = start_slot;
        let mut cur_key = start_key;
        for _ in 0..4_000_000 {
            graph.visited[cur_slot] = 1;
            lp.push(edge_point(cur_key));
            let deg = graph.deg[cur_slot];
            if deg == 0 {
                break;
            }
            let mut next_key = graph.n0[cur_slot];
            if next_key == prev_key && deg > 1 {
                next_key = graph.n1[cur_slot];
            }
            if next_key == start_key || next_key == EMPTY_KEY {
                break;
            }
            let Some(next_slot) = graph.find(next_key) else {
                break;
            };
            if graph.visited[next_slot] != 0 {
                break;
            }
            prev_key = cur_key;
            cur_key = next_key;
            cur_slot = next_slot;
        }
        if lp.len() >= 3 {
            loops.push(lp);
        }
    }
    loops
}

#[inline]
fn signed_area(poly: &[(f64, f64)]) -> f64 {
    if poly.is_empty() {
        return 0.0;
    }
    let mut a = 0.0;
    let mut j = poly.len() - 1;
    for (i, &p) in poly.iter().enumerate() {
        let q = poly[j];
        a += q.0 * p.1 - p.0 * q.1;
        j = i;
    }
    a * 0.5
}

#[inline]
fn perp_dist(p: (f64, f64), a: (f64, f64), b: (f64, f64)) -> f64 {
    let dx = b.0 - a.0;
    let dy = b.1 - a.1;
    let l2 = dx * dx + dy * dy;
    if l2 < 1e-12 {
        return (p.0 - a.0).hypot(p.1 - a.1);
    }
    ((p.0 - a.0) * dy - (p.1 - a.1) * dx).abs() / l2.sqrt()
}

fn rdp_open(pts: &[(f64, f64)], eps: f64) -> Vec<(f64, f64)> {
    let n = pts.len();
    if n <= 2 {
        return pts.to_vec();
    }
    let mut keep = vec![0u8; n];
    keep[0] = 1;
    keep[n - 1] = 1;
    let mut stack: Vec<(usize, usize)> = Vec::with_capacity(64);
    stack.push((0, n - 1));
    while let Some((lo, hi)) = stack.pop() {
        let mut max_d = -1.0;
        let mut idx = 0usize;
        for i in (lo + 1)..hi {
            let d = perp_dist(pts[i], pts[lo], pts[hi]);
            if d > max_d {
                max_d = d;
                idx = i;
            }
        }
        if max_d > eps && idx > 0 {
            keep[idx] = 1;
            stack.push((lo, idx));
            stack.push((idx, hi));
        }
    }
    let mut out = Vec::new();
    for (i, &k) in keep.iter().enumerate() {
        if k != 0 {
            out.push(pts[i]);
        }
    }
    out
}

fn simplify_closed(lp: &[(f64, f64)], eps: f64) -> Vec<(f64, f64)> {
    if lp.len() <= 4 {
        return lp.to_vec();
    }
    let mut far = 0usize;
    let mut far_d = -1.0;
    for (i, &p) in lp.iter().enumerate().skip(1) {
        let d = (p.0 - lp[0].0).hypot(p.1 - lp[0].1);
        if d > far_d {
            far_d = d;
            far = i;
        }
    }
    let first = rdp_open(&lp[..=far], eps);
    let mut second_in = Vec::with_capacity(lp.len() - far + 1);
    second_in.extend_from_slice(&lp[far..]);
    second_in.push(lp[0]);
    let second = rdp_open(&second_in, eps);
    let mut out = Vec::with_capacity(first.len() + second.len());
    if first.len() > 1 {
        out.extend_from_slice(&first[..first.len() - 1]);
    }
    if second.len() > 1 {
        out.extend_from_slice(&second[..second.len() - 1]);
    }
    out
}

fn bridge_hole(outer: &[(f64, f64)], hole: &[(f64, f64)]) -> Vec<(f64, f64)> {
    let mut bi = 0usize;
    let mut bj = 0usize;
    let mut bd = f64::INFINITY;
    for (i, &o) in outer.iter().enumerate() {
        for (j, &h) in hole.iter().enumerate() {
            let dx = o.0 - h.0;
            let dy = o.1 - h.1;
            let d = dx * dx + dy * dy;
            if d < bd {
                bd = d;
                bi = i;
                bj = j;
            }
        }
    }
    let mut out = Vec::with_capacity(outer.len() + hole.len() + 2);
    out.extend_from_slice(&outer[..=bi]);
    for k in 0..hole.len() {
        out.push(hole[(bj + k) % hole.len()]);
    }
    out.push(hole[bj]);
    out.push(outer[bi]);
    out.extend_from_slice(&outer[(bi + 1)..]);
    out
}

pub fn compute_region(
    mask: &mut Vec<u8>,
    x0: i32,
    y0: i32,
    w: usize,
    h: usize,
    wx: f64,
    wy: f64,
    polylines: &[BarrierPolyline<'_>],
) -> PaintFillResult {
    let none = || PaintFillResult {
        status: PaintFillStatus::None,
        cells: 0,
        vertices: Vec::new(),
    };
    if w == 0 || h == 0 {
        return none();
    }
    let total = match w.checked_mul(h) {
        Some(t) if t > 0 => t,
        _ => return none(),
    };
    if mask.len() < total {
        mask.resize(total, 0);
    }
    mask[..total].fill(0);

    let x0f = x0 as f64;
    let y0f = y0 as f64;

    // 1. Barrières (avec cache local des disques par rayon arrondi au quart de pixel)
    let mut disk_cache: Vec<(i32, Vec<(i32, i32)>, i32)> = Vec::new();
    for pl in polylines {
        if pl.pts.len() < 2 {
            continue;
        }
        let key = js_round_f64(pl.radius * 4.0) as i32;
        let cache_idx = if let Some(pos) = disk_cache.iter().position(|e| e.0 == key) {
            pos
        } else {
            let (offs, big_r) = build_disk_offsets(pl.radius);
            disk_cache.push((key, offs, big_r));
            disk_cache.len() - 1
        };
        let (_, ref offs, big_r) = disk_cache[cache_idx];
        stamp_polyline(&mut mask[..total], w, h, x0f, y0f, pl.pts, pl.radius, offs, big_r);
    }

    // 2. Cellule de départ (repositionnement en anneaux 1..=6 si clic sur un trait)
    let mut sx = (wx - x0f).floor() as i32;
    let mut sy = (wy - y0f).floor() as i32;
    let wi = w as i32;
    let hi = h as i32;
    if sx < 0 || sy < 0 || sx >= wi || sy >= hi {
        return none();
    }
    if mask[sy as usize * w + sx as usize] != 0 {
        let mut found = false;
        let mut ring = 1i32;
        while ring <= 6 && !found {
            let mut best_d = i32::MAX;
            let mut bx = 0i32;
            let mut by = 0i32;
            for dy in -ring..=ring {
                for dx in -ring..=ring {
                    if dx.abs().max(dy.abs()) != ring {
                        continue;
                    }
                    let x = sx + dx;
                    let y = sy + dy;
                    if x < 0 || y < 0 || x >= wi || y >= hi {
                        continue;
                    }
                    if mask[y as usize * w + x as usize] != 0 {
                        continue;
                    }
                    let d = dx * dx + dy * dy;
                    if d < best_d {
                        best_d = d;
                        bx = x;
                        by = y;
                    }
                }
            }
            if best_d < i32::MAX {
                sx = bx;
                sy = by;
                found = true;
            }
            ring += 1;
        }
        if !found {
            return none();
        }
    }

    // 3. Remplissage par lignes ; touche le bord = zone ouverte
    let Some(flood) = scanline_flood(&mut mask[..total], w, h, sx as usize, sy as usize) else {
        return PaintFillResult {
            status: PaintFillStatus::Open,
            cells: 0,
            vertices: Vec::new(),
        };
    };
    if flood.count < 12 {
        return none();
    }

    // 4. Dilatation -> Marching Squares -> Douglas-Peucker adaptatif -> ponts des trous
    let dilated = dilate_filled(&mut mask[..total], w, h, flood, 2);
    let mut loops = marching_squares(&mask[..total], w, h, dilated);
    if loops.is_empty() {
        return none();
    }
    loops.sort_by(|a, b| {
        signed_area(b)
            .abs()
            .total_cmp(&signed_area(a).abs())
    });

    let eps = 0.7;
    let simplify = |lp: &[(f64, f64)]| -> Vec<(f64, f64)> {
        let mut simp = simplify_closed(lp, eps);
        let mut e = eps;
        while simp.len() > 400 && e < 8.0 {
            e *= 1.5;
            simp = simplify_closed(lp, e);
        }
        simp
    };

    let outer_simple = simplify(&loops[0]);
    if outer_simple.len() < 3 {
        return none();
    }
    let outer_area = signed_area(&outer_simple);
    let outer_sign = if outer_area > 0.0 {
        1.0
    } else if outer_area < 0.0 {
        -1.0
    } else {
        1.0
    };
    let mut verts_cell = outer_simple;

    for lp in loops.iter().skip(1) {
        if signed_area(lp).abs() < 25.0 {
            continue;
        }
        let mut hole = simplify(lp);
        if hole.len() < 3 {
            continue;
        }
        let hole_area = signed_area(&hole);
        let hole_sign = if hole_area > 0.0 {
            1.0
        } else if hole_area < 0.0 {
            -1.0
        } else {
            0.0
        };
        if hole_sign == outer_sign {
            hole.reverse();
        }
        verts_cell = bridge_hole(&verts_cell, &hole);
    }

    let mut vertices = Vec::with_capacity(verts_cell.len() * 2);
    for (px, py) in verts_cell {
        vertices.push(js_round_f64((x0f + px) * 100.0) / 100.0);
        vertices.push(js_round_f64((y0f + py) * 100.0) / 100.0);
    }
    PaintFillResult {
        status: PaintFillStatus::Ok,
        cells: flood.count,
        vertices,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn point_in_poly(verts: &[f64], x: f64, y: f64) -> bool {
        let n = verts.len() / 2;
        let mut inside = false;
        let mut j = n - 1;
        for i in 0..n {
            let xi = verts[i * 2];
            let yi = verts[i * 2 + 1];
            let xj = verts[j * 2];
            let yj = verts[j * 2 + 1];
            let intersect =
                ((yi > y) != (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi);
            if intersect {
                inside = !inside;
            }
            j = i;
        }
        inside
    }

    fn broken_square(x: f64, y: f64, side: f64, gap: f64, radius: f64) -> Vec<Vec<f64>> {
        vec![
            vec![x + gap, y, x + side - gap, y],
            vec![x + side, y + gap, x + side, y + side - gap],
            vec![x + side - gap, y + side, x + gap, y + side],
            vec![x, y + side - gap, x, y + gap],
        ]
        .into_iter()
        .map(|mut v| {
            let _ = radius;
            v.shrink_to_fit();
            v
        })
        .collect()
    }

    #[test]
    fn fills_broken_square_with_3px_gaps() {
        let segs = broken_square(400.0, 600.0, 200.0, 1.5, 2.7);
        let barriers: Vec<BarrierPolyline<'_>> = segs
            .iter()
            .map(|pts| BarrierPolyline { radius: 2.7, pts })
            .collect();
        let mut mask = Vec::new();
        let res = compute_region(&mut mask, 0, 0, 800, 1000, 500.0, 700.0, &barriers);
        assert_eq!(res.status, PaintFillStatus::Ok);
        assert!(point_in_poly(&res.vertices, 500.0, 700.0));
        assert!(!point_in_poly(&res.vertices, 300.0, 700.0));
    }

    #[test]
    fn fills_ring_and_preserves_island_hole() {
        let outer = broken_square(200.0, 200.0, 400.0, 1.0, 2.7);
        let inner = broken_square(330.0, 330.0, 140.0, 1.0, 2.7);
        let mut barriers = Vec::new();
        for pts in outer.iter().chain(inner.iter()) {
            barriers.push(BarrierPolyline { radius: 2.7, pts });
        }
        let mut mask = Vec::new();
        let res = compute_region(&mut mask, 0, 0, 800, 800, 220.0, 220.0, &barriers);
        assert_eq!(res.status, PaintFillStatus::Ok);
        assert!(point_in_poly(&res.vertices, 230.0, 300.0));
        assert!(!point_in_poly(&res.vertices, 400.0, 400.0));
    }

    #[test]
    fn rejects_open_shape_and_snaps_seed_off_barrier() {
        let segs = broken_square(400.0, 600.0, 200.0, 1.5, 2.7);
        let open_barriers: Vec<BarrierPolyline<'_>> = segs[..3]
            .iter()
            .map(|pts| BarrierPolyline { radius: 2.7, pts })
            .collect();
        let mut mask = Vec::new();
        let open = compute_region(&mut mask, 0, 0, 800, 1000, 500.0, 700.0, &open_barriers);
        assert_eq!(open.status, PaintFillStatus::Open);

        // Seed on the inner half of the top edge (still on barrier) snaps into free cell inside closed square
        let closed_barriers: Vec<BarrierPolyline<'_>> = segs
            .iter()
            .map(|pts| BarrierPolyline { radius: 2.7, pts })
            .collect();
        let snapped = compute_region(&mut mask, 0, 0, 800, 1000, 500.0, 601.0, &closed_barriers);
        assert_eq!(snapped.status, PaintFillStatus::Ok);
    }
}
