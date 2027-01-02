  // ============================================================================
  // 14. CACHES À RÉVÉLER (réviser directement sur ses notes)
  // ============================================================================
  //
  // Un cache est un rectangle en coordonnées monde posé sur une réponse : `{ id, rect, label? }`,
  // enregistré dans `page.masks` (IndexedDB, Undo/Redo, export/import JSON, synchronisation Drive).
  // Il est créé depuis une sélection au lasso (« Masquer pour réviser »).
  //
  // Deux états par page (transitoires, jamais enregistrés) :
  //  - Édition : les caches sont des contours pointillés, le contenu reste visible et modifiable ;
  //  - Révision : les caches sont opaques ; un appui (doigt, souris, stylet, sans tracer) révèle ou
  //    re-masque un cache. Le stylet ne trace pas sur un cache mais écrit librement ailleurs.
  //
  // Dessin : calque DOM au-dessus de l'encre (#revealMasksLayer, même transformation monde que les
  // cartes de texte) : aucune invalidation du cache statique d'encre, rien dans l'export PDF.
  // La vue divisée a son propre calque (#splitRevealMasksLayer) piloté par la même logique.
  //
  // Répétition espacée : après avoir révélé un cache au toucher, « À revoir » / « Su » alimentent le
  // même algorithme que les fiches (scheduleFlashcardReview). Au premier jugement, le cache devient
  // une fiche « occlusion » du store `flashcards` (mask.cardId) : elle apparaît ensuite dans le flux
  // de révision existant quand elle est due.

  const REVEAL_MASK_MIN_SIZE = 24;
  const REVEAL_MASK_MARGIN = 8;
  const REVEAL_TAP_MAX_MOVE_PX = 10;
  const REVEAL_TAP_MAX_MS = 800;
  const REVEAL_PALM_GUARD_MS = 350;
  const REVEAL_FALLBACK_ACCENT = '#0072ce';

  // `var` (et non `const`) : l'interface du lasso appelle syncRevealMasksLassoUi() pendant l'initialisation
  // des modules précédents, avant que ce module n'ait été évalué (pas de zone morte temporelle).
  var revealUi = {
    // pageId -> { mode: 'edit' | 'review', revealed: Set<maskId>, gradeable: Set<maskId> }
    pages: new Map(),
    tap: null,
    blockedPointerId: null,
    blockedEvent: null,
    grading: new Set(),
    surfaces: {
      primary: { key: 'primary', nodes: new Map(), bar: null, barSig: '', layerEl: null },
      split: { key: 'split', nodes: new Map(), bar: null, barSig: '', layerEl: null }
    }
  };

  const REVEAL_ICON_EYE = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>';
  const REVEAL_ICON_EYE_OFF = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path><line x1="1" y1="1" x2="23" y2="23"></line></svg>';

  // ---------------------------------------------------------------------------
  // Données et état par page
  // ---------------------------------------------------------------------------

  function getRevealPageState(pageId, create = true) {
    let st = revealUi.pages.get(pageId);
    if (!st && create) {
      st = { mode: 'edit', revealed: new Set(), gradeable: new Set() };
      revealUi.pages.set(pageId, st);
    }
    return st || null;
  }

  function isRevealReviewMode(pageId) {
    const st = revealUi.pages.get(pageId);
    return Boolean(st && st.mode === 'review');
  }

  function isRevealMaskHidden(pageId, maskId) {
    const st = revealUi.pages.get(pageId);
    return Boolean(st && st.mode === 'review' && !st.revealed.has(maskId));
  }

  function getRevealMasks(page) {
    return page && Array.isArray(page.masks) ? page.masks : [];
  }

  // Validation de `page.masks` (sauvegarde, historique, Drive, chargement) : rect fini et non vide, id chaîne unique,
  // label chaîne tronquée à 60 caractères, cardId chaîne. Un cache sans rect valide est écarté.
  // `keepCardId: false` (copie de cahier, copie de conflit) : la fiche d'origine ne doit pas être partagée.
  function sanitizePageMasks(rawMasks, { keepCardId = true } = {}) {
    if (!Array.isArray(rawMasks)) return [];
    const seen = new Set();
    const out = [];
    for (let i = 0; i < rawMasks.length; i++) {
      const m = rawMasks[i];
      if (!m || typeof m !== 'object' || !isValidRevealRect(m.rect)) continue;
      let id = typeof m.id === 'string' ? m.id : '';
      if (!id || seen.has(id)) id = createUid('mask');
      seen.add(id);
      const mask = {
        ...m,
        id,
        rect: { minX: m.rect.minX, minY: m.rect.minY, maxX: m.rect.maxX, maxY: m.rect.maxY }
      };
      if (typeof m.label === 'string' && m.label) mask.label = m.label.slice(0, 60);
      else delete mask.label;
      if (keepCardId && typeof m.cardId === 'string' && m.cardId) mask.cardId = m.cardId;
      else delete mask.cardId;
      if (!Number.isFinite(mask.createdAt)) delete mask.createdAt;
      if (!Number.isFinite(mask.angle)) delete mask.angle;
      out.push(mask);
    }
    return out;
  }

  function isValidRevealRect(r) {
    return Boolean(r && Number.isFinite(r.minX) && Number.isFinite(r.minY) && Number.isFinite(r.maxX) && Number.isFinite(r.maxY) &&
      r.maxX > r.minX && r.maxY > r.minY);
  }

  // Rectangle d'un cache : marge autour de la sélection, taille minimale, bornes de la page bornée
  function buildRevealMaskRect(bounds, page, margin = REVEAL_MASK_MARGIN) {
    if (!bounds) return null;
    let minX = bounds.minX - margin;
    let minY = bounds.minY - margin;
    let maxX = bounds.maxX + margin;
    let maxY = bounds.maxY + margin;
    if (maxX - minX < REVEAL_MASK_MIN_SIZE) { const c = (minX + maxX) / 2; minX = c - REVEAL_MASK_MIN_SIZE / 2; maxX = c + REVEAL_MASK_MIN_SIZE / 2; }
    if (maxY - minY < REVEAL_MASK_MIN_SIZE) { const c = (minY + maxY) / 2; minY = c - REVEAL_MASK_MIN_SIZE / 2; maxY = c + REVEAL_MASK_MIN_SIZE / 2; }
    if (page && typeof isBoundedPage === 'function' && isBoundedPage(page) && typeof getPageBounds === 'function') {
      const pb = getPageBounds(page);
      minX = Math.max(0, minX); minY = Math.max(0, minY);
      maxX = Math.min(pb.width, maxX); maxY = Math.min(pb.height, maxY);
    }
    const rect = { minX: Math.round(minX), minY: Math.round(minY), maxX: Math.round(maxX), maxY: Math.round(maxY) };
    return isValidRevealRect(rect) ? rect : null;
  }

  // Carte (texte ou image) affichée dans le calque monde de la page active : taille réelle en unités monde
  // (offsetWidth/offsetHeight ignorent la transformation du calque). Null si la carte n'est pas dans le DOM.
  function findWorldCardElement(attr, id) {
    const layer = dom.worldObjectsLayer;
    if (!layer || typeof layer.querySelectorAll !== 'function' || id == null) return null;
    try {
      const list = layer.querySelectorAll(`[${attr}]`);
      for (let i = 0; i < list.length; i++) {
        const el = list[i];
        const v = el.getAttribute ? el.getAttribute(attr) : (el.dataset && el.dataset[attr === 'data-text-id' ? 'textId' : 'imageId']);
        if (v === id) return el;
      }
    } catch (_) {}
    return null;
  }

  function readElementWorldSize(el) {
    const w = el && Number(el.offsetWidth);
    const h = el && Number(el.offsetHeight);
    return w > 0 && h > 0 ? { width: w, height: h } : null;
  }

  // Taille d'une carte de texte : mesurée dans le DOM, sinon estimée d'après le texte, la police et le cadre
  function measureRevealTextCard(tb) {
    const measured = readElementWorldSize(findWorldCardElement('data-text-id', tb && tb.id));
    if (measured) return measured;
    const width = Math.max(72, (tb && tb.width) || 260);
    let height = 60;
    if (tb && typeof getTextBoxEffectiveTypography === 'function') {
      try {
        const typo = getTextBoxEffectiveTypography(tb);
        const fs = typo.frameStyle || {};
        const pad = Number(fs.padding) || 0;
        const border = Number(fs.borderWidth) || 0;
        const lineH = typo.lineHeightMode === 'fixed' ? typo.lineHeightFixed : typo.fontSize * 1.35;
        const perLine = Math.max(1, Math.floor((width - 2 * pad - 2 * border) / Math.max(1, typo.fontSize * 0.55)));
        const lines = String(tb.text || '').split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / perLine)), 0);
        height = Math.max(44, Math.ceil(lines * lineH + 2 * pad + 2 * border));
      } catch (_) {}
    }
    return { width, height };
  }

  // Taille d'une image : carte du DOM, sinon dimensions enregistrées, sinon dimensions naturelles de l'image
  function measureRevealImageCard(img) {
    const measured = readElementWorldSize(findWorldCardElement('data-image-id', img && img.id));
    if (measured) return measured;
    let width = img && Number(img.width) > 0 ? Number(img.width) : 0;
    let height = img && Number(img.height) > 0 ? Number(img.height) : 0;
    if ((!width || !height) && img && img.src && typeof Image !== 'undefined') {
      try {
        const el = typeof getCachedThumbnailImage === 'function' ? getCachedThumbnailImage(img) : null;
        const nw = el && el.naturalWidth;
        const nh = el && el.naturalHeight;
        if (nw > 0 && nh > 0) {
          if (width) height = Math.round(width * nh / nw);
          else if (height) width = Math.round(height * nw / nh);
          else { width = nw; height = nh; }
        }
      } catch (_) {}
    }
    return { width: width || 240, height: height || 180 };
  }

  // Rectangle englobant le contenu sélectionné au lasso (sans les caches déjà sélectionnés)
  function computeSelectedContentBounds(page) {
    if (!page) return null;
    const ids = state.selectedIds || {};
    const has = (set, id) => Boolean(set && typeof set.has === 'function' && set.has(id));
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const grow = (x0, y0, x1, y1) => {
      if (x0 < minX) minX = x0; if (y0 < minY) minY = y0;
      if (x1 > maxX) maxX = x1; if (y1 > maxY) maxY = y1;
    };
    (page.strokes || []).forEach((s) => {
      if (!has(ids.strokes, s.id)) return;
      (s.points || []).forEach((p) => grow(p.x, p.y, p.x, p.y));
    });
    (page.shapes || []).forEach((sh) => {
      if (!has(ids.shapes, sh.id)) return;
      const bb = getShapeBoundingBox(sh);
      grow(bb.minX, bb.minY, bb.maxX, bb.maxY);
    });
    (page.texts || []).forEach((tb) => {
      if (!has(ids.texts, tb.id)) return;
      const size = measureRevealTextCard(tb);
      grow(tb.x || 0, tb.y || 0, (tb.x || 0) + size.width, (tb.y || 0) + size.height);
    });
    (page.images || []).forEach((img) => {
      if (!has(ids.images, img.id)) return;
      const size = measureRevealImageCard(img);
      grow(img.x || 0, img.y || 0, (img.x || 0) + size.width, (img.y || 0) + size.height);
    });
    const clip = state.lassoPdfClip;
    if (clip && Number.isFinite(clip.x)) grow(clip.x, clip.y, clip.x + (clip.width || 120), clip.y + (clip.height || 90));
    return minX < Infinity ? { minX, minY, maxX, maxY } : null;
  }

  function findRevealMaskAt(page, x, y, slop = 0) {
    const masks = getRevealMasks(page);
    for (let i = masks.length - 1; i >= 0; i--) {
      const r = masks[i] && masks[i].rect;
      if (isValidRevealRect(r) && x >= r.minX - slop && x <= r.maxX + slop && y >= r.minY - slop && y <= r.maxY + slop) return masks[i];
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Création, suppression
  // ---------------------------------------------------------------------------

  function createRevealMaskFromBounds(page, bounds, options = {}) {
    if (!page) return null;
    const rect = buildRevealMaskRect(bounds, page);
    if (!rect) return null;
    pushHistorySnapshot(page);
    if (!Array.isArray(page.masks)) page.masks = [];
    const mask = { id: createUid('mask'), rect, createdAt: Date.now() };
    if (options.label) mask.label = String(options.label).slice(0, 60);
    page.masks.push(mask);
    // Le nouveau cache apparaît en contour : on repasse la page en Édition
    setRevealModeForPages([page], 'edit');
    scheduleSaveActivePage(page);
    syncRevealMasksLayer();
    return mask;
  }

  // Action « Masquer pour réviser » du lasso
  function createRevealMaskFromLassoSelection() {
    if (state.readOnlyMode) {
      showToast('Lecture seule : on peut réviser, pas créer de cache.', 'info', 'reveal-hint');
      return null;
    }
    const page = getActivePage();
    const bounds = computeSelectedContentBounds(page);
    if (!page || !bounds) {
      showToast('Entoure d’abord la réponse à masquer au lasso.', 'error', 'reveal-hint');
      return null;
    }
    const mask = createRevealMaskFromBounds(page, bounds);
    if (!mask) {
      showToast('Impossible de créer un cache sur cette sélection.', 'error', 'reveal-hint');
      return null;
    }
    clearLassoSelection();
    requestRender();
    showToast('Cache créé. Le bouton œil bascule en Révision.', 'info', 'reveal-created');
    return mask;
  }

  function removeRevealMaskById(pageId, maskId) {
    if (state.readOnlyMode) return false;
    const page = (pageId && findRevealPageById(pageId)) || getActivePage();
    if (!page || !Array.isArray(page.masks)) return false;
    if (!page.masks.some((m) => m && m.id === maskId)) return false;
    pushHistorySnapshot(page);
    page.masks = page.masks.filter((m) => !m || m.id !== maskId);
    if (state.selectedIds && state.selectedIds.masks) {
      state.selectedIds.masks.delete(maskId);
      if (typeof hasAnyLassoSelection === 'function' && !hasAnyLassoSelection() && typeof clearLassoSelection === 'function') {
        clearLassoSelection();
      }
    }
    scheduleSaveActivePage(page);
    requestRender();
    syncRevealMasksLayer();
    showToast('Cache retiré.', 'info', 'reveal-removed');
    return true;
  }

  function isPointOnRevealMaskBorder(mask, wx, wy, pad = 8) {
    if (!mask || !isValidRevealRect(mask.rect)) return false;
    const { minX, minY, maxX, maxY } = mask.rect;
    let px = wx;
    let py = wy;
    if (mask.angle) {
      const inv = makePointRotation(minX, minY, -mask.angle)({ x: wx, y: wy });
      px = inv.x;
      py = inv.y;
    }
    const p = { x: px, y: py };
    const tl = { x: minX, y: minY };
    const tr = { x: maxX, y: minY };
    const br = { x: maxX, y: maxY };
    const bl = { x: minX, y: maxY };
    return (
      pointToSegmentDist(p, tl, tr) <= pad ||
      pointToSegmentDist(p, tr, br) <= pad ||
      pointToSegmentDist(p, br, bl) <= pad ||
      pointToSegmentDist(p, bl, tl) <= pad
    );
  }

  function removeSelectedRevealMasks() {
    const page = getActivePage();
    const sel = state.selectedIds && state.selectedIds.masks;
    if (!page || !sel || sel.size === 0) return 0;
    if (state.readOnlyMode) return 0;
    const before = getRevealMasks(page).length;
    pushHistorySnapshot(page);
    page.masks = getRevealMasks(page).filter((m) => !sel.has(m.id));
    const removed = before - page.masks.length;
    clearLassoSelection();
    scheduleSaveActivePage(page);
    requestRender();
    syncRevealMasksLayer();
    if (removed > 0) showToast(removed > 1 ? `${removed} caches retirés.` : 'Cache retiré.', 'info', 'reveal-removed');
    return removed;
  }

  // ---------------------------------------------------------------------------
  // Lasso : sélection, déplacement, mise à l'échelle
  // ---------------------------------------------------------------------------

  // Un cache est sélectionné si le centre, un coin ou un point du lasso touche son rectangle (Édition seulement)
  function selectRevealMasksInLassoPolygon(page, polygon) {
    if (!page || !Array.isArray(polygon) || polygon.length < 3) return;
    if (isRevealReviewMode(page.id)) return;
    if (!state.selectedIds.masks) state.selectedIds.masks = new Set();
    getRevealMasks(page).forEach((m) => {
      if (!isValidRevealRect(m.rect)) return;
      const { minX, minY, maxX, maxY } = m.rect;
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      const rotate = makePointRotation(minX, minY, m.angle || 0);
      const samples = [
        { x: cx, y: cy },
        { x: minX, y: minY },
        { x: maxX, y: minY },
        { x: maxX, y: maxY },
        { x: minX, y: maxY }
      ];
      if (samples.map(rotate).some((pt) => pointInPolygon(pt.x, pt.y, polygon))) {
        state.selectedIds.masks.add(m.id);
        return;
      }
      const unrotate = makePointRotation(minX, minY, -(m.angle || 0));
      if (polygon.some((pt) => {
        const local = m.angle ? unrotate(pt) : pt;
        return local.x >= minX && local.x <= maxX && local.y >= minY && local.y <= maxY;
      })) {
        state.selectedIds.masks.add(m.id);
      }
    });
  }

  function moveSelectedRevealMasks(page, dx, dy) {
    const snap = state.lassoInitialSnapshot && state.lassoInitialSnapshot.masks;
    if (!page || !snap) return;
    getRevealMasks(page).forEach((m, idx) => {
      if (!state.selectedIds.masks.has(m.id)) return;
      const orig = snap[idx];
      if (orig && orig.rect) {
        m.rect = { minX: orig.rect.minX + dx, minY: orig.rect.minY + dy, maxX: orig.rect.maxX + dx, maxY: orig.rect.maxY + dy };
      }
    });
    syncRevealMasksLayer();
  }

  function getRevealMaskBounds(mask) {
    const { minX, minY, maxX, maxY } = mask.rect;
    return getRotatedRectBounds(minX, minY, maxX - minX, maxY - minY, mask.angle);
  }

  function rotateSelectedRevealMasks(page, snapshot, angle, rotatePoint) {
    if (!snapshot) return;
    getRevealMasks(page).forEach((mask, index) => {
      if (!state.selectedIds.masks.has(mask.id)) return;
      const original = snapshot[index];
      const { minX, minY, maxX, maxY } = original.rect;
      const corner = rotatePoint({ x: minX, y: minY });
      mask.rect = { minX: corner.x, minY: corner.y, maxX: corner.x + maxX - minX, maxY: corner.y + maxY - minY };
      mask.angle = (original.angle || 0) + angle;
    });
    syncRevealMasksLayer();
  }

  function scaleSelectedRevealMasks(page, ox, oy, sx, sy) {
    const snap = state.lassoInitialSnapshot && state.lassoInitialSnapshot.masks;
    if (!page || !snap) return;
    getRevealMasks(page).forEach((m, idx) => {
      if (!state.selectedIds.masks.has(m.id)) return;
      const orig = snap[idx];
      if (orig && orig.rect) {
        m.rect = {
          minX: ox + (orig.rect.minX - ox) * sx,
          minY: oy + (orig.rect.minY - oy) * sy,
          maxX: ox + (orig.rect.maxX - ox) * sx,
          maxY: oy + (orig.rect.maxY - oy) * sy
        };
      }
    });
    syncRevealMasksLayer();
  }

  // Boutons « Masquer pour réviser » / « Retirer le cache » des barres du lasso
  function syncRevealMasksLassoUi() {
    if (typeof document === 'undefined' || !revealUi) return;
    const ids = state.selectedIds || {};
    const size = (s) => (s && typeof s.size === 'number' ? s.size : 0);
    const hasContent = size(ids.strokes) + size(ids.shapes) + size(ids.texts) + size(ids.images) > 0 || Boolean(state.lassoPdfClip);
    const hasMasks = size(ids.masks) > 0;
    const ro = Boolean(state.readOnlyMode);
    const gnCreate = document.getElementById('btnGnLassoMask');
    if (gnCreate) gnCreate.disabled = !hasContent || ro;
    const gnRemove = document.getElementById('btnGnLassoMaskRemove');
    if (gnRemove && gnRemove.classList) gnRemove.classList.toggle('hidden', !hasMasks || ro);
    const quickCreate = document.getElementById('btnQuickMaskLasso');
    if (quickCreate && quickCreate.classList) quickCreate.classList.toggle('hidden', !hasContent || ro);
    const quickRemove = document.getElementById('btnQuickMaskRemoveLasso');
    if (quickRemove && quickRemove.classList) quickRemove.classList.toggle('hidden', !hasMasks || ro);
    syncRevealMasksLayer();
  }

  // ---------------------------------------------------------------------------
  // Modes Édition / Révision, révélation
  // ---------------------------------------------------------------------------

  function setRevealModeForPages(pages, mode) {
    const next = mode === 'review' ? 'review' : 'edit';
    let changed = false;
    (pages || []).forEach((page) => {
      if (!page || !page.id) return;
      const st = getRevealPageState(page.id);
      if (st.mode === next) return;
      changed = true;
      st.mode = next;
      // Chaque entrée en Révision (ou retour en Édition) repart de zéro : tout est masqué
      st.revealed.clear();
      st.gradeable.clear();
    });
    if (changed && next === 'review') {
      if (typeof clearLassoSelection === 'function' && hasAnyLassoSelection()) clearLassoSelection();
    }
    syncRevealMasksLayer();
    return changed;
  }

  function getRevealPagesForSurface(key) {
    return getRevealItems(key).map((it) => it.page);
  }

  // Bascule la page active (et les pages empilées affichées avec elle) ; `pageId` cible une page précise
  function setRevealMode(mode, pageId = null) {
    let pages;
    if (pageId) {
      const all = [];
      state.pagesByNotebook.forEach((list) => list.forEach((p) => { if (p.id === pageId) all.push(p); }));
      pages = all;
    } else {
      pages = getRevealPagesForSurface('primary');
    }
    return setRevealModeForPages(pages, mode);
  }

  function toggleRevealMode(pageId = null) {
    const pages = pageId ? null : getRevealPagesForSurface('primary');
    const probe = pageId || (pages && pages[0] && pages[0].id);
    const nextMode = probe && isRevealReviewMode(probe) ? 'edit' : 'review';
    setRevealMode(nextMode, pageId);
    return nextMode;
  }

  function setAllRevealMasks(pageIds, revealed) {
    (pageIds || []).forEach((pageId) => {
      const st = getRevealPageState(pageId);
      const page = findRevealPageById(pageId);
      st.gradeable.clear();
      st.revealed.clear();
      if (revealed) getRevealMasks(page).forEach((m) => st.revealed.add(m.id));
    });
    syncRevealMasksLayer();
  }

  function revealAllMasks(pageId = null) {
    setAllRevealMasks(pageId ? [pageId] : getRevealPagesForSurface('primary').map((p) => p.id), true);
  }

  function hideAllMasks(pageId = null) {
    setAllRevealMasks(pageId ? [pageId] : getRevealPagesForSurface('primary').map((p) => p.id), false);
  }

  // Appui sur un cache : le révèle (et propose « Su » / « À revoir ») ou le masque à nouveau
  function toggleRevealMask(pageId, maskId, { fromTap = true } = {}) {
    const st = getRevealPageState(pageId);
    if (st.mode !== 'review') return false;
    let revealed;
    if (st.revealed.has(maskId)) {
      st.revealed.delete(maskId);
      st.gradeable.delete(maskId);
      revealed = false;
    } else {
      st.revealed.add(maskId);
      if (fromTap) st.gradeable.add(maskId);
      revealed = true;
    }
    syncRevealMasksLayer();
    return revealed;
  }

  // ---------------------------------------------------------------------------
  // Répétition espacée : « Su » / « À revoir »
  // ---------------------------------------------------------------------------

  function findRevealPageById(pageId) {
    let found = null;
    state.pagesByNotebook.forEach((list) => list.forEach((p) => { if (p.id === pageId) found = p; }));
    return found;
  }

  // Fiche « occlusion » du store `flashcards` correspondant au cache (créée au premier jugement)
  async function buildFlashcardFromRevealMask(page, mask, now = Date.now()) {
    const rect = getRevealMaskBounds(mask);
    const ctxRect = computeFlashcardContextRect(rect, page);
    const { minX, minY } = mask.rect;
    const rectRotation = { x: minX, y: minY, angle: mask.angle };
    const [front, back] = await Promise.all([
      renderFlashcardRegion(page, ctxRect, { maskRect: mask.rect, rectRotation }),
      renderFlashcardRegion(page, ctxRect, { outlineRect: fcPadRect(mask.rect, 4), rectRotation })
    ]);
    if (!front) return null;
    return {
      id: fcNewId(),
      kind: 'occlusion',
      notebookId: page.notebookId || state.activeNotebookId,
      pageId: page.id,
      maskId: mask.id,
      rect,
      notebookTitle: fcNotebookTitle(page.notebookId),
      frontImage: front,
      backImage: back,
      backText: '',
      backSource: null,
      createdAt: now,
      updatedAt: now,
      srs: createFlashcardSrs(now)
    };
  }

  async function gradeRevealMask(pageId, maskId, known) {
    const page = findRevealPageById(pageId);
    const mask = getRevealMasks(page).find((m) => m.id === maskId);
    const key = `${pageId}:${maskId}`;
    if (!page || !mask || revealUi.grading.has(key)) return null;
    revealUi.grading.add(key);
    try {
      await loadFlashcards();
      const now = Date.now();
      let card = mask.cardId ? flashcardStore.cards.find((c) => c.id === mask.cardId) : null;
      let created = false;
      // Un Undo peut avoir restauré un cache sans cardId : on retrouve la fiche déjà créée pour ce cache
      if (!card) {
        card = flashcardStore.cards.find((c) => c && c.kind === 'occlusion' && c.maskId === mask.id && c.pageId === page.id) || null;
        if (card) {
          mask.cardId = card.id;
          created = true; // le lien cache -> fiche doit être enregistré avec la page
        }
      }
      if (!card) {
        card = await buildFlashcardFromRevealMask(page, mask, now);
        if (!card) {
          showToast('Impossible d’enregistrer ce cache pour la révision.', 'error', 'reveal-grade');
          return null;
        }
        flashcardStore.cards.push(card);
        mask.cardId = card.id;
        created = true;
      }
      const grade = known ? FLASHCARD_GRADES.GOOD : FLASHCARD_GRADES.AGAIN;
      card.srs = scheduleFlashcardReview(card.srs, grade, now);
      card.updatedAt = now;
      try { await db.saveFlashcard(card); } catch (_) {}
      if (created) scheduleSaveActivePage(page);
      const st = getRevealPageState(pageId, false);
      if (st) st.gradeable.delete(maskId);
      updateFlashcardBadges();
      syncRevealMasksLayer();
      showToast(known ? `Su : prochaine révision dans ${formatFlashcardDelay(card.srs.due - now)}.` : 'À revoir : il reviendra dans la séance de révision.', 'info', 'reveal-grade');
      return card;
    } finally {
      revealUi.grading.delete(key);
    }
  }

  // ---------------------------------------------------------------------------
  // Surfaces d'affichage (vue principale, volet secondaire de la vue divisée)
  // ---------------------------------------------------------------------------

  function getRevealSurfaceElements(key) {
    if (typeof document === 'undefined') return { layer: null, viewport: null, barHost: null };
    if (key === 'split') {
      const vp = document.getElementById('splitViewport');
      return { layer: document.getElementById('splitRevealMasksLayer'), viewport: vp, barHost: vp };
    }
    return { layer: dom.revealMasksLayer || document.getElementById('revealMasksLayer'), viewport: dom.canvasViewport, barHost: dom.canvasViewport };
  }

  // Pages affichées par la surface avec leur décalage dans le monde (pile de pages A4 : plusieurs pages)
  function getRevealItems(key) {
    if (key === 'split') {
      if (!state.splitView || !state.splitView.open) return [];
      const p = typeof getSplitPaneActivePage === 'function' ? getSplitPaneActivePage() : null;
      const stack = getSplitPaneStack(p);
      if (stack) return stack.items.map((it) => ({ page: it.page, offX: it.relX, offY: it.relY }));
      return p ? [{ page: p, offX: 0, offY: 0 }] : [];
    }
    const active = getActivePage();
    if (!active) return [];
    const stack = typeof getBoundedStackInfo === 'function' ? getBoundedStackInfo(active) : null;
    if (stack && stack.items && stack.items.length > 1) {
      return stack.items.map((it) => ({ page: it.page, offX: it.relX || 0, offY: it.relY || 0 }));
    }
    return [{ page: active, offX: 0, offY: 0 }];
  }

  function getRevealView(key) {
    if (key === 'split') {
      const sv = state.splitView || {};
      return { panX: sv.panX || 0, panY: sv.panY || 0, zoom: Math.max(0.1, sv.zoom || 0.72) };
    }
    return { panX: state.panX, panY: state.panY, zoom: state.zoom };
  }

  function revealScreenToWorld(key, clientX, clientY) {
    const { viewport } = getRevealSurfaceElements(key);
    const r = viewport && typeof viewport.getBoundingClientRect === 'function' ? viewport.getBoundingClientRect() : { left: 0, top: 0 };
    const v = getRevealView(key);
    return { x: (clientX - r.left - v.panX) / v.zoom, y: (clientY - r.top - v.panY) / v.zoom };
  }

  // Cache de révision visible sous un point (coordonnées monde de la surface)
  function hitTestRevealMask(key, wx, wy) {
    const items = getRevealItems(key);
    const slop = 2 / Math.max(0.1, getRevealView(key).zoom);
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!isRevealReviewMode(it.page.id)) continue;
      const m = findRevealMaskAt(it.page, wx - it.offX, wy - it.offY, slop);
      if (m) return { surface: key, page: it.page, mask: m };
    }
    return null;
  }

  function notebookHasRevealMasks() {
    const pages = state.pagesByNotebook && state.pagesByNotebook.get ? state.pagesByNotebook.get(state.activeNotebookId) : null;
    if (!pages) return false;
    for (let i = 0; i < pages.length; i++) if (pages[i] && pages[i].masks && pages[i].masks.length > 0) return true;
    return false;
  }

  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!m) return null;
    let h = m[1];
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
  }

  function mixRevealColors(bgHex, accentHex, amount) {
    const a = hexToRgb(bgHex);
    const b = hexToRgb(accentHex);
    if (!a || !b) return bgHex || '#ffffff';
    const mix = (x, y) => Math.round(x + (y - x) * amount);
    const toHex = (v) => v.toString(16).padStart(2, '0');
    return `#${toHex(mix(a.r, b.r))}${toHex(mix(a.g, b.g))}${toHex(mix(a.b, b.b))}`;
  }

  // Couleur d'accent : lue une fois puis gardée (getComputedStyle force un recalcul de style à chaque rendu).
  // La signature (thème, accent personnalisé, feuille de thème Détente) change dès que l'accent peut changer.
  var revealAccentCache = { sig: null, value: '#0072ce' };

  function getRevealAccentSignature() {
    const root = typeof document !== 'undefined' ? document.documentElement : null;
    if (!root) return '';
    const attr = (name) => (typeof root.getAttribute === 'function' ? root.getAttribute(name) || '' : '');
    const inline = root.style && typeof root.style.getPropertyValue === 'function' ? root.style.getPropertyValue('--accent-primary') : '';
    const themeStyle = typeof document.getElementById === 'function' ? document.getElementById('detenteThemeStyle') : null;
    return `${attr('data-theme')}|${attr('data-custom-accent')}|${inline}|${themeStyle ? themeStyle.textContent : ''}`;
  }

  function getRevealAccentColor() {
    const sig = getRevealAccentSignature();
    if (revealAccentCache.sig === sig) return revealAccentCache.value;
    let value = REVEAL_FALLBACK_ACCENT;
    try {
      if (typeof getComputedStyle === 'function' && document.documentElement) {
        const v = String(getComputedStyle(document.documentElement).getPropertyValue('--accent-primary') || '').trim();
        if (hexToRgb(v)) value = v;
      }
    } catch (_) {}
    revealAccentCache = { sig, value };
    return value;
  }

  // Couleur opaque d'un cache : papier de la page légèrement teinté d'accent
  function getRevealMaskFill(page, accent) {
    let bg = '#ffffff';
    let dark = false;
    if (page && !page.pdfId && typeof getPaperPalette === 'function') {
      const pal = getPaperPalette(page.paperTone || 'ivory');
      if (pal && pal.bg) { bg = pal.bg; dark = Boolean(pal.isDark); }
    }
    return mixRevealColors(bg, accent, dark ? 0.26 : 0.13);
  }

  function ensureRevealNode(surface, key, layer) {
    let node = surface.nodes.get(key);
    if (node) return node;
    const el = document.createElement('div');
    el.className = 'reveal-mask';
    node = { el, sig: '', grade: null, gradeSig: '', delBtn: null };
    layer.appendChild(el);
    surface.nodes.set(key, node);
    return node;
  }

  function buildRevealDeleteBtn(pageId, maskId) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'reveal-mask-delete';
    btn.setAttribute('title', 'Retirer le cache');
    btn.setAttribute('aria-label', 'Retirer le cache');
    btn.textContent = '✕';
    const swallow = (e) => { if (e && typeof e.stopPropagation === 'function') e.stopPropagation(); };
    btn.addEventListener('pointerdown', swallow);
    btn.addEventListener('click', (e) => {
      swallow(e);
      removeRevealMaskById(pageId, maskId);
    });
    return btn;
  }

  function buildRevealGradeBox(pageId, maskId) {
    const box = document.createElement('div');
    box.className = 'reveal-mask-grade';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Te souviens-tu de la réponse ?');
    const swallow = (e) => { if (e && typeof e.stopPropagation === 'function') e.stopPropagation(); };
    box.addEventListener('pointerdown', swallow);
    [['again', 'À revoir'], ['good', 'Su']].forEach(([kind, label]) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `reveal-grade-btn ${kind}`;
      btn.dataset.revealGrade = kind;
      btn.textContent = label;
      btn.addEventListener('click', (e) => {
        swallow(e);
        gradeRevealMask(pageId, maskId, kind === 'good');
      });
      box.appendChild(btn);
    });
    return box;
  }

  function syncRevealSurface(key) {
    const surface = revealUi.surfaces[key];
    if (!surface || typeof document === 'undefined') return;
    const els = getRevealSurfaceElements(key);
    const layer = els.layer;
    if (!layer) return;
    const hasHint = key === 'split' ? Boolean(state.splitView && state.splitView.open) : true;
    if (!hasHint || (surface.nodes.size === 0 && key === 'primary' && !notebookHasRevealMasks())) {
      if (surface.nodes.size > 0) clearRevealSurfaceNodes(surface);
      if (key === 'primary' && dom.canvasViewport && dom.canvasViewport.classList) dom.canvasViewport.classList.remove('reveal-review-active');
      syncRevealBar(surface, els, []);
      return;
    }
    const items = getRevealItems(key);
    const accent = getRevealAccentColor();
    const view = getRevealView(key);
    if (key === 'split') {
      const t = `translate3d(${view.panX}px, ${view.panY}px, 0) scale(${view.zoom})`;
      if (layer.style && layer.style.transform !== t) layer.style.transform = t;
    }
    if (layer.style && typeof layer.style.setProperty === 'function') {
      layer.style.setProperty('--reveal-inv-zoom', String(Math.round((1 / view.zoom) * 1000) / 1000));
    }
    const activeId = state.activePageId;
    const selected = state.selectedIds && state.selectedIds.masks;
    const alive = new Set();
    let reviewActive = false;
    items.forEach((it) => {
      const page = it.page;
      const st = revealUi.pages.get(page.id);
      const review = Boolean(st && st.mode === 'review');
      if (review && getRevealMasks(page).length > 0) reviewActive = true;
      const fill = getRevealMaskFill(page, accent);
      getRevealMasks(page).forEach((m) => {
        if (!m || !isValidRevealRect(m.rect)) return;
        const nodeKey = `${page.id}:${m.id}`;
        alive.add(nodeKey);
        const node = ensureRevealNode(surface, nodeKey, layer);
        const hidden = review && !st.revealed.has(m.id);
        const isSel = key === 'primary' && page.id === activeId && Boolean(selected && selected.has(m.id));
        const gradeable = review && !hidden && st.gradeable.has(m.id);
        const left = Math.round((it.offX + m.rect.minX) * 100) / 100;
        const top = Math.round((it.offY + m.rect.minY) * 100) / 100;
        const w = Math.round((m.rect.maxX - m.rect.minX) * 100) / 100;
        const h = Math.round((m.rect.maxY - m.rect.minY) * 100) / 100;
        const visual = review ? (hidden ? 'hidden' : 'revealed') : 'edit';
        const ro = state.readOnlyMode ? 1 : 0;
        const sig = `${left}|${top}|${w}|${h}|${m.angle || 0}|${visual}|${isSel ? 1 : 0}|${m.label || ''}|${fill}|${ro}`;
        if (node.sig !== sig) {
          node.sig = sig;
          const el = node.el;
          el.className = `reveal-mask is-${visual}${isSel ? ' selected' : ''}`;
          el.dataset.maskId = m.id;
          el.dataset.pageId = page.id;
          el.style.left = `${left}px`;
          el.style.top = `${top}px`;
          el.style.width = `${w}px`;
          el.style.height = `${h}px`;
          applyCardRotation(el, m.angle);
          el.style.background = visual === 'hidden' ? fill : '';
          el.textContent = visual === 'hidden' && m.label ? m.label : '';
          node.grade = null;
          node.gradeSig = '';
          node.delBtn = null;
        }
        // Bouton ✕ direct pour retirer le cache en mode Édition
        const showDel = key === 'primary' && visual === 'edit' && !state.readOnlyMode;
        if (showDel && !node.delBtn) {
          node.delBtn = buildRevealDeleteBtn(page.id, m.id);
          node.el.appendChild(node.delBtn);
        } else if (!showDel && node.delBtn) {
          if (typeof node.delBtn.remove === 'function') node.delBtn.remove();
          node.delBtn = null;
        }
        // Boutons « À revoir » / « Su » sous le cache qui vient d'être révélé
        if (gradeable && !node.grade) {
          node.grade = buildRevealGradeBox(page.id, m.id);
          node.el.appendChild(node.grade);
        } else if (!gradeable && node.grade) {
          if (typeof node.grade.remove === 'function') node.grade.remove();
          node.grade = null;
        }
      });
    });
    surface.nodes.forEach((node, nodeKey) => {
      if (alive.has(nodeKey)) return;
      if (node.el && typeof node.el.remove === 'function') node.el.remove();
      surface.nodes.delete(nodeKey);
    });
    if (key === 'primary' && dom.canvasViewport && dom.canvasViewport.classList) {
      dom.canvasViewport.classList.toggle('reveal-review-active', reviewActive);
    }
    syncRevealBar(surface, els, items);
  }

  function clearRevealSurfaceNodes(surface) {
    surface.nodes.forEach((node) => { if (node.el && typeof node.el.remove === 'function') node.el.remove(); });
    surface.nodes.clear();
  }

  // Synchronise les deux surfaces (ou une seule)
  function syncRevealMasksLayer(only = null) {
    if (typeof document === 'undefined' || !revealUi) return;
    if (!only || only === 'primary') syncRevealSurface('primary');
    if (!only || only === 'split') syncRevealSurface('split');
  }

  // ---------------------------------------------------------------------------
  // Barre « Édition / Révision » (visible seulement si la page a des caches)
  // ---------------------------------------------------------------------------

  function ensureRevealBar(surface, els) {
    if (surface.bar || !els.barHost || typeof document === 'undefined') return surface.bar;
    const bar = document.createElement('div');
    bar.className = `reveal-bar hidden${surface.key === 'split' ? ' reveal-bar-split' : ''}`;
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Caches de révision');
    bar.innerHTML =
      '<button type="button" class="reveal-bar-btn reveal-bar-mode" data-reveal-act="toggle-mode" aria-pressed="false"></button>' +
      '<span class="reveal-bar-review hidden">' +
      '<button type="button" class="reveal-bar-btn" data-reveal-act="hide-all">Tout masquer</button>' +
      '<button type="button" class="reveal-bar-btn" data-reveal-act="reveal-all">Tout révéler</button>' +
      '<span class="reveal-bar-count" aria-live="polite"></span>' +
      '</span>';
    const swallow = (e) => { if (e && typeof e.stopPropagation === 'function') e.stopPropagation(); };
    bar.addEventListener('pointerdown', swallow);
    bar.addEventListener('click', (e) => {
      swallow(e);
      const btn = e && e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-reveal-act]') : null;
      const act = btn && btn.dataset ? btn.dataset.revealAct : null;
      runRevealBarAction(surface.key, act);
    });
    els.barHost.appendChild(bar);
    surface.bar = bar;
    return bar;
  }

  function runRevealBarAction(key, act) {
    const pages = getRevealPagesForSurface(key);
    const ids = pages.map((p) => p.id);
    if (act === 'toggle-mode') {
      const anyReview = pages.some((p) => getRevealMasks(p).length > 0 && isRevealReviewMode(p.id));
      setRevealModeForPages(pages, anyReview ? 'edit' : 'review');
    } else if (act === 'reveal-all') {
      setAllRevealMasks(ids, true);
    } else if (act === 'hide-all') {
      setAllRevealMasks(ids, false);
    }
  }

  function syncRevealBar(surface, els, items) {
    const bar = ensureRevealBar(surface, els);
    if (!bar) return;
    let total = 0;
    let revealed = 0;
    let review = false;
    (items || []).forEach((it) => {
      const n = getRevealMasks(it.page).length;
      total += n;
      const st = revealUi.pages.get(it.page.id);
      if (n > 0 && st && st.mode === 'review') {
        review = true;
        revealed += getRevealMasks(it.page).filter((m) => st.revealed.has(m.id)).length;
      }
    });
    const sig = `${total}|${review ? 1 : 0}|${revealed}`;
    if (sig === surface.barSig) return;
    surface.barSig = sig;
    if (bar.classList) bar.classList.toggle('hidden', total === 0);
    const modeBtn = typeof bar.querySelector === 'function' ? bar.querySelector('.reveal-bar-mode') : null;
    if (modeBtn && modeBtn.setAttribute) {
      modeBtn.setAttribute('aria-pressed', review ? 'true' : 'false');
      const label = review ? 'Revenir en mode Édition' : 'Passer en mode Révision (masquer les réponses)';
      modeBtn.setAttribute('title', review ? 'Mode Édition' : 'Mode Révision');
      modeBtn.setAttribute('aria-label', label);
      modeBtn.innerHTML = `${review ? REVEAL_ICON_EYE_OFF : REVEAL_ICON_EYE}<span>${review ? 'Révision' : 'Édition'}</span>`;
    }
    const reviewGroup = typeof bar.querySelector === 'function' ? bar.querySelector('.reveal-bar-review') : null;
    if (reviewGroup && reviewGroup.classList) reviewGroup.classList.toggle('hidden', !review);
    const count = typeof bar.querySelector === 'function' ? bar.querySelector('.reveal-bar-count') : null;
    if (count) count.textContent = `${revealed}/${total}`;
  }

  // ---------------------------------------------------------------------------
  // Entrées utilisateur : appui sur un cache en Révision
  // ---------------------------------------------------------------------------

  function revealPointerTargetAllowed(e, key) {
    const t = e && e.target;
    if (!t) return true;
    if (typeof t.closest === 'function' && t.closest('.reveal-mask-grade, .reveal-mask-delete, .reveal-bar')) return false;
    if (key === 'split') {
      const vp = document.getElementById('splitViewport');
      const canvas = document.getElementById('splitCanvas');
      return t === vp || t === canvas;
    }
    return t === dom.inkCanvas || t === dom.activeInkCanvas || t === dom.pdfBgCanvas || t === dom.canvasViewport;
  }

  function onRevealSurfacePointerDown(e, key) {
    if (!e) return;
    // Un second doigt (pincement) annule l'appui en cours
    if (revealUi.tap && e.pointerId !== revealUi.tap.pointerId && e.pointerType === 'touch') {
      revealUi.tap = null;
      return;
    }
    if (e.pointerType === 'mouse' && e.button !== 0) { revealUi.tap = null; return; }
    if (!revealPointerTargetAllowed(e, key)) return;
    if (e.pointerType === 'touch') {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (state.isDrawing || now - (state.lastPenSeenTime || 0) < REVEAL_PALM_GUARD_MS) { revealUi.tap = null; return; }
    }
    const w = revealScreenToWorld(key, e.clientX, e.clientY);
    const hit = hitTestRevealMask(key, w.x, w.y);
    if (!hit) { revealUi.tap = null; return; }
    revealUi.tap = {
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      startX: e.clientX,
      startY: e.clientY,
      at: typeof performance !== 'undefined' ? performance.now() : Date.now(),
      moved: false,
      pageId: hit.page.id,
      maskId: hit.mask.id
    };
    // Stylet ou souris : l'appui ne doit ni tracer, ni déplacer la vue du volet secondaire
    const wantsPan = state.tool === 'pan' || state.isSpacePressed || state.readOnlyMode;
    if (key === 'split' && !wantsPan && (e.pointerType === 'pen' || e.pointerType === 'mouse')) {
      if (e.cancelable && typeof e.preventDefault === 'function') e.preventDefault();
      if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
      else if (typeof e.stopPropagation === 'function') e.stopPropagation();
    }
  }

  function onRevealWindowPointerMove(e) {
    const tap = revealUi.tap;
    if (!tap || e.pointerId !== tap.pointerId || tap.moved) return;
    if (Math.hypot(e.clientX - tap.startX, e.clientY - tap.startY) > REVEAL_TAP_MAX_MOVE_PX) tap.moved = true;
  }

  function onRevealWindowPointerUp(e) {
    if (revealUi.blockedPointerId === e.pointerId) { revealUi.blockedPointerId = null; revealUi.blockedEvent = null; }
    const tap = revealUi.tap;
    if (!tap || e.pointerId !== tap.pointerId) return;
    revealUi.tap = null;
    if (e.type === 'pointercancel' || tap.moved) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - tap.at > REVEAL_TAP_MAX_MS) return;
    if (Math.hypot(e.clientX - tap.startX, e.clientY - tap.startY) > REVEAL_TAP_MAX_MOVE_PX) return;
    toggleRevealMask(tap.pageId, tap.maskId, { fromTap: true });
  }

  // Appelé par handlePointerDown (vue principale) : en Révision, aucun tracé ne démarre sur un cache.
  function revealMasksShouldBlockPointerDown(e, page, worldPt) {
    if (!e || !revealUi) return false;
    if (revealUi.blockedPointerId != null) {
      // Même événement distribué deux fois : toujours bloqué. Nouvel appui : un pointerup perdu ne doit pas
      // bloquer ce geste (l'identifiant d'un pointeur souris est réutilisé à chaque appui).
      if (e === revealUi.blockedEvent) return true;
      revealUi.blockedPointerId = null;
      revealUi.blockedEvent = null;
    }
    if (!page || !worldPt || !notebookHasRevealMasks()) return false;
    const hit = hitTestRevealMask('primary', worldPt.x, worldPt.y);
    if (!hit) return false;
    revealUi.blockedPointerId = e.pointerId;
    revealUi.blockedEvent = e;
    if (!revealUi.tap || revealUi.tap.pointerId !== e.pointerId) {
      revealUi.tap = {
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        startX: e.clientX,
        startY: e.clientY,
        at: typeof performance !== 'undefined' ? performance.now() : Date.now(),
        moved: false,
        pageId: hit.page.id,
        maskId: hit.mask.id
      };
    }
    return true;
  }

  function initRevealMasks() {
    if (typeof document === 'undefined') return;
    const on = (id, fn) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('click', (e) => { if (e && typeof e.stopPropagation === 'function') e.stopPropagation(); fn(e); });
    };
    on('btnGnLassoMask', () => createRevealMaskFromLassoSelection());
    on('btnQuickMaskLasso', () => createRevealMaskFromLassoSelection());
    on('btnGnLassoMaskRemove', () => removeSelectedRevealMasks());
    on('btnQuickMaskRemoveLasso', () => removeSelectedRevealMasks());

    const primaryViewport = dom.canvasViewport;
    if (primaryViewport) primaryViewport.addEventListener('pointerdown', (e) => onRevealSurfacePointerDown(e, 'primary'), true);
    const splitViewport = document.getElementById('splitViewport');
    if (splitViewport) splitViewport.addEventListener('pointerdown', (e) => onRevealSurfacePointerDown(e, 'split'), true);
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pointermove', onRevealWindowPointerMove, true);
      window.addEventListener('pointerup', onRevealWindowPointerUp, true);
      window.addEventListener('pointercancel', onRevealWindowPointerUp, true);
    }
    // La barre se place sous l'en-tête flottant (barre d'outils + onglets), comme les boutons d'écriture
    const header = typeof document.querySelector === 'function' ? document.querySelector('.floating-header') : null;
    if (header && typeof ResizeObserver !== 'undefined' && document.documentElement && document.documentElement.style && typeof document.documentElement.style.setProperty === 'function') {
      new ResizeObserver(() => {
        document.documentElement.style.setProperty('--reveal-header-height', `${header.offsetHeight}px`);
      }).observe(header);
    }
    syncRevealMasksLassoUi();
  }

  initRevealMasks();

  if (typeof window !== 'undefined' && window.__plumeStudioApi) {
    Object.assign(window.__plumeStudioApi, {
      buildRevealMaskRect,
      computeSelectedContentBounds,
      findRevealMaskAt,
      createRevealMaskFromBounds,
      createRevealMaskFromLassoSelection,
      removeRevealMaskById,
      removeSelectedRevealMasks,
      isPointOnRevealMaskBorder,
      sanitizePageMasks,
      revealMasksShouldBlockPointerDown,
      measureRevealTextCard,
      measureRevealImageCard,
      getRevealAccentColor,
      setRevealMode,
      toggleRevealMode,
      isRevealReviewMode,
      isRevealMaskHidden,
      revealAllMasks,
      hideAllMasks,
      toggleRevealMask,
      gradeRevealMask,
      getRevealPageState,
      hitTestRevealMask,
      handleLassoPointerDown,
      handleLassoPointerMove,
      syncRevealMasksLayer,
      revealUi
    });
  }
