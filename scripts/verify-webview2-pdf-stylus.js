#!/usr/bin/env node
/**
 * Vérification complète WebView2 / Tauri v2 :
 * 1. Résolution locale du worker `pdfjs-dist` (`./vendor/pdf.worker.min.js`) sous origine `http://tauri.localhost/`
 * 2. Rendu haute résolution PDF.js (`window.devicePixelRatio`) + sauvegarde IndexedDB séparée + export `pdf-lib`
 * 3. Événements `PointerEvent` du stylet Windows Ink (`pointerType: 'pen'`, `getCoalescedEvents()`, pression,
 *    bouton gomme `32`, 2e bouton Lasso `2`, maintien forme auto, maintien roue de couleurs)
 * 4. Intégration Tauri v2 (`window.__TAURI__.dialog` + `window.__TAURI__.core.invoke('save_binary_file' / 'read_binary_file')`)
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function make2dContextMock(canvasObj) {
  return {
    canvas: canvasObj,
    fillStyle: '#ffffff',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'round',
    lineJoin: 'round',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    shadowColor: 'transparent',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    font: '14px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    imageSmoothingEnabled: true,
    imageSmoothingQuality: 'high',
    save() {},
    restore() {},
    scale() {},
    rotate() {},
    translate() {},
    transform() {},
    setTransform() {},
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    resetTransform() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    bezierCurveTo() {},
    quadraticCurveTo() {},
    arc() {},
    arcTo() {},
    ellipse() {},
    rect() {},
    roundRect() {},
    fill() {},
    stroke() {},
    clip() {},
    fillText() {},
    strokeText() {},
    measureText: (t) => ({ width: String(t || '').length * 7 }),
    setLineDash() {},
    getLineDash: () => [],
    drawImage() {},
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    createPattern: () => ({}),
    getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)), width: w, height: h }),
    putImageData() {}
  };
}

async function runVerification() {
  const rootDir = path.resolve(__dirname, '..');
  const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
  const pdfMinCode = fs.readFileSync(path.join(rootDir, 'vendor', 'pdf.min.js'), 'utf8');
  const pdfWorkerCode = fs.readFileSync(path.join(rootDir, 'vendor', 'pdf.worker.min.js'), 'utf8');
  const pdfLibCode = fs.readFileSync(path.join(rootDir, 'vendor', 'pdf-lib.min.js'), 'utf8');
  const wasmLoaderPath = path.join(rootDir, 'vendor', 'inkflow-engine-wasm.js');
  const wasmLoaderCode = fs.existsSync(wasmLoaderPath) ? fs.readFileSync(wasmLoaderPath, 'utf8') : '';
  const appCode = fs.readFileSync(path.join(rootDir, 'app.js'), 'utf8');

  // Extraction de tous les IDs présents dans index.html
  const idRegex = /id="([^"]+)"/g;
  const ids = new Set();
  let m;
  while ((m = idRegex.exec(html)) !== null) ids.add(m[1]);

  function makeMockElement(id = '', tag = 'DIV') {
    const isCanvas = tag === 'CANVAS' || id.toLowerCase().includes('canvas');
    const listeners = {};
    const classSet = new Set(id === 'modalImportPdf' || id === 'toolOptionsDock' || id === 'radialColorWheel' ? ['hidden'] : []);
    const attrs = { 'data-theme': 'light' };
    const el = {
      id,
      tagName: isCanvas ? 'CANVAS' : tag,
      width: isCanvas ? 1200 : 0,
      height: isCanvas ? 800 : 0,
      value: '',
      checked: true,
      disabled: false,
      textContent: '',
      innerHTML: '',
      dataset: {},
      style: {},
      files: [],
      classList: {
        add: (...c) => c.forEach((x) => classSet.add(x)),
        remove: (...c) => c.forEach((x) => classSet.delete(x)),
        toggle: (c, force) => {
          const next = typeof force === 'boolean' ? force : !classSet.has(c);
          if (next) classSet.add(c); else classSet.delete(c);
          return next;
        },
        contains: (c) => classSet.has(c)
      },
      addEventListener: (ev, fn) => {
        if (!listeners[ev]) listeners[ev] = [];
        listeners[ev].push(fn);
      },
      removeEventListener: (ev, fn) => {
        if (listeners[ev]) listeners[ev] = listeners[ev].filter((f) => f !== fn);
      },
      dispatchEvent: (evt) => {
        const list = listeners[evt.type] || [];
        for (const fn of list) fn(evt);
      },
      setAttribute: (k, v) => { attrs[String(k)] = String(v); },
      getAttribute: (k) => (Object.prototype.hasOwnProperty.call(attrs, String(k)) ? attrs[String(k)] : null),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1200, height: 800 }),
      setPointerCapture: () => {},
      releasePointerCapture: () => {},
      appendChild: (c) => c,
      remove: () => {},
      focus: () => {},
      select: () => {},
      click: () => {},
      closest: () => null,
      querySelector: () => makeMockElement('', 'DIV'),
      querySelectorAll: () => [],
      getContext: () => (isCanvas ? make2dContextMock(el) : null),
      toDataURL: () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      toBlob: (cb) => cb(new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })),
      __listeners: listeners
    };
    return el;
  }

  const elementsById = new Map();
  for (const id of ids) {
    elementsById.set(id, makeMockElement(id, id.toLowerCase().includes('canvas') ? 'CANVAS' : 'DIV'));
  }

  const savedTauriFiles = [];
  const nativeEvents = new Map();
  let windowCloseCount = 0;
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    requestAnimationFrame: (cb) => setTimeout(() => cb(Date.now()), 5),
    cancelAnimationFrame: clearTimeout,
    performance: { now: () => Date.now() },
    devicePixelRatio: 2.0, // Simule un écran Haute Définition Surface Pro / 2-en-1 Windows (200% DPI)
    Path2D: class Path2D {
      constructor(d) { this.d = d || ''; this.__isMockPath2D = true; }
      moveTo() {}
      lineTo() {}
      quadraticCurveTo() {}
      bezierCurveTo() {}
      arc() {}
      rect() {}
      closePath() {}
    },
    Blob,
    structuredClone: globalThis.structuredClone,
    ReadableStream: globalThis.ReadableStream,
    WritableStream: globalThis.WritableStream,
    TransformStream: globalThis.TransformStream,
    atob: globalThis.atob,
    btoa: globalThis.btoa,
    Uint8Array,
    ArrayBuffer,
    DataView,
    Int8Array,
    Uint16Array,
    Int16Array,
    Uint32Array,
    Int32Array,
    Float32Array,
    Float64Array,
    Uint8ClampedArray,
    TextEncoder,
    TextDecoder,
    URL: {
      createObjectURL: () => 'blob:http://tauri.localhost/mock',
      revokeObjectURL: () => {}
    },
    Image: class Image {},
    navigator: {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
      clipboard: { writeText: async () => {} }
    },
    localStorage: {
      getItem: () => null,
      setItem: () => {}
    },
    // Simulation de l'environnement Tauri v2 WebView2 (`http://tauri.localhost/`)
    location: {
      href: 'http://tauri.localhost/index.html',
      origin: 'http://tauri.localhost',
      protocol: 'http:',
      host: 'tauri.localhost'
    },
    __TAURI__: {
      event: { listen: async (name, callback) => {
        nativeEvents.set(name, callback);
        return () => nativeEvents.delete(name);
      } },
      window: {
        getCurrentWindow: () => ({ close: async () => { windowCloseCount++; } })
      },
      dialog: {
        save: async ({ defaultPath }) => `C:\\Users\\Utilisateur\\Documents\\${defaultPath || 'Export-Annote.pdf'}`,
        open: async () => `C:\\Users\\Utilisateur\\Documents\\Cours.pdf`
      },
      core: {
        invoke: async (cmd, payload) => {
          if (cmd === 'save_binary_file') {
            savedTauriFiles.push({ path: payload.path, byteLength: payload.bytes.length });
            return payload.path;
          }
          if (cmd === 'set_window_fullscreen') {
            sandbox.__mockFullscreen = Boolean(payload && payload.fullscreen);
            return sandbox.__mockFullscreen;
          }
          if (cmd === 'get_window_fullscreen') {
            return Boolean(sandbox.__mockFullscreen);
          }
          return null;
        }
      }
    },
    document: {
      documentElement: makeMockElement('html', 'HTML'),
      body: makeMockElement('body', 'BODY'),
      head: makeMockElement('head', 'HEAD'),
      getElementById: (id) => {
        if (!elementsById.has(id)) elementsById.set(id, makeMockElement(id));
        return elementsById.get(id);
      },
      createElement: (tag) => makeMockElement('', String(tag || 'DIV').toUpperCase()),
      createElementNS: (ns, tag) => makeMockElement('', String(tag || 'SVG').toUpperCase()),
      querySelectorAll: () => [],
      querySelector: () => makeMockElement('', 'DIV'),
      addEventListener: () => {},
      removeEventListener: () => {}
    }
  };

  // Expose le constructeur URL standard tout en conservant createObjectURL/revokeObjectURL
  const NativeURL = globalThis.URL;
  NativeURL.createObjectURL = () => 'blob:http://tauri.localhost/mock';
  NativeURL.revokeObjectURL = () => {};
  sandbox.URL = NativeURL;

  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.addEventListener = () => {};
  sandbox.removeEventListener = () => {};
  sandbox.focus = () => {};

  vm.createContext(sandbox);
  vm.runInContext(pdfMinCode, sandbox);
  vm.runInContext(pdfWorkerCode, sandbox);
  vm.runInContext(pdfLibCode, sandbox);
  if (wasmLoaderCode) vm.runInContext(wasmLoaderCode, sandbox);
  vm.runInContext(appCode, sandbox);

  const tauriConfPath = path.join(rootDir, 'src-tauri', 'tauri.conf.json');
  if (fs.existsSync(tauriConfPath)) {
    const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
    const csp = tauriConf && tauriConf.app && tauriConf.app.security ? String(tauriConf.app.security.csp || '') : '';
    if (!csp.includes("'wasm-unsafe-eval'")) {
      throw new Error("CSP Tauri incomplète : 'wasm-unsafe-eval' manquant pour le moteur Rust/WASM");
    }
  }

  const api = sandbox.__plumeStudioApi;
  if (!api) throw new Error('window.__plumeStudioApi non initialisé');

  // 1. Vérification du worker local de pdfjs-dist sous WebView2 (`http://tauri.localhost/vendor/pdf.worker.min.js`)
  api.configurePdfJsWorkerLocally();
  const workerSrc = sandbox.pdfjsLib.GlobalWorkerOptions.workerSrc;
  if (workerSrc !== 'http://tauri.localhost/vendor/pdf.worker.min.js') {
    throw new Error(`WorkerSrc inattendu sous WebView2: ${workerSrc}`);
  }
  if (!sandbox.pdfjsWorker || !sandbox.pdfjsWorker.WorkerMessageHandler) {
    throw new Error('pdf.worker.min.js local non chargé en mémoire');
  }
  console.log('✓ [1/4] Worker local pdfjs-dist vérifié sous WebView2 :', workerSrc);

  // 2. Vérification des PointerEvent du stylet Windows Ink (tracé rapide avec getCoalescedEvents, Gomme 32, Lasso 2)
  const state = api.getState();
  const initialPage = state.pagesByNotebook.get(state.activeNotebookId)[0];
  const initialStrokes = initialPage.strokes.length;

  // 2a. Tracé rapide en boucle au stylet avec événements coalescés (getCoalescedEvents)
  api.handlePointerDown({
    pointerId: 10,
    pointerType: 'pen',
    button: 0,
    buttons: 1,
    clientX: 250,
    clientY: 250,
    pressure: 0.62,
    tiltX: 12,
    tiltY: -8,
    timeStamp: 1000,
    cancelable: true,
    preventDefault: () => {}
  });
  api.handlePointerMove({
    pointerId: 10,
    pointerType: 'pen',
    button: -1,
    buttons: 1,
    clientX: 310,
    clientY: 280,
    pressure: 0.78,
    timeStamp: 1016,
    cancelable: true,
    preventDefault: () => {},
    getCoalescedEvents: () => [
      { pointerId: 10, pointerType: 'pen', buttons: 1, clientX: 265, clientY: 255, pressure: 0.66, timeStamp: 1004 },
      { pointerId: 10, pointerType: 'pen', buttons: 1, clientX: 285, clientY: 240, pressure: 0.72, timeStamp: 1008 },
      { pointerId: 10, pointerType: 'pen', buttons: 1, clientX: 300, clientY: 265, pressure: 0.75, timeStamp: 1012 },
      { pointerId: 10, pointerType: 'pen', buttons: 1, clientX: 310, clientY: 280, pressure: 0.78, timeStamp: 1016 }
    ]
  });
  api.handlePointerUpOrCancel({
    pointerId: 10,
    pointerType: 'pen',
    button: 0,
    buttons: 0,
    clientX: 310,
    clientY: 280,
    pressure: 0,
    timeStamp: 1030
  });

  if (initialPage.strokes.length !== initialStrokes + 1) {
    throw new Error('Le tracé au stylet Windows Ink (PointerEvent + getCoalescedEvents) n\'a pas été enregistré');
  }
  console.log(`✓ [2/4] Tracé au stylet Windows Ink (PointerEvent + getCoalescedEvents) vérifié : ${initialPage.strokes[initialPage.strokes.length - 1].points.length} points lissés`);

  // 2b. Vérification des boutons physiques du stylet : Gomme (mask 32 / button 5) et 2e bouton Lasso (mask 2 / button 2)
  const isEraser = api.isPenEraserButton({ pointerType: 'pen', buttons: 32, button: 5 });
  const isLasso = api.isPenLassoButton({ pointerType: 'pen', buttons: 2, button: 2 });
  if (!isEraser || !isLasso) {
    throw new Error('Détection des boutons latéraux du stylet (Gomme=32, Lasso=2) défaillante');
  }

  // Activation temporaire du Lasso au maintien du 2e bouton du stylet + retour automatique au stylo au relâchement
  api.handlePointerDown({
    pointerId: 11,
    pointerType: 'pen',
    button: 2,
    buttons: 2,
    clientX: 260,
    clientY: 260,
    pressure: 0.5,
    timeStamp: 2000,
    cancelable: true,
    preventDefault: () => {}
  });
  if (state.tool !== 'lasso' || !state.temporaryLassoOverride) {
    throw new Error('Le maintien du 2e bouton du stylet n\'a pas activé temporairement le Lasso');
  }
  api.handlePointerUpOrCancel({
    pointerId: 11,
    pointerType: 'pen',
    button: 2,
    buttons: 0,
    clientX: 260,
    clientY: 260,
    pressure: 0,
    timeStamp: 2050
  });
  if (state.tool !== 'pen' || state.temporaryLassoOverride) {
    throw new Error('Le relâchement du 2e bouton du stylet n\'est pas revenu automatiquement au stylo');
  }

  // Double-clic sur le 2e bouton du stylet -> ouverture directe de la roue de couleurs en mode toucher
  api.handlePointerDown({
    pointerId: 12,
    pointerType: 'pen',
    button: 2,
    buttons: 2,
    clientX: 264,
    clientY: 262,
    pressure: 0,
    timeStamp: 2220,
    cancelable: true,
    preventDefault: () => {}
  });
  if (!state.colorWheelOpen || !state.colorWheelTapMode) {
    throw new Error('Le double-clic sur le 2e bouton du stylet n\'a pas ouvert la roue de couleurs en mode toucher');
  }
  api.handlePointerUpOrCancel({
    pointerId: 12,
    pointerType: 'pen',
    button: 2,
    buttons: 0,
    clientX: 264,
    clientY: 262,
    pressure: 0,
    timeStamp: 2260
  });
  if (!state.colorWheelOpen || !state.colorWheelTapMode) {
    throw new Error('Le relâchement du 2e clic a refermé la roue de couleurs au lieu de la laisser ouverte');
  }
  // Un clic hors de la roue la referme proprement
  api.handlePointerDown({
    pointerId: 13,
    pointerType: 'pen',
    button: 0,
    buttons: 1,
    clientX: 40,
    clientY: 40,
    pressure: 0.5,
    timeStamp: 2400,
    cancelable: true,
    preventDefault: () => {}
  });
  if (state.colorWheelOpen) {
    throw new Error('Un appui hors de la roue de couleurs ne l\'a pas refermée');
  }
  state.penButtonMode = 'tap';
  for (const { tool, button, mask, previousTool, liftsWithButtonHeld } of [
    { tool: 'eraser', button: 5, mask: 32, previousTool: 'highlighter', liftsWithButtonHeld: false },
    { tool: 'lasso', button: 2, mask: 2, previousTool: 'pencil', liftsWithButtonHeld: true }
  ]) {
    state.tool = previousTool;
    state.waitBarrelReleaseBeforeHoverTrigger = false;
    const hover = {
      pointerId: 14, pointerType: 'pen', clientX: 450, clientY: 430, pressure: 0,
      timeStamp: 3000, cancelable: true, preventDefault: () => {}
    };
    api.handlePointerDown({ ...hover, type: 'pointerdown', button, buttons: mask });
    api.handlePointerUpOrCancel({ ...hover, type: 'pointerup', button, buttons: 0, timeStamp: 3030 });
    if (state.isDrawing || state.queuedPenButton?.tool !== tool) {
      throw new Error(`L'appui en survol doit armer ${tool} sans démarrer de geste`);
    }
    api.handlePointerDown({ ...hover, type: 'pointerdown', button: 0, buttons: 1, pressure: 0.5, timeStamp: 3100 });
    if (!state.isDrawing || state.tool !== tool) {
      throw new Error(`Le premier contact doit utiliser ${tool} même après avoir relâché le bouton`);
    }
    const lift = { ...hover, timeStamp: 3210 };
    if (liftsWithButtonHeld) {
      api.handlePointerMove({ ...lift, type: 'pointermove', button: -1, buttons: mask });
    } else {
      api.handlePointerUpOrCancel({ ...lift, type: 'pointerup', button: 0, buttons: 0 });
    }
    if (state.isDrawing || state.tool !== previousTool || state.queuedPenButton) {
      throw new Error(`Le relevé doit restaurer ${previousTool} après ${tool}`);
    }
    if (liftsWithButtonHeld) api.handlePointerUpOrCancel({ ...lift, type: 'pointerup', button, buttons: 0 });
  }
  // Le pilote peut séparer le pointeur gomme du pointeur de la pointe.
  const rubber = { pointerId: 15, pointerType: 'pen', clientX: 450, clientY: 430, pressure: 0, button: 5 };
  const nib = { ...rubber, pointerId: 16, button: 0, buttons: 1, pressure: 0.4 };
  state.tool = 'highlighter';
  api.handlePointerDown({ ...rubber, type: 'pointerdown', buttons: 32 });
  api.handlePointerUpOrCancel({ ...rubber, type: 'pointerup', buttons: 0 });
  elementsById.get('inkCanvas').dispatchEvent({ ...rubber, type: 'pointerleave', buttons: 0 });
  api.handlePointerDown({ ...nib, type: 'pointerdown' });
  if (!state.eraserGestureActive || state.tool !== 'eraser') {
    throw new Error("L'appui gomme doit survivre au changement de pointeur entre survol et contact");
  }
  api.handlePointerMove({ ...nib, type: 'pointermove', button: -1, clientX: 460 });
  api.handlePointerUpOrCancel({ ...nib, type: 'pointerup', buttons: 0, pressure: 0 });
  if (state.tool !== 'highlighter' || state.eraserGestureActive || state.queuedPenButton) {
    throw new Error("La gomme doit servir pour un seul geste puis rendre la main au surligneur");
  }
  api.handlePointerMove({ ...rubber, type: 'pointermove', buttons: 32 });
  api.handlePointerMove({ ...rubber, type: 'pointermove', button: -1, buttons: 32, pressure: 0.01 });
  if (!state.eraserGestureActive) throw new Error("Un nouvel appui gomme rapide avec contact léger doit être reconnu");
  api.handlePointerUpOrCancel({ ...rubber, type: 'pointerup', buttons: 0 });
  if (state.tool !== 'highlighter' || state.waitBarrelReleaseBeforeHoverTrigger) {
    throw new Error("Le relâchement du bouton 5 ne doit pas bloquer l'appui suivant");
  }
  state.penButtonMode = 'hold';
  const nativeEraser = nativeEvents.get('inkflow://pen-eraser-hover');
  nativeEraser();
  if (state.queuedPenButton) throw new Error('Le signal HID ne doit pas armer la gomme en mode maintien');
  state.penButtonMode = 'tap';
  const contact = { ...nib, pointerId: 17, clientX: 265, clientY: 255 };
  const noButton = { ...contact, button: -1, buttons: 0, pressure: 0 };
  const canvas = elementsById.get('inkCanvas');
  canvas.dispatchEvent({ ...noButton, type: 'pointerenter' });
  nativeEraser();
  if (elementsById.get('eraserCursor').style.display !== 'block') throw new Error('Cercle gomme absent après inversion HID');
  canvas.dispatchEvent({ ...noButton, type: 'pointermove' });
  api.handlePointerDown({ ...contact, type: 'pointerdown' });
  nativeEraser();
  if (!state.eraserGestureActive || state.queuedPenButton) throw new Error('Le signal HID doit être consommé une seule fois');
  api.handlePointerUpOrCancel({ ...noButton, type: 'pointerup', button: 0 });
  if (initialPage.strokes.length !== initialStrokes || state.tool !== 'highlighter') {
    throw new Error('Le clic HID suivi du contact normal doit effacer le trait et restaurer le surligneur');
  }
  api.performUndo();
  state.penButtonMode = 'hold';
  state.tool = 'pen';
  state.waitBarrelReleaseBeforeHoverTrigger = false;
  console.log('✓ [3/4] Boutons physiques du stylet vérifiés en maintien et en appui simple, avec retour automatique et roue de couleurs');

  // 3. Vérification de l'import PDF haute résolution, du stockage IndexedDB séparé et de l'export PDF via Tauri v2 IPC
  const samplePdfBytes = await api.generateSampleCoursePdfBytes();
  await api.importPdfFromBuffer(samplePdfBytes, 'Cours-Tauri-WebView2.pdf', 'new-notebook');
  const activeNb = state.notebooks.find((n) => n.id === state.activeNotebookId);
  const pdfPages = state.pagesByNotebook.get(activeNb.id);
  if (!activeNb.pdfId || pdfPages.length !== 2) {
    throw new Error('L\'import PDF dans un nouveau cahier n\'a pas généré les 2 pages attendues');
  }

  // Ajout d'une annotation au stylet sur la page 1 du PDF puis exportation via pdf-lib + Tauri v2 save_binary_file
  pdfPages[0].strokes.push({
    id: 'st_tauri_verify',
    tool: 'pen',
    color: '#dc2626',
    size: 4,
    smoothing: 0.65,
    pressureMode: 'dynamic',
    points: [
      { x: 120, y: 240, pressure: 0.6 },
      { x: 180, y: 260, pressure: 0.75 },
      { x: 240, y: 230, pressure: 0.65 }
    ]
  });

  const exportPanel = sandbox.document.getElementById('exportPopover');
  const sidebarExport = sandbox.document.getElementById('btnExportPdfSidebar');
  exportPanel.classList.add('hidden');
  sidebarExport.dispatchEvent({ type: 'click' });
  if (exportPanel.classList.contains('hidden')) throw new Error('Le bouton PDF de la bibliothèque doit ouvrir le menu Exporter');
  sandbox.document.getElementById('btnCloseExportPopover').dispatchEvent({ type: 'click' });
  if (!exportPanel.classList.contains('hidden')) throw new Error('Le menu Exporter doit pouvoir se fermer');

  const exportedBytes = await api.exportAnnotatedPdfWithPdfLib('notebook', true);
  if (!exportedBytes || exportedBytes.byteLength < 1000 || savedTauriFiles.length === 0) {
    throw new Error('L\'exportation PDF via pdf-lib + Tauri v2 save_binary_file a échoué');
  }

  // Vérification du Lasso sur zone PDF : sélection, déplacement, copie/collage et enregistrement dans Éléments
  const pdfImgBefore = (pdfPages[0].images || []).length;
  state.tool = 'lasso';
  state.lassoAction = 'draw';
  state.lassoPolygon = [
    { x: 420, y: 340 },
    { x: 560, y: 340 },
    { x: 560, y: 440 },
    { x: 420, y: 440 }
  ];
  api.handleLassoPointerUp();
  if (!state.lassoPdfClip || !state.selectionBounds || state.lassoPdfClip.width < 100) {
    throw new Error('La sélection d\'une zone PDF au Lasso n\'a pas généré de lassoPdfClip');
  }
  const savedPdfEl = api.saveLassoSelectionAsElement('Extrait PDF Vérif');
  if (!savedPdfEl || !Array.isArray(savedPdfEl.images) || savedPdfEl.images.length !== 1) {
    throw new Error('L\'enregistrement d\'une zone PDF sélectionnée dans les Éléments a échoué');
  }
  const copiedPdfOk = api.copyLassoSelection();
  if (!copiedPdfOk || !state.lassoClipboard || !state.lassoClipboard.images || state.lassoClipboard.images.length !== 1) {
    throw new Error('La copie (Ctrl+C) d\'une zone PDF sélectionnée au Lasso a échoué');
  }
  // Déplacement direct de la zone PDF sélectionnée : doit matérialiser l'image et la déplacer
  const pdfBoxCenterX = (state.selectionBounds.minX + state.selectionBounds.maxX) * 0.5;
  const pdfBoxCenterY = (state.selectionBounds.minY + state.selectionBounds.maxY) * 0.5;
  api.handlePointerDown({
    pointerId: 88,
    pointerType: 'mouse',
    button: 0,
    buttons: 1,
    clientX: pdfBoxCenterX * state.zoom + state.panX,
    clientY: pdfBoxCenterY * state.zoom + state.panY,
    pressure: 0.5,
    timeStamp: 5100,
    cancelable: true,
    preventDefault: () => {}
  });
  api.handlePointerMove({
    pointerId: 88,
    pointerType: 'mouse',
    button: 0,
    buttons: 1,
    clientX: (pdfBoxCenterX + 45) * state.zoom + state.panX,
    clientY: (pdfBoxCenterY + 30) * state.zoom + state.panY,
    pressure: 0.5,
    timeStamp: 5120,
    cancelable: true,
    preventDefault: () => {}
  });
  api.handlePointerUpOrCancel({
    pointerId: 88,
    pointerType: 'mouse',
    button: 0,
    buttons: 0,
    clientX: (pdfBoxCenterX + 45) * state.zoom + state.panX,
    clientY: (pdfBoxCenterY + 30) * state.zoom + state.panY,
    pressure: 0,
    timeStamp: 5140
  });
  if ((pdfPages[0].images || []).length !== pdfImgBefore + 1 || state.lassoPdfClip !== null) {
    throw new Error('Le déplacement d\'une zone PDF au Lasso n\'a pas matérialisé l\'image sur la page');
  }
  const pastedPdfOk = api.pasteLassoSelection();
  if (!pastedPdfOk || (pdfPages[0].images || []).length !== pdfImgBefore + 2) {
    throw new Error('Le collage (Ctrl+V) d\'une zone PDF copiée a échoué');
  }
  const insertedPdfElOk = api.insertElementIntoActivePage(savedPdfEl);
  if (!insertedPdfElOk || (pdfPages[0].images || []).length !== pdfImgBefore + 3) {
    throw new Error('La réinsertion d\'un élément PDF depuis la bibliothèque Éléments a échoué');
  }
  pdfPages[0].images.splice(pdfImgBefore);
  state.selectedIds.images.clear();
  state.lassoPdfClip = null;
  state.selectionBounds = null;
  state.tool = 'pen';

  // Vérification du mode plein écran natif Tauri v2 (masquage de la barre de titre Windows)
  const fsOn = await api.toggleFullscreenMode();
  const fsBtn = elementsById.get('btnFullscreenToggle');
  if (!fsOn || !sandbox.__mockFullscreen || !fsBtn.classList.contains('active')) {
    throw new Error('L\'activation du mode plein écran natif Tauri v2 a échoué');
  }
  const fsOff = await api.toggleFullscreenMode();
  if (fsOff || sandbox.__mockFullscreen || fsBtn.classList.contains('active')) {
    throw new Error('La sortie du mode plein écran natif Tauri v2 a échoué');
  }

  // Vérification de la page plein écran de gestion de fichiers GoodNotes (#gnFilesPage)
  const openedFiles = api.openFilesPage('all');
  const filesPageEl = elementsById.get('gnFilesPage');
  if (!openedFiles || !state.filesPageOpen || filesPageEl.classList.contains('hidden')) {
    throw new Error('L\'ouverture de la page plein écran des fichiers GoodNotes a échoué');
  }
  const dupNb = await api.duplicateNotebookById(activeNb.id);
  if (!dupNb || dupNb.id === activeNb.id || !dupNb.title.includes('(copie)')) {
    throw new Error('La duplication d\'un cahier depuis la page fichiers a échoué');
  }
  api.closeFilesPage();
  if (state.filesPageOpen || !filesPageEl.classList.contains('hidden')) {
    throw new Error('La fermeture de la page plein écran des fichiers GoodNotes a échoué');
  }

  // Vérification de l'empilement vertical A4 (avec espace PAGE_STACK_GAP) + fond de bureau constant (#e6e5e4)
  const pdfStack = api.getBoundedStackInfo(pdfPages[0]);
  if (!pdfStack || pdfStack.items.length !== 2) {
    throw new Error('L\'empilement vertical des pages bornées/A4 n\'a pas retourné les 2 pages attendues');
  }
  const expectedDeltaY = pdfStack.items[0].height + api.PAGE_STACK_GAP;
  const actualDeltaY = pdfStack.items[1].relY - pdfStack.items[0].relY;
  if (actualDeltaY !== expectedDeltaY) {
    throw new Error(`Espacement vertical inter-pages inattendu: ${actualDeltaY} au lieu de ${expectedDeltaY}`);
  }
  const prevTone = pdfPages[0].paperTone;
  const deskLightBefore = api.getBoundedDeskBackdropColor();
  pdfPages[0].paperTone = 'dark';
  const deskLightAfterDarkPaper = api.getBoundedDeskBackdropColor();
  pdfPages[0].paperTone = 'blueprint';
  const deskLightAfterBlueprint = api.getBoundedDeskBackdropColor();
  pdfPages[0].paperTone = prevTone;
  if (deskLightBefore !== '#e6e5e4' || deskLightAfterDarkPaper !== '#e6e5e4' || deskLightAfterBlueprint !== '#e6e5e4') {
    throw new Error(`La couleur du fond autour de la feuille A4 ne doit pas changer avec la couleur du papier (${deskLightBefore} / ${deskLightAfterDarkPaper} / ${deskLightAfterBlueprint})`);
  }

  // Vérification du sélecteur de couleur GoodNotes 6 (+ ajout d'une couleur sélectionnable + préréglages par outil)
  const penSlotsBefore = state.toolMemory.pen.colorSlots.length;
  const openedColorPop = api.openGnColorPopover({ mode: 'add-slot', toolKey: 'pen', anchorEl: elementsById.get('gnSubAddColorBtn') });
  if (!openedColorPop || !api.getGnColorPopoverState().open) {
    throw new Error('L\'ouverture du popover couleur GoodNotes via le bouton + a échoué');
  }
  api.applyColorFromGnPopover('#82218b', { close: true });
  if (state.toolMemory.pen.colorSlots.length !== penSlotsBefore + 1 || state.penColor !== '#82218b') {
    throw new Error('La sélection d\'une couleur depuis le menu + n\'a pas ajouté une nouvelle pastille sélectionnable');
  }
  if (api.getGnColorPopoverState().open) {
    throw new Error('Le popover couleur GoodNotes aurait dû se fermer après ajout de la couleur');
  }
  const removedSlot = api.removeToolColorSlot('pen', state.toolMemory.pen.colorSlots.length - 1);
  if (!removedSlot || state.toolMemory.pen.colorSlots.length !== penSlotsBefore) {
    throw new Error('La suppression d\'un emplacement de couleur a échoué');
  }
  if (api.getToolColorPresets('pen').length < 15 || api.getToolColorPresets('highlighter').length < 5 || api.getToolColorPresets('tape').length < 9) {
    throw new Error('Les palettes de préréglages GoodNotes par outil sont incomplètes');
  }

  // Vérification du déplacement d'une sélection Lasso (et après duplication) même lorsque l'outil actif est Stylo
  state.tool = 'pen';
  const targetStroke = pdfPages[0].strokes[pdfPages[0].strokes.length - 1];
  state.selectedIds.strokes.clear();
  state.selectedIds.shapes.clear();
  state.selectedIds.texts.clear();
  state.selectedIds.strokes.add(targetStroke.id);
  api.computeSelectionBounds();
  api.duplicateLassoSelection();
  const strokesCountAfterDup = pdfPages[0].strokes.length;
  const dupStroke = pdfPages[0].strokes[pdfPages[0].strokes.length - 1];
  const origDupX = dupStroke.points[0].x;
  const sb = state.selectionBounds;
  const dragStartScreenX = ((sb.minX + sb.maxX) * 0.5) * state.zoom + state.panX;
  const dragStartScreenY = ((sb.minY + sb.maxY) * 0.5) * state.zoom + state.panY;
  api.handlePointerDown({
    pointerId: 33,
    pointerType: 'pen',
    button: 0,
    buttons: 1,
    clientX: dragStartScreenX,
    clientY: dragStartScreenY,
    pressure: 0.6,
    timeStamp: 5000,
    cancelable: true,
    preventDefault: () => {}
  });
  api.handlePointerMove({
    pointerId: 33,
    pointerType: 'pen',
    button: -1,
    buttons: 1,
    clientX: dragStartScreenX + 60,
    clientY: dragStartScreenY + 25,
    pressure: 0.6,
    timeStamp: 5020,
    cancelable: true,
    preventDefault: () => {}
  });
  api.handlePointerUpOrCancel({
    pointerId: 33,
    pointerType: 'pen',
    button: 0,
    buttons: 0,
    clientX: dragStartScreenX + 60,
    clientY: dragStartScreenY + 25,
    pressure: 0,
    timeStamp: 5040
  });
  if (pdfPages[0].strokes.length !== strokesCountAfterDup) {
    throw new Error('Cliquer dans une sélection Lasso (après copie) en outil Stylo a dessiné un nouveau trait au lieu de déplacer la sélection');
  }
  if (Math.abs(dupStroke.points[0].x - origDupX) < 10) {
    throw new Error('Le glisser-déposer d\'une sélection Lasso dupliquée en outil Stylo n\'a pas déplacé le trait copié');
  }

  // Glisser un trait vers la deuxième feuille, puis annuler et rétablir les deux pages ensemble.
  const beforeTransfer = { panX: state.panX, panY: state.panY, zoom: state.zoom, activePageId: state.activePageId };
  const from = state.selectionBounds;
  const drag = { pointerId: 34, pointerType: 'pen', button: 0, buttons: 1, pressure: 0.6,
    clientX: (from.minX + from.maxX) / 2 * state.zoom + state.panX,
    clientY: (from.minY + from.maxY) / 2 * state.zoom + state.panY };
  const drop = { ...drag, clientX: (pdfStack.items[1].relX + 200) * state.zoom + state.panX,
    clientY: (actualDeltaY + 200) * state.zoom + state.panY };
  api.handlePointerDown(drag);
  api.handlePointerMove({ ...drop, button: -1 });
  api.handlePointerUpOrCancel({ ...drop, buttons: 0, pressure: 0 });
  const hasMovedStroke = p => p.strokes.some(s => s.id === dupStroke.id);
  if (state.activePageId !== pdfPages[1].id || hasMovedStroke(pdfPages[0]) || !hasMovedStroke(pdfPages[1]) ||
      Math.abs((state.selectionBounds.minY + state.selectionBounds.maxY) / 2 - 200) > 1) {
    throw new Error('Dépôt inter-pages incorrect ou coordonnées locales erronées');
  }
  if (!api.performUndo() || !hasMovedStroke(pdfPages[0]) || hasMovedStroke(pdfPages[1]) ||
      !api.performRedo() || hasMovedStroke(pdfPages[0]) || !hasMovedStroke(pdfPages[1]) || !api.performUndo()) {
    throw new Error('Annuler/rétablir doit déplacer le trait sans le dupliquer');
  }
  Object.assign(state, beforeTransfer, { zoom: 3, panX: -100, panY: -100 });
  const finger = { pointerId: 35, pointerType: 'mouse', button: 1, buttons: 4, clientX: 450, clientY: 400 };
  api.handlePointerDown(finger);
  api.handlePointerMove({ ...finger, clientX: 10000, clientY: 320 });
  if (state.panX !== 744 || state.panY !== -180) throw new Error('En zoom, le bord gauche doit dépasser le centre');
  api.handlePointerMove({ ...finger, clientX: -10000, clientY: 320 });
  if (Math.abs(state.panX + pdfStack.items[0].width * state.zoom - 456) > 1) {
    throw new Error('En zoom, le bord droit doit dépasser le centre avec la même marge');
  }
  api.handlePointerUpOrCancel({ ...finger, buttons: 0 });
  Object.assign(state, beforeTransfer);

  // Vérification des paramètres du Ruban GoodNotes 6 (Ruban droit / libre + Supprimer tout le ruban)
  state.tool = 'tape';
  state.tapeForceStraight = false;
  pdfPages[0].tapes = [
    { id: 'tp_verify_free', x1: 40, y1: 40, x2: 140, y2: 60, straight: false, points: [{ x: 40, y: 40 }, { x: 90, y: 55 }, { x: 140, y: 60 }], thickness: 26, color: '#ff5f67', revealed: false },
    { id: 'tp_verify_straight', x1: 40, y1: 120, x2: 180, y2: 120, straight: true, thickness: 26, color: '#ff9f49', revealed: false }
  ];
  const removedTapesCount = api.removeAllTapesOnActivePage();
  if (removedTapesCount !== 2 || pdfPages[0].tapes.length !== 0) {
    throw new Error('Le bouton "Supprimer tout le ruban" n\'a pas effacé tous les rubans de la page');
  }

  // Vérification #1 : Règle graduée virtuelle rotative + aimantation de tracé sur le bord supérieur
  const rulerShown = api.toggleVirtualRuler(true);
  const rState = api.getVirtualRulerState();
  if (!rulerShown || !rState.visible) {
    throw new Error('La règle virtuelle (#1) ne s\'est pas activée correctement');
  }
  const topEdgeScreenY = rState.cy - rState.thickness * 0.5;
  const nearWorldStart = {
    x: (rState.cx - 80 - state.panX) / state.zoom,
    y: (topEdgeScreenY - 8 - state.panY) / state.zoom
  };
  const nearWorldNext = {
    x: (rState.cx + 80 - state.panX) / state.zoom,
    y: (topEdgeScreenY - 19 - state.panY) / state.zoom
  };
  const snapped1 = api.snapWorldPointToVirtualRuler(nearWorldStart, true);
  const snapped2 = api.snapWorldPointToVirtualRuler(nearWorldNext, false);
  if (Math.abs(snapped2.y - snapped1.y) > 0.05) {
    throw new Error(`Le guidage sur le bord de la règle virtuelle (#1) n'a pas projeté le trait en ligne droite (dy=${Math.abs(snapped2.y - snapped1.y)})`);
  }
  api.toggleVirtualRuler(false);

  // Vérification #4 : Onglets multi-documents (ouverture, bascule et fermeture d'onglet)
  const firstNbId = state.notebooks.find((n) => !n.trashedAt && n.id !== state.activeNotebookId)?.id;
  if (firstNbId) {
    api.openNotebookInTab(firstNbId, false);
    const tabsBeforeClose = (state.openNotebookTabIds || []).length;
    if (tabsBeforeClose < 2) {
      throw new Error('L\'ouverture d\'un second cahier dans les onglets (#4) n\'a pas ajouté d\'onglet');
    }
    const closedOk = api.closeNotebookTab(firstNbId);
    if (!closedOk || state.openNotebookTabIds.length !== tabsBeforeClose - 1) {
      throw new Error('La fermeture d\'un onglet de cahier (#4) a échoué');
    }
  }

  // Vérification #6 : Bibliothèque d'Éléments / Stickers réutilisables (enregistrement Lasso + insertion modèle)
  state.selectedIds.strokes.clear();
  state.selectedIds.shapes.clear();
  state.selectedIds.texts.clear();
  state.selectedIds.strokes.add(dupStroke.id);
  const savedEl = api.saveLassoSelectionAsElement('Schéma Vérif');
  if (!savedEl || !api.getSavedElementsLibrary().some((e) => e.id === savedEl.id)) {
    throw new Error('L\'enregistrement d\'une sélection Lasso dans la Bibliothèque d\'Éléments (#6) a échoué');
  }
  const shapesBeforeElInsert = (pdfPages[0].shapes || []).length;
  const insertedBuiltin = api.insertElementIntoActivePage(api.BUILTIN_VECTOR_ELEMENTS[0]);
  if (!insertedBuiltin || (pdfPages[0].shapes || []).length <= shapesBeforeElInsert || state.selectedIds.shapes.size === 0) {
    throw new Error('L\'insertion d\'un modèle vectoriel depuis la Bibliothèque d\'Éléments (#6) a échoué');
  }

  // Vérification #9 : Recherche de texte hors-ligne dans le PDF importé & les cartes texte (Ctrl+F)
  pdfPages[0].texts = pdfPages[0].texts || [];
  pdfPages[0].texts.push({ id: 'txt_search_verify', x: 80, y: 120, width: 220, text: 'Théorème de Cauchy-Schwarz' });
  api.openPdfSearchBar();
  const textMatches = await api.runPdfAndNotebookSearch('Cauchy');
  if (!Array.isArray(textMatches) || textMatches.length < 1) {
    throw new Error('La recherche (#9) n\'a pas trouvé le texte d\'une carte texte du cahier');
  }
  const pdfMatches = await api.runPdfAndNotebookSearch('Page');
  if (!Array.isArray(pdfMatches) || pdfMatches.length < 1 || !pdfMatches.some((m) => m.source === 'pdf')) {
    throw new Error('La recherche PDF hors-ligne (#9) n\'a pas trouvé de texte natif dans le PDF importé');
  }
  api.closePdfSearchBar();

  // Vérification #3 : API et DOM de recadrage d'images présents
  if (typeof api.openImageCropModal !== 'function' || typeof api.applyImageCrop !== 'function' || !sandbox.document.getElementById('modalImageCrop')) {
    throw new Error('Les contrôles de recadrage d\'images (#3) sont introuvables');
  }

  // Vérification positionnement du bouton Fichiers à gauche + Personnalisation de la barre d'outils
  const rawHtml = fs.readFileSync(path.resolve(__dirname, '..', 'index.html'), 'utf8');
  const leftBarMatch = rawHtml.match(/id="gnBarLeft"[\s\S]*?<div class="gn-bar-group gn-bar-center"/);
  if (!leftBarMatch || !leftBarMatch[0].includes('id="btnOpenFilesView"')) {
    throw new Error('Le bouton Mes fichiers (#btnOpenFilesView) doit être placé dans la zone gauche (#gnBarLeft)');
  }
  api.setToolbarItemVisibility('toolLaser', false);
  const laserBtn = sandbox.document.getElementById('toolLaser');
  if (!api.getToolbarCustomizationConfig().hiddenIds.includes('toolLaser') || (laserBtn && !laserBtn.classList.contains('toolbar-item-hidden'))) {
    throw new Error('Le masquage d\'un outil via la personnalisation de la barre d\'outils a échoué');
  }
  api.reorderToolbarItems('center', ['toolEraser', 'toolPen']);
  const reordered = api.getToolbarCustomizationConfig().centerOrder;
  if (reordered[0] !== 'toolEraser' || reordered[1] !== 'toolPen') {
    throw new Error('La réorganisation des outils de la barre d\'outils a échoué');
  }
  api.setToolbarPosition('bottom');
  if (api.getToolbarCustomizationConfig().position !== 'bottom' || !sandbox.document.documentElement.classList.contains('toolbar-pos-bottom')) {
    throw new Error('Le passage de la barre d\'outils en bas a échoué');
  }
  api.setDocTabsVisibility(false);
  if (api.getToolbarCustomizationConfig().showDocTabs !== false) {
    throw new Error('Le masquage de la barre d\'onglets via la personnalisation a échoué');
  }
  const resetCfg = api.resetToolbarCustomization();
  if (resetCfg.position !== 'top' || resetCfg.showDocTabs !== true || resetCfg.hiddenIds.length !== 0 || resetCfg.centerOrder[0] !== 'toolPen') {
    throw new Error('La réinitialisation de la barre d\'outils par défaut a échoué');
  }

  // Vérification b34beab : Sous-barre Lasso enrichie (filtres, alignement, redressement, capture PNG, images) + Circle-to-Lasso + Split View
  const lassoPage = api.getActivePage();
  lassoPage.strokes.push(
    { id: 'st_align_1', tool: 'pen', color: '#111827', size: 4, points: [{ x: 110, y: 200, pressure: 0.5 }, { x: 190, y: 214, pressure: 0.5 }, { x: 250, y: 224, pressure: 0.5 }] },
    { id: 'st_align_2', tool: 'pen', color: '#111827', size: 4, points: [{ x: 160, y: 280, pressure: 0.5 }, { x: 260, y: 282, pressure: 0.5 }] }
  );
  lassoPage.images = lassoPage.images || [];
  lassoPage.images.push({ id: 'img_lasso_1', x: 120, y: 210, width: 100, height: 80, src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' });
  state.circleToLasso = true;
  const circlePts = [];
  for (let i = 0; i <= 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    circlePts.push({ x: 185 + Math.cos(a) * 140, y: 245 + Math.sin(a) * 110 });
  }
  const circleOk = api.tryCircleToLassoSelection(circlePts, lassoPage);
  if (!circleOk || !state.selectedIds.images || !state.selectedIds.images.has('img_lasso_1') || !state.selectedIds.strokes.has('st_align_1')) {
    throw new Error('La sélection Circle-to-Lasso (traits + images) a échoué');
  }
  const alignedOk = api.alignLassoHandwriting('left');
  if (!alignedOk) {
    throw new Error('L\'alignement de l\'écriture manuscrite au Lasso a échoué');
  }
  state.selectedIds.strokes.clear();
  state.selectedIds.strokes.add('st_align_1');
  api.computeSelectionBounds();
  const straightenOk = api.straightenLassoSelection();
  if (!straightenOk) {
    throw new Error('Le redressement de ligne manuscrite au Lasso a échoué');
  }
  const shotOk = await api.captureLassoSelectionScreenshot();
  if (!shotOk) {
    throw new Error('La capture PNG de la sélection Lasso a échoué');
  }

  // Vérification Split View (ouverture, zoom boutons + barre flottante + pinch 2 doigts + Ctrl+Molette, échange, fermeture)
  const splitToggleIndex = html.indexOf('id="btnToggleSplitView"');
  if (!(html.indexOf('id="gnBarRight"') < splitToggleIndex && splitToggleIndex < html.indexOf('id="docTabsBar"')) ||
      !api.getToolbarCustomizationConfig().rightOrder.includes('btnToggleSplitView')) {
    throw new Error('Le bouton Vue divisée doit faire partie des actions de droite de la barre d’outils');
  }
  api.setDocTabsVisibility(false);
  const splitToggle = sandbox.document.getElementById('btnToggleSplitView');
  splitToggle.dispatchEvent({ type: 'click', stopPropagation() {} });
  const splitOpened = splitToggle.getAttribute('aria-pressed') === 'true';
  api.setDocTabsVisibility(true);
  if (!splitOpened || !state.splitView.open) {
    throw new Error('L\'ouverture de la Vue divisée (Split View) a échoué');
  }
  if (!state.splitView.pageId || state.splitView.pageId === state.activePageId) {
    throw new Error('La vue divisée doit ouvrir une page différente dans le second volet');
  }
  const splitDivider = sandbox.document.getElementById('splitResizer');
  splitDivider.dispatchEvent({ type: 'keydown', key: 'ArrowRight', preventDefault() {} });
  const leftWidthBeforeSwap = state.splitView.ratio;
  if (splitDivider.getAttribute('aria-valuenow') !== '55') {
    throw new Error('Le séparateur doit permettre d’ajuster la largeur du volet gauche');
  }
  api.fitSplitPaneToWidth();
  const baseSplitZoom = state.splitView.zoom;
  const btnSplitFZIn = sandbox.document.getElementById('btnSplitFloatZoomIn');
  const btnSplitFZOut = sandbox.document.getElementById('btnSplitFloatZoomOut');
  const btnSplitFZFit = sandbox.document.getElementById('btnSplitFloatZoomFit');
  if (!btnSplitFZIn || !btnSplitFZOut || !btnSplitFZFit) {
    throw new Error('Les contrôles flottants de zoom du Split View sont introuvables');
  }
  btnSplitFZIn.dispatchEvent({ type: 'click', stopPropagation: () => {} });
  if (!(state.splitView.zoom > baseSplitZoom)) {
    throw new Error('Le bouton flottant Zoom avant (+) du Split View n\'a pas augmenté le zoom');
  }
  const zoomedInTwice = state.splitView.zoom;
  btnSplitFZOut.dispatchEvent({ type: 'click', stopPropagation: () => {} });
  if (!(state.splitView.zoom < zoomedInTwice)) {
    throw new Error('Le bouton flottant Zoom arrière (−) du Split View n\'a pas diminué le zoom');
  }
  // Pinch-to-Zoom 2 doigts tactiles sur #splitViewport
  const splitVp = sandbox.document.getElementById('splitViewport');
  const zoomBeforePinch = state.splitView.zoom;
  splitVp.dispatchEvent({ type: 'pointerdown', pointerId: 201, pointerType: 'touch', clientX: 200, clientY: 300, target: splitVp });
  splitVp.dispatchEvent({ type: 'pointerdown', pointerId: 202, pointerType: 'touch', clientX: 300, clientY: 300, target: splitVp });
  splitVp.dispatchEvent({ type: 'pointermove', pointerId: 202, pointerType: 'touch', clientX: 400, clientY: 300, cancelable: true, preventDefault: () => {} });
  splitVp.dispatchEvent({ type: 'pointerup', pointerId: 202, pointerType: 'touch', clientX: 400, clientY: 300 });
  splitVp.dispatchEvent({ type: 'pointerup', pointerId: 201, pointerType: 'touch', clientX: 200, clientY: 300 });
  if (!(state.splitView.zoom > zoomBeforePinch * 1.4)) {
    throw new Error('Le pincement tactile à 2 doigts (Pinch-to-Zoom) sur Split View n\'a pas zoomé le document');
  }
  // Ctrl+Molette sur #splitViewport
  const zoomBeforeWheel = state.splitView.zoom;
  splitVp.dispatchEvent({ type: 'wheel', ctrlKey: true, deltaY: 100, clientX: 300, clientY: 300, preventDefault: () => {} });
  if (!(state.splitView.zoom < zoomBeforeWheel)) {
    throw new Error('Ctrl+Molette (dézoom) sur Split View n\'a pas réduit le zoom');
  }
  // Vérifie le bornage [20% - 500%]
  api.applySplitZoom(100);
  if (Math.abs(state.splitView.zoom - 5.0) > 0.01 || !btnSplitFZIn.disabled) {
    throw new Error('Le zoom maximal du Split View (500%) et la désactivation du bouton + ont échoué');
  }
  api.applySplitZoom(0.01);
  if (Math.abs(state.splitView.zoom - 0.2) > 0.01 || !btnSplitFZOut.disabled) {
    throw new Error('Le zoom minimal du Split View (20%) et la désactivation du bouton − ont échoué');
  }
  btnSplitFZFit.dispatchEvent({ type: 'click', stopPropagation: () => {} });

  // Vérification Mode Lecture seule + édition droite/gauche en Split View
  const savedPanXRo = state.panX;
  const savedPanYRo = state.panY;
  const roOn = api.toggleReadOnlyMode();
  const roBtnEl = sandbox.document.getElementById('btnReadOnlyToggle');
  if (!roOn || !state.readOnlyMode || !sandbox.document.documentElement.classList.contains('read-only-mode') ||
      !roBtnEl.classList.contains('active') || roBtnEl.getAttribute('aria-pressed') !== 'true') {
    throw new Error('L\'activation du mode lecture seule a échoué');
  }
  const pgRo = api.getActivePage();
  const strokesBeforeRo = (pgRo.strokes || []).length;
  state.tool = 'pen';
  api.handlePointerDown({
    pointerId: 91,
    pointerType: 'pen',
    button: 0,
    buttons: 1,
    clientX: 300,
    clientY: 300,
    pressure: 0.6,
    timeStamp: 6100,
    cancelable: true,
    preventDefault: () => {}
  });
  api.handlePointerMove({
    pointerId: 91,
    pointerType: 'pen',
    button: 0,
    buttons: 1,
    clientX: 340,
    clientY: 320,
    pressure: 0.6,
    timeStamp: 6120,
    cancelable: true,
    preventDefault: () => {}
  });
  api.handlePointerUpOrCancel({
    pointerId: 91,
    pointerType: 'pen',
    button: 0,
    buttons: 0,
    clientX: 340,
    clientY: 320,
    pressure: 0,
    timeStamp: 6140
  });
  if ((pgRo.strokes || []).length !== strokesBeforeRo) {
    throw new Error('Le mode lecture seule a laissé un trait se dessiner au stylet');
  }
  state.panX = savedPanXRo;
  state.panY = savedPanYRo;

  const swapped = api.swapSplitViewPanes();
  const splitShellEl = elementsById.get('workspaceSplitShell');
  if (!swapped || state.splitView.editSide !== 'right' || !splitShellEl.classList.contains('split-edit-right') || state.readOnlyMode) {
    throw new Error('La bascule vers l\'édition à droite en Split View (avec sortie auto lecture seule) a échoué');
  }
  if (state.splitView.ratio !== leftWidthBeforeSwap) {
    throw new Error('La bascule d’édition doit conserver les largeurs physiques des volets');
  }
  const swappedBack = api.swapSplitViewPanes();
  if (!swappedBack || state.splitView.editSide !== 'left' || splitShellEl.classList.contains('split-edit-right')) {
    throw new Error('Le retour vers l\'édition à gauche en Split View a échoué');
  }
  // Écriture directe au stylet sur le panneau de droite (#splitViewport) sans cliquer sur « Éditer ici »
  state.tool = 'pen';
  const rightNbIdBefore = state.splitView.notebookId;
  const rightPagesList = state.pagesByNotebook.get(rightNbIdBefore) || [];
  const rightTargetPage = rightPagesList.find((p) => p.id === state.splitView.pageId) || rightPagesList[0];
  const rightStrokesBefore = (rightTargetPage.strokes || []).length;
  splitVp.dispatchEvent({
    type: 'pointerdown',
    pointerId: 95,
    pointerType: 'pen',
    button: 0,
    buttons: 1,
    clientX: 260,
    clientY: 260,
    pressure: 0.65,
    timeStamp: 6300,
    target: splitVp,
    cancelable: true,
    preventDefault: () => {}
  });
  api.handlePointerMove({
    pointerId: 95,
    pointerType: 'pen',
    button: 0,
    buttons: 1,
    clientX: 310,
    clientY: 285,
    pressure: 0.7,
    timeStamp: 6320,
    cancelable: true,
    preventDefault: () => {}
  });
  api.handlePointerUpOrCancel({
    pointerId: 95,
    pointerType: 'pen',
    button: 0,
    buttons: 0,
    clientX: 310,
    clientY: 285,
    pressure: 0,
    timeStamp: 6340
  });
  if (state.splitView.editSide !== 'right' || (rightTargetPage.strokes || []).length !== rightStrokesBefore + 1) {
    throw new Error('L\'écriture directe au stylet sur le panneau droit en Split View a échoué');
  }

  // Vérification Lecture seule sur 1 page sur 2 (gauche verrouillée -> stylet à gauche défile sans écrire ni basculer, droite reste éditable)
  api.setSplitReadOnlyScope('left', true);
  if (state.splitView.readOnlyScope !== 'left' || state.splitView.editSide !== 'right' || state.readOnlyMode) {
    throw new Error('L\'activation de la lecture seule uniquement à gauche (1 page sur 2) a échoué');
  }
  const leftLockedPages = state.pagesByNotebook.get(state.splitView.notebookId) || [];
  const leftLockedPage = leftLockedPages.find((p) => p.id === state.splitView.pageId) || leftLockedPages[0];
  const leftStrokesBefore = (leftLockedPage.strokes || []).length;
  const splitPanYBefore = state.splitView.panY;
  splitVp.dispatchEvent({
    type: 'pointerdown',
    pointerId: 96,
    pointerType: 'pen',
    button: 0,
    buttons: 1,
    clientX: 220,
    clientY: 300,
    pressure: 0.6,
    timeStamp: 6400,
    target: splitVp,
    cancelable: true,
    preventDefault: () => {}
  });
  splitVp.dispatchEvent({
    type: 'pointermove',
    pointerId: 96,
    pointerType: 'pen',
    button: 0,
    buttons: 1,
    clientX: 220,
    clientY: 250,
    pressure: 0.6,
    timeStamp: 6420,
    cancelable: true,
    preventDefault: () => {}
  });
  splitVp.dispatchEvent({
    type: 'pointerup',
    pointerId: 96,
    pointerType: 'pen',
    button: 0,
    buttons: 0,
    clientX: 220,
    clientY: 250,
    pressure: 0,
    timeStamp: 6440
  });
  if (state.splitView.editSide !== 'right' || (leftLockedPage.strokes || []).length !== leftStrokesBefore || state.splitView.panY === splitPanYBefore) {
    throw new Error('Le panneau gauche verrouillé en lecture seule n\'a pas bloqué l\'écriture / permis le défilement au stylet');
  }

  // Bascule inverse : lecture seule uniquement à droite (gauche devient éditable)
  api.setSplitReadOnlyScope('right', true);
  if (state.splitView.readOnlyScope !== 'right' || state.splitView.editSide !== 'left' || state.readOnlyMode) {
    throw new Error('L\'activation de la lecture seule uniquement à droite (1 page sur 2) a échoué');
  }
  // Retour à droite pour laisser le cahier attendu actif pour la suite du script
  api.swapSplitViewPanes({ silent: true });
  if (state.splitView.editSide !== 'right' || state.splitView.readOnlyScope !== 'left') {
    throw new Error('L\'inversion du côté en lecture seule via swapSplitViewPanes a échoué');
  }
  const splitClosed = api.closeSplitView();
  if (!splitClosed || state.splitView.open) {
    throw new Error('La fermeture de la Vue divisée (Split View) a échoué');
  }

  // Vérification 56a57ab & 38a45ff : Un appui hors de la sélection (Lasso ou Forme) la termine sans dessiner ; suppression sans toast parasite
  const activePg = api.getActivePage();
  state.tool = 'pen';
  state.selectedIds.strokes.clear();
  state.selectedIds.shapes.clear();
  state.selectedIds.texts.clear();
  if (state.selectedIds.images) state.selectedIds.images.clear();
  state.selectedIds.strokes.add(activePg.strokes[0].id);
  api.computeSelectionBounds();
  const strokesBeforeOutsideTap = activePg.strokes.length;
  // Appui + glissement loin hors de la sélection Lasso : doit uniquement désélectionner sans créer de trait
  api.handlePointerDown({
    pointerId: 77,
    pointerType: 'pen',
    button: 0,
    buttons: 1,
    clientX: 15,
    clientY: 15,
    pressure: 0.6,
    timeStamp: 6000,
    cancelable: true,
    preventDefault: () => {}
  });
  api.handlePointerMove({
    pointerId: 77,
    pointerType: 'pen',
    button: -1,
    buttons: 1,
    clientX: 45,
    clientY: 45,
    pressure: 0.6,
    timeStamp: 6020,
    cancelable: true,
    preventDefault: () => {}
  });
  api.handlePointerUpOrCancel({
    pointerId: 77,
    pointerType: 'pen',
    button: 0,
    buttons: 0,
    clientX: 45,
    clientY: 45,
    pressure: 0,
    timeStamp: 6040
  });
  if (state.selectedIds.strokes.size !== 0 || activePg.strokes.length !== strokesBeforeOutsideTap) {
    throw new Error('Un appui hors de la sélection Lasso doit la terminer sans dessiner de nouveau trait');
  }

  const toastEl = sandbox.document.getElementById('toast');
  if (toastEl) toastEl.textContent = '';
  state.selectedIds.strokes.add(activePg.strokes[activePg.strokes.length - 1].id);
  api.computeSelectionBounds();
  api.deleteLassoSelection();
  if (toastEl && toastEl.textContent === 'Sélection supprimée') {
    throw new Error('La suppression d\'une sélection Lasso ne doit plus afficher la notification "Sélection supprimée"');
  }

  // Vérification : Sélecteur de feuille dans "Nouveau Cahier" -> ouvre la Bibliothèque de modèles (Papier) et applique au cahier créé
  const btnChooseNbPaper = sandbox.document.getElementById('btnChooseNewNotebookPaper');
  if (!btnChooseNbPaper) {
    throw new Error('Le bouton #btnChooseNewNotebookPaper est introuvable dans #modalNewNotebook');
  }
  const activePageBeforeNewNbPicker = api.getActivePage();
  const prevActivePagePaperType = activePageBeforeNewNbPicker.paperType;
  state.newNotebookTemplate = {
    paperType: 'seyes',
    paperTone: 'ivory',
    gridSize: 32,
    language: 'fr',
    sizeId: 'a4',
    orientation: 'portrait',
    customTemplateDataUrl: null,
    coverTemplateId: null,
    coverCustomDataUrl: null
  };
  btnChooseNbPaper.dispatchEvent({ type: 'click', stopPropagation: () => {}, preventDefault: () => {} });
  const tplStateDuringPick = api.getGnTemplateLibraryState();
  if (!tplStateDuringPick.open || tplStateDuringPick.mode !== 'new-notebook' || tplStateDuringPick.activeTab !== 'paper') {
    throw new Error('Le clic sur #btnChooseNewNotebookPaper doit ouvrir la bibliothèque de modèles en mode new-notebook sur l\'onglet Papier');
  }
  const btnLand = sandbox.document.getElementById('gnTplOrientLandscape');
  if (btnLand) btnLand.dispatchEvent({ type: 'click', stopPropagation: () => {}, preventDefault: () => {} });
  const applyTplBtn = sandbox.document.getElementById('gnTplBtnApply');
  if (!applyTplBtn || applyTplBtn.textContent !== 'Sélectionner') {
    throw new Error('En mode nouveau cahier, le bouton de validation de la bibliothèque doit afficher "Sélectionner"');
  }
  applyTplBtn.dispatchEvent({ type: 'click', stopPropagation: () => {}, preventDefault: () => {} });
  if (api.getGnTemplateLibraryState().open) {
    throw new Error('La bibliothèque de modèles doit se fermer après sélection pour un nouveau cahier');
  }
  if (activePageBeforeNewNbPicker.paperType !== prevActivePagePaperType) {
    throw new Error('Choisir un modèle pour un nouveau cahier ne doit pas modifier la page actuellement ouverte');
  }
  if (state.newNotebookTemplate.paperType !== 'seyes' || state.newNotebookTemplate.sizeId !== 'a4' || state.newNotebookTemplate.paperTone !== 'ivory' || state.newNotebookTemplate.orientation !== 'landscape') {
    throw new Error('Le modèle choisi dans la bibliothèque n\'a pas été mémorisé dans state.newNotebookTemplate');
  }
  const selectDefaultPaperEl = sandbox.document.getElementById('selectDefaultPaper');
  if (!selectDefaultPaperEl || selectDefaultPaperEl.value !== 'seyes') {
    throw new Error('#selectDefaultPaper doit refléter le modèle choisi (seyes)');
  }
  const nbPaperTitleEl = sandbox.document.getElementById('newNotebookPaperTitle');
  if (!nbPaperTitleEl || !/Seyès/i.test(nbPaperTitleEl.textContent)) {
    throw new Error('L\'aperçu du modèle dans la modale Nouveau Cahier n\'affiche pas le nom du papier choisi');
  }
  const nbPaperMetaEl = sandbox.document.getElementById('newNotebookPaperMeta');
  if (!nbPaperMetaEl || !/A4/.test(nbPaperMetaEl.textContent) || !/Paysage/.test(nbPaperMetaEl.textContent)) {
    throw new Error('Le résumé du modèle dans la modale Nouveau Cahier doit refléter le format et l\'orientation choisis');
  }

  // Vérification Avance automatique à l'écriture (déplacement droite + retour à la ligne au bord)
  api.setAutoAdvanceWriting(true);
  if (!state.autoAdvanceWriting || !sandbox.document.getElementById('gnAutoAdvanceSwitch')?.checked || sandbox.document.getElementById('settingsWritingAdvance')?.value !== 'auto') {
    throw new Error('L\'activation de l\'avance automatique à l\'écriture n\'a pas synchronisé les interrupteurs UI');
  }
  api.setAutoAdvanceWriting(false);

  // Vérification Bouton Personnalisation (sous Révision, avant Corbeille) & Atelier de personnalisation
  api.openPersonalizationPage();
  if (!state.filesPageOpen || state.filesPageTab !== 'personalization' || !sandbox.document.getElementById('gnFilesTabPersonalization')?.classList.contains('active')) {
    throw new Error('L\'ouverture de l\'onglet Personnalisation dans la Bibliothèque a échoué');
  }
  const personalization = sandbox.document.getElementById('gnFilesContent');
  const activePicker = sandbox.document.getElementById('persoToolbarActive');
  const queryPersonalization = personalization.querySelector;
  personalization.querySelector = (selector) => selector === '#persoToolbarActive' ? activePicker : queryPersonalization(selector);
  const finishOptions = ['classic', 'liquid-glass', 'material-expressive'].map((finish) => {
    const option = sandbox.document.createElement('button');
    option.setAttribute('data-perso-tb-finish', finish);
    return option;
  });
  const queryPersonalizationAll = personalization.querySelectorAll;
  personalization.querySelectorAll = (selector) => selector === '[data-perso-tb-finish]' ? finishOptions : queryPersonalizationAll(selector);
  api.setAppAccentColor('#4f46e5');
  if (api.getPersonalizationConfig().accentColor !== '#4f46e5' || sandbox.document.documentElement.getAttribute('data-custom-accent') !== 'true') {
    throw new Error('L\'application d\'une couleur d\'accentuation personnalisée a échoué');
  }
  if (!personalization?.innerHTML.includes('data-perso-tb-layout="bubbles"') || !personalization.innerHTML.includes('id="persoToolbarActive"')) {
    throw new Error('Les contrôles de style et de couleurs de la barre sont absents');
  }
  if (!finishOptions.every((option) => personalization.innerHTML.includes(`data-perso-tb-finish="${option.getAttribute('data-perso-tb-finish')}"`))) {
    throw new Error('Les sélecteurs de finition de la barre sont absents');
  }
  const root = sandbox.document.documentElement;
  const toolbarStyles = new Map();
  root.style.setProperty = (name, value) => toolbarStyles.set(name, value);
  root.style.removeProperty = (name) => toolbarStyles.delete(name);
  const localToolbarConfig = new Map();
  sandbox.localStorage.setItem = (key, value) => localToolbarConfig.set(key, value);
  api.setToolbarPosition('bottom');
  finishOptions[0].dispatchEvent({ type: 'click' });
  api.setToolbarAppearance({ layout: 'bubbles', surfaceColor: '#182252' });
  activePicker.value = '#fcd34d';
  activePicker.dispatchEvent({ type: 'input' });
  const toolbarConfig = JSON.parse(localToolbarConfig.get('inkflow_toolbar_config_v1'));
  if (toolbarConfig.layout !== 'bubbles' || toolbarConfig.position !== 'bottom' || toolbarConfig.finish !== 'classic' ||
      toolbarConfig.surfaceColor !== '#182252' || toolbarConfig.activeColor !== '#fcd34d' ||
      root.getAttribute('data-toolbar-layout') !== 'bubbles' || !root.classList.contains('toolbar-pos-bottom') ||
      toolbarStyles.get('--toolbar-surface-ink') !== '#ffffff' || toolbarStyles.get('--toolbar-active') !== '#fcd34d' ||
      toolbarStyles.get('--toolbar-active-ink') !== '#000000') {
    throw new Error('Les bulles, les couleurs lisibles ou leur sauvegarde n’ont pas été appliquées');
  }
  activePicker.value = '#182252';
  activePicker.dispatchEvent({ type: 'change' });
  if (toolbarStyles.get('--toolbar-active') !== '#182252' || toolbarStyles.get('--toolbar-active-ink') !== '#ffffff') {
    throw new Error('La validation du sélecteur n’applique pas le nouveau fond de l’outil actif');
  }
  finishOptions[1].dispatchEvent({ type: 'click' });
  activePicker.value = '#ff0088';
  activePicker.dispatchEvent({ type: 'change' });
  if (root.getAttribute('data-toolbar-finish') !== 'liquid-glass' || finishOptions[1].getAttribute('aria-pressed') !== 'true' ||
      root.getAttribute('data-toolbar-active') !== 'theme' || root.getAttribute('data-toolbar-surface') !== 'theme' ||
      ['surface', 'surface-ink', 'active', 'active-ink'].some(key => toolbarStyles.has('--toolbar-' + key))) {
    throw new Error('Liquid Glass doit retirer les deux couleurs personnalisées et leurs couleurs de contraste');
  }
  finishOptions[2].dispatchEvent({ type: 'click' });
  const expressiveConfig = JSON.parse(localToolbarConfig.get('inkflow_toolbar_config_v1'));
  if (root.getAttribute('data-toolbar-finish') !== 'material-expressive' || expressiveConfig.finish !== 'material-expressive' ||
      expressiveConfig.layout !== 'bubbles' || expressiveConfig.surfaceColor !== '#182252' || expressiveConfig.activeColor !== '#182252' ||
      toolbarStyles.get('--toolbar-active') !== '#182252' || toolbarStyles.get('--toolbar-surface') !== '#182252' ||
      finishOptions[1].getAttribute('aria-pressed') !== 'false' || finishOptions[2].getAttribute('aria-pressed') !== 'true') {
    throw new Error('Material Expressive doit conserver la disposition et les couleurs personnalisées');
  }
  api.setToolbarAppearance({ surfaceColor: null, activeColor: null });
  if (root.getAttribute('data-toolbar-layout') !== 'bubbles' || root.getAttribute('data-toolbar-finish') !== 'material-expressive' ||
      toolbarStyles.has('--toolbar-surface') || toolbarStyles.has('--toolbar-active')) {
    throw new Error('Le retour aux couleurs du thème doit conserver le style de la barre');
  }
  api.resetAllPersonalization();
  if (root.getAttribute('data-toolbar-layout') !== 'bar' || root.getAttribute('data-toolbar-finish') !== 'classic' || root.classList.contains('toolbar-pos-bottom')) {
    throw new Error('La réinitialisation ne rétablit pas le bandeau en haut');
  }
  api.closeFilesPage();

  api.openFilesPage();
  const returnButton = sandbox.document.getElementById('btnFilesReturnToCanvas');
  returnButton.dispatchEvent({ type: 'click' });
  if (state.filesPageOpen || windowCloseCount !== 0) {
    throw new Error('Retour à la note doit fermer uniquement la bibliothèque');
  }
  api.openFilesPage();
  const closeButton = sandbox.document.getElementById('btnCloseFilesPage');
  await Promise.all(closeButton.__listeners.click.map((listener) => listener()));
  if (windowCloseCount !== 1) {
    throw new Error('La croix de la bibliothèque doit fermer la fenêtre Tauri');
  }

  console.log(`✓ [4/4] Import PDF + Export annoté + Plein écran + Pile A4 + Couleurs + Lasso enrichi + Split View + Ruban + Pack #1/#3/#4/#6/#9 + Avance auto + Atelier Personnalisation vérifiés : ${savedTauriFiles[0].path} (${savedTauriFiles[0].byteLength} octets)`);
}

runVerification().catch((err) => {
  console.error('❌ Échec de la vérification WebView2 :', err);
  process.exit(1);
});
