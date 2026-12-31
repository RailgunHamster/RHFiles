/* RHFiles mobile shell: explicit routes, bounded lists and independent tasks.
 * The layout follows File Manager Plus's familiar category-home/browser model;
 * icons, implementation and branding are RHFiles's own. */
(() => {
  const $ = (id) => document.getElementById(id);
  const saved = (key, fallback) => { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } };
  const cache = (key, value) => {localStorage.setItem(key, value);if(key==='rhfiles.favorites')window.dispatchEvent(new Event('rhfiles-config-changed'));};
  const navigationKey='rhfiles.navigation'+(workbench.id==='second'?'.second':'');
  let peerTask=null;
  const paneHost=()=>workbench.parentHost();
  const dual=()=>!!paneHost()?.dual(window);
  const blocked=()=>!!state.task||!!peerTask;
  const categories = [
    ['image', '图片', '#9662b7'], ['audio', '音频', '#27877f'], ['video', '视频', '#c36268'],
    ['document', '文档', '#528bc1'], ['archive', '压缩包', '#b08451'], ['apk', '安装包', '#27877f'], ['recent', '最近修改', '#63879a'],
  ];
  const labels = Object.fromEntries(categories.map(([id, label]) => [id, label]));
  let favorites = [];
  try { favorites = JSON.parse(saved('rhfiles.favorites', '[]')).filter((item) => typeof item.path === 'string' && typeof item.name === 'string').slice(0, 100); } catch {}
  const state = {
    route: { screen: 'home' }, stack: [], roots: [], root: '/storage/emulated/0', entries: [],
    listing: null, selected: new Set(), clipboard: null, favorites, task: null,
    view: saved('rhfiles.view', 'list') === 'grid' ? 'grid' : 'list',
    sort: saved('rhfiles.sort', 'name'), sortExplicit: !!saved('rhfiles.sort', ''), hidden: saved('rhfiles.hidden', '0') === '1',
    permissions: null, index: null, server: null, busy: false,navigationError:null,
  };
  let navigationId = 0, searchId = 0, searchTimer, indexTimer, quitArmedAt = 0,bootReady=false;
  let checkedServerAutoStart=false;
  let refreshPromise = null, refreshAgain = false;
  let navigationTimer,lastNavigationSnapshot='';
  function currentListScroll(){return window.rhfilesWorkspacePane?.offset?.()??$('filelist').scrollTop;}
  function rememberNavigation(){
    if(!state.permissions||document.hidden)return;
    try{
      const value={version:1,root:state.root,route:{...state.route,scroll:currentListScroll()},stack:state.stack.slice(-128),selected:[...state.selected],clipboard:state.clipboard};
      const json=JSON.stringify(value);if(json!==lastNavigationSnapshot){cache(navigationKey,json);lastNavigationSnapshot=json;}
    }catch{} // A full/disabled cache never prevents browsing or file operations.
  }
  function savedNavigation(){
    try{const value=JSON.parse(saved(navigationKey,'null'));return value?.version===1&&['home','folder','library','favorites','search','tool'].includes(value.route?.screen)?value:null;}catch{return null;}
  }
  const folderParents = new Map();
  const deviceRootEntries = new Map();
  const deviceRootPending = new Set();
  let homeSnapshot='';
  const sameRoute = (a, b) => androidNavStack.sameRoute(a, b);
  const normRoot = p => String(p || '').replace(/\/+$/, '');
  const isRootPath = (a, b) => !!a && !!b && normRoot(a).toLowerCase() === normRoot(b).toLowerCase();
  const rootFor = (path) => {
    if (!path) return undefined;
    const target = normRoot(path);
    const targetLower = target.toLowerCase();
    return state.roots.filter((root) => {
      const r = normRoot(root.path);
      if (targetLower.startsWith('remote://') && r.toLowerCase().startsWith('remote://')) {
        const rLower = r.toLowerCase();
        return targetLower === rLower || targetLower.startsWith(rLower + '/');
      }
      return target === r || target.startsWith(r + '/');
    }).sort((a,b) => b.path.length - a.path.length)[0];
  };
  // A Home shortcut has a navigation root, not a different filesystem path.
  // Carry it only within that subtree; ordinary storage/favorite routes stay real.
  const folderRoute = (path, label, parentPath) => {
    const {boundary,boundaryLabel}=state.route;
    return {screen:'folder',path,label,parentPath,...(boundary && (path===boundary || path.startsWith(boundary+'/')) ? {boundary,boundaryLabel} : {})};
  };
  const rootLabel = (root) => root?.provider ? root.label : root?.removable ? '外部存储' : '内部存储';
  const pathLabel = (path) => {
    if (!path) return '';
    const root = rootFor(path);
    if (!root) {
      const m = /^remote:\/\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}(\/.*)?$/i.exec(String(path).trim());
      if (m) {
        const rhRoots = state.roots.filter(r => r.protocol === 'rhfiles');
        const tail = fmt.displayPath('remote://x' + (m[1] || '')).slice('remote://x'.length) || '/';
        if (rhRoots.length === 1) return 'rh://' + rhRoots[0].label + tail;
        return 'rh://' + tail.replace(/^\/+/, '');
      }
      return fmt.displayPath(path);
    }
    const base = fmt.displayPath(normRoot(root.path));
    const full = fmt.displayPath(normRoot(path));
    const tail = full.toLowerCase().startsWith(base.toLowerCase()) ? full.slice(base.length) : '';
    if (root.protocol === 'rhfiles') {
      return 'rh://' + root.label + (tail || '/');
    }
    return rootLabel(root) + tail;
  };
  const copyablePath = (path) => {
    if (!path) return '';
    if (String(path).startsWith('remote://')) return pathLabel(path);
    return String(path);
  };
  const folderDisplayName = (path) => {
    if (!path) return '';
    const root = rootFor(path);
    if (root && isRootPath(path, root.path)) return rootLabel(root);
    return fmt.baseName(fmt.displayPath(path));
  };
  function internalStorageRoot() {
    return state.roots.find(r => !r.removable && !r.network && !r.provider && !api.isVirtual(r.path))?.path
      || state.roots.find(r => !r.network && !r.provider && !api.isVirtual(r.path))?.path
      || (!api.isVirtual(state.root) ? state.root : '/storage/emulated/0');
  }
  function builtinDefaultDownloadDir() {
    return internalStorageRoot().replace(/\/+$/, '') + '/Download';
  }
  function canUseDownloadDir(path) {
    if (typeof path !== 'string') return false;
    const trimmed = path.trim();
    if (!trimmed || trimmed.length > 4096 || trimmed.includes('\0') || trimmed.startsWith('remote://')) return false;
    if (trimmed.startsWith('content://')) return true;
    return trimmed.startsWith('/') && !trimmed.split('/').includes('..');
  }
  function defaultDownloadDir() {
    const raw = String(saved('rhfiles.downloadDir', '') || '').trim();
    if (canUseDownloadDir(raw)) {
      return { path: raw, custom: true, label: pathLabel(raw), shortName: folderDisplayName(raw) || raw };
    }
    const fallback = builtinDefaultDownloadDir();
    return { path: fallback, custom: false, label: pathLabel(fallback), shortName: 'Download' };
  }
  function paintDefaultDownloadDir() {
    const dir = defaultDownloadDir();
    if ($('default-download-path')) $('default-download-path').textContent = '当前位置：' + dir.label + (dir.custom ? '' : '（默认）');
    if ($('btn-download-dir-reset')) $('btn-download-dir-reset').disabled = !dir.custom;
    if ($('btn-transfer-download-dir')) $('btn-transfer-download-dir').textContent = '默认下载文件夹：' + dir.label;
  }
  function setDefaultDownloadDir(path) {
    if (path == null || String(path).trim() === '') {
      try { localStorage.removeItem('rhfiles.downloadDir'); } catch {}
      paintDefaultDownloadDir();
      return defaultDownloadDir();
    }
    const trimmed = String(path).trim();
    const clean = trimmed.startsWith('content://') ? trimmed : (trimmed.replace(/\/+$/, '') || '/');
    if (!canUseDownloadDir(clean)) throw Error('默认下载文件夹路径无效，请选择本机或已授权目录');
    cache('rhfiles.downloadDir', clean);
    paintDefaultDownloadDir();
    return defaultDownloadDir();
  }
  async function chooseDownloadFolder() {
    const roots = state.roots.filter(root => !root.network && !String(root.path || '').startsWith('remote://'));
    if (!roots.length) {
      ui.openSheet('选择默认下载文件夹', [action('关闭', 'close', () => {})], '请先在「存储权限」中授权手机存储。');
      return;
    }
    const pickRoot = () => {
      ui.openSheet('选择存储位置', roots.map(root => action(rootLabel(root), 'folder', () => browse(root.path, root.path, [root.path]))), '选择默认下载文件夹所在的存储位置');
    };
    async function browse(path, boundary, trail = [boundary], offset = 0) {
      const loading = ui.el('p', 'sheet-note', '正在读取文件夹…');
      if (!ui.openSheet('选择默认下载文件夹', [])) return;
      $('sheet-panel').append(loading);
      try {
        const result = await api.listDir({ path, showHidden: state.hidden });
        if (!loading.isConnected) return;
        const directories = (result.entries || []).filter(entry => entry.isDir)
          .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN', { numeric: true, sensitivity: 'base' }));
        const actions = [
          action('使用此文件夹', 'check', () => {
            const next = setDefaultDownloadDir(path);
            ui.toast('默认下载文件夹已设为：' + next.label);
          }),
          action('新建文件夹', 'new', async () => {
            const name = await ui.prompt('新建文件夹', 'Downloads', '创建');
            if (!name) return browse(path, boundary, trail, offset);
            const created = await api.createDirectory({ parent: path, name });
            return browse(created, boundary, [...trail, created], 0);
          }),
        ];
        if (offset > 0) actions.push(action('上一页', 'up', () => browse(path, boundary, trail, Math.max(0, offset - 100))));
        if (trail.length > 1) actions.push(action('上一级', 'up', () => browse(trail[trail.length - 2], boundary, trail.slice(0, -1), 0)));
        else if (roots.length > 1) actions.push(action('切换存储位置', 'external', pickRoot));
        actions.push(...directories.slice(offset, offset + 100).map(entry => action(entry.name, 'folder', () => browse(entry.path, boundary, [...trail, entry.path], 0))));
        if (directories.length > offset + 100) actions.push(action('下一页', 'other', () => browse(path, boundary, trail, offset + 100)));
        ui.openSheet('选择默认下载文件夹', actions, '当前位置：' + pathLabel(path));
      } catch (err) {
        if (loading.isConnected) loading.textContent = '无法读取文件夹：' + (err?.message || err);
      }
    }
    const primaryPath = internalStorageRoot();
    const startRoot = roots.find(r => r.path === primaryPath) || roots[0];
    return browse(startRoot.path, startRoot.path, [startRoot.path], 0);
  }
  const isList = () => ['folder', 'library', 'favorites', 'search'].includes(state.route.screen);
  const currentDirectory=(route=state.route)=>mobileList.directoryFor(route);
  async function categoryPage(route){if(!route.folder)return api.browseLibrary({category:route.category,root:state.root,showHidden:state.hidden,limit:2000,albums:route.category!=='recent'});try{const listing=await api.listDir({path:route.folder});return {...listing,entries:mobileList.categoryFiles(listing.entries||[],route.category)};}catch(err){if(!state.permissions?.manageExternalStorage&&api.featuresAvailable()&&['image','video','audio'].includes(route.category))return api.browseLibrary({category:route.category,root:state.root,folder:route.folder,showHidden:state.hidden,limit:2000});throw err;}}
  const action = (label, icon, onSelect, danger = false) => ({ label, icon, onSelect, danger });
  function on(id, handler) {
    RHFilesUI.listen($(id),'click', () => Promise.resolve().then(handler).catch(error),undefined,"android.web.js.app.on.34a6cc45ce94");
  }
  function error(value) { ui.toast('操作失败：' + (value?.message || String(value)), 4500); }
  function button(label, icon, handler, className = 'nav-item') {
    const node = ui.el('button', className);
    node.type = 'button';
    node.innerHTML = ui.icon(icon);
    node.append(ui.el('span', '', label));
    RHFilesUI.listen(node,'click', () => Promise.resolve().then(handler).catch(error),undefined,"android.web.js.app.button.0cdafb83897b");
    return node;
  }

  function showPlaceholder(message, handler, caption) {
    $('placeholder').replaceChildren(ui.el('div', '', message));
    if (handler) $('placeholder').append(button(caption || '重试', 'refresh', handler, 'primary'));
    $('placeholder').hidden = false;
    $('filelist').hidden = true;
  }
  function renderShell() {
    rememberNavigation();
    if(document.body.classList.contains('wide-layout'))renderDrawer();
    const route = state.route, count = state.selected.size, pending = state.clipboard;
    const title = route.screen === 'home' ? 'RHFiles'
      : route.screen === 'folder' ? (route.boundary===route.path ? route.boundaryLabel : isRootPath(route.path, rootFor(route.path)?.path) ? rootLabel(rootFor(route.path)) : route.label || folderDisplayName(route.path))
      : route.screen === 'library' ? labels[route.category] + (route.folder ? ' · ' + fmt.baseName(route.folder) : '')
      : route.screen === 'favorites' ? '收藏夹'
      : route.screen === 'search' ? '搜索'
      : ({ settings: '设置', server: '从电脑访问', usage: '空间分析', remote:'网络位置',providers:'外置存储与网盘',apps:'应用管理',tasks:'文件任务',trash:'回收站',history:'历史记录',nearby:'附近互传' })[route.tool] || 'RHFiles';
    $('title').textContent = title;
    document.querySelector('.topbar').hidden = count > 0;
    $('selection-head').hidden = count === 0;
    $('sel-count').textContent = '已选择 ' + count + ' 项';
    $('selection-bar').hidden = count === 0;
    $('selection-rename-label').textContent = count > 1 ? '批量重命名' : '重命名';
    $('selection-bar').querySelector('[data-action="rename"]').disabled = !count || blocked() || !!state.staleError ||
      (count > 1 && (!api.featuresAvailable() || state.route.screen === 'library' && state.entries.some(e=>e.libraryAlbum)));
    for (const node of $('selection-bar').querySelectorAll('button')) if (node.dataset.action !== 'rename') node.disabled = blocked();
    $('pane-transfer-actions').hidden=!count||!dual();
    $('copy-to-pane').disabled=$('move-to-pane').disabled=blocked();
    $('filelist').classList.toggle('selecting', count > 0);
    $('browse-actions').hidden = !isList() || count > 0;
    $('btn-new').disabled = !currentDirectory() || blocked() || state.busy || !!state.staleError;
    $('list-status').hidden = !isList() || state.busy;
    if(state.staleError&&isList())$('list-status').textContent='未刷新 · 显示上次列表，请刷新后再修改文件';
    $('btn-search').hidden = route.screen === 'tool';
    $('pathbar').hidden = route.screen !== 'folder'&&route.screen!=='library';
    $('btn-up').setAttribute('aria-label',route.screen==='library'?(route.folder?'返回'+labels[route.category]+'分类':'返回首页'):'上一级');
    $('searchbar').hidden = route.screen !== 'search';
    const currentRoot = route.screen === 'folder' && route.path ? rootFor(route.path) : null;
    const remoteRootPath = route.screen === 'folder' && route.path?.startsWith('remote://')
      ? (currentRoot?.path || (mobileList.remoteId(route.path) ? 'remote://' + mobileList.remoteId(route.path) + '/' : ''))
      : '';
    if (remoteRootPath && currentRoot?.protocol === 'rhfiles' && !deviceRootEntries.has(remoteRootPath) && !deviceRootPending.has(remoteRootPath)) {
      deviceRootPending.add(remoteRootPath);
      api.listDir({ path: remoteRootPath }).then(res => {
        deviceRootEntries.set(remoteRootPath, res.entries || []);
        renderShell();
      }).catch(() => {}).finally(() => deviceRootPending.delete(remoteRootPath));
    }
    const sharedDrives = remoteRootPath ? mobileList.sharedDriveLetters(deviceRootEntries.get(remoteRootPath)) : [];
    const showDevicePathBar = route.screen === 'folder' && count === 0 && !pending && (currentRoot?.protocol === 'rhfiles' || sharedDrives.length > 0);
    if ($('device-path-bar')) {
      $('device-path-bar').hidden = !showDevicePathBar;
      const winInput = $('device-win-path-input');
      if (winInput && showDevicePathBar) {
        winInput.placeholder = sharedDrives.length
          ? '输入电脑路径（已共享 ' + sharedDrives.map(d => d + ':').join('、') + '），如 ' + sharedDrives[0] + ':\\Users\\40608\\Documents'
          : '输入电脑路径跳转，如 C:\\Users\\40608\\Documents';
      }
    }
    $('paste-bar').hidden = !pending || !!count || blocked();
    if (pending) {
      $('paste-label').textContent = (pending.mode === 'cut' ? '待移动 ' : '待复制 ') + pending.paths.length + ' 项';
      $('paste-destination').textContent = currentDirectory() ? '目标：' + pathLabel(currentDirectory()) : '请打开目标文件夹';
      $('btn-paste').textContent = pending.mode === 'cut' ? '移动到这里' : '粘贴到这里';
      $('btn-paste').disabled = !currentDirectory() || state.busy;
    }
    $('task-bar').hidden = !blocked();
    $('task-label').textContent = state.task?.label || peerTask || '';
    if (route.screen === 'folder'||route.screen==='library') {
      const path=currentDirectory(),root=path&&rootFor(path),boundary=route.screen==='folder'?route.boundary:null;
      const remoteParts = (fullPath, rootNode) => {
        const base = normRoot(rootNode.path);
        const prefixLabel = rootNode.protocol === 'rhfiles' ? 'rh://' + rootNode.label : rootLabel(rootNode);
        const out = [{ name: prefixLabel, path: rootNode.path }];
        const rest = normRoot(fullPath).slice(base.length).replace(/^\/+/, '');
        if (!rest) return out;
        let acc = base;
        for (const seg of rest.split('/')) {
          acc += '/' + seg;
          out.push({ name: fmt.baseName(fmt.displayPath(acc)), path: acc });
        }
        return out;
      };
      const parts = !path?[]:boundary ? [{name:route.boundaryLabel,path:boundary},...fmt.path2parts(path).filter(p=>p.path.startsWith(boundary+'/'))] : (path.startsWith('remote://') && root) ? remoteParts(path, root) : api.isVirtual(path) ? [{name:route.label || root?.label || '网络 / 授权位置',path}] : root ? [{ name: rootLabel(root), path: root.path }, ...fmt.path2parts(path).filter(p => p.path.startsWith(root.path + '/'))] : fmt.path2parts(path);
      $('crumbs').replaceChildren();
      if(route.screen==='library')$('crumbs').append(button(labels[route.category],route.category,()=>libraryUp(false),'crumb category-crumb'+(parts.length?'':' current')));
      parts.forEach((part, i) => {
        if (i||route.screen==='library') $('crumbs').append(ui.el('span', 'sep', '›'));
        const b = button(part.name, 'folder', () => go(folderRoute(part.path)), 'crumb' + (i === parts.length - 1 ? ' current' : ''));
        b.querySelector('svg').remove();
        $('crumbs').append(b);
      });
      requestAnimationFrame(() => { $('crumbs').scrollLeft = $('crumbs').scrollWidth; });
    }
    $('banner').hidden = !state.permissions || state.permissions.manageExternalStorage;
    if (!$('banner').hidden) {
      $('banner').replaceChildren(ui.el('span', '', '尚未获得所有文件访问权限，部分内容可能不可见。'));
      $('banner').append(button('去授权', 'open', () => api.openAppSettings(), 'text-btn'));
    }
  }
  function paintSelection(refreshShell=true) {
    if(state.selected.size)$('filelist').dispatchEvent(new Event('rhfiles-list-reset'));
    if(refreshShell)renderShell();
    for (const node of $('filelist').querySelectorAll('[data-path]')) {
      node.classList.toggle('selected', state.selected.has(node.dataset.path));
      node.classList.toggle('pending-cut',state.clipboard?.mode==='cut'&&state.clipboard.paths.includes(node.dataset.path));
      node.setAttribute('aria-selected', String(state.selected.has(node.dataset.path)));
    }
  }
  function toggleSelection(path) {
    const entry=state.entries.find(e=>e.path===path);
    if(entry?.libraryAlbum||entry?.isRecycleEntry)return;
    if (state.selected.has(path)) state.selected.delete(path); else state.selected.add(path);
    paintSelection();
  }
  function startSelection(entry){
    if(entry.libraryAlbum)return ui.toast('请先打开分类，再长按选择文件');
    if(entry.isRecycleEntry)return;
    state.selected.add(entry.path);paintSelection();
  }
  function clearSelection() { state.selected.clear(); paintSelection(); }

  function tile(grid, id, label, icon, color, note, handler, extra = {}) {
    const node = ui.el('button', 'home-tile' + (extra.variant ? ' ' + extra.variant : ''));
    node.dataset.tile = id;
    const graphic = ui.el('span', 'tile-icon');
    graphic.style.setProperty('--tile-color', color);
    graphic.innerHTML = ui.icon(icon);
    node.append(graphic, ui.el('strong', '', label), ui.el('small', '', note || ''));
    if (extra.percent != null) {
      const meter = ui.el('span', 'bento-meter');
      meter.setAttribute('aria-hidden', 'true');
      const fill = ui.el('span', 'bento-meter-fill');
      fill.style.width = `${extra.percent}%`;
      meter.append(fill);
      node.append(meter);
    }
    RHFilesUI.listen(node,'click', () => Promise.resolve().then(handler).catch(error),undefined,"android.web.js.app.tile.0cdafb83897b");
    grid.append(node);
  }
  function renderHome() {
    const homeRoots=state.roots.filter(root=>!root.network);
    // Capacity/index notifications must not replace nodes receiving an active
    // touch. Rebuild only when the navigation layout itself changes.
    const snapshot=JSON.stringify([state.roots.map(({path,label,removable,provider})=>({path,label,removable,provider})),state.root,api.featuresAvailable()]);
    const capacityOf=root=>Number.isFinite(root.totalBytes) && Number.isFinite(root.freeBytes)
      ? fmt.size(root.totalBytes-root.freeBytes)+' / '+fmt.size(root.totalBytes) : root.network ? '网络存储 · '+String(root.protocol||'SMB').toUpperCase() : root.provider ? '已授权存储' : root.removable ? fmt.baseName(root.path) : '本机文件';
    const percentOf=root=>Number.isFinite(root.totalBytes) && Number.isFinite(root.freeBytes) && root.totalBytes > 0
      ? Math.min(100, Math.max(4, Math.round(((root.totalBytes - root.freeBytes) / root.totalBytes) * 100))) : null;
    const noteText=state.index?.lastFinishedMs ? '分类基于文件名索引；新文件可通过更新索引加入。' : '图片、音频等分类需要先建立本机文件名索引。';
    const indexText=state.index?.indexing ? '正在建立索引…' : '更新索引';
    if(snapshot===homeSnapshot && $('home').childElementCount){
      homeRoots.forEach((root,i)=>{
        const tileNode=$('home').querySelector(`[data-tile="storage-${i}"]`);
        if(tileNode){
          tileNode.querySelector('small').textContent=capacityOf(root);
          const fill=tileNode.querySelector('.bento-meter-fill'),pct=percentOf(root);
          if(fill&&pct!=null)fill.style.width=`${pct}%`;
        }
      });
      $('home').querySelector('[data-tile="favorites"] small').textContent=state.favorites.length+' 个位置';
      const note=$('home').querySelector('.home-note');note.querySelector('.index-description').textContent=noteText;note.querySelector('button').setAttribute('aria-label',indexText);note.querySelector('button').disabled=!!state.index?.indexing;note.querySelector('.index-caption').textContent=state.index?.indexing?'正在更新索引…':fmt.count(state.index?.entryCount || 0)+' 个已索引项目';
      androidUpdates.paintHome();return;
    }
    homeSnapshot=snapshot;
    const home = $('home'), grid = ui.el('div', 'home-grid');
    home.replaceChildren(grid);
    for (const [i, root] of homeRoots.entries()) {
      const capacity = capacityOf(root);
      const variant = i === 0 ? (homeRoots.length === 1 ? 'bento-hero bento-span-3' : 'bento-hero bento-span-2') : 'bento-subhero';
      tile(grid, 'storage-' + i, rootLabel(root), ui.storageSymbol(root), '#5572d8', capacity, () => go({ screen: 'folder', path: root.path,label:rootLabel(root) }), { variant, percent: percentOf(root) });
    }
    tile(grid, 'downloads', '下载', 'download', '#b78a41', 'Download', () => go({ screen: 'folder', path: state.root + '/Download', boundary:state.root+'/Download', boundaryLabel:'下载' }), { variant: 'bento-category' });
    for (const [id, label, color] of categories) tile(grid, id, label, id, color, id === 'recent' ? '按修改时间' : '按文件类型', () => go({ screen: 'library', category: id }), { variant: 'bento-category' });
    tile(grid, 'favorites', '收藏夹', 'star', '#ca9940', state.favorites.length + ' 个位置', () => go({ screen: 'favorites' }), { variant: 'bento-category' });
    tile(grid, 'server', '从电脑访问', 'server', '#54877b', '局域网传输', () => go({ screen: 'tool', tool: 'server' }), { variant: 'bento-tool bento-connect' });
    tile(grid, 'usage', '空间分析', 'chart', '#8b739a', '查看文件占用', () => go({ screen: 'tool', tool: 'usage' }), { variant: 'bento-tool' });
    tile(grid, 'settings', '设置', 'settings', '#748193', '显示与权限', () => go({ screen: 'tool', tool: 'settings' }), { variant: 'bento-tool' });
    if (api.featuresAvailable()) for (const [id,label,icon,note] of androidFeatures.destinations) tile(grid,id,label,icon,'#648b9c',note,()=>id==='nearby'?androidNearby.open():go({screen:'tool',tool:id}), { variant: id==='nearby'||id==='remote' ? 'bento-tool bento-connect' : 'bento-tool' });
    const note=ui.el('section','home-note index-card'),symbol=ui.el('div','index-symbol');symbol.innerHTML=ui.icon('search');
    const copy=ui.el('div','index-copy');copy.append(ui.el('strong','index-caption',state.index?.indexing?'正在更新索引…':fmt.count(state.index?.entryCount || 0)+' 个已索引项目'),ui.el('p','index-description',noteText));
    const update=button('更新','refresh',rebuildIndex,'index-update');update.setAttribute('aria-label',indexText);update.disabled=!!state.index?.indexing;note.append(symbol,copy,update);
    home.append(note);
    androidUpdates.paintHome();
  }
  let drawerSignature='';
  function renderDrawer() {
    const signature=JSON.stringify([state.roots,state.favorites]);if(signature===drawerSignature)return;drawerSignature=signature;
    $('roots').replaceChildren(...state.roots.map(root => {const row=button(rootLabel(root), ui.storageSymbol(root), () => { closeDrawer(); return go({ screen: 'folder', path: root.path,label:rootLabel(root) }); });if(root.needsPassword)row.append(ui.el('small','credential-badge','待补填密码'));return row;}));
    $('nav-favorites').replaceChildren(...state.favorites.map(entry => {
      const row=ui.el('div','favorite-location');
      const open=button(favoriteLabel(entry),'star',()=>{closeDrawer();return activate(entry);});
      const more=button('收藏操作','more',()=>{closeDrawer();favoriteMenu(entry);},'icon-btn favorite-more');
      more.setAttribute('aria-label',favoriteLabel(entry)+' 的收藏操作');more.querySelector('span').remove();
      row.append(open,more);return row;
    }));
    if (!state.favorites.length) $('nav-favorites').append(ui.el('p', 'muted', '在文件的更多菜单中添加收藏'));
  }
  function openDrawer() { renderDrawer(); ui.setDrawerOpen(true); }
  function closeDrawer() { ui.setDrawerOpen(false); }
  async function refreshLocations(){
    const old=internalStorageRoot();
    state.roots=await api.storageRoots();await clearRetiredFavorites();
    const keep=state.permissions?.manageExternalStorage&&state.roots.some(r=>
      r.path===old&&!r.removable&&!r.provider&&!r.network)&&internalStorageRoot()===old;
    thumbnails.clear(keep?normRoot(old):'');
    renderDrawer();
    if(state.route.screen==='home')renderHome();
    else if(isList()&&!state.busy){
      const path=state.route.screen==='library'?state.route.folder:state.route.screen==='folder'?state.route.path:null;
      // Storage notifications already reconcile local entries by identity.
      // A cloud/peer update must not reset the list or its texture epoch.
      if(!keep||!(isRootPath(path,old)||path?.startsWith(normRoot(old)+'/')))renderList();
      renderShell();
    }
  }
  let deviceRefreshPromise=null;
  function refreshGroupDevices(){
    if(deviceRefreshPromise)return deviceRefreshPromise;
    const button=$('drawer-refresh-devices'),status=$('drawer-device-refresh-status');
    button.disabled=true;button.setAttribute('aria-busy','true');status.hidden=false;status.textContent='正在交换设备服务记录，最多 30 秒…';
    deviceRefreshPromise=(async()=>{
      try{const result=await api.native('groups.refresh');for(const id of result.removedLocations||[])removeFavoritePrefix('remote://'+id+'/');await refreshLocations();status.textContent=deviceGroupView.refreshSummary(result);return result;}
      catch(err){await refreshLocations().catch(()=>{});status.textContent='刷新失败：'+(err.message||String(err));throw err;}
      finally{button.disabled=false;button.setAttribute('aria-busy','false');deviceRefreshPromise=null;}
    })();
    return deviceRefreshPromise;
  }
  async function clearRetiredFavorites(){if(!api.featuresAvailable())return;const ids=new Set(await api.native('connection.retired').catch(()=>[])),next=state.favorites.filter(e=>!ids.has(mobileList.remoteId(e.path)));if(next.length!==state.favorites.length){state.favorites=next;cache('rhfiles.favorites',JSON.stringify(next));}}
  function removeFavoritePrefix(prefix){state.favorites=state.favorites.filter(e=>!e.path.startsWith(prefix));cache('rhfiles.favorites',JSON.stringify(state.favorites));renderDrawer();}

  // Keep the last populated surface until a local directory is ready. Both
  // the WebView and native presenter must stop accepting old-row actions.
  let folderHold=0,folderNotice=null;
  function finishFolderHold(retain=null){
    if(!folderHold)return;
    clearTimeout(folderHold);folderHold=0;
    folderNotice?.remove();folderNotice=null;
    for(const name of ['home','filelist']){
      $(name).inert=false;
      $(name).hidden=$(name)!==retain;
    }
  }
  // Request IDs make old directory/search/preview responses unable to replace a
  // newer screen. The in-app back stack is independent of WebView history.
  async function go(route, options = {}) {
    let presented=false;
    const position=options.position||(options.replace&&sameRoute(route,state.route)?captureListPosition():null);
    if(route.screen!=='tool'||route.tool!=='nearby')androidNearby.leave();
    if(route.screen!=='tool'||route.tool!=='usage')androidUsage.leave();
    if (route.screen === 'home') state.stack = [];
    else if (!options.replace) state.stack = androidNavStack.push(state.stack, { ...state.route, scroll: currentListScroll() }, route);
    else state.stack = androidNavStack.clean(state.stack, route);
    if (route.screen === 'folder' && route.parentPath && route.path !== route.parentPath) folderParents.set(route.path,route.parentPath);
    const id = ++navigationId;
    ++searchId; clearTimeout(searchTimer);
    state.route = { ...route }; state.selected.clear(); state.entries = []; state.listing = null; state.busy = true;state.navigationError=null;state.staleError=null;
    const previous=(route.screen==='library'||route.screen==='folder'&&route.path?.startsWith('/'))&&
      ['home','filelist'].map($).find(node=>!node.hidden);
    finishFolderHold(previous);
    for (const name of ['home', 'filelist', 'tool-page', 'placeholder']) if($(name)!==previous)$(name).hidden=true;
    if(previous){
      previous.inert=true;
      folderHold=setTimeout(()=>{
        if(id!==navigationId)return;
        folderNotice=ui.el('div','toast','正在读取文件夹…');
        folderNotice.id='folder-loading';
        folderNotice.setAttribute('role','status');
        document.body.append(folderNotice);
      },450);
    }else renderShell();
    try {
      if (route.screen === 'home') { renderHome(); $('home').hidden = false; }
      else if (route.screen === 'tool') {
        $('tool-page').hidden = false;
        for (const tool of ['settings','server','usage']) $('tool-' + tool).hidden = route.tool !== tool;
        $('tool-extra').hidden = ['settings','server','usage'].includes(route.tool);
        if (!$('tool-extra').hidden) await androidFeatures.renderTool(route.tool);
        if (route.tool === 'settings') await refreshSettings();
        if (route.tool === 'server') {await refreshServer();await androidFeatures.refreshFtp();}
        if (route.tool === 'usage') {
          await androidUsage.enter(route.path||state.root);
        }
      } else if (route.screen === 'folder') {
        if(!folderHold)showPlaceholder('正在读取文件夹…');
        if(api.featuresAvailable()&&route.path.startsWith('remote://')&&!await androidFeatures.beforeRemoteNavigate(route.path,()=>id===navigationId)){
          if(id===navigationId)showPlaceholder('此网络位置待补填密码\n密码不会随配置同步，请在本机补填后连接。',()=>go(route,{replace:true}),'补填密码');
          return;
        }
        if(id!==navigationId)return;
        const listing = await api.listDir({ path: route.path });
        if (id !== navigationId) return;
        const rawEntries = listing.entries || [];
        state.route.path = listing.path; state.listing = listing;
        state.stack = androidNavStack.clean(state.stack, state.route);
        const root = rootFor(listing.path); if (root && !api.isVirtual(root.path)) state.root = root.path;
        if (listing.path?.startsWith('remote://')) {
          const rId = mobileList.remoteId(listing.path);
          const baseRoot = root?.path || (rId ? 'remote://' + rId + '/' : '');
          if (baseRoot && listing.path.replace(/\/+$/, '') === baseRoot.replace(/\/+$/, '')) {
            deviceRootEntries.set(baseRoot, rawEntries);
          }
        }
        state.entries = withRemoteRootRecycle(listing.path, rawEntries);
        finishFolderHold($('filelist'));
        showList(route.scroll,position);presented=true;
        androidHistory.record(state.route,state.route.boundary===listing.path?state.route.boundaryLabel:state.route.label||folderDisplayName(listing.path),rootFor(listing.path)?pathLabel(listing.path):fmt.displayPath(listing.path));
      } else if (route.screen === 'favorites') {
        state.entries = state.favorites.map(item => ({ ...item, kind: item.isDir ? 'folder' : kindOf(item.name) }));
        showList(route.scroll,position);presented=true;
      } else if (route.screen === 'library') {
        if(!folderHold)showPlaceholder('正在读取分类…');
        const status = route.folder?{entryCount:1}:await api.indexStatus();
        if (id !== navigationId) return;
        if(!route.folder)state.index = status;
        if (!status.lastFinishedMs && !status.entryCount && !(api.featuresAvailable() && ['image','audio','video'].includes(route.category))) {
          finishFolderHold();
          showPlaceholder(status.indexing ? '正在建立索引，完成后会自动刷新。' : '尚未建立文件索引。\n建立索引后即可按类型浏览。', rebuildIndex, '建立索引');
          if (status.indexing) pollIndex();
        } else {
          const page = await categoryPage(route);
          if (id !== navigationId) return;
          state.entries = libraryEntries(page.entries,route); state.listing = page;
          finishFolderHold($('filelist'));
          showList(route.scroll,position);presented=true;
          if(route.folder)androidHistory.record(state.route,(route.label||folderDisplayName(route.folder))+' · '+labels[route.category],rootFor(route.folder)?pathLabel(route.folder):fmt.displayPath(route.folder));
        }
      } else if (route.screen === 'search') {
        $('search-input').value = route.query || '';
        $('search-scope').textContent = route.global ? '全部文件' : '当前文件夹';
        showPlaceholder(route.global ? '搜索全部已建立索引的文件' : '搜索当前文件夹内的文件名');
        if (route.query) await runSearch(route.query);
        $('search-input').focus();
      }
    } catch (err) {
      if (id !== navigationId) return;
      finishFolderHold();
      state.navigationError=String(err?.message||err);
      showPlaceholder('无法打开此位置\n' + (err?.message || err), () => go(route, { replace: true }));
    } finally {
      if (id === navigationId&&!presented) { state.busy = false; renderShell(); }
    }
  }
  function showList(scroll = 0,position=null) {
    // Publish the ready controls once, before measuring the new viewport.
    // No input runs between these synchronous updates.
    state.busy=false;
    $('placeholder').hidden = true; $('filelist').hidden = false;
    renderShell();
    renderList(scroll || 0,position,true);
    rememberNavigation();
  }

  // Storage notifications must not perform navigation or hide a usable listing.
  // Coalesce bursts, keep the existing DOM when unchanged, and discard late replies.
  async function refreshCurrent() {
    if(state.route.screen==='tool'&&state.route.tool==='nearby')return;
    if (refreshPromise) { refreshAgain = true; return refreshPromise; }
    refreshPromise = (async () => {
      do {
        refreshAgain = false;
        const route = state.route, token = navigationId;
        if (route.screen === 'home') { renderHome(); renderShell(); continue; }
        if (route.screen !== 'folder' && route.screen !== 'library') { await go(route,{replace:true}); continue; }
        if (state.busy) continue;
        try {
          const listing = route.screen === 'folder' ? await api.listDir({path:route.path})
            : await categoryPage(route);
          if (token !== navigationId || state.route !== route) continue;
          const rawEntries = listing.entries || [];
          const entries = route.screen==='library'?libraryEntries(rawEntries,route):(typeof withRemoteRootRecycle==='function'?withRemoteRootRecycle(listing.path || route.path, rawEntries):rawEntries), changed = !fmt.sameEntries(state.entries,entries) || entries.some((e,i)=>e.count!==state.entries[i]?.count||e.cover?.path!==state.entries[i]?.cover?.path);
          state.listing = listing;
          if(state.staleError){state.staleError=null;$('list-status').textContent=currentEntries().length+' 项';}
          if (changed) {
            const position=captureListPosition(), paths = new Set(entries.map(entry=>entry.path));
            state.entries = entries;
            state.selected = new Set([...state.selected].filter(path=>paths.has(path)));
            renderList(undefined,position);
          }
        } catch (err) {
          if (token === navigationId && state.route === route) {state.staleError=String(err?.message||err);error('刷新失败，已保留当前列表：'+state.staleError);}
        }
      } while (refreshAgain);
    })();
    try { await refreshPromise; } finally { refreshPromise = null; renderShell(); }
  }
  function withRemoteRootRecycle(listingPath, entries) {
    const list = Array.isArray(entries) ? entries : [];
    if (!listingPath || !String(listingPath).startsWith('remote://') || !api.featuresAvailable()) return list;
    const rId = mobileList.remoteId(listingPath);
    const root = rootFor(listingPath);
    const baseRoot = root?.path || (rId ? 'remote://' + rId + '/' : '');
    const isRoot = Boolean(rId && baseRoot && listingPath.replace(/\/+$/, '') === baseRoot.replace(/\/+$/, ''));
    const isRhfiles = root?.protocol === 'rhfiles' || mobileList.sharedDriveLetters(list).length > 0;
    if (!isRoot || !isRhfiles || list.some(e => e.isRecycleEntry)) return list;
    return [
      ...list,
      {
        name: '回收站',
        path: 'recycle://remote/' + rId,
        isDir: true,
        kind: 'trash',
        isRecycleEntry: true,
        remoteId: rId,
        remoteName: root?.label || rId,
        size: 0,
        modifiedMs: 0,
      },
    ];
  }
  function currentEntries() {
    const list = fmt.shapeEntries(state.entries, { sort: currentSort(), showHidden: state.hidden });
    return list;
  }
  function libraryEntries(entries,route){
    if(entries.some(e=>e.libraryAlbum))return entries;
    const visible=entries.filter(e=>state.hidden||!e.path.split('/').some(part=>part.startsWith('.')));
    if(route.category==='recent')return visible;
    if(route.folder)return visible.filter(e=>(e.parentPath||fmt.parentOf(e.path))===route.folder);
    return mobileList.albums(visible,fmt.parentOf,fmt.baseName);
  }
  let listGeometry;
  function captureListPosition(exclude=[]){const node=$('filelist');if(!isList()||node.hidden)return null;return mobileList.capturePosition(currentEntries(),node.scrollTop,node.clientHeight,state.view==='grid'?136:64,state.view==='grid'?Math.max(2,Math.floor(node.clientWidth/112)):1,exclude);}
  function renderList(scrollOverride,position=null,shellReady=false) {
    if (folderHold || !isList() || $('filelist').hidden) return;
    const container = $('filelist'), list = currentEntries();
    window.rhfilesWorkspacePane?.list(list, scrollOverride,position);
    container.dispatchEvent(new Event('rhfiles-list-reset'));
    const rowSig=entry=>rowSignature(entry,state.route.screen==='favorites'?pathLabel(entry.path):state.route.screen!=='folder'?pathLabel(fmt.parentOf(entry.path)):'');
    const existing=new Map([...container.querySelectorAll('[data-path]')].map(node=>[node.dataset.path,node]));
    const rowFor=entry=>{const old=existing.get(entry.path);return old?.dataset.signature===rowSig(entry)&&old.classList.contains(state.view==='grid'?'cell':'row')?old:buildNode(entry);};
    let scroll = typeof scrollOverride === 'number' ? scrollOverride : container.scrollTop;
    container.classList.toggle('grid', state.view === 'grid');
    container.replaceChildren();
    $('list-status').textContent = list.length + ' 项' + (state.listing?.truncated ? ' · 仅显示部分结果，请缩小范围' : '');
    if (!list.length) {
      container.append(ui.el('div', 'placeholder', state.route.screen === 'favorites' ? '还没有收藏\n在文件或文件夹的更多菜单中添加。' : state.route.screen === 'search' ? '没有匹配的文件' : '没有文件'));
      return;
    }
    const height = state.view === 'grid' ? 136 : 64;
    const columns = state.view === 'grid' ? Math.max(2, Math.floor(container.clientWidth / 112)) : 1;
    const routeKey=JSON.stringify(state.route);
    if(position)scroll=mobileList.restorePosition(list,position,height,columns);
    else if(listGeometry?.route===routeKey&&listGeometry.columns!==columns){const index=Math.floor(scroll/listGeometry.height)*listGeometry.columns;scroll=Math.floor(index/columns)*height;}
    listGeometry={route:routeKey,columns,height};
    const space=ui.el('div','file-space'),windowNode=ui.el('div','file-window');
    container.style.setProperty('--columns', columns);
    container.append(space);space.append(windowNode);
    // Establish the full scroll extent before restoring a saved offset.
    space.style.height = Math.ceil(list.length / columns) * height + 'px';
    container.scrollTop = scroll;
    let scheduled = false,previousRange='';
    function paint() {
      scheduled = false; if (!windowNode.isConnected) return;
      const {first,last}=mobileList.range(container.scrollTop,container.clientHeight,height,columns,list.length);
      const rangeKey=first+':'+last;if(previousRange===rangeKey)return;previousRange=rangeKey;
      windowNode.style.transform=`translateY(${first/columns*height}px)`;
      mobileList.reconcile(windowNode,list.slice(first,last),rowFor);thumbnails.prune();
    }
    container.onscroll = () => { if (!scheduled) { scheduled = true; requestAnimationFrame(paint); } clearTimeout(navigationTimer);navigationTimer=setTimeout(rememberNavigation,100); };
    // A single sorted list feeds the native viewport and the visible rows.
    // Each row queues its thumbnail without making navigation wait on I/O.
    paint(); paintSelection(!shellReady);
  }
  function entryVolumeSpace(entry) {
    if (!entry?.isDir || entry.isRecycleEntry || entry.isVolumeRoot === false) return null;
    const letter = /^[a-z]:?$/i.test(entry.name);
    if (!letter && entry.isVolumeRoot !== true) return null;
    const volume = String(entry.volumeName || '').trim();
    const title = volume && !letter && entry.name !== volume ? entry.name + ' · ' + volume : volume || entry.name;
    const total = Number(entry.totalBytes), free = Number(entry.freeBytes);
    if (!Number.isFinite(total) || total <= 0 || entry.freeBytes == null || !Number.isFinite(free) || free < 0 || free > total)
      return entry.isVolumeRoot === true ? {title,summary:'容量未知',compact:'容量未知'} : null;
    const used = total - free;
    const usedPct = Math.min(100, Math.max(0, Math.round((used / total) * 100)));
    const level = usedPct >= 90 ? 'high' : usedPct >= 75 ? 'warn' : 'normal';
    return {
      title, total, free, used, usedPct, level,
      summary: '可用 ' + fmt.size(free) + ' / 共 ' + fmt.size(total) + ' · 已用 ' + usedPct + '%',
      compact: fmt.size(free) + ' / ' + fmt.size(total),
    };
  }
  function buildNode(entry) {
    const node = ui.el('div', state.view === 'grid' ? 'cell' : 'row');
    const volumeSpace = entryVolumeSpace(entry);
    node.dataset.path = entry.path; node.dataset.kind = entry.isDir ? 'folder' : entry.kind;
    node.classList.toggle('has-volume-space', !!volumeSpace);
    const locationInfo = state.route.screen === 'favorites' ? pathLabel(entry.path) : state.route.screen !== 'folder' ? pathLabel(fmt.parentOf(entry.path)) : '';
    node.dataset.signature = rowSignature(entry, locationInfo);
    const displayName=state.route.screen==='favorites'?favoriteLabel(entry):volumeSpace?.title||entry.name;
    node.tabIndex = 0; node.setAttribute('role', 'option'); node.setAttribute('aria-label', volumeSpace ? displayName + '，' + volumeSpace.summary : displayName);
    node.classList.toggle('selected',state.selected.has(entry.path));node.setAttribute('aria-selected',String(state.selected.has(entry.path)));
    if (state.clipboard?.mode === 'cut' && state.clipboard.paths.includes(entry.path)) node.classList.add('pending-cut');
    const thumb = ui.el('div', 'thumb'); thumb.innerHTML = ui.icon(entry.isRecycleEntry ? 'trash' : volumeSpace ? 'storage' : entry.isDir ? 'folder' : entry.kind);
    const content=ui.el('div','entry-content');node.append(content);content.append(thumb);
    if (['image','video'].includes(entry.kind)) thumbnail(thumb, entry);
    else if(entry.libraryAlbum&&['image','video'].includes(entry.cover?.kind))thumbnail(thumb,entry.cover);
    else if(entry.isDir && !volumeSpace && !entry.isRecycleEntry && state.route.screen==='folder') thumbnail(thumb,entry);
    if(entry.kind==='video')thumb.classList.add('video-thumb');
    const meta = ui.el('div', 'meta'); meta.append(ui.el('div', 'name', displayName));
    if (entry.isRecycleEntry) {
      if (state.view !== 'grid') meta.append(ui.el('div', 'sub', '远程回收站'));
    } else if (volumeSpace && volumeSpace.total == null) {
      meta.append(ui.el('div', 'sub', volumeSpace.summary));
    } else if (volumeSpace) {
      meta.append(ui.el('div', 'sub', state.view === 'grid' ? volumeSpace.compact : volumeSpace.summary));
      const meter = ui.el('div', 'entry-volume-meter');
      meter.setAttribute('aria-hidden', 'true');
      const fill = ui.el('span', 'entry-volume-fill ' + volumeSpace.level);
      fill.style.width = Math.max(volumeSpace.used > 0 ? 2 : 0, volumeSpace.usedPct) + '%';
      meter.append(fill);
      meta.append(meter);
    } else if (state.view !== 'grid' || entry.libraryAlbum) {
      meta.append(ui.el('div', 'sub',entry.libraryAlbum?entry.count+' 项 · '+pathLabel(entry.path):(entry.isDir ? '文件夹' : fmt.size(entry.size)) + (entry.modifiedMs ? ' · ' + fmt.date(entry.modifiedMs).split(' ')[0] : '') + (locationInfo ? ' · ' + locationInfo : '')));
    }
    content.append(meta, ui.el('div', 'check'));
    const more = button('更多操作', 'more', () => entryMenu(entry), 'entry-more');
    more.setAttribute('aria-label', entry.name + ' 的更多操作'); more.querySelector('span').remove();
    RHFilesUI.listen(more,'pointerdown', e => e.stopPropagation(),undefined,"android.web.js.app.buildNode.4b1e4a2e52e4");
    RHFilesUI.listen(more,'click', e => e.stopPropagation(),undefined,"android.web.js.app.buildNode.fe1bf1d4c651"); content.append(more);
    if(!entry.libraryAlbum && !entry.isRecycleEntry){
      const del=button('删除','trash',()=>{node.dispatchEvent(new Event('rhfiles-close-swipe',{bubbles:true}));return remove([entry.path]);},'entry-delete');
      del.setAttribute('aria-label','删除 '+displayName);del.hidden=true;del.tabIndex=-1;
      RHFilesUI.listen(del,'pointerdown',e=>e.stopPropagation(),undefined,"android.web.js.app.buildNode.da22fc9e7096");RHFilesUI.listen(del,'click',e=>e.stopPropagation(),undefined,"android.web.js.app.buildNode.7b55ecb9b2da");node.prepend(del);
    }
    RHFilesUI.listen(node,'keydown', e => { if(e.target!==node)return;if (e.key === 'Enter') { e.preventDefault(); activate(entry).catch(error); } else if (e.key === ' ') { e.preventDefault(); toggleSelection(entry.path); } },undefined,"android.web.js.app.buildNode.a4415e0f6a6c");
    return node;
  }
  const thumbnails=mobileList.thumbnailLoader(async entry=>{
    const read=image=>api.readThumbnail({path:image.path,kind:image.kind,maxEdge:160});
    if(!entry.isDir)return read(entry);
    const listing=await api.listDir({path:entry.path,showHidden:entry.coverShowHidden});
    const images=listing.entries.filter(child=>!child.isDir && child.kind==='image' && (entry.coverShowHidden || !child.hidden && !child.name.startsWith('.')));
    images.sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true,sensitivity:'base'}));
    return images.length ? read(images[0]) : null;
  });
  function rowSignature(entry,location){
    return JSON.stringify([entry,location,...(entry.isDir&&!entry.libraryAlbum?[!!state.hidden,Math.floor(Date.now()/60000)]:[])]);
  }
  function thumbnail(node, entry) {
    if(entry.isDir)entry={...entry,coverShowHidden:state.hidden,coverEpoch:Math.floor(Date.now()/60000)};
    thumbnails.request(entry,data=>{
      const image=new Image();image.alt='';image.decoding='async';
      image.onerror=()=>{
        if(!image.isConnected)return;
        node.classList.remove('folder-cover-slot');
        node.innerHTML=ui.icon(entry.isDir?'folder':entry.kind);
      };
      image.src=data;
      if(entry.isDir){
        const frame=ui.el('span','folder-cover-frame');
        frame.innerHTML='<svg class="folder-cover-shell" viewBox="0 0 64 54" preserveAspectRatio="none" aria-hidden="true"><path class="folder-cover-tab" d="M2 8.5A6.5 6.5 0 0 1 8.5 2h14.8c2 0 3.9.9 5.2 2.4l2.7 3.1c.6.7 1.5 1.1 2.4 1.1H55.5A6.5 6.5 0 0 1 62 15.1v31.4A5.5 5.5 0 0 1 56.5 52h-49A5.5 5.5 0 0 1 2 46.5V8.5Z" fill="#ECA71B"/><path class="folder-cover-body" d="M2 14.5A4.5 4.5 0 0 1 6.5 10h51A4.5 4.5 0 0 1 62 14.5v32A5.5 5.5 0 0 1 56.5 52h-49A5.5 5.5 0 0 1 2 46.5v-32Z" fill="#FFC83D"/><path class="folder-cover-highlight" d="M5.5 11.2h53" stroke="#FFF4C2" stroke-width="1.2" stroke-linecap="round" opacity=".92"/><path class="folder-cover-shade" d="M6.5 51h51" stroke="#C88208" stroke-width="1.2" stroke-linecap="round" opacity=".55"/></svg>';
        const win=ui.el('span','folder-cover-window');
        win.append(image);frame.append(win);
        node.classList.add('folder-cover-slot');
        node.replaceChildren(frame);
      }else{
        node.classList.remove('folder-cover-slot');
        node.replaceChildren(image);
      }
    },()=>node.isConnected);
  }
  function kindOf(name) {
    const ext = name.split('.').pop().toLowerCase();
    if (/^(jpg|jpeg|png|gif|webp|bmp|heic|heif|avif|svg|tiff|ico)$/.test(ext)) return 'image';
    if (/^(mp4|mkv|avi|mov|webm|m4v|3gp|wmv|flv|m2ts|mts)$/.test(ext)) return 'video';
    if (/^(mp3|flac|wav|aac|ogg|opus|m4a|amr|wma)$/.test(ext)) return 'audio';
    if (/^(apk|apks|xapk|apkm)$/.test(ext)) return 'apk';
    if (/^(zip|rar|7z|tar|gz|xz|bz2|zst|iso)$/.test(ext)) return 'archive';
    return 'document';
  }

  async function activate(entry) {
    if(entry.isRecycleEntry)return go({screen:'tool',tool:'trash',remoteId:entry.remoteId,remoteName:entry.remoteName});
    if(entry.libraryAlbum)return go({screen:'library',category:state.route.category,folder:entry.path});
    if (entry.isDir) return go(folderRoute(entry.path,favoriteLabel(entry),
      entry.parentPath || (state.route.screen==='folder' ? state.route.path : null)));
    if(api.featuresAvailable()&&entry.path.startsWith('remote://')){const nav=navigationId;if(!await androidFeatures.beforeRemoteNavigate(entry.path,()=>navigationId===nav)||navigationId!==nav)return;}
    if(api.ebooksAvailable()&&/\.(epub|mobi|azw3?|prc|fb2|cbz)$/i.test(entry.name)&&(!entry.path.startsWith('remote://')||rootFor(entry.path)?.protocol==='rhfiles')){if(entry.path.startsWith('remote://'))ui.toast('正在打开远程电子书…');return api.native('ebook.open',{path:entry.path,name:entry.name,theme:document.documentElement.dataset.theme});}
    if(api.playbackAvailable() && ['video','audio'].includes(entry.kind))return api.playMedia(entry,currentEntries());
    if(api.featuresAvailable()&&entry.kind==='image')return androidFeatures.media(entry,currentEntries());
    if(/\.pdf$/i.test(entry.name))return androidPdfReader.open(entry);
    if(androidTextPreview.supports(entry.name))return androidTextPreview.open(entry,api);
    if(api.featuresAvailable()&&entry.path.startsWith('remote://')&&/\.apk$/i.test(entry.name))return androidTextPreview.install(entry,{button});
    if (api.featuresAvailable() && api.isVirtual(entry.path)) {
      if (entry.path.startsWith('content://')) return api.systemOpen(entry.path);
      const downloadOptions = androidFeatures.remoteDownloadActions([entry.path]);
      if (downloadOptions.length) {
        ui.openSheet(entry.name, [...downloadOptions, action('取消', 'close', () => {})], '此文件暂不支持在线预览，可直接下载到本机');
        return;
      }
      return androidFeatures.download(entry);
    }
    if (api.featuresAvailable() && entry.kind === 'archive' && /\.(zip|tar|gz|xz|tgz|txz)$/i.test(entry.name)) return androidFeatures.archive(entry);
    if (['image','video','audio'].includes(entry.kind)) return androidFeatures.media(entry,currentEntries());
    if (api.nativeAvailable() && !['image','audio','video'].includes(entry.kind) && !/\.(txt|md|csv|log|json|xml|ini|cfg|toml|ya?ml|js|ts|rs|py|java|kt|c|h|cpp|css|html|sh)$/i.test(entry.name)) return api.systemOpen(entry.path);
    const nav = navigationId;
    ui.openSheet(entry.name, [action('关闭', 'close', () => {})], '正在读取…');
    const panel = $('sheet-panel'), identity = panel.firstChild;
    const stillOpen = () => nav === navigationId && ui.isSheetOpen() && panel.firstChild === identity;
    try {
      if (['image','audio','video'].includes(entry.kind)) {
        const media = document.createElement(entry.kind === 'image' ? 'img' : entry.kind);
        media.className = 'media-preview';
        if (entry.kind !== 'image') { media.controls = true; media.preload = 'metadata'; }
        else { media.alt = entry.name; media.decoding = 'async'; }
        media.addEventListener('error', () => { if (stillOpen()) panel.querySelector('.sheet-note').textContent = '此设备的内置预览暂不支持该格式。'; });
        media.src = api.assetUrl(entry.path);
        panel.querySelector('.sheet-note').textContent = '';
        panel.append(media); return;
      }
      if (entry.kind === 'archive') { panel.querySelector('.sheet-note').textContent = '此版本暂不支持压缩包内容预览。可在文件的更多菜单中复制、移动或查看属性。'; return; }
      const preview = await api.readTextPreview({ path: entry.path, maxBytes: 256 * 1024 });
      if (!stillOpen()) return;
      panel.querySelector('.sheet-note').textContent = preview.truncated ? '文件较大，仅显示前 256 KB。' : '';
      const pre = ui.el('pre', '', preview.text); pre.style.padding = '0 20px'; panel.append(pre);
    } catch (err) { if (stillOpen()) panel.querySelector('.sheet-note').textContent = '无法预览：' + (err?.message || err); }
  }
  function entryMenu(entry) {
    $('filelist').dispatchEvent(new Event('rhfiles-list-reset'));
    const note = entry.libraryAlbum ? pathLabel(entry.path) + '\n' + entry.count + ' 项' : state.route.screen === 'favorites' ? pathLabel(entry.path) : undefined;
    ui.openSheet(state.route.screen === 'favorites' ? favoriteLabel(entry) : entry.name, entryActions(entry), note);
  }
  function entryActions(entry){
    if(entry.isRecycleEntry){
      const route=state.route;
      return [action('打开回收站','trash',()=>activate(entry)),
        action('清空回收站','trash',()=>androidTrash.emptyRemote(entry.remoteId,entry.remoteName,()=>state.route===route),true)];
    }
    if(entry.libraryAlbum)return [action('查看此分类','folder',()=>activate(entry)),action('瀑布流预览此文件夹','waterfall',()=>openWaterfall(entry.path,entry.name)),action('打开实际文件夹','open',()=>go({screen:'folder',path:entry.path})),action('复制路径','copy',async()=>{await ui.copyText(copyablePath(entry.path));ui.toast('路径已复制');})];
    const remoteDownloads = api.featuresAvailable() ? androidFeatures.remoteDownloadActions([entry.path]) : [];
    return [
      action(entry.isDir ? '打开文件夹' : '打开 / 预览', 'open', () => activate(entry)),
      ...(entry.isDir ? [action('瀑布流预览此文件夹', 'waterfall', () => openWaterfall(entry.path, favoriteLabel(entry)))] : []),
      ...(!entry.isDir&&entry.kind==='document'&&!androidTextPreview.supports(entry.name)?[action('以文本预览','document',()=>androidTextPreview.open(entry))]:[]),
      ...(entry.isDir?[action('分析空间','chart',()=>go({screen:'tool',tool:'usage',path:entry.path}))]:[]),
      ...(entry.isDir&&canShareFolder(entry.path)?[action('添加为共享目录','server',()=>chooseServerRoots({path:entry.path}))]:[]),
      action(state.selected.has(entry.path)?'取消选择':'选择','check',()=>toggleSelection(entry.path)),
      ...remoteDownloads,
      ...(!entry.isDir && api.nativeAvailable() ? [action('打开方式', 'open', () => api.systemOpen(entry.path)), action('分享', 'share', () => api.shareFile(entry.path))] : []),
      action('复制', 'copy', () => setClipboard('copy',[entry.path])),
      action('移动', 'cut', () => setClipboard('cut',[entry.path])),
      ...(dual()?[action('复制到另一窗格','copy',()=>transferToPane('copy',[entry.path])),action('移动到另一窗格','cut',()=>transferToPane('cut',[entry.path]))]:[]),
      action('重命名', 'rename', () => rename(entry)),
      ...(api.featuresAvailable() ? androidFeatures.entryActions(entry) : []),
      action(state.favorites.some(e => e.path === entry.path) ? '取消收藏' : '添加到收藏', 'star', () => favorite(entry)),
      ...(state.favorites.some(e=>e.path===entry.path)?[action('修改收藏名称','rename',()=>renameFavorite(entry))]:[]),
      action('复制路径', 'copy', async () => { await ui.copyText(copyablePath(entry.path)); ui.toast('路径已复制'); }),
      ...(state.route.screen === 'folder' || (api.isVirtual(entry.path)&&!entry.parentPath) ? [] : [action('打开所在文件夹', 'folder', () => go(folderRoute(entry.parentPath || fmt.parentOf(entry.path))))]),
      action('属性', 'info', () => {
        const vol = entryVolumeSpace(entry);
        const sizeInfo = vol && vol.total == null ? vol.summary : vol
          ? '容量：已用 ' + fmt.size(vol.used) + ' / 共 ' + fmt.size(vol.total) + '（可用 ' + fmt.size(vol.free) + '，已用 ' + vol.usedPct + '%）'
          : '大小：' + fmt.size(entry.size);
        ui.openSheet(state.route.screen === 'favorites' ? favoriteLabel(entry) : entry.name, [action('关闭','close',()=>{})], '位置：' + pathLabel(entry.path) + '\n类型：' + (vol ? '共享磁盘' : entry.isDir ? '文件夹' : entry.kind) + '\n' + sizeInfo + '\n修改时间：' + fmt.date(entry.modifiedMs));
      }),
      action('删除', 'trash', () => remove([entry.path]), true),
    ];
  }
  function selectionMenu(){
    const paths=[...state.selected];if(!paths.length)return;
    const entries=paths.map(path=>state.entries.find(e=>e.path===path)||currentEntries().find(e=>e.path===path)).filter(Boolean);
    // The toolbar owns common operations; the remaining single-file operations
    // come from exactly the same source as that file's overflow menu.
    if(paths.length===1&&entries.length===1)return ui.openSheet('已选 1 项',entryActions(entries[0]).filter(item=>!['复制','移动','重命名','删除','选择','取消选择'].includes(item.label)));
    const removeFavorites=entries.every(e=>state.favorites.some(f=>f.path===e.path));
    const remoteDownloads=api.featuresAvailable()&&paths.every(androidFeatures.isDownloadableRemote)?androidFeatures.remoteDownloadActions(paths):[];
    ui.openSheet('已选 '+paths.length+' 项',[
      ...remoteDownloads,
      ...(dual()?[action('复制到另一窗格','copy',()=>transferToPane('copy',paths)),action('移动到另一窗格','cut',()=>transferToPane('cut',paths))]:[]),
      action('复制路径','copy',async()=>{await ui.copyText(paths.map(copyablePath).join('\n'));ui.toast('路径已复制');}),
      ...(api.featuresAvailable()?androidFeatures.selectionActions(paths):[]),
      ...(entries.length===paths.length?[action(removeFavorites?'取消收藏':'添加到收藏','star',()=>favoriteMany(entries,removeFavorites))]:[]),
      action('属性','info',()=>ui.openSheet('已选 '+paths.length+' 项',[action('关闭','close',()=>{})],paths.map(pathLabel).join('\n')+'\n已知文件大小：'+fmt.size(entries.reduce((n,e)=>n+(!e.isDir?e.size||0:0),0))+'（不统计文件夹内容）'))
    ]);
  }
  function favoriteMany(entries,removeAll){
    const previous=JSON.parse(saved('rhfiles.favorites','[]')),selected=new Set(entries.map(e=>e.path));
    const next=removeAll?previous.filter(f=>!selected.has(f.path)):[...previous,...entries.filter(e=>!previous.some(f=>f.path===e.path)).map(e=>({name:e.name,path:e.path,isDir:e.isDir,parentPath:e.parentPath}))];
    if(next.length>100)return ui.toast('常用 / 收藏位置最多保存 100 项，未更改收藏');
    cache('rhfiles.favorites',JSON.stringify(next));state.favorites=next;renderDrawer();if(state.route.screen==='favorites')go(state.route,{replace:true}).catch(error);ui.toast(removeAll?'已取消收藏':'已添加收藏');
  }
  const favoriteLabel=entry=>{
    if(typeof entry.label==='string'&&entry.label.trim())return entry.label;
    if(entry.path?.startsWith('remote://')){
      const rId=mobileList.remoteId(entry.path);
      if(!entry.name||entry.name.toLowerCase()===rId||/^remote:\/\//i.test(entry.name))return folderDisplayName(entry.path);
    }
    return entry.name;
  };
  function favoriteMenu(entry){ui.openSheet(favoriteLabel(entry),[
    action('打开','open',()=>activate(entry)),action('修改收藏名称','rename',()=>renameFavorite(entry)),
    action('取消收藏','star',()=>favorite(entry)),action('复制路径','copy',async()=>{await ui.copyText(copyablePath(entry.path));ui.toast('路径已复制');})
  ],pathLabel(entry.path));}
  async function renameFavorite(entry){
    const value=await ui.prompt('修改收藏名称（不改变文件或路径）',favoriteLabel(entry),'保存');
    if(value===null)return;const label=value.trim();if(!label||label.length>1024)return ui.toast('名称需为 1–1024 个字符');
    // Re-read after the dialog: the other pane may have changed favorites.
    const next=JSON.parse(saved('rhfiles.favorites','[]')),found=next.find(item=>item.path===entry.path);
    if(!found)return ui.toast('此收藏已被移除');found.label=label;
    cache('rhfiles.favorites',JSON.stringify(next));state.favorites=next;renderDrawer();
    if(state.route.screen==='favorites')await go(state.route,{replace:true});ui.toast('收藏名称已保存，实际路径未改变');
  }
  function favorite(entry) {
    if(!state.favorites.some(e=>e.path===entry.path)&&state.favorites.length>=100)return ui.toast('常用 / 收藏位置最多保存 100 项，请先移除不再使用的项目');
    const next = state.favorites.some(e => e.path === entry.path) ? state.favorites.filter(e => e.path !== entry.path) : [...state.favorites, { name: entry.name, path: entry.path, isDir: entry.isDir, parentPath:entry.parentPath }];
    const added = next.length > state.favorites.length;
    cache('rhfiles.favorites', JSON.stringify(next)); state.favorites = next;
    ui.toast(added ? '已添加收藏' : '已取消收藏');
    renderDrawer();
    if (state.route.screen === 'favorites') go(state.route, { replace: true });
  }
  function setClipboard(mode, paths) {
    if (blocked()) return ui.toast('请等待当前文件任务完成');
    if (!paths.length) return;
    state.clipboard = { mode, paths: [...new Set(paths)] }; state.selected.clear();
    paneHost()?.clipboard(window,state.clipboard);
    renderList(); renderShell();
  }
  function cancelPaste() {
    const pending=state.clipboard;if(!pending)return false;
    const host=paneHost();
    // Never clear a newer clipboard supplied by the other pane.
    if(host&&host.clipboard(window,null,pending.revision)===false){state.clipboard=host.currentClipboard(window);renderList();renderShell();return true;}
    state.clipboard=null;quitArmedAt=0;renderList();renderShell();
    ui.toast(pending.mode==='cut'?'已取消待移动':'已取消待复制');return true;
  }
  async function task(label, work) {
    if(state.staleError){ui.toast('当前列表未刷新，请先刷新成功后再修改文件');return;}
    if (blocked()||(paneHost()&&!paneHost().acquire(window,label))) { ui.toast('请等待当前文件任务完成'); return; }
    state.task = { label }; renderShell();
    try { await work(); } catch (err) { error(err); }
    finally { state.task = null; paneHost()?.release(window); renderShell(); }
  }
  async function transferToPane(mode,paths) {
    if(blocked()||!paths.length)return;
    const other=paneHost()?.other(window);
    if(!other)return ui.toast('请先开启双窗格');
    if(!currentDirectory(other.route))return ui.toast('请先在另一窗格打开目标文件夹');
    if(other.busy)return ui.toast('另一窗格正在读取，请稍后再试');
    const destination=currentDirectory(other.route);
    if(!await ui.confirm(mode==='cut'?'移动到另一窗格？':'复制到另一窗格？',paths.length+' 项 → '+pathLabel(destination)+'\n文件夹会合并；不会自动覆盖同名文件。',mode==='cut'?'移动':'复制',{danger:false,icon:mode==='cut'?'cut':'copy'}))return;
    if(api.featuresAvailable()){
      if(state.staleError){ui.toast('当前列表未刷新，请先刷新成功后再修改文件');return;}
      const op=mode==='cut'?'move':'copy';
      const label=(mode==='cut'?'移动到 ':'复制到 ')+pathLabel(destination);
      await androidFeatures.enqueue(op,{sources:paths,destination},{label});
      state.selected.clear();paintSelection();
      return;
    }
    const start={...state.route};
    // Capture the displayed destination before confirmation; never silently
    // follow the other pane to a different folder during an async dialog.
    await task((mode==='cut'?'正在移动到 ':'正在复制到 ')+pathLabel(destination),async()=>{
      const report=await(mode==='cut'?api.moveEntries:api.copyEntries)({sources:paths,destination});
      const failed=new Set((report.failures||[]).map(item=>item.path));state.selected=new Set(paths.filter(path=>failed.has(path)));
      ui.toast('已完成 '+(report.moved?.length||0)+' 项'+(failed.size?'，失败 '+failed.size+' 项':''));
      if(sameRoute(state.route,start))await go(start,{replace:true});
      failures('部分文件未完成',report);
    });
  }
  function failures(title, report) {
    if (report.failures?.length) ui.openSheet(title, [action('关闭','close',()=>{})], report.failures.map(item => pathLabel(item.path) + '\n' + fmt.displayPathText(item.message)).join('\n\n'));
  }
  async function paste() {
    if (!state.clipboard || !currentDirectory() || state.busy) return;
    const pending = state.clipboard, destination = currentDirectory();
    if (api.featuresAvailable()) {
      if (state.staleError) { ui.toast('当前列表未刷新，请先刷新成功后再修改文件'); return; }
      const op = pending.mode === 'cut' ? 'move' : 'copy';
      const label = (pending.mode === 'cut' ? '移动到 ' : '复制到 ') + pathLabel(destination);
      await androidFeatures.enqueue(op, { sources: pending.paths, destination }, { label });
      if (state.clipboard === pending) {
        state.clipboard = null;
        paneHost()?.clipboard(window, null, pending.revision);
        renderList(); renderShell();
      }
      return;
    }
    const start = { ...state.route };
    await task(pending.mode === 'cut' ? '正在移动到 ' + pathLabel(destination) : '正在复制到 ' + pathLabel(destination), async () => {
      const report = await (pending.mode === 'cut' ? api.moveEntries : api.copyEntries)({ sources: pending.paths, destination });
      if (state.clipboard === pending) {
        const failed = new Set((report.failures || []).map(item => item.path));
        const remaining = pending.paths.filter(path => failed.has(path));
        state.clipboard = remaining.length ? { ...pending, paths: remaining } : null;
        paneHost()?.clipboard(window,state.clipboard,pending.revision);
      }
      ui.toast('已完成 ' + (report.moved?.length || 0) + ' 项' + (report.failures?.length ? '，失败 ' + report.failures.length + ' 项，可重试' : ''));
      if (sameRoute(state.route,start)) await go(start, { replace: true });
      failures('部分文件未完成', report);
    });
  }
  async function remove(paths, extraRevisions = {}) {
    if (blocked() || !paths.length) return false;
      const localRecycle=api.featuresAvailable()&&paths.every(p=>!api.isVirtual(p));
      const policy=localRecycle?{recycle:true,kind:'local',message:'移入 RHFiles 回收站，可在首页恢复。'}:api.featuresAvailable()?await api.deletePolicy(paths):{recycle:false,kind:'permanent',message:'本次为永久删除，无法撤销。'};
      const recycle=policy.recycle;
      const confirmed = await ui.confirm('删除 ' + paths.length + ' 项？', policy.message+'\n'+paths.slice(0,3).map(fmt.baseName).join('\n'), recycle ? '移入回收站' : '永久删除');
    if (!confirmed) return false;
    if (api.featuresAvailable()) {
      if (state.staleError) { ui.toast('当前列表未刷新，请先刷新成功后再修改文件'); return false; }
      const revisions={...extraRevisions,...Object.fromEntries(state.entries.filter(e=>paths.includes(e.path)&&e.revision).map(e=>[e.path,e.revision]))};
      const op = policy.kind==='local' ? 'trash' : 'delete';
      const args = policy.kind==='local' ? { sources:paths } : { sources:paths, permanent:!recycle, revisions };
      const label = (recycle ? '移入回收站 ' : '删除 ') + paths.length + ' 项';
      await androidFeatures.enqueue(op, args, { label });
      state.selected.clear();
      paintSelection();
      return true;
    }
    const start = { ...state.route };
    await task('正在删除 ' + paths.length + ' 项', async () => {
      const revisions={...extraRevisions,...Object.fromEntries(state.entries.filter(e=>paths.includes(e.path)&&e.revision).map(e=>[e.path,e.revision]))};
      const report = policy.kind==='local' ? await api.runJob('trash',{sources:paths}) : await api.deleteEntries({ paths, permanent: !recycle,revisions });
      const deleted = new Set(report.deleted || []);
      const position=captureListPosition(deleted);
      state.entries = state.entries.filter(item => !deleted.has(item.path));
      state.selected.clear();
      ui.toast('已删除 ' + deleted.size + ' 项');
      if (sameRoute(state.route,start)) {
        if (start.screen === 'folder') await go(start, { replace: true,position }); else renderList(undefined,position);
      }
      failures('部分文件未删除', report);
    });
    return true;
  }
  function batchRenamePlan(paths) {
    if (state.busy || state.staleError || blocked()) throw Error('请等待当前操作结束并刷新列表');
    return mobileBatchRename.selection(paths, state.entries);
  }
  async function startBatchRename(plan) {
    if (blocked() || state.busy || state.staleError) throw Error('请先刷新当前列表');
    if (plan.error || !plan.changes.length) throw Error(plan.error || '没有需要修改的名称');
    const route = state.route;
    const id = await androidFeatures.enqueue('batch-rename', { changes:plan.changes }, { label:'批量重命名 '+plan.changes.length+' 项', toast:'批量重命名已加入文件任务' });
    if (route === state.route) {
      for (const change of plan.changes) state.selected.delete(change.path);
      paintSelection();
    }
    return {jobId:id, count:plan.changes.length};
  }
  async function rename(entry) {
    if (blocked()) return;
    const name = await ui.prompt('重命名', entry.name, '保存');
    if (!name || name === entry.name) return;
    const start = { ...state.route };
    await task('正在重命名', async () => {
      await api.renameEntry({ path: entry.path, newName: name });
      if (sameRoute(state.route,start)) await go(start, { replace: true });
      ui.toast('已重命名');
    });
  }
  async function createEntry(name,directory=true){
    const parent=currentDirectory(),start={...state.route},position=captureListPosition();
    if(!parent)throw Error('请先打开一个实际文件夹');
    if(state.busy||state.staleError)throw Error('请先成功读取当前文件夹');
    if(blocked()||(paneHost()&&!paneHost().acquire(window,'正在创建')))throw Error('请等待当前文件任务完成');
    state.task={label:'正在创建'};renderShell();
    try{
      const path=await(directory?api.createDirectory:api.createFile)({parent,name});
      if(sameRoute(state.route,start))await go(start,{replace:true,position});
      ui.toast((directory?'已创建文件夹：':'已创建文件：')+name);return {path,parent,name,directory};
    }finally{state.task=null;paneHost()?.release(window);renderShell();}
  }
  function newMenu() {
    if (!currentDirectory() || state.busy || blocked() || state.staleError) return;
    const create = async (folder) => {
      const name = await ui.prompt(folder ? '新建文件夹' : '新建文件', folder ? '新建文件夹' : '新建文件.txt', '创建');
      if (!name) return;
      await createEntry(name,folder);
    };
    ui.openSheet('新建', [action('文件夹','folder',()=>create(true)), action('文件','document',()=>create(false))]);
  }
  function sortMenu() {
    ui.openSheet('排序方式', fmt.sortChoices.map(([key,label]) => action((currentSort() === key ? '✓ ' : '') + label, 'sort', () => setSort(key))));
  }
  function currentSort() {
    return !state.sortExplicit && state.route.screen === 'library' && state.route.category === 'recent' ? 'date' : state.sort;
  }
  function setSort(key) {
    if (!fmt.sortChoices.some(([value]) => value === key)) throw Error('排序方式无效');
    state.sort = key; state.sortExplicit = true; cache('rhfiles.sort', key); renderList();
    return {sort: state.sort};
  }
  function openWaterfall(path, label) {
    const target = path || currentDirectory();
    if (!target) { ui.toast('请先打开一个文件夹'); return null; }
    return androidWaterfall.open(target, { label: label || (target === currentDirectory() ? state.route.label : undefined) || folderDisplayName(target) });
  }
  function openWaterfallMedia(entry, peers) {
    const list = Array.isArray(peers) && peers.length ? peers : [entry];
    if (api.playbackAvailable() && entry.kind === 'video') {
      return api.playMedia(entry, list).catch(error);
    }
    return androidFeatures.media(entry, list);
  }
  function viewMenu() {
    const options = [['list','列表'],['grid','网格']].map(([key,label])=> action((state.view===key?'✓ ':'')+label,'grid',()=>{ state.view=key; cache('rhfiles.view',key); renderList(); }));
    const dir = currentDirectory();
    if (dir) {
      options.push(action('媒体瀑布流预览（含子文件夹）', 'waterfall', () => openWaterfall(dir)));
    }
    ui.openSheet('显示方式', options);
  }
  async function jumpToDeviceWindowsPath(rawInput, explicitRootPath) {
    const currentPath = explicitRootPath || currentDirectory() || '';
    const root = rootFor(currentPath) || (explicitRootPath ? { path: explicitRootPath } : null);
    const rId = mobileList.remoteId(currentPath);
    const baseRoot = root?.path || (rId ? 'remote://' + rId + '/' : '');
    if (!baseRoot) throw Error('请先打开一台 RHFiles 电脑设备');
    let rootEntries = deviceRootEntries.get(baseRoot);
    if (!rootEntries) {
      const listing = await api.listDir({ path: baseRoot });
      rootEntries = listing.entries || [];
      deviceRootEntries.set(baseRoot, rootEntries);
    }
    const resolved = mobileList.resolveWindowsDrivePath(rawInput, baseRoot, rootEntries);
    for (const step of resolved.chain) {
      folderParents.set(step.path, step.parentPath);
    }
    await go(folderRoute(resolved.path, resolved.label, resolved.parentPath));
    if (state.navigationError && resolved.segments.length > 0) {
      try {
        const parentListing = await api.listDir({ path: resolved.parentPath });
        const leafLower = resolved.label.toLowerCase();
        const fileEntry = (parentListing.entries || []).find(e => !e.isDir && String(e.name || '').toLowerCase() === leafLower);
        if (fileEntry) {
          const parentStep = resolved.chain.at(-2);
          await go(folderRoute(resolved.parentPath, parentStep?.label || (resolved.drive + ':'), parentStep?.parentPath || baseRoot), { replace: true });
          state.selected.add(fileEntry.path);
          paintSelection();
          return { path: fileEntry.path, parentPath: resolved.parentPath, drive: resolved.drive, selected: true };
        }
      } catch {}
    }
    if ($('device-win-path-input')) $('device-win-path-input').value = '';
    return { path: resolved.path, drive: resolved.drive };
  }
  async function promptDeviceWindowsPath(explicitRootPath) {
    const currentPath = explicitRootPath || currentDirectory() || '';
    const root = rootFor(currentPath) || (explicitRootPath ? { path: explicitRootPath } : null);
    const rId = mobileList.remoteId(currentPath);
    const baseRoot = root?.path || (rId ? 'remote://' + rId + '/' : '');
    const drives = baseRoot ? mobileList.sharedDriveLetters(deviceRootEntries.get(baseRoot)) : [];
    const hint = drives.length ? '（已共享 ' + drives.map(d => d + ':').join('、') + '）' : '';
    const value = await ui.prompt('跳转电脑路径' + hint, (drives[0] || 'C') + ':\\Users\\', '跳转');
    if (!value) return null;
    return jumpToDeviceWindowsPath(value, baseRoot);
  }
  function moreMenu() {
    const options = [action('扫码','scan',()=>api.native('qr.scan')),action('设置','settings',()=>go({screen:'tool',tool:'settings'}))];
    const sharePath=currentDirectory();
    if(canUseDownloadDir(sharePath))options.unshift(action('设为默认下载文件夹','download',()=>{const next=setDefaultDownloadDir(sharePath);ui.toast('默认下载文件夹已设为：'+next.label);}));
    if(canShareFolder(sharePath))options.unshift(action('共享当前文件夹','server',()=>chooseServerRoots({path:sharePath})));
    if(currentDirectory()&&!blocked()&&!state.busy&&!state.staleError)options.unshift(action('新建','folder',newMenu));
    if(paneHost())options.unshift({...action('分屏布局','layoutColumns',()=>paneHost().openLayout(window)),id:'pane-layout'});
    if (isList()) options.unshift(action('显示方式','grid',viewMenu), action('排序','sort',sortMenu), ...((state.route.screen==='library'&&!state.route.folder&&state.route.category!=='recent')?[]:[action('全选','copy',()=>{ state.selected = new Set(currentEntries().map(e=>e.path)); paintSelection(); })]));
    if (currentDirectory()) {const path=currentDirectory();const root=rootFor(path);options.unshift(action('媒体瀑布流预览（含子文件夹）','waterfall',()=>openWaterfall(path)),action('分析当前文件夹','chart',()=>go({screen:'tool',tool:'usage',path})),action(state.favorites.some(e=>e.path===path)?'取消收藏此文件夹':'收藏此文件夹','star',()=>favorite({path,name:state.route.label||folderDisplayName(path),isDir:true})));if(root?.protocol==='rhfiles'||(path.startsWith('remote://')&&mobileList.sharedDriveLetters(deviceRootEntries.get(root?.path||'')).length)){const remoteId=path.replace(/^remote:\/\//,'').split('/')[0];if(remoteId)options.unshift(action('打开对方回收站','trash',()=>go({screen:'tool',tool:'trash',remoteId,remoteName:root?.label||remoteId})));options.unshift(action('跳转电脑路径','computer',()=>promptDeviceWindowsPath(root?.path)));}if(state.route.screen==='library')options.unshift(action('打开实际文件夹','folder',()=>go(folderRoute(path))));}
    ui.openSheet('更多选项', options);
  }
  async function runSearch(query) {
    if (state.route.screen !== 'search') return;
    const id = ++searchId, nav = navigationId, route = state.route;
    route.query = query;
    if (!query.trim()) { state.entries=[]; showPlaceholder('输入文件名进行搜索'); return; }
    try {
      let entries;
      if (route.global) {
        const status = await api.indexStatus();
        if (id !== searchId || nav !== navigationId) return;
        if (!status.entryCount && !status.lastFinishedMs) { showPlaceholder('尚未建立全局文件索引', rebuildIndex, '建立索引'); return; }
        entries = (await api.searchFiles({query,limit:1000,directoriesOnly:false})).filter(item=>state.hidden || !item.path.split('/').some(part=>part.startsWith('.'))).map(item=>({...item,kind:item.isDir?'folder':kindOf(item.name)}));
      } else {
        const listing = await api.listDir({path:route.path});
        const tokens = query.toLocaleLowerCase().trim().split(/\s+/);
        entries = listing.entries.filter(item=>tokens.every(token=>item.name.toLocaleLowerCase().includes(token)));
      }
      if (id !== searchId || nav !== navigationId) return;
      state.entries = entries; state.selected.clear(); showList(); renderShell();
    } catch (err) { if (id === searchId && nav === navigationId) showPlaceholder('搜索失败：' + err); }
  }
  async function refreshSettings() {
    setSettingsSection(state.route.section||settingsSection);
    const [permissions,status,info] = await Promise.all([api.permissionStatus(),api.indexStatus(),api.appInfo()]);
    state.permissions = permissions; state.index = status;
    $('permissions').textContent = permissions.manageExternalStorage ? '已获得所有文件访问权限' : '尚未获得所有文件访问权限';
    $('index-status').textContent = status.indexing ? '正在建立索引：已扫描 ' + fmt.count(status.scannedDirs) + ' 个文件夹' : '已索引 ' + fmt.count(status.entryCount) + ' 个名称' + (status.lastFinishedMs ? '\n更新于 ' + fmt.date(status.lastFinishedMs) : '');
    $('version').textContent = 'RHFiles Android ' + info.version;
    $('btn-theme').textContent = '主题：' + (document.documentElement.dataset.theme === 'dark' ? '深色' : '明亮');
    $('btn-hidden').textContent = '显示隐藏文件：' + (state.hidden ? '开' : '关');
    if (typeof paintDefaultDownloadDir === 'function') paintDefaultDownloadDir();
    paintServerAutoStart();
    document.querySelectorAll('[data-gallery-setting]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.gallerySetting===androidGallery.mode())));
    if(api.updatesAvailable())androidUpdates.onSettings().catch(error);
    if(api.syncAvailable())configSync.refresh().catch(error);
    const transferSettings=typeof api.transferSettingsAvailable==='function'&&api.transferSettingsAvailable();
    if($('device-transfer-settings'))$('device-transfer-settings').hidden=!transferSettings;
    if(transferSettings)api.native('transfer.settings').then(value=>{$('device-download-streams').value=String(value.parallelism);$('device-download-rate').value=String(value.rateMiB);}).catch(error);
    deviceGroupView.mount($('device-groups-settings'),{mobile:true,deviceName:localStorage.getItem('rhfiles.nearby.alias')||'我的手机',copy:ui.copyText,call:(command,args)=>api.native('groups.'+command,args),scan:()=>api.native('groups.scan'),qr:uri=>api.raw('device_group_qr',{uri}),confirm:message=>ui.confirm('设备组',message,'确认'),forgotten:async result=>{for(const id of result?.removedLocations||[])removeFavoritePrefix('remote://'+id+'/');await refreshLocations();}}).catch(error);
    await refreshAutomationSetting();
    if (status.indexing) pollIndex();
  }
  let settingsSection='display';
  async function refreshAutomationSetting(){
    const button=$('btn-automation'),help=$('automation-help');if(!button||!help)return;if(!api.automationAvailable()){button.hidden=help.hidden=true;return;}
    try{const status=await api.native('automation.status');button.hidden=help.hidden=false;button.textContent='ADB 自动化：'+(status.enabled?'开':'关');button.dataset.enabled=String(status.enabled);}
    catch{button.hidden=help.hidden=true;}
  }
  function setSettingsSection(section){
    const previous=settingsSection;
    settingsSection=['display','index','storage','updates','sync','backup','about','plugins'].includes(section)?section:'display';
    if(state.route.tool==='settings')state.route.section=settingsSection;
    if(settingsSection==='plugins')pluginSettings.show($('plugin-status'),'zh');
    for(const panel of document.querySelectorAll('[data-settings-panel]'))panel.hidden=panel.dataset.settingsPanel!==settingsSection;
    for(const tab of document.querySelectorAll('[data-settings-section]')){const active=tab.dataset.settingsSection===settingsSection;tab.setAttribute('aria-selected',String(active));tab.tabIndex=active?0:-1;tab.classList.toggle('active',active);}
    if(previous!==settingsSection)$('tool-page').scrollTop=0;
    rememberNavigation();
  }
  async function rebuildIndex({automatic=false}={}) {
    await api.indexStart({ roots: state.roots.filter(root=>!api.isVirtual(root.path)).map(root=>root.path) });
    state.index = { ...state.index, indexing: true };
    if (state.route.tool==='settings') $('index-status').textContent='正在更新索引…';
    else if (!automatic && state.route.screen!=='home') ui.toast('开始建立索引，可继续浏览文件');
    pollIndex();
    if (state.route.screen === 'home') renderHome();
  }
  function pollIndex() {
    if (indexTimer) return;
    indexTimer = setInterval(async () => {
      try {
        const status = await api.indexStatus(); state.index = status;
        $('index-status').textContent = status.indexing ? '正在索引：' + fmt.count(status.scannedDirs) + ' 个文件夹' : '已索引 ' + fmt.count(status.entryCount) + ' 个名称';
        if (!status.indexing) {
          clearInterval(indexTimer); indexTimer = null;
          if (status.error) error(status.error);
          // Update the existing card in place. A background refresh must not
          // navigate, interrupt an active drawer drag or put a toast above it.
          if (state.route.screen === 'home') renderHome();
          else if (['library','search'].includes(state.route.screen)) await go(state.route,{replace:true});
        }
      } catch { clearInterval(indexTimer); indexTimer=null; }
    },1500);
  }
  async function refreshServer() {
    const server = await api.serverStatus(); state.server=server;
    const roots=serverRoots();
    const active=server.shares||[];
    const details=server.running?[
      '共享中：'+active.map(share=>share.name).join('、'),
      ...(server.endpoints||[]),
      server.discoveryError,
      server.announcementError,
      JSON.stringify(active)!==JSON.stringify(roots)?'下方保存的目录会在下次启动时应用。':'',
    ]:['文件服务未启动',server.autoStartError?'自动启动共享失败：'+server.autoStartError:''];
    $('server-status').textContent=details.filter(Boolean).join('\n');
    const list=$('server-shares');
    list.replaceChildren();
    if(!roots.length)list.append(ui.el('p','muted','尚未添加共享目录。'));
    for(const share of roots){
      const row=ui.el('div','server-share-row');
      const info=ui.el('div','server-share-info');
      info.append(ui.el('strong','',share.name),ui.el('span','muted',pathLabel(share.path)));
      const edit=button('编辑','rename',()=>RHFilesAPI.invoke('fileServer.roots',{path:share.path,edit:true}),'icon-btn');
      const remove=button('移除','trash',()=>RHFilesAPI.invoke('fileServer.share.remove',{path:share.path}),'icon-btn');
      edit.setAttribute('aria-label','编辑共享目录 '+share.name);
      remove.setAttribute('aria-label','移除共享目录 '+share.name);
      row.append(info,edit,remove);list.append(row);
    }
    $('btn-server-roots').disabled=roots.length>=8;
    ui.serviceAction($('btn-server-toggle'),server.running?'停止文件服务':'启动文件服务',server.running);
    $('btn-server-toggle').disabled=!server.running&&!roots.length;
    return server;
  }
  const canShareFolder=path=>api.nativeAvailable()&&typeof path==='string'&&path.startsWith('/');
  function serverRoots(){
    try{
      const roots=JSON.parse(saved('rhfiles.phoneFileShares','[]'));
      if(Array.isArray(roots)&&roots.length<=8&&roots.every(r=>typeof r?.name==='string'&&typeof r?.path==='string'))return roots.map(({name,path})=>({name,path}));
    }catch{}
    return [];
  }
  function serverAutoStart(){return {enabled:saved('rhfiles.phoneFileShareAutoStart','0')==='1'};}
  function paintServerRecycleAccess(enabled){
    const btn=$('btn-server-recycle-access');if(!btn)return;
    const on=enabled!==false;
    btn.textContent='开放本机回收站访问：'+(on?'开':'关');
    btn.setAttribute('aria-pressed',String(on));
  }
  function paintServerAutoStart(){
    const enabled=serverAutoStart().enabled;
    $('file-server-startup-settings').hidden=!api.nativeAvailable();
    $('btn-server-auto-start').textContent='启动 RHFiles 时自动共享：'+(enabled?'开':'关');
    $('btn-server-auto-start').setAttribute('aria-pressed',String(enabled));
    paintServerRecycleAccess(state.server?.shareRecycleBin);
    if(api.nativeAvailable())api.serverStatus().then(server=>{state.server=server;paintServerRecycleAccess(server?.shareRecycleBin);}).catch(()=>{});
  }
  function setServerAutoStart(enabled){
    cache('rhfiles.phoneFileShareAutoStart',enabled?'1':'0');
    paintServerAutoStart();
    return serverAutoStart();
  }
  async function launchSavedServer(){
    if(!bootReady || checkedServerAutoStart || !workbench.primary() || document.hidden || !api.nativeAvailable())return;
    checkedServerAutoStart=true;
    const roots=serverRoots();
    if(!serverAutoStart().enabled || !roots.length)return;
    state.server=await api.serverStartOnLaunch(roots);
    if(state.server.autoStartError)ui.toast('自动启动共享失败：'+state.server.autoStartError,4500);
    const host=paneHost();
    if(host?.other(window)?.route?.tool==='server')host.refreshOther(window);
    if(state.route.tool==='server')await refreshServer();
  }
  async function saveServerShares(shares){
    cache('rhfiles.phoneFileShares',JSON.stringify(shares));
    if(state.route.tool==='server')await refreshServer();
    else ui.toast('已保存共享目录，可在「从电脑访问」启动文件服务。');
    return {shares};
  }
  async function saveServerShare({name,path,previousPath}){
    const share=await api.serverValidateShare({name,path});
    const roots=serverRoots();
    const index=roots.findIndex(root=>root.path===previousPath);
    if(previousPath&&index<0)throw Error('共享目录已变更，请重新打开编辑');
    if(index<0&&roots.length>=8)throw Error('最多添加 8 个共享目录');
    if(roots.some((root,i)=>i!==index&&(root.path===share.path||root.path.startsWith(share.path+'/')||share.path.startsWith(root.path+'/'))))throw Error('共享目录不能与已有目录相同或互相包含');
    if(roots.some((root,i)=>i!==index&&root.name.toLowerCase()===share.name.toLowerCase()))throw Error('共享名称已存在');
    if(index<0)roots.push(share);else roots[index]=share;
    return saveServerShares(roots);
  }
  async function removeServerShare(path){
    return saveServerShares(serverRoots().filter(root=>root.path!==path));
  }
  async function chooseServerFolder(select,roots=state.roots.filter(root=>canShareFolder(root.path))){
    if(!ui.openSheet('选择共享文件夹',roots.map(root=>action(rootLabel(root),'folder',()=>browse(root.path,root.path))),
      roots.length?'':'请先在「存储权限」中授权手机存储。'))return;
    async function browse(path,boundary,offset=0){
      const loading=ui.el('p','sheet-note','正在读取文件夹…');
      if(!ui.openSheet('选择共享文件夹',[]))return;
      $('sheet-panel').append(loading);
      try{
        const result=await api.listDir({path,showHidden:state.hidden});
        if(!loading.isConnected)return;
        const directories=result.entries.filter(entry=>entry.isDir);
        const parent=path===boundary?null:fmt.parentOf(path);
        const actions=[action('使用此文件夹','check',()=>select(path))];
        if(offset>0)actions.push(action('上一页','up',()=>browse(path,boundary,Math.max(0,offset-100))));
        actions.push(parent?action('上一级','up',()=>browse(parent,boundary)):action('存储位置','external',()=>chooseServerFolder(select,roots)));
        actions.push(...directories.slice(offset,offset+100).map(entry=>action(entry.name,'folder',()=>browse(entry.path,boundary))));
        if(directories.length>offset+100)actions.push(action('下一页','other',()=>browse(path,boundary,offset+100)));
        ui.openSheet('选择共享文件夹',actions,pathLabel(path));
      }catch(err){if(loading.isConnected)loading.textContent='无法读取文件夹：'+(err?.message||err);}
    }
  }
  async function chooseServerRoots({path,edit=false}={},draft){
    const roots=serverRoots(),existing=edit?roots.find(root=>root.path===path):null;
    if(edit&&!existing)throw Error('共享目录已变更');
    if(!edit&&roots.length>=8)throw Error('最多添加 8 个共享目录');
    const initial=draft||existing||{name:folderDisplayName(path),path:path||''};
    const form=await androidFeatures.form(existing?'编辑共享目录':'添加共享目录',[
      {name:'name',label:'共享名称',value:initial.name,required:true},
      {name:'path',label:'手机本地目录',value:initial.path,required:true},
    ],value=>RHFilesAPI.invoke('fileServer.share.save',{...value,...(existing?{previousPath:existing.path}:{})}),'保存');
    if(form){
      const browse=button('浏览文件夹','folder',()=>chooseServerFolder(selected=>chooseServerRoots({path,edit},
        {name:form.elements.name.value||folderDisplayName(selected),path:selected})));
      browse.type='button';form.insertBefore(browse,form.lastElementChild);
    }
    return {opened:!!form};
  }
  async function startServer(args={}){
    const roots=args.roots||serverRoots();
    if(!roots.length)throw Error('请先添加要共享的目录');
    if(!await ui.confirm('启动设备组文件服务？','仅向设备组成员开放以下目录：\n'+roots.map(share=>share.name+' · '+pathLabel(share.path)).join('\n')+'\n读写权限由设备组设置决定。','启动'))return {started:false};
    await api.serverStart({roots,port:args.port||39128});return refreshServer();
  }
  async function stopServer(){await api.serverStop();return refreshServer();}
  async function refreshLogs() {
    const page = await api.logs({limit:200});
    $('log-view').textContent = page.entries.map(e=>fmt.date(e.atMs)+' ['+e.level+'] '+e.scope+': '+e.message).join('\n') || '暂无日志';
  }
  function libraryUp(home = true, { replace = false } = {}) {
    const category = state.route.category;
    if (!state.route.folder) {
      if (!home) { go({ screen: 'library', category }, { replace: true }); return true; }
      go({ screen: 'home' }, { replace: true });
      return true;
    }
    const existing = state.stack.findLast(r => r.screen === 'library' && r.category === category && !r.folder);
    const route = existing ? { ...existing } : { screen: 'library', category };
    go(route, replace ? { replace: true } : {});
    return true;
  }
  function parentRouteFor(route = state.route) {
    if (route.screen === 'folder') {
      const path = route.path, root = rootFor(path), boundary = route.boundary;
      if (boundary && isRootPath(boundary, path)) return { screen: 'home' };
      const parent = isRootPath(path, root?.path)
        ? null
        : api.isVirtual(path)
          ? (folderParents.get(path) || (path.startsWith('remote://') ? fmt.parentOf(path) : null))
          : fmt.parentOf(path);
      if (parent && parent !== path && !isRootPath(parent, path)) {
        const candidate = folderRoute(parent);
        const existing = state.stack.findLast(r => sameRoute(r, candidate));
        return existing ? { ...existing } : candidate;
      }
      return { screen: 'home' };
    }
    if (route.screen !== 'home') return { screen: 'home' };
    return null;
  }
  function up({ replace = false } = {}) {
    if (state.route.screen === 'library') return libraryUp(true, { replace });
    const target = parentRouteFor(state.route);
    if (!target) return false;
    go(target, replace ? { replace: true } : {});
    return true;
  }
  function back() {
    if(androidNearby.back())return true;
    if(ui.isPreviewFullscreen?.()) { ui.setPreviewFullscreen(false); return true; }
    if(ui.isSheetOpen()) { ui.closeSheet(); return true; }
    if(typeof androidWaterfall!=='undefined'&&androidWaterfall.back())return true;
    if(!$('drawer').hidden && $('drawer').getAttribute?.('aria-hidden')!=='true' && !document.body.classList.contains('wide-layout')) { closeDrawer(); return true; }
    if(state.selected.size) { clearSelection(); return true; }
    if(state.route.tool==='trash'&&androidTrash.back())return true;
    if(androidUsage.back())return true;
    if(state.route.screen==='home') {
      if(androidFeatures.cancelTransfersOnBack(blocked()))return true;
      if(cancelPaste())return true;
      return false;
    }
    if(state.stack.length) {
      const { entry, stack } = androidNavStack.pop(state.stack);
      state.stack = stack;
      go(entry, { replace: true });
      return true;
    }
    return up({ replace: true });
  }
  async function bootStorage() {
    showPlaceholder('正在读取存储位置…');
    const permissions = await api.permissionStatus(); state.permissions=permissions;
    if(!permissions.sharedStorageReadable && !api.featuresAvailable()) {
      const box=ui.el('div','blocked');
      box.append(ui.el('h2','','允许访问本机文件'),ui.el('p','','浏览和管理共享存储前，请在系统设置中允许 RHFiles 访问所有文件。其他应用的私有目录仍可能受到安卓限制。'),
        button('打开系统设置','open',()=>api.openAppSettings(),'primary'),button('重新检查','refresh',bootStorage,'text-btn'));
      $('placeholder').replaceChildren(box); renderShell(); return;
    }
    state.roots=await api.storageRoots();
    await clearRetiredFavorites();
    if(state.roots.length) state.root=internalStorageRoot();
    try { state.index=await api.indexStatus(); } catch {}
    await go({screen:'home'},{replace:true});
    if (api.featuresAvailable()) {
      if(workbench.primary())androidFeatures.receiveShares().catch(error);
      if (workbench.primary()&&permissions.manageExternalStorage && !state.index?.indexing && (!state.index?.lastFinishedMs || Date.now()-state.index.lastFinishedMs>3600000)) rebuildIndex({automatic:true}).catch(error);
    }
  }
  async function boot() {
    await api.initNative();
    await configBackup.boot();
    await configSync.boot();
    if(await workbench.boot())return;
    configBackup.init(error);
    configSync.init({error,go});
    androidFeatures.init({state,go,task,thumbnails,setClipboard,paintSelection,refresh:refreshCurrent,refreshLocations,removeFavoritePrefix,button,action,error,favorite,promptDeviceWindowsPath,internalRoot:internalStorageRoot,defaultDownloadDir,setDefaultDownloadDir,chooseDownloadFolder,pathLabel,failures,paneHost});
    androidUsage.init({state,go,button,action,error,pathLabel,copyablePath});
    androidWaterfall.init({state,go,folderRoute,button,action,error,pathLabel,folderDisplayName,copyablePath,setClipboard,remove,openMedia:openWaterfallMedia});
    androidUpdates.init({go,error});
    window.rhfilesHandleBack = () => (!workbench.child() && window.RHMobileWorkspace?.back()) || (state.permissions ? back() : true);
    window.RHMobileWorkspace?.pane({state,holdingFolder:()=>!!folderHold,deferFolder:()=>!!folderHold&&!folderNotice,ready:()=>bootReady,renderDrawer,activate,entryMenu,paintSelection,
      startSelection,toggleSelection,clearSelection,remove,thumbnails,entryVolumeSpace,pathLabel,favoriteLabel,
      currentEntries,go,promptDeviceWindowsPath});
    window.rhfilesPane={snapshot:()=>({route:{...state.route},busy:state.busy,ready:bootReady}),refresh:()=>refreshCurrent().catch(error)};
    androidAutomation.install({state,go,back,ready:()=>bootReady,refresh:refreshCurrent,refreshLocations,refreshGroupDevices,paintSelection,activate,setClipboard,paste,remove,rename,batchRenamePlan,startBatchRename,currentDirectory,createEntry,search:runSearch,setSort,refreshServer,startServer,stopServer,chooseServerRoots,serverRoots,serverAutoStart,setServerAutoStart,saveServerShare,removeServerShare,jumpToDeviceWindowsPath,defaultDownloadDir,setDefaultDownloadDir,openWaterfall});
    window.addEventListener('rhfiles-panes-changed',renderShell);
    window.addEventListener('rhfiles-clipboard',event=>{state.clipboard=event.detail;renderList();renderShell();});
    window.addEventListener('rhfiles-pane-task',event=>{peerTask=event.detail;renderShell();});
    window.addEventListener('rhfiles-files-changed',()=>{if(!document.hidden)refreshCurrent().catch(error);});
    window.addEventListener('storage',event=>{
      if(event.key==='rhfiles.theme'){document.documentElement.dataset.theme=event.newValue==='dark'?'dark':'light';}
      if(event.key==='rhfiles.favorites'){try{state.favorites=JSON.parse(event.newValue||'[]');renderDrawer();if(state.route.screen==='home')renderHome();if(state.route.screen==='favorites')go(state.route,{replace:true}).catch(error);}catch{}}
      if(event.key==='rhfiles.hidden'){state.hidden=event.newValue==='1';if(isList())renderList();}
      if(event.key==='rhfiles.phoneFileShareAutoStart')paintServerAutoStart();
      if(event.key==='rhfiles.downloadDir')paintDefaultDownloadDir();
    });
    for(const node of document.querySelectorAll('[data-icon]')) node.innerHTML=ui.icon(node.dataset.icon);
    document.documentElement.dataset.theme=saved('rhfiles.theme','light')==='dark'?'dark':'light';
    api.systemTheme(document.documentElement.dataset.theme==='dark').catch(()=>{});
    ui.bindScrim();
    ui.bindDrawerSwipe({canOpen:()=>true,
      isOpen:()=>!$('drawer').hidden,prepare:renderDrawer});
    adaptive.init(renderDrawer);
    window.addEventListener('rhfiles-locations-changed',()=>refreshLocations().catch(error));
    for(const tab of document.querySelectorAll('[data-settings-section]')){RHFilesUI.assign(tab,"click",()=>setSettingsSection(tab.dataset.settingsSection),"android.web.js.app.boot.e7446b62002b");RHFilesUI.assign(tab,"keydown",e=>{if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key))return;e.preventDefault();const tabs=[...tab.parentNode.children],delta=['ArrowLeft','ArrowUp'].includes(e.key)?-1:1,next=tabs[(tabs.indexOf(tab)+delta+tabs.length)%tabs.length];next.click();next.focus();},"android.web.js.app.boot.c084e956de4d");}
    RHFilesUI.listen($('project-license'),'toggle',async()=>{
      const details=$('project-license');if(!details.open||details.dataset.loaded)return;
      try{const texts=await Promise.all(['NOTICE.txt','LICENSE.txt'].map(async name=>{const response=await fetch(name);if(!response.ok)throw Error('License unavailable');return response.text();}));$('project-notice-text').textContent=texts[0];$('project-license-text').textContent=texts[1];details.dataset.loaded='1';}
      catch{$('project-license-text').textContent='许可文件未能加载，请查看 RHFiles 源码仓库中的 LICENSE / NOTICE。';}
    },undefined,"android.web.js.app.boot.871ffa16f6c6");
    RHFilesUI.listen($('smb-rpc-license'),'toggle',async()=>{
      const details=$('smb-rpc-license');if(!details.open||details.dataset.loaded)return;
      try{const response=await fetch('SMBJ-RPC-LICENSE.txt');if(!response.ok)throw Error('License unavailable');$('smb-rpc-license-text').textContent=await response.text();details.dataset.loaded='1';}
      catch{$('smb-rpc-license-text').textContent='请查看源码包内 SMBJ-RPC-LICENSE.txt。';}
    },undefined,"android.web.js.app.boot.0ffd13d0e40c");
    ui.bindFileGestures($('filelist'),{find:path=>state.entries.find(entry=>entry.path===path)||currentEntries().find(entry=>entry.path===path),select:startSelection,toggle:toggleSelection,activate:entry=>activate(entry).catch(error),hasSelection:()=>state.selected.size>0});
    RHFilesUI.listen($('scrim'),'click',closeDrawer,undefined,"android.web.js.app.boot.b5946fbd45ef");
    on('btn-menu',openDrawer); on('drawer-close',closeDrawer);
    on('drawer-refresh-devices',()=>RHFilesAPI.invoke('devices.discover'));
    for(const button of document.querySelectorAll('[data-gallery-setting]'))RHFilesUI.listen(button,'click',()=>RHFilesAPI.invoke('gallery.mode.set',{mode:button.dataset.gallerySetting}).catch(error),undefined,'android.gallery.mode.setting.'+button.dataset.gallerySetting);
    for(const id of ['device-download-streams','device-download-rate'])RHFilesUI.listen($(id),'change',async()=>{
      if(!$('device-download-rate').checkValidity())return;
      try{await api.native('transfer.configure',{parallelism:Number($('device-download-streams').value),rateMiB:Number($('device-download-rate').value)});}catch(e){error(e);}
    },undefined,'android.download.settings.change');
    on('btn-automation',async()=>{const enabled=$('btn-automation').dataset.enabled!=='true';if(enabled&&!await ui.confirm('开启 ADB 自动化？','已授权的电脑将能读取和操作 RHFiles 中的文件；仅在可信电脑上使用。','开启'))return;await api.native('automation.enable',{enabled});await refreshAutomationSetting();});
    on('nav-home',()=>{closeDrawer();return go({screen:'home'});});
    on('nav-settings',()=>{closeDrawer();return go({screen:'tool',tool:'settings'});});
    on('nav-history',()=>{closeDrawer();return go({screen:'tool',tool:'history'});});
    on('nav-scan',async()=>{closeDrawer();await api.native('qr.scan');await refreshLocations();});
    on('drawer-more',()=>ui.openSheet('更多选项',[action('扫码','scan',async()=>{closeDrawer();await api.native('qr.scan');await refreshLocations();})]));
    on('btn-home',()=>go({screen:'home'}));
    on('btn-up',()=>up());
    on('btn-search',()=>go({screen:'search',path:currentDirectory()||state.root,global:!currentDirectory(),boundary:state.route.boundary,boundaryLabel:state.route.boundaryLabel}));
    on('btn-search-close',()=>back());
    if ($('btn-device-win-path-go') && $('device-win-path-input')) {
      on('btn-device-win-path-go', () => jumpToDeviceWindowsPath($('device-win-path-input').value));
      RHFilesUI.listen($('device-win-path-input'), 'keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          jumpToDeviceWindowsPath($('device-win-path-input').value).catch(error);
        }
      }, undefined, 'android.web.js.app.boot.deviceWinPathEnter');
    }
    on('search-scope',()=>{ state.route.global=!state.route.global; $('search-scope').textContent=state.route.global?'全部文件':'当前文件夹'; return runSearch($('search-input').value); });
    RHFilesUI.listen($('search-input'),'input',()=>{clearTimeout(searchTimer);++searchId;searchTimer=setTimeout(()=>runSearch($('search-input').value),160);},undefined,"android.web.js.app.boot.fab6fc9b1d2f");
    on('btn-overflow',moreMenu); on('btn-view',viewMenu); on('btn-sort',sortMenu); on('btn-new',newMenu);
    on('btn-refresh',refreshCurrent); on('sel-close',clearSelection);
    on('sel-all',()=>{ const entries=currentEntries(); state.selected=state.selected.size===entries.length?new Set():new Set(entries.map(e=>e.path)); paintSelection(); });
    RHFilesUI.listen($('selection-bar'),'click',e=>{
      const which=e.target.closest('[data-action]')?.dataset.action, paths=[...state.selected];
      if(which==='copy'||which==='cut') setClipboard(which,paths);
      if(which==='delete') remove(paths).catch(error);
      if(which==='rename'&&paths.length===1) rename(state.entries.find(item=>item.path===paths[0])).catch(error);
      if(which==='rename'&&paths.length>1) {
        try { mobileBatchRename.open(batchRenamePlan(paths),startBatchRename); } catch(err) { error(err); }
      }
      if(which==='more') selectionMenu();
    },undefined,"android.web.js.app.boot.1a78ad95bf9a");
    on('copy-to-pane',()=>transferToPane('copy',[...state.selected]));on('move-to-pane',()=>transferToPane('cut',[...state.selected]));
    on('btn-paste',paste); on('btn-cancel-paste',cancelPaste);
    on('btn-reindex',rebuildIndex); on('btn-clear-index',async()=>{await api.indexClear();await refreshSettings();});
    on('btn-permission',()=>api.openAppSettings());
    if($('btn-download-dir-pick'))on('btn-download-dir-pick',()=>chooseDownloadFolder());
    if($('btn-download-dir-reset'))on('btn-download-dir-reset',()=>{const dir=setDefaultDownloadDir(null);ui.toast('已恢复默认下载文件夹：'+dir.label);});
    if($('btn-transfer-download-dir'))on('btn-transfer-download-dir',()=>chooseDownloadFolder());
    on('btn-theme',async()=>{document.documentElement.dataset.theme=document.documentElement.dataset.theme==='dark'?'light':'dark';cache('rhfiles.theme',document.documentElement.dataset.theme);await api.systemTheme(document.documentElement.dataset.theme==='dark');return refreshSettings();});
    on('btn-hidden',()=>{state.hidden=!state.hidden;cache('rhfiles.hidden',state.hidden?'1':'0');return refreshSettings();});
    on('btn-refresh-logs',refreshLogs); on('btn-copy-logs',async()=>{await refreshLogs();await ui.copyText($('log-view').textContent);ui.toast('日志已复制');});
    on('btn-clear-logs',async()=>{await api.clearLogs();await refreshLogs();});
    on('btn-server-toggle',()=>RHFilesAPI.invoke(state.server?.running?'fileServer.stop':'fileServer.start'));
    on('btn-server-auto-start',()=>RHFilesAPI.invoke('fileServer.autoStart.set',{enabled:!serverAutoStart().enabled}));
    if($('btn-server-recycle-access'))on('btn-server-recycle-access',async()=>{
      const next=!(state.server?.shareRecycleBin!==false);
      state.server=await api.serverSetRecycleBinAccess(next);
      paintServerRecycleAccess(state.server?.shareRecycleBin);
      ui.toast(next?'已开放本机回收站访问':'已关闭本机回收站访问');
    });
    on('btn-server-roots',()=>RHFilesAPI.invoke('fileServer.roots'));
    on('btn-server-groups',()=>RHFilesAPI.invoke('settings.open',{section:'storage'}));
    window.addEventListener('rhfiles-file-server-open',()=>go({screen:'tool',tool:'server'}).catch(error));
    if (!api.nativeBackAvailable()) {
      history.replaceState({rhfiles:true},'',location.href);
      history.pushState({rhfiles:true},'',location.href);
      window.addEventListener('popstate',()=>{
        if(back()) {history.pushState({rhfiles:true},'',location.href);return;}
        if(Date.now()-quitArmedAt<2000) return;
        quitArmedAt=Date.now(); ui.toast('再按一次返回键退出');history.pushState({rhfiles:true},'',location.href);
      });
    }
    RHFilesUI.listen(document,'keydown',e=>{if(e.key==='Escape'){e.preventDefault();back();}},undefined,"android.web.js.app.boot.ea5a60ea371d");
    let width=0;
    new ResizeObserver(entries=>{const w=entries[0].contentRect.width;if(w!==width){width=w;renderList();}}).observe($('filelist'));
    document.addEventListener('visibilitychange',()=>{if(!document.hidden){launchSavedServer().catch(error);if(state.route.tool==='server')refreshServer().catch(error);if(api.featuresAvailable())androidFeatures.onResume().catch(error);else if(state.permissions && !state.permissions.manageExternalStorage)bootStorage().catch(error);}});
    if(!api.available()) {showPlaceholder('此版本无法连接文件服务，请重新安装。');return;}
    const resume=api.shouldRestoreNavigation()?savedNavigation():null;
    try {
      await bootStorage();
      if(resume){
        if(state.roots.some(root=>root.path===resume.root&&!api.isVirtual(root.path)))state.root=resume.root;
        state.stack=androidNavStack.clean(resume.stack,resume.route);
        await go(resume.route,{replace:true});
        state.stack=androidNavStack.clean(state.stack,state.route);
        state.clipboard=paneHost()?paneHost().currentClipboard(window):resume.clipboard;
        state.selected=new Set((resume.selected||[]).filter(path=>state.entries.some(entry=>entry.path===path)));
        if(isList()&&!$('filelist').hidden)renderList(resume.route.scroll||0);else renderShell();
      }
      if(paneHost())state.clipboard=paneHost().currentClipboard(window);
    } catch(err){showPlaceholder('启动失败：'+err,bootStorage);}finally{
      bootReady=true;
      window.rhfilesWorkspacePane?.ready();
      if(typeof componentUpdates!=='undefined')void componentUpdates.confirmBoot();
      launchSavedServer().catch(error);
      api.native('fileServer.requested').then(requested=>{if(requested)return go({screen:'tool',tool:'server'});}).catch(error);
    }
  }
  document.addEventListener('DOMContentLoaded',boot);
})();
