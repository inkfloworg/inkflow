  // ============================================================================
  // 14. OUTIL REMPLISSAGE (POT DE PEINTURE)
  //   Priorité 1 : un appui dans une forme fermée ou un trait à main levée fermé lui donne
  //                (ou lui retire) un remplissage vectoriel.
  //   Priorité 2 : un appui dans une zone délimitée par plusieurs traits remplit cette zone :
  //                rendu raster local (tableau d'octets, sans canvas), remplissage par lignes,
  //                tolérance aux petits trous, contour vectorisé (marching squares + Douglas-Peucker)
  //                et placé SOUS les traits sous forme de forme `regionFill`.
  // ============================================================================

  const PAINT_FILL_RASTER_MAX_SIDE = 2048;
  const PAINT_FILL_GAP_PAD = 1.5;
  const PAINT_FILL_DEFAULT_OPACITY = 0.35;
  const PAINT_FILL_CLOSE_RATIO = 0.02;

  function paintFillClampOpacity(value, fallback = PAINT_FILL_DEFAULT_OPACITY) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(0.05, Math.min(1, n));
  }

  function paintFillGetShapeOpacity(shape, legacyDefault = 0.12) {
    if (shape && shape.fillColor) return paintFillClampOpacity(shape.fillOpacity);
    return legacyDefault;
  }

  function paintFillGetShapeFillStyle(shape) {
    if (shape && shape.fillColor) {
      return hexToRgba(shape.fillColor, paintFillClampOpacity(shape.fillOpacity));
    }
    return hexToRgba((shape && shape.color) || '#1d4ed8', 0.12);
  }

  function paintFillGetStyle() {
    const color = normalizeHexColor(state.fillColor) || normalizeHexColor(state.penColor) || '#000000';
    return { color, opacity: paintFillClampOpacity(state.fillOpacity) };
  }

  // --------------------------------------------------------------------------
  // Géométrie
  // --------------------------------------------------------------------------

  function paintFillSignedArea(poly) {
    let a = 0;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      a += (poly[j].x * poly[i].y) - (poly[i].x * poly[j].y);
    }
    return a * 0.5;
  }

  function paintFillPolygonArea(poly) {
    return Math.abs(paintFillSignedArea(poly));
  }

  // Polygone fermé équivalent d'une forme géométrique (rectangle, ellipse, triangle, losange, polygone) ou null
  function paintFillGetShapePolygon(sh) {
    if (!sh) return null;
    const t = sh.type;
    if (t === 'ellipse') {
      const { cx, cy, hw, hh, angle } = getClosedShapeLocalFrame(sh);
      const cosA = Math.cos(angle), sinA = Math.sin(angle);
      const n = 72;
      const out = new Array(n);
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        const lx = Math.cos(a) * hw, ly = Math.sin(a) * hh;
        out[i] = { x: cx + lx * cosA - ly * sinA, y: cy + lx * sinA + ly * cosA };
      }
      return out;
    }
    if (t === 'rect' || t === 'roundedRect' || t === 'triangle' || t === 'diamond' || t === 'polygon') {
      const verts = getClosedShapePolygonVertices(sh);
      return verts && verts.length >= 3 ? verts : null;
    }
    return null;
  }

  // Un trait à main levée est « fermé » quand son début et sa fin sont proches (~2 % de la diagonale)
  // et qu'il enferme réellement une surface (pas un simple aller-retour).
  function paintFillIsClosedStroke(stroke) {
    if (!stroke || stroke.tool === 'highlighter' || !Array.isArray(stroke.points) || stroke.points.length < 8) return false;
    const pts = stroke.points;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    const w = maxX - minX, h = maxY - minY;
    const diag = Math.hypot(w, h);
    if (diag < 24) return false;
    const first = pts[0], last = pts[pts.length - 1];
    const endDist = Math.hypot(last.x - first.x, last.y - first.y);
    const tol = Math.min(diag * 0.06, Math.max(diag * PAINT_FILL_CLOSE_RATIO, Number(stroke.size) || 0));
    if (endDist > tol) return false;
    return paintFillPolygonArea(pts) >= 0.05 * Math.max(1, w * h);
  }

  function paintFillSameColor(a, b) {
    const na = normalizeHexColor(a), nb = normalizeHexColor(b);
    return Boolean(na && nb && na === nb);
  }

  function paintFillBuildSvgPath(points, scaleX = 1, scaleY = 1) {
    if (!Array.isArray(points) || points.length < 3) return '';
    let d = `M ${(points[0].x * scaleX).toFixed(2)} ${(points[0].y * scaleY).toFixed(2)}`;
    for (let i = 1; i < points.length; i++) {
      d += ` L ${(points[i].x * scaleX).toFixed(2)} ${(points[i].y * scaleY).toFixed(2)}`;
    }
    return `${d} Z`;
  }

  // --------------------------------------------------------------------------
  // Rendu
  // --------------------------------------------------------------------------

  function paintFillDrawRegionShape(targetCtx, shape, isSelected = false) {
    const verts = shape && shape.vertices;
    if (!Array.isArray(verts) || verts.length < 3) return;
    targetCtx.save();
    targetCtx.globalCompositeOperation = 'source-over';
    targetCtx.globalAlpha = 1;
    targetCtx.fillStyle = paintFillGetShapeFillStyle(shape);
    targetCtx.beginPath();
    targetCtx.moveTo(verts[0].x, verts[0].y);
    for (let i = 1; i < verts.length; i++) targetCtx.lineTo(verts[i].x, verts[i].y);
    targetCtx.closePath();
    targetCtx.fill('evenodd');
    if (isSelected) {
      const bb = getShapeBoundingBox(shape);
      targetCtx.strokeStyle = '#2563eb';
      targetCtx.lineWidth = 1.5;
      targetCtx.setLineDash([4, 4]);
      targetCtx.strokeRect(bb.minX - 6, bb.minY - 6, (bb.maxX - bb.minX) + 12, (bb.maxY - bb.minY) + 12);
    }
    targetCtx.restore();
  }

  // Remplissage d'un trait fermé : dessiné juste avant le trait lui-même (donc sous son contour)
  function paintFillDrawStrokeUnderlay(targetCtx, stroke) {
    const pts = stroke && stroke.points;
    const fill = stroke && stroke.fill;
    if (!fill || !fill.color || !Array.isArray(pts) || pts.length < 3) return;
    targetCtx.save();
    targetCtx.globalCompositeOperation = 'source-over';
    targetCtx.globalAlpha = paintFillClampOpacity(fill.opacity);
    targetCtx.fillStyle = fill.color;
    targetCtx.beginPath();
    targetCtx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) targetCtx.lineTo(pts[i].x, pts[i].y);
    targetCtx.closePath();
    targetCtx.fill();
    targetCtx.restore();
  }

  // --------------------------------------------------------------------------
  // Priorité 1 : objet fermé sous le point
  // --------------------------------------------------------------------------

  // Renvoie { kind: 'shape' | 'stroke', obj, area } : le plus petit objet contenant le point, à surface égale le plus haut
  function paintFillFindClosedObjectAt(page, wx, wy) {
    if (!page) return null;
    let best = null;
    const consider = (kind, obj, area, order) => {
      if (!best || area < best.area - 1e-6 || (Math.abs(area - best.area) <= 1e-6 && order > best.order)) {
        best = { kind, obj, area, order };
      }
    };
    const shapes = page.shapes || [];
    for (let i = 0; i < shapes.length; i++) {
      const sh = shapes[i];
      if (!sh) continue;
      const bb = getShapeBoundingBox(sh);
      if (wx < bb.minX || wx > bb.maxX || wy < bb.minY || wy > bb.maxY) continue;
      const poly = paintFillGetShapePolygon(sh);
      if (!poly || !pointInPolygon(wx, wy, poly)) continue;
      consider('shape', sh, paintFillPolygonArea(poly), i);
    }
    const strokes = page.strokes || [];
    for (let j = 0; j < strokes.length; j++) {
      const s = strokes[j];
      if (!s || s.tool === 'highlighter' || !Array.isArray(s.points) || s.points.length < 8) continue;
      const b = getCachedStrokeBounds(s);
      if (b && (wx < b.minX || wx > b.maxX || wy < b.minY || wy > b.maxY)) continue;
      if (!paintFillIsClosedStroke(s)) continue;
      if (!pointInPolygon(wx, wy, s.points)) continue;
      consider('stroke', s, paintFillPolygonArea(s.points), 1000000 + j);
    }
    return best;
  }

  // --------------------------------------------------------------------------
  // Priorité 2 : zone délimitée par plusieurs traits (flood fill sur un raster local)
  // --------------------------------------------------------------------------

  let paintFillMaskBuffer = null;
  const paintFillDiskCache = new Map();

  function paintFillGetDiskOffsets(radius) {
    const key = Math.round(radius * 4);
    let offs = paintFillDiskCache.get(key);
    if (offs) return offs;
    const r = key / 4;
    const R = Math.ceil(r);
    const list = [];
    for (let dy = -R; dy <= R; dy++) {
      for (let dx = -R; dx <= R; dx++) {
        if (dx * dx + dy * dy <= r * r + 0.25) list.push(dx, dy);
      }
    }
    offs = { list: Int16Array.from(list), R };
    paintFillDiskCache.set(key, offs);
    return offs;
  }

  function paintFillSampleCurve(p0, c1, c2, p3, steps = 24) {
    const out = [];
    for (let s = 0; s <= steps; s++) {
      const t = s / steps, mt = 1 - t;
      if (c2) {
        out.push({
          x: mt * mt * mt * p0.x + 3 * mt * mt * t * c1.x + 3 * mt * t * t * c2.x + t * t * t * p3.x,
          y: mt * mt * mt * p0.y + 3 * mt * mt * t * c1.y + 3 * mt * t * t * c2.y + t * t * t * p3.y
        });
      } else {
        out.push({
          x: mt * mt * p0.x + 2 * mt * t * c1.x + t * t * p3.x,
          y: mt * mt * p0.y + 2 * mt * t * c1.y + t * t * p3.y
        });
      }
    }
    return out;
  }

  // Polylignes du contour d'une forme (barrières du flood fill)
  function paintFillShapeBarrierPolylines(sh) {
    if (!sh || sh.regionFill) return [];
    const t = sh.type;
    if (t === 'line' || t === 'arrow') {
      return [[{ x: sh.x1, y: sh.y1 }, { x: sh.x2, y: sh.y2 }]];
    }
    const closed = paintFillGetShapePolygon(sh);
    if (closed) return [[...closed, closed[0]]];
    if (t === 'polyline') {
      const v = getShapeVertices(sh);
      return v && v.length >= 2 ? [v] : [];
    }
    if (t === 'elbowArrow') {
      const midY = Number.isFinite(sh.elbowMidY) ? sh.elbowMidY : (sh.y1 + sh.y2) * 0.5;
      return [[{ x: sh.x1, y: sh.y1 }, { x: sh.x1, y: midY }, { x: sh.x2, y: midY }, { x: sh.x2, y: sh.y2 }]];
    }
    if (t === 'curvedArrow') {
      const p0 = { x: sh.x1, y: sh.y1 }, p3 = { x: sh.x2, y: sh.y2 };
      if (sh.curveCtrl && Number.isFinite(sh.curveCtrl.x) && Number.isFinite(sh.curveCtrl.y)) {
        return [paintFillSampleCurve(p0, sh.curveCtrl, null, p3)];
      }
      const dy = sh.y2 - sh.y1;
      return [paintFillSampleCurve(p0, { x: sh.x1, y: sh.y1 + dy * 0.65 }, { x: sh.x2, y: sh.y2 - dy * 0.65 }, p3)];
    }
    if (t === 'arc') {
      const v = getShapeVertices(sh);
      return v && v.length >= 4 ? [paintFillSampleCurve(v[0], v[1], v[2], v[3])] : [];
    }
    return [];
  }

  function paintFillStampPolyline(mask, W, H, x0, y0, pts, radius) {
    const disk = paintFillGetDiskOffsets(radius);
    const offs = disk.list;
    const R = disk.R;
    const stampAt = (px, py) => {
      const ci = Math.floor(px - x0), cj = Math.floor(py - y0);
      if (ci < -R || cj < -R || ci >= W + R || cj >= H + R) return;
      for (let k = 0; k < offs.length; k += 2) {
        const x = ci + offs[k], y = cj + offs[k + 1];
        if (x >= 0 && y >= 0 && x < W && y < H) mask[y * W + x] = 1;
      }
    };
    if (pts.length === 1) {
      stampAt(pts[0].x, pts[0].y);
      return;
    }
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const dx = b.x - a.x, dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      // Segment entièrement hors fenêtre : ignoré
      if (Math.max(a.x, b.x) + radius < x0 || Math.min(a.x, b.x) - radius > x0 + W ||
        Math.max(a.y, b.y) + radius < y0 || Math.min(a.y, b.y) - radius > y0 + H) continue;
      const steps = Math.max(1, Math.ceil(len));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        stampAt(a.x + dx * t, a.y + dy * t);
      }
    }
  }

  // Fenêtre monde du raster : la page bornée, ou l'étendue du contenu (+ marge) sur une page infinie,
  // plafonnée à PAINT_FILL_RASTER_MAX_SIDE de côté et centrée sur le point touché
  function paintFillComputeWindow(page, wx, wy) {
    let minX, minY, maxX, maxY;
    if (isBoundedPage(page)) {
      const pb = getPageBounds(page);
      minX = 0; minY = 0; maxX = pb.width; maxY = pb.height;
    } else {
      minX = wx; minY = wy; maxX = wx; maxY = wy;
      const strokes = page.strokes || [];
      for (let i = 0; i < strokes.length; i++) {
        const s = strokes[i];
        if (!s || s.tool === 'highlighter') continue;
        const b = getCachedStrokeBounds(s);
        if (!b) continue;
        if (b.minX < minX) minX = b.minX;
        if (b.minY < minY) minY = b.minY;
        if (b.maxX > maxX) maxX = b.maxX;
        if (b.maxY > maxY) maxY = b.maxY;
      }
      const shapes = page.shapes || [];
      for (let i = 0; i < shapes.length; i++) {
        const sh = shapes[i];
        if (!sh || sh.regionFill) continue;
        const b = getShapeBoundingBox(sh);
        if (b.minX < minX) minX = b.minX;
        if (b.minY < minY) minY = b.minY;
        if (b.maxX > maxX) maxX = b.maxX;
        if (b.maxY > maxY) maxY = b.maxY;
      }
      minX -= 32; minY -= 32; maxX += 32; maxY += 32;
    }
    const clampAxis = (lo, hi, center) => {
      if (hi - lo <= PAINT_FILL_RASTER_MAX_SIDE) return [lo, hi];
      let nlo = center - PAINT_FILL_RASTER_MAX_SIDE / 2;
      nlo = Math.max(lo, Math.min(hi - PAINT_FILL_RASTER_MAX_SIDE, nlo));
      return [nlo, nlo + PAINT_FILL_RASTER_MAX_SIDE];
    };
    const [lx, hx] = clampAxis(minX, maxX, wx);
    const [ly, hy] = clampAxis(minY, maxY, wy);
    const x0 = Math.floor(lx), y0 = Math.floor(ly);
    return {
      x0,
      y0,
      W: Math.max(8, Math.min(PAINT_FILL_RASTER_MAX_SIDE, Math.ceil(hx) - x0)),
      H: Math.max(8, Math.min(PAINT_FILL_RASTER_MAX_SIDE, Math.ceil(hy) - y0))
    };
  }

  // Remplissage par lignes (4-connexité). 0 = libre, 1 = barrière, 2 = rempli.
  // Retourne null si la zone touche le bord de la fenêtre (zone non fermée).
  function paintFillScanlineFlood(mask, W, H, sx, sy) {
    let stack = new Int32Array(4096);
    let sp = 0;
    const push = (x, y) => {
      if (sp + 2 > stack.length) {
        const bigger = new Int32Array(stack.length * 2);
        bigger.set(stack);
        stack = bigger;
      }
      stack[sp++] = x;
      stack[sp++] = y;
    };
    let count = 0, minX = sx, maxX = sx, minY = sy, maxY = sy;
    push(sx, sy);
    while (sp > 0) {
      const y = stack[--sp];
      const x = stack[--sp];
      const row = y * W;
      if (mask[row + x] !== 0) continue;
      let xl = x;
      while (xl > 0 && mask[row + xl - 1] === 0) xl--;
      let xr = x;
      while (xr < W - 1 && mask[row + xr + 1] === 0) xr++;
      if (xl === 0 || xr === W - 1 || y === 0 || y === H - 1) return null;
      for (let i = xl; i <= xr; i++) mask[row + i] = 2;
      count += xr - xl + 1;
      if (xl < minX) minX = xl;
      if (xr > maxX) maxX = xr;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      for (let dy = -1; dy <= 1; dy += 2) {
        const ny = y + dy;
        if (ny < 0 || ny >= H) continue;
        const nrow = ny * W;
        let inSpan = false;
        for (let i = xl; i <= xr; i++) {
          if (mask[nrow + i] === 0) {
            if (!inSpan) { push(i, ny); inSpan = true; }
          } else {
            inSpan = false;
          }
        }
      }
    }
    return { count, minX, maxX, minY, maxY };
  }

  // Dilatation 4-voisins de la zone remplie (compense la marge de tolérance ajoutée aux barrières)
  function paintFillDilateFilled(mask, W, H, box, passes) {
    let { minX, maxX, minY, maxY } = box;
    for (let p = 0; p < passes; p++) {
      const x0 = Math.max(0, minX - 1), x1 = Math.min(W - 1, maxX + 1);
      const y0 = Math.max(0, minY - 1), y1 = Math.min(H - 1, maxY + 1);
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const i = y * W + x;
          if (mask[i] === 2 || mask[i] === 3) continue;
          if ((x > 0 && mask[i - 1] === 2) || (x < W - 1 && mask[i + 1] === 2) ||
            (y > 0 && mask[i - W] === 2) || (y < H - 1 && mask[i + W] === 2)) {
            mask[i] = 3;
          }
        }
      }
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const i = y * W + x;
          if (mask[i] === 3) mask[i] = 2;
        }
      }
      minX = x0; maxX = x1; minY = y0; maxY = y1;
    }
    return { minX, maxX, minY, maxY };
  }

  // Marching squares sur le masque (valeur 2 = intérieur) : boucles fermées en coordonnées de cellules
  function paintFillMarchingSquares(mask, W, H, box) {
    const inside = (x, y) => (x >= 0 && y >= 0 && x < W && y < H && mask[y * W + x] === 2 ? 1 : 0);
    const KY = 2 * H + 16;
    const keyOf = (X, Y) => (X + 4) * KY + (Y + 4);
    const adj = new Map();
    const link = (a, b) => {
      let ea = adj.get(a);
      if (!ea) { ea = []; adj.set(a, ea); }
      ea.push(b);
      let eb = adj.get(b);
      if (!eb) { eb = []; adj.set(b, eb); }
      eb.push(a);
    };
    for (let j = box.minY - 1; j <= box.maxY; j++) {
      for (let i = box.minX - 1; i <= box.maxX; i++) {
        const a = inside(i, j), b = inside(i + 1, j), c = inside(i + 1, j + 1), d = inside(i, j + 1);
        const idx = a | (b << 1) | (c << 2) | (d << 3);
        if (idx === 0 || idx === 15) continue;
        const T = keyOf(2 * i + 1, 2 * j);
        const R = keyOf(2 * i + 2, 2 * j + 1);
        const B = keyOf(2 * i + 1, 2 * j + 2);
        const L = keyOf(2 * i, 2 * j + 1);
        switch (idx) {
          case 1: case 14: link(L, T); break;
          case 2: case 13: link(T, R); break;
          case 4: case 11: link(R, B); break;
          case 8: case 7: link(B, L); break;
          case 3: case 12: link(L, R); break;
          case 6: case 9: link(T, B); break;
          case 5: link(L, T); link(R, B); break;
          case 10: link(T, R); link(B, L); break;
          default: break;
        }
      }
    }
    const toPoint = (key) => {
      const X = Math.floor(key / KY) - 4;
      const Y = (key % KY) - 4;
      return { x: X / 2 + 0.5, y: Y / 2 + 0.5 };
    };
    const visited = new Set();
    const loops = [];
    for (const start of adj.keys()) {
      if (visited.has(start)) continue;
      const loop = [];
      let prev = -1, cur = start;
      for (let guard = 0; guard < 4000000; guard++) {
        visited.add(cur);
        loop.push(toPoint(cur));
        const nbrs = adj.get(cur);
        let next = nbrs[0];
        if (next === prev && nbrs.length > 1) next = nbrs[1];
        if (next === start) break;
        if (visited.has(next)) break;
        prev = cur;
        cur = next;
      }
      if (loop.length >= 3) loops.push(loop);
    }
    return loops;
  }

  function paintFillPerpDist(p, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    if (l2 < 1e-12) return Math.hypot(p.x - a.x, p.y - a.y);
    return Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / Math.sqrt(l2);
  }

  // Douglas-Peucker itératif sur une polyligne ouverte
  function paintFillRdpOpen(pts, eps) {
    const n = pts.length;
    if (n <= 2) return pts.slice();
    const keep = new Uint8Array(n);
    keep[0] = 1;
    keep[n - 1] = 1;
    const stack = [0, n - 1];
    while (stack.length) {
      const hi = stack.pop();
      const lo = stack.pop();
      let maxD = -1, idx = -1;
      for (let i = lo + 1; i < hi; i++) {
        const d = paintFillPerpDist(pts[i], pts[lo], pts[hi]);
        if (d > maxD) { maxD = d; idx = i; }
      }
      if (maxD > eps && idx > 0) {
        keep[idx] = 1;
        stack.push(lo, idx, idx, hi);
      }
    }
    const out = [];
    for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i]);
    return out;
  }

  // Douglas-Peucker sur une boucle fermée : découpe en deux chaînes à partir du point le plus éloigné du premier
  function paintFillSimplifyClosed(loop, eps) {
    if (loop.length <= 4) return loop.slice();
    let far = 0, farD = -1;
    for (let i = 1; i < loop.length; i++) {
      const d = Math.hypot(loop[i].x - loop[0].x, loop[i].y - loop[0].y);
      if (d > farD) { farD = d; far = i; }
    }
    const first = paintFillRdpOpen(loop.slice(0, far + 1), eps);
    const second = paintFillRdpOpen([...loop.slice(far), loop[0]], eps);
    return [...first.slice(0, -1), ...second.slice(0, -1)];
  }

  // Relie un trou au contour extérieur par un pont de largeur nulle : un seul tableau de sommets (règles pair-impair ET non nulle)
  function paintFillBridgeHole(outer, hole) {
    let bi = 0, bj = 0, bd = Infinity;
    for (let i = 0; i < outer.length; i++) {
      for (let j = 0; j < hole.length; j++) {
        const d = (outer[i].x - hole[j].x) ** 2 + (outer[i].y - hole[j].y) ** 2;
        if (d < bd) { bd = d; bi = i; bj = j; }
      }
    }
    const out = [];
    for (let i = 0; i <= bi; i++) out.push(outer[i]);
    for (let k = 0; k < hole.length; k++) out.push(hole[(bj + k) % hole.length]);
    out.push(hole[bj]);
    out.push(outer[bi]);
    for (let i = bi + 1; i < outer.length; i++) out.push(outer[i]);
    return out;
  }

  /**
   * Calcule le contour de la zone fermée contenant (wx, wy).
   * Retourne { status: 'ok' | 'open' | 'none', vertices, ms, gridW, gridH, cells }.
   *  - 'open' : la zone touche le bord de la fenêtre de calcul (zone non fermée)
   *  - 'none' : point sur un trait, zone trop petite ou aucun contour exploitable
   */
  function paintFillComputeRegion(page, wx, wy) {
    const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const finish = (res) => {
      const t1 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      res.ms = t1 - t0;
      return res;
    };
    if (!page) return finish({ status: 'none' });
    const win = paintFillComputeWindow(page, wx, wy);
    const { x0, y0, W, H } = win;

    // 1. Collecte des barrières : traits (hors surligneur) et contours des formes de la fenêtre
    const wMaxX = x0 + W, wMaxY = y0 + H;
    const barriers = [];
    const strokes = typeof queryPageStrokesInRect === 'function'
      ? queryPageStrokesInRect(page, x0, y0, wMaxX, wMaxY, false)
      : (page.strokes || []);
    for (let i = 0; i < strokes.length; i++) {
      const s = strokes[i];
      if (!s || s.tool === 'highlighter' || !Array.isArray(s.points) || s.points.length === 0) continue;
      const b = getCachedStrokeBounds(s);
      if (b && (b.maxX < x0 || b.minX > wMaxX || b.maxY < y0 || b.minY > wMaxY)) continue;
      const r = Math.max(0.75, (Number(s.size) || 4) * 0.4) + PAINT_FILL_GAP_PAD;
      barriers.push({ pts: s.points, r });
    }
    const shapes = page.shapes || [];
    for (let i = 0; i < shapes.length; i++) {
      const sh = shapes[i];
      if (!sh || sh.regionFill) continue;
      const bb = getShapeBoundingBox(sh);
      if (bb.maxX < x0 || bb.minX > wMaxX || bb.maxY < y0 || bb.minY > wMaxY) continue;
      const r = Math.max(0.75, (Number(sh.size) || 3) * 0.5) + PAINT_FILL_GAP_PAD;
      const polylines = paintFillShapeBarrierPolylines(sh);
      for (let k = 0; k < polylines.length; k++) barriers.push({ pts: polylines[k], r });
    }

    // Accélération Rust/WebAssembly (repli transparent sur le chemin JS ci-dessous si indisponible)
    if (typeof wasmPaintFillComputeRegion === 'function') {
      const wasmRes = wasmPaintFillComputeRegion(x0, y0, W, H, wx, wy, barriers);
      if (wasmRes) return finish(wasmRes);
    }

    const total = W * H;
    if (!paintFillMaskBuffer || paintFillMaskBuffer.length < total) {
      paintFillMaskBuffer = new Uint8Array(total);
    } else {
      paintFillMaskBuffer.fill(0, 0, total);
    }
    const mask = paintFillMaskBuffer;
    for (let i = 0; i < barriers.length; i++) {
      paintFillStampPolyline(mask, W, H, x0, y0, barriers[i].pts, barriers[i].r);
    }

    // 2. Cellule de départ (un appui sur un trait est replacé sur la cellule libre la plus proche)
    let sx = Math.floor(wx - x0), sy = Math.floor(wy - y0);
    if (sx < 0 || sy < 0 || sx >= W || sy >= H) return finish({ status: 'none' });
    if (mask[sy * W + sx] !== 0) {
      let found = false;
      for (let ring = 1; ring <= 6 && !found; ring++) {
        let bestD = Infinity, bx = 0, by = 0;
        for (let dy = -ring; dy <= ring; dy++) {
          for (let dx = -ring; dx <= ring; dx++) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
            const x = sx + dx, y = sy + dy;
            if (x < 0 || y < 0 || x >= W || y >= H || mask[y * W + x] !== 0) continue;
            const d = dx * dx + dy * dy;
            if (d < bestD) { bestD = d; bx = x; by = y; }
          }
        }
        if (bestD < Infinity) { sx = bx; sy = by; found = true; }
      }
      if (!found) return finish({ status: 'none' });
    }

    // 3. Remplissage ; touche le bord = zone non fermée
    const flood = paintFillScanlineFlood(mask, W, H, sx, sy);
    if (!flood) return finish({ status: 'open', gridW: W, gridH: H });
    if (flood.count < 12) return finish({ status: 'none', gridW: W, gridH: H });

    // 4. Contour : dilatation (tolérance) -> marching squares -> Douglas-Peucker
    const box = paintFillDilateFilled(mask, W, H, flood, 2);
    const loops = paintFillMarchingSquares(mask, W, H, box);
    if (loops.length === 0) return finish({ status: 'none', gridW: W, gridH: H });
    loops.sort((a, b) => paintFillPolygonArea(b) - paintFillPolygonArea(a));
    let eps = 0.7;
    const simplify = (loop) => {
      let simp = paintFillSimplifyClosed(loop, eps);
      let e = eps;
      while (simp.length > 400 && e < 8) {
        e *= 1.5;
        simp = paintFillSimplifyClosed(loop, e);
      }
      return simp;
    };
    const outerSimple = simplify(loops[0]);
    if (outerSimple.length < 3) return finish({ status: 'none', gridW: W, gridH: H });
    const outerSign = Math.sign(paintFillSignedArea(outerSimple)) || 1;
    let vertsCell = outerSimple;
    for (let h = 1; h < loops.length; h++) {
      if (paintFillPolygonArea(loops[h]) < 25) continue;
      let hole = simplify(loops[h]);
      if (hole.length < 3) continue;
      // Sens opposé au contour extérieur (règle non nulle)
      if (Math.sign(paintFillSignedArea(hole)) === outerSign) hole = hole.slice().reverse();
      vertsCell = paintFillBridgeHole(vertsCell, hole);
    }
    const vertices = vertsCell.map((p) => ({
      x: Math.round((x0 + p.x) * 100) / 100,
      y: Math.round((y0 + p.y) * 100) / 100
    }));
    return finish({ status: 'ok', vertices, gridW: W, gridH: H, cells: flood.count });
  }

  // --------------------------------------------------------------------------
  // Application de l'outil
  // --------------------------------------------------------------------------

  function paintFillCommit(page) {
    page.updatedAt = Date.now();
    invalidateStaticInkCache();
    renderScene();
    if (typeof renderActiveCanvasOnly === 'function') renderActiveCanvasOnly();
    scheduleSaveActivePage(page);
  }

  function paintFillApplyToObject(page, hit, style) {
    const obj = hit.obj;
    let action;
    pushHistorySnapshot(page);
    if (hit.kind === 'shape') {
      const has = Boolean(obj.filled && obj.fillColor);
      const same = has && paintFillSameColor(obj.fillColor, style.color) &&
        Math.abs(paintFillClampOpacity(obj.fillOpacity) - style.opacity) < 0.005;
      if (same) {
        if (obj.regionFill) {
          page.shapes = (page.shapes || []).filter((s) => s !== obj);
        } else {
          obj.filled = false;
          delete obj.fillColor;
          delete obj.fillOpacity;
        }
        action = 'removed';
      } else {
        obj.filled = true;
        obj.fillColor = style.color;
        obj.fillOpacity = style.opacity;
        action = has ? 'recolored' : 'filled';
      }
    } else {
      const has = Boolean(obj.fill && obj.fill.color);
      const same = has && paintFillSameColor(obj.fill.color, style.color) &&
        Math.abs(paintFillClampOpacity(obj.fill.opacity) - style.opacity) < 0.005;
      if (same) {
        delete obj.fill;
        action = 'removed';
      } else {
        obj.fill = { color: style.color, opacity: style.opacity };
        action = has ? 'recolored' : 'filled';
      }
    }
    paintFillCommit(page);
    return { action, kind: hit.kind, target: obj };
  }

  function paintFillApplyRegion(page, wx, wy, style) {
    const region = paintFillComputeRegion(page, wx, wy);
    if (region.status === 'open') {
      showToast('Zone non fermée', 'info', 'paint-fill-open');
      return { action: 'open', ms: region.ms };
    }
    if (region.status !== 'ok') {
      return { action: 'none', ms: region.ms };
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < region.vertices.length; i++) {
      const v = region.vertices[i];
      if (v.x < minX) minX = v.x;
      if (v.y < minY) minY = v.y;
      if (v.x > maxX) maxX = v.x;
      if (v.y > maxY) maxY = v.y;
    }
    pushHistorySnapshot(page);
    if (!Array.isArray(page.shapes)) page.shapes = [];
    const shape = {
      id: createUid('sh'),
      type: 'polygon',
      regionFill: true,
      x1: minX,
      y1: minY,
      x2: maxX,
      y2: maxY,
      vertices: region.vertices,
      color: style.color,
      size: 1,
      lineStyle: 'solid',
      filled: true,
      fillColor: style.color,
      fillOpacity: style.opacity
    };
    // Sous toutes les autres formes ; les traits sont de toute façon dessinés au-dessus des formes
    page.shapes.unshift(shape);
    paintFillCommit(page);
    return { action: 'region', shape, ms: region.ms };
  }

  // Appui de l'outil Remplissage au point monde (wx, wy)
  function paintFillApplyAt(wx, wy, pageArg = null) {
    const page = pageArg || getActivePage();
    if (!page || state.readOnlyMode) return { action: 'none' };
    const style = paintFillGetStyle();
    const hit = paintFillFindClosedObjectAt(page, wx, wy);
    if (hit) return paintFillApplyToObject(page, hit, style);
    return paintFillApplyRegion(page, wx, wy, style);
  }

  // Curseur d'opacité de la sous-barre d'options
  function initPaintFillTool() {
    if (!dom.fillOpacitySlider || typeof dom.fillOpacitySlider.addEventListener !== 'function') return;
    dom.fillOpacitySlider.addEventListener('input', () => {
      const pct = Math.max(5, Math.min(100, Number(dom.fillOpacitySlider.value) || 35));
      state.fillOpacity = pct / 100;
      if (dom.fillOpacityValue) dom.fillOpacityValue.textContent = `${pct}%`;
      if (dom.activeToolSummaryText && state.tool === 'fill') dom.activeToolSummaryText.textContent = `${pct}%`;
      saveToolMemoryToStorage();
    });
  }

  initPaintFillTool();

  if (typeof window !== 'undefined' && window.__plumeStudioApi) {
    Object.assign(window.__plumeStudioApi, {
      paintFillApplyAt,
      paintFillComputeRegion,
      paintFillFindClosedObjectAt,
      paintFillIsClosedStroke,
      paintFillGetShapePolygon,
      paintFillDrawRegionShape,
      paintFillDrawStrokeUnderlay,
      recolorLassoSelection,
      applyRemoteNotebookPayloadLocally,
      PAINT_FILL_RASTER_MAX_SIDE
    });
  }
