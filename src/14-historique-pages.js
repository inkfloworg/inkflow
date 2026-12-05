  // ============================================================================
  // 14. HISTORIQUE DES VERSIONS DE PAGE (instantanés IndexedDB, rétention, restauration)
  // ============================================================================
  //
  // En plus d'Annuler / Rétablir (en mémoire, perdus à la fermeture), chaque page garde des instantanés de son contenu
  // (traits, formes, textes, bandes, images) dans les stores `pageVersions` (métadonnées) et `pageVersionData` (contenu).
  // Le binaire PDF n'y figure jamais : une page PDF ne garde que ses références (pdfId + numéro de page).
  //
  //  - Création : après une sauvegarde de page dont le contenu a changé, si le dernier instantané date de plus de 10 min ;
  //    plus un instantané en quittant la page / le cahier / l'application si elle a été modifiée depuis le dernier.
  //    Toujours en tâche de fond (requestIdleCallback), jamais pendant un tracé, avec le clonage rapide existant.
  //  - Rétention : tout sur 24 h, puis 1 par jour sur 30 jours, puis suppression ; 60 instantanés au plus par page.
  //  - Restauration : instantané de l'état actuel, remplacement du contenu, annulable par Ctrl+Z.
  //  - Suppression : une page supprimée perd son historique (les pages n'ont pas de corbeille) ; un cahier garde le sien
  //    tant qu'il est dans la corbeille et le perd quand la corbeille est vidée (suppression définitive).

  const PAGE_HISTORY_MIN_INTERVAL_MS = 10 * 60 * 1000;
  const PAGE_HISTORY_FULL_WINDOW_MS = 24 * 60 * 60 * 1000;
  const PAGE_HISTORY_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
  const PAGE_HISTORY_MAX_PER_PAGE = 60;
  const PAGE_HISTORY_BUSY_RETRY_MS = 1500;
  const PAGE_HISTORY_ENABLED_KEY = 'inkflow.pageHistory.enabled';
  const PAGE_HISTORY_REASON_LABELS = Object.freeze({
    auto: '',
    close: 'En quittant la page',
    'before-restore': 'Avant une restauration'
  });

  const PAGE_HISTORY_CORE_KEYS = ['strokes', 'shapes', 'texts', 'tapes', 'images', 'links'];

  let pageHistoryClock = () => Date.now();
  let pageHistoryEnabled = true;
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem(PAGE_HISTORY_ENABLED_KEY) === 'false') pageHistoryEnabled = false;
  } catch (_) {}

  // pageId -> { lastAt, lastSig, loaded, ready } : dernier instantané connu de la page (lu une fois depuis IndexedDB)
  const pageHistoryRuntime = new Map();
  // Pages modifiées depuis leur dernier instantané
  const pageHistoryDirty = new Set();
  // pageId -> { page, reason, timer } : instantanés demandés, exécutés au prochain moment d'inactivité
  const pageHistoryPending = new Map();

  // ---------------------------------------------------------------------------
  // Fonctions pures (testées par scripts/run-unit-tests.js)
  // ---------------------------------------------------------------------------

  function pageHistoryDayKey(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }

  /**
   * Rétention : renvoie les identifiants d'instantanés à supprimer.
   * Tout garder sur 24 h, puis le plus récent de chaque jour sur 30 jours (un jour déjà représenté par un instantané
   * des dernières 24 h n'en garde pas d'autre), puis supprimer. Plafond de 60 instantanés par page (les plus anciens partent).
   */
  function computePageVersionsToPurge(metas, now = Date.now()) {
    const sorted = (metas || []).filter((m) => m && m.id).slice().sort((a, b) => b.createdAt - a.createdAt);
    const toDelete = [];
    const kept = [];
    const keptDays = new Set();
    for (const m of sorted) {
      const age = now - m.createdAt;
      if (age <= PAGE_HISTORY_FULL_WINDOW_MS) {
        kept.push(m);
        keptDays.add(pageHistoryDayKey(m.createdAt));
      } else if (age > PAGE_HISTORY_MAX_AGE_MS) {
        toDelete.push(m.id);
      } else {
        const key = pageHistoryDayKey(m.createdAt);
        if (keptDays.has(key)) {
          toDelete.push(m.id);
        } else {
          keptDays.add(key);
          kept.push(m);
        }
      }
    }
    for (let i = PAGE_HISTORY_MAX_PER_PAGE; i < kept.length; i++) toDelete.push(kept[i].id);
    return toDelete;
  }

  function formatPageHistoryTimestamp(ts, now = Date.now()) {
    const d = new Date(ts);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const dayStart = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diffDays = Math.round((dayStart(new Date(now)) - dayStart(d)) / 86400000);
    if (diffDays === 0) return `aujourd’hui ${hh}:${mm}`;
    if (diffDays === 1) return `hier ${hh}:${mm}`;
    const months = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
    const sameYear = d.getFullYear() === new Date(now).getFullYear();
    return `${d.getDate()} ${months[d.getMonth()]}${sameYear ? '' : ` ${d.getFullYear()}`} ${hh}:${mm}`;
  }

  /**
   * Empreinte rapide du contenu d'une page (FNV-1a sur les coordonnées, textes et images). Sert à ne pas créer
   * d'instantané quand seule une métadonnée a changé (signet, titre, miniature…).
   */
  function computePageContentSignature(page) {
    let h = 2166136261;
    const mixInt = (n) => { h = Math.imul(h ^ (n | 0), 16777619); };
    const mixNum = (v) => mixInt(Number.isFinite(v) ? Math.round(v * 100) : 0);
    const mixStr = (str) => {
      const t = String(str == null ? '' : str);
      mixInt(t.length);
      // Les chaînes très longues (images en data URL) : début, milieu et fin suffisent
      if (t.length > 600) {
        const mid = t.length >> 1;
        for (let i = 0; i < 120; i++) { mixInt(t.charCodeAt(i)); mixInt(t.charCodeAt(mid + i)); mixInt(t.charCodeAt(t.length - 1 - i)); }
        return;
      }
      for (let i = 0; i < t.length; i++) mixInt(t.charCodeAt(i));
    };
    const strokes = (page && page.strokes) || [];
    const shapes = (page && page.shapes) || [];
    const texts = (page && page.texts) || [];
    const tapes = (page && page.tapes) || [];
    const images = (page && page.images) || [];
    const links = (page && page.links) || [];
    for (const s of strokes) {
      mixStr(s.id); mixStr(s.tool); mixStr(s.color); mixNum(s.size);
      const pts = s.points || [];
      mixInt(pts.length);
      for (let i = 0; i < pts.length; i++) { mixNum(pts[i].x); mixNum(pts[i].y); }
    }
    for (const sh of shapes) mixStr(JSON.stringify(sh));
    for (const tx of texts) mixStr(JSON.stringify(tx));
    for (const tp of tapes) mixStr(JSON.stringify(tp));
    for (const im of images) {
      mixStr(im.id); mixNum(im.x); mixNum(im.y); mixNum(im.width); mixNum(im.height); if (im.angle) mixNum(im.angle); mixStr(im.src);
    }
    for (const lk of links) mixStr(JSON.stringify(lk));
    // Autres champs de contenu connus de clonePageContent (caches à révéler…) : pris en compte sans les nommer ici
    const extra = [];
    Object.keys(clonePageContent(null)).forEach((key) => {
      if (PAGE_HISTORY_CORE_KEYS.includes(key)) return;
      const value = (page && page[key]) || [];
      mixStr(JSON.stringify(value));
      extra.push(Array.isArray(value) ? value.length : 0);
    });
    return `${(h >>> 0).toString(16)}.${strokes.length}.${shapes.length}.${texts.length}.${tapes.length}.${images.length}.${links.length}${extra.length ? '.' + extra.join('.') : ''}`;
  }

  function describePageVersionContent(meta) {
    const c = (meta && meta.counts) || {};
    const parts = [];
    const add = (n, one, many) => { if (n > 0) parts.push(`${n} ${n > 1 ? many : one}`); };
    add(c.strokes, 'trait', 'traits');
    add(c.shapes, 'forme', 'formes');
    add(c.texts, 'texte', 'textes');
    add(c.images, 'image', 'images');
    add(c.tapes, 'bande', 'bandes');
    add(c.links, 'lien', 'liens');
    add(c.masks, 'cache', 'caches');
    return parts.length ? parts.join(' · ') : 'Page vide';
  }

  // ---------------------------------------------------------------------------
  // Préférence (Paramètres)
  // ---------------------------------------------------------------------------

  function isPageHistoryEnabled() { return pageHistoryEnabled; }

  function setPageHistoryEnabled(enabled) {
    pageHistoryEnabled = Boolean(enabled);
    try { localStorage.setItem(PAGE_HISTORY_ENABLED_KEY, pageHistoryEnabled ? 'true' : 'false'); } catch (_) {}
    if (!pageHistoryEnabled) {
      pageHistoryPending.forEach((entry) => { if (entry.timer) clearTimeout(entry.timer); });
      pageHistoryPending.clear();
    }
    syncPageHistorySettingsUi();
    return pageHistoryEnabled;
  }

  function setPageHistoryClockForTests(fn) {
    pageHistoryClock = typeof fn === 'function' ? fn : () => Date.now();
  }

  // ---------------------------------------------------------------------------
  // Création des instantanés
  // ---------------------------------------------------------------------------

  function isPageHistoryBusy() {
    return Boolean(state.isDrawing || state.currentStroke || state.currentShape || state.currentTape || state.isPanning || state.isPinching);
  }

  function isPageHistoryPageLoaded(page) {
    return Boolean(page && (state.pagesByNotebook.get(page.notebookId) || []).includes(page));
  }

  function findPageHistoryPageById(pageId) {
    for (const list of state.pagesByNotebook.values()) {
      const found = list.find((p) => p.id === pageId);
      if (found) return found;
    }
    return null;
  }

  function getPageHistoryRuntime(pageId) {
    let rt = pageHistoryRuntime.get(pageId);
    if (!rt) {
      rt = { lastAt: 0, lastSig: null, loaded: false, ready: null };
      rt.ready = Promise.resolve(db.getPageVersions(pageId)).then((list) => {
        const latest = list && list[0];
        if (latest && latest.createdAt > rt.lastAt) { rt.lastAt = latest.createdAt; rt.lastSig = latest.sig || null; }
      }).catch(() => {}).then(() => { rt.loaded = true; });
      pageHistoryRuntime.set(pageId, rt);
    }
    return rt;
  }

  function markPageHistoryDirty(pageId) {
    if (pageId && pageHistoryEnabled) pageHistoryDirty.add(pageId);
  }

  function discardPageHistoryRuntime(pageId) {
    const entry = pageHistoryPending.get(pageId);
    if (entry && entry.timer) clearTimeout(entry.timer);
    pageHistoryPending.delete(pageId);
    pageHistoryDirty.delete(pageId);
    pageHistoryRuntime.delete(pageId);
  }

  /**
   * Prépare les enregistrements d'un instantané (synchrone : le clone est pris au moment de l'appel, avant tout await).
   * Renvoie { status } si rien ne doit être créé, sinon { meta, data, sig }.
   */
  function preparePageSnapshot(page, reason, rt, { force = false } = {}) {
    if (!page || !page.id || page.trashedAt) return { status: 'skipped' };
    if (!force && !pageHistoryEnabled) return { status: 'disabled' };
    if (!isPageHistoryPageLoaded(page)) return { status: 'gone' };
    const now = pageHistoryClock();
    if (!force && reason === 'auto' && rt.lastAt && now - rt.lastAt < PAGE_HISTORY_MIN_INTERVAL_MS) return { status: 'recent' };
    if (!force && !pageHistoryDirty.has(page.id)) return { status: 'clean' };
    const sig = computePageContentSignature(page);
    if (!force && sig === rt.lastSig) {
      pageHistoryDirty.delete(page.id);
      return { status: 'unchanged' };
    }
    const content = clonePageContent(page);
    const id = createUid('pv');
    const meta = {
      id,
      pageId: page.id,
      notebookId: page.notebookId,
      createdAt: now,
      reason,
      sig,
      title: page.title || '',
      counts: {
        strokes: content.strokes.length,
        shapes: content.shapes.length,
        texts: content.texts.length,
        tapes: content.tapes.length,
        images: content.images.length,
        links: (content.links || []).length,
        masks: (content.masks || []).length
      },
      // Références seulement : le binaire du PDF reste dans le store `pdfs`
      pdfId: page.pdfId || null,
      pdfPageNumber: page.pdfPageNumber || null
    };
    pageHistoryDirty.delete(page.id);
    return { meta, data: { id, pageId: page.id, content }, sig };
  }

  async function commitPageSnapshot(prep, rt) {
    const before = { lastAt: rt.lastAt, lastSig: rt.lastSig };
    rt.lastAt = Math.max(prep.meta.createdAt, rt.lastAt);
    rt.lastSig = prep.sig;
    let ok = false;
    try { ok = await db.savePageVersion(prep.meta, prep.data); } catch (_) { ok = false; }
    if (!ok) {
      rt.lastAt = before.lastAt;
      rt.lastSig = before.lastSig;
      pageHistoryDirty.add(prep.meta.pageId);
      return 'failed';
    }
    try { await purgePageHistory(prep.meta.pageId); } catch (_) {}
    return 'saved';
  }

  /**
   * Prend un instantané de la page si c'est utile. Renvoie 'saved' ou la raison pour laquelle rien n'a été créé
   * ('busy' si un tracé est en cours : l'appelant réessaie plus tard).
   */
  async function capturePageSnapshot(page, reason = 'auto', { force = false } = {}) {
    if (!page || !page.id) return 'skipped';
    if (!force && !pageHistoryEnabled) return 'disabled';
    if (isPageHistoryBusy()) return 'busy';
    const rt = getPageHistoryRuntime(page.id);
    if (!rt.loaded) {
      await rt.ready;
      if (isPageHistoryBusy()) return 'busy';
    }
    const prep = preparePageSnapshot(page, reason, rt, { force });
    if (prep.status) return prep.status;
    return commitPageSnapshot(prep, rt);
  }

  function schedulePageHistoryIdle(fn) {
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(() => fn(), { timeout: 4000 });
    } else {
      setTimeout(fn, 250);
    }
  }

  async function runPendingPageHistory(pageId) {
    const entry = pageHistoryPending.get(pageId);
    if (!entry) return;
    entry.timer = null;
    if (isPageHistoryBusy()) {
      entry.timer = setTimeout(() => runPendingPageHistory(pageId), PAGE_HISTORY_BUSY_RETRY_MS);
      if (entry.timer && typeof entry.timer.unref === 'function') entry.timer.unref();
      return;
    }
    pageHistoryPending.delete(pageId);
    let status = 'skipped';
    try { status = await capturePageSnapshot(entry.page, entry.reason); } catch (_) { return; }
    if (status === 'busy') requestPageHistorySnapshot(entry.page, entry.reason);
  }

  /** Demande un instantané en tâche de fond (regroupé par page ; 'close' l'emporte sur 'auto'). */
  function requestPageHistorySnapshot(page, reason = 'auto') {
    if (!pageHistoryEnabled || !page || !page.id) return false;
    if (reason !== 'auto' && !pageHistoryDirty.has(page.id)) return false;
    const pending = pageHistoryPending.get(page.id);
    if (pending) {
      pending.page = page;
      if (reason === 'close') pending.reason = 'close';
      return true;
    }
    pageHistoryPending.set(page.id, { page, reason, timer: null });
    schedulePageHistoryIdle(() => runPendingPageHistory(page.id));
    return true;
  }

  /** Appelé après chaque sauvegarde de page réussie (executePageSaveNow) : aucune opération coûteuse ici. */
  function notePageSavedForHistory(page) {
    if (!pageHistoryEnabled || !page || !page.id) return;
    const rt = pageHistoryRuntime.get(page.id);
    if (rt && rt.loaded && rt.lastAt && pageHistoryClock() - rt.lastAt < PAGE_HISTORY_MIN_INTERVAL_MS) return;
    requestPageHistorySnapshot(page, 'auto');
  }

  /**
   * À la fermeture de l'application : pas de tâche de fond possible. On clone tout de suite les pages modifiées
   * (la page active et celles encore en attente) et on lance l'écriture sans l'attendre.
   */
  function snapshotPagesHistoryOnExit() {
    if (!pageHistoryEnabled) return;
    const pages = new Map();
    pageHistoryPending.forEach((entry) => { if (entry.page) pages.set(entry.page.id, entry.page); });
    const active = getActivePage();
    if (active) pages.set(active.id, active);
    pageHistoryPending.forEach((entry) => { if (entry.timer) clearTimeout(entry.timer); });
    pageHistoryPending.clear();
    pages.forEach((page) => {
      if (!pageHistoryDirty.has(page.id)) return;
      const rt = getPageHistoryRuntime(page.id);
      const prep = preparePageSnapshot(page, 'close', rt);
      if (prep.status) return;
      rt.lastAt = Math.max(prep.meta.createdAt, rt.lastAt);
      rt.lastSig = prep.sig;
      Promise.resolve(db.savePageVersion(prep.meta, prep.data)).catch(() => {});
    });
  }

  async function purgePageHistory(pageId, now = pageHistoryClock()) {
    const metas = await db.getPageVersions(pageId);
    const ids = computePageVersionsToPurge(metas, now);
    if (ids.length) await db.deletePageVersions(ids);
    return ids.length;
  }

  async function clearAllPageHistory() {
    const n = await db.clearAllPageVersions();
    pageHistoryRuntime.forEach((rt) => { rt.lastAt = 0; rt.lastSig = null; });
    previewCacheClear();
    return n;
  }

  // ---------------------------------------------------------------------------
  // Restauration
  // ---------------------------------------------------------------------------

  async function restorePageVersion(pageId, versionId) {
    if (state.readOnlyMode) { showToast('Lecture seule : restauration impossible', 'error'); return false; }
    const page = findPageHistoryPageById(pageId);
    if (!page || !versionId) return false;
    const [data, metas] = await Promise.all([db.getPageVersionData(versionId), db.getPageVersions(pageId)]);
    const meta = metas.find((m) => m.id === versionId) || null;
    if (!data || !data.content) { showToast('Cette version n’est plus disponible', 'error'); return false; }
    if (state.isDrawing) finalizeActiveDrawingOnCurrentPage();

    // 1. Instantané de l'état actuel : la restauration ne fait jamais perdre ce qui est affiché
    const safety = await capturePageSnapshot(page, 'before-restore', { force: true });
    if (safety !== 'saved') { showToast('Impossible de garder l’état actuel : restauration annulée', 'error'); return false; }

    // 2. Entrée dans Annuler / Rétablir, puis remplacement du contenu (comme performUndo)
    pushHistorySnapshot(page);
    const restored = clonePageContent(data.content);
    // Tous les champs de contenu que clonePageContent connaît (traits, formes, textes, bandes, images, liens…)
    Object.keys(restored).forEach((key) => { page[key] = restored[key]; });
    const rt = getPageHistoryRuntime(page.id);
    rt.lastSig = computePageContentSignature(page);
    pageHistoryDirty.delete(page.id);

    // 3. Caches, rendu et sauvegarde
    invalidateStaticInkCache();
    if (typeof invalidatePageSpatialIndex === 'function') invalidatePageSpatialIndex(page);
    clearLassoSelection();
    if (page.id === state.activePageId) {
      updateUndoRedoButtons();
      renderWorldTextCards();
      requestRender();
    }
    cancelPendingPageSave(page.id);
    await executePageSaveNow(page, { syncThumbnail: true });
    if (typeof updateSingleSidebarThumbnailDom === 'function') updateSingleSidebarThumbnailDom(page);
    previewCacheClear();
    const when = meta ? formatPageHistoryTimestamp(meta.createdAt, pageHistoryClock()) : 'version choisie';
    showToast(`Page restaurée (${when}). Ctrl+Z pour annuler.`);
    return true;
  }

  // ---------------------------------------------------------------------------
  // Interface : fenêtre « Historique de la page » et réglages
  // ---------------------------------------------------------------------------

  const pageHistoryUi = { pageId: null, versions: [], selectedId: null, hoverId: null, busy: false };
  const pageHistoryPreviewCache = new Map();
  let pageHistoryPreviewToken = 0;

  function previewCacheClear() { pageHistoryPreviewCache.clear(); }

  function getPageHistoryEl(id) {
    return typeof document !== 'undefined' ? document.getElementById(id) : null;
  }

  function renderPageHistoryList() {
    const listEl = getPageHistoryEl('pageHistoryList');
    const subEl = getPageHistoryEl('pageHistorySub');
    const restoreBtn = getPageHistoryEl('btnRestorePageVersion');
    if (!listEl) return;
    const now = pageHistoryClock();
    if (pageHistoryUi.versions.length === 0) {
      listEl.innerHTML = `<p class="page-history-empty">${pageHistoryEnabled
        ? 'Aucune version enregistrée pour cette page. Elles se créent toutes seules pendant que tu écris.'
        : 'L’historique est désactivé dans les Paramètres : aucune version n’est enregistrée.'}</p>`;
    } else {
      listEl.innerHTML = pageHistoryUi.versions.map((v) => {
        const selected = v.id === pageHistoryUi.selectedId;
        const tag = PAGE_HISTORY_REASON_LABELS[v.reason] || '';
        return `<button type="button" class="page-history-item${selected ? ' selected' : ''}" role="option" aria-selected="${selected ? 'true' : 'false'}" data-version-id="${escapeHtml(v.id)}">
          <span class="page-history-time">${escapeHtml(formatPageHistoryTimestamp(v.createdAt, now))}</span>
          <span class="page-history-detail">${escapeHtml(describePageVersionContent(v))}${tag ? ` · ${escapeHtml(tag)}` : ''}</span>
        </button>`;
      }).join('');
    }
    if (subEl) {
      const n = pageHistoryUi.versions.length;
      subEl.textContent = n > 0
        ? `${n} version${n > 1 ? 's' : ''} : toutes celles des dernières 24 h, puis une par jour pendant 30 jours.`
        : 'Les versions sont enregistrées automatiquement, en plus d’Annuler / Rétablir.';
    }
    if (restoreBtn) restoreBtn.disabled = !pageHistoryUi.selectedId || pageHistoryUi.busy;
  }

  async function showPageHistoryPreview(versionId) {
    const img = getPageHistoryEl('pageHistoryPreviewImg');
    const hint = getPageHistoryEl('pageHistoryPreviewHint');
    const metaEl = getPageHistoryEl('pageHistoryPreviewMeta');
    if (!img) return;
    const token = ++pageHistoryPreviewToken;
    if (!versionId) {
      img.classList.add('hidden');
      if (hint) { hint.classList.remove('hidden'); hint.textContent = 'Survole ou choisis une version pour la voir.'; }
      if (metaEl) metaEl.textContent = '';
      return;
    }
    let url = pageHistoryPreviewCache.get(versionId);
    if (!url) {
      const data = await db.getPageVersionData(versionId);
      if (token !== pageHistoryPreviewToken) return;
      const page = findPageHistoryPageById(pageHistoryUi.pageId);
      if (data && data.content && page) {
        // Mise en page actuelle de la page + contenu de la version : c'est ce que donnera la restauration
        const view = { ...page, ...clonePageContent(data.content), thumbnail: null };
        try { url = generatePageThumbnail(view, 0.4); } catch (_) { url = null; }
        if (url) {
          if (pageHistoryPreviewCache.size >= 24) pageHistoryPreviewCache.delete(pageHistoryPreviewCache.keys().next().value);
          pageHistoryPreviewCache.set(versionId, url);
        }
      }
    }
    if (token !== pageHistoryPreviewToken) return;
    if (url) {
      img.src = url;
      img.classList.remove('hidden');
      if (hint) hint.classList.add('hidden');
    } else {
      img.classList.add('hidden');
      if (hint) { hint.classList.remove('hidden'); hint.textContent = 'Aperçu indisponible.'; }
    }
    const v = pageHistoryUi.versions.find((x) => x.id === versionId);
    if (metaEl && v) metaEl.textContent = `${formatPageHistoryTimestamp(v.createdAt, pageHistoryClock())} · ${describePageVersionContent(v)}`;
  }

  async function refreshPageHistoryList() {
    const pageId = pageHistoryUi.pageId;
    if (!pageId) return;
    try { await purgePageHistory(pageId); } catch (_) {}
    pageHistoryUi.versions = await db.getPageVersions(pageId);
    if (!pageHistoryUi.versions.some((v) => v.id === pageHistoryUi.selectedId)) {
      pageHistoryUi.selectedId = pageHistoryUi.versions[0] ? pageHistoryUi.versions[0].id : null;
    }
    renderPageHistoryList();
    showPageHistoryPreview(pageHistoryUi.selectedId);
  }

  async function openPageHistoryModal(pageId = state.activePageId) {
    const modal = getPageHistoryEl('modalPageHistory');
    const page = findPageHistoryPageById(pageId);
    if (!modal || !page) return false;
    if (page.id !== state.activePageId && page.notebookId === state.activeNotebookId) selectPage(page.id);
    // Une modification en attente de sauvegarde est écrite d'abord ; la liste ne montre que des instantanés déjà pris
    pageHistoryUi.pageId = page.id;
    pageHistoryUi.selectedId = null;
    pageHistoryUi.hoverId = null;
    pageHistoryUi.busy = false;
    if (dom.exportPopover) dom.exportPopover.classList.add('hidden');
    if (dom.paperPopover) dom.paperPopover.classList.add('hidden');
    modal.classList.remove('hidden');
    await refreshPageHistoryList();
    return true;
  }

  function closePageHistoryModal() {
    const modal = getPageHistoryEl('modalPageHistory');
    if (modal) modal.classList.add('hidden');
    pageHistoryUi.pageId = null;
    pageHistoryUi.versions = [];
    pageHistoryUi.selectedId = null;
    pageHistoryUi.hoverId = null;
    previewCacheClear();
    const img = getPageHistoryEl('pageHistoryPreviewImg');
    if (img) { try { img.removeAttribute('src'); } catch (_) {} }
    return true;
  }

  async function confirmRestoreSelectedPageVersion() {
    const { pageId, selectedId } = pageHistoryUi;
    if (!pageId || !selectedId || pageHistoryUi.busy) return false;
    pageHistoryUi.busy = true;
    renderPageHistoryList();
    let ok = false;
    try { ok = await restorePageVersion(pageId, selectedId); } finally { pageHistoryUi.busy = false; }
    if (ok) closePageHistoryModal();
    else if (pageHistoryUi.pageId) renderPageHistoryList();
    return ok;
  }

  function syncPageHistorySettingsUi() {
    const chk = getPageHistoryEl('chkSettingsPageHistory');
    if (chk) chk.checked = pageHistoryEnabled;
    const btn = getPageHistoryEl('btnSettingsClearPageHistory');
    if (btn && !pageHistoryClearArmed) btn.textContent = 'Effacer l’historique';
    const sub = getPageHistoryEl('settingsPageHistorySub');
    if (sub) {
      Promise.resolve(db.getAllPageVersionMetas()).then((metas) => {
        const n = metas.length;
        sub.textContent = n > 0
          ? `${n} version${n > 1 ? 's' : ''} de pages enregistrée${n > 1 ? 's' : ''} sur cet appareil`
          : 'Aucune version enregistrée pour le moment';
      }).catch(() => {});
    }
  }

  let pageHistoryClearArmed = false;
  let pageHistoryClearTimer = null;
  function resetPageHistoryClearButton() {
    pageHistoryClearArmed = false;
    if (pageHistoryClearTimer) { clearTimeout(pageHistoryClearTimer); pageHistoryClearTimer = null; }
    const btn = getPageHistoryEl('btnSettingsClearPageHistory');
    if (btn) btn.textContent = 'Effacer l’historique';
  }

  // Deux clics pour effacer : le premier arme le bouton, le second (dans les 5 s) efface pour de bon
  async function requestClearPageHistoryFromSettings() {
    const btn = getPageHistoryEl('btnSettingsClearPageHistory');
    if (!pageHistoryClearArmed) {
      pageHistoryClearArmed = true;
      if (btn) btn.textContent = 'Confirmer : tout effacer';
      pageHistoryClearTimer = setTimeout(resetPageHistoryClearButton, 5000);
      if (pageHistoryClearTimer && typeof pageHistoryClearTimer.unref === 'function') pageHistoryClearTimer.unref();
      return false;
    }
    resetPageHistoryClearButton();
    const n = await clearAllPageHistory();
    syncPageHistorySettingsUi();
    showToast(n > 0 ? 'Historique effacé' : 'L’historique était déjà vide');
    return true;
  }

  function initPageHistoryUi() {
    const list = getPageHistoryEl('pageHistoryList');
    if (list && typeof list.addEventListener === 'function') {
      const idOf = (ev) => {
        const item = ev.target && typeof ev.target.closest === 'function' ? ev.target.closest('[data-version-id]') : null;
        return item ? item.dataset.versionId : null;
      };
      list.addEventListener('click', (ev) => {
        const id = idOf(ev);
        if (!id) return;
        pageHistoryUi.selectedId = id;
        renderPageHistoryList();
        showPageHistoryPreview(id);
      });
      list.addEventListener('mouseover', (ev) => {
        const id = idOf(ev);
        if (id && id !== pageHistoryUi.hoverId) { pageHistoryUi.hoverId = id; showPageHistoryPreview(id); }
      });
      list.addEventListener('mouseleave', () => {
        pageHistoryUi.hoverId = null;
        showPageHistoryPreview(pageHistoryUi.selectedId);
      });
      list.addEventListener('focusin', (ev) => {
        const id = idOf(ev);
        if (id) showPageHistoryPreview(id);
      });
    }
    getPageHistoryEl('btnClosePageHistory')?.addEventListener('click', closePageHistoryModal);
    getPageHistoryEl('btnCancelPageHistory')?.addEventListener('click', closePageHistoryModal);
    getPageHistoryEl('btnRestorePageVersion')?.addEventListener('click', confirmRestoreSelectedPageVersion);
    getPageHistoryEl('chkSettingsPageHistory')?.addEventListener('change', (e) => setPageHistoryEnabled(Boolean(e.target.checked)));
    getPageHistoryEl('btnSettingsClearPageHistory')?.addEventListener('click', requestClearPageHistoryFromSettings);
    const chkInit = getPageHistoryEl('chkSettingsPageHistory');
    if (chkInit) chkInit.checked = pageHistoryEnabled;
  }

  initPageHistoryUi();

  if (typeof window !== 'undefined' && window.__plumeStudioApi) {
    Object.assign(window.__plumeStudioApi, {
      computePageVersionsToPurge,
      computePageContentSignature,
      formatPageHistoryTimestamp,
      describePageVersionContent,
      capturePageSnapshot,
      requestPageHistorySnapshot,
      notePageSavedForHistory,
      snapshotPagesHistoryOnExit,
      purgePageHistory,
      clearAllPageHistory,
      restorePageVersion,
      openPageHistoryModal,
      closePageHistoryModal,
      confirmRestoreSelectedPageVersion,
      requestClearPageHistoryFromSettings,
      setPageHistoryEnabled,
      isPageHistoryEnabled,
      setPageHistoryClockForTests,
      getPageHistoryUiState: () => ({ ...pageHistoryUi, versions: pageHistoryUi.versions.slice() }),
      PAGE_HISTORY_MIN_INTERVAL_MS,
      PAGE_HISTORY_MAX_PER_PAGE
    });
  }
