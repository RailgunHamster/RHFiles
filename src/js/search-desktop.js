// Cordis search owns query state, pane lifetimes, keyboard shortcuts and result navigation.
G.searchActive = false;
G.searchQuery = '';

let _searchTimer = null;
let _searchRunning = false;
let _everythingAvailable = false;
let _searchMode = 'normal';
// Search always starts scoped to the current folder. Global search is an
// explicit, temporary mode so a previous session cannot surprise the user.
let _searchScope = 'folder';
localStorage.removeItem('rhfiles-search-scope');
let _searchRequestToken = 0;
let _searchOwner = null;
let _searchComposing = false;
let _searchStatus = null;

// The input is shared, but a completed result list belongs to one tab. Do not
// let a scheduled or in-flight search retarget a new pane, even after A-B-A.
function cancelSearchRequest(){
  clearTimeout(_searchTimer);
  if(_searchStatus&&_searchStatus.node.textContent===_searchStatus.label){
    _searchStatus.node.textContent=_searchStatus.before;
  }
  _searchStatus=null;
  _searchTimer=null;
  _searchRequestToken++;
  _searchRunning=false;
}
function syncSearchPane(){
  const tab=getActivePaneState();
  if(!tab||_searchOwner===tab)return;
  cancelSearchRequest();
  _searchOwner=tab;
  const result=tab._searchResult;
  G.searchActive=!!result;
  G.searchQuery=result?.query||'';
  G.searchBasePath=result?.scopePath||'';
  G.searchScope=result?.scopePath?'folder':'global';
  const input=document.getElementById('filter-input');
  if(input)input.value='';
  if(result){
    _searchScope=result.scope;
    if(_searchMode!==result.mode)toggleSearchMode(result.mode);
  }
  if(input)input.value=G.searchQuery;
  hideSearchHelp();
  updateSearchScopeUI();
}
function resetPaneSearch(tab){
  delete tab._searchResult;
  if(tab===_searchOwner)_searchOwner=null;
  syncSearchPane();
}
function closeFolderSearch(){
  const input=document.getElementById('filter-input');
  input.value='';
  hideSearchHelp();
  const tab=getActivePaneState();
  const pending=tab?._searchResult||isRecyclePath(tab?.path)?applyFilter():cancelSearchRequest();
  focusFilePane(G.dualOn&&G.lastActivePane==='right'?'right-file-list':'file-list');
  return pending;
}

function getSearchFolderPath() {
  const path = getActivePaneState()?.path || '';
  if(typeof isDevicePath==='function'&&isDevicePath(path)||typeof isFtpPath==='function'&&isFtpPath(path))return path;
  if (IS_MAC) return path.startsWith('/') ? path : null;
  return /^[A-Za-z]:\\/.test(path) || path.startsWith('\\\\') ? path : null;
}

function updateSearchScopeUI() {
  const btn = document.getElementById('btn-search-scope');
  const input = document.getElementById('filter-input');
  const folderPath = getSearchFolderPath();
  if(typeof isRecyclePath==='function'&&isRecyclePath(getActivePaneState()?.path)){
    if(btn){btn.disabled=true;btn.classList.remove('active');btn.title=recycleText('search');}
    if(input)input.placeholder=recycleText('search');return;
  }
  const globalEnabled = G.settings.globalSearchEnabled !== false;
  if (!globalEnabled && _searchScope === 'global') _searchScope = 'folder';
  const folderScope = _searchScope === 'folder' && !!folderPath;
  if (btn) {
    btn.disabled = !folderPath || !globalEnabled;
    btn.classList.toggle('active', folderScope);
    btn.innerHTML = folderScope
      ? '<svg width="12" height="12" viewBox="0 0 16 16" fill="none"><path d="M1.5 4.5h4.8L8 6h6.5v6.8h-13V4.5z" stroke="currentColor" stroke-width="1"/></svg>'
      : '<svg width="12" height="12" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="6.2" stroke="currentColor" stroke-width="1"/><path d="M2 8h12M8 2c1.8 1.7 2.7 3.7 2.7 6S9.8 12.3 8 14M8 2C6.2 3.7 5.3 5.7 5.3 8S6.2 12.3 8 14" stroke="currentColor" stroke-width=".8"/></svg>';
    const title = !globalEnabled
      ? t('search.globalDisabledTitle')
      : (folderScope ? t('search.scopeFolderTitle') : t('search.scopeGlobalTitle'));
    btn.title = title;
    btn.setAttribute('aria-label', title);
  }
  if (input && !input.value) {
    input.placeholder = folderScope
      ? t('search.inFolderPlaceholder', {folder:pathLeaf(folderPath)||displayPath(folderPath)})
      : t('search.globalPlaceholder');
  }
  const engineChip = document.getElementById('search-engine-chip');
  if (engineChip) {
    engineChip.textContent = folderScope ? '⚡ '+t('search.currentFolder') : '⚡ Everything';
    engineChip.classList.toggle('global-active', !folderScope && globalEnabled);
  }
}

RHFilesUI.listen(window,'rhfiles-device-names',()=>{
  const active=getActivePaneState();
  if(isDevicePath(active?.path))updateSearchScopeUI();
  for(const [right,tab] of [[false,getTab()],[true,G.dualOn&&G.rp]]){
    const result=tab?._searchResult;
    if(isDevicePath(result?.scopePath))renderSearchBreadcrumb(result.query,tab.entries.length,result.scopePath,right);
  }
},undefined,'search.deviceNames');

function toggleSearchScope() {
  if (!getSearchFolderPath()) return;
  if (G.settings.globalSearchEnabled === false) {
    showNotice(t('search.globalDisabledTitle'));
    return;
  }
  setSearchScope(_searchScope === 'folder' ? 'global' : 'folder');
}

function setSearchScope(scope) {
  const next = scope === 'global' ? 'global' : 'folder';
  if (next === 'global' && G.settings.globalSearchEnabled === false) {
    showNotice(t('search.globalDisabledTitle'));
    return;
  }
  if (next === 'global' && !getSearchFolderPath()) return;
  _searchScope = next;
  _searchRequestToken++;
  updateSearchScopeUI();
  const input = document.getElementById('filter-input');
  if (input && input.value.trim()) applyFilter();
}

function setGlobalSearchEnabled(enabled) {
  G.settings.globalSearchEnabled = !!enabled;
  if (!enabled) _searchScope = 'folder';
  saveSettings();
  updateSearchScopeUI();
  const input = document.getElementById('filter-input');
  if (input && input.value.trim()) applyFilter();
}

function applyFilter(event) {
  cancelSearchRequest();
  if(_searchComposing||event?.isComposing)return;
  const tab=_searchOwner=getActivePaneState();
  if(!tab)return;
  const query = document.getElementById("filter-input").value.trim();
  if(typeof isRecyclePath==='function'&&isRecyclePath(getActivePaneState()?.path)){recycleSetQuery(query);return;}
  if (query.length === 0) {
    hideQuickSearch();
    if(!tab._searchResult)return;
    return G.dualOn && G.lastActivePane === 'right' ? rpNavigateTo(tab.path, false) : navigateTo(tab.path, false);
  }
  const token=_searchRequestToken,path=tab.path;
  _searchTimer = setTimeout(() => {
    if(token===_searchRequestToken&&tab===getActivePaneState()&&tab.path===path)runSearch(query);
  }, query.length < 2 ? 400 : 250);
}

function toggleSearchMode(mode) {
  const modes = ['normal', 'regex', 'wildcard'];
  const labels = [t('search.modeNormal'), t('search.modeRegex'), t('search.modeWildcard')];
  const idx = modes.includes(mode)?modes.indexOf(mode):(modes.indexOf(_searchMode) + 1) % modes.length;
  _searchMode = modes[idx];
  const btn = document.getElementById("btn-search-mode");
  if (btn) {
    btn.textContent = _searchMode === 'regex' ? '.*' : _searchMode === 'wildcard' ? '*?' : 'Ab';
    btn.title = t('search.modeTooltip', {mode: labels[idx]});
  }
  const input = document.getElementById("filter-input");
  if (input && input.value.trim().length >= 1) {
    applyFilter();
  }
}

function toggleSearchHelp() {
  const help = document.getElementById("search-help-popover");
  if (!help) return;
  help.style.display = help.style.display === 'block' ? 'none' : 'block';
}

function hideSearchHelp() {
  const help = document.getElementById("search-help-popover");
  if (help) help.style.display = 'none';
}

function initDoubleCtrlSearch() {
  let lastCtrlTap = null;
  let ctrlPress = null;
  const reset = () => { lastCtrlTap = null; ctrlPress = null; };
  RHFilesUI.listen(document,'keydown', e => {
    // A Ctrl used for selection or a shortcut is not a tap. In particular,
    // Ctrl+click followed by Ctrl+C/Delete must never move focus to search.
    // Right Ctrl has its own context-menu gesture in keyboard.js.
    if (e.key !== 'Control' || e.location === 2 || e.repeat || e.shiftKey || e.altKey || e.metaKey || e.isComposing) {
      reset();
      return;
    }
    ctrlPress = performance.now();
  },undefined,"src.js.tabs.initDoubleCtrlSearch.ea5a60ea371d");
  RHFilesUI.listen(document,'keyup', e => {
    if (e.key !== 'Control') return;
    const now = performance.now();
    const pressedAt = ctrlPress;
    ctrlPress = null;
    if (pressedAt === null || e.location === 2 || e.ctrlKey || e.shiftKey || e.altKey || e.metaKey ||
        e.isComposing || now - pressedAt > 300) { reset(); return; }
    // Wait for the second release, so a second press can still become a chord.
    if (lastCtrlTap !== null && now - lastCtrlTap < 350) {
      reset();
      const input = document.getElementById('filter-input');
      if (input && document.activeElement !== input) { input.focus(); input.select(); }
    } else {
      lastCtrlTap = now;
    }
  },undefined,"src.js.tabs.initDoubleCtrlSearch.release");
  RHFilesUI.listen(document,'pointerdown',reset,true,"src.js.tabs.initDoubleCtrlSearch.pointer");
  RHFilesUI.listen(window,'blur',reset,undefined,"src.js.tabs.initDoubleCtrlSearch.blur");
}

async function initQuickSearch() {
    const input=document.getElementById("filter-input");
    if(input){
      RHFilesUI.listen(input,'compositionstart',()=>{_searchComposing=true;cancelSearchRequest();},undefined,'search.composition.start');
      RHFilesUI.listen(input,'compositionend',()=>{_searchComposing=false;if(document.activeElement===input)applyFilter();},undefined,'search.composition.end');
      RHFilesUI.listen(input,'keydown', e => {
        if(_searchComposing||e.isComposing||e.keyCode===229)return;
        if(e.key==='Escape'){
          e.preventDefault();
          e.stopPropagation();
          closeFolderSearch();
        }else if(e.key==='Enter'&&_searchTimer){
          e.preventDefault();
          runSearch(input.value.trim());
        }
      },undefined,"src.js.tabs.initQuickSearch.5801b44cd747");
    }
    syncSearchPane();
    initDoubleCtrlSearch();
    try {
        // Do NOT eagerly spawn Everything at startup: launching it here pops the
        // user's existing Everything window to the front (single-instance forward)
        // and its first-run indexing stalls the machine. It is started lazily by
        // the first quick search instead (see ensure_everything_running).
        _everythingAvailable = await call("is_everything_available", {});
        updateSearchScopeUI();
    } catch (e) {}
}

function describeSearchError(error) {
  const raw = typeof error === 'string' ? error
    : (error && typeof error.message === 'string' ? error.message : String(error || ''));
  const tagged = /^([^|]+)\|(.*)$/s.exec(raw);
  const code = tagged ? tagged[1] : '';
  const details = tagged ? tagged[2] : raw;
  const key = code === 'EVERYTHING_IPC_UNAVAILABLE' ? 'ipcUnavailable'
    : code === 'EVERYTHING_DB_NOT_READY' ? 'indexNotReady'
    : code === 'EVERYTHING_START_TIMEOUT' ? 'startTimeout'
    : code === 'SEARCH_TIMEOUT' ? 'timeout'
    : 'generic';
  return { key, details: details || t('search.unknownError') };
}

function renderSearchFailure(query, error, isRight) {
  const info = describeSearchError(error);
  const list = document.getElementById(isRight ? 'right-file-list' : 'file-list');
  const status = document.getElementById(isRight ? 'right-status-count' : 'status-count');
  if (status) status.textContent = t('search.failedTitle');
  if (!list) return;

  clearFileListForNavigation(list);
  const panel = document.createElement('div');
  panel.className = 'navigation-error search-error-state';
  panel.innerHTML =
    '<svg class="navigation-error-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
      '<circle cx="10.5" cy="10.5" r="6.5" stroke="currentColor" stroke-width="1.7"/>' +
      '<path d="m15.5 15.5 5 5M10.5 7.2v4.2M10.5 14.2v.1" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>' +
    '</svg>' +
    `<div class="navigation-error-title">${esc(t('search.failedTitle'))}</div>` +
    `<div class="navigation-error-body">${esc(t(`search.${info.key}Body`))}</div>` +
    `<details class="navigation-error-details"><summary>${esc(t('nav.errorDetails'))}</summary><div>${esc(info.details)}</div></details>`;
  const actions = document.createElement('div');
  actions.className = 'navigation-error-actions';
  const retry = document.createElement('button');
  retry.className = 'dialog-btn primary';
  retry.textContent = t('nav.retry');
  RHFilesUI.listen(retry,'click', () => {
    if(!panel.isConnected)return;
    G.lastActivePane=isRight?'right':'left';
    updatePaneFocusUI();
    runSearch(query);
  },undefined,"src.js.tabs.renderSearchFailure.831d415d6df2");
  actions.appendChild(retry);
  if (info.key === 'ipcUnavailable' || info.key === 'indexNotReady' || info.key === 'startTimeout') {
    const openEverything = document.createElement('button');
    openEverything.className = 'dialog-btn';
    openEverything.textContent = t('search.openEverything');
    RHFilesUI.listen(openEverything,'click', async () => {
      try { await call('open_everything', {}); }
      catch (openError) { showNotice(t('status.searchError', { error: openError })); }
    },undefined,"src.js.tabs.renderSearchFailure.adcdee34990a");
    actions.appendChild(openEverything);
  }
  panel.appendChild(actions);
  list.appendChild(panel);
}

async function runSearch(query) {
    cancelSearchRequest();
    const isRight = G.dualOn && G.lastActivePane === 'right';
    const tab = _searchOwner = isRight ? G.rp : getTab();
    if(!tab||!query||isRecyclePath(tab.path))return;
    const path=tab.path;
    const statusId = isRight ? 'right-status-count' : 'status-count';
    const requestToken = _searchRequestToken;
    const current=()=>requestToken===_searchRequestToken&&tab===getActivePaneState()&&path===tab.path&&
      document.getElementById("filter-input").value.trim()===query;
    const device=typeof isDevicePath==='function'&&isDevicePath(tab.path)?RHFilesDevicePaths.parse(tab.path):null;
    const scopePath = device ? (_searchScope==='folder'?device.uri:RHFilesDevicePaths.make(device.group,device.peer)) : _searchScope === 'folder' ? getSearchFolderPath() : null;
    const modePrefix = _searchMode === 'regex' ? 'regex:' : _searchMode === 'wildcard' ? 'wildcards:' : '';
    const fullQuery = modePrefix + query;
    function present(results,error){
        if (!current())return false;
        tab._refreshToken=(tab._refreshToken||0)+1;
        tab._searchResult={query,scopePath,scope:_searchScope,mode:_searchMode,error};
        G.searchActive = true;
        G.searchQuery = query;
        G.searchScope = scopePath ? 'folder' : 'global';
        G.searchBasePath = scopePath || '';
        if(!isRight&&tab.path==='home://'){hideHomePage();showFileContent();}
        tab.entries = results;
        tab.sel.clear();
        tab.lastIdx = -1;
        tab._workspaceReveal=0;
        tab._keyboardRange=null;
        delete tab._columnSelection;
        renderSearchBreadcrumb(query, results.length, scopePath, isRight);
        if(error){
          updateStatus(tab,statusId,isRight?null:'status-selection');
          renderSearchFailure(query,error,isRight);
        }
        else{
          renderFiles(tab, isRight ? 'right-file-list' : 'file-list', statusId, isRight ? null : 'status-selection', isRight);
          document.getElementById(statusId).textContent = t('search.results', {count: results.length});
        }
        updatePreviewForSelection(isRight);
        return true;
    }
    _searchRunning = true;
    try {
        const node=document.getElementById(statusId);
        _searchStatus={node,before:node.textContent,label:t('status.searching')};
        node.textContent=_searchStatus.label;
        const request = scopePath && isFtpPath(scopePath)
          ? ftpEntries(scopePath).then(entries => entries.filter(entry => entry.name.toLocaleLowerCase().includes(query.toLocaleLowerCase())))
          : scopePath
          ? call("search_recursive", { path: scopePath, query: fullQuery, maxResults: 500 })
          : call("quick_search", { query: fullQuery, maxResults: 500 });
        const results = await withTimeout(request, device?18000:12000, 'SEARCH_TIMEOUT|The search did not finish within its bounded time limit');
        return present(results);
    } catch (e) {
        return present([],e||t('search.unknownError'));
    } finally {
        if (requestToken === _searchRequestToken){_searchRunning=false;_searchStatus=null;}
    }
}

function renderSearchBreadcrumb(query, count, scopePath, isRight) {
    const scopeName = scopePath ? pathLeaf(scopePath)||displayPath(scopePath) : t('search.scopeGlobal');
    const scopeLabel = scopePath ? t('search.scopeFolder', {folder: scopeName}) : t('search.scopeGlobal');
    const bc = document.getElementById(isRight ? 'right-breadcrumb' : 'breadcrumb');
    if (!bc) return;
    const location = scopePath && isDevicePath(scopePath) ? displayPath(scopePath) : scopePath;
    const fullTitle = scopePath ? `${location} — ${query}` : query;
    bc.innerHTML = `<span class="bc-item" title="${esc(fullTitle)}" style="color:var(--accent);font-weight:500">🔍 ${esc(query)}</span>` +
        `<span class="bc-sep">‹</span><span class="bc-item" title="${esc(location || scopeLabel)}">${esc(scopeLabel)}</span>` +
        `<span style="color:var(--text-4);font-size:11px;margin-left:6px;flex-shrink:0">${esc(t('search.resultCount', {count}))}</span>` +
        `<span class="breadcrumb-spacer" style="flex:1;cursor:text;min-width:20px;display:block;height:30px"></span>`;
    revealBreadcrumbTail(bc);
}

function hideQuickSearch() {}

// --- deep search (legacy stubs, keep for compatibility) ---
G.deepSearch = false;
function toggleDeepSearch() {}
async function runDeepSearch() {}
