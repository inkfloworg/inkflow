  // ============================================================================
  // 18. NOTES AUDIO LOCALES SYNCHRONISÉES PAR PAGE (MediaRecorder + IndexedDB)
  // ============================================================================

  const AUDIO_DB_NAME = 'PlumeStudioAudioDB';
  const AUDIO_DB_VERSION = 1;

  class AudioNoteStore {
    constructor() {
      this.db = null;
      this.fallback = false;
      this.mem = new Map();
      this._openPromise = null;
    }
    async open() {
      if (this.fallback) return null;
      if (this.db) return this.db;
      if (this._openPromise) return this._openPromise;
      if (typeof indexedDB === 'undefined') {
        this.fallback = true;
        return null;
      }
      this._openPromise = new Promise((resolve) => {
        try {
          const req = indexedDB.open(AUDIO_DB_NAME, AUDIO_DB_VERSION);
          req.onupgradeneeded = (e) => {
            const db = e.target.result;
            if (!db.objectStoreNames.contains('clips')) {
              const store = db.createObjectStore('clips', { keyPath: 'id' });
              store.createIndex('pageId', 'pageId', { unique: false });
            }
          };
          req.onsuccess = (e) => {
            this.db = e.target.result;
            resolve(this.db);
          };
          req.onerror = () => {
            this.fallback = true;
            resolve(null);
          };
        } catch (_) {
          this.fallback = true;
          resolve(null);
        }
      }).finally(() => { this._openPromise = null; });
      return this._openPromise;
    }
    async put(record) {
      if (!record || !record.id) return;
      this.mem.set(record.id, record);
      const db = await this.open();
      if (!db) return;
      await new Promise((resolve) => {
        try {
          const tx = db.transaction('clips', 'readwrite');
          tx.objectStore('clips').put(record);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch (_) {
          resolve();
        }
      });
    }
    async get(id) {
      if (!id) return null;
      if (this.mem.has(id)) return this.mem.get(id);
      const db = await this.open();
      if (!db) return null;
      return new Promise((resolve) => {
        try {
          const req = db.transaction('clips', 'readonly').objectStore('clips').get(id);
          req.onsuccess = () => {
            if (req.result) this.mem.set(id, req.result);
            resolve(req.result || null);
          };
          req.onerror = () => resolve(null);
        } catch (_) {
          resolve(null);
        }
      });
    }
    async delete(id) {
      if (!id) return;
      this.mem.delete(id);
      const db = await this.open();
      if (!db) return;
      await new Promise((resolve) => {
        try {
          const tx = db.transaction('clips', 'readwrite');
          tx.objectStore('clips').delete(id);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch (_) {
          resolve();
        }
      });
    }
  }

  const audioNoteStore = new AudioNoteStore();
  let _audioRecorder = null;
  let _audioStream = null;
  let _audioChunks = [];
  let _audioRecStartTs = 0;
  let _audioRecTimerId = 0;
  const _audioObjectUrls = new Map();

  function formatAudioDuration(ms) {
    const totalSec = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function revokeAllAudioObjectUrls() {
    for (const url of _audioObjectUrls.values()) {
      try { if (typeof URL !== 'undefined' && URL.revokeObjectURL) URL.revokeObjectURL(url); } catch (_) {}
    }
    _audioObjectUrls.clear();
  }

  async function addAudioNoteClip(pageId, data, meta = {}) {
    const page = findWorkspacePageById(pageId) || getActivePage();
    if (!page) return null;
    if (!Array.isArray(page.audioNotes)) page.audioNotes = [];
    const id = meta.id || `audio_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const mimeType = meta.mimeType || (data && data.type) || 'audio/webm';
    const title = String(meta.title || `Mémo ${page.audioNotes.length + 1}`).trim() || 'Mémo vocal';
    const durationMs = Math.max(0, Number(meta.durationMs) || 0);
    const createdAt = Number(meta.createdAt) || Date.now();

    let payload = data;
    if (typeof Blob !== 'undefined' && data instanceof Blob) {
      payload = new Uint8Array(await data.arrayBuffer());
    } else if (data instanceof ArrayBuffer) {
      payload = new Uint8Array(data);
    } else if (!(data instanceof Uint8Array)) {
      payload = new Uint8Array(0);
    }

    await audioNoteStore.put({ id, pageId: page.id, mimeType, data: payload, createdAt });
    const entry = { id, title, durationMs, mimeType, createdAt };
    page.audioNotes.push(entry);
    if (typeof scheduleSaveActivePage === 'function') scheduleSaveActivePage(page);
    if (typeof renderPagesSidebar === 'function') renderPagesSidebar();
    return entry;
  }

  async function getAudioNoteClip(clipId) {
    return audioNoteStore.get(clipId);
  }

  async function deleteAudioNoteClip(pageId, clipId) {
    const page = findWorkspacePageById(pageId) || getActivePage();
    if (page && Array.isArray(page.audioNotes)) {
      page.audioNotes = page.audioNotes.filter((n) => n.id !== clipId);
      if (typeof scheduleSaveActivePage === 'function') scheduleSaveActivePage(page);
      if (typeof renderPagesSidebar === 'function') renderPagesSidebar();
    }
    if (_audioObjectUrls.has(clipId)) {
      try { URL.revokeObjectURL(_audioObjectUrls.get(clipId)); } catch (_) {}
      _audioObjectUrls.delete(clipId);
    }
    await audioNoteStore.delete(clipId);
  }

  function stopAudioRecordingCleanup() {
    if (_audioRecTimerId) {
      clearInterval(_audioRecTimerId);
      _audioRecTimerId = 0;
    }
    if (_audioStream) {
      try { _audioStream.getTracks().forEach((t) => t.stop()); } catch (_) {}
      _audioStream = null;
    }
    _audioRecorder = null;
    _audioChunks = [];
  }

  async function toggleAudioRecording() {
    const btn = document.getElementById('btnAudioRecordToggle');
    const timerEl = document.getElementById('audioRecordTimer');
    if (_audioRecorder && _audioRecorder.state === 'recording') {
      try { _audioRecorder.stop(); } catch (_) { stopAudioRecordingCleanup(); }
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
      if (typeof showToast === 'function') showToast('Enregistrement audio indisponible sur cet appareil.', 'error');
      return;
    }
    const page = getActivePage();
    if (!page) return;
    try {
      _audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const preferredTypes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
      const mimeType = preferredTypes.find((t) => typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(t)) || '';
      _audioChunks = [];
      _audioRecorder = mimeType ? new MediaRecorder(_audioStream, { mimeType }) : new MediaRecorder(_audioStream);
      _audioRecStartTs = Date.now();
      const targetPageId = page.id;

      _audioRecorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) _audioChunks.push(ev.data);
      };
      _audioRecorder.onstop = async () => {
        const durationMs = Date.now() - _audioRecStartTs;
        const type = (_audioRecorder && _audioRecorder.mimeType) || mimeType || 'audio/webm';
        const blob = new Blob(_audioChunks, { type });
        stopAudioRecordingCleanup();
        if (btn) {
          btn.classList.remove('recording');
          btn.textContent = '● Enregistrer un mémo';
        }
        if (timerEl) timerEl.textContent = '00:00';
        if (blob.size > 0) {
          await addAudioNoteClip(targetPageId, blob, { durationMs, mimeType: type });
          if (typeof showToast === 'function') showToast('Mémo vocal enregistré');
          renderAudioNotesList();
        }
      };

      _audioRecorder.start();
      if (btn) {
        btn.classList.add('recording');
        btn.textContent = '■ Arrêter';
      }
      if (timerEl) timerEl.textContent = '00:00';
      _audioRecTimerId = setInterval(() => {
        if (timerEl) timerEl.textContent = formatAudioDuration(Date.now() - _audioRecStartTs);
      }, 250);
    } catch (_) {
      stopAudioRecordingCleanup();
      if (typeof showToast === 'function') showToast('Accès au microphone refusé ou indisponible.', 'error');
    }
  }

  function ensureAudioNotesModal() {
    let modal = document.getElementById('audioNotesModal');
    if (modal) return modal;
    modal = document.createElement('div');
    modal.id = 'audioNotesModal';
    modal.className = 'modal-backdrop hidden';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'audioNotesModalTitle');
    modal.innerHTML = `
      <div class="modal-card audio-notes-card">
        <div class="modal-header">
          <h3 id="audioNotesModalTitle">Mémos vocaux de la page</h3>
          <button type="button" class="icon-btn-tiny" id="btnCloseAudioNotesModal" aria-label="Fermer">✕</button>
        </div>
        <div class="audio-recorder-bar">
          <button type="button" class="primary-btn audio-rec-btn" id="btnAudioRecordToggle">● Enregistrer un mémo</button>
          <span class="audio-rec-timer" id="audioRecordTimer">00:00</span>
        </div>
        <div class="audio-notes-list" id="audioNotesList"></div>
      </div>
    `;
    document.body.appendChild(modal);

    const closeModal = () => {
      if (_audioRecorder && _audioRecorder.state === 'recording') {
        try { _audioRecorder.stop(); } catch (_) { stopAudioRecordingCleanup(); }
      }
      revokeAllAudioObjectUrls();
      modal.classList.add('hidden');
    };
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeModal();
    });
    modal.querySelector('#btnCloseAudioNotesModal').addEventListener('click', closeModal);
    modal.querySelector('#btnAudioRecordToggle').addEventListener('click', toggleAudioRecording);
    return modal;
  }

  async function renderAudioNotesList() {
    const listEl = document.getElementById('audioNotesList');
    if (!listEl) return;
    const page = getActivePage();
    const notes = (page && Array.isArray(page.audioNotes)) ? page.audioNotes : [];
    if (notes.length === 0) {
      listEl.innerHTML = '<div class="audio-notes-empty">Aucun mémo vocal sur cette page.</div>';
      return;
    }
    listEl.innerHTML = notes.map((n) => `
      <div class="audio-note-row" data-audio-id="${escapeHtml(n.id)}">
        <div class="audio-note-head">
          <span class="audio-note-title">${escapeHtml(n.title || 'Mémo vocal')}</span>
          <span class="audio-note-meta">${formatAudioDuration(n.durationMs)}</span>
          <div class="audio-note-actions">
            <button type="button" class="icon-btn-tiny" data-audio-act="play" title="Charger et écouter">▶</button>
            <button type="button" class="icon-btn-tiny" data-audio-act="rename" title="Renommer">✎</button>
            <button type="button" class="icon-btn-tiny" data-audio-act="download" title="Télécharger">⬇</button>
            <button type="button" class="icon-btn-tiny danger" data-audio-act="delete" title="Supprimer">✕</button>
          </div>
        </div>
        <div class="audio-note-player-slot"></div>
      </div>
    `).join('');

    listEl.querySelectorAll('.audio-note-row').forEach((row) => {
      const clipId = row.dataset.audioId;
      const note = notes.find((n) => n.id === clipId);
      if (!note) return;
      row.addEventListener('click', async (ev) => {
        const actBtn = ev.target.closest('[data-audio-act]');
        if (!actBtn) return;
        const act = actBtn.dataset.audioAct;
        if (act === 'play') {
          const slot = row.querySelector('.audio-note-player-slot');
          if (!slot) return;
          const rec = await getAudioNoteClip(clipId);
          if (!rec || !rec.data) {
            if (typeof showToast === 'function') showToast('Fichier audio introuvable en local.', 'error');
            return;
          }
          let url = _audioObjectUrls.get(clipId);
          if (!url) {
            const blob = new Blob([rec.data], { type: rec.mimeType || 'audio/webm' });
            url = URL.createObjectURL(blob);
            _audioObjectUrls.set(clipId, url);
          }
          slot.innerHTML = `<audio controls autoplay src="${url}" style="width:100%;height:32px;margin-top:6px;"></audio>`;
        } else if (act === 'rename') {
          if (typeof openRenameModal === 'function') {
            openRenameModal('Renommer le mémo vocal', note.title, (val) => {
              note.title = val;
              if (typeof scheduleSaveActivePage === 'function') scheduleSaveActivePage(page);
              renderAudioNotesList();
            });
          }
        } else if (act === 'download') {
          const rec = await getAudioNoteClip(clipId);
          if (rec && rec.data && typeof downloadBlob === 'function') {
            const ext = (rec.mimeType || '').includes('ogg') ? 'ogg' : 'webm';
            downloadBlob(new Blob([rec.data], { type: rec.mimeType || 'audio/webm' }), `${(note.title || 'memo').replace(/[^\w\-]+/g, '_')}.${ext}`);
          }
        } else if (act === 'delete') {
          await deleteAudioNoteClip(page.id, clipId);
          renderAudioNotesList();
        }
      });
    });
  }

  function openAudioNotesModal() {
    const modal = ensureAudioNotesModal();
    const page = getActivePage();
    const titleEl = modal.querySelector('#audioNotesModalTitle');
    if (titleEl && page) titleEl.textContent = `Mémos vocaux — ${page.title || 'Page'}`;
    modal.classList.remove('hidden');
    renderAudioNotesList();
  }

  function initAudioNotes() {
    const btn = document.getElementById('btnOpenAudioNotes');
    if (btn && !btn._inkflowBound) {
      btn._inkflowBound = true;
      btn.addEventListener('click', openAudioNotesModal);
    }
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initAudioNotes, { once: true });
    } else {
      initAudioNotes();
    }
  }
