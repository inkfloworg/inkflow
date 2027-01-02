  // Réfraction de la barre d'outils à partir d'une bande du fond et de l'encre statique.
  const TOOLBAR_GLASS_PADDING = 16;
  const TOOLBAR_GLASS_LENS_STRIDE = 6;
  let toolbarGlassRenderer = null;
  let toolbarGlassUnavailable = false;
  let toolbarGlassFrame = null;
  let toolbarGlassLayoutDirty = true;
  let toolbarGlassBackdropDirty = true;
  let toolbarGlassPointer = null;

  function createToolbarGlassRenderer() {
    const canvas = document.createElement('canvas');
    const backdrop = document.createElement('canvas');
    // Fournir directement au compositeur les couleurs prémultipliées, y compris
    // sur les pixels partiellement couverts que WebView2 agrandit en HiDPI.
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, premultipliedAlpha: true });
    const backdropCtx = backdrop.getContext('2d', { alpha: false });
    if (!gl || !backdropCtx) return null;

    const vertexSource = `#version 300 es
      layout(location = 0) in vec4 aLens;
      layout(location = 1) in vec2 aOptics;
      uniform vec2 uSize;
      uniform vec4 uSurfaceTint;
      uniform vec4 uActiveTint;
      uniform vec4 uRailTint;
      out vec2 vPoint;
      flat out vec4 vLens;
      flat out float vRadius;
      flat out vec4 vTint;

      void main() {
        vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;
        vPoint = aLens.xy + corner * (aLens.zw + 6.0);
        vLens = aLens;
        vRadius = aOptics.x;
        vTint = aOptics.y == 2.0 ? uRailTint : mix(uSurfaceTint, uActiveTint, aOptics.y);
        gl_Position = vec4(vPoint / uSize * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0);
      }`;
    const fragmentSource = `#version 300 es
      precision highp float;
      uniform sampler2D uBackdrop;
      uniform vec2 uSize;
      uniform float uPadding;
      uniform vec3 uPointer;
      in vec2 vPoint;
      flat in vec4 vLens;
      flat in float vRadius;
      flat in vec4 vTint;
      out vec4 result;

      vec3 sampleBackdrop(vec2 point) {
        return texture(uBackdrop, (point + uPadding) / (uSize + 2.0 * uPadding)).rgb;
      }

      void main() {
        vec2 p = vPoint - vLens.xy;
        vec2 q = abs(p) - vLens.zw + vRadius;
        vec2 outer = max(q, vec2(0.0));
        float distanceToEdge = length(outer) + min(max(q.x, q.y), 0.0) - vRadius;
        float coverage = 1.0 - smoothstep(-0.45, 0.65, distanceToEdge);
        float shadow = exp(-max(distanceToEdge, 0.0) * 0.58) * (0.10 + 0.07 * p.y / vLens.w);
        if (coverage <= 0.0) {
          result = vec4(vec3(0.0), shadow);
          return;
        }

        vec2 normal = length(outer) > 0.001 ? normalize(outer) :
          (q.x > q.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0));
        normal *= mix(vec2(-1.0), vec2(1.0), step(vec2(0.0), p));
        float depth = max(-distanceToEdge, 0.0);
        float bezel = exp(-depth / 5.1);
        vec2 refracted = vPoint - normal * (12.0 * bezel * bezel) - p / vLens.zw * 1.25;
        vec2 chroma = normal * bezel * 0.48;
        vec3 image = sampleBackdrop(refracted);
        image.r = sampleBackdrop(refracted + chroma).r;
        image.b = sampleBackdrop(refracted - chroma).b;
        // Adoucir l'encre sous les pictogrammes et garder la réfraction nette au bord.
        vec2 tap = vec2(2.4, 1.2);
        vec2 perpendicular = vec2(-tap.y, tap.x);
        vec3 soft = (sampleBackdrop(refracted + tap) + sampleBackdrop(refracted - tap)
          + sampleBackdrop(refracted + perpendicular) + sampleBackdrop(refracted - perpendicular)) * 0.25;
        image = mix(image, soft, 0.72 * (1.0 - bezel));
        vec2 light = normalize(vec2(-0.42, -1.0));
        float reflection = pow(max(dot(normal, light), 0.0), 2.8);
        vec2 pointerOffset = (vPoint - uPointer.xy) / vec2(105.0, 48.0);
        float glint = exp(-dot(pointerOffset, pointerOffset) * 2.0) * uPointer.z;
        float luminance = dot(image, vec3(0.2126, 0.7152, 0.0722));
        float contrast = abs(luminance - vTint.r);
        vec3 glass = mix(image, vTint.rgb, vTint.a + 0.28 * contrast);
        // Reflet diffus dans le verre, sans filet blanc sur le périmètre.
        float specular = bezel * (0.14 * reflection + 0.32 * glint);
        glass *= 1.0 - bezel * (0.10 + 0.14 * max(dot(normal, -light), 0.0));
        glass = mix(glass, vec3(1.0), min(1.0, specular + 0.09 * glint));
        // Mélanger le verre et l'ombre noire sans éclaircir le contour.
        float alpha = 0.97 * coverage;
        result = vec4(glass * alpha, alpha + shadow * (1.0 - coverage));
      }`;

    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return null;
    }
    gl.useProgram(program);
    const uniforms = Object.fromEntries(
      ['Size', 'Padding', 'SurfaceTint', 'ActiveTint', 'RailTint', 'Pointer'].map((name) =>
        [name, gl.getUniformLocation(program, 'u' + name)])
    );
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.uniform1f(uniforms.Padding, TOOLBAR_GLASS_PADDING);
    const lensBuffer = gl.createBuffer();
    const strideBytes = TOOLBAR_GLASS_LENS_STRIDE * Float32Array.BYTES_PER_ELEMENT;
    gl.bindBuffer(gl.ARRAY_BUFFER, lensBuffer);
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, strideBytes, 0);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, strideBytes, 4 * Float32Array.BYTES_PER_ELEMENT);
    gl.vertexAttribDivisor(0, 1);
    gl.vertexAttribDivisor(1, 1);
    gl.clearColor(0, 0, 0, 0);

    canvas.className = 'toolbar-glass-layer';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      toolbarGlassRenderer?.host?.classList.remove('toolbar-glass-ready');
    });
    canvas.addEventListener('webglcontextrestored', () => {
      releaseToolbarGlassRenderer();
      requestToolbarGlassRender();
    });
    return { canvas, backdrop, backdropCtx, gl, program, texture, lensBuffer, uniforms, host: null, scene: null,
      textureWidth: 0, textureHeight: 0 };
  }

  function captureToolbarGlassBackdrop(renderer, rect, preview, dark) {
    const { backdrop, backdropCtx, gl } = renderer;
    const pad = TOOLBAR_GLASS_PADDING;
    const width = rect.width + 2 * pad;
    const height = rect.height + 2 * pad;
    // La texture de fond peut être plus petite que la surface de sortie. Le GPU garde les bords nets.
    const scale = Math.min(0.8, 1200 / width);
    const pixelWidth = Math.ceil(width * scale);
    const pixelHeight = Math.ceil(height * scale);
    if (backdrop.width !== pixelWidth) backdrop.width = pixelWidth;
    if (backdrop.height !== pixelHeight) backdrop.height = pixelHeight;
    backdropCtx.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0);
    backdropCtx.fillStyle = dark ? '#242426' : '#f5f5f7';
    backdropCtx.fillRect(0, 0, width, height);

    if (preview) {
      // La vignette montre la déformation sur des traits d'un faux papier.
      const sample = backdropCtx.createLinearGradient(0, 0, width, height);
      const style = getComputedStyle(document.documentElement);
      sample.addColorStop(0, style.getPropertyValue('--toolbar-sample-start').trim());
      sample.addColorStop(1, style.getPropertyValue('--toolbar-sample-end').trim());
      backdropCtx.fillStyle = sample;
      backdropCtx.fillRect(0, 0, width, height);
      backdropCtx.strokeStyle = style.getPropertyValue('--toolbar-sample-line').trim();
      backdropCtx.beginPath();
      for (let y = pad + 5.5; y < height; y += 14) {
        backdropCtx.moveTo(0, y);
        backdropCtx.lineTo(width, y);
      }
      backdropCtx.moveTo(width * 0.22, 0);
      backdropCtx.lineTo(width * 0.36, height);
      backdropCtx.stroke();
    } else {
      const left = rect.left - pad;
      const top = rect.top - pad;
      for (const layer of [dom.pdfBgCanvas, dom.inkCanvas]) {
        if (!layer?.width || !layer.height) continue;
        const bounds = layer.getBoundingClientRect();
        const x = Math.max(left, bounds.left);
        const y = Math.max(top, bounds.top);
        const w = Math.min(left + width, bounds.right) - x;
        const h = Math.min(top + height, bounds.bottom) - y;
        if (w <= 0 || h <= 0) continue;
        const sx = layer.width / bounds.width;
        const sy = layer.height / bounds.height;
        backdropCtx.drawImage(layer, (x - bounds.left) * sx, (y - bounds.top) * sy, w * sx, h * sy,
          x - left, y - top, w, h);
      }
    }
    if (renderer.textureWidth === pixelWidth && renderer.textureHeight === pixelHeight) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, backdrop);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, backdrop);
      renderer.textureWidth = pixelWidth;
      renderer.textureHeight = pixelHeight;
    }
  }

  function prepareToolbarGlassScene(renderer, bar, barRect, rails) {
    const rect = { left: barRect.left, top: barRect.top, right: barRect.right, bottom: barRect.bottom };
    for (const { bounds } of rails) {
      rect.left = Math.min(rect.left, bounds.left);
      rect.top = Math.min(rect.top, bounds.top);
      rect.right = Math.max(rect.right, bounds.right);
      rect.bottom = Math.max(rect.bottom, bounds.bottom);
    }
    rect.width = rect.right - rect.left;
    rect.height = rect.bottom - rect.top;
    const { canvas, gl, uniforms } = renderer;
    const host = bar.parentElement;
    if (renderer.host !== host) {
      renderer.host?.classList.remove('toolbar-glass-ready');
      bar.before(canvas);
      renderer.host = host;
    }
    for (const { element } of renderer.scene?.rails || []) {
      if (!rails.some((rail) => rail.element === element)) element.classList.remove('toolbar-glass-lit');
    }
    const hostRect = host.getBoundingClientRect();
    canvas.style.left = (rect.left - hostRect.left - host.clientLeft) + 'px';
    canvas.style.top = (rect.top - hostRect.top - host.clientTop) + 'px';
    canvas.style.width = rect.width + 'px';
    canvas.style.height = rect.height + 'px';
    const scale = Math.min(1.25, window.devicePixelRatio || 1, 1920 / (rect.width + 2 * TOOLBAR_GLASS_PADDING));
    const width = Math.ceil(rect.width * scale);
    const height = Math.ceil(rect.height * scale);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;

    const root = document.documentElement;
    const dark = root.getAttribute('data-theme') === 'dark';
    const neutral = (level, opacity) => [level, level, level, opacity];
    const surfaceTint = dark ? neutral(0.07, 0.50) : neutral(1, 0.39);
    const activeTint = dark ? neutral(0.38, 0.53) : neutral(0.73, 0.42);
    const railTint = dark ? neutral(0.09, 0.59) : neutral(1, 0.48);

    const layout = root.getAttribute('data-toolbar-layout');
    const selector = layout === 'groups' ? '.gn-bar-group, .perso-preview-group' : '.tool-btn';
    const lenses = (layout === 'bubbles' || layout === 'groups') ? [...bar.querySelectorAll(selector)].map((btn) => {
      const button = btn.getBoundingClientRect();
      return { x: button.left - rect.left, y: button.top - rect.top, width: button.width, height: button.height,
        radius: Math.min(button.width, button.height) / 2, btn: layout === 'bubbles' ? btn : null };
    }).filter((lens) => lens.width > 0 && lens.height > 0 && lens.x + rect.left + lens.width > barRect.left && lens.x + rect.left < barRect.right)
      : [{ x: barRect.left - rect.left + 7, y: barRect.top - rect.top + 3,
        width: barRect.width - 14, height: barRect.height - 6, radius: Math.min(barRect.width - 14, barRect.height - 6) / 2, btn: null }];
    for (const { bounds, element } of rails) {
      lenses.push({ x: bounds.left - rect.left, y: bounds.top - rect.top,
        width: bounds.width, height: bounds.height, radius: Math.min(bounds.width, bounds.height) / 2, rail: element });
    }
    const instances = new Float32Array(lenses.length * TOOLBAR_GLASS_LENS_STRIDE);
    lenses.forEach(({ x, y, width: w, height: h, radius, btn, rail }, index) => {
      instances.set([x + w / 2, y + h / 2, w / 2, h / 2, radius, rail ? 2 : btn?.classList.contains('active') ? 1 : 0],
        index * TOOLBAR_GLASS_LENS_STRIDE);
    });
    gl.bufferData(gl.ARRAY_BUFFER, instances, gl.DYNAMIC_DRAW);
    gl.viewport(0, 0, width, height);
    gl.uniform2f(uniforms.Size, rect.width, rect.height);
    gl.uniform4fv(uniforms.SurfaceTint, surfaceTint);
    gl.uniform4fv(uniforms.ActiveTint, activeTint);
    gl.uniform4fv(uniforms.RailTint, railTint);
    return { bar, barRect, rails, rect, devicePixelRatio: window.devicePixelRatio, dark, lenses, instances };
  }

  function drawToolbarGlass(renderer, rect, rails) {
    const { gl, scene, uniforms } = renderer;
    const pointer = toolbarGlassPointer;
    let changed = false;
    let moving = false;
    scene.lenses.forEach(({ btn, rail, x, y, width, height }, index) => {
      if (rail) {
        // Garder le canevas et sa texture aux dimensions finales. Seule la
        // géométrie de la lentille change, y compris son rayon de réfraction.
        const frame = rails.find(item => item.element === rail)?.frame;
        if (!frame && !scene.moving) return;
        const offset = index * TOOLBAR_GLASS_LENS_STRIDE;
        const halfW = width / 2 - (frame?.insetX || 0);
        const halfH = height / 2 - (frame?.insetY || 0);
        scene.instances.set([x + width / 2 + (frame?.dx || 0), y + height / 2 + (frame?.dy || 0),
          halfW, halfH, Math.min(halfW, halfH)], offset);
        changed = true;
        moving ||= Boolean(frame);
        return;
      }
      if (!btn) return;
      const selected = btn.classList.contains('active') && !btn.parentElement.classList.contains('tool-sliding') ? 1 : 0;
      const slot = index * TOOLBAR_GLASS_LENS_STRIDE + 5;
      if (scene.instances[slot] !== selected) {
        scene.instances[slot] = selected;
        changed = true;
      }
    });
    scene.moving = moving;
    if (changed) gl.bufferSubData(gl.ARRAY_BUFFER, 0, scene.instances);
    gl.uniform3f(uniforms.Pointer, pointer ? pointer.x - rect.left : 0, pointer ? pointer.y - rect.top : 0, pointer ? 1 : 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (moving) {
      // Quand la bulle recouvre la barre, conserver le verre sous son ombre.
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, scene.lenses.length);
    if (moving) {
      gl.disable(gl.BLEND);
      requestToolbarGlassRender(false);
    }
    if (!renderer.host.classList.contains('toolbar-glass-ready')) renderer.host.classList.add('toolbar-glass-ready');
    for (const { element } of scene.rails) element.classList.add('toolbar-glass-lit');
  }

  function sameToolbarGlassBounds(a, b) {
    return a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
  }

  function pauseToolbarGlassForInk() {
    // Terminer le retour de la sous-barre même si le contact démarre un trait.
    return !state.filesPageOpen && state.isDrawing && !state.isPanning && !state.isPinching &&
      !inkMotion.railMoving() && !toolbarGlassRenderer?.scene?.moving;
  }

  function renderToolbarGlassFrame() {
    toolbarGlassFrame = null;
    if (document.documentElement.getAttribute('data-toolbar-finish') !== 'liquid-glass' || state.detentePageOpen || document.hidden) return;
    const preview = state.filesPageOpen;
    // L'encre active ne fait pas partie de la texture. Garder la dernière image pendant le tracé.
    if (pauseToolbarGlassForInk()) return;
    const bar = document.querySelector(preview ? '.perso-toolbar-preview' : '.gn-header .unified-top-bar');
    if (!bar) {
      toolbarGlassRenderer?.host?.classList.remove('toolbar-glass-ready');
      return;
    }
    if (!toolbarGlassRenderer) {
      toolbarGlassRenderer = createToolbarGlassRenderer();
      if (!toolbarGlassRenderer) {
        toolbarGlassUnavailable = true;
        return;
      }
    }
    const renderer = toolbarGlassRenderer;
    if (renderer.gl.isContextLost()) return;
    const barRect = bar.getBoundingClientRect();
    if (barRect.width <= 0 || barRect.height <= 0) return;
    const rails = preview ? [] : [...bar.parentElement.querySelectorAll('.toolbar-glass-rail:not(.hidden)')]
      .map(element => {
        const frame = inkMotion.railFrame(element);
        return { element, frame, bounds: frame?.bounds || element.getBoundingClientRect() };
      })
      .filter(({ bounds }) => bounds.width > 0 && bounds.height > 0);
    const scene = renderer.scene;
    if (toolbarGlassLayoutDirty || scene?.bar !== bar || !sameToolbarGlassBounds(barRect, scene.barRect) ||
        scene.devicePixelRatio !== window.devicePixelRatio || rails.length !== scene.rails.length ||
        rails.some((rail, index) => rail.element !== scene.rails[index].element || !sameToolbarGlassBounds(rail.bounds, scene.rails[index].bounds))) {
      renderer.scene = prepareToolbarGlassScene(renderer, bar, barRect, rails);
      toolbarGlassLayoutDirty = false;
      toolbarGlassBackdropDirty = true;
    }
    const { rect } = renderer.scene;
    if (toolbarGlassBackdropDirty) {
      captureToolbarGlassBackdrop(renderer, rect, preview, renderer.scene.dark);
      toolbarGlassBackdropDirty = false;
    }
    drawToolbarGlass(renderer, rect, rails);
  }

  function invalidateToolbarGlassLayout() {
    toolbarGlassLayoutDirty = true;
    requestToolbarGlassRender();
  }

  function requestToolbarGlassRender(refreshBackdrop = true) {
    if (typeof WebGL2RenderingContext === 'undefined' || toolbarGlassUnavailable) return;
    if (document.documentElement.getAttribute('data-toolbar-finish') !== 'liquid-glass') {
      toolbarGlassRenderer?.host?.classList.remove('toolbar-glass-ready');
      return;
    }
    toolbarGlassBackdropDirty ||= refreshBackdrop;
    if (pauseToolbarGlassForInk()) return;
    if (toolbarGlassFrame === null) toolbarGlassFrame = requestAnimationFrame(renderToolbarGlassFrame);
  }

  function bindToolbarGlassPointer(bar) {
    if (!bar) return;
    const surface = bar.parentElement?.classList.contains('gn-header') ? bar.parentElement : bar;
    surface.addEventListener('pointermove', (event) => {
      if (document.documentElement.getAttribute('data-toolbar-finish') !== 'liquid-glass') return;
      toolbarGlassPointer = { x: event.clientX, y: event.clientY };
      requestToolbarGlassRender(false);
    }, { passive: true });
    surface.addEventListener('pointerleave', () => {
      toolbarGlassPointer = null;
      requestToolbarGlassRender(false);
    });
    bar.addEventListener('scroll', invalidateToolbarGlassLayout, { passive: true });
  }

  function releaseToolbarGlassRenderer() {
    inkMotion.stopRail();
    if (toolbarGlassFrame !== null) cancelAnimationFrame(toolbarGlassFrame);
    toolbarGlassFrame = null;
    toolbarGlassLayoutDirty = true;
    toolbarGlassBackdropDirty = true;
    if (!toolbarGlassRenderer) return;
    const { gl, program, texture, lensBuffer, canvas, host, scene } = toolbarGlassRenderer;
    host?.classList.remove('toolbar-glass-ready');
    for (const { element } of scene?.rails || []) element.classList.remove('toolbar-glass-lit');
    gl.deleteProgram(program);
    gl.deleteTexture(texture);
    gl.deleteBuffer(lensBuffer);
    canvas.remove();
    toolbarGlassRenderer = null;
  }
