  // ============================================================================
  // 17. RECHERCHE GLOBALE (Ctrl+K) & AIDE-MÉMOIRE RACCOURCIS (? / Ctrl+/)
  // ============================================================================

  const _pdfSearchTextCache = new Map();
  let _globalSearchResults = [];
  let _globalSearchSelectedIdx = 0;
  let _globalSearchLastQuery = '';
  let _globalSearchLastFocused = null;

  function clearGlobalSearchPdfTextCache(pdfId = null) {
    if (!pdfId) {
      _pdfSearchTextCache.clear();
      return;
    }
    const prefix = `${pdfId}:`;
    for (const key of Array.from(_pdfSearchTextCache.keys())) {
      if (key.startsWith(prefix)) _pdfSearchTextCache.delete(key);
    }
  }

  function setGlobalSearchPdfTextCacheEntry(pdfId, pageNumber = 1, text = '') {
    if (!pdfId) return;
    _pdfSearchTextCache.set(`${pdfId}:${pageNumber}`, String(text || ''));
  }

  function normalizeSearchText(str) {
    return String(str || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
  }

  function buildNormalizedIndexMap(str) {
    const source = String(str || '');
    let normalized = '';
    const ranges = [];
    let i = 0;
    while (i < source.length) {
      const cp = source.codePointAt(i);
      const charLen = cp > 0xffff ? 2 : 1;
      const start = i;
      let end = i + charLen;
      while (end < source.length) {
        const nextCp = source.codePointAt(end);
        const nextChar = String.fromCodePoint(nextCp);
        if (/^[\u0300-\u036f]$/.test(nextChar)) {
          end += nextCp > 0xffff ? 2 : 1;
        } else {
          break;
        }
      }
      const chunkNorm = source.slice(start, end)
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      for (let k = 0; k < chunkNorm.length; k++) {
        normalized += chunkNorm[k];
        ranges.push([start, end]);
      }
      i = end;
    }
    return { normalized, ranges };
  }

  function parseGlobalSearchQuery(rawQuery) {
    const query = String(rawQuery || '').trim();
    if (!query) return { scope: 'all', needle: '', rawNeedle: '' };
    if (query.startsWith('#')) {
      const rawNeedle = query.slice(1).trim();
      return { scope: 'tag', needle: normalizeSearchText(rawNeedle), rawNeedle };
    }
    const audioMatch = query.match(/^(?:@audio\b|audio:)\s*(.*)$/i);
    if (audioMatch) {
      const rawNeedle = audioMatch[1].trim();
      return { scope: 'audio', needle: normalizeSearchText(rawNeedle), rawNeedle };
    }
    const pdfMatch = query.match(/^pdf:\s*(.*)$/i);
    if (pdfMatch) {
      const rawNeedle = pdfMatch[1].trim();
      return { scope: 'pdf', needle: normalizeSearchText(rawNeedle), rawNeedle };
    }
    const fcMatch = query.match(/^(?:@fiche\b|fiche:)\s*(.*)$/i);
    if (fcMatch) {
      const rawNeedle = fcMatch[1].trim();
      return { scope: 'flashcard', needle: normalizeSearchText(rawNeedle), rawNeedle };
    }
    return { scope: 'all', needle: normalizeSearchText(query), rawNeedle: query };
  }

  function highlightSearchMatchHtml(text, rawNeedle) {
    const source = String(text || '');
    const needle = normalizeSearchText(rawNeedle);
    if (!needle || !source) return escapeHtml(source);
    const { normalized, ranges } = buildNormalizedIndexMap(source);
    let out = '';
    let cursor = 0;
    let searchFrom = 0;
    let matches = 0;
    while (matches < 6 && searchFrom <= normalized.length - needle.length) {
      const idx = normalized.indexOf(needle, searchFrom);
      if (idx < 0) break;
      const origStart = ranges[idx][0];
      const origEnd = ranges[idx + needle.length - 1][1];
      if (origStart >= cursor) {
        out += escapeHtml(source.slice(cursor, origStart));
        out += `<mark class="global-search-mark">${escapeHtml(source.slice(origStart, origEnd))}</mark>`;
        cursor = origEnd;
        matches++;
      }
      searchFrom = idx + needle.length;
    }
    out += escapeHtml(source.slice(cursor));
    return out;
  }

  function buildSearchSnippet(text, queryNorm, maxLen = 78) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    if (!queryNorm) return clean.slice(0, maxLen) + (clean.length > maxLen ? '…' : '');
    const { normalized, ranges } = buildNormalizedIndexMap(clean);
    const idx = normalized.indexOf(queryNorm);
    if (idx < 0) return clean.slice(0, maxLen) + (clean.length > maxLen ? '…' : '');
    const origStart = ranges[idx][0];
    const origEnd = ranges[idx + queryNorm.length - 1][1];
    const start = Math.max(0, origStart - 24);
    const end = Math.min(clean.length, origEnd + 42);
    return (start > 0 ? '…' : '') + clean.slice(start, end) + (end < clean.length ? '…' : '');
  }

  function runGlobalSearch(rawQuery) {
    const parsed = parseGlobalSearchQuery(rawQuery);
    const { scope, needle: qNorm } = parsed;
    const results = [];
    const nbById = new Map();
    const rawNbById = new Map();
    for (const nb of (state.notebooks || [])) {
      if (!nb) continue;
      rawNbById.set(nb.id, nb);
      if (!nb.trashedAt) nbById.set(nb.id, nb);
    }

    const allPages = getAllWorkspacePages();
    if (scope === 'all' && !qNorm) {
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
    if (scope === 'all') {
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
    if (scope !== 'flashcard') {
      for (const p of allPages) {
        const nb = nbById.get(p.notebookId);
        if (!nb) continue;
        const nbLabel = nb.title || 'Cahier';

        // Tags
        if ((scope === 'all' || scope === 'tag') && Array.isArray(p.tags) && p.tags.length > 0) {
          if (scope === 'tag' && !qNorm) {
            results.push({
              type: 'tag',
              badge: `#${p.tags[0]}`,
              title: p.title || 'Page',
              subtitle: nbLabel,
              notebookId: nb.id,
              pageId: p.id,
              score: 90
            });
          } else {
            const matchedTag = p.tags.find((t) => normalizeSearchText(t).includes(qNorm));
            if (matchedTag) {
              results.push({
                type: 'tag',
                badge: `#${matchedTag}`,
                title: p.title || 'Page',
                subtitle: nbLabel,
                notebookId: nb.id,
                pageId: p.id,
                score: normalizeSearchText(matchedTag) === qNorm ? 98 : 88
              });
            }
          }
          if (scope === 'tag') continue;
        }
        if (scope === 'tag') continue;

        // Titre de page
        if (scope === 'all') {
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
        }

        // Mémos vocaux
        if ((scope === 'all' || scope === 'audio') && Array.isArray(p.audioNotes)) {
          for (const note of p.audioNotes) {
            if (!note) continue;
            const noteTitle = note.title || 'Mémo vocal';
            if ((scope === 'audio' && !qNorm) || normalizeSearchText(noteTitle).includes(qNorm)) {
              results.push({
                type: 'audio',
                badge: '🎙 Audio',
                title: noteTitle,
                subtitle: `${nbLabel} › ${p.title || 'Page'}`,
                notebookId: nb.id,
                pageId: p.id,
                score: scope === 'audio' ? 86 : 76
              });
              if (scope === 'all') break;
            }
          }
        }
        if (scope === 'audio') continue;

        // Texte PDF déjà extrait en cache (ou liste des pages PDF sous filtre `pdf:`)
        if ((scope === 'all' || scope === 'pdf') && p.pdfId) {
          const pageNum = p.pdfPageNumber || 1;
          const cacheKey = `${p.pdfId}:${pageNum}`;
          const cachedText = _pdfSearchTextCache.get(cacheKey);
          if (scope === 'pdf') {
            if (!qNorm) {
              results.push({
                type: 'pdf',
                badge: `PDF p.${pageNum}`,
                title: p.title || 'Page PDF',
                subtitle: nbLabel,
                notebookId: nb.id,
                pageId: p.id,
                score: 80
              });
            } else if (cachedText && normalizeSearchText(cachedText).includes(qNorm)) {
              results.push({
                type: 'pdf',
                badge: `PDF p.${pageNum}`,
                title: buildSearchSnippet(cachedText, qNorm),
                subtitle: `${nbLabel} › ${p.title || 'Page'}`,
                notebookId: nb.id,
                pageId: p.id,
                score: 86
              });
            } else if (normalizeSearchText(p.title).includes(qNorm) || normalizeSearchText(nbLabel).includes(qNorm)) {
              results.push({
                type: 'pdf',
                badge: `PDF p.${pageNum}`,
                title: p.title || 'Page PDF',
                subtitle: nbLabel,
                notebookId: nb.id,
                pageId: p.id,
                score: 74
              });
            }
          } else if (cachedText && normalizeSearchText(cachedText).includes(qNorm)) {
            results.push({
              type: 'pdf',
              badge: `PDF p.${pageNum}`,
              title: buildSearchSnippet(cachedText, qNorm),
              subtitle: `${nbLabel} › ${p.title || 'Page'}`,
              notebookId: nb.id,
              pageId: p.id,
              score: 74
            });
          }
        }
      }
    }

    // 3. Fiches de révision
    if (scope === 'all' || scope === 'flashcard') {
      const cards = (typeof flashcardStore !== 'undefined' && Array.isArray(flashcardStore.cards))
        ? flashcardStore.cards
        : [];
      for (const card of cards) {
        if (!card || !card.id) continue;
        const rawNb = card.notebookId ? rawNbById.get(card.notebookId) : null;
        if (rawNb && rawNb.trashedAt) continue;
        const nbLabel = (rawNb && rawNb.title) || card.notebookTitle || 'Cahier';
        const srcPage = (card.pageId && typeof findWorkspacePageById === 'function') ? findWorkspacePageById(card.pageId) : null;
        const pageTitle = srcPage ? (srcPage.title || 'Page') : '';
        const backText = String(card.backText || '').trim();
        let score = 0;
        if (scope === 'flashcard' && !qNorm) {
          score = 80;
        } else if (backText && normalizeSearchText(backText).includes(qNorm)) {
          score = scope === 'flashcard' ? 90 : 84;
        } else if (pageTitle && normalizeSearchText(pageTitle).includes(qNorm)) {
          score = 73;
        } else if (normalizeSearchText(nbLabel).includes(qNorm)) {
          score = scope === 'flashcard' ? 76 : 70;
        }
        if (score > 0) {
          results.push({
            type: 'flashcard',
            badge: card.kind === 'qa' ? '🃏 Fiche Q/R' : '🃏 Fiche',
            title: backText ? buildSearchSnippet(backText, qNorm) : (pageTitle || nbLabel || 'Fiche de révision'),
            subtitle: pageTitle ? `${nbLabel} › ${pageTitle}` : nbLabel,
            notebookId: card.notebookId || null,
            pageId: card.pageId || null,
            flashcardId: card.id,
            score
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
    closeGlobalSearchModal({ restoreFocus: false });
    if (state.detentePageOpen && typeof closeDetentePage === 'function') closeDetentePage();
    if (item.type === 'flashcard') {
      if (typeof openFlashcardsPanel === 'function') openFlashcardsPanel(item.notebookId || null);
      return;
    }
    if (item.notebookId && item.notebookId !== state.activeNotebookId && typeof selectNotebook === 'function') {
      selectNotebook(item.notebookId, item.pageId || null);
    } else if (item.pageId && item.pageId !== state.activePageId && typeof selectPage === 'function') {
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
          <input type="text" id="globalSearchInput" role="combobox" aria-expanded="true" aria-controls="globalSearchResults" aria-autocomplete="list" aria-label="Recherche globale" placeholder="Rechercher un cahier, une page, #étiquette, @audio, pdf:, fiche:…" autocomplete="off" />
          <kbd class="kbd-chip">Échap</kbd>
        </div>
        <div class="global-search-results" id="globalSearchResults" role="listbox" aria-label="Résultats de recherche"></div>
        <div class="global-search-footer">
          <span>↑↓ Naviguer · ↵ Ouvrir · Filtres : <code>#étiquette</code> · <code>@audio</code> · <code>pdf:</code> · <code>fiche:</code></span>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeGlobalSearchModal();
    });

    const input = modal.querySelector('#globalSearchInput');
    const render = () => {
      _globalSearchLastQuery = parseGlobalSearchQuery(input.value).needle;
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
    const input = document.getElementById('globalSearchInput');
    if (!list) return;
    if (_globalSearchResults.length === 0) {
      list.innerHTML = '<div class="global-search-empty">Aucun résultat trouvé.</div>';
      if (input && typeof input.removeAttribute === 'function') input.removeAttribute('aria-activedescendant');
      return;
    }
    const queryForHighlight = _globalSearchLastQuery;
    list.innerHTML = _globalSearchResults.map((item, idx) => `
      <button type="button" id="globalSearchItem_${idx}" class="global-search-item${idx === _globalSearchSelectedIdx ? ' active' : ''}" data-search-idx="${idx}" role="option" aria-selected="${idx === _globalSearchSelectedIdx ? 'true' : 'false'}">
        <span class="global-search-badge">${escapeHtml(item.badge)}</span>
        <span class="global-search-texts">
          <span class="global-search-title">${highlightSearchMatchHtml(item.title, queryForHighlight)}</span>
          <span class="global-search-sub">${highlightSearchMatchHtml(item.subtitle, queryForHighlight)}</span>
        </span>
      </button>
    `).join('');
    if (input && typeof input.setAttribute === 'function') {
      input.setAttribute('aria-activedescendant', `globalSearchItem_${_globalSearchSelectedIdx}`);
    }
    list.querySelectorAll('[data-search-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.searchIdx);
        navigateToSearchResult(_globalSearchResults[idx]);
      });
    });
    const activeItem = typeof list.querySelector === 'function' ? list.querySelector('.global-search-item.active') : null;
    if (activeItem && typeof activeItem.scrollIntoView === 'function') {
      activeItem.scrollIntoView({ block: 'nearest' });
    }
  }

  function openGlobalSearchModal() {
    if (typeof document !== 'undefined' && document.activeElement && document.activeElement !== document.body) {
      _globalSearchLastFocused = document.activeElement;
    } else {
      _globalSearchLastFocused = null;
    }
    const modal = ensureGlobalSearchModal();
    modal.classList.remove('hidden');
    const input = modal.querySelector('#globalSearchInput');
    if (input) {
      input.value = '';
      _globalSearchLastQuery = '';
      _globalSearchResults = runGlobalSearch('');
      _globalSearchSelectedIdx = 0;
      renderGlobalSearchResultsList();
      setTimeout(() => { try { input.focus(); } catch (_) {} }, 20);
      const refreshSearchIfOpen = () => {
        if (!modal.classList.contains('hidden') && input.value.trim()) {
          _globalSearchLastQuery = parseGlobalSearchQuery(input.value).needle;
          _globalSearchResults = runGlobalSearch(input.value);
          renderGlobalSearchResultsList();
        }
      };
      warmActivePdfTextCacheForSearch(refreshSearchIfOpen);
      if (typeof loadFlashcards === 'function' && typeof flashcardStore !== 'undefined' && !flashcardStore.loaded) {
        Promise.resolve(loadFlashcards()).then(refreshSearchIfOpen).catch(() => {});
      }
    }
  }

  function closeGlobalSearchModal({ restoreFocus = true } = {}) {
    const modal = document.getElementById('globalSearchModal');
    if (modal) modal.classList.add('hidden');
    const target = _globalSearchLastFocused;
    _globalSearchLastFocused = null;
    if (restoreFocus && target && target.isConnected !== false && typeof target.focus === 'function') {
      try { target.focus(); } catch (_) {}
    }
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
