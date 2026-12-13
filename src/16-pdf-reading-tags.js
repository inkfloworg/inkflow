  // ============================================================================
  // 16. MODE SOMBRE INTELLIGENT PDF & ÉTIQUETTES (TAGS) DE PAGES
  // ============================================================================

  const PDF_READING_FILTER_STORAGE_KEY = 'inkflow_pdf_reading_filter';
  const PDF_READING_FILTERS = ['none', 'dark', 'sepia'];
  const PDF_READING_FILTER_LABELS = {
    none: 'Normal',
    dark: 'Nuit (inversé)',
    sepia: 'Sépia chaud'
  };

  function getPdfReadingFilter() {
    if (state.pdfReadingFilter && PDF_READING_FILTERS.includes(state.pdfReadingFilter)) {
      return state.pdfReadingFilter;
    }
    try {
      const saved = localStorage.getItem(PDF_READING_FILTER_STORAGE_KEY);
      if (saved && PDF_READING_FILTERS.includes(saved)) {
        state.pdfReadingFilter = saved;
        return saved;
      }
    } catch (_) {}
    state.pdfReadingFilter = 'none';
    return 'none';
  }

  function syncPdfReadingFilterToViewports() {
    const mode = getPdfReadingFilter();
    const activePage = typeof getActivePage === 'function' ? getActivePage() : null;
    const isPdf = Boolean(activePage && activePage.pdfId);
    const vp = dom.canvasViewport || document.getElementById('canvasViewport');
    if (vp) {
      vp.classList.toggle('pdf-filter-dark', isPdf && mode === 'dark');
      vp.classList.toggle('pdf-filter-sepia', isPdf && mode === 'sepia');
    }
    const splitVp = document.getElementById('splitCanvasViewport');
    if (splitVp && state.splitView && state.splitView.open) {
      const splitPages = typeof getSplitNotebookPages === 'function' ? getSplitNotebookPages() : [];
      const splitHasPdf = splitPages.some((p) => p && p.pdfId);
      splitVp.classList.toggle('pdf-filter-dark', splitHasPdf && mode === 'dark');
      splitVp.classList.toggle('pdf-filter-sepia', splitHasPdf && mode === 'sepia');
    }
    const pills = document.querySelectorAll('#pdfReadingFilterPills [data-pdf-filter]');
    pills.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.pdfFilter === mode);
    });
  }

  function setPdfReadingFilter(mode, { silent = false } = {}) {
    const next = PDF_READING_FILTERS.includes(mode) ? mode : 'none';
    state.pdfReadingFilter = next;
    try { localStorage.setItem(PDF_READING_FILTER_STORAGE_KEY, next); } catch (_) {}
    syncPdfReadingFilterToViewports();
    if (!silent && typeof showToast === 'function') {
      showToast(`Lecture PDF : ${PDF_READING_FILTER_LABELS[next]}`);
    }
    return next;
  }

  function cyclePdfReadingFilter() {
    const cur = getPdfReadingFilter();
    const idx = PDF_READING_FILTERS.indexOf(cur);
    const next = PDF_READING_FILTERS[(idx + 1) % PDF_READING_FILTERS.length];
    return setPdfReadingFilter(next);
  }

  // ---- Étiquettes (tags) de pages ----
  const MAX_PAGE_TAGS = 8;

  function normalizePageTag(raw) {
    return String(raw || '')
      .trim()
      .replace(/^#+/, '')
      .replace(/\s+/g, '-')
      .slice(0, 28)
      .toLowerCase();
  }

  function normalizePageTagsList(tags) {
    if (!Array.isArray(tags)) return [];
    const seen = new Set();
    const out = [];
    for (const raw of tags) {
      const t = normalizePageTag(raw);
      if (t && !seen.has(t)) {
        seen.add(t);
        out.push(t);
        if (out.length >= MAX_PAGE_TAGS) break;
      }
    }
    return out;
  }

  function getAllWorkspacePages() {
    const out = [];
    if (state.pagesByNotebook && typeof state.pagesByNotebook.values === 'function') {
      for (const list of state.pagesByNotebook.values()) {
        if (Array.isArray(list)) {
          for (const p of list) {
            if (p) out.push(p);
          }
        }
      }
    }
    return out;
  }

  function findWorkspacePageById(pageId) {
    if (!pageId) return null;
    if (state.pagesByNotebook && typeof state.pagesByNotebook.values === 'function') {
      for (const list of state.pagesByNotebook.values()) {
        if (!Array.isArray(list)) continue;
        const found = list.find((pg) => pg && pg.id === pageId);
        if (found) return found;
      }
    }
    return null;
  }

  function setPageTags(pageId, tags) {
    const p = findWorkspacePageById(pageId);
    if (!p) return [];
    p.tags = normalizePageTagsList(tags);
    if (state.pagesFilterTag && !getActiveNotebookPages().some((pg) => Array.isArray(pg.tags) && pg.tags.includes(state.pagesFilterTag))) {
      state.pagesFilterTag = '';
    }
    if (typeof renderPagesSidebar === 'function') renderPagesSidebar();
    if (typeof scheduleSaveActivePage === 'function') scheduleSaveActivePage(p);
    return p.tags;
  }

  function renderPagesTagFilterBar(allPages) {
    const bar = document.getElementById('pagesTagFilterBar');
    if (!bar) return;
    const tagCounts = new Map();
    for (const p of (allPages || [])) {
      if (!Array.isArray(p.tags)) continue;
      for (const t of p.tags) {
        tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
      }
    }
    if (tagCounts.size === 0) {
      bar.classList.add('hidden');
      bar.innerHTML = '';
      if (state.pagesFilterTag) state.pagesFilterTag = '';
      return;
    }
    bar.classList.remove('hidden');
    const active = state.pagesFilterTag || '';
    const sorted = Array.from(tagCounts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    bar.innerHTML = `<button type="button" class="pages-tag-chip${active === '' ? ' active' : ''}" data-tag-filter="">Tous</button>` +
      sorted.map(([tag, count]) =>
        `<button type="button" class="pages-tag-chip${active === tag ? ' active' : ''}" data-tag-filter="${escapeHtml(tag)}">#${escapeHtml(tag)} <span>${count}</span></button>`
      ).join('');
  }

  let _editingTagPageId = null;

  function ensurePageTagsModal() {
    let modal = document.getElementById('pageTagsModal');
    if (modal) return modal;
    modal = document.createElement('div');
    modal.id = 'pageTagsModal';
    modal.className = 'modal-backdrop hidden';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'pageTagsModalTitle');
    modal.innerHTML = `
      <div class="modal-card page-tags-modal-card">
        <div class="modal-header">
          <h3 id="pageTagsModalTitle">Étiquettes de la page</h3>
          <button type="button" class="icon-btn-tiny" id="btnClosePageTagsModal" aria-label="Fermer">✕</button>
        </div>
        <div class="page-tags-modal-body">
          <div class="page-tags-current-list" id="pageTagsCurrentList"></div>
          <div class="page-tags-input-row">
            <input type="text" id="pageTagsInput" class="text-input" placeholder="Ex : cours, exam, formules..." maxlength="28" autocomplete="off" />
            <button type="button" class="primary-btn" id="btnAddPageTag">Ajouter</button>
          </div>
          <div class="page-tags-suggestions" id="pageTagsSuggestions"></div>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    const closeModal = () => {
      modal.classList.add('hidden');
      _editingTagPageId = null;
    };
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeModal();
    });
    modal.querySelector('#btnClosePageTagsModal').addEventListener('click', closeModal);

    const addFromInput = () => {
      if (!_editingTagPageId) return;
      const input = modal.querySelector('#pageTagsInput');
      const p = findWorkspacePageById(_editingTagPageId);
      if (!p || !input) return;
      const rawParts = String(input.value || '').split(/[,;]+/).map(normalizePageTag).filter(Boolean);
      if (rawParts.length === 0) return;
      const next = normalizePageTagsList([...(p.tags || []), ...rawParts]);
      setPageTags(p.id, next);
      input.value = '';
      renderPageTagsModalContent(p);
      input.focus();
    };

    modal.querySelector('#btnAddPageTag').addEventListener('click', addFromInput);
    modal.querySelector('#pageTagsInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addFromInput();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeModal();
      }
    });
    return modal;
  }

  function renderPageTagsModalContent(page) {
    const modal = ensurePageTagsModal();
    const listEl = modal.querySelector('#pageTagsCurrentList');
    const suggEl = modal.querySelector('#pageTagsSuggestions');
    const tags = normalizePageTagsList(page.tags || []);
    if (tags.length === 0) {
      listEl.innerHTML = '<span class="page-tags-empty">Aucune étiquette sur cette page.</span>';
    } else {
      listEl.innerHTML = tags.map((t) =>
        `<span class="page-tag-editable">#${escapeHtml(t)} <button type="button" data-remove-tag="${escapeHtml(t)}" aria-label="Retirer ${escapeHtml(t)}">✕</button></span>`
      ).join('');
      listEl.querySelectorAll('[data-remove-tag]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const next = (page.tags || []).filter((t) => t !== btn.dataset.removeTag);
          setPageTags(page.id, next);
          renderPageTagsModalContent(page);
        });
      });
    }
    const existingAll = new Set();
    for (const pg of getAllWorkspacePages()) {
      if (Array.isArray(pg.tags)) pg.tags.forEach((t) => existingAll.add(t));
    }
    ['cours', 'exam', 'exercices', 'formules', 'important'].forEach((t) => existingAll.add(t));
    const suggestions = Array.from(existingAll).filter((t) => !tags.includes(t)).slice(0, 8);
    suggEl.innerHTML = suggestions.length
      ? `<span class="page-tags-sugg-label">Suggestions :</span> ` + suggestions.map((t) =>
          `<button type="button" class="page-tag-sugg-btn" data-add-tag="${escapeHtml(t)}">+ #${escapeHtml(t)}</button>`
        ).join('')
      : '';
    suggEl.querySelectorAll('[data-add-tag]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setPageTags(page.id, [...(page.tags || []), btn.dataset.addTag]);
        renderPageTagsModalContent(page);
      });
    });
  }

  function openPageTagsModal(pageId) {
    const page = findWorkspacePageById(pageId) || getActivePage();
    if (!page) return;
    _editingTagPageId = page.id;
    const modal = ensurePageTagsModal();
    const titleEl = modal.querySelector('#pageTagsModalTitle');
    if (titleEl) titleEl.textContent = `Étiquettes — ${page.title || 'Page'}`;
    renderPageTagsModalContent(page);
    modal.classList.remove('hidden');
    const input = modal.querySelector('#pageTagsInput');
    if (input) setTimeout(() => { try { input.focus(); } catch (_) {} }, 20);
  }

  function initPdfReadingAndTags() {
    const pillsWrap = document.getElementById('pdfReadingFilterPills');
    if (pillsWrap && !pillsWrap._inkflowBound) {
      pillsWrap._inkflowBound = true;
      pillsWrap.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-pdf-filter]');
        if (!btn) return;
        setPdfReadingFilter(btn.dataset.pdfFilter);
      });
    }
    const tagBar = document.getElementById('pagesTagFilterBar');
    if (tagBar && !tagBar._inkflowBound) {
      tagBar._inkflowBound = true;
      tagBar.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-tag-filter]');
        if (!btn) return;
        state.pagesFilterTag = btn.dataset.tagFilter || '';
        if (typeof renderPagesSidebar === 'function') renderPagesSidebar();
      });
    }
    document.addEventListener('keydown', (e) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'n' || e.key === 'N')) {
        const active = document.activeElement;
        if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) return;
        const page = typeof getActivePage === 'function' ? getActivePage() : null;
        if (page && page.pdfId) {
          e.preventDefault();
          cyclePdfReadingFilter();
        }
      }
    });
    syncPdfReadingFilterToViewports();
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initPdfReadingAndTags, { once: true });
    } else {
      initPdfReadingAndTags();
    }
  }
