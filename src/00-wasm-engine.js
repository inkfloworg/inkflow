  // ============================================================================
  // 0. PONT MOTEUR RUST -> WEBASSEMBLY v2 (AVEC REPLI JS 100 % TRANSPARENT)
  // ============================================================================

  const INKFLOW_WASM_ABI_VERSION = 2;
  let inkflowWasmEnabled = true;
  let _inkflowWasmTextDecoder = null;

  function decodeWasmAscii(memoryBuffer, bytePtr, byteLen) {
    if (!byteLen) return '';
    const bytes = new Uint8Array(memoryBuffer, bytePtr, byteLen);
    if (!_inkflowWasmTextDecoder && typeof TextDecoder !== 'undefined') {
      try { _inkflowWasmTextDecoder = new TextDecoder('utf-8'); } catch (_) {}
    }
    if (_inkflowWasmTextDecoder) return _inkflowWasmTextDecoder.decode(bytes);
    let str = '';
    for (let i = 0; i < byteLen; i += 8192) {
      const end = Math.min(byteLen, i + 8192);
      str += String.fromCharCode.apply(null, bytes.subarray(i, end));
    }
    return str;
  }

  function getInkflowWasmExports() {
    if (!inkflowWasmEnabled) return null;
    try {
      const g = typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : null);
      const loader = g && g.__INKFLOW_WASM_LOADER__;
      if (!loader || !loader.ready || !loader.exports) return null;
      const ex = loader.exports;
      if (typeof ex.inkflow_engine_version !== 'function' || ex.inkflow_engine_version() !== INKFLOW_WASM_ABI_VERSION) {
        return null;
      }
      return ex;
    } catch (_) {
      return null;
    }
  }

  function setInkflowWasmEnabled(enabled) {
    inkflowWasmEnabled = Boolean(enabled);
    return inkflowWasmEnabled;
  }

  function getInkflowWasmStatus() {
    let ready = false;
    let version = 0;
    try {
      const g = typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : null);
      const loader = g && g.__INKFLOW_WASM_LOADER__;
      ready = Boolean(loader && loader.ready && loader.exports);
      if (ready && typeof loader.exports.inkflow_engine_version === 'function') {
        version = loader.exports.inkflow_engine_version();
      }
    } catch (_) {
      ready = false;
      version = 0;
    }
    return {
      enabled: inkflowWasmEnabled,
      ready,
      version,
      backend: (inkflowWasmEnabled && ready && version === INKFLOW_WASM_ABI_VERSION) ? 'rust-wasm' : 'js'
    };
  }

  function wasmPaintFillComputeRegion(x0, y0, W, H, wx, wy, barriers) {
    const ex = getInkflowWasmExports();
    if (!ex || !Array.isArray(barriers)) return null;
    try {
      let totalFloats = 7;
      for (let i = 0; i < barriers.length; i++) {
        const b = barriers[i];
        if (!b || !Array.isArray(b.pts) || b.pts.length === 0) continue;
        totalFloats += 2 + b.pts.length * 2;
      }
      const inPtr = ex.wasm_input_f64_ptr(totalFloats);
      const inp = new Float64Array(ex.memory.buffer, inPtr, totalFloats);
      inp[0] = x0;
      inp[1] = y0;
      inp[2] = W;
      inp[3] = H;
      inp[4] = wx;
      inp[5] = wy;
      let validCount = 0;
      let cursor = 7;
      for (let i = 0; i < barriers.length; i++) {
        const b = barriers[i];
        if (!b || !Array.isArray(b.pts) || b.pts.length === 0) continue;
        const pts = b.pts;
        inp[cursor++] = b.r;
        inp[cursor++] = pts.length;
        for (let k = 0; k < pts.length; k++) {
          inp[cursor++] = pts[k].x;
          inp[cursor++] = pts[k].y;
        }
        validCount++;
      }
      inp[6] = validCount;

      const outLen = ex.wasm_paint_fill_compute(cursor);
      if (outLen < 3) return null;
      const outPtr = ex.wasm_output_f64_ptr();
      // Relit toujours exports.memory.buffer après l'appel WASM (memory.grow invalide les anciennes vues)
      const out = new Float64Array(ex.memory.buffer, outPtr, outLen);
      const statusCode = out[0] | 0;
      if (statusCode === 2) return { status: 'open', gridW: W, gridH: H };
      if (statusCode !== 1) return { status: 'none', gridW: W, gridH: H };
      const cells = out[1] | 0;
      const vCount = out[2] | 0;
      if (vCount < 3 || 3 + vCount * 2 > outLen) return { status: 'none', gridW: W, gridH: H };
      const vertices = new Array(vCount);
      for (let i = 0; i < vCount; i++) {
        vertices[i] = { x: out[3 + i * 2], y: out[4 + i * 2] };
      }
      return { status: 'ok', vertices, gridW: W, gridH: H, cells };
    } catch (_) {
      return null;
    }
  }

  function packStrokeParamsAndPointsIntoWasm(ex, raw, size, smoothing, thinning, liveStabilized, isHl, isBallpoint, tipSharpness) {
    const count = raw.length;
    const totalFloats = 8 + count * 4;
    const inPtr = ex.wasm_input_f64_ptr(totalFloats);
    const inp = new Float64Array(ex.memory.buffer, inPtr, totalFloats);
    inp[0] = size;
    inp[1] = smoothing;
    inp[2] = thinning;
    inp[3] = liveStabilized ? 1 : 0;
    inp[4] = isHl ? 1 : 0;
    inp[5] = isBallpoint ? 1 : 0;
    inp[6] = tipSharpness;
    inp[7] = count;
    let cursor = 8;
    for (let i = 0; i < count; i++) {
      const p = raw[i];
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
        inp[cursor++] = NaN;
        inp[cursor++] = NaN;
        inp[cursor++] = 0.5;
        inp[cursor++] = i * 4;
        continue;
      }
      inp[cursor++] = p.x;
      inp[cursor++] = p.y;
      inp[cursor++] = (typeof p.pressure === 'number' && Number.isFinite(p.pressure)) ? p.pressure : 0.5;
      inp[cursor++] = (typeof p.t === 'number' && Number.isFinite(p.t)) ? p.t : i * 4;
    }
    return totalFloats;
  }

  function wasmPrepareSmoothedSamples(raw, size, smoothing, thinning, liveStabilized, isHl, isBallpoint, tipSharpness) {
    const ex = getInkflowWasmExports();
    if (!ex || !Array.isArray(raw) || raw.length === 0) return null;
    try {
      const totalFloats = packStrokeParamsAndPointsIntoWasm(
        ex, raw, size, smoothing, thinning, liveStabilized, isHl, isBallpoint, tipSharpness
      );
      const outLen = ex.wasm_prepare_smoothed_samples(totalFloats);
      if (outLen < 1) return [];
      const outPtr = ex.wasm_output_f64_ptr();
      const out = new Float64Array(ex.memory.buffer, outPtr, outLen);
      const sampleCount = out[0] | 0;
      if (sampleCount <= 0 || 1 + sampleCount * 3 > outLen) return [];
      const samples = new Array(sampleCount);
      for (let i = 0; i < sampleCount; i++) {
        const b = 1 + i * 3;
        samples[i] = { x: out[b], y: out[b + 1], r: out[b + 2] };
      }
      return samples;
    } catch (_) {
      return null;
    }
  }

  function wasmBuildStrokeRibbonGeometry(raw, size, smoothing, thinning, liveStabilized, isHl, isBallpoint, tipSharpness) {
    const ex = getInkflowWasmExports();
    if (!ex || !Array.isArray(raw) || raw.length === 0) return null;
    try {
      const totalFloats = packStrokeParamsAndPointsIntoWasm(
        ex, raw, size, smoothing, thinning, liveStabilized, isHl, isBallpoint, tipSharpness
      );
      const outLen = ex.wasm_build_stroke_ribbon_geometry(totalFloats);
      if (outLen < 2) return null;
      const outPtr = ex.wasm_output_f64_ptr();
      const out = new Float64Array(ex.memory.buffer, outPtr, outLen);
      const sampleCount = out[0] | 0;
      const qCountIdx = 1 + sampleCount * 3;
      if (sampleCount < 0 || qCountIdx >= outLen) return null;
      const quadCount = out[qCountIdx] | 0;
      const qStart = qCountIdx + 1;
      if (quadCount < 0 || qStart + quadCount * 8 > outLen) return null;
      return {
        sampleCount,
        samples: out.subarray(1, qCountIdx),
        quadCount,
        quads: out.subarray(qStart, qStart + quadCount * 8)
      };
    } catch (_) {
      return null;
    }
  }

  function wasmBuildStrokeSvgPathData(raw, size, smoothing, thinning, liveStabilized, isHl, isBallpoint, tipSharpness) {
    const ex = getInkflowWasmExports();
    if (!ex || !Array.isArray(raw) || raw.length === 0) return null;
    try {
      const totalFloats = packStrokeParamsAndPointsIntoWasm(
        ex, raw, size, smoothing, thinning, liveStabilized, isHl, isBallpoint, tipSharpness
      );
      const byteLen = ex.wasm_build_stroke_svg_path_data(totalFloats);
      if (byteLen <= 0) return '';
      const outPtr = ex.wasm_output_u8_ptr();
      return decodeWasmAscii(ex.memory.buffer, outPtr, byteLen);
    } catch (_) {
      return null;
    }
  }

  function wasmRdpSimplify(pts, eps) {
    const ex = getInkflowWasmExports();
    if (!ex || !Array.isArray(pts) || pts.length <= 2) return null;
    try {
      const n = pts.length;
      const inPtr = ex.wasm_input_f64_ptr(n * 2);
      const inp = new Float64Array(ex.memory.buffer, inPtr, n * 2);
      for (let i = 0; i < n; i++) {
        inp[i * 2] = pts[i].x;
        inp[i * 2 + 1] = pts[i].y;
      }
      const keptLen = ex.wasm_rdp_simplify(n, eps);
      if (keptLen <= 0) return null;
      const outPtr = ex.wasm_output_u32_ptr();
      const idx = new Uint32Array(ex.memory.buffer, outPtr, keptLen);
      const out = new Array(keptLen);
      for (let i = 0; i < keptLen; i++) {
        out[i] = pts[idx[i]];
      }
      return out;
    } catch (_) {
      return null;
    }
  }

  function wasmFnv1aDualHex(str) {
    const ex = getInkflowWasmExports();
    if (!ex || typeof str !== 'string') return null;
    try {
      const len = str.length;
      const inPtr = ex.wasm_input_u16_ptr(len);
      const inp = new Uint16Array(ex.memory.buffer, inPtr, len);
      for (let i = 0; i < len; i++) {
        inp[i] = str.charCodeAt(i);
      }
      const packed = ex.wasm_fnv1a_dual_utf16(len);
      const h1 = Number((packed >> 32n) & 0xffffffffn) >>> 0;
      const h2 = Number(packed & 0xffffffffn) >>> 0;
      return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
    } catch (_) {
      return null;
    }
  }

  function wasmHashStrokePoints(h1, h2, idx, pts) {
    const ex = getInkflowWasmExports();
    if (!ex || !Array.isArray(pts) || pts.length === 0) return null;
    try {
      const n = pts.length;
      const inPtr = ex.wasm_input_f64_ptr(n * 3);
      const inp = new Float64Array(ex.memory.buffer, inPtr, n * 3);
      let cursor = 0;
      for (let i = 0; i < n; i++) {
        const pt = pts[i];
        inp[cursor++] = pt.x || 0;
        inp[cursor++] = pt.y || 0;
        inp[cursor++] = pt.pressure ?? 0.5;
      }
      const outLen = ex.wasm_hash_stroke_points(h1 >>> 0, h2 >>> 0, idx >>> 0, n);
      if (outLen < 3) return null;
      const outPtr = ex.wasm_output_u32_ptr();
      const out = new Uint32Array(ex.memory.buffer, outPtr, 3);
      return { h1: out[0] | 0, h2: out[1] | 0, idx: out[2] | 0 };
    } catch (_) {
      return null;
    }
  }

  function packStrokesIntoWasm(ex, startOffset, strokes) {
    let total = startOffset + 1;
    for (let i = 0; i < strokes.length; i++) {
      const pts = (strokes[i] && strokes[i].points) || [];
      total += 1 + pts.length * 2;
    }
    return total;
  }

  function writePackedStrokes(inp, cursor, strokes) {
    inp[cursor++] = strokes.length;
    for (let i = 0; i < strokes.length; i++) {
      const pts = (strokes[i] && strokes[i].points) || [];
      inp[cursor++] = pts.length;
      for (let k = 0; k < pts.length; k++) {
        inp[cursor++] = pts[k].x;
        inp[cursor++] = pts[k].y;
      }
    }
    return cursor;
  }

  function wasmLassoSelectStrokes(polygon, strokes) {
    const ex = getInkflowWasmExports();
    if (!ex || !Array.isArray(polygon) || polygon.length < 3 || !Array.isArray(strokes)) return null;
    try {
      const polyLen = polygon.length;
      const totalFloats = packStrokesIntoWasm(ex, polyLen * 2, strokes);
      const inPtr = ex.wasm_input_f64_ptr(totalFloats);
      const inp = new Float64Array(ex.memory.buffer, inPtr, totalFloats);
      let cursor = 0;
      for (let i = 0; i < polyLen; i++) {
        inp[cursor++] = polygon[i].x;
        inp[cursor++] = polygon[i].y;
      }
      cursor = writePackedStrokes(inp, cursor, strokes);
      const hitCount = ex.wasm_lasso_select_strokes(polyLen, cursor);
      if (hitCount <= 0) return [];
      const outPtr = ex.wasm_output_u32_ptr();
      return Array.from(new Uint32Array(ex.memory.buffer, outPtr, hitCount));
    } catch (_) {
      return null;
    }
  }

  function wasmEraserHitStrokes(wx, wy, radius, strokes) {
    const ex = getInkflowWasmExports();
    if (!ex || !Array.isArray(strokes) || strokes.length === 0) return null;
    try {
      const totalFloats = packStrokesIntoWasm(ex, 0, strokes);
      const inPtr = ex.wasm_input_f64_ptr(totalFloats);
      const inp = new Float64Array(ex.memory.buffer, inPtr, totalFloats);
      const cursor = writePackedStrokes(inp, 0, strokes);
      const hitCount = ex.wasm_eraser_hit_strokes(wx, wy, radius, cursor);
      if (hitCount <= 0) return [];
      const outPtr = ex.wasm_output_u32_ptr();
      return Array.from(new Uint32Array(ex.memory.buffer, outPtr, hitCount));
    } catch (_) {
      return null;
    }
  }

  function wasmEraserSplitStroke(wx, wy, radius, pts) {
    const ex = getInkflowWasmExports();
    if (!ex || !Array.isArray(pts) || pts.length === 0) return null;
    try {
      const n = pts.length;
      const total = n * 3;
      const inPtr = ex.wasm_input_f64_ptr(total);
      const inp = new Float64Array(ex.memory.buffer, inPtr, total);
      let cursor = 0;
      for (let i = 0; i < n; i++) {
        inp[cursor++] = pts[i].x;
        inp[cursor++] = pts[i].y;
        inp[cursor++] = pts[i].pressure ?? 0.5;
      }
      const outLen = ex.wasm_eraser_split_stroke(wx, wy, radius, n);
      if (outLen < 2) return null;
      const outPtr = ex.wasm_output_f64_ptr();
      const out = new Float64Array(ex.memory.buffer, outPtr, outLen);
      const modified = out[0] !== 0;
      const subCount = out[1] | 0;
      const subPointsList = [];
      let oc = 2;
      for (let s = 0; s < subCount; s++) {
        if (oc >= outLen) break;
        const len = out[oc++] | 0;
        const arr = new Array(len);
        for (let k = 0; k < len; k++) {
          arr[k] = { x: out[oc], y: out[oc + 1], pressure: out[oc + 2] };
          oc += 3;
        }
        subPointsList.push(arr);
      }
      return { modified, subPointsList };
    } catch (_) {
      return null;
    }
  }

  function wasmCutPolylineByCircle(wx, wy, r, closed, pts) {
    const ex = getInkflowWasmExports();
    if (!ex || !Array.isArray(pts) || pts.length < 2) return null;
    try {
      const n = pts.length;
      const total = n * 2;
      const inPtr = ex.wasm_input_f64_ptr(total);
      const inp = new Float64Array(ex.memory.buffer, inPtr, total);
      for (let i = 0; i < n; i++) {
        inp[i * 2] = pts[i].x;
        inp[i * 2 + 1] = pts[i].y;
      }
      const outLen = ex.wasm_cut_polyline_circle(wx, wy, r, closed ? 1 : 0, n);
      if (outLen < 4) return null;
      const outPtr = ex.wasm_output_f64_ptr();
      const out = new Float64Array(ex.memory.buffer, outPtr, outLen);
      const cut = out[0] !== 0;
      const firstUntouched = out[1] !== 0;
      const lastUntouched = out[2] !== 0;
      const pieceCount = out[3] | 0;
      const pieces = [];
      let oc = 4;
      for (let p = 0; p < pieceCount; p++) {
        if (oc >= outLen) break;
        const len = out[oc++] | 0;
        const arr = new Array(len);
        for (let k = 0; k < len; k++) {
          arr[k] = { x: out[oc], y: out[oc + 1] };
          oc += 2;
        }
        pieces.push(arr);
      }
      return { cut, firstUntouched, lastUntouched, pieces };
    } catch (_) {
      return null;
    }
  }

  function wasmChamferError(strokePts, shapePts, diag) {
    const ex = getInkflowWasmExports();
    if (!ex || !Array.isArray(strokePts) || !Array.isArray(shapePts) || !strokePts.length || !shapePts.length) return null;
    try {
      const na = strokePts.length;
      const nb = shapePts.length;
      const total = (na + nb) * 2;
      const inPtr = ex.wasm_input_f64_ptr(total);
      const inp = new Float64Array(ex.memory.buffer, inPtr, total);
      let cursor = 0;
      for (let i = 0; i < na; i++) { inp[cursor++] = strokePts[i].x; inp[cursor++] = strokePts[i].y; }
      for (let i = 0; i < nb; i++) { inp[cursor++] = shapePts[i].x; inp[cursor++] = shapePts[i].y; }
      return ex.wasm_chamfer_error(na, nb, diag);
    } catch (_) {
      return null;
    }
  }

  function wasmPolygonRmsError(samples, vertices, diag) {
    const ex = getInkflowWasmExports();
    if (!ex || !Array.isArray(samples) || !Array.isArray(vertices) || !samples.length || !vertices.length) return null;
    try {
      const ns = samples.length;
      const nv = vertices.length;
      const total = (ns + nv) * 2;
      const inPtr = ex.wasm_input_f64_ptr(total);
      const inp = new Float64Array(ex.memory.buffer, inPtr, total);
      let cursor = 0;
      for (let i = 0; i < ns; i++) { inp[cursor++] = samples[i].x; inp[cursor++] = samples[i].y; }
      for (let i = 0; i < nv; i++) { inp[cursor++] = vertices[i].x; inp[cursor++] = vertices[i].y; }
      return ex.wasm_polygon_rms_error(ns, nv, diag);
    } catch (_) {
      return null;
    }
  }

  function wasmResamplePolyline(points, count) {
    const ex = getInkflowWasmExports();
    if (!ex || !Array.isArray(points) || points.length === 0 || count <= 0) return null;
    try {
      const n = points.length;
      const total = n * 2;
      const inPtr = ex.wasm_input_f64_ptr(total);
      const inp = new Float64Array(ex.memory.buffer, inPtr, total);
      for (let i = 0; i < n; i++) {
        inp[i * 2] = points[i].x;
        inp[i * 2 + 1] = points[i].y;
      }
      const outLen = ex.wasm_resample_polyline(n, count);
      if (outLen < 1) return [];
      const outPtr = ex.wasm_output_f64_ptr();
      const out = new Float64Array(ex.memory.buffer, outPtr, outLen);
      const outN = out[0] | 0;
      const arr = new Array(outN);
      for (let i = 0; i < outN; i++) {
        arr[i] = { x: out[1 + i * 2], y: out[2 + i * 2] };
      }
      return arr;
    } catch (_) {
      return null;
    }
  }

  function wasmFitCubicBezier(pts, diag) {
    const ex = getInkflowWasmExports();
    if (!ex || !Array.isArray(pts) || pts.length === 0) return null;
    try {
      const n = pts.length;
      const total = n * 2;
      const inPtr = ex.wasm_input_f64_ptr(total);
      const inp = new Float64Array(ex.memory.buffer, inPtr, total);
      for (let i = 0; i < n; i++) {
        inp[i * 2] = pts[i].x;
        inp[i * 2 + 1] = pts[i].y;
      }
      const outLen = ex.wasm_fit_cubic_bezier(n, diag);
      if (outLen < 8) return null;
      const outPtr = ex.wasm_output_f64_ptr();
      const out = new Float64Array(ex.memory.buffer, outPtr, 8);
      return [
        { x: out[0], y: out[1] },
        { x: out[2], y: out[3] },
        { x: out[4], y: out[5] },
        { x: out[6], y: out[7] }
      ];
    } catch (_) {
      return null;
    }
  }

  function wasmGroupPdfStrokeRuns(pts, baseSize, scaleX, scaleY, scaleLen, isDynamic) {
    const ex = getInkflowWasmExports();
    if (!ex || !Array.isArray(pts) || pts.length < 2) return null;
    try {
      const n = pts.length;
      const total = n * 3;
      const inPtr = ex.wasm_input_f64_ptr(total);
      const inp = new Float64Array(ex.memory.buffer, inPtr, total);
      let cursor = 0;
      for (let i = 0; i < n; i++) {
        inp[cursor++] = pts[i].x;
        inp[cursor++] = pts[i].y;
        inp[cursor++] = pts[i].pressure ?? 0.5;
      }
      const metaLen = ex.wasm_group_pdf_stroke_runs(baseSize, scaleX, scaleY, scaleLen, isDynamic ? 1 : 0, n);
      if (metaLen < 1) return [];
      const buf = ex.memory.buffer;
      const metaPtr = ex.wasm_output_f64_ptr();
      const u8Ptr = ex.wasm_output_u8_ptr();
      const meta = new Float64Array(buf, metaPtr, metaLen);
      const runCount = meta[0] | 0;
      const runs = new Array(runCount);
      for (let i = 0; i < runCount; i++) {
        const b = 1 + i * 3;
        runs[i] = {
          width: meta[b],
          path: decodeWasmAscii(buf, u8Ptr + (meta[b + 1] | 0), meta[b + 2] | 0)
        };
      }
      return runs;
    } catch (_) {
      return null;
    }
  }
