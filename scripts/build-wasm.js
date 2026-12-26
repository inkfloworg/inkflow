#!/usr/bin/env node
/**
 * Compile le moteur Rust zéro-dépendance `src-rust/inkflow-engine` vers WebAssembly,
 * copie le binaire dans `vendor/inkflow_engine.wasm` et génère le chargeur autonome
 * 100 % hors-ligne `vendor/inkflow-engine-wasm.js` (sans `fetch()`, sans `atob()`, sans `Buffer`).
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const rootDir = path.resolve(__dirname, '..');
const crateDir = path.join(rootDir, 'src-rust', 'inkflow-engine');
const manifestPath = path.join(crateDir, 'Cargo.toml');
const builtWasmPath = path.join(
  crateDir,
  'target',
  'wasm32-unknown-unknown',
  'release',
  'inkflow_engine.wasm'
);
const vendorDir = path.join(rootDir, 'vendor');
const vendorWasmPath = path.join(vendorDir, 'inkflow_engine.wasm');
const vendorLoaderPath = path.join(vendorDir, 'inkflow-engine-wasm.js');

function generateLoaderSource(wasmBase64, byteLength) {
  return `/**
 * Chargeur WebAssembly autonome InkFlow (généré par scripts/build-wasm.js).
 * Zéro fetch(), zéro dépendance externe, compatible navigateur/PWA, WebView2/Tauri v2 et Node.js.
 * Taille binaire WASM : ${byteLength} octets.
 */
(function () {
  'use strict';
  var g = typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this);
  if (g.__INKFLOW_WASM_LOADER__ && g.__INKFLOW_WASM_LOADER__.version === 2) return;

  var WASM_B64 = '${wasmBase64}';
  var B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  var B64_LOOKUP = new Uint8Array(128);
  for (var i = 0; i < B64_CHARS.length; i++) B64_LOOKUP[B64_CHARS.charCodeAt(i)] = i;

  function decodeBase64(b64) {
    var len = b64.length;
    var pad = 0;
    if (len > 0 && b64.charCodeAt(len - 1) === 61) pad++;
    if (len > 1 && b64.charCodeAt(len - 2) === 61) pad++;
    var outLen = ((len * 3) >> 2) - pad;
    var out = new Uint8Array(outLen);
    var p = 0;
    for (var j = 0; j < len; j += 4) {
      var a = B64_LOOKUP[b64.charCodeAt(j)];
      var b = B64_LOOKUP[b64.charCodeAt(j + 1)];
      var c = B64_LOOKUP[b64.charCodeAt(j + 2)];
      var d = B64_LOOKUP[b64.charCodeAt(j + 3)];
      var triple = (a << 18) | (b << 12) | (c << 6) | d;
      if (p < outLen) out[p++] = (triple >> 16) & 255;
      if (p < outLen) out[p++] = (triple >> 8) & 255;
      if (p < outLen) out[p++] = triple & 255;
    }
    return out;
  }

  var loader = {
    version: 2,
    ready: false,
    exports: null,
    error: null,
    promise: null,
    init: function () {
      if (loader.ready && loader.exports) return Promise.resolve(loader.exports);
      if (loader.promise) return loader.promise;
      if (typeof WebAssembly === 'undefined') {
        loader.error = 'WebAssembly indisponible';
        return Promise.resolve(null);
      }
      var bytes;
      try {
        bytes = decodeBase64(WASM_B64);
      } catch (err) {
        loader.error = err && err.message ? err.message : String(err);
        return Promise.resolve(null);
      }
      // 1. Compilation synchrone (instantanée dans Node.js et petits modules web)
      try {
        var mod = new WebAssembly.Module(bytes);
        var inst = new WebAssembly.Instance(mod, {});
        loader.exports = inst.exports;
        loader.ready = true;
        loader.error = null;
        loader.promise = Promise.resolve(loader.exports);
        return loader.promise;
      } catch (_) {
        // 2. Repli asynchrone (ex. limite de compilation synchrone Chromium/WebView2), toujours sans fetch()
      }
      loader.promise = WebAssembly.instantiate(bytes, {})
        .then(function (res) {
          var inst = res && res.instance ? res.instance : res;
          loader.exports = inst && inst.exports ? inst.exports : null;
          loader.ready = Boolean(loader.exports);
          loader.error = null;
          return loader.exports;
        })
        .catch(function (err) {
          loader.error = err && err.message ? err.message : String(err);
          loader.ready = false;
          loader.exports = null;
          return null;
        });
      return loader.promise;
    }
  };

  g.__INKFLOW_WASM_LOADER__ = loader;
  loader.init();
})();
`;
}

function checkArtifacts() {
  if (!fs.existsSync(vendorWasmPath)) {
    throw new Error(`Binaire WASM manquant : ${vendorWasmPath}`);
  }
  if (!fs.existsSync(vendorLoaderPath)) {
    throw new Error(`Chargeur JS WASM manquant : ${vendorLoaderPath}`);
  }
  const wasmBytes = fs.readFileSync(vendorWasmPath);
  const loaderSrc = fs.readFileSync(vendorLoaderPath, 'utf8');
  const match = loaderSrc.match(/var WASM_B64 = '([A-Za-z0-9+/=]+)';/);
  if (!match) {
    throw new Error('Chargeur WASM invalide : constante WASM_B64 introuvable.');
  }
  const embedded = Buffer.from(match[1], 'base64');
  if (!embedded.equals(wasmBytes)) {
    throw new Error('Incohérence entre vendor/inkflow_engine.wasm et vendor/inkflow-engine-wasm.js.');
  }
  const mod = new WebAssembly.Module(wasmBytes);
  const inst = new WebAssembly.Instance(mod, {});
  const version = typeof inst.exports.inkflow_engine_version === 'function'
    ? inst.exports.inkflow_engine_version()
    : 0;
  if (version !== 2) {
    throw new Error(`Version WASM inattendue : ${version}`);
  }
  console.log(`[build-wasm] Vérification OK (${(wasmBytes.length / 1024).toFixed(1)} Ko, version ${version})`);
}

function buildWasm() {
  execFileSync(
    'cargo',
    ['build', '--release', '--target', 'wasm32-unknown-unknown', '--manifest-path', manifestPath],
    { cwd: rootDir, stdio: 'inherit' }
  );
  if (!fs.existsSync(builtWasmPath)) {
    throw new Error(`Artefact WASM introuvable après compilation : ${builtWasmPath}`);
  }
  fs.mkdirSync(vendorDir, { recursive: true });
  const wasmBytes = fs.readFileSync(builtWasmPath);
  fs.writeFileSync(vendorWasmPath, wasmBytes);
  const b64 = wasmBytes.toString('base64');
  const loaderSrc = generateLoaderSource(b64, wasmBytes.length);
  fs.writeFileSync(vendorLoaderPath, loaderSrc, 'utf8');
  console.log(
    `[build-wasm] vendor/inkflow_engine.wasm (${(wasmBytes.length / 1024).toFixed(1)} Ko) + vendor/inkflow-engine-wasm.js (${(Buffer.byteLength(loaderSrc, 'utf8') / 1024).toFixed(1)} Ko) générés.`
  );
}

if (require.main === module) {
  try {
    if (process.argv.includes('--check')) {
      checkArtifacts();
    } else {
      buildWasm();
      checkArtifacts();
    }
  } catch (err) {
    console.error('[build-wasm] Erreur :', err && err.message ? err.message : err);
    process.exit(1);
  }
}

module.exports = { buildWasm, checkArtifacts };
