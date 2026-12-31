// Folder type-ahead, including pinyin matching, ranking and selection state.
const _pinyinAliasLoads = new WeakMap();
const TYPE_SEARCH_SEPARATORS = /[\s._\-()[\]{}【】（）]+/g;

function foldTypeSearchText(value) {
  return String(value || '').normalize('NFKC').toLocaleLowerCase();
}

function normalizeTypeSearchText(value) {
  return foldTypeSearchText(value).replace(TYPE_SEARCH_SEPARATORS, '');
}

async function ensurePinyinAliases(entries) {
  if (!entries.some(entry => /[\u3400-\u9fff]/.test(entry.name || ''))) return;
  if (entries.every(entry => Array.isArray(entry._pinyinAliases))) return;
  let pending = _pinyinAliasLoads.get(entries);
  if (!pending) {
    pending = call('pinyin_aliases', { names: entries.map(entry => entry.name || '') })
      .then(result => {
        entries.forEach((entry, index) => {
          entry._pinyinAliases = Array.isArray(result?.[index]) ? result[index] : [];
        });
      })
      .catch(() => {
        entries.forEach(entry => { entry._pinyinAliases = []; });
      });
    _pinyinAliasLoads.set(entries, pending);
  }
  await pending;
}

function typeSearchMatchRank(entry, literalQuery, normalizedQuery) {
  // Keep punctuation significant for exact names and stems. For example, A
  // should outrank A- even though both normalize to the same search text.
  const name = foldTypeSearchText(entry.name);
  if (name === literalQuery) return 0;
  const dot = name.lastIndexOf('.');
  if (!entry.is_dir && dot > 0 && dot < name.length - 1 && name.slice(0, dot) === literalQuery) return 1;
  const matchOffset = name.replace(TYPE_SEARCH_SEPARATORS, '').indexOf(normalizedQuery);
  if (matchOffset >= 0) return matchOffset === 0 ? 2 : 3;
  if ((entry._pinyinAliases || []).some(alias => normalizeTypeSearchText(alias).includes(normalizedQuery))) return 4;
  return -1;
}

function typeSearchNameMatchRange(value, normalizedQuery) {
  const source = String(value || '');
  let normalized = '';
  const sourceRanges = [];
  for (let offset = 0; offset < source.length;) {
    const character = String.fromCodePoint(source.codePointAt(offset));
    const end = offset + character.length;
    const piece = normalizeTypeSearchText(character);
    normalized += piece;
    for (let index = 0; index < piece.length; index++) sourceRanges.push({start:offset, end});
    offset = end;
  }
  const normalizedStart = normalized.indexOf(normalizedQuery);
  if (normalizedStart < 0) return null;
  const first = sourceRanges[normalizedStart];
  const last = sourceRanges[normalizedStart + normalizedQuery.length - 1];
  return first && last ? {start:first.start, end:last.end} : null;
}

function isCurrentTypeSearchMatch(index, isRight) {
  const state = G._typeSearch;
  return !!state.visualQuery
    && state.isRight === !!isRight
    && state.matchPos >= 0
    && state.matches[state.matchPos] === index;
}

function typeSearchNameHtml(entry, index, isRight) {
  const name = String(entry?.name || '');
  if (!isCurrentTypeSearchMatch(index, isRight)) return esc(name);
  const normalizedQuery = normalizeTypeSearchText(G._typeSearch.visualQuery);
  const range = typeSearchNameMatchRange(name, normalizedQuery);
  if (range) {
    return esc(name.slice(0, range.start))
      + `<mark class="type-search-match">${esc(name.slice(range.start, range.end))}</mark>`
      + esc(name.slice(range.end));
  }
  const pinyinMatch = (entry?._pinyinAliases || [])
    .some(alias => normalizeTypeSearchText(alias).includes(normalizedQuery));
  return pinyinMatch ? `<span class="type-search-pinyin-match">${esc(name)}</span>` : esc(name);
}

function clearTypeSearchHighlights(isRight) {
  const roots = typeof isRight === 'boolean'
    ? [document.getElementById(isRight ? 'right-file-list' : 'file-list')]
    : [document.getElementById('file-list'), document.getElementById('right-file-list')];
  roots.filter(Boolean).forEach(root => {
    root.querySelectorAll('.type-search-current').forEach(row => row.classList.remove('type-search-current'));
    root.querySelectorAll('.type-search-match, .type-search-pinyin-match').forEach(highlight => {
      const parent = highlight.parentNode;
      highlight.replaceWith(document.createTextNode(highlight.textContent || ''));
      parent?.normalize();
    });
  });
}

function typeSearchShortcutLabel(actionId) {
  return (getShortcutBindings()[actionId] || []).filter(Boolean).join(' / ') || '\u2014';
}

function showTypeSearchHud(query, current, total, isRight, loading) {
  document.querySelectorAll('.type-search-hud').forEach(el => el.remove());
  const list = document.getElementById(isRight ? 'right-file-list' : 'file-list');
  if (!list || !query) return;
  const rect = list.getBoundingClientRect();
  const hud = document.createElement('div');
  hud.className = 'type-search-hud ' + (loading ? 'loading' : total > 0 ? 'has-match' : 'no-match');
  hud.setAttribute('role', 'status');
  hud.setAttribute('aria-live', 'polite');
  hud.style.left = Math.max(12, Math.min(window.innerWidth - 12, rect.left + rect.width / 2)) + 'px';
  hud.style.top = Math.max(12, rect.top + 12) + 'px';
  const detail = loading
    ? t('typeSearch.loadingDetail')
    : total > 0
      ? t('typeSearch.hintDetail', {
          current,
          total,
          next: typeSearchShortcutLabel('typeSearch.next'),
          previous: typeSearchShortcutLabel('typeSearch.previous'),
        })
      : t('typeSearch.noMatchDetail');
  hud.innerHTML = `<span class="type-search-query">${esc(query)}</span><span class="type-search-detail">${esc(detail)}</span>`;
  document.body.appendChild(hud);
}

function resetTypeSearch() {
  const state = G._typeSearch;
  state.str = '';
  state.lastQuery = '';
  state.visualQuery = '';
  state.matches = [];
  state.matchPos = -1;
  state.requestToken++;
  if (state.timer) clearTimeout(state.timer);
  state.timer = null;
  document.querySelectorAll('.type-search-hud').forEach(el => el.remove());
  clearTypeSearchHighlights();
}

function expireTypeSearchInput() {
  const state = G._typeSearch;
  state.str = '';
  state.visualQuery = '';
  state.requestToken++;
  state.timer = null;
  document.querySelectorAll('.type-search-hud').forEach(el => el.remove());
  clearTypeSearchHighlights();
}

function scheduleTypeSearchReset() {
  if (G._typeSearch.timer) clearTimeout(G._typeSearch.timer);
  const timeoutMs = Number(G.settings.typeSearchTimeoutMs);
  // 0 (or any non-positive value) keeps the HUD on screen until Escape or a
  // navigation resets it.
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    G._typeSearch.timer = null;
    return;
  }
  G._typeSearch.timer = setTimeout(expireTypeSearchInput, timeoutMs);
}

async function runTypeSearchSelection(query, cycleDelta, isRight) {
  isRight = !!isRight;
  const pane = isRight ? G.rp : getTab();
  const entries = pane.entries || [];
  const literalQuery = foldTypeSearchText(query);
  const normalizedQuery = literalQuery.replace(TYPE_SEARCH_SEPARATORS, '');
  if (!entries.length || !normalizedQuery) {
    clearTypeSearchHighlights(isRight);
    return;
  }
  const token = ++G._typeSearch.requestToken;
  const path = pane.path;
  const selection = [...(pane.sel || [])];
  const focus = pane.lastIdx;
  const stillCurrent = () => token === G._typeSearch.requestToken
    && pane === (isRight ? G.rp : getTab()) && pane.path === path && pane.entries === entries
    && !!(G.dualOn && G.lastActivePane === 'right') === isRight
    && pane.lastIdx === focus && pane.sel.size === selection.length && selection.every(index => pane.sel.has(index));
  G._typeSearch.isRight = isRight;
  G._typeSearch.visualQuery = query;
  const needsPinyin = /^[a-z0-9]+$/i.test(normalizedQuery) && entries.some(entry => /[\u3400-\u9fff]/.test(entry.name || ''));
  if (needsPinyin && entries.some(entry => !Array.isArray(entry._pinyinAliases))) {
    showTypeSearchHud(query, 0, 0, isRight, true);
    await ensurePinyinAliases(entries);
    if (!stillCurrent()) return;
  }

  const ranked = [[], [], [], [], []];
  entries.forEach((entry, index) => {
    const rank = typeSearchMatchRank(entry, literalQuery, normalizedQuery);
    if (rank >= 0) ranked[rank].push(index);
  });
  const matches = ranked.flat();
  if (!stillCurrent()) return;

  let matchPos = 0;
  if (cycleDelta && matches.length) {
    const currentPos = matches.indexOf(pane.lastIdx);
    matchPos = currentPos < 0 ? 0 : (currentPos + cycleDelta + matches.length) % matches.length;
  }
  G._typeSearch.matches = matches;
  G._typeSearch.matchPos = matches.length ? matchPos : -1;
  if (matches.length) G._typeSearch.lastQuery = query;
  clearTypeSearchHighlights(isRight);

  if (matches.length) {
    const foundIdx = matches[matchPos];
    pane.sel.clear();
    pane.sel.add(foundIdx);
    pane.lastIdx = foundIdx;
    const listId = isRight ? 'right-file-list' : 'file-list';
    const countId = isRight ? 'right-status-count' : 'status-count';
    renderFiles(pane, listId, countId, null, isRight);
    scrollToVisible(foundIdx);
    updatePreviewForSelection();
  }
  showTypeSearchHud(query, matches.length ? matchPos + 1 : 0, matches.length, isRight, false);
}

async function cycleTypeSearchSelection(delta) {
  const query = G._typeSearch.str || G._typeSearch.lastQuery;
  if (!query) return;
  scheduleTypeSearchReset();
  await runTypeSearchSelection(query, delta, G._typeSearch.isRight);
}
