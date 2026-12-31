// tabs.js — tab management + breadcrumb navigation

function tabName(path) {
  if (path === "home://") return t('nav.home');
  if (typeof isRecyclePath==='function'&&isRecyclePath(path)) return typeof recycleLocationLabel==='function'?recycleLocationLabel(path):t('recycle.title');
  return displayPath(path);
}

function tabTooltip(path) {
  if (path === "home://") return t('nav.home');
  if (typeof isRecyclePath==='function'&&isRecyclePath(path)) return (typeof recycleLocationLabel==='function'?recycleLocationLabel(path):t('recycle.title'))+' · '+path;
  return displayPath(path);
}

let _tabTailFrame = 0;
const _tabTailRoots = new Set();
function revealTabLabelTails(root) {
  _tabTailRoots.add(root || document);
  if (_tabTailFrame) return;
  _tabTailFrame = requestAnimationFrame(() => {
    _tabTailFrame = 0;
    _tabTailRoots.forEach(scope => {
      scope.querySelectorAll('.tab-label').forEach(label => {
        const clipped = label.scrollWidth > label.clientWidth + 1;
        label.classList.toggle('tail-clipped', clipped);
        label.scrollLeft = clipped ? label.scrollWidth : 0;
      });
    });
    _tabTailRoots.clear();
  });
}

function folderLayoutKey(path) {
  const raw = String(path || '').trim();
  if (!raw || raw === 'home://' || (typeof isRecyclePath === 'function' && isRecyclePath(raw))) return '';
  if (/^rhfiles-device:\/\//i.test(raw) || /^remote:\/\//i.test(raw)) {
    return raw.replace(/\/+$/, '');
  }
  const norm = typeof normalizeWindowsPathInput === 'function' ? normalizeWindowsPathInput(raw) : raw.replace(/\//g, '\\');
  if (/^[A-Za-z]:\\?$/.test(norm)) return norm.slice(0, 2).toLowerCase() + '\\';
  return norm.replace(/\\+$/, '').toLowerCase();
}

function saveFolderLayout(path, layout) {
  try {
    const key = folderLayoutKey(path);
    if (!key) return;
    const normalized = normalizeLayout(layout);
    const data = JSON.parse(localStorage.getItem('rhfiles-folder-layouts') || '{}');
    data[key] = normalized;
    if (path && path !== key && Object.prototype.hasOwnProperty.call(data, path)) {
      delete data[path];
    }
    localStorage.setItem('rhfiles-folder-layouts', JSON.stringify(data));
  } catch (e) {}
}

function loadFolderLayout(path) {
  try {
    const key = folderLayoutKey(path);
    if (!key) return null;
    const data = JSON.parse(localStorage.getItem('rhfiles-folder-layouts') || '{}');
    let stored = data[key] || data[path] || null;
    if (!stored && /^[a-z]:\\/i.test(key) && !/^[a-z]:\\$/i.test(key)) {
      let cur = key;
      while (true) {
        const lastSep = cur.lastIndexOf('\\');
        if (lastSep <= 2) break;
        cur = cur.slice(0, lastSep);
        if (data[cur]) {
          stored = data[cur];
          break;
        }
      }
    }
    if (stored === 'icons') {
      stored = 'cards';
      data[key] = 'cards';
      localStorage.setItem('rhfiles-folder-layouts', JSON.stringify(data));
    }
    return stored ? normalizeLayout(stored) : null;
  } catch (e) { return null; }
}

function applyFolderLayout(path, entries) {
  const key = folderLayoutKey(path);
  if (!key) return;
  let targetLayout = loadFolderLayout(path);
  if (!targetLayout) {
    if (G.settings?.adaptiveLayout !== false && Array.isArray(entries) && entries.length > 0) {
      targetLayout = detectAdaptiveLayout(entries);
    }
    if (!targetLayout) {
      targetLayout = normalizeLayout(G.settings?.defaultLayout || 'details');
    }
  }
  if (targetLayout && targetLayout !== G.layout) {
    G.layout = targetLayout;
    localStorage.setItem('rhfiles-layout', targetLayout);
    document.querySelectorAll('.layout-btn').forEach(b => b.classList.toggle('active', b.dataset.layout === targetLayout));
  }
}

function tabPinIndicator() {
  return `<span class="tab-pin" title="${esc(t('tab.pinned'))}" aria-hidden="true">
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M5.2 1.8h5.6l-.72 3.06 1.72 1.88v1.18H8.7v4.8L8 14l-.7-1.28v-4.8H4.2V6.74l1.72-1.88L5.2 1.8Z" fill="currentColor"/></svg>
  </span>`;
}

function renderTabMarkup(tab, isRight, index, tabs) {
  const activeId = isRight ? G.activeRpTab : G.activeTab;
  const pane = isRight ? 'right' : 'left';
  const pinned = tab.pinned === true;
  const boundary = pinned && tabs[index + 1]?.pinned !== true;
  const closeButton = pinned ? '' : `<button class="tab-close" onclick="event.stopPropagation();closeTab(${tab.id},${isRight})">&times;</button>`;
  // No native title attribute: the rich hover preview card below is the only
  // tooltip, so two competing bubbles never stack on the same tab.
  return `<div class="tab ${tab.id===activeId?'active':''} ${pinned?'pinned':''} ${boundary?'pinned-boundary':''}" data-tab-id="${tab.id}" data-pane="${pane}" data-pinned="${pinned}" onclick="${isRight?'switchRightTab':'switchTab'}(${tab.id})" onauxclick="if(event.button===1)closeTab(${tab.id},${isRight})">
    ${pinned ? tabPinIndicator() : ''}<span class="tab-label">${esc(tabName(tab.path))}</span>${closeButton}
  </div>`;
}

function normalizePinnedTabOrder(tabs) {
  if (!Array.isArray(tabs) || tabs.length < 2) return tabs;
  const ordered = [...tabs.filter(tab => tab.pinned === true), ...tabs.filter(tab => tab.pinned !== true)];
  tabs.splice(0, tabs.length, ...ordered);
  return tabs;
}

function renderTabs() {
  const bar = document.getElementById("tab-bar");
  if (!bar) return;
  if (_tabReorder?.bar === bar) finishTabReorder();
  const paneBadge = G.dualOn ? `<span class="tab-pane-index" title="${esc(t('pane.left'))}">1</span>` : '';
  bar.innerHTML = paneBadge + G.tabs.map((tab, index) => renderTabMarkup(tab, false, index, G.tabs)).join("") + `<button class="tab-new" onclick="addTab(undefined,false)" title="${t('nav.newTab')}">
    <svg width="10" height="10" viewBox="0 0 12 12"><path d="M6 1v10M1 6h10" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
  </button>`;
  initTabDragDrop(bar, false);
  revealTabLabelTails(bar);
  renderRightTabs();
  initTabPreview();
}

function renderRightTabs() {
  const bar = document.getElementById('right-tab-bar');
  if (!bar) return;
  if (_tabReorder?.bar === bar) finishTabReorder();
  bar.innerHTML = `<span class="tab-pane-index" title="${esc(t('pane.right'))}">2</span>` + G.rpTabs.map((tab, index) => renderTabMarkup(tab, true, index, G.rpTabs)).join('') + `<button class="tab-new" onclick="addTab(undefined,true)" title="${t('nav.newTab')}">
    <svg width="10" height="10" viewBox="0 0 12 12"><path d="M6 1v10M1 6h10" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
  </button>`;
  initTabDragDrop(bar, true);
  revealTabLabelTails(bar);
  initTabPreview();
}

window.addEventListener('resize', () => revealTabLabelTails());

function switchTab(id) {
  G.lastActivePane = 'left';
  if (typeof updatePaneFocusUI === 'function') updatePaneFocusUI();
  if (id === G.activeTab) {
    if (typeof syncDiskUsageWithActiveFolder === 'function') syncDiskUsageWithActiveFolder(getTab()?.path, false);
    if (typeof scheduleFileDialogIntegrationSync === 'function') scheduleFileDialogIntegrationSync();
    return;
  }
  if (typeof resetTypeSearch === 'function') resetTypeSearch();
  hideTabPreview();
  _navigationToken++;
  saveCurrentTabState();
  G.activeTab = id;
  const tab = getTab();
  if (typeof syncDiskUsageWithActiveFolder === 'function') syncDiskUsageWithActiveFolder(tab?.path, false);
  G.sortField = tab.sortF;
  G.sortAsc = tab.sortAsc;
  _updateTabActive();
  _renderTabContent(tab);
  updateSortArrows();
  updateSidebarSelection();
  _refreshTabInBackground(tab);
  if (typeof scheduleFileDialogIntegrationSync === 'function') scheduleFileDialogIntegrationSync();
}

function switchRelativeTab(delta) {
  const isRight = G.dualOn && G.lastActivePane === 'right';
  const tabs = isRight ? G.rpTabs : G.tabs;
  const activeId = isRight ? G.activeRpTab : G.activeTab;
  if (tabs.length < 2) return;
  const current = tabs.findIndex(tab => tab.id === activeId);
  const next = (current + delta + tabs.length) % tabs.length;
  if (isRight) switchRightTab(tabs[next].id);
  else switchTab(tabs[next].id);
}

function _updateTabActive() {
  document.querySelectorAll("#tab-bar .tab").forEach(el => {
    el.classList.toggle("active", parseInt(el.dataset.tabId) === G.activeTab);
  });
}

function _renderTabContent(tab) {
  syncSearchPane();
  if (tab.path === "home://"&&!tab._searchResult) {
    showHomePage();
    renderBreadcrumb(tab.path);
    document.getElementById("path-input").value = tab.path;
    return;
  }
  hideHomePage();
  showFileContent();
  applyFolderLayout(tab.path, tab.entries);
  if(tab._searchResult)renderSearchBreadcrumb(tab._searchResult.query,tab.entries.length,tab._searchResult.scopePath,false);
  else renderBreadcrumb(tab.path);
  document.getElementById("path-input").value = tab.path;
  _applySavedSelection(tab);
  if(tab._searchResult?.error){
    renderSearchFailure(tab._searchResult.query,tab._searchResult.error,false);
  } else if (tab._loaded !== true && !(tab.entries || []).length) {
    renderNavigationLoading(tab.path, false);
  } else {
    renderFiles(tab, "file-list", "status-count", "status-selection");
    updateStatus(tab, "status-count", "status-selection");
  }
  updatePreviewForSelection();
  _applySavedScroll(tab);
}

function addTab(path, isRight) {
  if (isRight === undefined) isRight = G.dualOn && G.lastActivePane === 'right';
  if (isRight) return addRightTab(path);
  path = path || FS_ROOT;
  const t = { id: G.nextTabId++, path, history: [path], historyIdx: 0, entries: [], sel: new Set(), lastIdx: -1, sortF: "name", sortAsc: true, pinned: false, _loaded: false };
  G.tabs.push(t);
  G.activeTab = t.id;
  G.sortField = "name";
  G.sortAsc = true;
  renderTabs();
  updateSortArrows();
  navigateTo(path, false);
}

function selectedTabPaths(tab) {
  if (Array.isArray(tab?._savedSelPaths)) return [...tab._savedSelPaths];
  return [...(tab?.sel || [])].map(index => tab.entries?.[index]?.path).filter(Boolean);
}

async function duplicateTab(tabId, isRight) {
  const tabs = isRight ? G.rpTabs : G.tabs;
  const source = tabs.find(tab => tab.id === tabId);
  const sourceIndex = tabs.indexOf(source);
  if (!source || sourceIndex < 0) return;

  const list = document.getElementById(isRight ? 'right-file-list' : 'file-list');
  if ((!isRight && G.activeTab === tabId) || (isRight && G.activeRpTab === tabId)) {
    if (isRight) source._savedScroll = list?.scrollTop || 0;
    else saveCurrentTabState();
  }
  const selectionPaths = selectedTabPaths(source);
  const duplicate = {
    id: isRight ? G.nextRpTabId++ : G.nextTabId++,
    path: source.path,
    history: [...(source.history || [source.path])],
    entries: [...(source.entries || [])],
    sel: new Set(source.sel || []),
    lastIdx: source.lastIdx ?? -1,
    sortF: source.sortF || 'name',
    sortAsc: source.sortAsc !== false,
    pinned: source.pinned === true,
    _loaded: source._loaded === true,
    _savedScroll: source._savedScroll || 0,
  };
  if (isRight) duplicate.histIdx = Math.max(0, Math.min(source.histIdx ?? 0, duplicate.history.length - 1));
  else {
    duplicate.historyIdx = Math.max(0, Math.min(source.historyIdx ?? 0, duplicate.history.length - 1));
    duplicate._savedSelPaths = selectionPaths;
  }
  tabs.splice(sourceIndex + 1, 0, duplicate);
  if(source._recycle)duplicate._recycle={...source._recycle,items:[...source._recycle.items],loading:false,loadToken:0,report:null};

  if (isRight) {
    G.activeRpTab = duplicate.id;
    G.rp = duplicate;
    G.lastActivePane = 'right';
    renderRightTabs();
    updatePaneFocusUI();
    await rpNavigateTo(duplicate.path, false);
    duplicate.sel.clear();
    selectionPaths.forEach(path => {
      const index = duplicate.entries.findIndex(entry => entry.path === path);
      if (index >= 0) duplicate.sel.add(index);
    });
    duplicate.lastIdx = duplicate.sel.size ? [...duplicate.sel].pop() : -1;
    renderFiles(duplicate, 'right-file-list', 'right-status-count', null, true);
    requestAnimationFrame(() => {
      const target = document.getElementById('right-file-list');
      if (target) target.scrollTop = duplicate._savedScroll || 0;
    });
  } else {
    hideTabPreview();
    _navigationToken++;
    G.activeTab = duplicate.id;
    G.lastActivePane = 'left';
    G.sortField = duplicate.sortF;
    G.sortAsc = duplicate.sortAsc;
    renderTabs();
    _renderTabContent(duplicate);
    updateSortArrows();
    updateSidebarSelection();
    _refreshTabInBackground(duplicate);
  }
  saveTabState();
}

function toggleTabPinned(tabId, isRight) {
  const tabs = isRight ? G.rpTabs : G.tabs;
  const index = tabs.findIndex(tab => tab.id === tabId);
  if (index < 0) return;
  const [tab] = tabs.splice(index, 1);
  tab.pinned = tab.pinned !== true;
  const pinnedCount = tabs.filter(item => item.pinned === true).length;
  tabs.splice(pinnedCount, 0, tab);
  if (isRight) renderRightTabs();
  else renderTabs();
  saveTabState();
}

function snapshotClosedTab(tab, isRight, index) {
  if (!tab) return null;
  const history = [...(tab.history || [tab.path])];
  const historyIdx = isRight
    ? Math.max(0, Math.min(tab.histIdx ?? 0, history.length - 1))
    : Math.max(0, Math.min(tab.historyIdx ?? 0, history.length - 1));
  return {
    isRight: !!isRight,
    index: Math.max(0, index),
    path: tab.path,
    history,
    historyIdx,
    sortF: tab.sortF || 'name',
    sortAsc: tab.sortAsc !== false,
    pinned: tab.pinned === true,
  };
}

function rememberClosedTab(tab, isRight, index) {
  const snapshot = snapshotClosedTab(tab, isRight, index);
  if (!snapshot) return;
  G.closedTabs = Array.isArray(G.closedTabs) ? G.closedTabs : [];
  G.closedTabs.push(snapshot);
  if (G.closedTabs.length > 20) G.closedTabs.shift();
}

function restoreClosedTab() {
  G.closedTabs = Array.isArray(G.closedTabs) ? G.closedTabs : [];
  const snapshot = G.closedTabs.pop();
  if (!snapshot) {
    if (typeof showNotice === 'function') showNotice(t('notice.noClosedTab'));
    return;
  }
  const isRight = snapshot.isRight === true && G.dualOn;
  const tabs = isRight ? G.rpTabs : G.tabs;
  const tab = {
    id: isRight ? G.nextRpTabId++ : G.nextTabId++,
    path: snapshot.path || FS_ROOT,
    history: [...(snapshot.history || [snapshot.path || FS_ROOT])],
    entries: [],
    sel: new Set(),
    lastIdx: -1,
    sortF: snapshot.sortF || 'name',
    sortAsc: snapshot.sortAsc !== false,
    pinned: snapshot.pinned === true,
    _loaded: false,
  };
  if (isRight) tab.histIdx = Math.max(0, Math.min(snapshot.historyIdx ?? 0, tab.history.length - 1));
  else tab.historyIdx = Math.max(0, Math.min(snapshot.historyIdx ?? 0, tab.history.length - 1));
  const index = Math.min(Math.max(0, snapshot.index || 0), tabs.length);
  tabs.splice(index, 0, tab);
  if (isRight) {
    G.activeRpTab = tab.id;
    G.rp = tab;
    G.lastActivePane = 'right';
    renderRightTabs();
    if (typeof updatePaneFocusUI === 'function') updatePaneFocusUI();
    rpNavigateTo(tab.path, false);
  } else {
    hideTabPreview();
    _navigationToken++;
    G.activeTab = tab.id;
    G.lastActivePane = 'left';
    G.sortField = tab.sortF;
    G.sortAsc = tab.sortAsc;
    renderTabs();
    _renderTabContent(tab);
    updateSortArrows();
    if (typeof updateSidebarSelection === 'function') updateSidebarSelection();
    _refreshTabInBackground(tab);
  }
  saveTabState();
}

function closeTab(id, isRight) {
  if (isRight) return closeRightTab(id);
  if (G.tabs.length <= 1) return;
  hideTabPreview();
  _navigationToken++;
  saveCurrentTabState();
  const idx = G.tabs.findIndex(t => t.id === id);
  if (idx < 0) return;
  rememberClosedTab(G.tabs[idx], false, idx);
  G.tabs.splice(idx, 1);
  if (G.activeTab === id) {
    G.activeTab = G.tabs[Math.min(idx, G.tabs.length-1)].id;
    const tab = getTab();
    G.sortField = tab.sortF;
    G.sortAsc = tab.sortAsc;
    renderTabs();
    _renderTabContent(tab);
    updateSortArrows();
    _refreshTabInBackground(tab);
  } else {
    renderTabs();
  }
}

function addRightTab(path) {
  path = path || G.rp?.path || getTab()?.path || FS_ROOT;
  const tab = { id:G.nextRpTabId++, path, history:[path], histIdx:0, entries:[], sel:new Set(), lastIdx:-1, sortF:'name', sortAsc:true, pinned:false, _loaded:false };
  G.rpTabs.push(tab);
  G.activeRpTab = tab.id;
  G.rp = tab;
  G.lastActivePane = 'right';
  renderRightTabs();
  updatePaneFocusUI();
  rpNavigateTo(path, false);
  saveTabState();
}

function switchRightTab(id) {
  if (id === G.activeRpTab) {
    G.lastActivePane = 'right';
    updatePaneFocusUI();
    return;
  }
  const currentList = document.getElementById('right-file-list');
  if (G.rp) G.rp._savedScroll = currentList?.scrollTop || 0;
  const tab = getRightTab(id);
  if (!tab) return;
  G.activeRpTab = id;
  G.rp = tab;
  G.lastActivePane = 'right';
  renderRightTabs();
  updatePaneFocusUI();
  document.getElementById('right-path-input').value = tab.path;
  renderBreadcrumb(tab.path, 'right-breadcrumb', 'right-bc-dropdown', 'right-path-input', true);
  renderFiles(tab, 'right-file-list', 'right-status-count', null, true);
  requestAnimationFrame(() => { if (currentList) currentList.scrollTop = tab._savedScroll || 0; });
  rpNavigateTo(tab.path, false);
  saveTabState();
}

function closeRightTab(id) {
  if (G.rpTabs.length <= 1) return;
  const index = G.rpTabs.findIndex(tab => tab.id === id);
  if (index < 0) return;
  rememberClosedTab(G.rpTabs[index], true, index);
  G.rpTabs.splice(index, 1);
  if (G.activeRpTab === id) {
    const tab = G.rpTabs[Math.min(index, G.rpTabs.length - 1)];
    G.activeRpTab = tab.id;
    G.rp = tab;
    rpNavigateTo(tab.path, false);
  }
  renderRightTabs();
  saveTabState();
}

function tabsKeptAfterCloseOthers(tabs, id) {
  return tabs.filter(tab => tab.id === id || tab.pinned === true);
}

function closableTabIdsToRight(tabs, id) {
  const index = tabs.findIndex(tab => tab.id === id);
  if (index < 0) return new Set();
  return new Set(tabs.slice(index + 1).filter(tab => tab.pinned !== true).map(tab => tab.id));
}

function closeOtherTabs(id, isRight) {
  const target = isRight ? getRightTab(id) : getTab(id);
  if (!target) return;
  const sourceTabs = isRight ? G.rpTabs : G.tabs;
  sourceTabs.forEach((tab, index) => {
    if (tab.id !== id && tab.pinned !== true) rememberClosedTab(tab, isRight, index);
  });
  const keptTabs = tabsKeptAfterCloseOthers(sourceTabs, id);
  if (isRight) {
    G.rpTabs = keptTabs;
    G.activeRpTab = id;
    G.rp = target;
    renderRightTabs();
    rpNavigateTo(target.path, false);
    saveTabState();
    return;
  }
  G.tabs = keptTabs;
  if (G.activeTab !== id) {
    G.activeTab = id;
    G.sortField = target.sortF;
    G.sortAsc = target.sortAsc;
    _renderTabContent(target);
    updateSortArrows();
  }
  renderTabs();
  saveTabState();
}

function closeTabsToRight(id, isRight) {
  const tabs = isRight ? G.rpTabs : G.tabs;
  const activeId = isRight ? G.activeRpTab : G.activeTab;
  const index = tabs.findIndex(tab => tab.id === id);
  if (index < 0 || index === tabs.length - 1) return;
  const removedIds = closableTabIdsToRight(tabs, id);
  if (!removedIds.size) return;
  tabs.forEach((tab, tabIndex) => {
    if (removedIds.has(tab.id)) rememberClosedTab(tab, isRight, tabIndex);
  });
  const keptTabs = tabs.filter(tab => !removedIds.has(tab.id));
  if (isRight) G.rpTabs = keptTabs;
  else G.tabs = keptTabs;
  if (removedIds.has(activeId)) {
    if (isRight) {
      G.activeRpTab = id;
      G.rp = getRightTab(id);
      rpNavigateTo(G.rp.path, false);
    } else {
      G.activeTab = id;
      const target = getTab(id);
      G.sortField = target.sortF;
      G.sortAsc = target.sortAsc;
      _renderTabContent(target);
      updateSortArrows();
    }
  }
  if (isRight) renderRightTabs(); else renderTabs();
  saveTabState();
}

// --- tab state save/restore ---
function saveCurrentTabState() {
  const tab = getTab();
  if (!tab) return;
  const listEl = document.getElementById("file-list");
  tab._savedScroll = listEl ? listEl.scrollTop : 0;
  tab._savedSelPaths = [...(tab.sel || [])].map(i => tab.entries[i]?.path).filter(Boolean);
}

function _applySavedSelection(tab) {
  tab.sel = new Set();
  tab.lastIdx = -1;
  if (tab._savedSelPaths && tab._savedSelPaths.length > 0) {
    tab._savedSelPaths.forEach(p => {
      const idx = tab.entries.findIndex(e => e.path === p);
      if (idx >= 0) tab.sel.add(idx);
    });
    if (tab.sel.size > 0) tab.lastIdx = [...tab.sel].pop();
  }
}

function _applySavedScroll(tab) {
  const listEl = document.getElementById("file-list");
  const scroll = tab._savedScroll || 0;
  delete tab._savedScroll;
  delete tab._savedSelPaths;
  if (listEl && scroll > 0) {
    requestAnimationFrame(() => { listEl.scrollTop = scroll; });
  }
}

// --- background refresh (keeps cached entries fresh without blocking UI) ---
async function _refreshTabInBackground(tab, isRight = false) {
  if (tab.path === "home://" || tab.archivePath || tab._archiveOpening || tab._searchResult) return;
  if(typeof isRecyclePath==='function'&&isRecyclePath(tab.path))return recycleRefresh(tab);
  const isActive = () => isRight ? G.dualOn && G.rp === tab : tab.id === G.activeTab;
  const listId = isRight ? 'right-file-list' : 'file-list';
  const statusId = isRight ? 'right-status-count' : 'status-count';
  const selectionId = isRight ? null : 'status-selection';
  const refreshMeta = force => { if (!isRight) _refreshTabMeta(tab, force); };
  const requestedPath = tab.path;
  const token = (tab._refreshToken || 0) + 1;
  tab._refreshToken = token;
  if (isActive() && tab._loaded !== true && !(tab.entries || []).length) {
    renderNavigationLoading(tab.path, isRight);
  }
  try {
    let entries = await withTimeout(
      typeof listPathEntriesWithDeviceRecycle === 'function'
        ? listPathEntriesWithDeviceRecycle(tab.path, "")
        : listPathEntries(tab.path, ""),
      typeof isDevicePath==='function'&&isDevicePath(tab.path)?50000:10000,
      t('nav.folderLoadTimedOut'),
    );
    if (token !== tab._refreshToken || tab.path !== requestedPath) return;
    if (tab._searchResult || tab.archivePath || tab._archiveOpening) return;
    entries = entries.filter(entryVisible);
    entries = sortEntriesList(entries, tab.sortF, tab.sortAsc);
    const wasLoaded = tab._loaded === true;
    tab._loaded = true;
    if (!_entriesChanged(tab.entries, entries)) {
      tab.entries = entries;
      if (isActive() && !wasLoaded) {
        renderFiles(tab, listId, statusId, selectionId, isRight);
        updateStatus(tab, statusId, selectionId);
      }
      refreshMeta();
      return;
    }
    if (isActive()) {
      const listEl = typeof document !== 'undefined' && typeof document.getElementById === 'function'
        ? document.getElementById(listId)
        : null;
      if (listEl?.querySelector?.('input.rename-input')) {
        listEl._pendingBackgroundRefresh = true;
        return;
      }
    }
    const selPaths = [...(tab.sel || [])].map(i => tab.entries[i]?.path).filter(Boolean);
    tab.entries = entries;
    tab.sel = new Set();
    selPaths.forEach(p => {
      const idx = entries.findIndex(e => e.path === p);
      if (idx >= 0) tab.sel.add(idx);
    });
    tab.lastIdx = tab.sel.size > 0 ? [...tab.sel].pop() : -1;
    if (isActive()) {
      const listEl = document.getElementById(listId);
      const savedScroll = listEl ? listEl.scrollTop : 0;
      if (typeof refreshColumnRoot !== 'function' || !refreshColumnRoot(tab, listId)) {
        renderFiles(tab, listId, statusId, selectionId, isRight);
      }
      updateStatus(tab, statusId, selectionId);
      if (listEl) listEl.scrollTop = savedScroll;
    }
    refreshMeta(true);
  } catch (error) {
    if (token !== tab._refreshToken || tab.path !== requestedPath) return;
    tab._loaded = false;
    if (isActive()) renderNavigationError(tab.path, error, isRight);
    if (typeof reportStartupIssue === 'function') reportStartupIssue('tab-background-refresh', error);
  }
}

function _refreshTabMeta(tab, force) {
  if(typeof isRecyclePath==='function'&&isRecyclePath(tab.path))return;
  // A pending refresh may finish after the user switches tabs. Its entries can
  // be cached, but the tree/status belong to the currently displayed tab.
  if (tab.id !== G.activeTab) return;
  const now = Date.now();
  if (!force && tab._metaRefreshAt && now - tab._metaRefreshAt < 15000) {
    G._watchSnapshot = null;
    return;
  }
  tab._metaRefreshAt = now;
  loadTree(tab.path, false);
  loadGitStatus(tab.path);
  if (typeof loadSvnStatus === 'function') loadSvnStatus(tab.path);
  G._watchSnapshot = null;
}

function _entriesChanged(oldE, newE) {
  if (oldE.length !== newE.length) return true;
  for (let i = 0; i < oldE.length; i++) {
    if (['path', 'name', 'size', 'modified_ts', 'modified', 'is_dir'].some(key => oldE[i][key] !== newE[i][key])) return true;
  }
  return false;
}

// --- reorder tabs within the window ---
// Keep the source alive until the new WebView actually navigates to this path.
// Creating a Tauri window alone does not mean its initial folder was readable.
const tabTransfers = new WeakSet();
async function detachWorkspaceTab(id, right, x, y) {
  if (!invoke || typeof BroadcastChannel !== 'function') return false;
  const list = () => right ? G.rpTabs : G.tabs;
  const tab = list().find(item => item.id === id);
  if (!tab?.path || tabTransfers.has(tab)) return false;
  const path = tab.path, token = crypto.randomUUID();
  const bus = new BroadcastChannel('rhfiles-tab-' + token);
  tabTransfers.add(tab);
  let timer;
  try {
    const ready = new Promise(resolve => {
      bus.onmessage = event => resolve(event.data);
      timer = setTimeout(() => resolve(null), 30000);
    });
    const label = await call('open_new_window', {initialPath:path, transfer:{
      token, source:G.windowLabel, x, y, sortF:tab.sortF || 'name',
      sortAsc:tab.sortAsc !== false, pinned:tab.pinned === true,
    }});
    if (!label) return false;
    const ack = await ready;
    if (ack?.label !== label || ack.path !== path || !ack.loaded ||
        !list().includes(tab) || tab.path !== path || tab.id !== id) return false;
    // Only the primary pane can navigate to the virtual Home page.
    if (list().length === 1) addTab(right ? (G.homeDirPath || FS_ROOT) : "home://", right);
    closeTab(id, right);
    saveTabState();
    return true;
  } catch (error) {
    if (typeof showNotice === 'function') showNotice(String(error));
    return false;
  } finally {
    clearTimeout(timer);
    bus.close();
    tabTransfers.delete(tab);
  }
}

function outsideTabWindow(x, y) {
  return x < 0 || x >= innerWidth || y < 0 || y >= innerHeight;
}

let _tabReorder = null;
let _suppressTabReorderClick = false;

function tabReorderTarget(drag, x, y) {
  // Pointer capture keeps the gesture on the source. Hit-test the actual
  // coordinates to find the tab underneath it, including on wrapped rows.
  const tab = document.elementFromPoint(x, y)?.closest('.tab');
  if (!tab || tab === drag.source || tab.parentElement !== drag.bar ||
      tab.dataset.pinned !== drag.source.dataset.pinned) return null;
  const rect = tab.getBoundingClientRect();
  return {tab, after: x >= rect.left + rect.width / 2};
}

function updateTabReorderIndicator(drag, target) {
  if (drag.target?.tab === target?.tab && drag.target?.after === target?.after) return;
  drag.target?.tab.classList.remove('drag-over-before', 'drag-over-after');
  drag.target = target;
  if (target) target.tab.classList.add(target.after ? 'drag-over-after' : 'drag-over-before');
}

function finishTabReorder(event) {
  const drag = _tabReorder;
  if (!drag) return;
  _tabReorder = null;
  if (!drag.active && (!event || Math.hypot(event.clientX-drag.startX, event.clientY-drag.startY) < 5)) return;
  drag.ghost?.remove();
  const target = event ? tabReorderTarget(drag, event.clientX, event.clientY) : null;
  cancelAnimationFrame(drag.frame);
  updateTabReorderIndicator(drag, null);
  drag.source.classList.remove('dragging');
  drag.bar.classList.remove('tab-reordering');
  if (drag.source.hasPointerCapture(drag.pointerId)) drag.source.releasePointerCapture(drag.pointerId);
  const isRight = drag.source.dataset.pane === 'right';
  if (event && outsideTabWindow(event.clientX,event.clientY)) {
    void detachWorkspaceTab(Number(drag.source.dataset.tabId), isRight, event.clientX, event.clientY);
    return;
  }
  if (!target) return;
  const tabs = isRight ? G.rpTabs : G.tabs;
  if (!reorderTabsByDrop(tabs, Number(drag.source.dataset.tabId), Number(target.tab.dataset.tabId), target.after)) return;
  if (isRight) renderRightTabs(); else renderTabs();
  saveTabState();
}

RHFilesUI.listen(window,'pointerdown', event => {
  if (event.button !== 0 || !event.isPrimary) return;
  finishTabReorder();
  _suppressTabReorderClick = false;
  if (event.target.closest?.('button')) return;
  const source = event.target.closest?.('.tab');
  const bar = source?.parentElement;
  if (bar?.id !== 'tab-bar' && bar?.id !== 'right-tab-bar') return;
  if (event.isTrusted && event.pointerType === 'mouse') {
    try { source.setPointerCapture(event.pointerId); } catch {}
  }
  _tabReorder = {
    source, bar, pointerId:event.pointerId, startX:event.clientX, startY:event.clientY,
    active:false, frame:0, target:null,
  };
},true,'desktop.tabs.reorder.pointerdown');

RHFilesUI.listen(window,'pointermove', event => {
  const drag = _tabReorder;
  if (!drag || event.pointerId !== drag.pointerId) return;
  if (event.buttons !== 1 || !drag.source.isConnected) {
    finishTabReorder();
    return;
  }
  const x = event.clientX, y = event.clientY;
  if (!drag.active) {
    if (Math.hypot(x - drag.startX, y - drag.startY) < 5) return;
    drag.active = true;
    _suppressTabReorderClick = true;
    if (event.isTrusted && !drag.source.hasPointerCapture(event.pointerId)) {
      try { drag.source.setPointerCapture(event.pointerId); } catch {}
    }
    hideTabPreview();
    const bounds = drag.source.getBoundingClientRect();
    drag.dx = drag.startX - bounds.left;
    drag.dy = drag.startY - bounds.top;
    drag.ghost = document.createElement('div');
    drag.ghost.className = 'tab-drag-ghost';
    drag.ghost.setAttribute('aria-hidden','true');
    drag.ghost.textContent = drag.source.querySelector('.tab-label')?.textContent || drag.source.textContent;
    drag.ghost.style.width = bounds.width + 'px';
    document.body.append(drag.ghost);
    drag.source.classList.add('dragging');
    drag.bar.classList.add('tab-reordering');
  }
  drag.x = x;
  drag.y = y;
  if (!drag.frame) {
    drag.frame = requestAnimationFrame(() => {
      drag.frame = 0;
      drag.ghost.style.transform = 'translate3d('+(drag.x-drag.dx)+'px,'+(drag.y-drag.dy)+'px,0)';
      updateTabReorderIndicator(drag, tabReorderTarget(drag, drag.x, drag.y));
    });
  }
},true,'desktop.tabs.reorder.pointermove');

RHFilesUI.listen(window,'pointerup', event => {
  if (event.pointerId === _tabReorder?.pointerId) finishTabReorder(event);
},true,'desktop.tabs.reorder.pointerup');
RHFilesUI.listen(window,'pointercancel', event => {
  if (event.pointerId === _tabReorder?.pointerId) finishTabReorder();
},true,'desktop.tabs.reorder.pointercancel');
window.addEventListener('lostpointercapture', event => {
  if (event.target === _tabReorder?.source && event.pointerId === _tabReorder.pointerId) finishTabReorder();
},true);
RHFilesUI.listen(window,'blur', () => finishTabReorder(),undefined,'desktop.tabs.reorder.blur');
RHFilesUI.listen(window,'keydown', event => {
  if (event.key !== 'Escape' || !_tabReorder?.active) return;
  event.preventDefault();
  event.stopPropagation();
  finishTabReorder();
},true,'desktop.tabs.reorder.escape');
RHFilesUI.listen(window,'click', event => {
  if (!_suppressTabReorderClick || !event.detail) return;
  _suppressTabReorderClick = false;
  event.preventDefault();
  event.stopPropagation();
},true,'desktop.tabs.reorder.click');

// --- file drop targets and hover-to-switch ---
const TAB_FILE_DRAG_SWITCH_DELAY_MS = 480;
let _fileDragTabHoverTimer = null;
let _fileDragTabHoverTarget = null;
let _fileDragTabLeaveTimer = null;

function isRhfilesFileDrag(dataTransfer) {
  const types = Array.from(dataTransfer?.types || []).map(type => String(type).toLowerCase());
  if (types.includes(RHFILES_FILE_DRAG_MIME)) return true;
  if (G._activeFileDragPayload?.paths?.length) return true;
  if (!types.includes('text/plain')) return false;
  try {
    return String(dataTransfer.getData('text/plain') || '').startsWith(RHFILES_FILE_DRAG_PREFIX);
  } catch (error) {
    return false;
  }
}

function reorderTabsByDrop(tabs, fromId, toId, afterTarget) {
  const fromIndex = tabs.findIndex(tab => tab.id === fromId);
  const targetIndex = tabs.findIndex(tab => tab.id === toId);
  if (fromIndex < 0 || targetIndex < 0 || fromIndex === targetIndex) return false;
  if ((tabs[fromIndex].pinned === true) !== (tabs[targetIndex].pinned === true)) return false;
  let insertionIndex = targetIndex + (afterTarget ? 1 : 0);
  const [moved] = tabs.splice(fromIndex, 1);
  if (fromIndex < insertionIndex) insertionIndex--;
  tabs.splice(Math.max(0, Math.min(insertionIndex, tabs.length)), 0, moved);
  return true;
}

function clearFileDragTabHover(tabEl) {
  if (tabEl && _fileDragTabHoverTarget && tabEl !== _fileDragTabHoverTarget) return;
  if (_fileDragTabLeaveTimer) clearTimeout(_fileDragTabLeaveTimer);
  _fileDragTabLeaveTimer = null;
  if (_fileDragTabHoverTimer) clearTimeout(_fileDragTabHoverTimer);
  _fileDragTabHoverTimer = null;
  if (_fileDragTabHoverTarget) _fileDragTabHoverTarget.classList.remove('file-drag-hover');
  _fileDragTabHoverTarget = null;
}

function scheduleFileDragTabSwitch(tabEl, isRight) {
  if (_fileDragTabLeaveTimer) clearTimeout(_fileDragTabLeaveTimer);
  _fileDragTabLeaveTimer = null;
  const tabId = parseInt(tabEl?.dataset.tabId);
  const activeId = isRight ? G.activeRpTab : G.activeTab;
  if (!tabEl || !Number.isFinite(tabId) || tabId === activeId) {
    clearFileDragTabHover();
    return;
  }
  if (_fileDragTabHoverTarget === tabEl && _fileDragTabHoverTimer) return;
  clearFileDragTabHover();
  hideTabPreview();
  _fileDragTabHoverTarget = tabEl;
  tabEl.classList.add('file-drag-hover');
  _fileDragTabHoverTimer = setTimeout(() => {
    if (_fileDragTabHoverTarget !== tabEl || !tabEl.isConnected) return;
    // Switching tabs redraws the file list. Preserve the source in its exact
    // DOM parent: WebView2 cancels a native drag if that node is removed or
    // even reparented while the pointer is held down.
    retainRhfilesFileDragSourceForRender(isRight ? 'right-file-list' : 'file-list');
    clearFileDragTabHover();
    if (isRight) switchRightTab(tabId);
    else switchTab(tabId);
  }, TAB_FILE_DRAG_SWITCH_DELAY_MS);
}

function initTabDragDrop(bar, isRight) {
  bar = bar || document.getElementById("tab-bar");
  if (!bar) return;
  bar.querySelectorAll(".tab").forEach(tabEl => {
    RHFilesUI.listen(tabEl,"dragover", e => {
      if (!isRhfilesFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
      scheduleFileDragTabSwitch(tabEl, isRight);
    },undefined,"src.js.tabs.initTabDragDrop.01f81eb4b44d");
    RHFilesUI.listen(tabEl,"dragleave", e => {
      // Child elements (label, pin, close button) emit their own bubbling
      // dragleave events while the pointer is still inside the tab.
      if (e.target !== tabEl) return;
      if (e.relatedTarget && tabEl.contains(e.relatedTarget)) return;
      if (_fileDragTabLeaveTimer) clearTimeout(_fileDragTabLeaveTimer);
      _fileDragTabLeaveTimer = setTimeout(() => {
        _fileDragTabLeaveTimer = null;
        clearFileDragTabHover(tabEl);
      }, 180);
    },undefined,"src.js.tabs.initTabDragDrop.de5965b8f949");
    RHFilesUI.listen(tabEl,"drop", async e => {
      if (!isRhfilesFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      const payload = readRhfilesFileDragData(e.dataTransfer);
      clearFileDragTabHover();
      const targetId = parseInt(tabEl.dataset.tabId);
      const tabs = isRight ? G.rpTabs : G.tabs;
      const target = tabs.find(tab => tab.id === targetId);
      if (isRight) switchRightTab(targetId);
      else switchTab(targetId);
      try {
        if (payload && target && target.path !== 'home://' && typeof handleRhfilesFileDrop === 'function') {
          await handleRhfilesFileDrop(payload, target.path, target.entries || [], isRight);
        }
      } finally {
        clearRhfilesFileDragSession();
      }
    },undefined,"src.js.tabs.initTabDragDrop.7b5da02de11a");
  });
}

// --- tab hover preview ---
let _previewTimer = null;
let _previewEl = null;
function initTabPreview() {
  const bars = [
    document.getElementById("tab-bar"),
    document.getElementById("right-tab-bar"),
  ].filter(Boolean);
  bars.forEach(bar => bar.querySelectorAll(".tab").forEach(tabEl => {
    if (tabEl.dataset.previewBound === 'true') return;
    tabEl.dataset.previewBound = 'true';
    RHFilesUI.listen(tabEl,"mouseenter", () => {
      if (_fileDragTabHoverTarget || _tabReorder?.active) return;
      hideTabPreview();
      _previewTimer = setTimeout(() => showTabPreview(tabEl), 300);
    },undefined,"src.js.tabs.initTabPreview.925363532b88");
    RHFilesUI.listen(tabEl,"mouseleave", () => {
      if (_previewTimer) clearTimeout(_previewTimer);
      hideTabPreview();
    },undefined,"src.js.tabs.initTabPreview.9d4727d78191");
  }));
}

RHFilesUI.listen(document,'dragover', event => {
  if (!_fileDragTabHoverTarget || !isRhfilesFileDrag(event.dataTransfer)) return;
  if (!event.target.closest?.('.tab')) clearFileDragTabHover();
},undefined,"src.js.tabs.top.bad28af00d29");
RHFilesUI.listen(document,'dragend', () => {
  clearFileDragTabHover();
  clearRhfilesFileDragSession();
},undefined,"src.js.tabs.top.fb1153cf3078");
RHFilesUI.listen(document,'drop', () => {
  clearFileDragTabHover();
  setTimeout(clearRhfilesFileDragSession, 0);
},undefined,"src.js.tabs.top.e4bcd070fb82");

let _previewFetchToken = 0;

async function showTabPreview(tabEl, anchor) {
  const token = ++_previewFetchToken;
  const tabId = parseInt(tabEl.dataset.tabId);
  const isRight = tabEl.dataset.pane === 'right';
  const tabs = isRight ? (G.rpTabs || []) : G.tabs;
  if (!tabEl.isConnected) return;
  const tab = tabs.find(item => item.id === tabId);
  if (!tab) return;

  if (!_previewEl) {
    _previewEl = document.createElement("div");
    _previewEl.className = "tab-preview";
    RHFilesUI.listen(_previewEl,"mouseenter", () => { if (_previewTimer) clearTimeout(_previewTimer); },undefined,"src.js.tabs.showTabPreview.048bfae1d319");
    RHFilesUI.listen(_previewEl,"mouseleave", hideTabPreview,undefined,"src.js.tabs.showTabPreview.9a03c08a79eb");
    document.body.appendChild(_previewEl);
  }

  const path = tab.path;
  let entries = tab.entries || [];
  // Background tabs are loaded lazily, so an unvisited tab has no entries yet.
  // Fetch them for the preview instead of reporting an empty folder.
  if (!entries.length && !tab._loaded && tab.path && tab.path !== 'home://' && !(typeof isRecyclePath==='function'&&isRecyclePath(tab.path))) {
    try {
      const listed = await listPathEntries(tab.path, '');
      if (token !== _previewFetchToken || !tabEl.isConnected || tab.path !== path ||
          !(isRight ? G.rpTabs : G.tabs)?.includes(tab)) return;
      entries = listed || [];
    } catch (error) {
      return;
    }
  }
  entries = entries.filter(entryVisible);
  const dirCount = entries.filter(e => e.is_dir).length;
  const fileCount = entries.length - dirCount;
  const maxShow = 10;
  const shown = entries.slice(0, maxShow);

  _previewEl.innerHTML =
    `<div class="tab-preview-path">${esc(tabTooltip(tab.path))}</div>` +
    `<div class="tab-preview-meta">${t('nav.foldersFiles', {folders: dirCount, files: fileCount})}</div>` +
    `<div class="tab-preview-list">${shown.map(e =>
      `<div class="tab-preview-item${e.is_dir ? ' dir' : ''}">${e.is_dir ? '📁 ' : ''}${esc(e.name)}</div>`
    ).join("")}${entries.length > maxShow ? `<div class="tab-preview-more">${t('nav.moreTabs', {count: entries.length - maxShow})}</div>` : ''}</div>`;

  const title=_previewEl.querySelector?.('.tab-preview-path');
  if(title)title.scrollTop=title.scrollHeight;
  const rect = anchor || tabEl.getBoundingClientRect();
  let top=rect.bottom+4;
  if (anchor && top+_previewEl.offsetHeight>window.innerHeight) {
    top=Math.max(0,rect.top-_previewEl.offsetHeight-4);
  }
  _previewEl.style.top=top+'px';
  _previewEl.style.left=Math.max(0,Math.min(rect.left,window.innerWidth-296))+'px';
  _previewEl.classList.add("visible");
  return {folders:dirCount,files:fileCount,items:shown.map(e=>({name:e.name,folder:!!e.is_dir}))};
}

function hideTabPreview() {
  ++_previewFetchToken;
  if (_previewTimer) {
    clearTimeout(_previewTimer);
    _previewTimer = null;
  }
  if (_previewEl) _previewEl.classList.remove("visible");
}

// --- breadcrumb ---
function revealBreadcrumbTail(bc) {
  if (!bc) return;
  requestAnimationFrame(() => { bc.scrollLeft = bc.scrollWidth; });
}

function renderBreadcrumb(path, bcId, dropdownId, inputId, isRight) {
  const bc = document.getElementById(bcId || "breadcrumb");
  if (typeof hideDropdown==='function') hideDropdown(dropdownId || 'bc-dropdown');
  const appendSeparator=(parent)=>{
    const sep=document.createElement('span');
    sep.className='bc-sep';sep.dataset.path=parent;sep.textContent='›';
    RHFilesUI.listen(sep,'click',e=>{e.stopPropagation();showBcDropdown(parent,sep,dropdownId,isRight);},undefined,'navigation.breadcrumb.menu');
    bc.append(sep);
  };
  if(typeof isDevicePath==='function'&&isDevicePath(path)){
    deviceBrowser.renderBreadcrumb(bc,RHFilesDevicePaths.parse(path),isRight,appendSeparator);
    return;
  }
  if(typeof isRecyclePath==='function'&&isRecyclePath(path)){
    const remote=typeof parseRecycleDevice==='function'?parseRecycleDevice(path):null;
    if(remote){
      deviceBrowser.renderBreadcrumb(bc,remote,isRight,appendSeparator,true);
      return;
    }
    bc.innerHTML='<span class="bc-item" data-path="recycle://">'+esc(t('recycle.title'))+'</span><span class="breadcrumb-spacer"></span>';
    RHFilesUI.listen(bc.querySelector('.breadcrumb-spacer'),'click',()=>enterEditMode(isRight),undefined,'src.js.tabs.recycle.address');return;
  }
  if (typeof isFtpPath === 'function' && isFtpPath(path)) {
    const url = new URL(path);
    bc.replaceChildren();
    let current = url.protocol + '//' + url.host + '/';
    const segments = [url.host, ...url.pathname.split('/').filter(Boolean)];
    segments.forEach((segment, index) => {
      if(index)appendSeparator(current);
      if (index) current = current.replace(/\/$/, '') + '/' + segment;
      const destination = current;
      const item = document.createElement('span');
      item.className = 'bc-item';
      item.textContent = index ? decodeURIComponent(segment) : url.protocol==='remote:'?networkLocations.label(segment):'FTP: '+segment;
      RHFilesUI.assign(item,"click",() => isRight ? rpNavigateTo(destination) : navigateTo(destination),"src.js.tabs.renderBreadcrumb.d5c6c81cce64");
      bc.appendChild(item);
    });
    revealBreadcrumbTail(bc);
    return;
  }
  if (path === "home://") {
    bc.innerHTML = `<span class="bc-item" data-path="home://">${t('nav.home')}</span><span class="breadcrumb-spacer"></span>`;
    const spacer = bc.querySelector(".breadcrumb-spacer");
    if (spacer) RHFilesUI.listen(spacer,"click", () => enterEditMode(isRight),undefined,"src.js.tabs.renderBreadcrumb.cf84863cd66c");
    revealBreadcrumbTail(bc);
    return;
  }
  let parts, isUnc = false;
  if (IS_MAC) {
    parts = ['/', ...path.split('/').filter(Boolean)];
  } else if (path.startsWith("\\\\")) {
    isUnc = true;
    const withoutPrefix = path.substring(2);
    const slashIdx = withoutPrefix.indexOf("\\");
    if (slashIdx >= 0) {
      parts = ["\\\\" + withoutPrefix.substring(0, slashIdx), ...withoutPrefix.substring(slashIdx + 1).replace(/\\/g, "/").split("/").filter(Boolean)];
    } else {
      parts = ["\\\\" + withoutPrefix];
    }
  } else {
    parts = path.replace(/\\/g,"/").split("/").filter(Boolean);
  }
  let html = "", accumulated = "";
  parts.forEach((part, i) => {
    if (IS_MAC) {
      accumulated = i === 0 ? '/' : accumulated.replace(/\/+$/, '') + '/' + part;
    } else if (isUnc && i === 0) {
      accumulated = part;
    } else {
      accumulated += (accumulated && !accumulated.endsWith("\\") ? "\\" : "") + part;
    }
    if (/^[A-Za-z]:$/.test(accumulated)) {
      accumulated += "\\";
    }
    const displayPart = /^[A-Za-z]:$/.test(part)
      ? part.charAt(0)
      : (isUnc && i === 0 ? displayPath(part) : part);
    html += `<span class="bc-item" data-path="${esc(accumulated)}">${esc(displayPart)}</span>`;
    if (i < parts.length - 1) {
      html += `<span class="bc-sep" data-path="${esc(accumulated)}">\u203a</span>`;
    }
  });
  html += `<span class="breadcrumb-spacer"></span>`;
  bc.innerHTML = html;

  bc.querySelectorAll(".bc-item").forEach(el => {
    RHFilesUI.listen(el,"click", () => { if (isRight) rpNavigateTo(el.dataset.path); else navigateTo(el.dataset.path); },undefined,"src.js.tabs.renderBreadcrumb.73d98c22b5d6");
  });
  bc.querySelectorAll(".bc-sep").forEach(el => {
    RHFilesUI.listen(el,"click", e => { e.stopPropagation(); showBcDropdown(el.dataset.path, el, dropdownId, isRight); },undefined,"src.js.tabs.renderBreadcrumb.73d98c22b5d6");
  });
  const spacer = bc.querySelector(".breadcrumb-spacer");
  if (spacer) {
    RHFilesUI.listen(spacer,"click", () => enterEditMode(isRight),undefined,"src.js.tabs.renderBreadcrumb.cf84863cd66c");
  }
  revealBreadcrumbTail(bc);
}

// One dropdown belongs to one separator and one pane. Never navigate by
// looking up the current row index after an asynchronous enumeration.
let _bcMenu = null;
function hideDropdown(dropdownId) {
  const menu = _bcMenu;
  if (!menu || (dropdownId && menu.dropdown.id !== dropdownId)) return;
  _bcMenu = null;
  menu.dropdown.classList.remove('show', 'workspace-bc-menu');
  menu.dropdown.replaceChildren();
  for (const key of ['left','top','width','maxHeight']) menu.dropdown.style[key] = '';
}

function chooseBcDirectory(menu, path) {
  if (!menu || _bcMenu !== menu || !menu.current() || !menu.dirs.some(d => d.path === path)) return false;
  hideDropdown();
  return menu.right ? rpNavigateTo(path) : navigateTo(path);
}

// Install once. Global event handlers must never retain the last directory
// listing after dismissal (a remote share may contain thousands of rows).
let _bcEventsInstalled = false;
function bindBcMenus() {
  if (_bcEventsInstalled) return;
  _bcEventsInstalled = true;
  const on=(node,event,fn,options)=>RHFilesUI.listen(node,event,fn,options,'navigation.breadcrumb.'+event);
  on(document,'pointerdown',event=>{
    const menu=_bcMenu;
    if(!menu||menu.dropdown.contains(event.target)||menu.sep.contains(event.target))return;
    const r=menu.trigger;
    if(r&&event.clientX>=r.x&&event.clientX<r.x+r.w&&event.clientY>=r.y&&event.clientY<r.y+r.h)return;
    hideDropdown();
  },{capture:true});
  on(document,'keydown',event=>{
    if(!_bcMenu||event.key!=='Escape')return;
    event.preventDefault();event.stopImmediatePropagation();hideDropdown();
  },{capture:true});
  on(document,'wheel',event=>{
    if(_bcMenu&&!_bcMenu.dropdown.contains(event.target))hideDropdown();
  },{capture:true,passive:true});
  for(const id of ['bc-dropdown','right-bc-dropdown']){
    const dropdown=document.getElementById(id);
    if(!dropdown)continue;
    on(dropdown,'click',event=>{
      const item=event.target.closest('.bc-dropdown-item');
      if(item&&dropdown.contains(item)&&_bcMenu?.dropdown===dropdown)chooseBcDirectory(_bcMenu,item.dataset.path);
    });
    on(dropdown,'scroll',()=>{if(_bcMenu?.dropdown===dropdown)_bcMenu.draw?.();},{passive:true});
  }
  on(window,'resize',()=>hideDropdown());
  on(window,'blur',()=>hideDropdown());
}

async function showBcDropdown(parentPath, sepEl, dropdownId, isRight, anchor) {
  const dropdown = document.getElementById(dropdownId || 'bc-dropdown');
  const toggle = _bcMenu?.sep === sepEl;
  hideDropdown();
  if (toggle || !sepEl.isConnected) return;
  hideTabPreview();
  const tab = isRight ? G.rp : getTab();
  const path = tab?.path;
  bindBcMenus();
  const menu = _bcMenu = {dropdown,sep:sepEl,right:!!isRight,dirs:[],
    current:()=>_bcMenu===menu && sepEl.isConnected && (isRight ? G.dualOn && G.rp : getTab())===tab && tab?.path===path};
  try {
    const [entries, placement] = await Promise.all([listPathEntries(parentPath, ''),anchor]);
    if (!menu.current() || (anchor && !placement)) {
      if (_bcMenu===menu) hideDropdown();
      return;
    }
    const dirs = menu.dirs = entries.filter(e=>e.is_dir && entryVisible(e));
    if (!dirs.length) {hideDropdown();return {count:0,items:[]};}
    if (placement) {
      const {bar,trigger}=placement;
      menu.trigger=trigger;
      dropdown.classList.add('workspace-bc-menu');
      const height=Math.min(220,dirs.length*28+2);
      const below=bar.y+bar.h+4;
      const top=below+height>innerHeight && bar.y>innerHeight-below ? Math.max(0,bar.y-height-4) : below;
      Object.assign(dropdown.style,{left:bar.x+'px',top:top+'px',width:bar.w+'px',maxHeight:Math.min(height,innerHeight-top)+'px'});
    }
    // Keep native text measurement and the number of live controls bounded
    // even for a directory with thousands of siblings.
    const list = document.createElement('div');
    list.className='bc-dropdown-list';
    list.style.height=dirs.length*28+'px';
    dropdown.replaceChildren(list);
    let first=-1;
    const draw=()=>{
      const from=Math.max(0,Math.floor(dropdown.scrollTop/28)-4);
      if (first===from)return;
      first=from;
      const rows=document.createDocumentFragment();
      for(let i=from;i<Math.min(dirs.length,from+18);i++){
        const el=document.createElement('div');
        el.className='bc-dropdown-item';
        el.dataset.path=dirs[i].path;el.textContent=dirs[i].name;
        el.style.top=i*28+'px';
        rows.append(el);
      }
      list.replaceChildren(rows);
    };
    menu.draw=draw;
    dropdown.classList.add('show');
    dropdown.scrollTop=0;
    draw();
    return {count:dirs.length,items:dirs.slice(0,100).map(d=>({name:d.name,path:d.path}))};
  } catch (e) {
    if (_bcMenu===menu) {
      const live=menu.current();
      hideDropdown();
      if (live)showNotice(String(e.message||e));
    }
  }
}

function splitAddressQuery(query) {
  if (IS_MAC) {
    const raw = normalizeWindowsPathInput(query);
    const idx = raw.lastIndexOf('/');
    return { parent: idx < 0 ? '' : raw.slice(0, idx + 1), prefix: raw.slice(idx + 1), trailingSep: raw.endsWith('/') };
  }
  const raw = String(query || '').replace(/\//g, '\\');
  if (!raw.trim()) return { parent: '', prefix: '', trailingSep: false };
  if (/^[A-Za-z]:\\?$/.test(raw.trim())) {
    const drive = raw.trim().slice(0, 2) + '\\';
    return { parent: drive, prefix: '', trailingSep: true };
  }
  const trailingSep = raw.endsWith('\\');
  if (trailingSep) return { parent: raw, prefix: '', trailingSep: true };
  const idx = raw.lastIndexOf('\\');
  if (idx < 0) return { parent: '', prefix: raw, trailingSep: false };
  return { parent: raw.slice(0, idx + 1), prefix: raw.slice(idx + 1), trailingSep: false };
}

function addressHistoryCandidates() {
  const ordered = [];
  const seen = new Set();
  const push = (path) => {
    const normalized = normalizeWindowsPathInput(String(path || ''));
    if (!normalized || normalized.includes('://')) return;
    const key = typeof windowsPathKey === 'function' ? windowsPathKey(normalized) : normalized.toLocaleLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    ordered.push(normalized);
  };
  const considerTab = (tab) => {
    if (!tab) return;
    const history = tab.history || [];
    const idx = tab.historyIdx ?? tab.histIdx ?? history.length - 1;
    for (let i = idx; i >= 0; i--) push(history[i]);
    for (let i = idx + 1; i < history.length; i++) push(history[i]);
    push(tab.path);
  };
  considerTab(typeof getTab === 'function' ? getTab() : null);
  (G.tabs || []).forEach(considerTab);
  (G.rpTabs || []).forEach(considerTab);
  return ordered;
}

function filterAddressSuggestions(query, historyPaths, childFolders) {
  const q = String(query || '').trim();
  const qLower = q.toLocaleLowerCase();
  const items = [];
  const seen = new Set();
  const keyOf = (path) => typeof windowsPathKey === 'function' ? windowsPathKey(path) : String(path || '').toLocaleLowerCase();
  const add = (path, kind) => {
    const normalized = normalizeWindowsPathInput(String(path || ''));
    if (!normalized || normalized.includes('://')) return;
    const key = keyOf(normalized);
    if (seen.has(key)) return;
    seen.add(key);
    items.push({ path: normalized, kind });
  };
  const { prefix } = splitAddressQuery(q);
  const prefixLower = prefix.toLocaleLowerCase();
  (childFolders || []).forEach(path => {
    const name = String(path || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
    if (!prefixLower || name.toLocaleLowerCase().startsWith(prefixLower)) add(path, 'folder');
  });
  (historyPaths || []).forEach(path => {
    if (!qLower) {
      add(path, 'history');
      return;
    }
    if (String(path).toLocaleLowerCase().includes(qLower) || keyOf(path).includes(keyOf(q))) add(path, 'history');
  });
  return items.slice(0, 12);
}

function addressSuggestEl(isRight) {
  return document.getElementById(isRight ? 'right-address-suggest' : 'address-suggest');
}

function hideAddressSuggestions(isRight) {
  const el = addressSuggestEl(isRight);
  if (!el) return;
  el.hidden = true;
  el.innerHTML = '';
  el._items = [];
  el._index = -1;
}

function renderAddressSuggestions(isRight, items, activeIndex) {
  const el = addressSuggestEl(isRight);
  if (!el) return;
  const list = Array.isArray(items) ? items : [];
  el._items = list;
  el._index = list.length ? Math.max(-1, Math.min(activeIndex ?? -1, list.length - 1)) : -1;
  if (!list.length) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  el.hidden = false;
  el.innerHTML = list.map((item, index) => {
    const kind = item.kind === 'device' ? t('address.suggestDevice') : item.kind === 'folder' ? t('address.suggestFolder') : t('address.suggestHistory');
    return `<div class="address-suggest-item${index === el._index ? ' active' : ''}" role="option" data-index="${index}" aria-selected="${index === el._index ? 'true' : 'false'}"><span class="address-suggest-kind">${esc(kind)}</span><span class="address-suggest-path">${esc(item.path)}</span></div>`;
  }).join('');
  el.querySelectorAll('.address-suggest-item').forEach(node => {
    RHFilesUI.listen(node,'mousedown', event => event.preventDefault(),undefined,"src.js.tabs.renderAddressSuggestions.0ec88e22d35e");
    RHFilesUI.listen(node,'click', () => {
      const item = list[Number(node.dataset.index)];
      if (item) applyAddressSuggestion(item.path, isRight);
    },undefined,"src.js.tabs.renderAddressSuggestions.0cdafb83897b");
  });
}

async function refreshAddressSuggestions(query, isRight, token) {
  if(typeof RHFilesDevicePaths!=='undefined'&&RHFilesDevicePaths.isAddress(query)){
    const input=document.getElementById(isRight?'right-path-input':'path-input');
    if(input&&token===input._suggestToken)renderAddressSuggestions(isRight,deviceBrowser.suggest(query),-1);
    return; // Never enumerate a network folder while typing a device address.
  }
  const history = addressHistoryCandidates();
  const { parent } = splitAddressQuery(query);
  let childFolders = [];
  if (parent && ((IS_MAC && parent.startsWith('/')) || /^[A-Za-z]:\\/.test(parent) || parent.startsWith('\\\\'))) {
    try {
      const listed = await listPathEntries(parent.replace(/\\+$/, '') || parent, '');
      childFolders = (listed || [])
        .filter(entry => entry.is_dir && entryVisible(entry))
        .map(entry => entry.path);
    } catch (error) {}
  }
  try {
    const recent = await call('db_load_recent', { mode: 'recent', limit: 30 });
    (recent || []).forEach(item => {
      if (item && item.isDir && item.path) history.push(item.path);
    });
  } catch (error) {}
  const input = document.getElementById(isRight ? 'right-path-input' : 'path-input');
  if (!input || token !== input._suggestToken) return;
  renderAddressSuggestions(isRight, filterAddressSuggestions(query, history, childFolders), -1);
}

function moveAddressSuggestion(isRight, delta) {
  const el = addressSuggestEl(isRight);
  const items = el?._items || [];
  if (!items.length) return;
  const next = ((el._index ?? -1) + delta + items.length) % items.length;
  renderAddressSuggestions(isRight, items, next);
  el.querySelector('.address-suggest-item.active')?.scrollIntoView({ block: 'nearest' });
}

function currentAddressSuggestion(isRight) {
  const el = addressSuggestEl(isRight);
  const items = el?._items || [];
  if (!items.length || el._index < 0) return null;
  return items[el._index] || null;
}

async function applyAddressSuggestion(path, isRight) {
  const input = document.getElementById(isRight ? 'right-path-input' : 'path-input');
  if (input) input.value = path;
  exitEditMode(isRight);
  await navigateAddressInput(path, isRight);
}

function enterEditMode(isRight) {
  const barId = isRight ? "right-address-bar" : "address-bar";
  const inputId = isRight ? "right-path-input" : "path-input";
  const bar = document.getElementById(barId);
  const input = document.getElementById(inputId);
  bar.classList.add("editing");
  const pane=isRight ? G.rp : getTab();
  const path=pane.path;
  input._addressOrigin={tab:pane.id,path};
  input.value = typeof isDevicePath==='function'&&isDevicePath(path)?deviceBrowser.address(path):path;
  input.style.display = "block";
  input.focus();
  input.select();
  input._suggestToken = (input._suggestToken || 0) + 1;
  refreshAddressSuggestions(input.value, isRight, input._suggestToken);
}

function exitEditMode(isRight) {
  const barId = isRight ? "right-address-bar" : "address-bar";
  const inputId = isRight ? "right-path-input" : "path-input";
  const bar = document.getElementById(barId);
  const input = document.getElementById(inputId);
  clearTimeout(input._suggestTimer);
  input._suggestToken = (input._suggestToken || 0) + 1;
  input._addressOrigin=null;
  hideAddressSuggestions(isRight);
  bar.classList.remove("editing");
  input.style.display = "none";
  input.blur();
}

function detectAdaptiveLayout(entries) {
    if (!Array.isArray(entries) || entries.length === 0) return null;
    let images = 0, dirs = 0;
    for (const e of entries) {
        if (e.is_dir) dirs++;
        else if (['png','jpg','jpeg','gif','bmp','webp','svg','ico','tiff','avif','heic'].includes((e.extension||'').toLowerCase())) images++;
    }
    const files = entries.length - dirs;
    if (files > 0 && images / files >= 0.8) return 'thumbnails';
    return null;
}

// --- navigation ---
let _navigationToken = 0;

function clearFileListForNavigation(list) {
  if (typeof teardownVirtualList === 'function') teardownVirtualList(list);
  // A tab hover can navigate while a native HTML drag is still active. Keep
  // the original source subtree connected until dragend/drop; removing it
  // makes WebView2 cancel the drag before the user can release the mouse.
  if (typeof clearFileListForRender === 'function') clearFileListForRender(list);
  else list.replaceChildren();
}

function renderNavigationLoading(path, isRight) {
  const list = document.getElementById(isRight ? 'right-file-list' : 'file-list');
  const status = document.getElementById(isRight ? 'right-status-count' : 'status-count');
  if (status) status.textContent = t('nav.loadingTitle');
  if (!list) return;
  clearFileListForNavigation(list);
  const loading = document.createElement('div');
  loading.className = 'navigation-loading';
  loading.setAttribute('role', 'status');
  loading.innerHTML =
    '<span class="navigation-loading-spinner" aria-hidden="true"></span>' +
    `<div class="navigation-loading-title">${esc(t('nav.loadingTitle'))}</div>` +
    `<div class="navigation-loading-path" title="${esc(path)}">${esc(displayPath(path))}</div>`;
  list.appendChild(loading);
}

function describeNavigationError(error) {
  let raw = '';
  if (typeof error === 'string') raw = error;
  else if (error && typeof error.message === 'string') raw = error.message;
  else if (error != null) {
    try { raw = JSON.stringify(error); } catch (_) { raw = String(error); }
  }

  let code = '';
  const tagged = /^RHFILES_FS_ERROR\|([^|]+)\|(.*)$/s.exec(raw);
  if (tagged) {
    code = tagged[1];
    raw = tagged[2];
  } else if (/^\[(timed_out|network_cooldown|network_busy)\]/.test(raw)) {
    code = 'timed_out';
  } else if (/^\[(forbidden|unauthorized|authorization_revoked)\]|access is denied|permission denied|拒绝访问|无权访问|os error 5/i.test(raw)) {
    code = 'permission_denied';
  } else if (/^\[not_found\]|not found|cannot find|找不到|不存在|os error (2|3)\b/i.test(raw)) {
    code = 'not_found';
  } else if (/^\[(unreachable|transport_error|network_changed|cooldown)\]|network.*(unreachable|not found)|找不到网络路径|网络.*不可用|os error (53|67)\b/i.test(raw)) {
    code = 'network_unreachable';
  } else if (/timed? out|超时/i.test(raw)) {
    code = 'timed_out';
  }

  const key = code === 'permission_denied' ? 'permissionDenied'
    : code === 'not_found' ? 'notFound'
    : (code === 'network_unreachable' || code === 'timed_out') ? 'unavailable'
    : 'generic';
  return { code, raw: raw || t('nav.unknownError'), key };
}

function renderNavigationError(path, error, isRight) {
  const info = describeNavigationError(error);
  const logKey = `${isRight ? 'right' : 'left'}|${path}|${info.raw}`;
  const now = Date.now();
  renderNavigationError._loggedAt ||= new Map();
  if (now - (renderNavigationError._loggedAt.get(logKey) || 0) > 30000) {
    renderNavigationError._loggedAt.set(logKey, now);
    call('log_error', {
      message: `Navigation failed for ${path}: ${info.raw}`,
      source: isRight ? 'navigation-right' : 'navigation-left',
      stack: error?.stack || '',
    }).catch(() => {});
  }
  const list = document.getElementById(isRight ? 'right-file-list' : 'file-list');
  const status = document.getElementById(isRight ? 'right-status-count' : 'status-count');
  if (status) status.textContent = t(`nav.${info.key}Title`);
  if (!list) return;

  clearFileListForNavigation(list);
  const panel = document.createElement('div');
  panel.className = `navigation-error navigation-error-${info.key}`;
  panel.innerHTML =
    '<svg class="navigation-error-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
      '<path d="M3.5 7.5h6l2 2h9v8.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V7.5z" stroke="currentColor" stroke-width="1.6"/>' +
      '<path d="M12 12v3.2M12 17.5v.1" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>' +
    '</svg>' +
    `<div class="navigation-error-title">${esc(t(`nav.${info.key}Title`))}</div>` +
    `<div class="navigation-error-body">${esc(t(`nav.${info.key}Body`))}</div>` +
    `<div class="navigation-error-path" title="${esc(path)}">${esc(displayPath(path))}</div>` +
    `<details class="navigation-error-details"><summary>${esc(t('nav.errorDetails'))}</summary><div>${esc(info.raw)}</div></details>`;

  const actions = document.createElement('div');
  actions.className = 'navigation-error-actions';
  const retry = document.createElement('button');
  retry.className = 'dialog-btn primary';
  retry.textContent = t('nav.retry');
  RHFilesUI.listen(retry,'click', () => {
    if (isRight) rpNavigateTo(path, false); else navigateTo(path, false);
  },undefined,"src.js.tabs.renderNavigationError.831d415d6df2");
  actions.appendChild(retry);
  panel.appendChild(actions);
  list.appendChild(panel);
}

async function navigateTo(path, pushHistory) {
  const navigatingTab = getTab();
  navigatingTab._refreshToken = (navigatingTab._refreshToken || 0) + 1;
  navigatingTab._archiveToken = (navigatingTab._archiveToken || 0) + 1;
  navigatingTab._archiveOpening = null;
  navigatingTab.archivePath = null;
  if (typeof resetTypeSearch === 'function') resetTypeSearch();
  const navigationToken = ++_navigationToken;
  resetPaneSearch(navigatingTab);
  if (pushHistory === undefined) pushHistory = true;
  path = normalizeWindowsPathInput(path);
  if(typeof isRecyclePath==='function'&&isRecyclePath(path))return navigateRecycleLocation(navigatingTab,pushHistory,false,path);
  if (path === "home://") {
    const tab = getTab();
    if (pushHistory && path !== tab.path) {
      tab.history = tab.history.slice(0, tab.historyIdx + 1);
      tab.history.push(path);
      tab.historyIdx = tab.history.length - 1;
    }
    tab.path = path;
    tab._loaded = true;
    if (typeof syncDiskUsageWithActiveFolder === 'function') syncDiskUsageWithActiveFolder(path, false);
    tab.entries = [];
    tab.sel.clear();
    tab.lastIdx = -1;
    document.getElementById("path-input").value = path;
    renderBreadcrumb(path);
    hideFileContent();
    showHomePage();
    renderTabs();
    saveTabState();
    updateSearchScopeUI();
    if (typeof updateFavoriteButtons === 'function') updateFavoriteButtons();
    if (typeof scheduleFileDialogIntegrationSync === 'function') scheduleFileDialogIntegrationSync();
    return true;
  }
  hideHomePage();
  showFileContent();
  const tab = getTab();
  if (!(tab.entries || []).length || path !== tab.path) renderNavigationLoading(path, false);
  const isSamePathReload = tab._loaded && path === tab.path;
  try {
    if(IS_MAC&&networkLocations.isMacSmbPath(path)){
      path=await networkLocations.resolveMacSmbPath(path);
      if(navigationToken!==_navigationToken)return false;
    }
    let entries = await withTimeout(
      typeof listPathEntriesWithDeviceRecycle === 'function'
        ? listPathEntriesWithDeviceRecycle(path, "")
        : listPathEntries(path, ""),
      typeof isDevicePath==='function'&&isDevicePath(path)?50000:10000,
      t('nav.folderLoadTimedOut'),
    );
    if (navigationToken !== _navigationToken) return false;
    entries = entries.filter(entryVisible);
    entries = sortEntriesList(entries, tab.sortF, tab.sortAsc);
    tab.entries = entries;
    if (pushHistory && path !== tab.path) {
      tab.history = tab.history.slice(0, tab.historyIdx + 1);
      tab.history.push(path);
      tab.historyIdx = tab.history.length - 1;
    }
    tab.path = path;
    tab._loaded = true;
    if (typeof syncDiskUsageWithActiveFolder === 'function') syncDiskUsageWithActiveFolder(path, false);
    renderTabs();
    addRecentFile(path, pathLeaf(path), true, "");
    // Refreshing the same folder must not change the layout. Re-running the
    // per-folder / adaptive detection here made F5 flip image folders between
    // thumbnails and cards on every reload, and the explicit folder layout was
    // ignored whenever it already matched the current one.
    if (!isSamePathReload) {
      applyFolderLayout(path, entries);
    }
    tab.sel.clear();
    tab.lastIdx = -1;
    G.sortField = tab.sortF;
    G.sortAsc = tab.sortAsc;
    G._watchSnapshot = null;
    document.getElementById("path-input").value = path;
    renderBreadcrumb(path);
    renderFiles(tab, "file-list", "status-count", "status-selection");
    updateStatus(tab, "status-count", "status-selection");
    updateSidebarSelection();
    _refreshTabMeta(tab, true);
    saveTabState();
    updateSearchScopeUI();
    if (typeof updateFavoriteButtons === 'function') updateFavoriteButtons();
    updatePreviewForSelection();
    if (typeof scheduleFileDialogIntegrationSync === 'function') scheduleFileDialogIntegrationSync();
    return true;
  } catch (e) {
    if (navigationToken !== _navigationToken) return false;
    tab._loaded = false;
    renderNavigationError(path, e, false);
    return false;
  }
}

function selectNavigatedPath(path, isRight) {
  const pane = isRight ? G.rp : getTab();
  const target = windowsPathKey(normalizeWindowsPathInput(path));
  const index = (pane.entries || []).findIndex(entry =>
    windowsPathKey(normalizeWindowsPathInput(entry.path)) === target
  );
  if (index < 0) return false;

  pane.sel.clear();
  pane.sel.add(index);
  pane.lastIdx = index;
  G.lastActivePane = isRight ? 'right' : 'left';
  if (typeof updatePaneFocusUI === 'function') updatePaneFocusUI();
  renderFiles(
    pane,
    isRight ? 'right-file-list' : 'file-list',
    isRight ? 'right-status-count' : 'status-count',
    isRight ? null : 'status-selection',
    isRight,
  );
  if (!isRight) updateStatus(pane, 'status-count', 'status-selection');
  scrollToVisible(index, isRight);
  updatePreviewForSelection();
  return true;
}

async function navigateAddressInput(value, isRight) {
  let path, resolvedDevice = null;
  try{
    if (typeof RHFilesDevicePaths!=='undefined'&&RHFilesDevicePaths.isAddress(value)) {
      resolvedDevice = await window.RHFilesAPI.invoke('devices.resolve',{address:String(value).trim()});
      path = resolvedDevice.path;
    } else {
      path = normalizeWindowsPathInput(value);
    }
  }catch(error){showNotice(String(error));return false;}
  if (!path) return false;
  if (resolvedDevice?.windowsDrive) {
    try {
      const rootPath = RHFilesDevicePaths.make(resolvedDevice.group, resolvedDevice.peer, '/');
      const rootEntries = typeof listPathEntries === 'function'
        ? await listPathEntries(rootPath, '')
        : await call('list_dir', { path: rootPath, filter: '' });
      const driveUpper = String(resolvedDevice.windowsDrive).toUpperCase();
      const driveShare = (rootEntries || []).find(e => e && e.is_dir && /^[A-Za-z]:?$/.test(String(e.name || '')) && String(e.name).replace(/:$/, '').toUpperCase() === driveUpper);
      if (!driveShare) {
        const zh = String(typeof _lang === 'string' ? _lang : '').startsWith('zh');
        showNotice(zh
          ? `该设备未共享 ${driveUpper} 盘（仅当该设备共享了 ${driveUpper} 盘而非普通文件夹时，才支持通过 ${driveUpper}:\\ 路径跳转）`
          : `Drive ${driveUpper}: is not shared on this device`);
        return false;
      }
      const parsed = RHFilesDevicePaths.parse(path);
      if (parsed.parts.length > 0 && parsed.parts[0] !== driveShare.name) {
        parsed.parts[0] = driveShare.name;
        path = RHFilesDevicePaths.make(resolvedDevice.group, resolvedDevice.peer, '/' + parsed.parts.join('/'));
      }
    } catch (error) {
      showNotice(String(error));
      return false;
    }
  }
  const navigate = isRight ? rpNavigateTo : navigateTo;
  if(typeof isRecyclePath==='function'&&isRecyclePath(path))return navigate(path);
  if (IS_MAC && /^smb:\/\//i.test(path)) {
    try {
      await call('connect_macos_share', {url:path});
      showNotice(_lang.startsWith('zh') ? '请在系统窗口中连接共享；挂载后从 /Volumes 打开。' : 'Connect in the system dialog, then open the mounted share in /Volumes.');
      return navigate('/Volumes');
    } catch (error) { showNotice(String(error)); return false; }
  }

  // Address bars can receive a file:/// URL or a normal filesystem path that
  // points at a file. In that case, mirror Explorer: show its parent folder and
  // select the file instead of attempting to enumerate the file itself.
  try {
    const info = await call('get_file_info', {path});
    if (info && info.is_dir === false) {
      const parent = parentFolderPath(path);
      const opened = await navigate(parent);
      if (opened === false) return false;
      selectNavigatedPath(path, !!isRight);
      return true;
    }
  } catch (_) {
    // Let regular navigation render its categorized not-found, permission, or
    // network error rather than replacing it with a metadata error.
  }
  return navigate(path);
}

function homeDir(name) {
  const key = String(name || '').toLowerCase();
  const resolved = G.knownFolders && G.knownFolders[key];
  if (resolved) return resolved;
  return joinFolderPath(G.homeDirPath || FS_ROOT, name);
}

function hideFileContent() {
  const el = document.querySelector("#pane-left > .content");
  if (el) el.style.display = "none";
}

function showFileContent() {
  const el = document.querySelector("#pane-left > .content");
  if (el) el.style.display = "";
}

function showHomePage() {
  document.getElementById("home-page").style.display = "block";
  hideFileContent();
  const quickAccess = document.getElementById("home-quick-access");
  const folders = [
    { name: t('home.desktop'), path: homeDir("Desktop"), icon: "M1.5 3h13v10H1.5z M5 14h6" },
    { name: t('home.downloads'), path: homeDir("Downloads"), icon: "M8 2v7M5 6l3 3 3-3M2.5 10v3h11v-3" },
    { name: t('home.documents'), path: homeDir("Documents"), icon: "M3 2h5l4 4v8H3z M8 2v4h4" },
    { name: t('home.pictures'), path: homeDir("Pictures"), icon: "M2 3h12v10H2z M3.5 11l2.7-2.8 2.1 2 2.3-3 2.9 3.8 M5 6.1a1 1 0 1 0 0-.01" },
    { name: t('home.music'), path: homeDir("Music"), icon: "M4 12a2 2 0 11-0-4M12 10a2 2 0 11-0-4M6 12V3l8-2v9" },
    { name: t('home.videos'), path: homeDir("Videos"), icon: "M1.5 3.5h13v9h-13z M6.25 5.65l4.2 2.35-4.2 2.35z" },
  ];
  quickAccess.innerHTML = "";
  for (const f of folders) {
    const card = document.createElement("div");
    card.className = "home-card";
    card.innerHTML = `<svg class="home-card-icon" viewBox="0 0 16 16" fill="none"><path d="${f.icon}" stroke="currentColor" stroke-width="1"/></svg><div class="home-card-name">${esc(f.name)}</div>`;
    RHFilesUI.listen(card,"click", () => navigateTo(f.path),undefined,"src.js.tabs.showHomePage.35ed463e143e");
    quickAccess.appendChild(card);
  }
  renderHomeDrives();
  renderHomeDevices();
  // Refresh paints both the sidebar and home from the same snapshot.
  // Requesting the list from inside that paint would recursively refresh it.
  window.RHFilesAPI?.invoke("networkLocations.list").catch(() => renderHomeNetworkLocations([]));

  switchHomeRecentTab("recent");
}

// Home and the sidebar use the same measured values. A shared folder may
// advertise no capacity at all, which must not be shown as a full disk.
function driveCapacity(d) {
  const total = Number(d.total_bytes), free = Number(d.free_bytes);
  if (!Number.isFinite(total) || total <= 0 || d.free_bytes == null ||
      !Number.isFinite(free) || free < 0 || free > total) return null;
  const used = total - free;
  const names = String(_lang || "").startsWith("zh") ? ["已用", "可用", "总计"] : ["Used", "Free", "Total"];
  const values = [used, free, total].map(fmtSize);
  const percent = used / total * 100;
  const stats = names.map((name, i) =>
    `<span class="home-drive-stat"><span>${name}</span><span>${esc(values[i])}</span></span>`
  ).join("");
  return {
    percent,
    summary: `${names[1]} ${values[1]} / ${names[2]} ${values[2]}`,
    html: `<div class="home-drive-bar"><div class="home-drive-bar-fill" style="width:${percent}%;background:${percent > 90 ? '#d32f2f' : percent > 70 ? '#ff9800' : '#0078d4'}"></div></div><div class="home-drive-stats">${stats}</div>`
  };
}

async function renderHomeDrives() {
  const container = document.getElementById("home-drives");
  try {
    const drives = await call("get_drives");
    container.innerHTML = "";
    for (const d of drives) {
      const space = driveCapacity(d);
      const card = document.createElement("div");
      card.className = "home-drive-card";
      card.innerHTML = `<div class="home-drive-letter">${esc(d.letter)}</div><div class="home-drive-label">${esc(d.label)}</div>${space?.html ?? '<div class="home-drive-info">' + esc(d.free || '') + '</div>'}`;
      RHFilesUI.listen(card,"click", () => navigateTo(d.path),undefined,"src.js.tabs.renderHomeDrives.35ed463e143e");
      container.appendChild(card);
    }
  } catch (e) {}
}

function hideHomePage() {
  document.getElementById("home-page").style.display = "none";
}

async function goUp() {
  try {
    const isRight = G.lastActivePane === 'right' && G.dualOn;
    const pane = isRight ? G.rp : getTab();
    if (pane.archivePath) return goUpArchive(isRight);
    if(typeof isRecyclePath==='function'&&isRecyclePath(pane.path))return isRight?rpNavigateTo(FS_ROOT):navigateTo('home://');
    if (pane.path === "home://") return;
    const prevDirName = pathLeaf(pane.path);
    // Drive root has no parent — go to home
    const isDriveRoot = /^[A-Z]:\\$/i.test(pane.path);
    const parent = isDriveRoot ? "home://" : await call("parent_path", { path: pane.path });
    if (isRight) {
      await rpNavigateTo(parent);
    } else {
      await navigateTo(parent);
    }
    if (parent === "home://") return;
    // Select the folder we just came from
    const entries = pane.entries || [];
    const idx = entries.findIndex(e => e.is_dir && e.name === prevDirName);
    if (idx >= 0) {
      pane.sel.clear();
      pane.sel.add(idx);
      pane.lastIdx = idx;
      const listId = isRight ? "right-file-list" : "file-list";
      const countId = isRight ? "right-status-count" : "status-count";
      renderFiles(pane, listId, countId, null, isRight);
      scrollToVisible(idx);
      updatePreviewForSelection();
    }
    return parent;
  } catch (e) {}
}

async function goBack() {
  if (G.dualOn && G.lastActivePane === 'right') return paneGoBack('right');
  const tab = getTab();
  if (tab.historyIdx <= 0) return;
  tab.historyIdx--;
  await navigateTo(tab.history[tab.historyIdx], false);
}

async function goForward() {
  if (G.dualOn && G.lastActivePane === 'right') return paneGoForward('right');
  const tab = getTab();
  if (tab.historyIdx >= tab.history.length - 1) return;
  tab.historyIdx++;
  await navigateTo(tab.history[tab.historyIdx], false);
}

async function refresh(isRight) {
  G.gitCache = {};
  const targetRight = typeof isRight === 'boolean'
    ? (G.dualOn && isRight)
    : (G.dualOn && G.lastActivePane === 'right');
  if (targetRight) {
    await rpNavigateTo(G.rp.path, false);
    return;
  }
  const tab = getTab();
  await navigateTo(tab.path, false);
}

function setDefaultLayout(layout) {
  layout = normalizeLayout(layout);
  if (G.settings) {
    G.settings.defaultLayout = layout;
    if (typeof saveSettings === 'function') saveSettings();
  }
  setLayout(layout);
}

function setLayout(layout) {
  layout = normalizeLayout(layout);
  G.layout = layout;
  localStorage.setItem('rhfiles-layout', layout);
  saveFolderLayout(getActivePaneState().path, layout);
  document.querySelectorAll('.layout-btn').forEach(b => b.classList.toggle('active', b.dataset.layout === layout));
  renderFiles(getTab(), "file-list", "status-count", "status-selection");
  if (G.dualOn) renderFiles(G.rp, "right-file-list", "right-status-count", null, true);
}

// --- entry editing for edit mode ---
document.addEventListener("DOMContentLoaded", () => {
  function setupEditInput(inputId, isRight) {
    const input = document.getElementById(inputId);
    if (!input) return;
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('autocorrect', 'off');
    input.setAttribute('autocapitalize', 'off');
    RHFilesUI.listen(input,"keydown", e => {
      if (e.isComposing || e.keyCode===229) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        moveAddressSuggestion(isRight, 1);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        moveAddressSuggestion(isRight, -1);
        return;
      }
      if (e.key === "Tab") {
        const suggestion = currentAddressSuggestion(isRight);
        if (suggestion) {
          e.preventDefault();
          input.value = suggestion.path;
          ++input._suggestToken;
          hideAddressSuggestions(isRight);
        }
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        const suggestion = currentAddressSuggestion(isRight);
        if (suggestion) applyAddressSuggestion(suggestion.path, isRight);
        else {
          navigateAddressInput(input.value, isRight);
          exitEditMode(isRight);
          input.blur();
        }
      }
      if (e.key === "Escape") {
        exitEditMode(isRight);
        input.blur();
      }
    },undefined,"src.js.tabs.setupEditInput.b139a679e52e");
    const queryChanged = event => {
      const token = input._suggestToken = (input._suggestToken || 0) + 1;
      clearTimeout(input._suggestTimer);
      hideAddressSuggestions(isRight);
      if(event.isComposing||event.type==='compositionstart'||document.activeElement!==input)return;
      const query=input.value;
      input._suggestTimer = setTimeout(() => {
        if(token===input._suggestToken&&input.value===query&&document.activeElement===input)refreshAddressSuggestions(query, isRight, token);
      }, 80);
    };
    RHFilesUI.listen(input,"input",queryChanged,undefined,"src.js.tabs.setupEditInput.64bf8562d4ff");
    RHFilesUI.listen(input,"compositionstart",queryChanged,undefined,"address.ime.start");
    RHFilesUI.listen(input,"compositionend",queryChanged,undefined,"address.ime.end");
    RHFilesUI.listen(input,"blur", () => exitEditMode(isRight),undefined,"src.js.tabs.setupEditInput.1a8f1cf4d832");
  }
  setupEditInput("path-input", false);
  setupEditInput("right-path-input", true);
});
