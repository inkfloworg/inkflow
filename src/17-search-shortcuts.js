  // ============================================================================
  // 17. RECHERCHE GLOBALE (Ctrl+K) & AIDE-MÉMOIRE RACCOURCIS (? / Ctrl+/)
  // ============================================================================

  const _pdfSearchTextCache = new Map();
  let _globalSearchResults = [];
  let _globalSearchSelectedIdx = 0;

  function normalizeSearchText(str) {
    return String(str || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
  }

  function buildSearchSnippet(text, queryNorm, maxLen = 78) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    const norm = normalizeSearchText(clean);
    const idx = norm.indexOf(queryNorm);
    if (idx < 0) return clean.slice(0, maxLen) + (clean.length > maxLen ? '…' : '');
    const start = Math.max(0, idx - 24);
    const end = Math.min(clean.length, idx + queryNorm.length + 42);
    return (start > 0 ? '…' : '') + clean.slice(start, end) + (end < clean.length ? '…' : '');
  }

  function runGlobalSearch(rawQuery) {
    const query = String(rawQuery || '').trim();
    const qNorm = normalizeSearchText(query);
    const tagOnly = qNorm.startsWith('#') ? qNorm.slice(1) : '';
    const results = [];
    const nbById = new Map();
    for (const nb of (state.notebooks || [])) {
      if (nb && !nb.trashedAt) nbById.set(nb.id, nb);
    }

    const allPages = getAllWorkspacePages();
    if (!qNorm) {
      // Sans requête : afficher les cahiers récents et pages avec signets
      for (const p of allPages) {
        if (!p.bookmarked) continue;
        const nb = nbById.get(p.notebookId);
        if (!nb) continue;
        results.push({
          type: 'bookmark',
          badge: '🔖 Signet',
          title: p.title || 'Page',
          subtitle: nb.title || 'Cahier',
          notebookId: nb.id,
          pageId: p.id,
          score: 50
        });
      }
      for (const nb of nbById.values()) {
        const nbPages = (state.pagesByNotebook && state.pagesByNotebook.get(nb.id)) || [];
        results.push({
          type: 'notebook',
          badge: '📓 Cahier',
          title: nb.title || 'Sans titre',
          subtitle: `${nbPages.length} page(s)`,
          notebookId: nb.id,
          pageId: null,
          score: 40
        });
      }
      return results.slice(0, 24);
    }

    // 1. Cahiers
    if (!tagOnly) {
      for (const nb of nbById.values()) {
        const titleNorm = normalizeSearchText(nb.title);
        if (titleNorm.includes(qNorm)) {
          const nbPages = (state.pagesByNotebook && state.pagesByNotebook.get(nb.id)) || [];
          results.push({
            type: 'notebook',
            badge: '📓 Cahier',
            title: nb.title || 'Sans titre',
            subtitle: `${nbPages.length} page(s)`,
            notebookId: nb.id,
            pageId: null,
            score: titleNorm.startsWith(qNorm) ? 100 : 85
          });
        }
      }
    }

    // 2. Pages (titres, étiquettes, cartes texte / LaTeX, mémos vocaux, texte PDF en cache)
    for (const p of allPages) {
      const nb = nbById.get(p.notebookId);
      if (!nb) continue;
      const nbLabel = nb.title || 'Cahier';

      // Tags
      if (Array.isArray(p.tags) && p.tags.length > 0) {
        const needle = tagOnly || qNorm;
        const matchedTag = p.tags.find((t) => normalizeSearchText(t).includes(needle));
        if (matchedTag) {
          results.push({
            type: 'tag',
            badge: `#${matchedTag}`,
            title: p.title || 'Page',
            subtitle: nbLabel,
            notebookId: nb.id,
            pageId: p.id,
            score: matchedTag === needle ? 98 : 88
          });
          if (tagOnly) continue;
        }
      }
      if (tagOnly) continue;

      // Titre de page
      const pTitleNorm = normalizeSearchText(p.title);
      if (pTitleNorm.includes(qNorm)) {
        results.push({
          type: 'page',
          badge: '📄 Page',
          title: p.title || 'Page',
          subtitle: nbLabel,
          notebookId: nb.id,
          pageId: p.id,
          score: pTitleNorm.startsWith(qNorm) ? 92 : 78
        });
      }

      // Cartes texte & LaTeX
      const texts = Array.isArray(p.textObjects) ? p.textObjects : (Array.isArray(p.texts) ? p.texts : []);
      for (const t of texts) {
        const body = t.text || t.latex || t.content || '';
        if (!body) continue;
        if (normalizeSearchText(body).includes(qNorm)) {
          results.push({
            type: t.isLatex ? 'latex' : 'text',
            badge: t.isLatex ? '∑ LaTeX' : 'T Texte',
            title: buildSearchSnippet(body, qNorm),
            subtitle: `${nbLabel} › ${p.title || 'Page'}`,
            notebookId: nb.id,
            pageId: p.id,
            score: 82
          });
          break;
        }
      }

      // Mémos vocaux
      if (Array.isArray(p.audioNotes)) {
        for (const note of p.audioNotes) {
          if (normalizeSearchText(note.title).includes(qNorm)) {
            results.push({
              type: 'audio',
              badge: '🎙 Audio',
              title: note.title || 'Mémo vocal',
              subtitle: `${nbLabel} › ${p.title || 'Page'}`,
              notebookId: nb.id,
              pageId: p.id,
              score: 76
            });
            break;
          }
        }
      }

      // Texte PDF déjà extrait en cache
      if (p.pdfId) {
        const cacheKey = `${p.pdfId}:${p.pdfPageNumber || 1}`;
        const cachedText = _pdfSearchTextCache.get(cacheKey);
        if (cachedText && normalizeSearchText(cachedText).includes(qNorm)) {
          results.push({
            type: 'pdf',
            badge: `PDF p.${p.pdfPageNumber || 1}`,
            title: buildSearchSnippet(cachedText, qNorm),
            subtitle: `${nbLabel} › ${p.title || 'Page'}`,
            notebookId: nb.id,
            pageId: p.id,
            score: 74
          });
        }
      }
    }

    results.sort((a, b) => b.score - a.score);
    return results.slice(0, 30);
  }

  async function warmActivePdfTextCacheForSearch(onUpdate) {
    const activePages = typeof getActiveNotebookPages === 'function' ? getActiveNotebookPages() : [];
    const pdfPages = activePages.filter((p) => p && p.pdfId).slice(0, 25);
    if (pdfPages.length === 0 || typeof getOrLoadPdfDocument !== 'function') return;
    let updated = false;
    for (const p of pdfPages) {
      const pageNum = p.pdfPageNumber || 1;
      const cacheKey = `${p.pdfId}:${pageNum}`;
      if (_pdfSearchTextCache.has(cacheKey)) continue;
      try {
        const pdfDoc = await getOrLoadPdfDocument(p.pdfId);
        if (!pdfDoc || typeof pdfDoc.getPage !== 'function') continue;
        const pdfPage = await pdfDoc.getPage(pageNum);
        const tc = await pdfPage.getTextContent();
        const text = (tc && Array.isArray(tc.items)) ? tc.items.map((it) => it.str || '').join(' ') : '';
        _pdfSearchTextCache.set(cacheKey, text);
        updated = true;
      } catch (_) {}
    }
    if (updated && typeof onUpdate === 'function') onUpdate();
  }

  function navigateToSearchResult(item) {
    if (!item) return;
    closeGlobalSearchModal();
    if (state.detentePageOpen && typeof closeDetentePage === 'function') closeDetentePage();
    if (item.notebookId && item.notebookId !== state.activeNotebookId && typeof selectNotebook === 'function') {
      selectNotebook(item.notebookId);
    }
    if (item.pageId && typeof selectPage === 'function') {
      selectPage(item.pageId);
    }
  }

  function ensureGlobalSearchModal() {
    let modal = document.getElementById('globalSearchModal');
    if (modal) return modal;
    modal = document.createElement('div');
    modal.id = 'globalSearchModal';
    modal.className = 'modal-backdrop hidden';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'Recherche globale');
    modal.innerHTML = `
      <div class="modal-card global-search-card">
        <div class="global-search-input-wrap">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
          <input type="text" id="globalSearchInput" placeholder="Rechercher un cahier, une page, #étiquette, texte, LaTeX ou PDF…" autocomplete="off" />
          <kbd class="kbd-chip">Échap</kbd>
        </div>
        <div class="global-search-results" id="globalSearchResults" role="listbox"></div>
        <div class="global-search-footer">
          <span>↑↓ Naviguer · ↵ Ouvrir · Préfixe <code>#</code> pour les étiquettes</span>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeGlobalSearchModal();
    });

    const input = modal.querySelector('#globalSearchInput');
    const render = () => {
      _globalSearchResults = runGlobalSearch(input.value);
      _globalSearchSelectedIdx = 0;
      renderGlobalSearchResultsList();
    };
    input.addEventListener('input', render);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeGlobalSearchModal();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (_globalSearchResults.length > 0) {
          _globalSearchSelectedIdx = (_globalSearchSelectedIdx + 1) % _globalSearchResults.length;
          renderGlobalSearchResultsList();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (_globalSearchResults.length > 0) {
          _globalSearchSelectedIdx = (_globalSearchSelectedIdx - 1 + _globalSearchResults.length) % _globalSearchResults.length;
          renderGlobalSearchResultsList();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (_globalSearchResults[_globalSearchSelectedIdx]) {
          navigateToSearchResult(_globalSearchResults[_globalSearchSelectedIdx]);
        }
      }
    });
    return modal;
  }

  function renderGlobalSearchResultsList() {
    const list = document.getElementById('globalSearchResults');
    if (!list) return;
    if (_globalSearchResults.length === 0) {
      list.innerHTML = '<div class="global-search-empty">Aucun résultat trouvé.</div>';
      return;
    }
    list.innerHTML = _globalSearchResults.map((item, idx) => `
      <button type="button" class="global-search-item${idx === _globalSearchSelectedIdx ? ' active' : ''}" data-search-idx="${idx}" role="option" aria-selected="${idx === _globalSearchSelectedIdx ? 'true' : 'false'}">
        <span class="global-search-badge">${escapeHtml(item.badge)}</span>
        <span class="global-search-texts">
          <span class="global-search-title">${escapeHtml(item.title)}</span>
          <span class="global-search-sub">${escapeHtml(item.subtitle)}</span>
        </span>
      </button>
    `).join('');
    list.querySelectorAll('[data-search-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.searchIdx);
        navigateToSearchResult(_globalSearchResults[idx]);
      });
    });
  }

  function openGlobalSearchModal() {
    const modal = ensureGlobalSearchModal();
    modal.classList.remove('hidden');
    const input = modal.querySelector('#globalSearchInput');
    if (input) {
      input.value = '';
      _globalSearchResults = runGlobalSearch('');
      _globalSearchSelectedIdx = 0;
      renderGlobalSearchResultsList();
      setTimeout(() => { try { input.focus(); } catch (_) {} }, 20);
      warmActivePdfTextCacheForSearch(() => {
        if (!modal.classList.contains('hidden') && input.value.trim()) {
          _globalSearchResults = runGlobalSearch(input.value);
          renderGlobalSearchResultsList();
        }
      });
    }
  }

  function closeGlobalSearchModal() {
    const modal = document.getElementById('globalSearchModal');
    if (modal) modal.classList.add('hidden');
  }

  // ---- Aide-mémoire des raccourcis clavier & gestes stylet ----
  function ensureShortcutsHelpModal() {
    let modal = document.getElementById('shortcutsHelpModal');
    if (modal) return modal;
    modal = document.createElement('div');
    modal.id = 'shortcutsHelpModal';
    modal.className = 'modal-backdrop hidden';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'shortcutsHelpTitle');
    modal.innerHTML = `
      <div class="modal-card shortcuts-help-card">
        <div class="modal-header">
          <h3 id="shortcutsHelpTitle">Raccourcis clavier &amp; gestes stylet</h3>
          <button type="button" class="icon-btn-tiny" id="btnCloseShortcutsHelp" aria-label="Fermer">✕</button>
        </div>
        <div class="shortcuts-help-grid">
          <section class="shortcuts-group">
            <h4>Navigation &amp; Affichage</h4>
            <div class="shortcut-row"><span>Recherche globale</span><kbd>Ctrl+K</kbd></div>
            <div class="shortcut-row"><span>Vue divisée (2 cahiers)</span><kbd>Ctrl+\\</kbd></div>
            <div class="shortcut-row"><span>Filtre lecture PDF (Normal / Nuit / Sépia)</span><kbd>Alt+N</kbd></div>
            <div class="shortcut-row"><span>Zoom avant / arrière</span><kbd>Ctrl+Molette</kbd></div>
            <div class="shortcut-row"><span>Afficher / masquer la règle</span><kbd>R</kbd></div>
            <div class="shortcut-row"><span>Ouvrir Détente</span><kbd>Maj+J</kbd></div>
            <div class="shortcut-row"><span>Cet aide-mémoire</span><kbd>?</kbd> / <kbd>Ctrl+/</kbd></div>
          </section>
          <section class="shortcuts-group">
            <h4>Édition &amp; Lasso</h4>
            <div class="shortcut-row"><span>Annuler / Rétablir</span><kbd>Ctrl+Z</kbd> / <kbd>Ctrl+Y</kbd></div>
            <div class="shortcut-row"><span>Copier / Coller la sélection</span><kbd>Ctrl+C</kbd> / <kbd>Ctrl+V</kbd></div>
            <div class="shortcut-row"><span>Copier la sélection en image PNG</span><kbd>Ctrl+Maj+C</kbd></div>
            <div class="shortcut-row"><span>Supprimer la sélection</span><kbd>Suppr</kbd></div>
          </section>
          <section class="shortcuts-group shortcuts-group-wide">
            <h4>Stylet Windows Ink</h4>
            <div class="shortcut-row"><span>Bouton gomme du stylet</span><span>Gomme temporaire au maintien (ou appui simple selon réglage)</span></div>
            <div class="shortcut-row"><span>2ᵉ bouton du stylet</span><span>Lasso temporaire au maintien</span></div>
            <div class="shortcut-row"><span>Maintien immobile (~340 ms) avec bouton lasso</span><span>Roue de couleurs radiale</span></div>
            <div class="shortcut-row"><span>Maintien immobile (~460 ms) en fin de tracé</span><span>Forme géométrique auto (Hold-to-Shape)</span></div>
          </section>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeShortcutsHelpModal();
    });
    modal.querySelector('#btnCloseShortcutsHelp').addEventListener('click', closeShortcutsHelpModal);
    return modal;
  }

  function openShortcutsHelpModal() {
    const modal = ensureShortcutsHelpModal();
    modal.classList.remove('hidden');
  }

  function closeShortcutsHelpModal() {
    const modal = document.getElementById('shortcutsHelpModal');
    if (modal) modal.classList.add('hidden');
  }

  function initGlobalSearchAndShortcuts() {
    const btnSearch = document.getElementById('btnOpenGlobalSearch');
    if (btnSearch && !btnSearch._inkflowBound) {
      btnSearch._inkflowBound = true;
      btnSearch.addEventListener('click', openGlobalSearchModal);
    }
    const btnHelp = document.getElementById('btnOpenShortcutsHelp');
    if (btnHelp && !btnHelp._inkflowBound) {
      btnHelp._inkflowBound = true;
      btnHelp.addEventListener('click', openShortcutsHelpModal);
    }
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        const modal = document.getElementById('globalSearchModal');
        if (modal && !modal.classList.contains('hidden')) closeGlobalSearchModal();
        else openGlobalSearchModal();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === '/') {
        e.preventDefault();
        const modal = document.getElementById('shortcutsHelpModal');
        if (modal && !modal.classList.contains('hidden')) closeShortcutsHelpModal();
        else openShortcutsHelpModal();
        return;
      }
      if (e.key === 'Escape') {
        const helpModal = document.getElementById('shortcutsHelpModal');
        if (helpModal && !helpModal.classList.contains('hidden')) {
          e.preventDefault();
          closeShortcutsHelpModal();
          return;
        }
      }
      if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const active = document.activeElement;
        if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) return;
        e.preventDefault();
        openShortcutsHelpModal();
      }
    });
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initGlobalSearchAndShortcuts, { once: true });
    } else {
      initGlobalSearchAndShortcuts();
    }
  }
