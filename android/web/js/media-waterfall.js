/* Android recursive Media Waterfall Preview (images & videos across subfolders). */
const androidWaterfall = (() => {
  'use strict';

  const L = globalThis.RHFilesMediaWaterfallLayout;
  const MAX_DEPTH = 24;
  const MAX_DIRS = 500;
  const MAX_ITEMS = 10000;
  const CAPTION_HEIGHT = 42;
  const AUTO_BASE_PX_PER_SEC = 64;
  const PREF_DENSITY = 'rhfiles.android.waterfall.density';
  const PREF_CAPTIONS = 'rhfiles.android.waterfall.captions';
  const PREF_SPEED = 'rhfiles.android.waterfall.autoSpeed';

  let app = null;
  let overlay = null;
  let resizeObserver = null;
  let scanToken = 0;
  let relayoutTimer = null;
  let scrollRaf = 0;
  let searchTimer = null;
  let autoRaf = 0;
  let autoLastTs = 0;
  let autoAccumulator = 0;

  const state = {
    open: false,
    rootPath: '',
    rootLabel: '',
    scanning: false,
    scanStopped: false,
    scannedDirs: 0,
    failedDirs: 0,
    truncated: false,
    allItems: [],
    filteredItems: [],
    layout: null,
    rendered: new Map(), // path -> tile element
    mediaType: 'all',
    folderFilter: '',
    query: '',
    sort: 'modifiedDesc',
    shuffleSeed: 1,
    density: 'standard',
    showCaptions: false,
    searchOpen: false,
    autoBarOpen: false,
    autoRunning: false,
    autoSpeed: 1.0,
    selectMode: false,
    selectedPaths: new Set(),
  };

  function loadPrefs() {
    try {
      const density = localStorage.getItem(PREF_DENSITY);
      if (density && Object.hasOwn(L.DENSITY_PRESETS, density)) {
        state.density = density;
      } else {
        state.density = (window.innerWidth || 0) <= 600 ? 'roomy' : 'standard';
      }
      state.showCaptions = localStorage.getItem(PREF_CAPTIONS) === '1';
      const speed = Number(localStorage.getItem(PREF_SPEED));
      if (Number.isFinite(speed) && speed >= 0.2 && speed <= 5.0) state.autoSpeed = speed;
    } catch {}
  }

  function savePref(key, value) {
    try { localStorage.setItem(key, String(value)); } catch {}
  }

  function inferKind(entry) {
    if (!entry || entry.isDir) return '';
    if (entry.kind === 'image' || entry.kind === 'video') return entry.kind;
    const ext = String(entry.name || '').split('.').pop().toLowerCase();
    if (/^(jpg|jpeg|png|gif|webp|bmp|heic|heif|avif|svg|tiff|ico)$/.test(ext)) return 'image';
    if (/^(mp4|mkv|avi|mov|webm|m4v|3gp|wmv|flv|m2ts|mts)$/.test(ext)) return 'video';
    return '';
  }

  function normalizeDirKey(path) {
    const text = String(path || '');
    return text.length > 1 ? text.replace(/\/+$/, '') : text;
  }

  const thumbLoader = mobileList.thumbnailLoader(async item => {
    try {
      const result = await api.readThumbnail({ path: item.path, kind: item.kind, maxEdge: 360 });
      const value = typeof result === 'string' ? result : result?.dataUrl;
      if (value) return value;
    } catch {}
    if (item.kind === 'image' && !api.isVirtual(item.path)) {
      try { return api.assetUrl(item.path); } catch {}
    }
    return '';
  }, { limit: 4, capacity: 600 });

  const q = id => overlay?.querySelector('#' + id) || null;

  function ensureOverlay() {
    if (overlay) return overlay;
    overlay = ui.el('section', 'mw-overlay');
    overlay.id = 'media-waterfall-overlay';
    overlay.hidden = true;
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', '媒体瀑布流预览');

    overlay.innerHTML = `
      <header class="mw-topbar">
        <button type="button" class="icon-btn" id="mw-close" aria-label="退出瀑布流预览">${ui.icon('back')}</button>
        <div class="mw-heading">
          <div class="mw-title" id="mw-title"></div>
          <div class="mw-stats" id="mw-stats"></div>
        </div>
        <button type="button" class="icon-btn" id="mw-search-toggle" aria-label="搜索媒体" aria-pressed="false">${ui.icon('search')}</button>
        <button type="button" class="icon-btn" id="mw-auto-toggle" aria-label="自动滚动" aria-pressed="false">${ui.icon('play')}</button>
        <button type="button" class="icon-btn" id="mw-select-toggle" aria-label="多选模式" aria-pressed="false">${ui.icon('check')}</button>
        <button type="button" class="icon-btn" id="mw-refresh" aria-label="重新扫描">${ui.icon('refresh')}</button>
      </header>
      <div class="mw-controls" id="mw-controls">
        <div class="mw-seg" role="group" aria-label="媒体类型">
          <button type="button" class="mw-seg-btn" data-mw-type="all" aria-pressed="true">全部</button>
          <button type="button" class="mw-seg-btn" data-mw-type="image" aria-pressed="false">图片</button>
          <button type="button" class="mw-seg-btn" data-mw-type="video" aria-pressed="false">视频</button>
        </div>
        <select id="mw-folder" class="mw-select" aria-label="筛选子文件夹" hidden></select>
        <select id="mw-sort" class="mw-select" aria-label="排序方式">
          <option value="modifiedDesc">时间：新到旧</option>
          <option value="modifiedAsc">时间：旧到新</option>
          <option value="nameAsc">名称排序</option>
          <option value="folderAsc">按文件夹</option>
          <option value="sizeDesc">大小：大到小</option>
          <option value="shuffle">随机打乱</option>
        </select>
        <button type="button" id="mw-reshuffle" class="mw-chip-btn" hidden>换一批</button>
        <select id="mw-density" class="mw-select" aria-label="排版密度">
          <option value="large">大图</option>
          <option value="roomy">宽松</option>
          <option value="standard">标准</option>
          <option value="dense">紧凑</option>
        </select>
        <button type="button" id="mw-captions-btn" class="mw-chip-btn" aria-pressed="false">信息</button>
      </div>
      <div class="mw-search-row" id="mw-search-row" hidden>
        <input type="search" id="mw-search" placeholder="筛选文件名或子文件夹…" autocomplete="off" spellcheck="false" aria-label="筛选媒体文件名或子文件夹">
        <button type="button" class="icon-btn" id="mw-search-clear" aria-label="清空并收起搜索">${ui.icon('close')}</button>
      </div>
      <div class="mw-auto-bar" id="mw-auto-bar" hidden>
        <button type="button" id="mw-auto-run" aria-pressed="false">开始滚动</button>
        <input type="range" id="mw-auto-speed" min="0.2" max="5.0" step="0.2" value="1.0" aria-label="自动滚动速度">
        <span class="mw-auto-speed-label" id="mw-auto-speed-label">1.0×</span>
      </div>
      <div class="mw-scan-bar" id="mw-scan-bar" hidden role="status">
        <span class="spinner" aria-hidden="true"></span>
        <span id="mw-scan-text">正在扫描子文件夹…</span>
        <button type="button" id="mw-scan-stop" class="mw-scan-stop">停止</button>
      </div>
      <div class="mw-viewport" id="mw-viewport">
        <div class="mw-track" id="mw-track"></div>
        <div class="mw-status" id="mw-status" hidden></div>
      </div>
      <div class="mw-selection-bar" id="mw-selection-bar" hidden>
        <div class="mw-selection-head">
          <span id="mw-selection-count">已选 0 项</span>
          <div>
            <button type="button" id="mw-sel-all">全选</button>
            <button type="button" id="mw-sel-cancel">取消</button>
          </div>
        </div>
        <div class="mw-selection-actions">
          <button type="button" id="mw-sel-copy">复制</button>
          <button type="button" id="mw-sel-cut">移动</button>
          <button type="button" id="mw-sel-download" hidden>下载到默认文件夹</button>
          <button type="button" id="mw-sel-copy-path">复制路径</button>
          <button type="button" id="mw-sel-delete" class="danger">删除</button>
        </div>
      </div>
    `;

    document.body.append(overlay);
    bindOverlayEvents();
    return overlay;
  }

  function bindOverlayEvents() {
    RHFilesUI.listen(q('mw-close'), 'click', () => close(), undefined, 'android.waterfall.close');
    RHFilesUI.listen(q('mw-refresh'), 'click', () => {
      if (state.rootPath) startScan(state.rootPath);
    }, undefined, 'android.waterfall.refresh');
    RHFilesUI.listen(q('mw-scan-stop'), 'click', () => {
      if (!state.scanning) return;
      state.scanStopped = true;
      state.scanning = false;
      syncControlsUI();
      ui.toast('已停止继续扫描，保留当前已加载媒体');
    }, undefined, 'android.waterfall.scan.stop');

    RHFilesUI.listen(q('mw-search-toggle'), 'click', () => {
      state.searchOpen = !state.searchOpen;
      if (!state.searchOpen && state.query) {
        state.query = '';
        applyFilterAndSort({ preserveScroll: false });
      }
      syncControlsUI();
      if (state.searchOpen) q('mw-search')?.focus();
    }, undefined, 'android.waterfall.search.toggle');

    RHFilesUI.listen(q('mw-search'), 'input', event => {
      clearTimeout(searchTimer);
      const value = event.target.value;
      searchTimer = setTimeout(() => {
        state.query = value;
        applyFilterAndSort({ preserveScroll: false });
      }, 120);
    }, undefined, 'android.waterfall.search.input');

    RHFilesUI.listen(q('mw-search-clear'), 'click', () => {
      clearTimeout(searchTimer);
      state.query = '';
      state.searchOpen = false;
      applyFilterAndSort({ preserveScroll: false });
    }, undefined, 'android.waterfall.search.clear');

    RHFilesUI.listen(q('mw-auto-toggle'), 'click', () => {
      state.autoBarOpen = !state.autoBarOpen;
      if (!state.autoBarOpen) stopAutoScroll();
      syncControlsUI();
    }, undefined, 'android.waterfall.auto.panel');

    RHFilesUI.listen(q('mw-auto-run'), 'click', () => {
      if (state.autoRunning) stopAutoScroll();
      else startAutoScroll();
    }, undefined, 'android.waterfall.auto.run');

    RHFilesUI.listen(q('mw-auto-speed'), 'input', event => {
      const value = Number(event.target.value);
      if (Number.isFinite(value)) {
        state.autoSpeed = Math.max(0.2, Math.min(5.0, value));
        savePref(PREF_SPEED, state.autoSpeed.toFixed(1));
        syncControlsUI();
      }
    }, undefined, 'android.waterfall.auto.speed');

    RHFilesUI.listen(q('mw-select-toggle'), 'click', () => {
      if (state.selectMode || state.selectedPaths.size) {
        clearSelection();
      } else {
        state.selectMode = true;
        syncControlsUI();
      }
    }, undefined, 'android.waterfall.select.toggle');

    for (const btn of overlay.querySelectorAll('[data-mw-type]')) {
      RHFilesUI.listen(btn, 'click', () => {
        const nextType = btn.dataset.mwType;
        if (state.mediaType === nextType) return;
        state.mediaType = nextType;
        applyFilterAndSort({ preserveScroll: false });
      }, undefined, 'android.waterfall.type.' + btn.dataset.mwType);
    }

    RHFilesUI.listen(q('mw-folder'), 'change', event => {
      state.folderFilter = event.target.value || '';
      applyFilterAndSort({ preserveScroll: false });
    }, undefined, 'android.waterfall.folder');

    RHFilesUI.listen(q('mw-sort'), 'change', event => {
      const nextSort = event.target.value;
      state.sort = nextSort;
      if (nextSort === 'shuffle') {
        state.shuffleSeed = (Date.now() ^ Math.floor(Math.random() * 1e9)) >>> 0 || 1;
      }
      applyFilterAndSort({ preserveScroll: false });
    }, undefined, 'android.waterfall.sort');

    RHFilesUI.listen(q('mw-reshuffle'), 'click', () => {
      state.shuffleSeed = (Date.now() ^ Math.floor(Math.random() * 1e9)) >>> 0 || 1;
      applyFilterAndSort({ preserveScroll: false });
    }, undefined, 'android.waterfall.reshuffle');

    RHFilesUI.listen(q('mw-density'), 'change', event => {
      const next = event.target.value;
      if (!Object.hasOwn(L.DENSITY_PRESETS, next)) return;
      state.density = next;
      savePref(PREF_DENSITY, next);
      rebuildLayout({ preserveScroll: true, keepNodes: true });
      syncControlsUI();
    }, undefined, 'android.waterfall.density');

    RHFilesUI.listen(q('mw-captions-btn'), 'click', () => {
      state.showCaptions = !state.showCaptions;
      savePref(PREF_CAPTIONS, state.showCaptions ? '1' : '0');
      rebuildLayout({ preserveScroll: true, keepNodes: false });
      syncControlsUI();
    }, undefined, 'android.waterfall.captions');

    RHFilesUI.listen(q('mw-sel-all'), 'click', () => {
      if (state.selectedPaths.size === state.filteredItems.length) {
        state.selectedPaths.clear();
      } else {
        state.selectedPaths = new Set(state.filteredItems.map(item => item.path));
      }
      syncSelectionUI();
    }, undefined, 'android.waterfall.sel.all');

    RHFilesUI.listen(q('mw-sel-cancel'), 'click', () => clearSelection(), undefined, 'android.waterfall.sel.cancel');

    RHFilesUI.listen(q('mw-sel-copy'), 'click', () => transferSelection('copy'), undefined, 'android.waterfall.sel.copy');
    RHFilesUI.listen(q('mw-sel-cut'), 'click', () => transferSelection('cut'), undefined, 'android.waterfall.sel.cut');
    RHFilesUI.listen(q('mw-sel-download'), 'click', () => {
      const paths = [...state.selectedPaths];
      if (!paths.length) return;
      Promise.resolve(androidFeatures.downloadToDefault(paths)).then(() => {
        clearSelection();
      }).catch(app.error);
    }, undefined, 'android.waterfall.sel.download');
    RHFilesUI.listen(q('mw-sel-copy-path'), 'click', async () => {
      const paths = [...state.selectedPaths];
      if (!paths.length) return;
      await ui.copyText(paths.map(app.copyablePath).join('\n'));
      ui.toast('已复制 ' + paths.length + ' 条路径');
    }, undefined, 'android.waterfall.sel.copyPath');
    RHFilesUI.listen(q('mw-sel-delete'), 'click', () => {
      const paths = [...state.selectedPaths];
      if (paths.length) deletePaths(paths).catch(app.error);
    }, undefined, 'android.waterfall.sel.delete');

    const viewport = q('mw-viewport');
    RHFilesUI.listen(viewport, 'scroll', () => {
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        renderVisibleTiles();
      });
    }, { passive: true }, 'android.waterfall.scroll');

    RHFilesUI.listen(viewport, 'pointerdown', () => {
      if (state.autoRunning) stopAutoScroll();
    }, { passive: true }, 'android.waterfall.pointerdown');
    RHFilesUI.listen(viewport, 'wheel', () => {
      if (state.autoRunning) stopAutoScroll();
    }, { passive: true }, 'android.waterfall.wheel');

    let lastWidth = 0;
    resizeObserver = new ResizeObserver(entries => {
      if (!state.open) return;
      const w = Math.round(entries[0]?.contentRect?.width || 0);
      if (w > 0 && w !== lastWidth) {
        lastWidth = w;
        rebuildLayout({ preserveScroll: true, keepNodes: true });
      }
    });
    resizeObserver.observe(viewport);
  }

  function startAutoScroll() {
    if (!state.open || !state.filteredItems.length) return;
    state.autoRunning = true;
    state.autoBarOpen = true;
    autoLastTs = performance.now();
    autoAccumulator = 0;
    syncControlsUI();
    const tick = now => {
      if (!state.autoRunning || !state.open) {
        autoRaf = 0;
        return;
      }
      const viewport = q('mw-viewport');
      if (!viewport) { stopAutoScroll(); return; }
      const dt = Math.min(0.1, Math.max(0, (now - autoLastTs) / 1000));
      autoLastTs = now;
      autoAccumulator += AUTO_BASE_PX_PER_SEC * state.autoSpeed * dt;
      const step = Math.floor(autoAccumulator);
      if (step >= 1) {
        autoAccumulator -= step;
        const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
        if (viewport.scrollTop >= maxScroll - 1) {
          stopAutoScroll();
          ui.toast('已滚动到底部');
          return;
        }
        viewport.scrollTop = Math.min(maxScroll, viewport.scrollTop + step);
      }
      autoRaf = requestAnimationFrame(tick);
    };
    autoRaf = requestAnimationFrame(tick);
  }

  function stopAutoScroll() {
    state.autoRunning = false;
    if (autoRaf) {
      cancelAnimationFrame(autoRaf);
      autoRaf = 0;
    }
    syncControlsUI();
  }

  function clearSelection() {
    state.selectMode = false;
    state.selectedPaths.clear();
    syncSelectionUI();
  }

  function toggleSelected(path) {
    if (!path) return;
    if (state.selectedPaths.has(path)) state.selectedPaths.delete(path);
    else state.selectedPaths.add(path);
    if (state.selectedPaths.size > 0) state.selectMode = true;
    syncSelectionUI();
  }

  function transferSelection(mode) {
    const paths = [...state.selectedPaths];
    if (!paths.length) return;
    app.setClipboard(mode, paths);
    clearSelection();
    close();
    ui.toast((mode === 'cut' ? '已标记待移动 ' : '已复制 ') + paths.length + ' 项，打开目标文件夹后点击粘贴');
  }

  function removePathsFromState(paths) {
    if (!Array.isArray(paths) || !paths.length) return;
    const removedSet = new Set(paths);
    const before = state.allItems.length;
    state.allItems = state.allItems.filter(item => !removedSet.has(item.path));
    for (const path of paths) state.selectedPaths.delete(path);
    if (!state.selectedPaths.size) state.selectMode = false;
    if (state.open && state.allItems.length !== before) {
      populateFolderFilter();
      applyFilterAndSort({ preserveScroll: true });
    }
  }

  async function deletePaths(paths) {
    if (!paths.length) return;
    const revisions = Object.fromEntries(
      state.allItems
        .filter(item => paths.includes(item.path) && item.revision)
        .map(item => [item.path, item.revision])
    );
    const confirmed = await app.remove(paths, revisions);
    if (!confirmed) return;
    removePathsFromState(paths);
  }

  function syncSelectionUI() {
    if (!overlay) return;
    const selecting = state.selectMode || state.selectedPaths.size > 0;
    overlay.classList.toggle('is-selecting', selecting);
    q('mw-select-toggle').setAttribute('aria-pressed', String(selecting));
    const bar = q('mw-selection-bar');
    bar.hidden = !selecting;
    if (selecting) {
      const count = state.selectedPaths.size;
      const none = count === 0;
      q('mw-selection-count').textContent = '已选 ' + count + ' 项';
      q('mw-sel-all').textContent = count && count === state.filteredItems.length ? '取消全选' : '全选';
      q('mw-sel-copy').disabled = none;
      q('mw-sel-cut').disabled = none;
      q('mw-sel-copy-path').disabled = none;
      q('mw-sel-delete').disabled = none;
      const dlBtn = q('mw-sel-download');
      const allRemote = !none && api.featuresAvailable() && typeof androidFeatures !== 'undefined' && [...state.selectedPaths].every(p => androidFeatures.isDownloadableRemote(p));
      dlBtn.hidden = !allRemote;
    }
    for (const [path, tile] of state.rendered) {
      const sel = state.selectedPaths.has(path);
      tile.classList.toggle('is-selected', sel);
      tile.setAttribute('aria-selected', String(sel));
    }
  }

  function syncControlsUI() {
    if (!overlay) return;
    q('mw-title').textContent = state.rootLabel || app.folderDisplayName(state.rootPath);
    q('mw-title').title = state.rootPath;

    for (const btn of overlay.querySelectorAll('[data-mw-type]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.mwType === state.mediaType));
    }
    q('mw-sort').value = state.sort;
    q('mw-reshuffle').hidden = state.sort !== 'shuffle';
    q('mw-density').value = state.density;
    q('mw-captions-btn').setAttribute('aria-pressed', String(state.showCaptions));
    q('mw-search-toggle').setAttribute('aria-pressed', String(state.searchOpen || !!state.query));
    q('mw-search-row').hidden = !state.searchOpen;
    if (q('mw-search').value !== state.query) q('mw-search').value = state.query;

    q('mw-auto-toggle').setAttribute('aria-pressed', String(state.autoBarOpen || state.autoRunning));
    q('mw-auto-bar').hidden = !state.autoBarOpen;
    q('mw-auto-run').setAttribute('aria-pressed', String(state.autoRunning));
    q('mw-auto-run').textContent = state.autoRunning ? '暂停滚动' : '开始滚动';
    q('mw-auto-speed').value = state.autoSpeed.toFixed(1);
    q('mw-auto-speed-label').textContent = state.autoSpeed.toFixed(1) + '×';

    const scanBar = q('mw-scan-bar');
    scanBar.hidden = !state.scanning;
    if (state.scanning) {
      q('mw-scan-text').textContent = '正在扫描子文件夹… 已扫 ' + state.scannedDirs + ' 个 · 发现 ' + state.allItems.length + ' 项';
    }

    const total = state.allItems.length;
    const shown = state.filteredItems.length;
    const folderSet = new Set(state.allItems.map(item => item.relDir));
    let statsText;
    if (state.scanning && total === 0) {
      statsText = '正在扫描子文件夹…';
    } else if (shown === total) {
      statsText = total + ' 项媒体 · ' + Math.max(1, folderSet.size) + ' 个文件夹';
    } else {
      statsText = '显示 ' + shown + ' / ' + total + ' 项';
    }
    if (state.truncated) statsText += ' · 已达上限';
    else if (state.scanStopped) statsText += ' · 已手动停止';
    q('mw-stats').textContent = statsText;
    syncSelectionUI();
  }

  function populateFolderFilter() {
    const select = q('mw-folder');
    if (!select) return;
    const dirs = new Set();
    let hasRoot = false;
    for (const item of state.allItems) {
      if (item.relDir) dirs.add(item.relDir);
      else hasRoot = true;
    }
    const sorted = [...dirs].sort((a, b) => L.naturalCompare(a.toLowerCase(), b.toLowerCase()));
    select.replaceChildren(new Option('全部子文件夹', ''));
    if (hasRoot && sorted.length > 0) {
      select.append(new Option('仅当前文件夹', '__root__'));
    }
    for (const dir of sorted) {
      select.append(new Option(dir, dir));
    }
    select.hidden = sorted.length === 0;
    if (state.folderFilter && [...select.options].some(o => o.value === state.folderFilter)) {
      select.value = state.folderFilter;
    } else {
      state.folderFilter = '';
      select.value = '';
    }
  }

  function setStatus(kind, titleText, detailText = '', retryFn = null) {
    const status = q('mw-status');
    if (!status) return;
    if (!kind) {
      status.hidden = true;
      status.replaceChildren();
      return;
    }
    status.hidden = false;
    status.replaceChildren();
    if (kind === 'loading') {
      status.append(ui.el('div', 'spinner'));
    }
    status.append(ui.el('strong', '', titleText));
    if (detailText) status.append(ui.el('span', '', detailText));
    if (retryFn) {
      const btn = ui.el('button', '', '重试');
      btn.type = 'button';
      RHFilesUI.listen(btn, 'click', retryFn, undefined, 'android.waterfall.retry');
      status.append(btn);
    }
  }

  function clearRenderedTiles() {
    for (const tile of state.rendered.values()) {
      tile.dataset.disposed = '1';
      tile.querySelector('img')?.removeAttribute('src');
      tile.remove();
    }
    state.rendered.clear();
  }

  function scheduleAspectRelayout() {
    if (relayoutTimer || !state.open) return;
    relayoutTimer = setTimeout(() => {
      relayoutTimer = null;
      if (!state.open) return;
      rebuildLayout({ preserveScroll: true, keepNodes: true });
    }, 90);
  }

  function rebuildLayout({ preserveScroll = false, keepNodes = true } = {}) {
    const viewport = q('mw-viewport');
    const track = q('mw-track');
    if (!viewport || !track) return;

    const anchor = preserveScroll && state.layout && state.layout.cells.length
      ? L.anchorAtScroll(state.layout, viewport.scrollTop)
      : null;

    if (!keepNodes) clearRenderedTiles();

    const width = viewport.clientWidth || overlay?.clientWidth || window.innerWidth;
    state.layout = L.computeMasonryLayout(state.filteredItems, width, {
      density: state.density,
      gap: 6,
      captionHeight: state.showCaptions ? CAPTION_HEIGHT : 0,
    });
    track.style.height = state.layout.totalHeight + 'px';

    if (anchor && state.layout.cells.length) {
      const nextTop = L.scrollForAnchor(state.layout, anchor.index, anchor.offset);
      if (Math.abs(viewport.scrollTop - nextTop) > 1) {
        viewport.scrollTop = nextTop;
      }
    } else if (!preserveScroll) {
      viewport.scrollTop = 0;
    }

    if (!state.filteredItems.length) {
      clearRenderedTiles();
      if (state.scanning) {
        setStatus('loading', '正在扫描媒体文件…', '包含当前文件夹及子文件夹中的图片与视频');
      } else if (state.allItems.length === 0) {
        setStatus('empty', '未找到图片或视频', state.failedDirs ? '部分子文件夹无权限或读取失败（' + state.failedDirs + ' 个）' : '当前文件夹及子文件夹中没有可预览的图片或视频');
      } else {
        setStatus('empty', '没有符合筛选条件的媒体', '可切换类型、清空搜索关键词或选择全部子文件夹');
      }
      return;
    }

    setStatus(null);
    renderVisibleTiles();
  }

  function applyCellGeometry(tile, cell) {
    tile.style.transform = `translate3d(${cell.x}px, ${cell.y}px, 0)`;
    tile.style.width = cell.w + 'px';
    tile.style.height = cell.h + 'px';
    const media = tile.firstElementChild;
    if (media) media.style.height = cell.mediaHeight + 'px';
  }

  function buildTile(cell) {
    const item = cell.item;
    const tile = ui.el('div', 'mw-tile');
    tile.dataset.path = item.path;
    tile.dataset.kind = item.kind;
    tile.setAttribute('role', 'button');
    tile.setAttribute('tabindex', '0');
    tile.setAttribute('aria-label', item.name + (item.relDir ? ' · ' + item.relDir : ''));
    const selected = state.selectedPaths.has(item.path);
    tile.classList.toggle('is-selected', selected);
    tile.setAttribute('aria-selected', String(selected));

    const media = ui.el('div', 'mw-tile-media');
    const img = document.createElement('img');
    img.crossOrigin = 'anonymous';
    img.className = 'mw-tile-img';
    img.alt = item.name;
    img.decoding = 'async';
    img.draggable = false;

    const placeholder = ui.el('div', 'mw-tile-placeholder');
    placeholder.innerHTML = ui.icon(item.kind === 'video' ? 'video' : 'image');
    media.append(img, placeholder);

    if (item.kind === 'video') {
      media.append(ui.el('span', 'mw-tile-badge', '▶ 视频'));
    }

    const moreBtn = ui.el('button', 'mw-tile-more');
    moreBtn.type = 'button';
    moreBtn.setAttribute('aria-label', item.name + ' 的更多操作');
    moreBtn.innerHTML = ui.icon('more');
    RHFilesUI.listen(moreBtn, 'pointerdown', event => event.stopPropagation(), undefined, 'android.waterfall.tile.more.down');
    RHFilesUI.listen(moreBtn, 'click', event => {
      event.stopPropagation();
      openItemMenu(item);
    }, undefined, 'android.waterfall.tile.more');
    media.append(moreBtn);

    const check = ui.el('div', 'mw-tile-check');
    check.setAttribute('aria-hidden', 'true');
    media.append(check);

    tile.append(media);

    if (state.showCaptions) {
      const cap = ui.el('div', 'mw-tile-caption');
      cap.append(ui.el('div', 'mw-tile-name', item.name));
      const subParts = [];
      if (item.relDir) subParts.push(item.relDir);
      if (item.size) subParts.push(fmt.size(item.size));
      cap.append(ui.el('div', 'mw-tile-sub', subParts.join(' · ') || (item.kind === 'video' ? '视频' : '图片')));
      tile.append(cap);
    }

    applyCellGeometry(tile, cell);

    // Tap & long-press handling
    let pressTimer = null;
    let longPressed = false;
    let startX = 0;
    let startY = 0;
    let moved = false;

    RHFilesUI.listen(tile, 'pointerdown', event => {
      if (event.button !== 0 && event.pointerType === 'mouse') return;
      longPressed = false;
      moved = false;
      startX = event.clientX;
      startY = event.clientY;
      clearTimeout(pressTimer);
      pressTimer = setTimeout(() => {
        pressTimer = null;
        if (moved || !tile.isConnected) return;
        longPressed = true;
        state.selectMode = true;
        toggleSelected(item.path);
        try { navigator.vibrate?.(12); } catch {}
      }, 420);
    }, { passive: true }, 'android.waterfall.tile.down');

    RHFilesUI.listen(tile, 'pointermove', event => {
      if (Math.hypot(event.clientX - startX, event.clientY - startY) > 10) {
        moved = true;
        clearTimeout(pressTimer);
        pressTimer = null;
      }
    }, { passive: true }, 'android.waterfall.tile.move');

    const cancelPress = () => {
      clearTimeout(pressTimer);
      pressTimer = null;
    };
    RHFilesUI.listen(tile, 'pointerup', cancelPress, { passive: true }, 'android.waterfall.tile.up');
    RHFilesUI.listen(tile, 'pointercancel', cancelPress, { passive: true }, 'android.waterfall.tile.cancel');

    RHFilesUI.listen(tile, 'click', () => {
      if (longPressed) {
        longPressed = false;
        return;
      }
      if (state.selectMode || state.selectedPaths.size > 0) {
        toggleSelected(item.path);
      } else {
        openItem(item);
      }
    }, undefined, 'android.waterfall.tile.click');

    RHFilesUI.listen(tile, 'keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        openItem(item);
      } else if (event.key === ' ') {
        event.preventDefault();
        toggleSelected(item.path);
      }
    }, undefined, 'android.waterfall.tile.keydown');

    img.onload = () => {
      img.classList.add('is-loaded');
      const nw = img.naturalWidth || 0;
      const nh = img.naturalHeight || 0;
      if (nw > 0 && nh > 0 && (item.width !== nw || item.height !== nh)) {
        item.width = nw;
        item.height = nh;
        scheduleAspectRelayout();
      }
    };
    img.onerror = () => {
      img.classList.remove('is-loaded');
    };

    thumbLoader.request(item, url => {
      if (tile.dataset.disposed === '1' || !state.open || !url) return;
      if (img.src !== url) img.src = url;
    }, () => tile.dataset.disposed !== '1' && state.open);

    return tile;
  }

  function renderVisibleTiles() {
    const viewport = q('mw-viewport');
    const track = q('mw-track');
    if (!viewport || !track || !state.layout || !state.layout.cells.length) return;

    const [from, to] = L.visibleWindowRange(state.layout, viewport.scrollTop, viewport.clientHeight || window.innerHeight, 360);
    const keepPaths = new Set();
    for (let i = from; i < to; i++) {
      const cell = state.layout.cells[i];
      if (cell) keepPaths.add(cell.item.path);
    }

    for (const [path, tile] of state.rendered) {
      if (!keepPaths.has(path)) {
        tile.dataset.disposed = '1';
        tile.querySelector('img')?.removeAttribute('src');
        tile.remove();
        state.rendered.delete(path);
      }
    }

    const fragment = document.createDocumentFragment();
    for (let i = from; i < to; i++) {
      const cell = state.layout.cells[i];
      if (!cell) continue;
      const existing = state.rendered.get(cell.item.path);
      if (existing) {
        applyCellGeometry(existing, cell);
      } else {
        const tile = buildTile(cell);
        state.rendered.set(cell.item.path, tile);
        fragment.append(tile);
      }
    }
    if (fragment.childNodes.length) track.append(fragment);
    thumbLoader.prune();
  }

  function applyFilterAndSort({ preserveScroll = false } = {}) {
    state.filteredItems = L.filterAndSortItems(state.allItems, {
      mediaType: state.mediaType,
      folder: state.folderFilter,
      query: state.query,
      sort: state.sort,
      seed: state.shuffleSeed,
    });
    syncControlsUI();
    rebuildLayout({ preserveScroll, keepNodes: true });
  }

  function openItem(item) {
    stopAutoScroll();
    const peers = state.filteredItems.filter(candidate => candidate.kind === item.kind);
    app.openMedia(item, peers.length ? peers : [item]);
  }

  function locateItemFolder(item) {
    const targetDir = item.parentPath || fmt.parentOf(item.path);
    close();
    if (targetDir) {
      app.go(app.folderRoute(targetDir)).catch(app.error);
    }
  }

  function openItemMenu(item) {
    stopAutoScroll();
    const remoteDownloads = api.featuresAvailable() && typeof androidFeatures !== 'undefined'
      ? androidFeatures.remoteDownloadActions([item.path])
      : [];
    const actions = [
      app.action('打开 / 预览', 'open', () => openItem(item)),
      app.action('定位到所在文件夹', 'folder', () => locateItemFolder(item)),
      app.action(state.selectedPaths.has(item.path) ? '取消选择' : '选择此项', 'check', () => toggleSelected(item.path)),
      ...remoteDownloads,
      app.action('复制', 'copy', () => {
        app.setClipboard('copy', [item.path]);
        close();
        ui.toast('已复制 ' + item.name + '，打开目标文件夹后点击粘贴');
      }),
      app.action('移动', 'cut', () => {
        app.setClipboard('cut', [item.path]);
        close();
        ui.toast('已标记待移动 ' + item.name + '，打开目标文件夹后点击粘贴');
      }),
      app.action('复制路径', 'copy', async () => {
        await ui.copyText(app.copyablePath(item.path));
        ui.toast('路径已复制');
      }),
      app.action('删除', 'trash', () => deletePaths([item.path]), true),
    ];
    const note = (item.relDir ? '子文件夹：' + item.relDir + '\n' : '')
      + '位置：' + app.pathLabel(item.path)
      + (item.size ? '\n大小：' + fmt.size(item.size) : '')
      + (item.modifiedMs ? '\n修改时间：' + fmt.date(item.modifiedMs) : '');
    ui.openSheet(item.name, actions, note);
  }

  async function startScan(rootPath) {
    const token = ++scanToken;
    stopAutoScroll();
    clearTimeout(relayoutTimer);
    relayoutTimer = null;
    thumbLoader.clear();
    clearRenderedTiles();

    state.scanning = true;
    state.scanStopped = false;
    state.scannedDirs = 0;
    state.failedDirs = 0;
    state.truncated = false;
    state.allItems = [];
    state.filteredItems = [];
    state.selectedPaths.clear();
    state.selectMode = false;
    state.folderFilter = '';

    populateFolderFilter();
    syncControlsUI();
    setStatus('loading', '正在扫描媒体文件…', '正在读取当前文件夹及子文件夹中的图片与视频');

    const showHidden = !!app.state.hidden;
    const queue = [{ path: rootPath, relDir: '', depth: 0 }];
    const visited = new Set([normalizeDirKey(rootPath)]);
    const concurrency = String(rootPath).startsWith('remote://') ? 2 : 3;
    let cursor = 0;
    let rootFailedError = null;
    let lastFlushAt = 0;
    let dirty = false;

    const flush = (force = false) => {
      if (token !== scanToken || !state.open) return;
      const now = performance.now();
      if (!force && !dirty) return;
      if (!force && lastFlushAt && now - lastFlushAt < 220) return;
      dirty = false;
      lastFlushAt = now;
      populateFolderFilter();
      applyFilterAndSort({ preserveScroll: state.filteredItems.length > 0 });
    };

    async function worker() {
      while (token === scanToken && state.open && !state.scanStopped) {
        if (cursor >= queue.length) break;
        const node = queue[cursor++];
        try {
          const listing = await api.listDir({ path: node.path, showHidden });
          if (token !== scanToken || !state.open || state.scanStopped) return;
          state.scannedDirs++;
          const entries = Array.isArray(listing?.entries) ? listing.entries : [];
          for (const entry of entries) {
            if (!entry || !entry.path) continue;
            if (!showHidden && (entry.hidden || String(entry.name || '').startsWith('.'))) continue;
            if (entry.isDir) {
              if (node.depth + 1 > MAX_DEPTH || visited.size >= MAX_DIRS) {
                state.truncated = true;
                continue;
              }
              const key = normalizeDirKey(entry.path);
              if (visited.has(key)) continue;
              visited.add(key);
              const nextRel = node.relDir ? node.relDir + '/' + entry.name : entry.name;
              queue.push({ path: entry.path, relDir: nextRel, depth: node.depth + 1 });
            } else {
              const kind = inferKind(entry);
              if (kind !== 'image' && kind !== 'video') continue;
              if (state.allItems.length >= MAX_ITEMS) {
                state.truncated = true;
                continue;
              }
              const modMs = Number(entry.modifiedMs) || 0;
              state.allItems.push({
                path: entry.path,
                name: entry.name || fmt.baseName(entry.path),
                kind,
                isDir: false,
                size: Number(entry.size) || 0,
                modifiedMs: modMs,
                modifiedTs: modMs,
                createdTs: modMs,
                parentPath: entry.parentPath || node.path,
                relDir: node.relDir,
                revision: entry.revision,
                width: 0,
                height: 0,
              });
              dirty = true;
            }
          }
          flush(state.filteredItems.length === 0 && dirty);
          if (state.scanning && !dirty) syncControlsUI();
        } catch (err) {
          if (token !== scanToken || !state.open) return;
          if (node.depth === 0) {
            rootFailedError = err;
            return;
          }
          state.failedDirs++;
        }
      }
    }

    // Spawn worker pool; loop until queue is drained because workers push nested folders dynamically.
    while (token === scanToken && state.open && !state.scanStopped && cursor < queue.length && !rootFailedError) {
      const batch = Math.min(concurrency, queue.length - cursor);
      const tasks = [];
      for (let i = 0; i < batch; i++) tasks.push(worker());
      await Promise.all(tasks);
    }

    if (token !== scanToken || !state.open) return;
    state.scanning = false;
    if (rootFailedError) {
      syncControlsUI();
      setStatus('error', '无法读取此文件夹', String(rootFailedError?.message || rootFailedError), () => startScan(rootPath));
      return;
    }
    flush(true);
    syncControlsUI();
  }

  function open(rootPath, options = {}) {
    if (!rootPath) {
      ui.toast('请先打开一个文件夹');
      return stateSnapshot();
    }
    ensureOverlay();
    loadPrefs();
    state.open = true;
    state.rootPath = rootPath;
    state.rootLabel = options.label || app.folderDisplayName(rootPath);
    state.mediaType = options.mediaType || 'all';
    state.folderFilter = '';
    state.query = '';
    state.searchOpen = false;
    state.autoBarOpen = false;
    state.sort = options.sort || 'modifiedDesc';
    if (state.sort === 'shuffle') {
      state.shuffleSeed = (Date.now() ^ Math.floor(Math.random() * 1e9)) >>> 0 || 1;
    }
    overlay.hidden = false;
    startScan(rootPath);
    return stateSnapshot();
  }

  function close() {
    if (!state.open) return false;
    scanToken++;
    stopAutoScroll();
    clearTimeout(relayoutTimer);
    relayoutTimer = null;
    clearTimeout(searchTimer);
    searchTimer = null;
    if (scrollRaf) {
      cancelAnimationFrame(scrollRaf);
      scrollRaf = 0;
    }
    state.open = false;
    state.scanning = false;
    state.selectMode = false;
    state.selectedPaths.clear();
    clearRenderedTiles();
    thumbLoader.clear();
    if (overlay) overlay.hidden = true;
    return true;
  }

  function back() {
    if (!state.open) return false;
    if (state.selectMode || state.selectedPaths.size > 0) {
      clearSelection();
      return true;
    }
    if (state.searchOpen || state.query) {
      state.searchOpen = false;
      if (state.query) {
        state.query = '';
        applyFilterAndSort({ preserveScroll: false });
      } else {
        syncControlsUI();
      }
      return true;
    }
    return close();
  }

  function stateSnapshot() {
    return {
      open: state.open,
      rootPath: state.rootPath,
      rootLabel: state.rootLabel,
      scanning: state.scanning,
      scannedDirs: state.scannedDirs,
      failedDirs: state.failedDirs,
      truncated: state.truncated,
      total: state.allItems.length,
      shown: state.filteredItems.length,
      mediaType: state.mediaType,
      folderFilter: state.folderFilter,
      query: state.query,
      sort: state.sort,
      density: state.density,
      showCaptions: state.showCaptions,
      autoRunning: state.autoRunning,
      autoSpeed: state.autoSpeed,
      selectMode: state.selectMode,
      selectedCount: state.selectedPaths.size,
      columns: state.layout?.columns || 0,
    };
  }

  function init(context) {
    app = context;
    loadPrefs();
  }

  return {
    init,
    open,
    close,
    back,
    removePaths: removePathsFromState,
    isOpen: () => state.open,
    state: stateSnapshot,
  };
})();
