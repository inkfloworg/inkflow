  // ========================================================================
  // « Ouvrir avec InkFlow » (Tauri uniquement) : les PDF transmis par le système (double-clic,
  // menu « Ouvrir avec », seconde instance) sont importés dans un NOUVEAU cahier nommé d'après le fichier.
  // Le chemin reste côté Rust : le JS ne peut lire que la file `open_file_peek` / `open_file_read`.
  // Hors Tauri (navigateur, tests sans __TAURI__), rien ne change.
  // ========================================================================
  const OPEN_WITH_FILE_EVENT = 'inkflow://open-file';
  let openWithFileListening = false;
  let openWithFileDraining = false;
  let openWithFileRerun = false;

  function getOpenWithTauriCore() {
    const t = typeof window !== 'undefined' ? window.__TAURI__ : null;
    return t && t.core && typeof t.core.invoke === 'function' ? t : null;
  }

  function openWithRawToArrayBuffer(raw) {
    if (raw instanceof ArrayBuffer) return raw;
    if (ArrayBuffer.isView(raw)) return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    if (Array.isArray(raw)) return new Uint8Array(raw).buffer;
    return null;
  }

  // Importe, un par un, les fichiers en attente côté Rust. Retourne le nombre de PDF importés.
  // Appels concurrents (démarrage + événement) : un seul parcours à la fois, relancé si besoin.
  async function openPendingFilesFromSystem() {
    const tauri = getOpenWithTauriCore();
    if (!tauri) return 0;
    if (openWithFileDraining) {
      openWithFileRerun = true;
      return 0;
    }
    openWithFileDraining = true;
    let opened = 0;
    try {
      // Le cahier importé s'ajoute à l'espace de travail : il doit être chargé avant
      if (initialDbLoadPromise) {
        try { await initialDbLoadPromise; } catch (_) {}
      }
      do {
        openWithFileRerun = false;
        for (let guard = 0; guard < 50; guard++) {
          let info = null;
          try { info = await tauri.core.invoke('open_file_peek'); } catch (_) { break; }
          if (!info || typeof info.seq !== 'number') break;
          const name = String(info.name || 'Document.pdf');
          if (!/\.pdf$/i.test(name)) {
            // Refusé sans lecture ; la lecture Rust (qui refuse aussi) fait avancer la file
            try { await tauri.core.invoke('open_file_read', { seq: info.seq }); } catch (_) {}
            showPdfImportError(`« ${name} » n'est pas un fichier PDF : seul le format .pdf peut être ouvert.`);
            continue;
          }
          let buffer = null;
          try {
            buffer = openWithRawToArrayBuffer(await tauri.core.invoke('open_file_read', { seq: info.seq }));
          } catch (err) {
            showPdfImportError(typeof err === 'string' ? err : (err && err.message) || `Impossible d'ouvrir « ${name} ».`);
            continue;
          }
          try {
            // Même chemin que l'import PDF de l'interface : nouveau cahier, garde-fous et bannière d'erreur
            const ok = await paidImportPdf(buffer, name, 'new-notebook');
            if (ok) opened += 1;
          } catch (_) {
            // importPdfFromBuffer a déjà affiché l'erreur dans #pdfImportErrorBanner
          }
        }
      } while (openWithFileRerun);
    } finally {
      openWithFileDraining = false;
    }
    return opened;
  }

  // Branche l'écoute de l'événement et traite le fichier éventuellement reçu au lancement.
  async function initOpenWithFileBridge() {
    const tauri = getOpenWithTauriCore();
    if (!tauri || openWithFileListening) return false;
    openWithFileListening = true;
    try {
      if (tauri.event && typeof tauri.event.listen === 'function') {
        await tauri.event.listen(OPEN_WITH_FILE_EVENT, () => { openPendingFilesFromSystem().catch(() => {}); });
      }
    } catch (_) {}
    openPendingFilesFromSystem().catch(() => {});
    return true;
  }

  initOpenWithFileBridge().catch(() => {});

  if (typeof window !== 'undefined' && window.__plumeStudioApi) {
    Object.assign(window.__plumeStudioApi, { initOpenWithFileBridge, openPendingFilesFromSystem });
  }
