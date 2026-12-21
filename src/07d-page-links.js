  // ============================================================================
  // 11E. LIENS ENTRE PAGES ET ENTRE CAHIERS (zone liée depuis une sélection au Lasso)
  // ============================================================================
  //
  // Un lien est stocké dans la page : { id, rect: { x, y, w, h } (coordonnées monde), target: { notebookId, pageId } }.
  // Il est affiché par une couche DOM (#worldLinksLayer, sans événement de pointeur) : le cache bitmap statique
  // de #inkCanvas n'est jamais invalidé par un lien. L'activation passe par un appui bref (clic, doigt) détecté
  // dans les gestionnaires de pointeur ; le stylet en mode stylo n'est jamais détourné de l'écriture.

  const PAGE_LINK_TAP_MAX_MS = 700;
  const PAGE_LINK_TAP_MAX_TRAVEL_PX = 8;
  const PAGE_LINK_RECT_TOLERANCE = 2;
  const PAGE_LINK_ICON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg>';

  let pageLinkTapCandidate = null;
  let selectedPageLink = null;
  let pageLinkDraft = null;
  const pageLinkElementById = new Map();

  function getPageLinks(page) {
    return page && Array.isArray(page.links) ? page.links : [];
  }

  function sanitizePageLinks(rawLinks) {
    if (!Array.isArray(rawLinks)) return [];
    const out = [];
    for (const lk of rawLinks) {
      if (!lk || !lk.rect || !lk.target || !lk.target.notebookId || !lk.target.pageId) continue;
      const { x, y, w, h } = lk.rect;
      if (![x, y, w, h].every(Number.isFinite)) continue;
      out.push({
        id: lk.id || createUid('lnk'),
        rect: { x, y, w: Math.max(4, w), h: Math.max(4, h) },
        target: { notebookId: lk.target.notebookId, pageId: lk.target.pageId }
      });
    }
    return out;
  }

  /** Liens dont la zone est entièrement contenue dans la sélection Lasso courante (ils suivent la sélection). */
  function getPageLinksCoveredBySelection(page = getActivePage()) {
    const b = state.selectionBounds;
    if (!page || !b || !hasAnyLassoSelection()) return [];
    const tol = PAGE_LINK_RECT_TOLERANCE;
    return getPageLinks(page).filter((lk) => {
      const r = lk.rect;
      return r.x >= b.minX - tol && r.y >= b.minY - tol && r.x + r.w <= b.maxX + tol && r.y + r.h <= b.maxY + tol;
    });
  }

  function isSameLinkRect(a, b) {
    const tol = PAGE_LINK_RECT_TOLERANCE;
    return Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol && Math.abs(a.w - b.w) <= tol && Math.abs(a.h - b.h) <= tol;
  }

  /** Pages hôtes visibles : la page active seule, ou toute la pile en format feuille empilée (A4, PDF). */
  function getPageLinkHosts(activePage = getActivePage()) {
    if (!activePage) return [];
    const stack = typeof getBoundedStackInfo === 'function' ? getBoundedStackInfo(activePage) : null;
    if (stack && stack.items.length > 1) {
      return stack.items.map((it) => ({ page: it.page, relX: it.relX, relY: it.relY }));
    }
    return [{ page: activePage, relX: 0, relY: 0 }];
  }

  function findPageLinkAtWorldPoint(wx, wy, activePage = getActivePage()) {
    const hosts = getPageLinkHosts(activePage);
    for (const host of hosts) {
      const links = getPageLinks(host.page);
      for (let i = links.length - 1; i >= 0; i--) {
        const r = links[i].rect;
        const lx = wx - host.relX;
        const ly = wy - host.relY;
        if (lx >= r.x && lx <= r.x + r.w && ly >= r.y && ly <= r.y + r.h) {
          return { link: links[i], page: host.page };
        }
      }
    }
    return null;
  }

  function resolvePageLinkTarget(link) {
    const target = link && link.target;
    if (!target) return { status: 'invalid' };
    const nb = (state.notebooks || []).find((n) => n.id === target.notebookId && !n.trashedAt);
    if (!nb) return { status: 'missing-notebook' };
    const pages = (state.pagesByNotebook.get(nb.id) || []).filter((p) => !p.trashedAt);
    const idx = pages.findIndex((p) => p.id === target.pageId);
    if (idx < 0) return { status: 'missing-page', notebook: nb };
    return { status: 'ok', notebook: nb, page: pages[idx], pageNumber: idx + 1 };
  }

  function describePageLinkTarget(link) {
    const res = resolvePageLinkTarget(link);
    if (res.status !== 'ok') return 'Cible supprimée';
    const sameNb = res.notebook.id === state.activeNotebookId;
    return sameNb ? `Page ${res.pageNumber}` : `${res.notebook.title || 'Cahier'} — page ${res.pageNumber}`;
  }

  // ---------------------------------------------------------------------------
  // Création / retrait
  // ---------------------------------------------------------------------------
  function createPageLinkOnPage(page, bounds, target) {
    if (!page || !bounds || !target || !target.notebookId || !target.pageId) return null;
    if (target.notebookId === state.activeNotebookId && target.pageId === page.id) {
      showToast('Choisissez une autre page que celle-ci');
      return null;
    }
    const rect = {
      x: Math.round(bounds.minX * 100) / 100,
      y: Math.round(bounds.minY * 100) / 100,
      w: Math.max(8, Math.round((bounds.maxX - bounds.minX) * 100) / 100),
      h: Math.max(8, Math.round((bounds.maxY - bounds.minY) * 100) / 100)
    };
    if (!Array.isArray(page.links)) page.links = [];
    pushHistorySnapshot(page);
    let link = page.links.find((lk) => isSameLinkRect(lk.rect, rect));
    if (link) {
      link.target = { notebookId: target.notebookId, pageId: target.pageId };
    } else {
      link = { id: createUid('lnk'), rect, target: { notebookId: target.notebookId, pageId: target.pageId } };
      page.links.push(link);
    }
    renderPageLinksOverlay();
    if (typeof syncGnLassoSubBarUi === 'function') syncGnLassoSubBarUi();
    updateLassoFloatingBarPosition();
    scheduleSaveActivePage(page);
    return link;
  }

  function removePageLinksInLassoSelection() {
    if (state.readOnlyMode) return 0;
    const page = selectedPageLink?.page || getActivePage();
    const covered = selectedPageLink
      ? getPageLinks(page).filter((link) => link.id === selectedPageLink.link.id)
      : getPageLinksCoveredBySelection(page);
    selectedPageLink = null;
    if (!page || covered.length === 0) {
      showToast('Aucun lien dans la sélection');
      return 0;
    }
    pushHistorySnapshot(page);
    const ids = new Set(covered.map((lk) => lk.id));
    page.links = getPageLinks(page).filter((lk) => !ids.has(lk.id));
    renderPageLinksOverlay();
    if (typeof syncGnLassoSubBarUi === 'function') syncGnLassoSubBarUi();
    updateLassoFloatingBarPosition();
    scheduleSaveActivePage(page);
    showToast(covered.length > 1 ? 'Liens retirés' : 'Lien retiré');
    return covered.length;
  }

  // ---------------------------------------------------------------------------
  // Sélecteur cahier -> page (réutilise le sélecteur de cahiers/dossiers de la vue divisée)
  // ---------------------------------------------------------------------------
  function openPageLinkPicker(anchorId = 'btnGnLassoLink') {
    const page = getActivePage();
    if (!page || !state.selectionBounds || !hasAnyLassoSelection()) {
      showToast('Sélectionnez d\'abord une zone au Lasso');
      return false;
    }
    pageLinkDraft = { pageId: page.id, bounds: { ...state.selectionBounds } };
    state.splitView.pickerAnchorId = anchorId;
    state.splitView.linkPickNotebookId = null;
    openSplitNotebookPopover('link');
    return true;
  }

  function commitPageLinkFromPicker(notebookId, pageId) {
    const draft = pageLinkDraft;
    pageLinkDraft = null;
    const page = getActivePage();
    if (!draft || !page || page.id !== draft.pageId) {
      showToast('La sélection a changé : recommencez');
      return null;
    }
    const link = createPageLinkOnPage(page, draft.bounds, { notebookId, pageId });
    if (link) showToast('Lien créé');
    return link;
  }

  function cancelPageLinkPicker() {
    pageLinkDraft = null;
  }

  // ---------------------------------------------------------------------------
  // Activation (appui bref) et navigation
  // ---------------------------------------------------------------------------
  function activatePageLink(link, sourcePage = getActivePage()) {
    if (!link) return false;
    const res = resolvePageLinkTarget(link);
    if (res.status !== 'ok') {
      showToast(res.status === 'missing-notebook'
        ? 'Le cahier lié n’existe plus'
        : (res.status === 'missing-page' ? 'La page liée n’existe plus' : 'Lien invalide'));
      return false;
    }
    if (res.notebook.id === state.activeNotebookId && sourcePage && res.page.id === sourcePage.id) {
      showToast('Ce lien pointe vers la page actuelle');
      return true;
    }
    if (sourcePage) {
      const srcPages = getActiveNotebookPages();
      const srcIdx = srcPages.findIndex((p) => p.id === sourcePage.id);
      const srcNb = getActiveNotebook();
      pdfNavHistoryStack.push({
        notebookId: state.activeNotebookId,
        notebookTitle: (srcNb && srcNb.title) || 'Cahier',
        pageId: sourcePage.id,
        pageNumber: sourcePage.pdfPageNumber || (srcIdx >= 0 ? srcIdx + 1 : 1)
      });
      if (pdfNavHistoryStack.length > 20) pdfNavHistoryStack.shift();
    }
    if (res.notebook.id !== state.activeNotebookId) {
      openNotebookInTab(res.notebook.id, true, res.page.id);
    } else {
      selectPage(res.page.id);
    }
    updatePdfLinkBackPillUi();
    return true;
  }

  function isPageLinkTapEligible(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return false;
    if (e.pointerType === 'pen' && (e.buttons & ~1) !== 0) return false;
    if (state.temporaryLassoOverride || state.temporaryEraserOverride || state.colorWheelOpen) return false;
    if (state.readOnlyMode) return true;
    if (state.tool === 'lasso') return !hasAnyLassoSelection();
    // Un doigt déplace toujours la page : un appui bref sur la zone liée l'ouvre
    if (e.pointerType === 'touch') return true;
    const tool = state.tool;
    if (e.pointerType === 'mouse') {
      // Avec un outil d'écriture, la souris écrit : pas d'ouverture (évite de perdre Rétablir et la sélection)
      return tool === 'pan';
    }
    // Stylet : l'écriture reste prioritaire, seul l'outil Main (ou le mode lecture seule) ouvre un lien
    return e.pointerType === 'pen' && tool === 'pan';
  }

  /** Appelé à l'appui : mémorise un lien potentiellement touché, sans rien modifier du geste en cours. */
  function beginPageLinkTap(e) {
    pageLinkTapCandidate = null;
    const page = getActivePage();
    if (!page || !isPageLinkTapEligible(e)) return;
    const hasAnyLink = getPageLinkHosts(page).some((h) => getPageLinks(h.page).length > 0);
    if (!hasAnyLink) return;
    const pt = screenToWorld(e.clientX, e.clientY);
    const hit = findPageLinkAtWorldPoint(pt.x, pt.y, page);
    if (!hit) return;
    pageLinkTapCandidate = {
      pointerId: e.pointerId,
      linkId: hit.link.id,
      pageId: hit.page.id,
      x: e.clientX,
      y: e.clientY,
      t: (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()
    };
  }

  function cancelPageLinkTap() {
    pageLinkTapCandidate = null;
  }

  /**
   * Appelé au relâchement : si c'était un appui bref immobile sur un lien, annule le geste commencé
   * (déplacement de page, point d'encre, lasso) et ouvre la cible. Renvoie true si le lien a été activé.
   */
  function finishPageLinkTap(e) {
    const cand = pageLinkTapCandidate;
    if (!cand) return false;
    if (e.pointerId !== undefined && e.pointerId !== cand.pointerId) return false;
    pageLinkTapCandidate = null;
    if (e.type === 'pointercancel' || state.isPinching) return false;
    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const travel = Math.hypot((e.clientX ?? cand.x) - cand.x, (e.clientY ?? cand.y) - cand.y);
    if (travel > PAGE_LINK_TAP_MAX_TRAVEL_PX || now - cand.t > PAGE_LINK_TAP_MAX_MS) return false;

    const page = getActivePage();
    const downPt = screenToWorld(cand.x, cand.y);
    const hit = page ? findPageLinkAtWorldPoint(downPt.x, downPt.y, page) : null;
    if (!hit || hit.page.id !== cand.pageId || hit.link.id !== cand.linkId) return false;

    // Défait ce que l'appui avait déjà commencé (le lien prend le pas sur un simple point d'encre)
    if (state.isPanning && state.panStartOffset) {
      state.panX = state.panStartOffset.x;
      state.panY = state.panStartOffset.y;
      syncWorldLayerTransform();
      if (dom.canvasViewport) dom.canvasViewport.classList.remove('panning');
    }
    cleanupTransientInteractionState(false);
    clearActiveCanvas();
    setCanvasInteractingClass(false);
    requestRender();
    if (state.tool === 'lasso' && !state.readOnlyMode) {
      clearLassoSelection();
      selectedPageLink = hit;
      updateLassoFloatingBarPosition();
      return true;
    }
    return activatePageLink(hit.link, hit.page);
  }

  function getSelectedPageLinkBounds() {
    if (!selectedPageLink) return null;
    const { page, link } = selectedPageLink;
    const host = getPageLinkHosts().find((item) => item.page === page);
    if (!host || state.readOnlyMode || !getPageLinks(page).includes(link)) {
      selectedPageLink = null;
      return null;
    }
    const minX = link.rect.x + host.relX;
    const minY = link.rect.y + host.relY;
    return { minX, minY, maxX: minX + link.rect.w, maxY: minY + link.rect.h };
  }

  // ---------------------------------------------------------------------------
  // Affichage (couche DOM, hors cache statique)
  // ---------------------------------------------------------------------------
  function applyPageLinkElementRect(el, link, host) {
    el.style.left = `${(link.rect.x + host.relX)}px`;
    el.style.top = `${(link.rect.y + host.relY)}px`;
    el.style.width = `${link.rect.w}px`;
    el.style.height = `${link.rect.h}px`;
  }

  function renderPageLinksOverlay() {
    const layer = dom.worldLinksLayer;
    if (!layer) return;
    layer.innerHTML = '';
    pageLinkElementById.clear();
    const page = getActivePage();
    if (!page) return;
    const hosts = getPageLinkHosts(page);
    for (const host of hosts) {
      for (const link of getPageLinks(host.page)) {
        const el = document.createElement('div');
        const broken = resolvePageLinkTarget(link).status !== 'ok';
        el.className = `world-page-link${broken ? ' broken' : ''}`;
        el.dataset.linkId = link.id;
        applyPageLinkElementRect(el, link, host);
        el.innerHTML = `<span class="world-page-link-ico">${PAGE_LINK_ICON_SVG}</span>`;
        layer.appendChild(el);
        pageLinkElementById.set(link.id, { el, host });
      }
    }
    syncWorldLayerTransform();
  }

  /** Repositionne sans reconstruire (déplacement ou redimensionnement Lasso en direct). */
  function updatePageLinkOverlayRects(page = getActivePage()) {
    if (!page || pageLinkElementById.size === 0) return;
    for (const link of getPageLinks(page)) {
      const rec = pageLinkElementById.get(link.id);
      if (rec) applyPageLinkElementRect(rec.el, link, rec.host);
    }
  }

  // ---------------------------------------------------------------------------
  // Suivi de la sélection : déplacement, redimensionnement, duplication, suppression
  // ---------------------------------------------------------------------------
  function beginLassoPageLinkTransform(page) {
    state.lassoLinkIds = new Set(getPageLinksCoveredBySelection(page).map((lk) => lk.id));
  }

  function endLassoPageLinkTransform() {
    state.lassoLinkIds = null;
  }

  function movePageLinksFromSnapshot(page, snapshot, dx, dy) {
    if (!state.lassoLinkIds || state.lassoLinkIds.size === 0 || !snapshot || !Array.isArray(snapshot.links)) return;
    getPageLinks(page).forEach((lk, idx) => {
      const orig = snapshot.links[idx];
      if (state.lassoLinkIds.has(lk.id) && orig) {
        lk.rect = { x: orig.rect.x + dx, y: orig.rect.y + dy, w: orig.rect.w, h: orig.rect.h };
      }
    });
    updatePageLinkOverlayRects(page);
  }

  function rotatePageLinksFromSnapshot(page, snapshot, rotatePoint) {
    if (!state.lassoLinkIds || state.lassoLinkIds.size === 0 || !snapshot || !Array.isArray(snapshot.links)) return;
    getPageLinks(page).forEach((lk, idx) => {
      const orig = snapshot.links[idx];
      if (state.lassoLinkIds.has(lk.id) && orig) {
        // La zone liée reste un rectangle droit : son centre suit la rotation
        const c = rotatePoint({ x: orig.rect.x + orig.rect.w / 2, y: orig.rect.y + orig.rect.h / 2 });
        lk.rect = { x: c.x - orig.rect.w / 2, y: c.y - orig.rect.h / 2, w: orig.rect.w, h: orig.rect.h };
      }
    });
    updatePageLinkOverlayRects(page);
  }

  function scalePageLinksFromSnapshot(page, snapshot, ox, oy, sx, sy) {
    if (!state.lassoLinkIds || state.lassoLinkIds.size === 0 || !snapshot || !Array.isArray(snapshot.links)) return;
    getPageLinks(page).forEach((lk, idx) => {
      const orig = snapshot.links[idx];
      if (state.lassoLinkIds.has(lk.id) && orig) {
        // Le cadre de sélection ajoute une marge fixe de 10 px autour du contenu : seule la zone intérieure est mise à l'échelle
        const m = (orig.rect.w > 24 && orig.rect.h > 24) ? 10 : 0;
        const ix = orig.rect.x + m;
        const iy = orig.rect.y + m;
        lk.rect = {
          x: ox + (ix - ox) * sx - m,
          y: oy + (iy - oy) * sy - m,
          w: Math.max(8, (orig.rect.w - 2 * m) * sx + 2 * m),
          h: Math.max(8, (orig.rect.h - 2 * m) * sy + 2 * m)
        };
      }
    });
    updatePageLinkOverlayRects(page);
  }

  /** Copie les liens de la sélection avec un décalage (duplication Lasso). Appelé avant que la sélection ne change. */
  function duplicatePageLinksOfSelection(page, offset) {
    const covered = getPageLinksCoveredBySelection(page);
    if (covered.length === 0) return 0;
    if (!Array.isArray(page.links)) page.links = [];
    covered.forEach((lk) => {
      page.links.push({
        id: createUid('lnk'),
        rect: { x: lk.rect.x + offset, y: lk.rect.y + offset, w: lk.rect.w, h: lk.rect.h },
        target: { ...lk.target }
      });
    });
    return covered.length;
  }

  function removePageLinksOfSelectionSilently(page) {
    const covered = getPageLinksCoveredBySelection(page);
    if (covered.length === 0) return 0;
    const ids = new Set(covered.map((lk) => lk.id));
    page.links = getPageLinks(page).filter((lk) => !ids.has(lk.id));
    return covered.length;
  }

  /** À la duplication d'un cahier : les liens vers ses propres pages pointent vers les pages de la copie. */
  function remapPageLinksForNotebookCopy(links, srcNotebookId, copyNotebookId, pageIdMap) {
    return sanitizePageLinks(links).map((lk) => {
      if (lk.target.notebookId === srcNotebookId && pageIdMap.has(lk.target.pageId)) {
        return { ...lk, id: createUid('lnk'), target: { notebookId: copyNotebookId, pageId: pageIdMap.get(lk.target.pageId) } };
      }
      return { ...lk, id: createUid('lnk') };
    });
  }
