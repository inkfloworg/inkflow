#!/usr/bin/env node
/**
 * Assemble les feuilles de style modulaires de `src/styles/` (listées dans `src/styles/manifest.json`)
 * vers `styles.css`, avec validation syntaxique CSS via `esbuild`.
 */
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const rootDir = path.resolve(__dirname, '..');
const stylesDir = path.join(rootDir, 'src', 'styles');
const manifestPath = path.join(stylesDir, 'manifest.json');
const outputPath = path.join(rootDir, 'styles.css');

function buildStylesBundle({ silent = false, checkOnly = false } = {}) {
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Manifeste CSS introuvable : ${manifestPath}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const files = Array.isArray(manifest.files) ? manifest.files : [];
  if (files.length === 0) {
    throw new Error('src/styles/manifest.json ne contient aucun fichier.');
  }

  const parts = [];
  for (const rel of files) {
    const full = path.join(stylesDir, rel);
    if (!fs.existsSync(full)) {
      throw new Error(`Feuille CSS manquante dans src/styles/ : ${rel}`);
    }
    const content = fs.readFileSync(full, 'utf8').replace(/\r\n/g, '\n');
    parts.push(content.endsWith('\n') ? content : `${content}\n`);
  }

  const assembled = parts.join('');

  // Validation syntaxique CSS via esbuild
  esbuild.transformSync(assembled, {
    loader: 'css',
    charset: 'utf8',
    sourcefile: 'styles.css'
  });

  if (!checkOnly) {
    let alreadyUpToDate = false;
    try {
      if (fs.existsSync(outputPath) && fs.readFileSync(outputPath, 'utf8') === assembled) {
        alreadyUpToDate = true;
      }
    } catch (_) {}
    if (!alreadyUpToDate) {
      fs.writeFileSync(outputPath, assembled, 'utf8');
    }
  }

  if (!silent) {
    const kb = (Buffer.byteLength(assembled, 'utf8') / 1024).toFixed(1);
    console.log(`[build-styles] ${files.length} modules src/styles/ assemblés -> styles.css (${kb} Ko)`);
  }
  return { fileCount: files.length, bytes: Buffer.byteLength(assembled, 'utf8') };
}

if (require.main === module) {
  const checkOnly = process.argv.includes('--check');
  try {
    buildStylesBundle({ silent: false, checkOnly });
  } catch (err) {
    console.error('[build-styles] Erreur :', err && err.message ? err.message : err);
    process.exit(1);
  }
}

module.exports = { buildStylesBundle };
