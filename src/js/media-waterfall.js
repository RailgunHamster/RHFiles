// media-waterfall.js — Recursive folder image & video waterfall preview mode (RHVideo-inspired)
(() => {
  'use strict';

  const L = window.RHFilesMediaWaterfallLayout;
  const PREFS_KEY = 'rhfiles-media-waterfall-prefs';
  const MAX_CONCURRENT_THUMBS = 6;
  const MAX_THUMB_CACHE = 4000;
  const SMALL_IMAGE_THRESHOLD = 256 * 1024;
  const SMALL_IMAGE_MAX_DIM = 640;
  const OVERSCAN_PX = 480;
  const SCROLL_THUMB_SETTLE_MS = 55;
  const DIRECT_IMAGE_EXTS = new Set(['svg', 'gif']);

  const state = {
    open: false,
    rootPath: '',
    scanToken: 0,
    scanning: false,
    truncated: false,
    error: '',
    allItems: [],
    filteredItems: [],
    layout: null,
    rendered: new Map(),
    from: 0,
    to: 0,
    mediaType: 'all',
    query: '',
    folderFilter: '',
    sort: 'modifiedDesc',
    density: 'standard',
    showCaptions: false,
    autoSpeed: 2,
    shuffleSeed: 1,
    selectMode: false,
    selectedPaths: new Set(),
    lastSelectedIndex: -1,
    autoScroll: { running: false, raf: 0, lastTs: 0 },
    lightboxIndex: -1,
    zoom: 1,
    panX: 0,
    panY: 0,
    lbPointer: null,
    hoverTimer: 0,
    hoverTile: null,
    hoverPoint: { x: 0, y: 0 },
    floatingVideo: null,
  };

  let overlayEl = null;
  let viewportEl = null;
  let trackEl = null;
  let floatingPanelEl = null;
  let cachedViewportHeight = 0;
  let renderRaf = 0;
  let scrollSettleTimer = 0;
  let isScrollingFast = false;
  let searchTimer = 0;
  let resizeTimer = 0;
  let activeThumbJobs = 0;
  const thumbQueue = [];
  const thumbInFlight = new Map();
  const thumbUrlCache = new Map();
  let videoFallbackTpl = null;
  let imageFallbackTpl = null;

  function cloneFallbackIcon(isVideo) {
    if (isVideo) {
      if (!videoFallbackTpl) {
        const wrap = document.createElement('div');
        wrap.className = 'mw-tile-fallback';
        wrap.innerHTML = '<svg viewBox="0 0 24 24" fill="none"><rect x="3" y="5" width="18" height="14" rx="3" stroke="currentColor" stroke-width="1.5"/><path d="m10 9 5 3-5 3z" fill="currentColor"/></svg>';
        videoFallbackTpl = wrap;
      }
      return videoFallbackTpl.cloneNode(true);
    }
    if (!imageFallbackTpl) {
      const wrap = document.createElement('div');
      wrap.className = 'mw-tile-fallback';
      wrap.innerHTML = '<svg viewBox="0 0 24 24" fill="none"><rect x="3" y="3" width="18" height="18" rx="3" stroke="currentColor" stroke-width="1.5"/><circle cx="8.5" cy="8.5" r="1.5" fill="currentColor"/><path d="m3 17 5-5 4 4 4-6 5 7" stroke="currentColor" stroke-width="1.4"/></svg>';
      imageFallbackTpl = wrap;
    }
    return imageFallbackTpl.cloneNode(true);
  }

  function loadPrefs() {
    try {
      const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
      if (saved && typeof saved === 'object') {
        if (Object.hasOwn(L.DENSITY_PRESETS, saved.density)) state.density = saved.density;
        if (['modifiedDesc', 'modifiedAsc', 'createdDesc', 'nameAsc', 'folderAsc', 'sizeDesc', 'shuffle'].includes(saved.sort)) {
          state.sort = saved.sort;
        }
        if (typeof saved.showCaptions === 'boolean') state.showCaptions = saved.showCaptions;
        if (Number.isFinite(saved.autoSpeed) && saved.autoSpeed >= 0.5 && saved.autoSpeed <= 10) {
          state.autoSpeed = saved.autoSpeed;
        }
      }
    } catch {}
  }

  function savePrefs() {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({
        density: state.density,
        sort: state.sort,
        showCaptions: state.showCaptions,
        autoSpeed: state.autoSpeed,
      }));
    } catch {}
  }

  const devicePath=path=>window.RHFilesDevicePaths?.is(path)===true;
  const prettyPath=path=>devicePath(path)?deviceBrowser.display(path):path;
  function canScanFolder(path) {
    const raw = String(path || '').trim();
    if (!raw) return false;
    if(devicePath(raw)){
      try{return RHFilesDevicePaths.parse(raw).parts.length>0;}catch{return false;}
    }
    const lower = raw.toLowerCase();
    return !['home://', 'recycle://', 'ftp://', 'remote://', 'rhfiles-device://'].some(p => lower.startsWith(p));
  }

  function folderDisplayName(path) {
    const text = typeof displayPath === 'function' ? displayPath(path) : String(path || '');
    const parts = text.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean);
    return parts.at(-1) || text;
  }

  function getOverlayEl(id) {
    return overlayEl?.querySelector('#' + id) || null;
  }

  function ensureOverlay() {
    if (overlayEl) return overlayEl;
    loadPrefs();

    const el = document.createElement('div');
    el.id = 'media-waterfall-overlay';
    el.className = 'overlay media-waterfall-overlay';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', t('waterfall.title'));

    el.innerHTML = `
      <header class="mw-topbar">
        <div class="mw-title-group">
          <span class="mw-title" id="mw-title"></span>
          <span class="mw-stats" id="mw-stats"></span>
        </div>
        <div class="mw-segmented" role="group" aria-label="${esc(t('waterfall.filterType'))}">
          <button type="button" class="mw-seg-btn" id="mw-type-all" data-mw-type="all" aria-pressed="true">${esc(t('waterfall.all'))}</button>
          <button type="button" class="mw-seg-btn" id="mw-type-image" data-mw-type="image" aria-pressed="false">${esc(t('waterfall.images'))}</button>
          <button type="button" class="mw-seg-btn" id="mw-type-video" data-mw-type="video" aria-pressed="false">${esc(t('waterfall.videos'))}</button>
        </div>
        <label class="mw-search-wrap">
          <svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="7" cy="7" r="4.5" stroke="currentColor" stroke-width="1.3"/><path d="m10.5 10.5 3.5 3.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
          <input type="search" id="mw-search" class="mw-search-input" placeholder="${esc(t('waterfall.searchPlaceholder'))}" autocomplete="off" spellcheck="false" />
        </label>
        <select id="mw-folder" class="mw-select" aria-label="${esc(t('waterfall.filterFolder'))}" hidden>
          <option value="">${esc(t('waterfall.allFolders'))}</option>
        </select>
        <select id="mw-sort" class="mw-select" aria-label="${esc(t('waterfall.sortLabel'))}">
          <option value="modifiedDesc">${esc(t('waterfall.sortModifiedDesc'))}</option>
          <option value="modifiedAsc">${esc(t('waterfall.sortModifiedAsc'))}</option>
          <option value="createdDesc">${esc(t('waterfall.sortCreatedDesc'))}</option>
          <option value="nameAsc">${esc(t('waterfall.sortNameAsc'))}</option>
          <option value="folderAsc">${esc(t('waterfall.sortFolderAsc'))}</option>
          <option value="sizeDesc">${esc(t('waterfall.sortSizeDesc'))}</option>
          <option value="shuffle">${esc(t('waterfall.sortShuffle'))}</option>
        </select>
        <button type="button" class="mw-btn" id="mw-shuffle-btn">${esc(t('waterfall.shuffle'))}</button>
        <select id="mw-density" class="mw-select" aria-label="${esc(t('waterfall.densityLabel'))}">
          <option value="large">${esc(t('waterfall.densityLarge'))}</option>
          <option value="roomy">${esc(t('waterfall.densityRoomy'))}</option>
          <option value="standard">${esc(t('waterfall.densityStandard'))}</option>
          <option value="dense">${esc(t('waterfall.densityDense'))}</option>
        </select>
        <button type="button" class="mw-btn" id="mw-captions-btn" aria-pressed="false">${esc(t('waterfall.captions'))}</button>
        <button type="button" class="mw-btn" id="mw-auto-btn" aria-pressed="false">${esc(t('waterfall.autoScrollStart'))}</button>
        <label class="mw-speed-wrap">
          <input type="range" id="mw-auto-speed" min="0.5" max="10" step="0.5" value="2" aria-label="${esc(t('waterfall.autoScrollSpeed'))}" />
          <span id="mw-auto-speed-label">x2.0</span>
        </label>
        <button type="button" class="mw-btn" id="mw-select-btn" aria-pressed="false">${esc(t('waterfall.select'))}</button>
        <button type="button" class="mw-btn" id="mw-refresh-btn">${esc(t('waterfall.refresh'))}</button>
        <button type="button" class="mw-btn mw-btn-close" id="mw-close-btn">${esc(t('waterfall.exit'))}</button>
      </header>
      <div class="mw-selection-bar" id="mw-selection-bar" hidden>
        <span id="mw-selection-count"></span>
        <button type="button" class="mw-btn" id="mw-sel-all-btn">${esc(t('ctx.selectAll'))}</button>
        <button type="button" class="mw-btn" id="mw-sel-clear-btn">${esc(t('waterfall.clearSelection'))}</button>
        <button type="button" class="mw-btn" id="mw-sel-copy-btn" disabled>${esc(t('ctx.copy'))}</button>
        <button type="button" class="mw-btn" id="mw-sel-copy-path-btn" disabled>${esc(t('ctx.copyPath'))}</button>
        <button type="button" class="mw-btn mw-btn-danger" id="mw-sel-delete-btn" disabled>${esc(t('ctx.delete'))}</button>
      </div>
      <div class="mw-viewport" id="mw-viewport" tabindex="0">
        <div class="mw-track" id="mw-track"></div>
        <div class="mw-status" id="mw-status" hidden></div>
      </div>
      <aside class="mw-floating-player" id="mw-floating-player" hidden aria-hidden="true">
        <div class="mw-floating-head" id="mw-floating-title"></div>
        <div id="mw-floating-media"></div>
      </aside>
      <section class="mw-lightbox" id="mw-lightbox" hidden role="dialog" aria-modal="true" aria-labelledby="mw-lb-title">
        <header class="mw-lb-bar">
          <div class="mw-lb-title-wrap">
            <strong class="mw-lb-title" id="mw-lb-title"></strong>
            <span class="mw-lb-folder" id="mw-lb-folder" hidden></span>
          </div>
          <span class="mw-lb-counter" id="mw-lb-counter"></span>
          <button type="button" class="mw-btn" id="mw-lb-zoom-out" title="${esc(t('waterfall.zoomOut'))}">−</button>
          <button type="button" class="mw-btn" id="mw-lb-zoom-fit">${esc(t('waterfall.zoomFit'))}</button>
          <button type="button" class="mw-btn" id="mw-lb-zoom-in" title="${esc(t('waterfall.zoomIn'))}">+</button>
          <button type="button" class="mw-btn" id="mw-lb-locate">${esc(t('waterfall.locateFolder'))}</button>
          <button type="button" class="mw-btn" id="mw-lb-viewer">${esc(t('waterfall.builtInViewer'))}</button>
          <button type="button" class="mw-btn" id="mw-lb-system">${esc(t('waterfall.systemApp'))}</button>
          <button type="button" class="mw-btn" id="mw-lb-copy-path">${esc(t('ctx.copyPath'))}</button>
          <button type="button" class="mw-btn mw-btn-danger" id="mw-lb-delete">${esc(t('ctx.delete'))}</button>
          <button type="button" class="mw-btn" id="mw-lb-close" aria-label="${esc(t('waterfall.closeLightbox'))}">×</button>
        </header>
        <div class="mw-lb-stage" id="mw-lb-stage" tabindex="0">
          <button type="button" class="mw-lb-nav mw-lb-prev" id="mw-lb-prev" aria-label="${esc(t('waterfall.previous'))}">‹</button>
          <div id="mw-lb-media-host" style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;overflow:hidden;"></div>
          <div class="mw-lb-video-error" id="mw-lb-video-error" hidden>
            <strong id="mw-lb-video-error-text">${esc(t('waterfall.videoCodecUnsupported'))}</strong>
            <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;">
              <button type="button" class="mw-btn" id="mw-lb-error-viewer">${esc(t('waterfall.builtInViewer'))}</button>
              <button type="button" class="mw-btn" id="mw-lb-error-system">${esc(t('waterfall.systemApp'))}</button>
            </div>
          </div>
          <button type="button" class="mw-lb-nav mw-lb-next" id="mw-lb-next" aria-label="${esc(t('waterfall.next'))}">›</button>
        </div>
        <footer class="mw-lb-footer">
          <span class="mw-lb-path" id="mw-lb-path"></span>
          <span class="mw-lb-meta" id="mw-lb-meta"></span>
        </footer>
      </section>
    `;

    document.body.appendChild(el);
    overlayEl = el;
    viewportEl = el.querySelector('#mw-viewport');
    trackEl = el.querySelector('#mw-track');
    floatingPanelEl = el.querySelector('#mw-floating-player');
    bindEvents();
    return el;
  }

  function bindEvents() {
    const listen = (node, type, fn, opts, site) =>
      RHFilesUI.listen(node, type, fn, opts, 'src.js.mediaWaterfall.' + site);

    for (const btn of overlayEl.querySelectorAll('[data-mw-type]')) {
      listen(btn, 'click', () => {
        setMediaType(btn.dataset.mwType);
      }, undefined, 'typeFilter');
    }

    const searchInput = getOverlayEl('mw-search');
    listen(searchInput, 'input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.query = searchInput.value || '';
        refilterAndRender(true);
      }, 120);
    }, undefined, 'searchInput');

    listen(getOverlayEl('mw-folder'), 'change', e => {
      state.folderFilter = e.target.value || '';
      refilterAndRender(true);
    }, undefined, 'folderChange');

    listen(getOverlayEl('mw-sort'), 'change', e => {
      state.sort = e.target.value;
      if (state.sort === 'shuffle' && !state.shuffleSeed) {
        state.shuffleSeed = (Date.now() ^ (Math.random() * 0xffffffff)) >>> 0 || 1;
      }
      savePrefs();
      refilterAndRender(true);
    }, undefined, 'sortChange');

    listen(getOverlayEl('mw-shuffle-btn'), 'click', () => {
      state.shuffleSeed = ((Math.random() * 0xffffffff) >>> 0) || 1;
      state.sort = 'shuffle';
      getOverlayEl('mw-sort').value = 'shuffle';
      savePrefs();
      refilterAndRender(true);
    }, undefined, 'shuffleClick');

    listen(getOverlayEl('mw-density'), 'change', e => {
      setDensity(e.target.value);
    }, undefined, 'densityChange');

    listen(getOverlayEl('mw-captions-btn'), 'click', () => {
      state.showCaptions = !state.showCaptions;
      savePrefs();
      syncControlsUI();
      relayoutPreservingAnchor();
    }, undefined, 'captionsToggle');

    listen(getOverlayEl('mw-auto-btn'), 'click', () => {
      toggleAutoScroll();
    }, undefined, 'autoScrollToggle');

    const speedSlider = getOverlayEl('mw-auto-speed');
    listen(speedSlider, 'input', () => {
      const val = parseFloat(speedSlider.value);
      if (Number.isFinite(val)) {
        state.autoSpeed = Math.min(10, Math.max(0.5, val));
        getOverlayEl('mw-auto-speed-label').textContent = 'x' + state.autoSpeed.toFixed(1);
        savePrefs();
      }
    }, undefined, 'autoSpeedInput');

    listen(getOverlayEl('mw-select-btn'), 'click', () => {
      toggleSelectMode();
    }, undefined, 'selectModeToggle');

    listen(getOverlayEl('mw-refresh-btn'), 'click', () => {
      if (state.rootPath) void scanFolder(state.rootPath);
    }, undefined, 'refreshClick');

    listen(getOverlayEl('mw-close-btn'), 'click', () => {
      closeMediaWaterfall();
    }, undefined, 'closeClick');

    listen(getOverlayEl('mw-sel-all-btn'), 'click', () => {
      selectAllFiltered();
    }, undefined, 'selectAllClick');

    listen(getOverlayEl('mw-sel-clear-btn'), 'click', () => {
      clearSelection();
    }, undefined, 'selectClearClick');

    listen(getOverlayEl('mw-sel-copy-btn'), 'click', () => {
      void copySelectedWaterfallFiles();
    }, undefined, 'selectCopyClick');

    listen(getOverlayEl('mw-sel-copy-path-btn'), 'click', () => {
      void copyPathsFromMenu([...state.selectedPaths]);
    }, undefined, 'selectCopyPathClick');

    listen(getOverlayEl('mw-sel-delete-btn'), 'click', () => {
      void deleteWaterfallPaths([...state.selectedPaths]);
    }, undefined, 'selectDeleteClick');

    const viewport = viewportEl || getOverlayEl('mw-viewport');
    const track = trackEl || getOverlayEl('mw-track');
    listen(viewport, 'scroll', () => {
      cancelHoverPreview();
      if (state.autoScroll.programmatic) return;
      if (state.autoScroll.running) {
        toggleAutoScroll(false);
      }
      isScrollingFast = true;
      clearTimeout(scrollSettleTimer);
      scrollSettleTimer = setTimeout(() => {
        scrollSettleTimer = 0;
        isScrollingFast = false;
        pumpThumbQueue();
      }, SCROLL_THUMB_SETTLE_MS);
      scheduleRenderVisibleWindow();
    }, { passive: true }, 'viewportScroll');

    listen(viewport, 'wheel', () => {
      if (state.autoScroll.running) toggleAutoScroll(false);
    }, { passive: true }, 'viewportWheel');

    listen(track, 'click', e => {
      const tile = e.target.closest('.mw-tile');
      if (!tile || !track.contains(tile)) return;
      const idx = Number(tile.dataset.mwIndex);
      if (!Number.isInteger(idx) || idx < 0) return;
      e.stopPropagation();
      handleTileClick(e, idx);
    }, undefined, 'tileClick');

    listen(track, 'keydown', e => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const tile = e.target.closest('.mw-tile');
      if (!tile || !track.contains(tile)) return;
      const idx = Number(tile.dataset.mwIndex);
      if (!Number.isInteger(idx) || idx < 0) return;
      e.preventDefault();
      e.stopPropagation();
      if (state.selectMode) toggleTileSelection(idx, e);
      else openLightbox(idx);
    }, undefined, 'tileKeydown');

    listen(track, 'contextmenu', e => {
      const tile = e.target.closest('.mw-tile');
      if (!tile || !track.contains(tile)) return;
      const idx = Number(tile.dataset.mwIndex);
      if (!Number.isInteger(idx) || idx < 0) return;
      e.preventDefault();
      e.stopPropagation();
      showTileContextMenu(e.clientX, e.clientY, idx);
    }, undefined, 'tileContextMenu');

    listen(viewport, 'pointerover', e => {
      if (e.pointerType !== 'mouse' || e.buttons || state.selectMode || state.lightboxIndex >= 0) return;
      const tile = e.target.closest('.mw-tile.is-video');
      if (!tile || tile === state.hoverTile) return;
      if (document.querySelector('.context-menu, .app-confirm-overlay')) return;
      cancelHoverPreview();
      state.hoverTile = tile;
      state.hoverPoint = { x: e.clientX, y: e.clientY };
      const idx = Number(tile.dataset.mwIndex);
      state.hoverTimer = setTimeout(() => {
        if (state.open && state.hoverTile === tile && tile.isConnected && state.lightboxIndex < 0 && !state.selectMode) {
          showFloatingVideoPreview(state.filteredItems[idx], state.hoverPoint);
        }
      }, 650);
    }, undefined, 'viewportPointerOver');

    listen(viewport, 'pointermove', e => {
      if (e.pointerType !== 'mouse' || !state.hoverTile) return;
      state.hoverPoint = { x: e.clientX, y: e.clientY };
      if (state.floatingVideo) positionFloatingPlayer(state.hoverPoint);
    }, { passive: true }, 'viewportPointerMove');

    listen(viewport, 'pointerout', e => {
      if (state.hoverTile && state.hoverTile.contains(e.target) && !state.hoverTile.contains(e.relatedTarget)) {
        cancelHoverPreview();
      }
    }, undefined, 'viewportPointerOut');

    // Lightbox events
    listen(getOverlayEl('mw-lb-close'), 'click', () => closeLightbox(), undefined, 'lbClose');
    listen(getOverlayEl('mw-lb-prev'), 'click', () => stepLightbox(-1), undefined, 'lbPrev');
    listen(getOverlayEl('mw-lb-next'), 'click', () => stepLightbox(1), undefined, 'lbNext');
    listen(getOverlayEl('mw-lb-zoom-out'), 'click', () => setLightboxZoom(state.zoom / 1.25), undefined, 'lbZoomOut');
    listen(getOverlayEl('mw-lb-zoom-in'), 'click', () => setLightboxZoom(state.zoom * 1.25), undefined, 'lbZoomIn');
    listen(getOverlayEl('mw-lb-zoom-fit'), 'click', () => resetLightboxZoom(), undefined, 'lbZoomFit');

    listen(getOverlayEl('mw-lb-locate'), 'click', () => {
      const item = state.filteredItems[state.lightboxIndex];
      if (item) void locateMediaWaterfallItem(item);
    }, undefined, 'lbLocate');

    const openBuiltIn = () => {
      const item = state.filteredItems[state.lightboxIndex];
      if (item) void openItemInBuiltInViewer(item);
    };
    const openSystem = () => {
      const item = state.filteredItems[state.lightboxIndex];
      if (item) void call('open_file', { path: item.path }).catch(err => showNotice(String(err)));
    };
    listen(getOverlayEl('mw-lb-viewer'), 'click', openBuiltIn, undefined, 'lbViewer');
    listen(getOverlayEl('mw-lb-error-viewer'), 'click', openBuiltIn, undefined, 'lbErrorViewer');
    listen(getOverlayEl('mw-lb-system'), 'click', openSystem, undefined, 'lbSystem');
    listen(getOverlayEl('mw-lb-error-system'), 'click', openSystem, undefined, 'lbErrorSystem');

    listen(getOverlayEl('mw-lb-copy-path'), 'click', () => {
      const item = state.filteredItems[state.lightboxIndex];
      if (item) void copyPathsFromMenu([item.path]);
    }, undefined, 'lbCopyPath');

    listen(getOverlayEl('mw-lb-delete'), 'click', () => {
      const item = state.filteredItems[state.lightboxIndex];
      if (item) void deleteWaterfallPaths([item.path]);
    }, undefined, 'lbDelete');

    const stage = getOverlayEl('mw-lb-stage');
    listen(stage, 'wheel', e => {
      if (state.lightboxIndex < 0) return;
      const item = state.filteredItems[state.lightboxIndex];
      if (item?.kind === 'image' && e.ctrlKey) {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
        setLightboxZoom(state.zoom * factor);
        return;
      }
      if (state.zoom <= 1.01 && Math.abs(e.deltaY || e.deltaX) > 0) {
        e.preventDefault();
        stepLightbox((e.deltaY || e.deltaX) > 0 ? 1 : -1);
      }
    }, { passive: false }, 'lbStageWheel');

    listen(stage, 'dblclick', e => {
      if (e.target.closest('button, video')) return;
      const item = state.filteredItems[state.lightboxIndex];
      if (item?.kind === 'image') {
        if (state.zoom > 1.05) resetLightboxZoom();
        else setLightboxZoom(2);
      }
    }, undefined, 'lbStageDblClick');

    let lbDragged = false;
    function isClickOutsideLightboxMedia(el, clientX, clientY) {
      if (!el || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return false;
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return false;
      if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return true;
      const naturalW = el.videoWidth || el.naturalWidth || 0;
      const naturalH = el.videoHeight || el.naturalHeight || 0;
      if (!(naturalW > 0 && naturalH > 0)) return false;
      const aspect = naturalW / naturalH;
      const boxRatio = rect.width / rect.height;
      let drawW = rect.width, drawH = rect.height;
      if (boxRatio > aspect) drawW = drawH * aspect;
      else drawH = drawW / aspect;
      const padX = (rect.width - drawW) / 2;
      const padY = (rect.height - drawH) / 2;
      const left = rect.left + padX;
      const right = left + drawW;
      const top = rect.top + padY;
      const bottom = top + drawH;
      if (el.tagName === 'VIDEO' && el.controls && clientY >= Math.max(top, rect.bottom - 52) && clientX >= rect.left && clientX <= rect.right) {
        return false;
      }
      return clientX < left || clientX > right || clientY < top || clientY > bottom;
    }

    listen(stage, 'click', e => {
      if (state.lightboxIndex < 0) return;
      if (lbDragged) {
        lbDragged = false;
        return;
      }
      const target = e.target;
      if (target.closest('button, #mw-lb-video-error')) return;
      const hitBackdrop = target === stage
        || target.id === 'mw-lb-media-host'
        || ((target.tagName === 'VIDEO' || target.tagName === 'IMG') && isClickOutsideLightboxMedia(target, e.clientX, e.clientY));
      if (!hitBackdrop) return;
      e.preventDefault();
      e.stopPropagation();
      closeLightbox();
    }, true, 'lbStageBackdropClick');

    listen(stage, 'pointerdown', e => {
      lbDragged = false;
      if (e.button !== 0 || e.target.closest('button, video')) return;
      const item = state.filteredItems[state.lightboxIndex];
      if (item?.kind !== 'image' || state.zoom <= 1.01) return;
      state.lbPointer = { id: e.pointerId, startX: e.clientX, startY: e.clientY, panX: state.panX, panY: state.panY };
      stage.setPointerCapture(e.pointerId);
      stage.querySelector('.mw-lb-image')?.classList.add('is-dragging');
    }, undefined, 'lbPointerDown');

    listen(stage, 'pointermove', e => {
      if (!state.lbPointer || state.lbPointer.id !== e.pointerId) return;
      if (Math.hypot(e.clientX - state.lbPointer.startX, e.clientY - state.lbPointer.startY) > 4) {
        lbDragged = true;
      }
      state.panX = state.lbPointer.panX + (e.clientX - state.lbPointer.startX);
      state.panY = state.lbPointer.panY + (e.clientY - state.lbPointer.startY);
      applyLightboxTransform();
    }, undefined, 'lbPointerMove');

    const endPan = e => {
      if (!state.lbPointer || state.lbPointer.id !== e.pointerId) return;
      state.lbPointer = null;
      stage.querySelector('.mw-lb-image')?.classList.remove('is-dragging');
    };
    listen(stage, 'pointerup', endPan, undefined, 'lbPointerUp');
    listen(stage, 'pointercancel', endPan, undefined, 'lbPointerCancel');

    // Global resize, blur, and keyboard routing while waterfall is open
    listen(window, 'resize', () => {
      if (!state.open) return;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (state.open) relayoutPreservingAnchor();
      }, 120);
    }, undefined, 'windowResize');

    listen(window, 'blur', () => {
      cancelHoverPreview();
    }, undefined, 'windowBlur');

    listen(document, 'keydown', e => {
      if (!state.open) return;
      if (document.querySelector('.app-confirm-overlay')) return;

      if (e.key === 'Escape') {
        if (document.querySelector('.context-menu')) return;
        e.preventDefault();
        e.stopPropagation();
        if (videoFull) {
          void fullscreenVideo(false).catch(err=>showNotice(String(err)));
        } else if (state.lightboxIndex >= 0) {
          closeLightbox();
        } else if (state.selectMode || state.selectedPaths.size > 0) {
          clearSelection();
        } else {
          closeMediaWaterfall();
        }
        return;
      }

      if (state.lightboxIndex >= 0) {
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
        const player=window.RHPreviewMedia.waterfall;
        if(player.state().opened&&!e.ctrlKey&&!e.altKey&&!e.metaKey&&
          (e.key.toLowerCase()==='f'||(e.key===' '&&!e.target.closest('button')))){
          e.preventDefault();
          e.stopPropagation();
          if(!e.repeat)void player.control(e.key===' '?'toggle':'fullscreen').catch(err=>showNotice(String(err)));
          return;
        }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
          e.preventDefault();
          stepLightbox(-1);
        } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
          e.preventDefault();
          stepLightbox(1);
        } else if (e.key === 'Home') {
          e.preventDefault();
          if (state.filteredItems.length) openLightbox(0);
        } else if (e.key === 'End') {
          e.preventDefault();
          if (state.filteredItems.length) openLightbox(state.filteredItems.length - 1);
        } else if (e.key === '+' || e.key === '=') {
          e.preventDefault();
          setLightboxZoom(state.zoom * 1.25);
        } else if (e.key === '-') {
          e.preventDefault();
          setLightboxZoom(state.zoom / 1.25);
        } else if (e.key === '0') {
          e.preventDefault();
          resetLightboxZoom();
        } else if (e.key === 'Delete') {
          e.preventDefault();
          const item = state.filteredItems[state.lightboxIndex];
          if (item) void deleteWaterfallPaths([item.path]);
        }
        return;
      }

      if ((e.ctrlKey || (IS_MAC && e.metaKey)) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        e.stopPropagation();
        const input = getOverlayEl('mw-search');
        input?.focus();
        input?.select();
        return;
      }

      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') {
        return;
      }

      if ((e.ctrlKey || (IS_MAC && e.metaKey)) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        e.stopPropagation();
        selectAllFiltered();
      } else if (e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        toggleAutoScroll();
      } else if (e.key === 'Delete' && state.selectedPaths.size > 0) {
        e.preventDefault();
        e.stopPropagation();
        void deleteWaterfallPaths([...state.selectedPaths]);
      }
    }, true, 'keydown');
  }

  function syncControlsUI() {
    if (!overlayEl) return;
    getOverlayEl('mw-title').textContent = folderDisplayName(state.rootPath);
    getOverlayEl('mw-title').title = prettyPath(state.rootPath);

    for (const btn of overlayEl.querySelectorAll('[data-mw-type]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.mwType === state.mediaType));
    }
    getOverlayEl('mw-search').value = state.query;
    getOverlayEl('mw-sort').value = state.sort;
    getOverlayEl('mw-density').value = state.density;
    getOverlayEl('mw-captions-btn').setAttribute('aria-pressed', String(state.showCaptions));
    getOverlayEl('mw-auto-speed').value = String(state.autoSpeed);
    getOverlayEl('mw-auto-speed-label').textContent = 'x' + state.autoSpeed.toFixed(1);
    getOverlayEl('mw-auto-btn').setAttribute('aria-pressed', String(state.autoScroll.running));
    getOverlayEl('mw-auto-btn').textContent = state.autoScroll.running
      ? t('waterfall.autoScrollPause')
      : t('waterfall.autoScrollStart');

    const selecting = state.selectMode || state.selectedPaths.size > 0;
    overlayEl.classList.toggle('is-selecting', state.selectMode);
    getOverlayEl('mw-select-btn').setAttribute('aria-pressed', String(state.selectMode));
    getOverlayEl('mw-select-btn').textContent = state.selectMode ? t('waterfall.exitSelect') : t('waterfall.select');

    const selBar = getOverlayEl('mw-selection-bar');
    selBar.hidden = !selecting;
    if (selecting) {
      getOverlayEl('mw-selection-count').textContent = t('waterfall.selectedCount', { count: state.selectedPaths.size });
      const none = state.selectedPaths.size === 0;
      getOverlayEl('mw-sel-copy-btn').disabled = none;
      getOverlayEl('mw-sel-copy-path-btn').disabled = none;
      getOverlayEl('mw-sel-delete-btn').disabled = none;
    }

    const total = state.allItems.length;
    const shown = state.filteredItems.length;
    const statsEl = getOverlayEl('mw-stats');
    if (state.scanning) {
      statsEl.textContent = t('waterfall.scanningShort');
    } else {
      const folderSet = new Set(state.allItems.map(i => i.relDir));
      const base = shown === total
        ? t('waterfall.statsTotal', { count: total, folders: folderSet.size })
        : t('waterfall.statsFiltered', { shown, total });
      statsEl.textContent = state.truncated ? base + ' · ' + t(devicePath(state.rootPath)?'waterfall.partial':'waterfall.truncatedShort') : base;
    }
  }

  function populateFolderFilter() {
    const select = getOverlayEl('mw-folder');
    if (!select) return;
    const dirs = new Set();
    let hasRootFiles = false;
    for (const item of state.allItems) {
      if (item.relDir) dirs.add(item.relDir);
      else hasRootFiles = true;
    }
    const sorted = [...dirs].sort((a, b) => L.naturalCompare(a.toLowerCase(), b.toLowerCase()));
    select.replaceChildren(new Option(t('waterfall.allFolders'), ''));
    if (hasRootFiles && sorted.length > 0) {
      select.append(new Option(t('waterfall.rootFolderOnly'), '__root__'));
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

  function setStatus(kind, titleText, detailText = '') {
    const status = getOverlayEl('mw-status');
    if (!status) return;
    if (!kind) {
      status.hidden = true;
      status.replaceChildren();
      return;
    }
    status.hidden = false;
    status.replaceChildren();
    if (kind === 'loading') {
      const spinner = document.createElement('div');
      spinner.className = 'mw-spinner';
      status.append(spinner);
    }
    const title = document.createElement('strong');
    title.textContent = titleText;
    status.append(title);
    if (detailText) {
      const detail = document.createElement('span');
      detail.textContent = detailText;
      status.append(detail);
    }
  }

  function clearRenderedTiles() {
    if (renderRaf) {
      cancelAnimationFrame(renderRaf);
      renderRaf = 0;
    }
    clearTimeout(scrollSettleTimer);
    scrollSettleTimer = 0;
    isScrollingFast = false;
    for (const node of state.rendered.values()) {
      node._img?.removeAttribute('src');
    }
    const track = trackEl || getOverlayEl('mw-track');
    track?.replaceChildren();
    state.rendered.clear();
    state.from = 0;
    state.to = 0;
    thumbQueue.length = 0;
  }

  function rebuildLayout(preserveScroll = false) {
    const viewport = viewportEl || getOverlayEl('mw-viewport');
    const track = trackEl || getOverlayEl('mw-track');
    if (!viewport || !track) return;

    const anchor = preserveScroll && state.layout
      ? L.anchorAtScroll(state.layout, viewport.scrollTop)
      : null;

    clearRenderedTiles();
    const width = viewport.clientWidth || window.innerWidth;
    cachedViewportHeight = viewport.clientHeight || window.innerHeight;
    state.layout = L.computeMasonryLayout(state.filteredItems, width, {
      density: state.density,
      gap: 6,
      captionHeight: state.showCaptions ? 36 : 0,
    });
    track.style.height = Math.max(state.layout.totalHeight, 1) + 'px';

    if (anchor && state.filteredItems.length) {
      viewport.scrollTop = L.scrollForAnchor(state.layout, anchor.index, anchor.offset);
    } else if (!preserveScroll) {
      viewport.scrollTop = 0;
    }

    if (state.scanning) {
      setStatus('loading', t('waterfall.scanningTitle'), t('waterfall.scanningDetail'));
    } else if (state.error) {
      setStatus('error', t('waterfall.scanFailed'), state.error);
    } else if (!state.filteredItems.length) {
      setStatus('empty', t('waterfall.emptyTitle'), state.allItems.length ? t('waterfall.emptyFiltered') : t('waterfall.emptyFolder'));
    } else {
      setStatus(null);
    }

    renderVisibleWindow(true);
  }

  function relayoutPreservingAnchor() {
    rebuildLayout(true);
  }

  function refilterAndRender(resetScroll = false) {
    state.filteredItems = L.filterAndSortItems(state.allItems, {
      mediaType: state.mediaType,
      folder: state.folderFilter,
      query: state.query,
      sort: state.sort,
      seed: state.shuffleSeed,
    });
    syncControlsUI();
    rebuildLayout(!resetScroll);
  }

  // Device thumbnails carry bytes rather than file URLs. Keep their cache
  // per scan and bounded independently of the local thumbnail path cache.
  const remoteThumbs=new Map();
  let remoteChars=0;
  function clearDeviceCache(){remoteThumbs.clear();remoteChars=0;}
  function rememberDeviceThumb(key,url){
    remoteChars+=url.length-(remoteThumbs.get(key)?.length||0);
    remoteThumbs.set(key,url);
    while(remoteChars>8*1024*1024||remoteThumbs.size>128){
      const first=remoteThumbs.keys().next().value;
      remoteChars-=remoteThumbs.get(first).length;
      remoteThumbs.delete(first);
    }
  }

  function thumbCacheKey(item) {
    if(devicePath(item.path))return 'device:'+state.scanToken+':'+item.path;
    return `${item.path}|${item.size}|${item.modifiedTs}`;
  }

  function rememberThumbUrl(key, url) {
    if (thumbUrlCache.has(key)) thumbUrlCache.delete(key);
    thumbUrlCache.set(key, url);
    while (thumbUrlCache.size > MAX_THUMB_CACHE) {
      thumbUrlCache.delete(thumbUrlCache.keys().next().value);
    }
  }

  function canLoadImageDirectly(item) {
    if(devicePath(item.path))return false;
    if (item.kind !== 'image') return false;
    if (DIRECT_IMAGE_EXTS.has(item.extension)) return true;
    return item.size < SMALL_IMAGE_THRESHOLD
      && item.width > 0
      && item.height > 0
      && item.width <= SMALL_IMAGE_MAX_DIM
      && item.height <= SMALL_IMAGE_MAX_DIM;
  }

  function requestTileThumbnail(item, img, fallbackEl) {
    const key = thumbCacheKey(item);
    const cached=(devicePath(item.path)?remoteThumbs:thumbUrlCache).get(key);
    if (cached) {
      applyTileImageSrc(img,cached,fallbackEl,item);
      return;
    }

    // Small-dimension images and vector/animated formats load instantaneously via asset protocol.
    if (canLoadImageDirectly(item)) {
      const directUrl = convertFileSrc(item.path);
      rememberThumbUrl(key, directUrl);
      applyTileImageSrc(img, directUrl, fallbackEl, item);
      return;
    }

    let job = thumbInFlight.get(key);
    if (!job) {
      job = { key, item, targets: [] };
      thumbInFlight.set(key, job);
      thumbQueue.push(job);
    }
    job.targets.push({ img, fallbackEl });
    pumpThumbQueue();
  }

  function applyTileImageSrc(img, url, fallbackEl, item) {
    if (!img.isConnected) return;
    const onLoaded = () => {
      img.classList.add('loaded');
      if (fallbackEl) fallbackEl.hidden = true;
      if (item.width === 0 && img.naturalWidth > 0 && img.naturalHeight > 0) {
        item.width = img.naturalWidth;
        item.height = img.naturalHeight;
      }
    };
    RHFilesUI.listen(img, 'load', onLoaded, { once: true }, 'tileImageLoad');

    RHFilesUI.listen(img, 'error', () => {
      if (item.kind === 'image'&&!devicePath(item.path)) {
        const directUrl = convertFileSrc(item.path);
        if (img.src !== directUrl) {
          img.crossOrigin = 'anonymous';
          img.src = directUrl;
          return;
        }
      }
      img.hidden = true;
      if (fallbackEl) fallbackEl.hidden = false;
    }, { once: true }, 'tileImageError');

    img.crossOrigin = 'anonymous';
    img.src = url;
    if (img.complete && img.naturalWidth > 0) {
      img.classList.add('instant');
      onLoaded();
    }
  }

  function pruneThumbQueue() {
    if (!thumbQueue.length) return;
    let write = 0;
    for (let i = 0; i < thumbQueue.length; i++) {
      const job = thumbQueue[i];
      job.targets = job.targets.filter(t => t.img.isConnected);
      if (job.targets.length > 0) {
        thumbQueue[write++] = job;
      } else {
        thumbInFlight.delete(job.key);
      }
    }
    thumbQueue.length = write;
  }

  function pumpThumbQueue() {
    if (isScrollingFast) return;
    while (activeThumbJobs < (devicePath(state.rootPath)?3:MAX_CONCURRENT_THUMBS) && thumbQueue.length > 0) {
      // LIFO: prioritize the most recently mounted (currently visible) tiles.
      const job = thumbQueue.pop();
      job.targets = job.targets.filter(t => t.img.isConnected);
      if (!job.targets.length) {
        thumbInFlight.delete(job.key);
        continue;
      }
      activeThumbJobs++;
      const item = job.item;
      const remote=devicePath(item.path),generation=state.scanToken;
      const request=remote?deviceBrowser.fs('thumbnail',item.path).then(bytes=>{
        if(typeof bytes!=='string'||!bytes)throw Error('Missing thumbnail');
        return {url:'data:image/png;base64,'+bytes};
      }):call('get_media_waterfall_thumb', {
        path: item.path,
        kind: item.kind,
        size: item.size,
        modifiedTs: item.modifiedTs,
        maxSize: 360,
        configuredFfmpegPath: String(G.settings?.ffmpegPath || '').trim() || null,
        needDimensions: item.width === 0,
      });
      request.then(res => {
        if(remote&&(!state.open||generation!==state.scanToken))return;
        const url=remote?res.url:res?.thumbPath&&convertFileSrc(res.thumbPath);
        if (!url) throw Error('Empty thumbnail path');
        if(remote)rememberDeviceThumb(job.key,url);
        else rememberThumbUrl(job.key,url);
        if (item.width === 0 && res.width > 0 && res.height > 0) {
          item.width = res.width;
          item.height = res.height;
        }
        for (const target of job.targets) {
          if (target.img.isConnected) {
            applyTileImageSrc(target.img, url, target.fallbackEl, item);
          }
        }
      }).catch(() => {
        if (item.kind === 'image'&&!remote) {
          const directUrl = convertFileSrc(item.path);
          rememberThumbUrl(job.key, directUrl);
          for (const target of job.targets) {
            if (target.img.isConnected) applyTileImageSrc(target.img, directUrl, target.fallbackEl, item);
          }
        } else {
          for (const target of job.targets) {
            if (target.img.isConnected) {
              target.img.hidden = true;
              if (target.fallbackEl) target.fallbackEl.hidden = false;
            }
          }
        }
      }).finally(() => {
        thumbInFlight.delete(job.key);
        activeThumbJobs--;
        pumpThumbQueue();
      });
    }
  }

  function createTileElement(index) {
    const cell = state.layout.cells[index];
    const item = cell.item;
    const isVideo = item.kind === 'video';
    const isSelected = state.selectedPaths.has(item.path);

    const tile = document.createElement('div');
    tile.className = 'mw-tile'
      + (isVideo ? ' is-video' : '')
      + (isSelected ? ' is-selected' : '')
      + (state.showCaptions ? ' has-caption' : '');
    tile.dataset.mwIndex = String(index);
    tile.dataset.path = item.path;
    tile.tabIndex = 0;
    tile.setAttribute('role', 'button');
    tile.setAttribute('aria-label', (item.relDir ? `[${item.relDir}] ` : '') + item.name);
    tile.title = (item.relDir ? `${item.relDir}/` : '') + item.name;
    tile.style.transform = `translate3d(${cell.x}px, ${cell.y}px, 0)`;
    tile.style.width = cell.w + 'px';
    tile.style.height = cell.h + 'px';

    const mediaBox = document.createElement('div');
    mediaBox.className = 'mw-tile-media';

    const fallback = cloneFallbackIcon(isVideo);

    const img = document.createElement('img');
    img.alt = item.name;
    img.decoding = 'async';
    img.draggable = false;

    mediaBox.append(fallback, img);

    if (isVideo) {
      const badge = document.createElement('span');
      badge.className = 'mw-video-badge';
      badge.textContent = '▶ ' + (item.extension || 'VIDEO').toUpperCase();
      mediaBox.append(badge);
    }

    if (state.showCaptions) {
      const caption = document.createElement('div');
      caption.className = 'mw-tile-caption';
      if (item.relDir) {
        const dirSpan = document.createElement('span');
        dirSpan.className = 'mw-tile-dir';
        dirSpan.textContent = item.relDir;
        caption.append(dirSpan);
      }
      const nameSpan = document.createElement('span');
      nameSpan.className = 'mw-tile-name';
      nameSpan.textContent = item.name;
      caption.append(nameSpan);
      tile.append(mediaBox, caption);
    } else {
      tile.append(mediaBox);
    }

    tile._img = img;
    tile._loadThumb = () => requestTileThumbnail(item, img, fallback);
    return tile;
  }

  function scheduleRenderVisibleWindow() {
    if (renderRaf) return;
    renderRaf = requestAnimationFrame(() => {
      renderRaf = 0;
      renderVisibleWindow();
    });
  }

  function renderVisibleWindow(force = false) {
    const viewport = viewportEl || getOverlayEl('mw-viewport');
    const track = trackEl || getOverlayEl('mw-track');
    if (!viewport || !track || !state.layout) return;

    const viewHeight = cachedViewportHeight || viewport.clientHeight || window.innerHeight;
    const [from, to] = L.visibleWindowRange(
      state.layout,
      viewport.scrollTop,
      viewHeight,
      OVERSCAN_PX,
    );
    if (!force && from === state.from && to === state.to) return;

    let removedAny = false;
    for (const [idx, node] of state.rendered) {
      if (idx < from || idx >= to) {
        node._img?.removeAttribute('src');
        node.remove();
        state.rendered.delete(idx);
        removedAny = true;
      }
    }
    if (removedAny) pruneThumbQueue();

    const frag = document.createDocumentFragment();
    const added = [];
    for (let i = from; i < to; i++) {
      if (state.rendered.has(i)) continue;
      const tile = createTileElement(i);
      frag.appendChild(tile);
      state.rendered.set(i, tile);
      added.push(tile);
    }
    if (added.length) {
      track.appendChild(frag);
      for (let i = 0; i < added.length; i++) {
        added[i]._loadThumb?.();
      }
    }

    state.from = from;
    state.to = to;
  }

  function handleTileClick(e, index) {
    const isModifier = e.ctrlKey || (IS_MAC && e.metaKey) || e.shiftKey;
    if (state.selectMode || isModifier) {
      toggleTileSelection(index, e);
      return;
    }
    openLightbox(index);
  }

  function toggleTileSelection(index, event) {
    const item = state.filteredItems[index];
    if (!item) return;
    if (event?.shiftKey && state.lastSelectedIndex >= 0) {
      const start = Math.min(state.lastSelectedIndex, index);
      const end = Math.max(state.lastSelectedIndex, index);
      if (!event.ctrlKey && !(IS_MAC && event.metaKey)) state.selectedPaths.clear();
      for (let i = start; i <= end; i++) {
        const candidate = state.filteredItems[i];
        if (candidate) state.selectedPaths.add(candidate.path);
      }
    } else {
      if (state.selectedPaths.has(item.path)) state.selectedPaths.delete(item.path);
      else state.selectedPaths.add(item.path);
      state.lastSelectedIndex = index;
    }
    syncSelectionTiles();
    syncControlsUI();
  }

  function syncSelectionTiles() {
    for (const [idx, node] of state.rendered) {
      const item = state.filteredItems[idx];
      node.classList.toggle('is-selected', !!(item && state.selectedPaths.has(item.path)));
    }
  }

  function toggleSelectMode(force) {
    state.selectMode = typeof force === 'boolean' ? force : !state.selectMode;
    if (state.selectMode) cancelHoverPreview();
    if (!state.selectMode) {
      state.selectedPaths.clear();
      state.lastSelectedIndex = -1;
      syncSelectionTiles();
    }
    syncControlsUI();
  }

  function selectAllFiltered() {
    state.selectMode = true;
    state.selectedPaths.clear();
    for (const item of state.filteredItems) state.selectedPaths.add(item.path);
    syncSelectionTiles();
    syncControlsUI();
  }

  function clearSelection() {
    state.selectMode = false;
    state.selectedPaths.clear();
    state.lastSelectedIndex = -1;
    syncSelectionTiles();
    syncControlsUI();
  }

  async function copyWaterfallFiles(paths) {
    if (!paths.length) return;
    G.clipboard = { op: 'copy', paths: new Set(paths), sequence: 0 };
    if (!window.__rhfilesSuppressNativeClipboard) {
      try {
        G.clipboard.sequence = Number(await call('set_windows_file_clipboard', {
          paths,
          cut: false,
        })) || 0;
      } catch {}
    }
    showNotice(t('waterfall.copiedFiles', { count: paths.length }));
  }

  async function copySelectedWaterfallFiles() {
    await copyWaterfallFiles([...state.selectedPaths]);
  }

  // Releasing one clip can race a pending fullscreen request. Serialize
  // transitions and restore the window only when we entered fullscreen.
  let videoFull=false,restoreWindow=false,transition=Promise.resolve();
  function fullscreenVideo(enabled){
    videoFull=enabled;
    getOverlayEl('mw-lightbox')?.classList.toggle('mw-video-fullscreen',enabled);
    transition=transition.catch(()=>{}).then(async()=>{
      const win=window.__TAURI__?.window?.getCurrentWindow?.();
      if(!win?.setFullscreen)return;
      if(enabled){
        if(!videoFull||restoreWindow||await win.isFullscreen())return;
        await win.setFullscreen(true);
        restoreWindow=true;
      }else if(restoreWindow){
        await win.setFullscreen(false);
        // The Windows window manager can still be processing the previous
        // resize. Recheck the host once, without undoing a new F request.
        if(!videoFull&&/Windows/i.test(navigator.userAgent)&&await win.isFullscreen()){
          await new Promise(resolve=>setTimeout(resolve,240));
          if(!videoFull&&await win.isFullscreen())await win.setFullscreen(false);
        }
        restoreWindow=false;
      }
    });
    return transition;
  }
  let hoverRequest=0,viewerRequest=0;
  async function showFloatingVideoPreview(item, point) {
    if (!item || item.kind !== 'video') return;
    const panel = getOverlayEl('mw-floating-player');
    const host = getOverlayEl('mw-floating-media');
    const title = getOverlayEl('mw-floating-title');
    if (!panel || !host || !title) return;

    releaseFloatingVideo();
    title.textContent = (item.relDir ? `[${item.relDir}] ` : '') + item.name;
    const request=++hoverRequest;
    let src;
    try{src=devicePath(item.path)?await deviceBrowser.source(item.path):convertFileSrc(item.path);}
    catch{return;}
    if(request!==hoverRequest||!state.open||state.lightboxIndex>=0||!state.hoverTile?.isConnected)return;
    const video=window.RHPreviewMedia.waterfall.mount(item,true,src,{host,hover:true});
    state.floatingVideo = video;
    panel.hidden = false;
    positionFloatingPlayer(point);
    void video.play().catch(() => {});
  }

  function positionFloatingPlayer(point) {
    const panel = getOverlayEl('mw-floating-player');
    if (!panel || panel.hidden) return;
    const rect = panel.getBoundingClientRect();
    const w = rect.width || 440;
    const h = rect.height || 280;
    const x = point.x + w + 18 <= window.innerWidth - 10 ? point.x + 18 : point.x - w - 18;
    const y = point.y + h + 18 <= window.innerHeight - 10 ? point.y + 18 : point.y - h - 18;
    panel.style.setProperty('--mw-preview-x', Math.max(10, x) + 'px');
    panel.style.setProperty('--mw-preview-y', Math.max(10, y) + 'px');
  }

  function releaseFloatingVideo() {
    if (!state.floatingVideo) return;
    const video = state.floatingVideo;
    state.floatingVideo = null;
    window.RHPreviewMedia.waterfall.dispose();
    video.remove();
  }

  function cancelHoverPreview() {
    hoverRequest++;
    if (!state.hoverTimer && !state.hoverTile && !state.floatingVideo) return;
    clearTimeout(state.hoverTimer);
    state.hoverTimer = 0;
    state.hoverTile = null;
    releaseFloatingVideo();
    const panel = floatingPanelEl || getOverlayEl('mw-floating-player');
    if (panel) panel.hidden = true;
  }

  function releaseLightboxVideo() {
    viewerRequest++;
    if(videoFull||restoreWindow)void fullscreenVideo(false).catch(err=>showNotice(String(err)));
    const host=getOverlayEl('mw-lb-media-host');
    if(host?.querySelector('video')){
      window.RHPreviewMedia.waterfall.dispose();
      host.replaceChildren();
    }
  }

  function applyLightboxTransform() {
    const img = getOverlayEl('mw-lb-media-host')?.querySelector('.mw-lb-image');
    if (!img) return;
    img.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`;
    const fitBtn = getOverlayEl('mw-lb-zoom-fit');
    if (fitBtn) fitBtn.textContent = state.zoom === 1 ? t('waterfall.zoomFit') : `${Math.round(state.zoom * 100)}%`;
  }

  function setLightboxZoom(next) {
    state.zoom = Math.max(0.25, Math.min(8, Number(next) || 1));
    if (Math.abs(state.zoom - 1) < 0.02) {
      state.zoom = 1;
      state.panX = 0;
      state.panY = 0;
    }
    applyLightboxTransform();
  }

  function resetLightboxZoom() {
    state.zoom = 1;
    state.panX = 0;
    state.panY = 0;
    applyLightboxTransform();
  }

  async function openLightbox(index) {
    const item = state.filteredItems[index];
    if (!item) return;
    cancelHoverPreview();
    if (state.autoScroll.running) toggleAutoScroll(false);
    releaseLightboxVideo();

    state.lightboxIndex = index;
    state.zoom = 1;
    state.panX = 0;
    state.panY = 0;

    const lb = getOverlayEl('mw-lightbox');
    const host = getOverlayEl('mw-lb-media-host');
    const errBox = getOverlayEl('mw-lb-video-error');
    errBox.hidden = true;
    lb.hidden = false;

    const isImage = item.kind === 'image';
    getOverlayEl('mw-lb-zoom-out').hidden = !isImage;
    getOverlayEl('mw-lb-zoom-fit').hidden = !isImage;
    getOverlayEl('mw-lb-zoom-in').hidden = !isImage;

    getOverlayEl('mw-lb-title').textContent = item.name;
    const folderEl = getOverlayEl('mw-lb-folder');
    folderEl.hidden = !item.relDir;
    folderEl.textContent = item.relDir;
    getOverlayEl('mw-lb-counter').textContent = `${index + 1} / ${state.filteredItems.length}`;
    const pretty=prettyPath(item.path);
    getOverlayEl('mw-lb-path').textContent = pretty;
    getOverlayEl('mw-lb-path').title = pretty;

    const dims = item.width > 0 && item.height > 0 ? `${item.width}×${item.height} · ` : '';
    const sizeText = typeof fmtSize === 'function' ? fmtSize(item.size || 0) : `${item.size || 0} B`;
    const dateText = item.modifiedTs ? new Date(item.modifiedTs).toLocaleString() : '';
    getOverlayEl('mw-lb-meta').textContent = `${dims}${sizeText}${dateText ? ' · ' + dateText : ''}`;

    const request=viewerRequest;
    const live=()=>request===viewerRequest&&state.open&&!lb.hidden;
    host.replaceChildren();
    const message=getOverlayEl('mw-lb-video-error-text');
    message.textContent=t('waterfall.videoCodecUnsupported');
    let src;
    try{src=devicePath(item.path)?await deviceBrowser.source(item.path):convertFileSrc(item.path);}
    catch(error){
      if(live()){message.textContent=String(error?.message||error);errBox.hidden=false;}
      return;
    }
    if(!live())return;
    if (isImage) {
      const img = document.createElement('img');
      img.className = 'mw-lb-image';
      img.alt = item.name;
      img.draggable = false;
      img.crossOrigin = 'anonymous';
      RHFilesUI.listen(img,'error',()=>{
        if(live()){
          message.textContent=t('waterfall.imageUnavailable');
          errBox.hidden=false;
        }
      },{once:true},'waterfall.displayImageError');
      img.src=src;
      host.replaceChildren(img);
      applyLightboxTransform();
    } else {
      const video=window.RHPreviewMedia.waterfall.mount(item,true,src,{
        host,fullscreen:fullscreenVideo,isFullscreen:()=>videoFull,
        onError(){if(state.lightboxIndex===index&&!lb.hidden)errBox.hidden=false;}
      });
      void video.play().catch(() => {});
    }

    getOverlayEl('mw-lb-stage')?.focus({ preventScroll: true });
  }

  function closeLightbox() {
    const lb = getOverlayEl('mw-lightbox');
    if (!lb || lb.hidden) return;
    releaseLightboxVideo();
    const host = getOverlayEl('mw-lb-media-host');
    host?.replaceChildren();
    getOverlayEl('mw-lb-video-error').hidden = true;
    lb.hidden = true;
    state.lightboxIndex = -1;
    state.lbPointer = null;
    getOverlayEl('mw-viewport')?.focus({ preventScroll: true });
  }

  function stepLightbox(delta) {
    const len = state.filteredItems.length;
    if (!len || state.lightboxIndex < 0) return;
    const next = (state.lightboxIndex + delta + len) % len;
    openLightbox(next);
  }

  async function openItemInBuiltInViewer(item) {
    if (!item || typeof desktopMediaViewer === 'undefined') return;
    const matching = state.filteredItems.filter(e => e.kind === item.kind);
    const start = Math.max(0, matching.indexOf(item)-2500);
    const sameKind = matching.slice(start,start+5000);
    const entries = sameKind.length ? sameKind : [item];
    let idx = entries.findIndex(e => e.path === item.path);
    if (idx < 0) idx = 0;
    const prefs = desktopMediaViewer.get();
    await call('file_viewer_request', {
      action: 'open',
      args: {
        entries: entries.map(e => ({ path: e.path, name: e.name })),
        index: idx,
        mode: prefs.imageBrowseMode,
        videoDefaultVolume: prefs.videoDefaultVolume,
        language: typeof _lang === 'string' ? _lang : G.settings.language,
      },
    });
  }

  async function locateMediaWaterfallItem(item, openNewTab = false) {
    if (!item) return;
    const parent = devicePath(item.path)?RHFilesDevicePaths.parent(item.path):typeof parentFolderPath === 'function'
      ? parentFolderPath(item.path)
      : item.path.replace(/[\\/][^\\/]+$/, '');
    closeMediaWaterfall();
    const filterEl = document.getElementById('filter-input');
    if (filterEl) filterEl.value = '';
    G.searchActive = false;
    G.searchQuery = '';

    const isRight = G.dualOn && G.lastActivePane === 'right';
    if (openNewTab) {
      addTab(parent, isRight);
      return;
    }
    if (isRight) await rpNavigateTo(parent);
    else await navigateTo(parent);

    const pane = isRight ? G.rp : getTab();
    const idx = (pane.entries || []).findIndex(e => e.path === item.path);
    if (idx >= 0) {
      pane.sel.clear();
      pane.sel.add(idx);
      pane.lastIdx = idx;
      renderFiles(pane, isRight ? 'right-file-list' : 'file-list', isRight ? 'right-status-count' : 'status-count', isRight ? null : 'status-selection', isRight);
      if (typeof scrollToVisible === 'function') scrollToVisible(idx, isRight);
      if (typeof updatePreviewForSelection === 'function') updatePreviewForSelection(isRight);
    }
  }

  async function deleteWaterfallPaths(paths) {
    const unique = [...new Set(paths.filter(Boolean))];
    if (!unique.length) return;
    if (unique.length > 1 || G.settings.confirmDelete !== false) {
      const name = prettyPath(unique[0]).split(/[\\/]/).pop() || unique[0];
      const confirmed = await showConfirmDialog({
        title: t('confirm.deleteTitle'),
        message: unique.length === 1
          ? t('confirm.deleteItem', { name })
          : t('confirm.deleteItems', { count: unique.length }),
        confirmLabel: t('btn.delete'),
      });
      if (!confirmed) return;
    }

    try {
      const outcome = await call('delete_files', { paths: unique });
      const deletedSet = new Set(Array.isArray(outcome?.deleted) ? outcome.deleted : unique.filter(path=>!devicePath(path)));
      if (deletedSet.size > 0) {
        if (typeof trackDelete === 'function') {
          trackDelete([...deletedSet], outcome?.historyId, deletedSet.size);
        }
        state.allItems = state.allItems.filter(i => !deletedSet.has(i.path));
        for (const p of deletedSet) state.selectedPaths.delete(p);

        const wasLightboxOpen = state.lightboxIndex >= 0;
        const prevIdx = state.lightboxIndex;
        if (wasLightboxOpen) releaseLightboxVideo();

        populateFolderFilter();
        refilterAndRender(false);

        if (wasLightboxOpen) {
          if (!state.filteredItems.length) {
            closeLightbox();
          } else {
            openLightbox(Math.min(prevIdx, state.filteredItems.length - 1));
          }
        }
        void refresh();
        showNotice(t('waterfall.deletedCount', { count: deletedSet.size }));
      }
      if (outcome?.errors?.length) {
        showNotice(outcome.errors.join('\n'));
      }
    } catch (err) {
      showNotice(String(err));
    }
  }

  function showTileContextMenu(x, y, index) {
    const item = state.filteredItems[index];
    if (!item) return;
    const menuItems = [
      {
        label: item.kind === 'video' ? t('waterfall.playVideo') : t('waterfall.viewImage'),
        icon: 'preview',
        action: () => openLightbox(index),
      },
      {
        label: t('waterfall.builtInViewer'),
        icon: 'open',
        action: () => { void openItemInBuiltInViewer(item); },
      },
      {
        label: t('waterfall.locateFolder'),
        icon: 'location',
        action: () => { void locateMediaWaterfallItem(item, false); },
      },
      {
        label: t('waterfall.openFolderNewTab'),
        icon: 'tab',
        action: () => { void locateMediaWaterfallItem(item, true); },
      },
      { label: '-' },
      {
        label: t('ctx.openContainingFolderInExplorer'),
        icon: 'explorer',
        action: () => { void call('open_in_windows_explorer', { path: item.path, isDirectory: false }).catch(e => showNotice(String(e))); },
      },
      {
        label: t('waterfall.systemApp'),
        icon: 'window',
        action: () => { void call('open_file', { path: item.path }).catch(e => showNotice(String(e))); },
      },
      { label: '-' },
      {
        label: t('ctx.copy'),
        icon: 'copy',
        action: () => { void copyWaterfallFiles([item.path]); },
      },
      {
        label: t('ctx.copyPath'),
        icon: 'path',
        action: () => { void copyPathsFromMenu([item.path]); },
      },
      { label: '-' },
      {
        label: t('ctx.delete'),
        icon: 'delete',
        action: () => { void deleteWaterfallPaths([item.path]); },
      },
    ];
    showMenuAt(x, y, menuItems, 'mw-context-menu');
  }

  function autoScrollTick(ts) {
    if (!state.autoScroll.running || !state.open) return;
    const viewport = viewportEl || getOverlayEl('mw-viewport');
    if (!viewport) {
      toggleAutoScroll(false);
      return;
    }
    const dt = state.autoScroll.lastTs ? Math.min(0.1, (ts - state.autoScroll.lastTs) / 1000) : 0;
    state.autoScroll.lastTs = ts;
    const maxScroll = Math.max(0, viewport.scrollHeight - (cachedViewportHeight || viewport.clientHeight));
    if (maxScroll <= 0 || viewport.scrollTop >= maxScroll - 1) {
      toggleAutoScroll(false);
      return;
    }
    const dy = 180 * state.autoSpeed * dt;
    state.autoScroll.programmatic = true;
    viewport.scrollTop = Math.min(maxScroll, viewport.scrollTop + dy);
    renderVisibleWindow();
    state.autoScroll.programmatic = false;
    state.autoScroll.raf = requestAnimationFrame(autoScrollTick);
  }

  function toggleAutoScroll(force) {
    const next = typeof force === 'boolean' ? force : !state.autoScroll.running;
    state.autoScroll.running = next;
    if (next) {
      state.autoScroll.lastTs = performance.now();
      state.autoScroll.raf = requestAnimationFrame(autoScrollTick);
    } else {
      if (state.autoScroll.raf) cancelAnimationFrame(state.autoScroll.raf);
      state.autoScroll.raf = 0;
      state.autoScroll.lastTs = 0;
    }
    syncControlsUI();
  }

  function setMediaType(mediaType) {
    if (!['all', 'image', 'video'].includes(mediaType)) return;
    state.mediaType = mediaType;
    if (state.open) refilterAndRender(true);
  }

  function setDensity(density) {
    if (!Object.hasOwn(L.DENSITY_PRESETS, density)) return;
    state.density = density;
    savePrefs();
    syncControlsUI();
    if (state.open) relayoutPreservingAnchor();
  }

  async function scanFolder(targetPath) {
    const token = ++state.scanToken;
    clearDeviceCache();
    state.scanning = true;
    state.error = '';
    state.truncated = false;
    state.allItems = [];
    state.filteredItems = [];
    clearRenderedTiles();
    syncControlsUI();
    setStatus('loading', t('waterfall.scanningTitle'), t('waterfall.scanningDetail'));

    try {
      const options={
        rootPath: targetPath,
        showDotfiles: G.showDotfiles !== false,
        showHiddenAttr: !!G.showHiddenAttr,
        showSystem: !!G.showSystem,
        maxItems: 20000,
      };
      const result=devicePath(targetPath)?await RHFilesDeviceWaterfall.scan(targetPath,{
        ...options,list:path=>deviceBrowser.fs('list',path),active:()=>state.open&&state.scanToken===token
      }):await call('scan_media_tree',options);
      if (!state.open || token !== state.scanToken) return;
      state.scanning = false;
      state.truncated = !!result?.truncated;
      state.allItems = Array.isArray(result?.items) ? result.items : [];
      populateFolderFilter();
      refilterAndRender(true);
    } catch (error) {
      if (!state.open || token !== state.scanToken) return;
      const msg = String(error?.message || error || '');
      if (msg === 'SCAN_CANCELLED') return;
      state.scanning = false;
      state.error = msg;
      syncControlsUI();
      setStatus('error', t('waterfall.scanFailed'), msg);
    }
  }

  async function openMediaWaterfall(folderPath, options = {}) {
    const activePane = G.dualOn && G.lastActivePane === 'right' ? G.rp : getTab();
    const targetPath = folderPath || activePane?.path || '';
    if (!canScanFolder(targetPath)) {
      showNotice(t('waterfall.localOnly'));
      return { opened: false, reason: 'non-local' };
    }

    ensureOverlay();
    if (options.mediaType && ['all', 'image', 'video'].includes(options.mediaType)) {
      state.mediaType = options.mediaType;
    } else {
      state.mediaType = 'all';
    }
    if (options.sort && ['modifiedDesc', 'modifiedAsc', 'createdDesc', 'nameAsc', 'folderAsc', 'sizeDesc', 'shuffle'].includes(options.sort)) {
      state.sort = options.sort;
    }
    if (options.density && Object.hasOwn(L.DENSITY_PRESETS, options.density)) {
      state.density = options.density;
    }
    state.query = typeof options.query === 'string' ? options.query : '';
    state.folderFilter = typeof options.folder === 'string' ? options.folder : '';
    if (typeof options.showCaptions === 'boolean') state.showCaptions = options.showCaptions;

    state.selectMode = false;
    state.selectedPaths.clear();
    state.lastSelectedIndex = -1;
    state.rootPath = targetPath;
    if(!state.open&&window.RHPreviewMedia.state().playing)void window.RHPreviewMedia.control('pause').catch(()=>{});
    state.open = true;

    overlayEl.style.display = 'flex';
    document.body.classList.add('media-waterfall-open');
    closeLightbox();
    cancelHoverPreview();
    toggleAutoScroll(false);
    syncControlsUI();
    getOverlayEl('mw-viewport')?.focus({ preventScroll: true });

    await scanFolder(targetPath);
    return mediaWaterfallState();
  }

  function closeMediaWaterfall() {
    if (!state.open) return { closed: false };
    state.open = false;
    state.scanToken++;
    state.scanning = false;
    clearDeviceCache();
    if(!devicePath(state.rootPath))void call('cancel_media_tree_scan', {}).catch(() => {});
    toggleAutoScroll(false);
    cancelHoverPreview();
    closeLightbox();
    if (typeof removeContextMenu === 'function') removeContextMenu();
    clearRenderedTiles();
    if (overlayEl) overlayEl.style.display = 'none';
    document.body.classList.remove('media-waterfall-open');
    const isRight = G.dualOn && G.lastActivePane === 'right';
    document.getElementById(isRight ? 'right-file-list' : 'file-list')?.focus({ preventScroll: true });
    return { closed: true };
  }

  function isMediaWaterfallOpen() {
    return state.open;
  }

  function mediaWaterfallState() {
    return {
      open: state.open,
      rootPath: state.rootPath,
      scanning: state.scanning,
      truncated: state.truncated,
      error: state.error,
      totalCount: state.allItems.length,
      filteredCount: state.filteredItems.length,
      mediaType: state.mediaType,
      sort: state.sort,
      density: state.density,
      showCaptions: state.showCaptions,
      query: state.query,
      folderFilter: state.folderFilter,
      selectedCount: state.selectedPaths.size,
      lightboxIndex: state.lightboxIndex,
    };
  }

  function setMediaWaterfallOptions(options = {}) {
    if (!state.open) throw Error('Media waterfall is not open');
    if (options.mediaType !== undefined) {
      if (!['all', 'image', 'video'].includes(options.mediaType)) throw Error('Invalid mediaType');
      state.mediaType = options.mediaType;
    }
    if (options.sort !== undefined) {
      if (!['modifiedDesc', 'modifiedAsc', 'createdDesc', 'nameAsc', 'folderAsc', 'sizeDesc', 'shuffle'].includes(options.sort)) {
        throw Error('Invalid sort');
      }
      state.sort = options.sort;
    }
    if (options.density !== undefined) {
      if (!Object.hasOwn(L.DENSITY_PRESETS, options.density)) throw Error('Invalid density');
      state.density = options.density;
    }
    if (options.query !== undefined) state.query = String(options.query);
    if (options.folder !== undefined) state.folderFilter = String(options.folder);
    if (options.showCaptions !== undefined) state.showCaptions = !!options.showCaptions;
    savePrefs();
    refilterAndRender(true);
    return mediaWaterfallState();
  }

  window.openMediaWaterfall = openMediaWaterfall;
  window.closeMediaWaterfall = closeMediaWaterfall;
  window.isMediaWaterfallOpen = isMediaWaterfallOpen;
  window.mediaWaterfallState = mediaWaterfallState;
  window.setMediaWaterfallOptions = setMediaWaterfallOptions;
  window.mediaWaterfallView=(action,index)=>{
    if(!state.open)throw Error('Media waterfall is not open');
    if(action==='open'){
      if(!Number.isInteger(index)||!state.filteredItems[index])throw Error('Invalid media index');
      openLightbox(index);
    }else if(action==='close')closeLightbox();
    else if(action==='next'||action==='previous')stepLightbox(action==='next'?1:-1);
    else throw Error('Invalid waterfall command');
    return mediaWaterfallState();
  };
})();
