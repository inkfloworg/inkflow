  // ============================================================================
  // 18. NOTES AUDIO LOCALES SYNCHRONISÉES PAR PAGE (MediaRecorder + IndexedDB)
  // ============================================================================

  const AUDIO_DB_NAME = 'PlumeStudioAudioDB';
  const AUDIO_DB_VERSION = 1;
  const AUDIO_PLAYBACK_RATES = [1, 1.25, 1.5, 2];
  const AUDIO_PLAYBACK_RATE_STORAGE_KEY = 'inkflow_audio_playback_rate';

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
    async deleteByPageId(pageId) {
      if (!pageId) return [];
      const idsToDelete = new Set();
      for (const [key, rec] of this.mem.entries()) {
        if (rec && rec.pageId === pageId) {
          idsToDelete.add(key);
          this.mem.delete(key);
        }
      }
      const db = await this.open();
      if (db) {
        const records = await new Promise((resolve) => {
          try {
            const store = db.transaction('clips', 'readonly').objectStore('clips');
            let req;
            try {
              req = store.index('pageId').getAll(pageId);
            } catch (_) {
              req = store.getAll();
            }
            req.onsuccess = () => {
              const rows = Array.isArray(req.result) ? req.result : [];
              resolve(rows.filter((r) => r && r.pageId === pageId));
            };
            req.onerror = () => resolve([]);
          } catch (_) {
            resolve([]);
          }
        });
        for (const rec of records) {
          if (rec && rec.id) {
            idsToDelete.add(rec.id);
            this.mem.delete(rec.id);
          }
        }
        if (idsToDelete.size > 0) {
          await new Promise((resolve) => {
            try {
              const tx = db.transaction('clips', 'readwrite');
              const store = tx.objectStore('clips');
              for (const id of idsToDelete) store.delete(id);
              tx.oncomplete = () => resolve();
              tx.onerror = () => resolve();
            } catch (_) {
              resolve();
            }
          });
        }
      }
      return Array.from(idsToDelete);
    }
  }

  const audioNoteStore = new AudioNoteStore();
  let _audioRecorder = null;
  let _audioStream = null;
  let _audioChunks = [];
  let _audioRecStartTs = 0;
  let _audioRecTimerId = 0;
  let _audioPlaybackRate = null;
  let _audioNotesLastFocused = null;
  const _audioObjectUrls = new Map();
  const _activeAudioPlayers = new Set();

  function normalizeAudioPlaybackRate(rate) {
    const num = Number(rate);
    const match = AUDIO_PLAYBACK_RATES.find((r) => r === num);
    return match !== undefined ? match : 1;
  }

  function formatAudioPlaybackRate(rate) {
    const norm = normalizeAudioPlaybackRate(rate);
    return `${String(norm).replace('.', ',')}×`;
  }

  function getAudioPlaybackRate() {
    if (_audioPlaybackRate !== null) return _audioPlaybackRate;
    try {
      if (typeof localStorage !== 'undefined' && localStorage.getItem) {
        const saved = localStorage.getItem(AUDIO_PLAYBACK_RATE_STORAGE_KEY);
        if (saved !== null) {
          const parsed = Number(saved);
          if (AUDIO_PLAYBACK_RATES.includes(parsed)) {
            _audioPlaybackRate = parsed;
            return parsed;
          }
        }
      }
    } catch (_) {}
    _audioPlaybackRate = 1;
    return 1;
  }

  function applyAudioPlaybackRateToPlayers(rate = getAudioPlaybackRate()) {
    const norm = normalizeAudioPlaybackRate(rate);
    for (const player of _activeAudioPlayers) {
      if (player) {
        try { player.playbackRate = norm; } catch (_) {}
      }
    }
    if (typeof document !== 'undefined') {
      const listEl = document.getElementById('audioNotesList');
      if (listEl && typeof listEl.querySelectorAll === 'function') {
        listEl.querySelectorAll('audio').forEach((el) => {
          try { el.playbackRate = norm; } catch (_) {}
        });
      }
      const modal = document.getElementById('audioNotesModal');
      if (modal && typeof modal.querySelectorAll === 'function') {
        modal.querySelectorAll('[data-audio-rate]').forEach((btn) => {
          const isActive = Number(btn.dataset.audioRate) === norm;
          if (btn.classList) btn.classList.toggle('active', isActive);
          if (typeof btn.setAttribute === 'function') btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        });
      }
    }
  }

  function setAudioPlaybackRate(rate) {
    const next = normalizeAudioPlaybackRate(rate);
    _audioPlaybackRate = next;
    try {
      if (typeof localStorage !== 'undefined' && localStorage.setItem) {
        localStorage.setItem(AUDIO_PLAYBACK_RATE_STORAGE_KEY, String(next));
      }
    } catch (_) {}
    applyAudioPlaybackRateToPlayers(next);
    return next;
  }

  function formatAudioDuration(ms) {
    const totalSec = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function revokeAllAudioObjectUrls() {
    for (const player of _activeAudioPlayers) {
      try { if (player && typeof player.pause === 'function') player.pause(); } catch (_) {}
    }
    _activeAudioPlayers.clear();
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

  async function deleteAudioNotesForPage(pageOrId) {
    if (!pageOrId) return [];
    const pageId = typeof pageOrId === 'string' ? pageOrId : pageOrId.id;
    const explicitIds = (typeof pageOrId === 'object' && Array.isArray(pageOrId.audioNotes))
      ? pageOrId.audioNotes.map((n) => n && n.id).filter(Boolean)
      : [];
    const removedIds = new Set();
    if (pageId) {
      const deletedByPage = await audioNoteStore.deleteByPageId(pageId);
      for (const id of deletedByPage) removedIds.add(id);
    }
    for (const clipId of explicitIds) {
      if (!removedIds.has(clipId)) {
        await audioNoteStore.delete(clipId);
        removedIds.add(clipId);
      }
    }
    for (const clipId of removedIds) {
      if (_audioObjectUrls.has(clipId)) {
        try { if (typeof URL !== 'undefined' && URL.revokeObjectURL) URL.revokeObjectURL(_audioObjectUrls.get(clipId)); } catch (_) {}
        _audioObjectUrls.delete(clipId);
      }
    }
    return Array.from(removedIds);
  }

  function stopAudioRecordingCleanup() {
    if (_audioRecorder && _audioRecorder.state === 'recording') {
      _audioRecorder.onstop = null;
      try { _audioRecorder.stop(); } catch (_) {}
    }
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
    if (typeof document !== 'undefined') {
      const btn = document.getElementById('btnAudioRecordToggle');
      if (btn) {
        if (btn.classList) btn.classList.remove('recording');
        btn.textContent = '● Enregistrer un mémo';
      }
      const timerEl = document.getElementById('audioRecordTimer');
      if (timerEl) timerEl.textContent = '00:00';
    }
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

  function closeAudioNotesModal() {
    if (_audioRecorder && _audioRecorder.state === 'recording') {
      try { _audioRecorder.stop(); } catch (_) { stopAudioRecordingCleanup(); }
    }
    revokeAllAudioObjectUrls();
    if (typeof document !== 'undefined') {
      const modal = document.getElementById('audioNotesModal');
      if (modal && modal.classList) modal.classList.add('hidden');
    }
    const target = _audioNotesLastFocused;
    _audioNotesLastFocused = null;
    if (target && target.isConnected !== false && typeof target.focus === 'function') {
      try { target.focus(); } catch (_) {}
    }
  }

  function ensureAudioNotesModal() {
    let modal = document.getElementById('audioNotesModal');
    if (modal) return modal;
    const currentRate = getAudioPlaybackRate();
    const speedButtonsHtml = AUDIO_PLAYBACK_RATES.map((rate) => {
      const active = rate === currentRate;
      return `<button type="button" class="audio-speed-btn${active ? ' active' : ''}" data-audio-rate="${rate}" aria-pressed="${active ? 'true' : 'false'}">${formatAudioPlaybackRate(rate)}</button>`;
    }).join('');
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
        <div class="audio-speed-bar" role="group" aria-label="Vitesse de lecture">
          <span class="audio-speed-label">Vitesse</span>
          <div class="audio-speed-buttons">${speedButtonsHtml}</div>
        </div>
        <div class="audio-notes-list" id="audioNotesList"></div>
      </div>
    `;
    document.body.appendChild(modal);

    modal.addEventListener('click', (e) => {
      if (e.target === modal) {
        closeAudioNotesModal();
        return;
      }
      const rateBtn = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-audio-rate]') : null;
      if (rateBtn) {
        setAudioPlaybackRate(Number(rateBtn.dataset.audioRate));
      }
    });
    modal.querySelector('#btnCloseAudioNotesModal').addEventListener('click', closeAudioNotesModal);
    modal.querySelector('#btnAudioRecordToggle').addEventListener('click', toggleAudioRecording);
    return modal;
  }

  async function renderAudioNotesList() {
    _activeAudioPlayers.clear();
    const listEl = document.getElementById('audioNotesList');
    if (!listEl) return;
    const page = getActivePage();
    const notes = (page && Array.isArray(page.audioNotes)) ? page.audioNotes : [];
    if (notes.length === 0) {
      listEl.innerHTML = '<div class="audio-notes-empty">Aucun mémo vocal sur cette page.</div>';
      return;
    }
    listEl.innerHTML = notes.map((n) => {
      const labelTitle = escapeHtml(n.title || 'Mémo vocal');
      return `
      <div class="audio-note-row" data-audio-id="${escapeHtml(n.id)}">
        <div class="audio-note-head">
          <span class="audio-note-title">${labelTitle}</span>
          <span class="audio-note-meta">${formatAudioDuration(n.durationMs)}</span>
          <div class="audio-note-actions">
            <button type="button" class="icon-btn-tiny" data-audio-act="play" title="Charger et écouter" aria-label="Écouter ${labelTitle}">▶</button>
            <button type="button" class="icon-btn-tiny" data-audio-act="rename" title="Renommer" aria-label="Renommer ${labelTitle}">✎</button>
            <button type="button" class="icon-btn-tiny" data-audio-act="download" title="Télécharger" aria-label="Télécharger ${labelTitle}">⬇</button>
            <button type="button" class="icon-btn-tiny danger" data-audio-act="delete" title="Supprimer" aria-label="Supprimer ${labelTitle}">✕</button>
          </div>
        </div>
        <div class="audio-note-player-slot"></div>
      </div>
    `;
    }).join('');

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
          const audioEl = document.createElement('audio');
          audioEl.controls = true;
          audioEl.autoplay = true;
          audioEl.src = url;
          audioEl.className = 'audio-note-player';
          const syncRate = () => {
            try { audioEl.playbackRate = getAudioPlaybackRate(); } catch (_) {}
          };
          syncRate();
          if (typeof audioEl.addEventListener === 'function') {
            audioEl.addEventListener('loadedmetadata', syncRate);
            audioEl.addEventListener('play', syncRate);
          }
          _activeAudioPlayers.add(audioEl);
          slot.innerHTML = '';
          slot.appendChild(audioEl);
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
    if (typeof document !== 'undefined' && document.activeElement && document.activeElement !== document.body) {
      _audioNotesLastFocused = document.activeElement;
    } else {
      _audioNotesLastFocused = null;
    }
    const modal = ensureAudioNotesModal();
    const page = getActivePage();
    const titleEl = modal.querySelector('#audioNotesModalTitle');
    if (titleEl && page) titleEl.textContent = `Mémos vocaux — ${page.title || 'Page'}`;
    applyAudioPlaybackRateToPlayers(getAudioPlaybackRate());
    modal.classList.remove('hidden');
    renderAudioNotesList();
    const recBtn = modal.querySelector('#btnAudioRecordToggle');
    if (recBtn && typeof recBtn.focus === 'function') {
      setTimeout(() => { try { recBtn.focus(); } catch (_) {} }, 20);
    }
  }

  let _audioEscapeBound = false;
  function initAudioNotes() {
    const btn = document.getElementById('btnOpenAudioNotes');
    if (btn && !btn._inkflowBound) {
      btn._inkflowBound = true;
      btn.addEventListener('click', openAudioNotesModal);
    }
    if (typeof document !== 'undefined' && !_audioEscapeBound) {
      _audioEscapeBound = true;
      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        const modal = document.getElementById('audioNotesModal');
        if (modal && modal.classList && !modal.classList.contains('hidden')) {
          if (typeof e.preventDefault === 'function') e.preventDefault();
          closeAudioNotesModal();
        }
      });
    }
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initAudioNotes, { once: true });
    } else {
      initAudioNotes();
    }
  }
