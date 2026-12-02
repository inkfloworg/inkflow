  // Réfraction de la barre d'outils à partir d'une bande du fond et de l'encre statique.
  const TOOLBAR_GLASS_PADDING = 16;
  const TOOLBAR_GLASS_REFRESH_MS = 42;
  let toolbarGlassRenderer = null;
  let toolbarGlassUnavailable = false;
  let toolbarGlassFrame = null;
  let toolbarGlassTimer = null;
  let toolbarGlassDirty = true;
  let toolbarGlassPointer = null;

  function createToolbarGlassRenderer() {
    const canvas = document.createElement('canvas');
    const backdrop = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, premultipliedAlpha: false });
    const backdropCtx = backdrop.getContext('2d', { alpha: false });
    if (!gl || !backdropCtx) return null;

    const vertexSource = `#version 300 es
      void main() {
        vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
        gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
      }`;
    const fragmentSource = `#version 300 es
      precision highp float;
      uniform sampler2D uBackdrop;
      uniform vec2 uSize;
      uniform vec2 uResolution;
      uniform float uPadding;
      uniform vec4 uLens;
      uniform float uRadius;
      uniform vec4 uTint;
      uniform vec3 uPointer;
      out vec4 result;

      vec3 sampleBackdrop(vec2 point) {
        return texture(uBackdrop, (point + uPadding) / (uSize + 2.0 * uPadding)).rgb;
      }

      void main() {
        vec2 point = vec2(gl_FragCoord.x, uResolution.y - gl_FragCoord.y) * uSize / uResolution;
        vec2 p = point - uLens.xy;
        vec2 q = abs(p) - uLens.zw + uRadius;
        vec2 outer = max(q, vec2(0.0));
        float distanceToEdge = length(outer) + min(max(q.x, q.y), 0.0) - uRadius;
        float coverage = 1.0 - smoothstep(-0.45, 0.65, distanceToEdge);
        if (coverage <= 0.0) discard;

        vec2 normal = length(outer) > 0.001 ? normalize(outer) :
          (q.x > q.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0));
        normal *= mix(vec2(-1.0), vec2(1.0), step(vec2(0.0), p));
        float bezel = exp(-max(-distanceToEdge, 0.0) / 5.1);
        vec2 refracted = point - normal * (0.8 + 11.0 * bezel * bezel) - p / uLens.zw * 1.25;
        vec2 chroma = normal * bezel * 0.92;
        vec3 image = sampleBackdrop(refracted);
        image.r = sampleBackdrop(refracted + chroma).r;
        image.b = sampleBackdrop(refracted - chroma).b;
        vec3 softened = (sampleBackdrop(refracted + vec2(1.6, 0.0)) +
          sampleBackdrop(refracted - vec2(1.6, 0.0)) +
          sampleBackdrop(refracted + vec2(0.0, 1.6)) +
          sampleBackdrop(refracted - vec2(0.0, 1.6))) * 0.25;
        image = mix(image, softened, 0.56 * (1.0 - bezel));

        vec2 light = normalize(vec2(-0.42, -1.0));
        float reflection = pow(max(dot(normal, light), 0.0), 2.8);
        vec2 pointerOffset = (point - uPointer.xy) / vec2(105.0, 48.0);
        float glint = exp(-dot(pointerOffset, pointerOffset) * 2.0) * uPointer.z;
        vec3 glass = mix(image, uTint.rgb, uTint.a);
        float rimLight = bezel * (0.15 + 0.25 * reflection + 0.25 * glint);
        glass = mix(glass, vec3(0.96, 0.985, 1.0), rimLight + 0.12 * glint);
        glass *= 1.0 - 0.16 * bezel * max(dot(normal, -light), 0.0);
        result = vec4(glass, 0.96 * coverage);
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
      ['Size', 'Resolution', 'Padding', 'Lens', 'Radius', 'Tint', 'Pointer'].map((name) =>
        [name, gl.getUniformLocation(program, 'u' + name)])
    );
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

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
    return { canvas, backdrop, backdropCtx, gl, program, texture, uniforms, host: null, scene: null, capturedAt: -Infinity };
  }

  function captureToolbarGlassBackdrop(renderer, rect, preview, scale, dark) {
    const { backdrop, backdropCtx, gl } = renderer;
    const pad = TOOLBAR_GLASS_PADDING;
    const width = rect.width + 2 * pad;
    const height = rect.height + 2 * pad;
    const pixelWidth = Math.ceil(width * scale);
    const pixelHeight = Math.ceil(height * scale);
    if (backdrop.width !== pixelWidth) backdrop.width = pixelWidth;
    if (backdrop.height !== pixelHeight) backdrop.height = pixelHeight;
    backdropCtx.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0);
    backdropCtx.fillStyle = dark ? '#212b38' : '#f5f7fb';
    backdropCtx.fillRect(0, 0, width, height);

    if (preview) {
      // La vignette montre la déformation sur des traits d'un faux papier.
      const sample = backdropCtx.createLinearGradient(0, 0, width, height);
      sample.addColorStop(0, dark ? '#30384e' : '#f5e9ec');
      sample.addColorStop(1, dark ? '#314e66' : '#b5dbf1');
      backdropCtx.fillStyle = sample;
      backdropCtx.fillRect(0, 0, width, height);
      backdropCtx.strokeStyle = dark ? '#8298af' : '#8ba5bc';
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
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, backdrop);
  }

  function prepareToolbarGlassScene(renderer, bar, preview) {
    const rect = bar.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const { canvas } = renderer;
    const host = bar.parentElement;
    if (renderer.host !== host) {
      renderer.host?.classList.remove('toolbar-glass-ready');
      bar.before(canvas);
      renderer.host = host;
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
    const style = getComputedStyle(root);
    const customSurface = normalizeToolbarColor(style.getPropertyValue('--toolbar-surface').trim());
    const surface = parseHexRgb(customSurface || (dark ? '#23384e' : '#e7f2ff'));
    const selected = parseHexRgb(style.getPropertyValue('--toolbar-active').trim() || (dark ? '#305c79' : '#c4e6fa'));
    const makeTint = (color, opacity) => [color.r / 255, color.g / 255, color.b / 255, opacity];
    const surfaceTint = makeTint(surface, customSurface ? 0.72 : dark ? 0.66 : 0.49);
    const activeTint = makeTint(selected, 0.80);

    const bubbles = root.getAttribute('data-toolbar-layout') === 'bubbles';
    const lenses = bubbles ? [...bar.querySelectorAll('.tool-btn')].map((btn) => {
      const button = btn.getBoundingClientRect();
      return { x: button.left - rect.left, y: button.top - rect.top, width: button.width, height: button.height,
        radius: Math.min(button.width, button.height) / 2, btn };
    }).filter((lens) => lens.width > 0 && lens.height > 0 && lens.x + lens.width > 0 && lens.x < rect.width)
      : [{ x: 7, y: 3, width: rect.width - 14, height: rect.height - 6, radius: 21, btn: null }];
    captureToolbarGlassBackdrop(renderer, rect, preview, scale, dark);
    renderer.capturedAt = performance.now();
    return { bar, rect, lenses, surfaceTint, activeTint };
  }

  function drawToolbarGlass(renderer) {
    const { gl, canvas, scene, uniforms } = renderer;
    const { rect } = scene;
    const sx = canvas.width / rect.width;
    const sy = canvas.height / rect.height;
    const pointer = toolbarGlassPointer;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.SCISSOR_TEST);
    gl.uniform2f(uniforms.Size, rect.width, rect.height);
    gl.uniform2f(uniforms.Resolution, canvas.width, canvas.height);
    gl.uniform1f(uniforms.Padding, TOOLBAR_GLASS_PADDING);
    gl.uniform3f(uniforms.Pointer, pointer ? pointer.x - rect.left : 0, pointer ? pointer.y - rect.top : 0, pointer ? 1 : 0);

    scene.lenses.forEach(({ x, y, width, height, radius, btn }) => {
      const left = Math.max(0, Math.floor(x * sx));
      const right = Math.min(canvas.width, Math.ceil((x + width) * sx));
      const top = Math.max(0, Math.floor(y * sy));
      const bottom = Math.min(canvas.height, Math.ceil((y + height) * sy));
      if (right <= left || bottom <= top) return;
      gl.scissor(left, canvas.height - bottom, right - left, bottom - top);
      gl.uniform4f(uniforms.Lens, x + width / 2, y + height / 2, width / 2, height / 2);
      gl.uniform1f(uniforms.Radius, radius);
      gl.uniform4fv(uniforms.Tint, btn?.classList.contains('active') ? scene.activeTint : scene.surfaceTint);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    });
    renderer.host.classList.add('toolbar-glass-ready');
  }

  function renderToolbarGlassFrame() {
    toolbarGlassFrame = null;
    if (document.documentElement.getAttribute('data-toolbar-finish') !== 'liquid-glass' || state.detentePageOpen || document.hidden) return;
    const preview = state.filesPageOpen;
    const bar = document.querySelector(preview ? '.perso-toolbar-preview' : '.gn-header .unified-top-bar');
    if (!bar || (!preview && (state.isDrawing || state.isPanning || state.isPinching || isZoomInteracting))) {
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
    if (toolbarGlassDirty || renderer.scene?.bar !== bar) {
      renderer.scene = prepareToolbarGlassScene(renderer, bar, preview);
      if (!renderer.scene) return;
      toolbarGlassDirty = false;
    }
    drawToolbarGlass(renderer);
  }

  function requestToolbarGlassRender(refreshBackdrop = true) {
    if (typeof WebGL2RenderingContext === 'undefined' || toolbarGlassUnavailable) return;
    if (document.documentElement.getAttribute('data-toolbar-finish') !== 'liquid-glass') {
      toolbarGlassRenderer?.host?.classList.remove('toolbar-glass-ready');
      return;
    }
    toolbarGlassDirty ||= refreshBackdrop;
    if (!state.filesPageOpen && (state.isDrawing || state.isPanning || state.isPinching || isZoomInteracting)) {
      toolbarGlassRenderer?.host?.classList.remove('toolbar-glass-ready');
      return;
    }
    if (toolbarGlassFrame !== null || toolbarGlassTimer !== null) return;
    if (toolbarGlassDirty && toolbarGlassRenderer) {
      const delay = TOOLBAR_GLASS_REFRESH_MS - (performance.now() - toolbarGlassRenderer.capturedAt);
      if (delay > 0) {
        toolbarGlassTimer = setTimeout(() => {
          toolbarGlassTimer = null;
          requestToolbarGlassRender(false);
        }, delay);
        return;
      }
    }
    toolbarGlassFrame = requestAnimationFrame(renderToolbarGlassFrame);
  }

  function bindToolbarGlassPointer(bar) {
    if (!bar) return;
    bar.addEventListener('pointermove', (event) => {
      if (document.documentElement.getAttribute('data-toolbar-finish') !== 'liquid-glass') return;
      toolbarGlassPointer = { x: event.clientX, y: event.clientY };
      requestToolbarGlassRender(false);
    }, { passive: true });
    bar.addEventListener('pointerleave', () => {
      toolbarGlassPointer = null;
      requestToolbarGlassRender(false);
    });
    bar.addEventListener('scroll', () => requestToolbarGlassRender(), { passive: true });
  }

  function releaseToolbarGlassRenderer() {
    if (toolbarGlassFrame !== null) cancelAnimationFrame(toolbarGlassFrame);
    clearTimeout(toolbarGlassTimer);
    toolbarGlassFrame = null;
    toolbarGlassTimer = null;
    toolbarGlassDirty = true;
    if (!toolbarGlassRenderer) return;
    const { gl, program, texture, canvas, host } = toolbarGlassRenderer;
    host?.classList.remove('toolbar-glass-ready');
    gl.deleteProgram(program);
    gl.deleteTexture(texture);
    canvas.remove();
    toolbarGlassRenderer = null;
  }
