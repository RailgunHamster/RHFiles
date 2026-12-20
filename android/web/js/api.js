/* Thin bridge to the Rust backend.
 *
 * Every backend call goes through `invoke()` so there is exactly one place that
 * knows how the frontend talks to Tauri, and exactly one place that reports a
 * command failure to the user. */

const api = (() => {
  const listeners = new Set();
  let nativeId = 0;
  const nativePending = new Map();
  let nativeVersion = 0;
  let nativeBack = false;
  let appUpdates = false;
  let nativePlayback = false,automation=false;
  let deviceTransfers=false;
  let nativeThumbnails=false,adaptiveLayout=false,restoreNavigation=false,nativeEbooks=false,dualPane=false,nearby=false,configBackup=false,configSync=false,storageAnalysis=false,windowFullscreen=false,initPromise;
  const host=()=>window.parent!==window?window.parent.RHFilesWorkbench:null;
  function nativeCall(command, args = {}) {
    if(host())return Promise.resolve().then(()=>host().call(window,'native',command,args));
    const bridge = window.RHFilesNative;
    if (!bridge) return Promise.reject(new Error('本版本或系统 WebView 暂不支持此系统操作'));
    bridge.onmessage = (event) => {
      let response;
      try { response = JSON.parse(event.data); } catch { return; }
      const pending = nativePending.get(response.id);
      if (!pending) return;
      nativePending.delete(response.id); clearTimeout(pending.timer);
      if (response.error) pending.reject(new Error(response.error)); else pending.resolve(response.result);
    };
    return new Promise((resolve, reject) => {
      const id = ++nativeId;
      const timeout = /\.pick$/.test(command) ? 300000 : 60000;
      const timer = setTimeout(() => { nativePending.delete(id); reject(new Error('系统操作超时；后台任务可在任务列表查看，请勿重复提交')); }, timeout);
      nativePending.set(id, { resolve, reject, timer });
      try { bridge.postMessage(JSON.stringify({ id, command, args })); }
      catch (error) { clearTimeout(timer); nativePending.delete(id); reject(error); }
    });
  }

  /**
   * Locates the IPC entry point.
   *
   * Tauri 2 injects `__TAURI_INTERNALS__.invoke` into every WebView, but only
   * exposes the friendlier `window.__TAURI__.core.invoke` namespace when the
   * config sets `app.withGlobalTauri`. Relying on the latter alone is what made
   * the first device build show an empty list: the page loaded, every call
   * rejected with "Tauri IPC is unavailable", and nothing said why.
   *
   * Resolved on every call rather than captured once, so a harness that swaps the
   * bridge after load takes effect, and so both shapes work.
   */
  function bridge() {
    const internals = window.__TAURI_INTERNALS__;
    if (internals && typeof internals.invoke === 'function') return internals.invoke.bind(internals);
    const global = window.__TAURI__;
    if (global && global.core && typeof global.core.invoke === 'function') return global.core.invoke;
    return null;
  }

  /** `true` when a backend is reachable at all; used by the boot screen. */
  function available() {
    return !!host()||bridge() !== null;
  }

  function invoke(command, args) {
    if(host())return Promise.resolve().then(()=>host().call(window,'rust',command,args));
    const call = bridge();
    if (!call) {
      return Promise.reject(new Error('the app backend is not reachable from this page'));
    }
    return call(command, args || {});
  }

  function onError(handler) {
    listeners.add(handler);
    return () => listeners.delete(handler);
  }

  function report(command, error) {
    const message = typeof error === 'string' ? error : (error && error.message) || String(error);
    for (const handler of listeners) handler(command, message);
  }

  function wrap(command) {
    return (args) => invoke(command, args).catch((error) => {
      report(command, error);
      throw error;
    });
  }

  const virtual = path => /^(content|remote):\/\//.test(path || '');
  async function job(op, args, onProgress) {
    const id = await nativeCall('job.start', { op, args });
    while (true) {
      const status = await nativeCall('job.status', { id });
      if(onProgress)onProgress(status);
      window.dispatchEvent(new CustomEvent('rhfiles-task', { detail: status }));
      if (!['queued','scanning','running','paused'].includes(status.state)) {
        const failures = [...(status.failures || [])];
        for (const path of args.sources || []) if (!status.completed.includes(path) && !failures.some(f => f.path === path)) failures.push({path,message:status.message || '任务未完成'});
        if (status.message && !failures.length && status.state !== 'completed') throw new Error(status.message);
        return { moved:status.outputs, deleted:status.completed, failures, bytes:status.bytes, jobId:id };
      }
      await new Promise(resolve => setTimeout(resolve, 650));
    }
  }

  /**
   * Android package id, hard-coded because it is also the value in
   * tauri.conf.json (`identifier`). Used to build `package:` intent URIs.
   */
  const ANDROID_PACKAGE = 'com.railgunhamster.rhfiles';

  /**
   * Opens a system settings screen for this app.
   *
   * An `intent:` URI navigated from the WebView is handed to Android, which is
   * the documented way for a WebView-based app to reach its own settings without
   * a native bridge. `ACTION_APPLICATION_DETAILS_SETTINGS` is used rather than
   * the Android-11-specific "all files access" screen because it exists on every
   * API level this app supports and always contains the permission toggles.
   */
  function openAppSettings() {
    if (host()||window.RHFilesNative) return nativeCall('settings');
    const uri = `intent:#Intent;action=android.settings.APPLICATION_DETAILS_SETTINGS;` +
      `data=package:${ANDROID_PACKAGE};end`;
    try {
      window.location.href = uri;
      return Promise.resolve(true);
    } catch (error) {
      return Promise.reject(new Error(error && error.message ? error.message : 'intent was refused'));
    }
  }

  return {
    onError,
    raw: invoke,
    available,
    appInfo: wrap('app_info'),
    openAppSettings,
    nativeAvailable: () => !!host()||!!window.RHFilesNative,
    automationAvailable:()=>automation,
    featuresAvailable: () => nativeVersion >= 2,
    transferSettingsAvailable:()=>deviceTransfers,
    nativeBackAvailable: () => nativeBack,
    updatesAvailable: () => appUpdates,
    playbackAvailable: () => nativePlayback,
    initNative() { return initPromise||=(async()=>{if(host()||window.RHFilesNative){try{const capabilities=host()?host().capabilities(window):await nativeCall('capabilities');deviceTransfers=capabilities.deviceTransfers===true;automation=capabilities.automation===true;nativeVersion=capabilities.version||0;nativeBack=capabilities.nativeBack===true;appUpdates=capabilities.appUpdates===true;nativePlayback=capabilities.nativePlayback===true;nativeThumbnails=capabilities.nativeThumbnails===true;adaptiveLayout=capabilities.adaptiveLayout===true;restoreNavigation=capabilities.restoreNavigation===true;nativeEbooks=capabilities.nativeEbooks===true;dualPane=capabilities.dualPane===true;nearby=capabilities.nearby===true;configBackup=capabilities.configBackup===true;configSync=capabilities.configSync===true;storageAnalysis=capabilities.storageAnalysis===true;windowFullscreen=capabilities.windowFullscreen===true;}catch{}}})();},
    analysisAvailable:()=>storageAnalysis,
    syncAvailable:()=>configSync,
    backupAvailable:()=>configBackup,
    nearbyAvailable:()=>nearby,
    dualPaneAvailable:()=>dualPane,
    ebooksAvailable:()=>nativeEbooks,
    shouldRestoreNavigation:()=>restoreNavigation,
    adaptiveAvailable:()=>adaptiveLayout,
    native: nativeCall,
    playMedia:(entry,entries)=>nativeCall('media.play',mobileMedia.playback(entry,entries)),
    imageUrl:entry=>entry.path.startsWith('remote://')?nativeCall('media.image',{path:entry.path,maxEdge:1920}).then(value=>value.dataUrl):Promise.resolve(api.assetUrl(entry.path)),
    runJob: job,
    isVirtual: virtual,
    systemOpen: async path=>{if(path.startsWith('remote://')&&/\.apk$/i.test(path)){const cached=await api.cacheApk(path);return document.hidden?cached:nativeCall('cache.install',{jobId:cached.jobId});}return nativeCall('open',{path});},
    shareFile: (path) => nativeCall('share', { path }),
    systemTheme: (dark) => host()||window.RHFilesNative ? nativeCall('theme', { dark }) : Promise.resolve(),
    systemFullscreen: (enabled) => windowFullscreen ? nativeCall('window.fullscreen', { enabled: !!enabled }) : Promise.resolve(),

    // Device
    storageRoots: () => nativeVersion >= 2 ? nativeCall('roots') : invoke('get_storage_roots'),
    async permissionStatus() {
      const status = await invoke('get_permission_status');
      if (host()||window.RHFilesNative) status.manageExternalStorage = await nativeCall('permission');
      return status;
    },
    scanStorageSizes: wrap('scan_storage_sizes'),

    // Filesystem
    listDir: async args => {
      const result = virtual(args.path) ? await nativeCall('list',args)
        : globalThis.RHFilesDirectory ? RHFilesDirectory.decode(await invoke('list_dir_batch',args),true)
        : await invoke('list_dir',args);
      result.entries = result.entries.map(entry => ({...entry,parentPath:result.path}));
      return result;
    },
    createDirectory: args => virtual(args.parent) ? nativeCall('create',{...args,directory:true}) : invoke('create_directory',args),
    createFile: args => virtual(args.parent) ? nativeCall('create',{...args,directory:false}) : invoke('create_file',args),
    renameEntry: args => virtual(args.path) ? nativeCall('rename',{path:args.path,name:args.newName}) : invoke('rename_entry',args),
    deletePolicy: paths=>nativeCall('delete.policy',{paths}),
    deleteEntries: args => nativeVersion >= 2 ? job('delete',{sources:args.paths,permanent:args.permanent!==false,revisions:args.revisions||{}}) : invoke('delete_entries',args),
    copyEntries: args => nativeVersion >= 2 ? job('copy',args) : invoke('copy_entries',args),
    moveEntries: args => nativeVersion >= 2 ? job('move',args) : invoke('move_entries',args),
    entryExists: wrap('entry_exists'),
    readTextPreview: args=>nativeVersion>=2?nativeCall('text.preview',{...args,requestId:args.requestId||crypto.randomUUID()}):wrap('read_text_preview')(args),
    cancelTextPreview: requestId=>nativeVersion>=2?nativeCall('text.preview.cancel',{requestId}):Promise.resolve(),
    cacheApk: async (path,onProgress)=>{const result=await job('cache-open',{path},onProgress),status=await nativeCall('job.status',{id:result.jobId});if(status.state!=='completed')throw Error(status.message||'安装包缓存已取消或未完成');return result;},
    fileHash: wrap('file_hash'),
    readThumbnail: args=>args.path.startsWith('remote://')&&args.kind==='image'?nativeCall('media.image',{path:args.path,maxEdge:192}):nativeThumbnails?nativeCall('media.thumbnail',args):wrap('read_thumbnail')(args),

    // Index
    indexStart: wrap('index_start'),
    indexStop: wrap('index_stop'),
    indexClear: wrap('index_clear'),
    indexStatus: wrap('index_status'),
    searchFiles: wrap('search_files'),
    browseLibrary: args => nativeVersion >= 2 && ['image','audio','video'].includes(args.category) ? nativeCall('media.library',args) : invoke(args.albums||args.folder?'browse_library_folders':'browse_library',args),
    assetUrl(path) {
      if(host())return host().call(window,'asset',path);
      const convert = window.__TAURI_INTERNALS__?.convertFileSrc || window.__TAURI__?.core?.convertFileSrc;
      if (!convert) throw new Error('本版本未提供媒体文件访问接口');
      return convert(path, 'asset');
    },

    // Reverse server (phone as a file source for a PC)
    serverStatus: () => nativeCall('fileServer.state'),
    serverValidateShare: args => nativeCall('fileServer.validateShare',args),
    serverStart: args => nativeCall('fileServer.start',args),
    serverStartOnLaunch: roots => nativeCall('fileServer.startOnLaunch',{roots}),
    serverSetRecycleBinAccess: enabled => nativeCall('fileServer.setRecycleBinAccess',{enabled:!!enabled}),
    serverStop: () => nativeCall('fileServer.stop'),

    // Diagnostics
    logs: wrap('get_logs'),
    clearLogs: wrap('clear_logs'),

    /**
     * Writes a line into the backend diagnostics log. Used at the few points
     * where a silent failure would leave no trace at all: the boot path and every
     * directory listing. Never throws — a debugging aid must not break the
     * feature it is meant to observe.
     */
    note(scope, message) {
      return invoke('debug_note', { scope: String(scope), message: String(message) })
        .catch(() => undefined);
    },
  };
})();
