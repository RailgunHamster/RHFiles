// keyboard.js — customizable keyboard shortcuts + command palette

let _lastMouseX = 0;
let _lastMouseY = 0;
const RIGHT_CTRL_TAP_MAX_MS = 300;
let _rightCtrlTap = null;
RHFilesUI.listen(document,"mousemove", e => { _lastMouseX = e.clientX; _lastMouseY = e.clientY; },undefined,"src.js.keyboard.top.9f7eeb060c8c");
RHFilesUI.listen(document,'pointerdown', () => {
  // A right-Ctrl used for Ctrl+click selection is a modifier, not a menu tap.
  if (_rightCtrlTap) _rightCtrlTap.eligible = false;
}, true,"src.js.keyboard.top.7fda541cbd6d");
RHFilesUI.listen(window,'blur', () => { _rightCtrlTap = null; },undefined,"src.js.keyboard.top.b2b0aa44134d");

const DEFAULT_SHORTCUTS = {
  "nav.up":              ["Backspace", "Alt+ArrowUp"],
  "nav.down":            ["Alt+ArrowDown"],
  "nav.back":            ["Alt+ArrowLeft"],
  "nav.forward":         ["Alt+ArrowRight"],
  "nav.refresh":         ["F5"],
  "nav.address":         ["Ctrl+L", "Alt+D"],
  "nav.open":            ["Enter"],
  "nav.home":            ["Home"],
  "nav.end":             ["End"],
  "file.contextMenu":    ["F9", "ContextMenu", "Shift+F10"],
  "file.copy":           ["Ctrl+C"],
  "file.copyPaths":      ["Ctrl+Shift+C"],
  "file.cut":            ["Ctrl+X"],
  "file.paste":          ["Ctrl+V"],
  "file.delete":         ["Delete"],
  "file.deletePermanently":["Shift+Delete"],
  "file.rename":         ["F2"],
  "file.newFolder":      ["F7"],
  "file.newFile":        ["Ctrl+Shift+N"],
  "file.selectAll":      ["Ctrl+A"],
  "file.invertSelection":["Ctrl+I"],
  "file.properties":     ["Alt+Enter"],
  "file.quicklook":      ["Space"],
  "file.toggleFavorite": ["Ctrl+D"],
  "file.undo":           ["Ctrl+Z"],
  "file.redo":           ["Ctrl+Y"],
  "view.fullscreen":     ["F11"],
  "view.previewFullscreen":["Ctrl+Space"],
  "view.diskUsage":      ["Ctrl+Shift+U"],
  "view.mediaWaterfall": ["Ctrl+Shift+M"],
  "view.dualPane":       ["Ctrl+B"],
  "view.hidden":         ["Ctrl+H"],
  "view.switchPane":     ["Tab"],
  "view.grouping":       ["Ctrl+Shift+H"],
  "window.new":          ["Ctrl+N"],
  "window.pip":          ["Ctrl+Shift+P"],
  "palette":             [],
  "settings":            ["Ctrl+,"],
  "tab.new":             ["Ctrl+T"],
  "tab.close":           ["Ctrl+W"],
  "tab.reopen":          ["Ctrl+Shift+T"],
  "tab.next":            ["Ctrl+Tab"],
  "tab.previous":        ["Ctrl+Shift+Tab"],
  "typeSearch.next":     ["Alt+]"],
  "typeSearch.previous": ["Alt+["],
  "search.toggleScope":  ["Ctrl+Shift+F"],
  "integration.quickSwitch":["Ctrl+G"],
};

if (IS_MAC) {
  for (const action of Object.keys(DEFAULT_SHORTCUTS)) {
    DEFAULT_SHORTCUTS[action] = DEFAULT_SHORTCUTS[action].map(key => key.replace(/^Ctrl\+/, 'Meta+'));
  }
  Object.assign(DEFAULT_SHORTCUTS, {
    'nav.up': ['Meta+ArrowUp'], 'nav.back': ['Meta+['], 'nav.forward': ['Meta+]'],
    'nav.open': ['Meta+ArrowDown', 'Enter'], 'nav.refresh': ['Meta+R'],
    'file.delete': ['Meta+Backspace', 'Delete'], 'file.deletePermanently': ['Meta+Alt+Backspace', 'Shift+Delete'],
    'file.newFolder': ['Meta+Shift+N'], 'file.newFile': ['Meta+Alt+N'],
    'file.properties': ['Meta+I'], 'file.invertSelection': [], 'file.redo': ['Meta+Shift+Z'],
    'view.hidden': ['Meta+Shift+.'], 'view.fullscreen': ['Ctrl+Meta+F'],
    'tab.next': ['Ctrl+Tab'], 'tab.previous': ['Ctrl+Shift+Tab'], 'integration.quickSwitch': [],
  });
}

const ACTION_HANDLERS = {
  "nav.up":              async () => await goUp(),
  "nav.down":            async () => await openActiveSelection(),
  "nav.back":            async () => await goBack(),
  "nav.forward":         async () => await goForward(),
  "nav.refresh":         async () => await refresh(),
  "nav.address":         async () => enterEditMode(G.dualOn && G.lastActivePane === 'right'),
  "nav.open":            async () => await openActiveSelection(),
  "nav.home":            async () => { const isRight = G.lastActivePane === 'right'; const pane = isRight ? G.rp : getTab(); const sel = pane.sel || new Set(); sel.clear(); sel.add(0); pane.lastIdx = 0; const listId = isRight ? "right-file-list" : "file-list"; const countId = isRight ? "right-status-count" : "status-count"; renderFiles(pane, listId, countId, null, isRight); scrollToVisible(0); updatePreviewForSelection(); },
  "nav.end":             async () => { const isRight = G.lastActivePane === 'right'; const pane = isRight ? G.rp : getTab(); const entries = pane.entries || []; const sel = pane.sel || new Set(); sel.clear(); sel.add(entries.length - 1); pane.lastIdx = entries.length - 1; const listId = isRight ? "right-file-list" : "file-list"; const countId = isRight ? "right-status-count" : "status-count"; renderFiles(pane, listId, countId, null, isRight); scrollToVisible(entries.length - 1); updatePreviewForSelection(); },
  "file.contextMenu":   async () => {
    const isRight = G.lastActivePane === 'right';
    const listId = isRight ? "right-file-list" : "file-list";
    const selEl = document.querySelector(`#${listId} .file-row.selected`);
    const anchor = selEl || document.getElementById(listId);
    if (anchor) {
      const r = anchor.getBoundingClientRect();
      showContextMenu(_lastMouseX || r.left + r.width / 2, Math.max(r.top, _lastMouseY), isRight);
    }
  },
  "file.copy":           async () => await copySelected(G.lastActivePane === 'right'),
  "file.copyPaths":      async () => await copySelectedPaths(G.lastActivePane === 'right'),
  "file.cut":            async () => await cutSelected(G.lastActivePane === 'right'),
  "file.paste":          async () => await paste(G.lastActivePane === 'right'),
  "file.delete":         async () => await deleteSelected(G.lastActivePane === 'right'),
  "file.deletePermanently": async () => await deleteSelectedPermanently(G.lastActivePane === 'right'),
  "file.rename":         async () => await renamePrompt(G.lastActivePane === 'right'),
  "file.newFolder":      async () => await newFolder(G.lastActivePane === 'right'),
  "file.newFile":        async () => showNewFileDialog(G.lastActivePane === 'right'),
  "file.selectAll":      async () => selectAll(G.lastActivePane === 'right'),
  "file.invertSelection":async () => invertSelection(G.lastActivePane === 'right'),
  "file.properties":     async () => {
    const isRight = G.lastActivePane === 'right';
    const paths = getSelectedPaths(isRight);
    if (paths.length) await showPropertiesDialog(paths);
  },
  "file.quicklook":      async () => await quicklookSelected(),
  "file.toggleFavorite": async () => await toggleCurrentFolderFavorite(G.lastActivePane === 'right'),
  "file.undo":           async () => await undo(),
  "file.redo":           async () => await redo(),
  "view.fullscreen":     async () => { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen().catch(() => {}); },
  "view.previewFullscreen": async () => togglePreviewFullscreen(),
  "view.diskUsage":      async () => showDiskUsageDialog(),
  "view.mediaWaterfall": async () => openMediaWaterfall(),
  "view.dualPane":       async () => toggleDualPane(),
  "view.hidden":         async () => toggleDotfiles(),
  "view.switchPane":     async () => { if (G.dualOn) { G.lastActivePane = G.lastActivePane === 'right' ? 'left' : 'right'; updatePaneFocusUI(); const targetList = G.lastActivePane === 'right' ? "right-file-list" : "file-list"; document.getElementById(targetList)?.focus(); } },
  "view.grouping":       async () => toggleGroupingMenu(),
  "window.new":          async () => call("open_new_window", {}),
  "window.pip":          async () => { try { const isPip = await call("toggle_pip", {}); G.pipMode = isPip; showNotice(isPip ? t('notice.pipOn') : t('notice.pipOff')); } catch(e) { alert(t('alert.pipFailed', {error: e})); } },
  "tab.new":             async () => addTab(),
  "tab.close":           async () => closeTab(G.lastActivePane === 'right' ? G.activeRpTab : G.activeTab, G.dualOn && G.lastActivePane === 'right'),
  "tab.reopen":          async () => restoreClosedTab(),
  "tab.next":            async () => switchRelativeTab(1),
  "tab.previous":        async () => switchRelativeTab(-1),
  "typeSearch.next":     async () => cycleTypeSearchSelection(1),
  "typeSearch.previous": async () => cycleTypeSearchSelection(-1),
  "search.toggleScope":  async () => toggleSearchScope(),
  "integration.quickSwitch": async () => showNotice(t('notice.integrationExternalOnly')),
};

const SHORTCUT_BINDING_SCHEMA_VERSION = 2;

function sameShortcutList(value, expected) {
  return Array.isArray(value)
    && value.length === expected.length
    && value.every((shortcut, index) => shortcut === expected[index]);
}

function migrateShortcutBindings(custom) {
  const storedVersion = Number(custom?._schemaVersion || 1);
  delete custom._schemaVersion;
  if (storedVersion < 2) {
    // Settings used to persist every merged default, so exact legacy defaults
    // need a one-time migration while genuinely customized lists stay intact.
    if (sameShortcutList(custom['typeSearch.next'], ['F3'])) {
      custom['typeSearch.next'] = [...DEFAULT_SHORTCUTS['typeSearch.next']];
    }
    if (sameShortcutList(custom['typeSearch.previous'], ['Shift+F3'])) {
      custom['typeSearch.previous'] = [...DEFAULT_SHORTCUTS['typeSearch.previous']];
    }
    saveShortcutBindings(custom);
  }
  return custom;
}

function loadShortcutBindings() {
  try {
    const saved = localStorage.getItem('rhfiles-shortcuts');
    if (saved) {
      const custom = migrateShortcutBindings(JSON.parse(saved));
      const merged = {};
      for (const id in DEFAULT_SHORTCUTS) {
        merged[id] = custom[id] || DEFAULT_SHORTCUTS[id];
      }
      return merged;
    }
  } catch (e) {}
  return JSON.parse(JSON.stringify(DEFAULT_SHORTCUTS));
}

function saveShortcutBindings(bindings) {
  localStorage.setItem('rhfiles-shortcuts', JSON.stringify({
    ...bindings,
    _schemaVersion: SHORTCUT_BINDING_SCHEMA_VERSION,
  }));
  if (typeof scheduleFileDialogIntegrationSync === 'function') {
    scheduleFileDialogIntegrationSync(true);
  }
}

function normalizeKey(e) {
  let parts = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.metaKey) parts.push("Meta");
  if (e.shiftKey) parts.push("Shift");
  if (e.altKey) parts.push("Alt");
  let key = e.key;
  if (IS_MAC && (e.metaKey || e.ctrlKey || e.altKey)) {
    if (/^Key[A-Z]$/.test(e.code || '')) key = e.code.slice(3);
    else key = ({BracketLeft:'[', BracketRight:']', Period:'.', Comma:','})[e.code] || key;
  }
  if (key === "Del") key = "Delete";
  if (key === " ") key = "Space";
  if (key === ",") key = ",";
  if (!["Control", "Shift", "Alt", "Meta"].includes(key)) {
    if (key.length === 1) key = key.length === 1 ? key.toUpperCase() : key;
    parts.push(key);
  }
  return parts.join("+");
}

function findActionForBinding(bindings, combo) {
  for (const actionId in bindings) {
    if (bindings[actionId].includes(combo)) return actionId;
  }
  return null;
}

function findActionForKeyboardEvent(bindings, event) {
  let actionId = findActionForBinding(bindings, normalizeKey(event));
  // Ctrl is often still physically down immediately after Ctrl+click
  // multi-selection. Preserve Shift so Shift+Delete still means permanent delete.
  if (!actionId && event.key === 'Delete' && event.ctrlKey && !event.altKey) {
    actionId = findActionForBinding(bindings, event.shiftKey ? 'Shift+Delete' : 'Delete');
  }
  return actionId;
}

function showKeyboardContextMenu() {
  const isRight = G.lastActivePane === 'right';
  const listId = isRight ? "right-file-list" : "file-list";
  const selectedRow = document.querySelector(`#${listId} .file-row.selected`);
  const anchor = selectedRow || document.getElementById(listId);
  if (!anchor) return;
  const rect = anchor.getBoundingClientRect();
  showContextMenu(_lastMouseX || rect.left + rect.width / 2, Math.max(rect.top, _lastMouseY), isRight);
}

let _shortcutBindings = null;

function getShortcutBindings() {
  if (!_shortcutBindings) _shortcutBindings = loadShortcutBindings();
  return _shortcutBindings;
}

RHFilesUI.listen(document,"keydown", async e => {
  if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.tagName === "SELECT") {
    if (e.key === "Escape") e.target.blur();
    if (e.target.id === "palette-input") return;
    if (e.target.classList.contains("shortcut-recorder")) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") { e.target.value = e.target.dataset.original || ""; e.target.classList.remove("shortcut-recorder"); e.target.blur(); return; }
      if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return;
      const combo = normalizeKey(e);
      if (combo) {
        e.target.value = combo;
        e.target.dataset.original = combo;
        const actionId = e.target.dataset.action;
        const idx = parseInt(e.target.dataset.index);
        if (actionId) {
          const bindings = getShortcutBindings();
          if (!bindings[actionId]) bindings[actionId] = [];
          bindings[actionId][idx] = combo;
          saveShortcutBindings(bindings);
          _shortcutBindings = bindings;
        }
        e.target.classList.remove("shortcut-recorder");
        e.target.blur();
      }
      return;
    }
    return;
  }

  const anyDialogOpen = document.querySelector('.app-confirm-overlay, .overlay[style*="display: flex"], .overlay[style*="display:flex"]');
  if (anyDialogOpen) return;

  if (e.key === "Control" && e.location === 2) {
    if (!e.repeat) _rightCtrlTap = { downAt: performance.now(), eligible: true };
    else if (_rightCtrlTap) _rightCtrlTap.eligible = false;
    return;
  }
  if (_rightCtrlTap) _rightCtrlTap.eligible = false;

  const bindings = getShortcutBindings();
  const actionId = findActionForKeyboardEvent(bindings, e);
  if (actionId) {
    e.preventDefault();
    if (actionId.startsWith('file.')) resetTypeSearch();

    if (actionId === "palette") { openCommandPalette(); return; }
    if (actionId === "settings") { openSettings(); return; }

    if (actionId === "nav.open") {
      const isRight = G.lastActivePane === 'right';
      const pane = isRight ? G.rp : getTab();
      const entries = pane.entries || [];
      const sel = pane.sel || new Set();
      const indices = [...sel];
      const focusedIndex = indices.length ? indices[indices.length - 1] : -1;
      if (indices.length === 1 && entries[focusedIndex]) {
        if(entries[focusedIndex].recycle_id){await recycleInspect(entries[focusedIndex],pane);return;}
        if (IS_MAC) { await activateEntry(entries[focusedIndex], isRight, focusedIndex); return; }
        if (entries[focusedIndex].is_dir) {
          if (isRight) rpNavigateTo(entries[focusedIndex].path);
          else await navigateTo(entries[focusedIndex].path);
        }
        else openFileHandler(entries[focusedIndex].path);
      }
      return;
    }

    const handler = ACTION_HANDLERS[actionId];
    if (handler) await handler();
    return;
  }

  const gridLayout = G.layout === 'cards' || G.layout === 'thumbnails';
  if (e.key === "ArrowDown" || e.key === "ArrowUp" || (gridLayout && (e.key === "ArrowLeft" || e.key === "ArrowRight"))) {
    e.preventDefault();
    moveFileSelectionByArrow(e.key, { extend: e.shiftKey, additive: e.ctrlKey || (IS_MAC && e.metaKey) });
  }

  if (e.key === "Escape") {
    if (document.body.classList.contains('preview-fullscreen-active')) { e.preventDefault(); togglePreviewFullscreen(false); return; }
    if (G._typeSearch.str || G._typeSearch.lastQuery) resetTypeSearch();
    return;
  }

  if (!e.isComposing && e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
    e.preventDefault();
    const char = e.key.normalize('NFKC').toLocaleLowerCase();
    const isRight = G.lastActivePane === 'right';
    if (G._typeSearch.str && G._typeSearch.isRight !== isRight) resetTypeSearch();
    const pane = isRight ? G.rp : getTab();
    const entries = pane.entries || [];
    if (!entries.length) return;
    const repeatsSingleKey = G._typeSearch.str.length === 1 && G._typeSearch.str === char;
    if (!repeatsSingleKey) G._typeSearch.str += char;
    scheduleTypeSearchReset();
    await runTypeSearchSelection(G._typeSearch.str, repeatsSingleKey ? 1 : 0, isRight);
  }
},undefined,"src.js.keyboard.top.1ed4e9f445ad");

RHFilesUI.listen(document,'keyup', e => {
  if (e.key !== 'Control' || e.location !== 2) return;
  const tap = _rightCtrlTap;
  _rightCtrlTap = null;
  if (!tap || !tap.eligible || performance.now() - tap.downAt > RIGHT_CTRL_TAP_MAX_MS) return;
  e.preventDefault();
  showKeyboardContextMenu();
},undefined,"src.js.keyboard.top.aa664398606b");

function visibleGridColumnCount(list) {
  const grid = list?.querySelector('.card-grid, .thumbnail-grid');
  const items = grid ? [...grid.querySelectorAll(':scope > .file-row[data-index]')] : [];
  if (items.length < 2) return 1;
  const firstTop = items[0].offsetTop;
  const count = items.findIndex(item => Math.abs(item.offsetTop - firstTop) > 1);
  return count < 0 ? items.length : Math.max(1, count);
}

function gridNavigationIndex(current, key, count, columns) {
  if (!count) return -1;
  if (current < 0 || current >= count) return key === 'ArrowUp' ? count - 1 : 0;
  if (key === 'ArrowLeft') return Math.max(0, current - 1);
  if (key === 'ArrowRight') return Math.min(count - 1, current + 1);
  if (key === 'ArrowUp') return current - columns >= 0 ? current - columns : current;
  if (key === 'ArrowDown') return current + columns < count ? current + columns : Math.min(count - 1, current);
  return current;
}

function applyArrowFileSelection(pane, current, next, extend = false, additive = false) {
  const sel = pane.sel ||= new Set();
  if (extend) {
    let range = pane._keyboardRange;
    // Mouse selection, navigation, sorting and refresh must not reuse an old anchor.
    if (!range || range.entries !== pane.entries || range.path !== pane.path || range.focus !== current ||
        range.additive !== additive || range.selection.length !== sel.size || !range.selection.every(i => sel.has(i))) {
      range = { entries: pane.entries, path: pane.path, anchor: current >= 0 && current < pane.entries.length ? current : next,
        additive, base: additive ? [...sel] : [] };
    }
    sel.clear();
    for (const index of range.base) sel.add(index);
    for (let index = Math.min(range.anchor, next); index <= Math.max(range.anchor, next); index++) sel.add(index);
    range.focus = next;
    range.selection = [...sel];
    pane._keyboardRange = range;
  } else {
    pane._keyboardRange = null;
    sel.clear();
    sel.add(next);
  }
  pane.lastIdx = next;
}

function moveFileSelectionByArrow(key, { extend = false, additive = false } = {}) {
  resetTypeSearch();
  const isRight = G.dualOn && G.lastActivePane === 'right';
  const owner = isRight ? G.rp : getTab();
  const pane = activeColumnSelection(owner)?.state || owner;
  const entries = pane.entries || [];
  if (!entries.length) return;
  const listId = isRight ? 'right-file-list' : 'file-list';
  const list = document.getElementById(listId);
  const selected = [...(pane.sel || [])];
  const current = pane.lastIdx >= 0 ? pane.lastIdx : (selected.length ? selected[selected.length - 1] : -1);
  const isGrid = !(typeof isRecyclePath==='function'&&isRecyclePath(pane.path))&&(G.layout === 'cards' || G.layout === 'thumbnails');
  const columns = isGrid ? visibleGridColumnCount(list) : 1;
  const next = gridNavigationIndex(current, key, entries.length, columns);
  if (next < 0) return;
  applyArrowFileSelection(pane, current, next, extend, additive);
  if (pane !== owner) {
    paintColumnSelection(owner, isRight);
    list?.querySelector(`.column-item.selected[data-column-index="${next}"]`)?.scrollIntoView({block:'nearest', inline:'nearest'});
    updatePreviewForSelection();
    return;
  }
  renderFiles(pane, listId, isRight ? 'right-status-count' : 'status-count', isRight ? null : 'status-selection', isRight);
  scrollToVisible(next);
  updatePreviewForSelection();
}

function scrollToVisible(index, isRight) {
  const right = typeof isRight === 'boolean' ? isRight : G.lastActivePane === 'right';
  const listId = right ? "right-file-list" : "file-list";
  const list = document.getElementById(listId);
  if (!list) return null;
  const pane = right ? G.rp : getTab();
  if (pane && window.RHWorkspace?.active()) {
    pane._workspaceReveal = index;
    RHWorkspace.invalidate();
  }
  const isRecycle = typeof isRecyclePath === 'function' && isRecyclePath(pane?.path);
  if (G.layout === 'details' && !isRecycle && typeof list._revealFileIndex === 'function') {
    return list._revealFileIndex(index);
  }
  if (G.layout !== 'details' || isRecycle) {
    const target = list.querySelector(`[data-index="${index}"]`);
    if (target) {
      const listRect = list.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      if (targetRect.top < listRect.top || targetRect.bottom > listRect.bottom ||
          targetRect.left < listRect.left || targetRect.right > listRect.right) {
        target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      return target;
    }
  }
  let rowH = detailsRowHeight(list);
  if (G.layout === "cards") rowH = CARD_ROW_H;
  const targetTop = index * rowH;
  if (targetTop < list.scrollTop || targetTop > list.scrollTop + list.clientHeight - rowH) {
    list.scrollTop = Math.max(0, targetTop - list.clientHeight / 2);
  }
  return list.querySelector(`[data-index="${index}"]`);
}

// --- command palette ---
let COMMANDS = [];

function initCommands() {
  COMMANDS = [
  { id:"nav.back", label: t('cmd.goBack'), action: goBack, keys:() => getShortcutBindings()["nav.back"]?.[0] },
  { id:"nav.forward", label: t('cmd.goForward'), action: goForward, keys:() => getShortcutBindings()["nav.forward"]?.[0] },
  { id:"nav.up", label: t('cmd.goUp'), action: goUp, keys:() => getShortcutBindings()["nav.up"]?.[0] },
  { id:"nav.down", label: t('cmd.openInto'), action: async () => await openActiveSelection(), keys:() => getShortcutBindings()["nav.down"]?.[0] },
  { id:"nav.refresh", label: t('cmd.refresh'), action: refresh, keys:"F5" },
  { id:"nav.address", label: t('cmd.focusAddress'), action: () => enterEditMode(G.dualOn && G.lastActivePane === 'right'), keys:"Ctrl+L" },
  { id:"file.newFolder", label: t('cmd.newFolder'), action: newFolder, keys:"F7" },
  { id:"file.copy", label: t('cmd.copy'), action: copySelected, keys:"Ctrl+C" },
  { id:"file.copyPaths", label: t('cmd.copyPaths'), action: copySelectedPaths, keys:() => getShortcutBindings()["file.copyPaths"]?.[0] },
  { id:"file.cut", label: t('cmd.cut'), action: cutSelected, keys:"Ctrl+X" },
  { id:"file.paste", label: t('cmd.paste'), action: paste, keys:"Ctrl+V" },
  { id:"file.rename", label: t('cmd.rename'), action: renamePrompt, keys:"F2" },
  { id:"file.contextMenu", label: t('cmd.contextMenu'), action: () => {
    const isRight = G.lastActivePane === 'right';
    const listId = isRight ? "right-file-list" : "file-list";
    const selEl = document.querySelector(`#${listId} .file-row.selected`) || document.getElementById(listId);
    if (selEl) { const r = selEl.getBoundingClientRect(); showContextMenu(r.left + r.width / 2, r.top + r.height / 2, isRight); }
  }, keys:() => getShortcutBindings()["file.contextMenu"]?.[0] },
  { id:"file.delete", label: t('cmd.delete'), action: deleteSelected, keys:"Delete" },
  { id:"file.deletePermanently", label: t('cmd.deletePermanently'), action: deleteSelectedPermanently, keys:"Shift+Delete" },
  { id:"file.selectAll", label: t('cmd.selectAll'), action: selectAll, keys:"Ctrl+A" },
  { id:"file.batchRename", label: t('cmd.batchRename'), action: openBatchRename },
  { id:"file.properties", label: t('cmd.properties'), action: () => showPropertiesDialog(getSelectedPaths()), keys:"Alt+Enter" },
  { id:"file.tags", label: t('cmd.manageTags'), action: openTagDialog },
  { id:"view.theme", label: t('cmd.toggleTheme'), action: toggleTheme },
  { id:"view.preview", label: t('cmd.togglePreview'), action: togglePreviewPane },
  { id:"view.previewFullscreen", label: t('cmd.previewFullscreen'), action: togglePreviewFullscreen, keys:"Ctrl+Space" },
  { id:"view.diskUsage", label: t('cmd.diskUsage'), action: showDiskUsageDialog, keys:"Ctrl+Shift+U" },
  { id:"view.mediaWaterfall", label: t('cmd.mediaWaterfall'), action: () => openMediaWaterfall(), keys:"Ctrl+Shift+M" },
  { id:"view.dualPane", label: t('cmd.toggleDualPane'), action: toggleDualPane, keys:"Ctrl+B" },
  { id:"view.hidden", label: t('cmd.toggleHidden'), action: toggleDotfiles, keys:"Ctrl+H" },
  { id:"view.hiddenAttr", label: t('cmd.toggleHiddenAttr'), action: toggleHiddenAttr },
  { id:"view.system", label: t('cmd.toggleSystem'), action: toggleSystem },
  { id:"view.layout.details", label: t('cmd.layoutDetails'), action: () => setLayout("details") },
  { id:"view.layout.thumbnails", label: t('cmd.layoutThumbnails'), action: () => setLayout("thumbnails") },
  { id:"view.layout.cards", label: t('cmd.layoutCards'), action: () => setLayout("cards") },
  { id:"view.layout.columns", label: t('cmd.layoutColumns'), action: () => setLayout("columns") },
  { id:"file.invertSelection", label: t('cmd.invertSelection'), action: invertSelection, keys:"Ctrl+I" },
  { id:"file.undo", label: t('cmd.undo'), action: undo, keys:"Ctrl+Z" },
  { id:"file.redo", label: t('cmd.redo'), action: redo, keys:"Ctrl+Y" },
  { id:"file.newFile", label: t('cmd.newFile'), action: showNewFileDialog, keys:"Ctrl+Shift+N" },
  { id:"view.fullscreen", label: t('cmd.fullscreen'), action: () => { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen().catch(()=>{}); }, keys:"F11" },
  { id:"view.switchPane", label: t('cmd.switchPane'), action: () => { if (G.dualOn) { G.lastActivePane = G.lastActivePane === 'right' ? 'left' : 'right'; updatePaneFocusUI(); } }, keys:"Tab" },
  { id:"view.grouping", label: t('cmd.toggleGrouping'), action: toggleGroupingMenu, keys:"Ctrl+Shift+H" },
  { id:"file.quicklook", label: t('cmd.quickLook'), action: quicklookSelected, keys:"Space" },
  { id:"file.toggleFavorite", label: t('cmd.toggleFavorite'), action: () => toggleCurrentFolderFavorite(G.lastActivePane === 'right'), keys:"Ctrl+D" },
  { id:"tab.next", label: t('cmd.nextTab'), action: () => switchRelativeTab(1), keys:"Ctrl+Tab" },
  { id:"tab.previous", label: t('cmd.previousTab'), action: () => switchRelativeTab(-1), keys:"Ctrl+Shift+Tab" },
  { id:"tab.reopen", label: t('cmd.reopenTab'), action: restoreClosedTab, keys:"Ctrl+Shift+T" },
  { id:"search.toggleScope", label: t('cmd.toggleSearchScope'), action: toggleSearchScope, keys:"Ctrl+Shift+F" },
  { id:"window.new", label: t('cmd.newWindow'), action: () => call("open_new_window", {}), keys:"Ctrl+N" },
  { id:"window.pip", label: t('cmd.togglePip'), action: async () => { try { const isPip = await call("toggle_pip", {}); G.pipMode = isPip; showNotice(isPip ? t('notice.pipOn') : t('notice.pipOff')); } catch(e) {} }, keys:"Ctrl+Shift+P" },
  { id:"settings", label: t('cmd.settings'), action: openSettings, keys:"Ctrl+," },
  { id:"data.export", label: t('cmd.exportData'), action: exportAllData },
  { id:"data.import", label: t('cmd.importData'), action: importAllData },
  ];
}

function openCommandPalette() {
  const overlay = document.getElementById("command-palette");
  overlay.style.display = "flex";
  const input = document.getElementById("palette-input");
  input.value = "";
  input.focus();
  filterPalette();
}

function closeCommandPalette() {
  document.getElementById("command-palette").style.display = "none";
}

function filterPalette() {
  const query = document.getElementById("palette-input").value.toLowerCase();
  const list = document.getElementById("palette-list");
  const filtered = COMMANDS.filter(c => c.label.toLowerCase().includes(query));
  list.innerHTML = filtered.map((c, i) => {
    const keyStr = typeof c.keys === 'function' ? c.keys() : c.keys;
    return `<div class="palette-item${i===0?' active':''}" onclick="executePalette(${COMMANDS.indexOf(c)})">
      ${esc(c.label)} ${keyStr ? `<span class="pi-shortcut">${esc(keyStr)}</span>` : ''}
    </div>`;
  }).join("");
  document.querySelectorAll(".palette-item").forEach(el => {
    RHFilesUI.listen(el,"mouseenter", () => {
      document.querySelectorAll(".palette-item").forEach(e => e.classList.remove("active"));
      el.classList.add("active");
    },undefined,"src.js.keyboard.filterPalette.03a4c0bcb50f");
  });
}

function executePalette(idx) {
  closeCommandPalette();
  if (COMMANDS[idx]) {
    const cmd = COMMANDS[idx];
    if (cmd.action) cmd.action();
  }
}

RHFilesUI.listen(document.getElementById("palette-input"),"keydown", e => {
  if (e.key === "Escape") { e.preventDefault(); closeCommandPalette(); }
  if (e.key === "ArrowDown") {
    e.preventDefault();
    const items = document.querySelectorAll(".palette-item");
    const active = document.querySelector(".palette-item.active");
    const idx = active ? Math.min(Array.from(items).indexOf(active) + 1, items.length - 1) : 0;
    items.forEach(el => el.classList.remove("active"));
    if (items[idx]) { items[idx].classList.add("active"); items[idx].scrollIntoView({block:"nearest"}); }
  }
  if (e.key === "ArrowUp") {
    e.preventDefault();
    const items = document.querySelectorAll(".palette-item");
    const active = document.querySelector(".palette-item.active");
    const idx = active ? Math.max(Array.from(items).indexOf(active) - 1, 0) : 0;
    items.forEach(el => el.classList.remove("active"));
    if (items[idx]) { items[idx].classList.add("active"); items[idx].scrollIntoView({block:"nearest"}); }
  }
  if (e.key === "Enter") {
    e.preventDefault();
    const items = document.querySelectorAll(".palette-item");
    const active = document.querySelector(".palette-item.active");
    if (active) {
      const cmdIdx = COMMANDS.findIndex(c => c.label === active.textContent.trim().replace(/\s+[A-Z].*$/, ""));
      if (cmdIdx >= 0) executePalette(cmdIdx);
    }
  }
},undefined,"src.js.keyboard.top.6d3c1cedcc29");
