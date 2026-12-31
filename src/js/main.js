// main.js — initialization and event wiring

let _startupWatchdogTimer = null;

function startupIssueText(error) {
  if (error && typeof error.message === 'string') return error.message;
  return String(error || 'Unknown startup error');
}

function reportStartupIssue(stage, error) {
  call('log_error', {
    message: `Startup ${stage}: ${startupIssueText(error)}`,
    source: 'startup',
    stack: error?.stack || '',
  }).catch(() => {});
}

function beginStartupWatchdog() {
  clearTimeout(_startupWatchdogTimer);
  _startupWatchdogTimer = setTimeout(() => {
    if (G.startupReady === true) return;
    const tab = typeof getTab === 'function' ? getTab() : null;
    const list = document.getElementById('file-list');
    const homeVisible = document.getElementById('home-page')?.style.display !== 'none';
    if (list && !homeVisible && tab?._loaded !== true && list.childElementCount === 0
        && typeof renderNavigationError === 'function') {
      renderNavigationError(
        tab?.path || '',
        new Error(t('nav.startupTimedOutDetail')),
        false,
      );
    }
    reportStartupIssue('watchdog', new Error('Application initialization did not finish within 12 seconds'));
  }, 12000);
}

function completeStartup() {
  G.startupReady = true;
  try { window.mountDesktopWorkspace?.(); } catch (error) { reportStartupIssue('workspace', error); }
  // Windows 0.1.169 uses the desktop executable for both WSL and SMB
  // discovery. Finish the actual window's boot before launching either helper.
  const boot=typeof componentUpdates!=='undefined'?componentUpdates.confirmBoot():Promise.resolve();
  void boot.then(()=>{
    scheduleOptionalDiscovery();
    if(!IS_MAC)void detectWSLDistros();
  }).catch(error=>reportStartupIssue('optional-discovery',error));
  document.documentElement.dataset.appReady = 'true';
  clearTimeout(_startupWatchdogTimer);
  _startupWatchdogTimer = null;
  if (G.windowLabel === 'main' && (IS_MAC || /^Win/i.test(globalThis.navigator?.platform || ''))) {
    call('update_main_window_ready', {}).catch(error => reportStartupIssue('update-window', error));
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  beginStartupWatchdog();
  try {
    await withTimeout(initI18n(), 3500, 'Language resources timed out');
  } catch (error) {
    reportStartupIssue('language', error);
  }
  applyI18n();
  initSidebarOrder();
  if (typeof initCommands === 'function') initCommands();
  if (typeof restorePreviewPane === 'function') restorePreviewPane();
  document.querySelectorAll(".layout-btn").forEach(b => b.classList.toggle("active", b.dataset.layout === G.layout));
  renderTabs();
  updateSortArrows();

  {
    const [knownFolders, label] = await Promise.all([
      withTimeout(call("get_known_folders", {}), 3000, 'Known folders timed out').catch(async error => {
        reportStartupIssue('known-folders', error);
        const home = await withTimeout(
          call("get_env", { key: "USERPROFILE" }),
          1500,
          'Home folder lookup timed out',
        ).catch(() => FS_ROOT);
        return { home: home || FS_ROOT };
      }),
      withTimeout(call("get_window_label", {}), 2000, 'Window label timed out').catch(error => {
        reportStartupIssue('window-label', error);
        return "main";
      }),
    ]);
    G.knownFolders = knownFolders || {};
    G.homeDirPath = G.knownFolders.home || FS_ROOT;
    G.windowLabel = label || "main";
  }

  let saved = null;
  let geo = null;
  try {
    const ws = await withTimeout(
      call("load_window_state", { windowId: G.windowLabel }),
      3000,
      'Saved window state timed out',
    );
    if (ws && ws.state_json) {
      try {
        const parsed = JSON.parse(ws.state_json);
        if (parsed.initial_path) {
          saved = { activeTab: 0, tabs: [{ id: 0, path: parsed.initial_path, sortF: "name", sortAsc: true }] };
        } else if (parsed.tabs) {
          saved = parsed;
        }
      } catch(e) {}
      geo = ws;
    }
  } catch (error) {
    reportStartupIssue('saved-window-state', error);
  }

  if (!saved) saved = loadTabState();

  const startPath = G.homeDirPath || FS_ROOT;
  if (saved && saved.tabs && saved.tabs.length > 0) {
    G.tabs = saved.tabs.map((st, i) => ({
      id: st.id || i, path: migrateLegacyKnownFolderPath(st.path || startPath),
      history: [migrateLegacyKnownFolderPath(st.path || startPath)], historyIdx: 0,
      entries: [], sel: new Set(), lastIdx: -1,
      _loaded: false,
      sortF: st.sortF || "name", sortAsc: st.sortAsc !== undefined ? st.sortAsc : true,
      pinned: st.pinned === true,
      _restoredSelPaths: st.selPaths || [],
      _restoredScrollTop: st.scrollTop || 0,
    }));
    normalizePinnedTabOrder(G.tabs);
    G.activeTab = saved.activeTab || G.tabs[0].id;
    G.nextTabId = Math.max(...G.tabs.map(t => t.id)) + 1;
    if (saved.rightTabs && saved.rightTabs.length > 0) {
      G.rpTabs = saved.rightTabs.map((st, index) => ({
        id: st.id || 100000 + index,
        path: migrateLegacyKnownFolderPath(st.path || startPath),
        history: [migrateLegacyKnownFolderPath(st.path || startPath)], histIdx: 0,
        entries: [], sel: new Set(), lastIdx: -1,
        _loaded: false,
        sortF: st.sortF || 'name', sortAsc: st.sortAsc !== false,
        pinned: st.pinned === true,
      }));
      normalizePinnedTabOrder(G.rpTabs);
      G.activeRpTab = saved.activeRpTab && G.rpTabs.some(tab => tab.id === saved.activeRpTab)
        ? saved.activeRpTab
        : G.rpTabs[0].id;
      G.rp = getRightTab(G.activeRpTab);
      G.nextRpTabId = Math.max(...G.rpTabs.map(tab => tab.id)) + 1;
      G.rpInitialized = true;
    }
  } else {
    getTab().path = startPath;
    getTab().history = [startPath];
    getTab().historyIdx = 0;
  }

  let initialPathLoaded = false;
  try {
    initialPathLoaded = await withTimeout(
      navigateTo(getTab().path, false),
      5000,
      "Initial folder load timed out"
    );
  } catch (error) {
    reportStartupIssue('initial-folder', error);
  }
  if (saved?.transferToken && typeof BroadcastChannel === 'function') {
    const bus = new BroadcastChannel('rhfiles-tab-' + saved.transferToken);
    const path = saved.tabs[0].path;
    bus.postMessage({label:G.windowLabel,path,loaded:!!initialPathLoaded && getTab().path===path});
    bus.close();
  }
  if (!initialPathLoaded) {
    try {
      initialPathLoaded = await withTimeout(
        navigateTo(FS_ROOT, false),
        3000,
        "Fallback folder load timed out"
      );
    } catch (error) {
      reportStartupIssue('fallback-folder', error);
    }
  }
  if (!initialPathLoaded) await navigateTo("home://", false);
  if (typeof syncFileDialogIntegration === 'function') {
    await withTimeout(
      syncFileDialogIntegration(true),
      3000,
      'Windows integration startup timed out',
    ).catch(error => reportStartupIssue('windows-integration', error));
    RHFilesUI.listen(window,'focus', () => scheduleFileDialogIntegrationSync(true),undefined,"src.js.main.top.e202c1fc48a3");
  }

  // restore selection and scroll position after navigation
  const activeTab = getTab();
  if (activeTab._restoredSelPaths && activeTab._restoredSelPaths.length > 0) {
    activeTab.sel = new Set();
    activeTab._restoredSelPaths.forEach(p => {
      const idx = activeTab.entries.findIndex(e => e.path === p);
      if (idx >= 0) activeTab.sel.add(idx);
    });
    if (activeTab.sel.size > 0) {
      activeTab.lastIdx = [...activeTab.sel].pop();
    }
    delete activeTab._restoredSelPaths;
    renderFiles(activeTab, "file-list", "status-count", "status-selection");
    updatePreviewForSelection();
  }
  if (activeTab._restoredScrollTop) {
    const listEl = document.getElementById("file-list");
    const scrollTarget = activeTab._restoredScrollTop;
    delete activeTab._restoredScrollTop;
    requestAnimationFrame(() => { if (listEl) listEl.scrollTop = scrollTarget; });
  }
  Promise.allSettled([
    withTimeout(loadDrives(), 3000, "Drive discovery timed out"),
    withTimeout(loadTagList(), 3000, "Tag loading timed out"),
    withTimeout(loadPinnedFolders(), 3000, "Pinned folder loading timed out").then(()=>desktopConfigSync.init()),
    deviceBrowser.refresh().catch(error=>showNotice(String(error))),
  ]);
  document.querySelectorAll(".sidebar-item[data-nav]").forEach(el => {
    const navPath = homeDir(el.dataset.nav);
    // Expose the real folder so sidebar drag & drop (and hover spring-loading)
    // can resolve Quick access rows, which only carry a data-nav name.
    if (navPath) el.dataset.path = navPath;
    RHFilesUI.listen(el,"click", () => navigateTo(navPath || homeDir(el.dataset.nav)),undefined,"src.js.main.top.73d98c22b5d6");
  });
  networkLocations.init().catch(error=>showNotice(String(error)));
  loadRecentList();
  call('get_instance_profile', {}).then(profile => {
    if (profile?.desktopIdentified === false) showNotice(t('settings.desktopFallback'));
  }).catch(() => {});

  initQuickSearch();
  loadCloudProviders();
  if (!IS_MAC) {
    try { detectWindowsLibraries(); } catch(e) {}
  }
  startFileWatch();
  setupProgressListener();
  if (G.windowLabel === 'main' && typeof loadInterruptedOperationReports === 'function') {
    loadInterruptedOperationReports();
  }
  initBoxSelection(document.getElementById("file-list"));
  initBoxSelection(document.getElementById("right-file-list"));

  // single instance: listen for navigate-to-path from second instance
  const listen = window.__TAURI_INTERNALS__?.event?.listen || window.__TAURI__?.event?.listen;
  if (listen) {
    listen('shell-open-request',event=>shellDefaults.openRequest(event.payload).catch(error=>showNotice(String(error)))).catch(()=>{});
    listen('device-groups-changed',()=>deviceBrowser.refresh().catch(error=>showNotice(String(error)))).catch(()=>{});
    listen("navigate-to-path", (event) => {
      if (event.payload) navigateAddressInput(event.payload, false);
    }).catch(() => {});
    listen("deep-link://request", (event) => {
      try {
        const urls = event.payload && event.payload.urls ? event.payload.urls : [];
        if (urls.length > 0) {
          const rawPath = urls[0].replace(/^rhfiles:\/\//, '');
          let path = IS_MAC ? '/' + rawPath.replace(/^\/+/, '') : rawPath.replace(/\//g, '\\');
          if (path) navigateAddressInput(path, false);
        }
      } catch (e) {}
    }).catch(() => {});
  }

  call('shell_defaults_request',{}).then(request=>request&&shellDefaults.openRequest(request)).catch(error=>showNotice(String(error)));

  // double-click handling for left pane
  RHFilesUI.listen(document.getElementById("file-list"),"dblclick", async e => {
    const row = e.target.closest(".file-row");
    if (!row) return;
    const idx = parseInt(row.dataset.index);
    const file = getTab().entries[idx];
    if (!file) return;
    await activateEntry(file, false, idx);
  },undefined,"src.js.main.top.ad9cb772e8f2");

  // double-click handling for right pane
  RHFilesUI.listen(document.getElementById("right-file-list"),"dblclick", async e => {
    const row = e.target.closest(".file-row");
    if (!row) return;
    const idx = parseInt(row.dataset.index);
    const file = G.rp.entries[idx];
    if (!file) return;
    await activateEntry(file, true, idx);
  },undefined,"src.js.main.top.09a073bc322b");

  // Close overlays on backdrop click
  document.querySelectorAll(".dialog-backdrop, .palette-backdrop").forEach(el => {
    RHFilesUI.listen(el,"click", () => {
      closeCommandPalette();
      closeBatchRename();
      closeProperties();
      closeTagDialog();
      closeSettings();
      closeConflict();
    },undefined,"src.js.main.top.73d98c22b5d6");
  });

  // ESC closes all overlays
  RHFilesUI.listen(document,"keydown", e => {
    if (e.key === "Escape" && !e.defaultPrevented) {
      if (typeof isMediaWaterfallOpen === 'function' && isMediaWaterfallOpen()) return;
      if (document.body.classList.contains('preview-fullscreen-active')) {
        togglePreviewFullscreen(false);
        e.preventDefault();
        return;
      }
      closeDiskUsageDialog();
      closeCommandPalette();
      closeBatchRename();
      closeProperties();
      closeTagDialog();
      closeSettings();
      closeConflict();
      if (typeof closeMediaConvertDialog === 'function') closeMediaConvertDialog();
    }
  },undefined,"src.js.main.top.1ed4e9f445ad");

  if (G.windowLabel === "main") {
    const runAutomaticUpdateCheck = () => {
      if (isAutomaticUpdateCheckEnabled()) checkForUpdates(false);
    };
    setTimeout(runAutomaticUpdateCheck, UPDATE_CHECK_STARTUP_DELAY_MS);
    setInterval(runAutomaticUpdateCheck, UPDATE_CHECK_INTERVAL_MS);
    if (/Win/i.test(globalThis.navigator?.platform || '')) {
      setInterval(runAutomaticPluginCheck, PLUGIN_CHECK_INTERVAL_MS);
    }
  }
  applyToolbarConfig();
  syncVisibilityToggleUI();

  let _cleanupDone = false;
  setInterval(() => {
    try {
      const listEl = document.getElementById("file-list");
      const state = {
        activeTab: G.activeTab,
        tabs: G.tabs.map(t => ({
          id: t.id,
          path: t.path,
          selPaths: [...(t.sel || [])].map(i => t.entries[i]?.path).filter(Boolean),
          scrollTop: listEl && t.id === G.activeTab ? listEl.scrollTop : (t._savedState?.scrollTop || 0),
          sortF: t.sortF,
          sortAsc: t.sortAsc,
          pinned: t.pinned === true,
        })),
        activeRpTab: G.activeRpTab,
        rightTabs: (G.rpTabs || []).map(t => ({
          id: t.id,
          path: t.path,
          sortF: t.sortF,
          sortAsc: t.sortAsc,
          pinned: t.pinned === true,
        })),
      };
      call("save_current_window_geometry", {
        stateJson: JSON.stringify(state),
      }).catch(() => {});
      if (!_cleanupDone) {
        _cleanupDone = true;
        call("cleanup_stale_windows", {}).catch(() => {});
      }
    } catch(e) {}
  }, 15000);
  completeStartup();
});

RHFilesUI.listen(document,"contextmenu", e => {
  showApplicationContextMenu(e);
},undefined,"src.js.main.top.758bd09f74b7");

window.addEventListener('error', (e) => {
    call("log_error", {
        message: e.message || String(e.error),
        source: e.filename || "",
        stack: e.error?.stack || ""
    }).catch(() => {});
});

window.addEventListener('unhandledrejection', (e) => {
    call("log_error", {
        message: String(e.reason),
        source: "promise",
        stack: e.reason?.stack || ""
    }).catch(() => {});
});

function getUpdateSource() {
  return G.settings.updateSourceMode === 'github' ? getGithubUpdateSource() : getCnbUpdateSource();
}

function getCnbUpdateSource() {
  return String(G.settings.cnbUpdateSource || '').trim() || DEFAULT_CNB_UPDATE_SOURCE;
}

function getGithubUpdateSource() {
  return String(G.settings.githubUpdateSource || '').trim() || DEFAULT_GITHUB_UPDATE_SOURCE;
}

const UPDATE_CHECK_STARTUP_DELAY_MS = 5000;
const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
const PLUGIN_CHECK_INTERVAL_MS = 15 * 60 * 1000;

function runAutomaticPluginCheck(){
  if(typeof componentUpdates==='undefined'||!isAutomaticUpdateInstallEnabled())return;
  if(G.settings.proxyEnabled===true&&!getUpdateProxy())return;
  // An hourly shell check, opening Settings, and a plugin tick can coincide.
  // Share cached results without letting timer jitter skip the following tick.
  return componentUpdates.check(false,true,getUpdateSource(),PLUGIN_CHECK_INTERVAL_MS-60_000);
}

function isAutomaticUpdateCheckEnabled() {
  return G.settings.autoUpdateEnabled !== false;
}

function canCheckForUpdates(manual) {
  return !!manual || isAutomaticUpdateCheckEnabled();
}

function hasRunningFileTasks() {
  return typeof _operationTasks !== 'undefined' && [..._operationTasks.values()].some(task=>task.status==='running');
}

function isAutomaticUpdateInstallEnabled() {
  return /Win/i.test(globalThis.navigator?.platform || '') && isAutomaticUpdateCheckEnabled() && G.settings.autoInstallUpdates===true;
}

function resumeAutomaticUpdate() {
  if(!G._automaticUpdatePending||G._updateCheckRunning||hasRunningFileTasks())return;
  const checked=G._automaticUpdateChecked;
  clearTimeout(G._automaticUpdateTimer);G._automaticUpdateTimer=null;
  G._automaticUpdatePending=false;
  G._automaticUpdateChecked=null;
  if(isAutomaticUpdateInstallEnabled())return checkForUpdates(false,checked);
}

function clearAutomaticUpdateDefer(){
  clearTimeout(G._automaticUpdateTimer);G._automaticUpdateTimer=null;
  G._automaticUpdatePending=false;G._automaticUpdateChecked=null;
}

async function updateReadiness(automatic){
  if(hasRunningFileTasks())return {ready:false,reasons:['file_tasks'],retryAfterMs:5000};
  try{return await call('get_update_readiness',{automatic});}
  catch(_){return {ready:false,reasons:['activity_unknown'],retryAfterMs:30000};}
}

async function deferAutomaticUpdate(checked,readiness){
  if(!isAutomaticUpdateInstallEnabled()){clearAutomaticUpdateDefer();return;}
  clearTimeout(G._automaticUpdateTimer);
  G._automaticUpdatePending=true;G._automaticUpdateChecked=checked;
  if(checked.status.pendingRestart){
    G._updateProgress={phase:'ready',version:checked.status.availableVersion,percentage:100};
    try{await call('defer_update',{});}catch(_){} // Closing the helper is best effort; never restart busy files.
  }
  updateSettingsStatusText(checked.status);
  // One local-only, bounded timer while an update is pending. Reuse the exact
  // checked/downloaded version; do not repeatedly hit the update server.
  if(G._automaticUpdatePending&&isAutomaticUpdateInstallEnabled()){
    const delay=Math.max(5000,Math.min(60000,Number(readiness?.retryAfterMs)||5000));
    G._automaticUpdateTimer=setTimeout(resumeAutomaticUpdate,delay);
  }
}

function getUpdateProxy() {
  if (G.settings.proxyEnabled !== true) return null;
  return String(G.settings.proxyUrl || '').trim() || 'http://127.0.0.1:7890';
}

function proxyAddressParts(value) {
  const address = String(value || '').trim() || 'http://127.0.0.1:7890';
  try {
    const parsed = new URL(address.includes('://') ? address : 'http://' + address);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password
        || parsed.pathname !== '/' || parsed.search || parsed.hash) throw Error('Invalid proxy address');
    return {protocol:parsed.protocol.slice(0,-1),host:parsed.hostname.replace(/^\[|\]$/g,''),port:parsed.port || (parsed.protocol === 'https:' ? '443' : '80')};
  } catch (_) {
    // Keep an invalid imported address visible for correction, never silently
    // replace a user's custom proxy with the local default.
    return {protocol:'http',host:address,port:'7890'};
  }
}

function proxyAddressFromParts(parts) {
  const protocol = String(parts.protocol || 'http').trim();
  const host = String(parts.host || '').trim() || '127.0.0.1';
  const port = String(parts.port ?? '').trim() || '7890';
  if (!['http','https'].includes(protocol)) throw Error('settings.proxyInvalidProtocol');
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw Error('settings.proxyInvalidPort');
  if (/[\s\/@?#\\]/.test(host)) throw Error('settings.proxyInvalidHost');
  const authority = host.includes(':') && !host.startsWith('[') ? '[' + host + ']' : host;
  try {
    const parsed = new URL(protocol + '://' + authority + ':' + Number(port));
    if (!parsed.hostname || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) throw Error('Invalid host');
    // Keep the port explicit even when it is the protocol's standard port.
    return protocol + '://' + parsed.hostname + ':' + Number(port);
  } catch (_) {
    throw Error('settings.proxyInvalidHost');
  }
}

function classifyUpdateFailureText(error) {
  const text = String(error || '').toLowerCase();
  if (/code:\s*32|running processes prevented|being used by another process|used by another process|另一个程序正在使用|进程无法访问/.test(text)) return 'locked';
  if (/code:\s*112|not enough space|no space left|磁盘空间不足/.test(text)) return 'disk-space';
  if (/checksum|data corruption|corrupt|损坏/.test(text)) return 'package';
  if (/access denied|permission denied|拒绝访问/.test(text)) return 'permission';
  if (/timed out|timeout|connection|network|dns|unable to retrieve|无法连接/.test(text)) return 'network';
  return 'unknown';
}

function normalizedUpdateFailure(error) {
  if (error && typeof error === 'object' && error.message) return error;
  const message = String(error || '').trim();
  return message ? {category: classifyUpdateFailureText(message), message} : null;
}

function renderUpdateFailure(failure) {
  const container = document.getElementById('settings-update-failure');
  const textElement = document.getElementById('settings-update-failure-text');
  const logButton = document.getElementById('settings-update-log');
  if (!container || !textElement) return;
  const normalized = normalizedUpdateFailure(failure);
  if (!normalized) {
    container.hidden = true;
    textElement.textContent = '';
    container.title = '';
    if (logButton) logButton.hidden = true;
    return;
  }

  const category = ['locked', 'permission', 'disk-space', 'package', 'network'].includes(normalized.category)
    ? normalized.category
    : 'unknown';
  const key = {
    locked: 'update.failureLocked',
    permission: 'update.failurePermission',
    'disk-space': 'update.failureDiskSpace',
    package: 'update.failurePackage',
    network: 'update.failureNetwork',
    unknown: 'update.failureUnknown',
  }[category];
  const version = normalized.targetVersion ? ' ' + normalized.targetVersion : '';
  const lines = [t(key, {version})];
  if (category === 'locked' && normalized.searchPath) {
    lines.push(t('update.failureLockHint', {path: normalized.searchPath}));
  }
  const technical = String(normalized.technicalDetail || normalized.message || '').trim();
  if (technical) {
    const bounded = technical.length > 360 ? technical.slice(0, 357) + '...' : technical;
    lines.push(t('update.failureDetail', {error: bounded}));
  }
  textElement.textContent = lines.join('\n');
  container.title = [normalized.message, normalized.technicalDetail, normalized.logPath]
    .filter(Boolean)
    .join('\n');
  container.hidden = false;
  if (logButton) logButton.hidden = !normalized.logPath;
}

async function refreshLastUpdateFailure() {
  try {
    G._lastUpdateFailure = await call('get_last_update_failure', {});
  } catch (error) {
    G._lastUpdateFailure = null;
  }
  renderUpdateFailure(G._updateTransientFailure || G._lastUpdateFailure);
  return G._lastUpdateFailure;
}

async function openUpdateFailureLog() {
  const path = G._lastUpdateFailure?.logPath;
  if (!path) return;
  try {
    await call('open_in_windows_explorer', {path, isDirectory:false});
  } catch (error) {
    showNotice(t('update.openLogFailed', {error: String(error)}));
  }
}

function updateSettingsStatusText(status, error, state) {
  G._updateTransientFailure = error ? normalizedUpdateFailure(error) : null;
  const element = document.getElementById('settings-update-status');
  renderUpdateFailure(G._updateTransientFailure || G._lastUpdateFailure);
  if (!element) return;
  element.title = error ? String(error) : '';
  const progress = G._updateProgress;
  if (!error && G._automaticUpdatePending && isAutomaticUpdateInstallEnabled()) {
    element.textContent=t('update.waitingForTasks');
  } else if (!error && progress && ['downloading','verifying','applying'].includes(progress.phase)) {
    if (progress.phase === 'downloading') {
      element.textContent = t('update.statusDownloading', {version:progress.version || '',percentage:progress.percentage || 0,
        downloaded:fmtSize(progress.downloadedBytes || 0), total:fmtSize(progress.totalBytes || 0),speed:fmtSize(progress.speed || 0)});
    } else element.textContent = t(progress.phase === 'verifying' ? 'update.verifying' : 'update.restarting');
    renderUpdateFailure(null);
  } else if (state === 'disabled') {
    element.textContent = t('update.statusDisabled');
  } else if (state === 'proxy-required') {
    element.textContent = t('update.statusProxyRequired');
  } else if (error) {
    element.textContent = t('update.statusError');
  } else if (!status) {
    element.textContent = t('update.statusUnknown');
  } else if (!status.managed) {
    element.textContent = t(IS_MAC ? 'update.macStatusBootstrap' : 'update.statusBootstrap', {version: status.currentVersion || ''});
  } else if (status.availableVersion) {
    element.textContent = t(status.pendingRestart ? 'update.statusReady' : 'update.statusAvailable', {
      version: status.availableVersion,
    });
  } else {
    element.textContent = t('update.statusCurrent', {version: status.currentVersion || ''});
  }
}

function updateDownloadProgress(payload) {
  if (!payload || !['downloading','verifying','ready','applying','failed'].includes(payload.phase)) return;
  G._updateProgress = {...payload};
  if (payload.phase === 'ready') {
    G._updateStatus = {...G._updateStatus,managed:true,pendingRestart:true,availableVersion:payload.version};
    updateSettingsStatusText(G._updateStatus);
  } else updateSettingsStatusText(G._updateStatus,payload.phase === 'failed' ? payload.message : null);
}

async function refreshUpdateSettingsStatus() {
  const button = document.getElementById('settings-check-update');
  if (G._updateProgress && ['downloading','verifying','applying'].includes(G._updateProgress.phase)) {
    updateSettingsStatusText(G._updateStatus); if (button) button.disabled = true; return;
  }
  await refreshLastUpdateFailure();
  if (!isAutomaticUpdateCheckEnabled()) {
    updateSettingsStatusText(null, null, 'disabled');
    if (button) button.disabled = false;
    return;
  }
  if (G.settings.proxyEnabled === true && !getUpdateProxy()) {
    updateSettingsStatusText(null, null, 'proxy-required');
    if (button) button.disabled = false;
    return;
  }
  if (G._updateCheckRunning) return;
  G._updateCheckRunning = true;
  updateSettingsStatusText(null);
  if (button) button.disabled = true;
  let checked;
  try {
    const source=getUpdateSource(),proxy=getUpdateProxy();
    if(typeof componentUpdates!=='undefined')void componentUpdates.check(false,isAutomaticUpdateInstallEnabled(),source);
    const status = await call('check_updates', {source,proxy});
    checked={source,proxy,status};
    G._updateStatus = status;
    updateSettingsStatusText(status);
  } catch (error) {
    updateSettingsStatusText(null, error);
  } finally {
    if (button) button.disabled = false;
    G._updateCheckRunning = false;
  }
  if(checked&&isAutomaticUpdateInstallEnabled())return checkForUpdates(false,checked);
}

async function checkForUpdates(manual, checked, checkPlugins = true) {
  if (!canCheckForUpdates(manual)) {
    updateSettingsStatusText(null, null, 'disabled');
    return;
  }
  if (G.settings.proxyEnabled === true && !getUpdateProxy()) {
    updateSettingsStatusText(null, null, 'proxy-required');
    if (manual) showNotice(t('update.proxyRequired'));
    return;
  }
  if (G._updateCheckRunning) return;
  await refreshLastUpdateFailure();
  if (G._updateCheckRunning) return;
  G._updateCheckRunning = true;
  clearAutomaticUpdateDefer();
  let automatic=false,offered;
  const button = document.getElementById('settings-check-update');
  if (button) button.disabled = true;
  try {
    const source = getUpdateSource();
    const proxy = getUpdateProxy();
    if(checkPlugins&&typeof componentUpdates!=='undefined')void componentUpdates.check(manual,!manual&&isAutomaticUpdateInstallEnabled(),source);
    const status = checked?.source===source&&checked.proxy===proxy ? checked.status : await call('check_updates', {source, proxy});
    G._updateStatus = status;
    updateSettingsStatusText(status);

    if (!status || !status.managed) {
      if (manual) showNotice(t(IS_MAC ? 'update.macBootstrapRequired' : 'update.bootstrapRequired'));
      return;
    }
    if (!status.availableVersion) {
      if (manual) showNotice(t('update.noUpdate', {version: status.currentVersion || ''}));
      return;
    }
    automatic = !manual && isAutomaticUpdateInstallEnabled();
    offered={source,proxy,status};
    const readiness=await updateReadiness(automatic);
    if(automatic&&(!isAutomaticUpdateInstallEnabled()||source!==getUpdateSource()||proxy!==getUpdateProxy()))return;
    if (!readiness?.ready) {
      if(automatic)await deferAutomaticUpdate(offered,readiness);
      if (manual) showNotice(t('update.busy'));
      return;
    }

    const version = status.availableVersion;
    const noticeKey = 'rhfiles-update-notified';
    if (!manual && !automatic && localStorage.getItem(noticeKey) === version) return;
    const notes = String(status.releaseNotes || '').trim();
    const confirmed = automatic || await showConfirmDialog({
      kind: 'update',
      title: t(status.pendingRestart ? 'update.readyTitle' : 'update.availableTitle'),
      message: t(status.pendingRestart ? 'update.readyMessage' : 'update.availableMessage', {version}),
      detail: notes ? notes.slice(0, 12000) : t('update.restartHint'),
      detailMarkdown: Boolean(notes),
      confirmLabel: t(status.pendingRestart ? 'update.restartNow' : 'update.downloadRestart'),
      cancelLabel: t('update.later'),
    });
    if (!confirmed) {
      localStorage.setItem(noticeKey, version);
      return;
    }

    if (!status.pendingRestart) {
      updateDownloadProgress({phase:'downloading',version,percentage:0});
      await call('download_update', {source, proxy, appearance:updateTransitionAppearance(),targetVersion:version});
      offered.status={...status,pendingRestart:true};G._updateStatus=offered.status;
    }
    if(automatic && (!isAutomaticUpdateInstallEnabled()||source!==getUpdateSource()||proxy!==getUpdateProxy()))return;
    const beforeApply=await updateReadiness(automatic);
    if(automatic&&(!isAutomaticUpdateInstallEnabled()||source!==getUpdateSource()||proxy!==getUpdateProxy()))return;
    if(!beforeApply?.ready){
      if(automatic)await deferAutomaticUpdate(offered,beforeApply);
      else {try{await call('defer_update',{});}catch(_){}showNotice(t('update.busy'));}
      return;
    }
    updateDownloadProgress({phase:'applying',version,percentage:100});
    try { saveTabState(); } catch (error) {}
    if (hasRunningFileTasks()) {
      throw new Error(t('update.busy'));
    }
    await call('apply_update', {source, proxy, appearance:updateTransitionAppearance(),targetVersion:version,automatic});
  } catch (error) {
    const deferred=/\[update_(?:busy|deferred)\]/.test(String(error));
    if(automatic&&offered&&deferred){
      await deferAutomaticUpdate(offered,{retryAfterMs:5000});return;
    }
    if(deferred){try{await call('defer_update',{});}catch(_){}}
    if (String(error).includes('[update_other_instances]')) error = t('update.otherInstances');
    else if (deferred) error = t('update.busy');
    updateDownloadProgress({phase:'failed',message:String(error)});
    if (manual) showNotice(t('update.failed', {error: String(error)}));
  } finally {
    G._updateCheckRunning = false;
    if (button) button.disabled = false;
  }
}
