// filelist.js — virtual list, layouts, sorting, rendering

// The header sits outside the scrolling list and the rubber-band gutter. Keep
// its column track equal to the list's actual content width, including the
// platform scrollbar, rather than guessing a fixed Windows scrollbar width.
let _fileHeaderGeometryObserver = null;
let _fileHeaderGeometryRaf = 0;

function ensureFileBoundaryLine(content) {
  let line = content.querySelector('.file-boundary-line');
  if (!line) {
    line = document.createElement('div');
    line.className = 'file-boundary-line';
    line.setAttribute('aria-hidden', 'true');
    content.appendChild(line);
  }
  return line;
}

function placeFileBoundaryLine(content, header, body, boundaryX) {
  const line = ensureFileBoundaryLine(content);
  const contentRect = content.getBoundingClientRect();
  const headerRect = header.getBoundingClientRect();
  const bodyRect = body.getBoundingClientRect();
  line.style.left = `${boundaryX - contentRect.left - 0.5}px`;
  line.style.top = `${headerRect.top - contentRect.top}px`;
  line.style.height = `${Math.max(0, bodyRect.bottom - headerRect.top)}px`;
}

function syncFileHeaderGeometry() {
  document.querySelectorAll('.content').forEach(content => {
    const header = content.querySelector('.file-header');
    const body = content.querySelector('.file-body');
    const list = body?.querySelector('.file-list');
    const gutter = body?.querySelector('.box-select-gutter');
    if (!header || !body || !list || !gutter) return;
    const line = ensureFileBoundaryLine(content);
    const detailsMode = header.classList.contains('details-mode');
    line.hidden = !detailsMode;
    if (!detailsMode) {
      if (header.dataset.baseRightPadding) {
        header.style.paddingRight = `${Number(header.dataset.baseRightPadding) || 0}px`;
      }
      content.querySelector('.file-selection-frames')?.replaceChildren();
      return;
    }
    if (!header.dataset.baseRightPadding) {
      const padding = parseFloat(getComputedStyle(header).paddingRight);
      header.dataset.baseRightPadding = String(Number.isFinite(padding) ? padding : 0);
    }
    const base = Number(header.dataset.baseRightPadding) || 0;
    const headerName = header.querySelector('.col-name');
    if (!headerName) return;

    // A rendered row is the source of truth for where the draggable name
    // column ends, so the header is nudged until its column track matches the
    // row instead of relying on gutter/scrollbar arithmetic that can drift.
    const rowName = list.querySelector('.file-row:not(.card-item):not(.thumb-item) .row-name');
    if (rowName) {
      const anchor = rowName.getBoundingClientRect().right;
      const delta = headerName.getBoundingClientRect().right - anchor;
      if (Math.abs(delta) > 0.5) {
        const current = parseFloat(getComputedStyle(header).paddingRight);
        const next = Math.max(0, (Number.isFinite(current) ? current : base) + delta);
        header.style.paddingRight = `${next}px`;
      }
      const settled = headerName.getBoundingClientRect().right;
      const boundary = Math.abs(settled - anchor) <= 1.5 ? settled : anchor;
      placeFileBoundaryLine(content, header, body, boundary);
      syncSelectionFrames(content, list);
      return;
    }

    const scrollbar = Math.max(0, list.offsetWidth - list.clientWidth);
    const inset = gutter.getBoundingClientRect().width + scrollbar;
    header.style.paddingRight = `${base + inset}px`;
    placeFileBoundaryLine(content, header, body, headerName.getBoundingClientRect().right);
    syncSelectionFrames(content, list);
  });
}

function scheduleFileHeaderGeometry() {
  if (_fileHeaderGeometryRaf) return;
  _fileHeaderGeometryRaf = requestAnimationFrame(() => {
    _fileHeaderGeometryRaf = 0;
    syncFileHeaderGeometry();
  });
}

function ensureSelectionFrameLayer(content) {
  let layer = content.querySelector('.file-selection-frames');
  if (!layer) {
    layer = document.createElement('div');
    layer.className = 'file-selection-frames';
    layer.setAttribute('aria-hidden', 'true');
    content.appendChild(layer);
  }
  return layer;
}

// Draws one faint rounded frame around the draggable zone of each contiguous
// selection run. Consecutive selected rows share a single frame, so the result
// reads as a box around the left part instead of a stack of per-row rings.
function syncSelectionFrames(content, list) {
  const layer = ensureSelectionFrameLayer(content);
  const entries = [...list.querySelectorAll('.file-row.selected:not(.card-item):not(.thumb-item)')]
    .map(row => {
      const nameRect = row.querySelector('.row-name')?.getBoundingClientRect();
      if (!nameRect || !nameRect.height) return null;
      return { rowRect: row.getBoundingClientRect(), nameRect };
    })
    .filter(Boolean)
    .sort((a, b) => a.rowRect.top - b.rowRect.top);
  const runs = [];
  for (const entry of entries) {
    const last = runs[runs.length - 1];
    if (last && entry.rowRect.top - last.bottom < 2) {
      last.bottom = entry.rowRect.bottom;
    } else {
      runs.push({
        top: entry.rowRect.top,
        bottom: entry.rowRect.bottom,
        left: entry.nameRect.left,
        right: entry.nameRect.right,
      });
    }
  }
  while (layer.children.length < runs.length) {
    const frame = document.createElement('div');
    frame.className = 'file-selection-frame';
    layer.appendChild(frame);
  }
  while (layer.children.length > runs.length) layer.lastElementChild.remove();
  const contentRect = content.getBoundingClientRect();
  runs.forEach((run, index) => {
    const frame = layer.children[index];
    frame.style.left = `${run.left - contentRect.left}px`;
    frame.style.top = `${run.top - contentRect.top}px`;
    frame.style.width = `${Math.max(0, run.right - run.left)}px`;
    frame.style.height = `${Math.max(0, run.bottom - run.top)}px`;
  });
}

function initFileHeaderGeometry() {
  if (typeof ResizeObserver === 'function' && !_fileHeaderGeometryObserver) {
    _fileHeaderGeometryObserver = new ResizeObserver(scheduleFileHeaderGeometry);
    document.querySelectorAll('.file-body, .file-list').forEach(element => {
      _fileHeaderGeometryObserver.observe(element);
    });
  }
  document.querySelectorAll('.file-list').forEach(list => {
    if (list.dataset.geometryScrollBound === 'true') return;
    list.dataset.geometryScrollBound = 'true';
    list.addEventListener('scroll', scheduleFileHeaderGeometry, { passive: true });
  });
  scheduleFileHeaderGeometry();
}

window.addEventListener('resize', scheduleFileHeaderGeometry);
document.addEventListener('DOMContentLoaded', initFileHeaderGeometry);

function naturalCompare(a, b) {
  const ax = [], bx = [];
  a.replace(/(\d+)|(\D+)/g, (_, $1, $2) => { ax.push([$1 || Infinity, $2 || '']); });
  b.replace(/(\d+)|(\D+)/g, (_, $1, $2) => { bx.push([$1 || Infinity, $2 || '']); });
  while (ax.length && bx.length) {
    const an = ax.shift(), bn = bx.shift();
    const nn = (an[0] - bn[0]) || an[1].localeCompare(bn[1]);
    if (nn) return nn;
  }
  return ax.length - bx.length;
}

function sortableDateValue(timestamp, text) {
  const numeric = Number(timestamp);
  if (Number.isFinite(numeric) && numeric > 0) return numeric;
  const parsed = Date.parse(String(text || '').replace(' ', 'T'));
  return Number.isFinite(parsed) ? parsed : 0;
}

function sortEntriesList(entries, field, asc) {
  const dir = asc ? 1 : -1;
  return [...entries].sort((a, b) => {
    if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
    const aRecycle = !!(a.is_recycle_entry || (typeof isRecyclePath === 'function' && isRecyclePath(a.path)));
    const bRecycle = !!(b.is_recycle_entry || (typeof isRecyclePath === 'function' && isRecyclePath(b.path)));
    if (aRecycle !== bRecycle) return aRecycle ? 1 : -1;
    if (field === "name") return dir * naturalCompare(a.name.toLowerCase(), b.name.toLowerCase());
    let va, vb;
    switch (field) {
      case "modified": va = sortableDateValue(a.modified_ts, a.modified); vb = sortableDateValue(b.modified_ts, b.modified); break;
      case "created": va = sortableDateValue(a.created_ts, a.created); vb = sortableDateValue(b.created_ts, b.created); break;
      case "type": va = (a.extension || "").toLowerCase(); vb = (b.extension || "").toLowerCase(); break;
      case "size": va = Number(a.size) || 0; vb = Number(b.size) || 0; break;
      default: return dir * naturalCompare(a.name.toLowerCase(), b.name.toLowerCase());
    }
    if (va < vb) return -1 * dir;
    if (va > vb) return 1 * dir;
    return naturalCompare(a.name.toLowerCase(), b.name.toLowerCase());
  });
}

function sortStateEntries(state, field, asc) {
  const oldEntries = state.entries || [];
  const selectedPaths = new Set(
    [...(state.sel || new Set())].map(index => oldEntries[index]?.path).filter(Boolean)
  );
  const lastPath = oldEntries[state.lastIdx]?.path || "";
  state.entries = sortEntriesList(oldEntries, field, asc);
  state.sel = new Set();
  state.entries.forEach((entry, index) => {
    if (selectedPaths.has(entry.path)) state.sel.add(index);
  });
  const remappedLastIndex = lastPath
    ? state.entries.findIndex(entry => entry.path === lastPath)
    : -1;
  state.lastIdx = remappedLastIndex >= 0
    ? remappedLastIndex
    : (state.sel.size ? [...state.sel].pop() : -1);
}

function updateHeaderSortArrows(header, field, asc) {
  if (!header) return;
  header.querySelectorAll(".col").forEach(col => {
    const active = col.dataset.sort === field;
    col.classList.toggle("sort-active", active);
    const arrow = col.querySelector(".sort-arrow");
    if (arrow) arrow.textContent = active ? (asc ? "\u25b2" : "\u25bc") : "";
  });
}

function updateSortArrows() {
  updateHeaderSortArrows(document.getElementById("file-header"), G.sortField, G.sortAsc);
  updateHeaderSortArrows(
    document.querySelector("#pane-right .file-header"),
    G.rp?.sortF || "name",
    G.rp?.sortAsc !== false
  );
}

function sortBy(field) {
  const tab = getTab();
  if(typeof isRecyclePath==='function'&&isRecyclePath(tab.path)){const state=recycleModel(tab),key=({modified:'deletedAt',created:'deletedAt',type:'itemType'})[field]||field;return recycleSetSort(key,state.sort===key?!state.descending:false,tab);}
  if (tab.sortF === field) tab.sortAsc = !tab.sortAsc;
  else { tab.sortF = field; tab.sortAsc = true; }
  G.sortField = tab.sortF;
  G.sortAsc = tab.sortAsc;
  sortStateEntries(tab, tab.sortF, tab.sortAsc);
  updateSortArrows();
  renderFiles(tab, "file-list", "status-count", "status-selection");
  saveTabState();
}

function toggleSort() {
  const tab = getTab();
  if(typeof isRecyclePath==='function'&&isRecyclePath(tab.path)){
    const fields=['name','deletedAt','itemType','size','originalFolder'],state=recycleModel(tab);
    return recycleSetSort(fields[(fields.indexOf(state.sort)+1)%fields.length],false,tab);
  }
  const fields = ["name", "modified", "created", "type", "size"];
  const idx = fields.indexOf(G.sortField);
  G.sortField = fields[(idx + 1) % fields.length];
  G.sortAsc = true;
  tab.sortF = G.sortField;
  tab.sortAsc = G.sortAsc;
  sortStateEntries(tab, tab.sortF, tab.sortAsc);
  updateSortArrows();
  renderFiles(tab, "file-list", "status-count", "status-selection");
  saveTabState();
}

function toggleDotfiles() {
  setShowDotfiles(!G.showDotfiles);
}

function _refreshVisibilityToggles() {
  navigateTo(getTab().path, false);
  if (G.dualOn && G.rp?.path) rpNavigateTo(G.rp.path, false);
}

// The toolbar eye button mirrors the dot-file toggle, including on startup.
function syncVisibilityToggleUI() {
  const button = document.getElementById("btn-hidden");
  if (button) button.classList.toggle("active-toggle", G.showDotfiles);
}

// The historical "show hidden items" toggle: it governs the dot-prefixed
// traditional hidden files, which stay visible by default.
function setShowDotfiles(show) {
  G.showDotfiles = !!show;
  try { localStorage.setItem('rhfiles-showDotfiles', String(G.showDotfiles)); } catch (e) {}
  syncVisibilityToggleUI();
  const checkbox = document.getElementById('settings-show-dotfiles');
  if (checkbox) checkbox.checked = G.showDotfiles;
  _refreshVisibilityToggles();
}

// Windows FILE_ATTRIBUTE_HIDDEN, hidden by default like Explorer.
function setShowHiddenAttr(show) {
  G.showHiddenAttr = !!show;
  try { localStorage.setItem('rhfiles-showHiddenAttr', String(G.showHiddenAttr)); } catch (e) {}
  const checkbox = document.getElementById('settings-show-hidden-attr');
  if (checkbox) checkbox.checked = G.showHiddenAttr;
  _refreshVisibilityToggles();
}

// Windows FILE_ATTRIBUTE_SYSTEM ("protected operating system file").
function setShowSystem(show) {
  G.showSystem = !!show;
  try { localStorage.setItem('rhfiles-showSystem', String(G.showSystem)); } catch (e) {}
  const checkbox = document.getElementById('settings-show-system');
  if (checkbox) checkbox.checked = G.showSystem;
  _refreshVisibilityToggles();
}

function toggleHiddenAttr() { setShowHiddenAttr(!G.showHiddenAttr); }
function toggleSystem() { setShowSystem(!G.showSystem); }

// Fallback only. The active theme may override --row-height, so virtual-list
// geometry must be derived from the rendered CSS instead of a stale constant.
const ROW_H = 30;
const CARD_ROW_H = 168;
const THUMB_ROW_H = 140;

// Older RHFiles hosts supplied space for every share. Only infer a drive for
// their conventional drive-letter mounts. A newer host's explicit flag wins.
function sharedDrive(file) {
  if (!file?.is_dir || file.is_recycle_entry || file.is_volume_root === false ||
      !/^rhfiles-device:\/\/[^/]+\/[^/]+\/[^/]+\/?$/i.test(file.path)) return null;
  const letter = /^[a-z]:?$/i.test(file.name);
  if (file.is_volume_root !== true && !letter) return null;
  const space = driveCapacity(file);
  if (file.is_volume_root !== true && !space) return null;
  const volume = String(file.volume_name || '').trim();
  const name = volume && !letter && file.name !== volume ? file.name + ' · ' + volume
    : volume || (letter ? file.name[0].toUpperCase() + ':' : file.name);
  return { name, space };
}

function detailsRowHeight(list) {
  if (!list) return ROW_H;
  const cssValue = parseFloat(getComputedStyle(list).getPropertyValue('--row-height'));
  return Number.isFinite(cssValue) && cssValue > 0 ? cssValue : ROW_H;
}

function teardownVirtualList(list) {
  if (!list) return;
  list._revealFileIndex = null;
  if (list._vlistScrollHandler) {
    list.removeEventListener('scroll', list._vlistScrollHandler);
    list._vlistScrollHandler = null;
  }
  if (list._vlistScrollRaf) {
    cancelAnimationFrame(list._vlistScrollRaf);
    list._vlistScrollRaf = 0;
  }
}

function fileNameHtmlForView(file, index, isRight) {
  return typeof typeSearchNameHtml === 'function'
    ? typeSearchNameHtml(file, index, !!isRight)
    : esc(file?.name || '');
}

function prepareFileDragSelection(item, index, sel, tabOrPane, listId, isRight) {
  if (!item || !Number.isFinite(index) || sel.has(index)) return;
  sel.clear();
  sel.add(index);
  tabOrPane.lastIdx = index;
  const list = document.getElementById(listId);
  list?.querySelectorAll('[data-index].selected').forEach(selected => selected.classList.remove('selected'));
  item.classList.add('selected');
  updateStatus(
    tabOrPane,
    isRight ? 'right-status-count' : 'status-count',
    isRight ? null : 'status-selection',
  );
  updatePreviewForSelection();
}

function typeSearchRowClass(index, isRight) {
  return typeof isCurrentTypeSearchMatch === 'function' && isCurrentTypeSearchMatch(index, !!isRight)
    ? ' type-search-current'
    : '';
}

function focusFilePane(listOrId) {
  const list = typeof listOrId === 'string' ? document.getElementById(listOrId) : listOrId;
  if (!list) return false;
  const scrollTop = list.scrollTop;
  const scrollLeft = list.scrollLeft;
  const previouslyActive = document.activeElement;
  if (previouslyActive && previouslyActive !== list && typeof previouslyActive.blur === 'function') {
    previouslyActive.blur();
  }
  // WebView2 builds in the wild do not all honour focus({ preventScroll }). A plain
  // focus call is more reliable. Explicitly blurring an address/search field first
  // also keeps its input-only shortcut guard from swallowing the next Delete key.
  list.focus();
  if (list.scrollTop !== scrollTop) list.scrollTop = scrollTop;
  if (list.scrollLeft !== scrollLeft) list.scrollLeft = scrollLeft;
  return document.activeElement === list || document.activeElement === document.body;
}

function renderFiles(tabOrPane, listId, countId, selId, isRight) {
  delete tabOrPane._columnSelection;
  const list = document.getElementById(listId);
  list._refreshColumnRoot = null;
  list._thumbnailObserver?.disconnect();
  list._thumbnailObserver = null;
  const entries = tabOrPane.entries || [];
  const sel = tabOrPane.sel || new Set();
  teardownVirtualList(list);
  clearFileListForRender(list);
  if (typeof renderArchiveHeader === 'function') renderArchiveHeader(tabOrPane, list, !!isRight);
  list.classList.toggle("search-results", !!tabOrPane._searchResult);
  list.classList.toggle('shared-drives', G.layout === 'details' &&
    /^rhfiles-device:\/\/[^/]+\/[^/]+\/?$/i.test(tabOrPane.path) && entries.some(sharedDrive));
  const header = list.closest('.content')?.querySelector('.file-header');
  const recycle=typeof isRecyclePath==='function'&&isRecyclePath(tabOrPane.path);
  list.classList.toggle('recycle-location',recycle);
  if(header)header.classList.toggle('recycle-location-header',recycle);
  if(recycle){if(header)header.classList.remove('details-mode');recycleRender(tabOrPane,list,!!isRight);if(countId)updateStatus(tabOrPane,countId,selId);return;}
  if (header) header.classList.toggle('details-mode', G.layout === 'details');
  scheduleFileHeaderGeometry();
  if (!entries.length && (tabOrPane._loaded === true || tabOrPane._searchResult)) {
    const empty = document.createElement('div');
    empty.className = 'file-list-empty';
    empty.setAttribute('role', 'status');
    empty.textContent = t(tabOrPane._searchResult?'search.noResults':'nav.folderEmpty');
    list.appendChild(empty);
    if (countId) updateStatus(tabOrPane, countId, selId);
    return;
  }

  if (G.layout === "cards") {
    renderCardLayout(list, entries, sel, isRight, tabOrPane, listId);
  } else if (G.layout === "thumbnails") {
    renderThumbnailLayout(list, entries, sel, isRight, tabOrPane, listId);
  } else if (G.layout === "columns") {
    renderColumnLayout(list, entries, sel, isRight, tabOrPane, listId, tabOrPane.path || getTab().path);
  } else {
    renderDetailsLayout(list, entries, sel, isRight, tabOrPane, listId);
  }

  if (countId) updateStatus(tabOrPane, countId, selId);
  desktopMediaViewer.prewarmVideoLibrary(entries);

  const currentEntries = entries;
  scheduleFileHeaderGeometry();
  setTimeout(() => updateCloudStatus(list, currentEntries), 50);
}

function renderDetailsLayout(list, entries, sel, isRight, tabOrPane, listId) {
  const groups = (typeof groupEntries === 'function') ? groupEntries(entries) : null;
  const GROUP_HEADER_H = 28;
  const rowH = detailsRowHeight(list);

  let items = [];
  if (groups) {
    const sortedKeys = sortGroupKeys([...groups.keys()]);
    for (const key of sortedKeys) {
      items.push({ type: 'group', label: key, count: groups.get(key).length });
      for (const idx of groups.get(key)) {
        items.push({ type: 'file', fileIdx: idx });
      }
    }
  } else {
    for (let i = 0; i < entries.length; i++) {
      items.push({ type: 'file', fileIdx: i });
    }
  }

  let positions = new Array(items.length);
  let totalH = 0;
  for (let i = 0; i < items.length; i++) {
    positions[i] = totalH;
    totalH += items[i].type === 'group' ? GROUP_HEADER_H : rowH;
  }

  const spacer = document.createElement("div");
  spacer.className = "virtual-list-spacer";
  spacer.style.height = totalH + "px";
  list.appendChild(spacer);

  const content = document.createElement("div");
  content.className = "virtual-list-content";
  list.appendChild(content);

  const bufferPx = 10 * rowH;
  const renderedNodes = new Map();
  let renderedStart = -1;
  let renderedEnd = -1;

  function itemHeight(item) {
    return item.type === 'group' ? GROUP_HEADER_H : rowH;
  }

  function itemAtOffset(offset) {
    let low = 0;
    let high = items.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (positions[mid] + itemHeight(items[mid]) <= offset) low = mid + 1;
      else high = mid;
    }
    return Math.min(low, items.length - 1);
  }

  function createItemNode(itemIndex) {
    const item = items[itemIndex];
    if (item.type === 'group') {
      const header = document.createElement('div');
      header.className = 'group-header';
      header.style.height = GROUP_HEADER_H + 'px';
      header.style.boxSizing = 'border-box';
      header.dataset.virtualIndex = itemIndex;
      header.innerHTML = '<span class="group-label">' + esc(translateGroupKey(item.label)) + '</span><span class="group-count">' + t('group.items', {count: item.count}) + '</span>';
      return header;
    }

    const fileIdx = item.fileIdx;
    const file = entries[fileIdx];
    const isSelected = sel.has(fileIdx);
    const isCut = G.clipboard && G.clipboard.op === "cut" && G.clipboard.paths.has(file.path);
    const row = document.createElement("div");
    row.className = "file-row" + (file.is_dir ? " dir" : "") + (isSelected ? " selected" : "") + (isCut ? " cut-item" : "") + typeSearchRowClass(fileIdx, isRight);
    row.dataset.index = fileIdx;
    row.dataset.path = file.path;
    row.dataset.virtualIndex = itemIndex;
    row.style.position = "relative";

    RHFilesUI.listen(row,"click", e => handleRowClick(e, fileIdx, sel, tabOrPane, isRight),undefined,"src.js.filelist.createItemNode.c95e56ada845");
    RHFilesUI.listen(row,"contextmenu", e => {
      e.preventDefault();
      e.stopPropagation();
      selectContextTarget(fileIdx, tabOrPane, listId, isRight);
      showContextMenu(e.clientX, e.clientY, isRight);
    },undefined,"src.js.filelist.createItemNode.d38c3f50deda");
    row.draggable = !file.archive_entry && !file.is_recycle_entry && !(typeof isRecyclePath === 'function' && isRecyclePath(file.path));
    RHFilesUI.listen(row,"dragstart", e => {
      prepareFileDragSelection(row, fileIdx, sel, tabOrPane, listId, isRight);
      setRhfilesFileDragData(e.dataTransfer, [...sel].map(idx => entries[idx]), isRight, row, e);
    },undefined,"src.js.filelist.createItemNode.2c41ca1e736d");

    let tagsHtml = "";
    const tags = G.tagCache[file.path];
    if (tags && tags.length) {
      tagsHtml = '<span class="row-tags">' + tags.map((tag, ti) => `<span class="row-tag-dot" style="background:${tagColor(ti)}"></span>`).join("") + '</span>';
    }

    let gitHtml = "";
    const gitStatus = G.gitCache[file.name];
    if (gitStatus) {
      const gitIcons = { modified: '\u25cf', added: '+', deleted: '\u2715', untracked: '?' };
      const gitClass = 'git-' + gitStatus;
      gitHtml = `<div class="row-git ${gitClass}" title="${gitStatus}">${gitIcons[gitStatus] || ''}</div>`;
    }

    let svnHtml = "";
    if (typeof renderSvnStatusIcon === 'function') {
      svnHtml = renderSvnStatusIcon(file.name);
    }

    let pathHtml = "";
    if (tabOrPane._searchResult && file.path) {
      const dirPath = parentFolderPath(file.path);
      pathHtml = `<span class="row-path" title="${esc(displayPath(file.path))}">${esc(displayPath(dirPath))}</span>`;
    }

    const drive = sharedDrive(file);
    if (drive) {
      row.innerHTML = `<div class="row-name shared-drive"><span class="row-fname">${esc(drive.name)}</span>${drive.space?.html || ''}</div>`;
      return row;
    }
    row.innerHTML = `
      <div class="row-name">
        <span class="row-icon">${fileIcon(file)}</span>
        <span class="row-fname" title="${esc(file.name)}">${fileNameHtmlForView(file, fileIdx, isRight)}</span>${tagsHtml}${pathHtml}
      </div>
      ${gitHtml ? gitHtml : '<div class="row-git"></div>'}
      ${svnHtml || '<div class="row-svn"></div>'}
      <div class="row-date">${esc(formatFileDate(file.modified_ts, file.modified))}</div>
      <div class="row-date">${esc(formatFileDate(file.created_ts, file.created))}</div>
      <div class="row-type">${esc(fileTypeLabel(file))}</div>
      <div class="row-size">${esc(file.size_display)}</div>
    `;
    observeFileThumbnail(list, row.querySelector('.row-icon'), file);
    return row;
  }

  function renderVisible() {
    if (!items.length) {
      content.replaceChildren();
      renderedNodes.clear();
      renderedStart = renderedEnd = -1;
      return;
    }
    const scrollTop = list.scrollTop;
    const viewH = list.clientHeight || 600;
    const start = itemAtOffset(Math.max(0, scrollTop - bufferPx));
    const end = itemAtOffset(Math.min(totalH, scrollTop + viewH + bufferPx));
    if (start === renderedStart && end === renderedEnd) return;

    for (const [itemIndex, node] of renderedNodes) {
      if (itemIndex < start || itemIndex > end) {
        const slot = node.querySelector('.row-icon');
        if (slot) list._thumbnailObserver?.unobserve(slot);
        node.remove();
        renderedNodes.delete(itemIndex);
      }
    }

    content.style.top = (positions[start] || 0) + "px";
    let cursor = content.firstChild;
    for (let i = start; i <= end; i++) {
      let node = renderedNodes.get(i);
      if (!node) {
        node = createItemNode(i);
        renderedNodes.set(i, node);
      }
      if (node !== cursor) content.insertBefore(node, cursor);
      cursor = node.nextSibling;
    }
    renderedStart = start;
    renderedEnd = end;
  }

  const _scrollHandler = () => {
    if (!list._vlistScrollRaf) {
      list._vlistScrollRaf = requestAnimationFrame(() => {
        list._vlistScrollRaf = 0;
        if (list._vlistScrollHandler === _scrollHandler) renderVisible();
      });
    }
  };
  list._revealFileIndex = (fileIdx) => {
    const itemIndex = items.findIndex(item => item.type === 'file' && item.fileIdx === fileIdx);
    if (itemIndex < 0) return null;
    const top = positions[itemIndex] || 0;
    const height = itemHeight(items[itemIndex]);
    const viewH = list.clientHeight || 600;
    if (top < list.scrollTop || top + height > list.scrollTop + viewH) {
      const maxScroll = Math.max(0, totalH - viewH);
      list.scrollTop = Math.max(0, Math.min(maxScroll, Math.round(top - (viewH - height) / 2)));
    }
    renderVisible();
    return renderedNodes.get(itemIndex) || null;
  };
  list._vlistScrollHandler = _scrollHandler;
  list.addEventListener('scroll', _scrollHandler);
  renderVisible();
}

function renderCardLayout(list, entries, sel, isRight, tabOrPane, listId) {
  const grid = document.createElement("div");
  grid.className = "card-grid";
  list.appendChild(grid);

  entries.forEach((file, i) => {
    const isSelected = sel.has(i);
    const isCut = G.clipboard && G.clipboard.op === "cut" && G.clipboard.paths.has(file.path);
    const item = document.createElement("div");
    item.className = "file-row card-item" + (file.is_dir ? " dir" : "") + (isSelected ? " selected" : "") + (isCut ? " cut-item" : "") + typeSearchRowClass(i, isRight);
    item.dataset.index = i;
    item.dataset.path = file.path;
    RHFilesUI.listen(item,"click", e => handleRowClick(e, i, sel, tabOrPane, isRight),undefined,"src.js.filelist.renderCardLayout.e5eec7d6e6da");
    RHFilesUI.listen(item,"contextmenu", e => { e.preventDefault(); e.stopPropagation(); selectContextTarget(i, tabOrPane, listId, isRight); showContextMenu(e.clientX, e.clientY, isRight); },undefined,"src.js.filelist.renderCardLayout.cb705f80e3fd");
    RHFilesUI.listen(item,"mouseenter", () => { if (!sel.has(i)) item.style.borderColor = "var(--accent)"; },undefined,"src.js.filelist.renderCardLayout.75245ff0b5c0");
    RHFilesUI.listen(item,"mouseleave", () => { if (!sel.has(i)) item.style.borderColor = "var(--border)"; },undefined,"src.js.filelist.renderCardLayout.ec4ce7d31d37");
    RHFilesUI.listen(item,"dragstart", e => {
      prepareFileDragSelection(item, i, sel, tabOrPane, listId, isRight);
      setRhfilesFileDragData(e.dataTransfer, [...sel].map(idx => entries[idx]), isRight, item, e);
    },undefined,"src.js.filelist.renderCardLayout.c42bbe9889d2");
    item.draggable = !file.archive_entry && !file.is_recycle_entry && !(typeof isRecyclePath === 'function' && isRecyclePath(file.path));

    let pathHtml = "";
    if (tabOrPane._searchResult && file.path) {
      const dirPath = parentFolderPath(file.path);
      pathHtml = `<div class="thumb-path" title="${esc(displayPath(file.path))}">${esc(displayPath(dirPath))}</div>`;
    }
    item.innerHTML = `
      <div class="big-icon-slot card-icon-slot">${bigFileIcon(file, 64)}</div>
      <div class="tile-file-name card-file-name" title="${esc(file.name)}">${fileNameHtmlForView(file, i, isRight)}</div>
      ${pathHtml}
      <div style="font-size:10px;color:var(--text-4);text-align:center;margin-top:2px;">${esc(file.size_display || fileTypeLabel(file))}</div>
      <div class="card-file-date">${esc(formatFileDate(file.modified_ts, file.modified))}</div>
    `;
    observeFileThumbnail(list, item.querySelector('.card-icon-slot'), file);
    grid.appendChild(item);
  });
}

function renderColumnLayout(list, entries, sel, isRight, tabOrPane, listId, currentPath) {
  const browser = document.createElement("div");
  browser.className = "column-browser";
  list.appendChild(browser);

  async function renderColumn(colIdx, colPath, suppliedEntries, preserveFollowing = false) {
    [...browser.querySelectorAll('.column-col')].forEach((column, index) => {
      if (index === colIdx || (!preserveFollowing && index > colIdx)) column.remove();
    });
    const col = document.createElement("div");
    col.className = "column-col";
    col.dataset.path = colPath;
    browser.insertBefore(col, browser.children[colIdx] || null);
    try {
      let colEntries = suppliedEntries ? [...suppliedEntries] : await call("list_dir", { path: colPath, filter: "" });
      colEntries = colEntries.filter(entryVisible);
      // Root indices and Shift ranges must follow the visible pane sort.
      if (!suppliedEntries) colEntries = sortEntriesList(colEntries, tabOrPane.sortF || 'name', tabOrPane.sortAsc !== false);
      const columnState = {path:colPath, entries:colEntries, sel:new Set(), lastIdx:-1};
      col._workspaceState=columnState;
      const rootIndices=colIdx===0?new Map(entries.map((e,i)=>[e.path,i])):null;
      const heading = displayPath(colPath).split('/').filter(Boolean).pop() || displayPath(colPath);
      col.innerHTML = `<div class="column-heading" title="${esc(displayPath(colPath))}">${esc(heading)}</div>`;
      colEntries.forEach((entry, columnIndex) => {
        const item = document.createElement("div");
        const rootIndex = rootIndices?.get(entry.path)??-1;
        item.className = "column-item" + (rootIndex >= 0 && sel.has(rootIndex) ? " selected" : "") + (rootIndex >= 0 ? typeSearchRowClass(rootIndex, isRight) : '');
        item.dataset.path = entry.path;
        item.dataset.isDir = entry.is_dir ? 'true' : 'false';
        item.dataset.columnIndex = columnIndex;
        if (rootIndex >= 0) item.dataset.index = rootIndex;
        const isVirtualRecycle = !!(entry.is_recycle_entry || (typeof isRecyclePath === 'function' && isRecyclePath(entry.path)));
        item.innerHTML = `<span class="column-item-icon">${fileIcon(entry)}</span>
          <span class="column-item-name" title="${esc(entry.name)}">${rootIndex >= 0 ? fileNameHtmlForView(entry, rootIndex, isRight) : esc(entry.name)}</span>
          ${entry.is_dir && !isVirtualRecycle ? '<span class="ci-arrow">\u203a</span>' : ''}`;
        observeFileThumbnail(list, item.querySelector('.column-item-icon'), entry);
        RHFilesUI.listen(item,"click", async event => {
          if (rootIndex >= 0) {
            handleRowClick(event, rootIndex, tabOrPane.sel, tabOrPane, isRight);
          } else {
            selectColumnTarget(entry, tabOrPane, listId, isRight, {state:columnState, index:columnIndex, event, column:col});
          }
          paintColumnSelection(tabOrPane, isRight);
          if (entry.is_dir && !isVirtualRecycle && !event.ctrlKey && !event.shiftKey && !(IS_MAC && event.metaKey)) {
            await renderColumn(colIdx + 1, entry.path);
          } else if (!entry.is_dir || isVirtualRecycle) {
            [...browser.querySelectorAll('.column-col')].forEach((column, index) => {
              if (index > colIdx) column.remove();
            });
          }
        },undefined,"src.js.filelist.renderColumn.e5eec7d6e6da");
        RHFilesUI.listen(item,"dblclick", event => {
          event.preventDefault();
          event.stopPropagation();
          if (entry.is_dir) {
            if (isRight) rpNavigateTo(entry.path); else navigateTo(entry.path);
          } else {
            openFileHandler(entry.path);
          }
        },undefined,"src.js.filelist.renderColumn.bfe7f14b53ee");
        RHFilesUI.listen(item,"contextmenu", event => {
          event.preventDefault();
          event.stopPropagation();
          if (rootIndex >= 0) {
            selectContextTarget(rootIndex, tabOrPane, listId, isRight, false);
            paintColumnSelection(tabOrPane, isRight);
            showContextMenu(event.clientX, event.clientY, isRight);
          } else {
            selectColumnTarget(entry, tabOrPane, listId, isRight, {state:columnState, index:columnIndex, preserve:true, column:col});
            paintColumnSelection(tabOrPane, isRight);
            showContextMenu(event.clientX, event.clientY, isRight);
          }
        },undefined,"src.js.filelist.renderColumn.cb705f80e3fd");
        item.draggable = !entry.archive_entry && !isVirtualRecycle;
        RHFilesUI.listen(item,'dragstart', event => {
          if (rootIndex >= 0) {
            prepareFileDragSelection(item, rootIndex, sel, tabOrPane, listId, isRight);
            setRhfilesFileDragData(event.dataTransfer, [...sel].map(index => entries[index]), isRight, item, event);
          } else {
            selectColumnTarget(entry, tabOrPane, listId, isRight, {state:columnState, index:columnIndex, preserve:true, column:col});
            paintColumnSelection(tabOrPane, isRight);
            setRhfilesFileDragData(event.dataTransfer, selectedEntriesForPane(tabOrPane), isRight, item, event);
          }
        },undefined,"src.js.filelist.renderColumn.cd42d3f76edb");
        col.appendChild(item);
      });
    } catch (e) {
      col.innerHTML += `<div class="column-error">${esc(t('status.error', {error: e}))}</div>`;
    }
    if (!preserveFollowing) browser.scrollLeft = browser.scrollWidth;
  }

  list._refreshColumnRoot = owner => {
    if (owner !== tabOrPane || owner.path !== currentPath || browser.parentElement !== list) return false;
    const firstChildPath = browser.children[1]?.dataset.path;
    // If the expanded folder disappeared, the normal rebuild safely closes it.
    if (firstChildPath && !owner.entries.some(entry => entry.is_dir && entry.path === firstChildPath)) return false;
    entries = owner.entries;
    sel = owner.sel;
    // Supplied root entries render synchronously; existing child columns and
    // their live selection remain mounted while root metadata is refreshed.
    void renderColumn(0, currentPath, entries, true);
    paintColumnSelection(owner, isRight);
    return true;
  };
  renderColumn(0, currentPath, entries);
}

function refreshColumnRoot(pane, listId) {
  return G.layout === 'columns' && document.getElementById(listId)?._refreshColumnRoot?.(pane) === true;
}

const _THUMB_IMAGE_EXT = new Set(['png','jpg','jpeg','gif','bmp','webp','svg','ico','tiff','tif','heic','avif']);
const _THUMB_VIDEO_EXT = new Set(['mp4','mkv','avi','webm','mov','wmv','m4v','flv','mpg','mpeg','ts','m2ts','3gp','rmvb','vob']);
const _thumbCache = new Map();

// Thumbnails are cached per file *version*: when an image changes on disk its
// modified time (and size) change too, so the key changes and the next render
// reloads the picture instead of showing the stale one forever.
function thumbnailCacheKey(file) {
  // Editing an existing child does not always update the parent directory mtime.
  const policy = file.is_dir ? `|${!!G.showDotfiles}|${!!G.showHiddenAttr}|${!!G.showSystem}|${Math.floor(Date.now()/60000)}` : '';
  return `${file.path}|${file.modified_ts || file.modified || ''}|${file.size || 0}${policy}`;
}

function observeFileThumbnail(list, slot, file, includeVideo = false) {
  if (sharedDrive(file)) return;
  if (!slot || file.archive_entry || file.is_recycle_entry || !file.path || /^(?:ftp|remote|recycle):\/\//i.test(file.path)) return;
  const ext = (file.extension || '').toLowerCase();
  if (!file.is_dir && !_THUMB_IMAGE_EXT.has(ext) && !(includeVideo && _THUMB_VIDEO_EXT.has(ext))) return;
  if (file.is_dir) slot.classList.add('folder-cover-slot');
  const key = thumbnailCacheKey(file);
  if (_thumbCache.has(key)) {
    const cached = _thumbCache.get(key);
    if (cached) slot.innerHTML = thumbnailSlotMarkup(file, cached);
    return;
  }
  if (typeof IntersectionObserver !== 'function') {
    queueMicrotask(() => loadThumbnail(file.path, slot, file));
    return;
  }
  if (!list._thumbnailObserver) {
    const pending = new WeakMap();
    const observer = new IntersectionObserver(changes => {
      for (const {target, isIntersecting} of changes) {
        if (!isIntersecting) continue;
        observer.unobserve(target);
        const entry = pending.get(target);
        if (entry) loadThumbnail(entry.path, target, entry);
      }
    }, {root: list, rootMargin: '200px'});
    list._thumbnailObserver = observer;
    list._thumbnailTargets = pending;
  }
  list._thumbnailTargets.set(slot, file);
  list._thumbnailObserver.observe(slot);
}

function renderThumbnailLayout(list, entries, sel, isRight, tabOrPane, listId) {
  const grid = document.createElement("div");
  grid.className = "thumbnail-grid";
  list.appendChild(grid);

  entries.forEach((file, i) => {
    const isSelected = sel.has(i);
    const isCut = G.clipboard && G.clipboard.op === "cut" && G.clipboard.paths.has(file.path);
    const item = document.createElement("div");
    item.className = "file-row thumb-item" + (file.is_dir ? " dir" : "") + (isSelected ? " selected" : "") + (isCut ? " cut-item" : "") + typeSearchRowClass(i, isRight);
    item.dataset.index = i;
    item.dataset.path = file.path;

    RHFilesUI.listen(item,"click", e => handleRowClick(e, i, sel, tabOrPane, isRight),undefined,"src.js.filelist.renderThumbnailLayout.e5eec7d6e6da");
    RHFilesUI.listen(item,"contextmenu", e => { e.preventDefault(); e.stopPropagation(); selectContextTarget(i, tabOrPane, listId, isRight); showContextMenu(e.clientX, e.clientY, isRight); },undefined,"src.js.filelist.renderThumbnailLayout.cb705f80e3fd");
    RHFilesUI.listen(item,"dragstart", e => {
      prepareFileDragSelection(item, i, sel, tabOrPane, listId, isRight);
      setRhfilesFileDragData(e.dataTransfer, [...sel].map(idx => entries[idx]), isRight, item, e);
    },undefined,"src.js.filelist.renderThumbnailLayout.c42bbe9889d2");
    item.draggable = !file.archive_entry && !file.is_recycle_entry && !(typeof isRecyclePath === 'function' && isRecyclePath(file.path));

    const thumbBox = document.createElement("div");
    thumbBox.className = "thumb-img-box";

    thumbBox.innerHTML = bigFileIcon(file);
    observeFileThumbnail(list, thumbBox, file, true);

    const nameEl = document.createElement("div");
    nameEl.className = "thumb-name";
    nameEl.innerHTML = fileNameHtmlForView(file, i, isRight);
    nameEl.title = file.name;

    let pathEl = null;
    if (tabOrPane._searchResult && file.path) {
      const dirPath = displayPath(parentFolderPath(file.path));
      pathEl = document.createElement("div");
      pathEl.className = "thumb-path";
      pathEl.textContent = dirPath;
      pathEl.title = file.path;
    }

    const metaEl = document.createElement("div");
    metaEl.className = "thumb-meta";
    metaEl.textContent = file.is_dir ? '' : (file.size_display || '');

    item.appendChild(thumbBox);
    item.appendChild(nameEl);
    if (pathEl) item.appendChild(pathEl);
    item.appendChild(metaEl);
    grid.appendChild(item);
  });
}

const _thumbnailPending = new Map();
const _thumbnailQueue = [];
let _thumbnailWorkers = 0;
const THUMBNAIL_CONCURRENCY = 3;

function folderCoverMarkup(b64) {
  return `<span class="folder-cover-frame"><svg class="folder-cover-shell" viewBox="0 0 64 54" preserveAspectRatio="none" aria-hidden="true"><path class="folder-cover-tab" d="M2 8.5A6.5 6.5 0 0 1 8.5 2h14.8c2 0 3.9.9 5.2 2.4l2.7 3.1c.6.7 1.5 1.1 2.4 1.1H55.5A6.5 6.5 0 0 1 62 15.1v31.4A5.5 5.5 0 0 1 56.5 52h-49A5.5 5.5 0 0 1 2 46.5V8.5Z" fill="#ECA71B"/><path class="folder-cover-body" d="M2 14.5A4.5 4.5 0 0 1 6.5 10h51A4.5 4.5 0 0 1 62 14.5v32A5.5 5.5 0 0 1 56.5 52h-49A5.5 5.5 0 0 1 2 46.5v-32Z" fill="#FFC83D"/><path class="folder-cover-highlight" d="M5.5 11.2h53" stroke="#FFF4C2" stroke-width="1.2" stroke-linecap="round" opacity=".92"/><path class="folder-cover-shade" d="M6.5 51h51" stroke="#C88208" stroke-width="1.2" stroke-linecap="round" opacity=".55"/></svg><span class="folder-cover-window"><img src="data:image/png;base64,${b64}" class="thumb-img" alt=""></span></span>`;
}

function thumbnailSlotMarkup(file, b64) {
  return file && file.is_dir
    ? folderCoverMarkup(b64)
    : `<img src="data:image/png;base64,${b64}" class="thumb-img" alt="">`;
}

async function readListThumbnail(work) {
  const read = path => call('get_thumbnail', {
    path, size: 128, configuredFfmpegPath: String(G.settings?.ffmpegPath || '').trim() || null,
  });
  if (!work.file.is_dir) return read(work.path);
  const children = await call('list_dir', {path: work.path});
  const images = children.filter(child => !child.is_dir && entryVisible(child) &&
    _THUMB_IMAGE_EXT.has((child.extension || '').toLowerCase()));
  images.sort((a, b) => naturalCompare(a.name, b.name));
  const first = images[0];
  if (!first || !work.containers.some(node => node.isConnected)) return null;
  return _thumbCache.get(thumbnailCacheKey(first)) || read(first.path);
}

function loadThumbnail(path, container, file) {
  const key = thumbnailCacheKey(file);
  let work = _thumbnailPending.get(key);
  if (!work) {
    work = {key, path, file, containers: []};
    _thumbnailPending.set(key, work);
    _thumbnailQueue.push(work);
  }
  work.containers.push(container);
  pumpThumbnailQueue();
}

function pumpThumbnailQueue() {
  while (_thumbnailWorkers < THUMBNAIL_CONCURRENCY && _thumbnailQueue.length) {
    const work = _thumbnailQueue.shift();
    work.containers = work.containers.filter(node => node.isConnected);
    if (!work.containers.length) { _thumbnailPending.delete(work.key); continue; }
    _thumbnailWorkers++;
    readListThumbnail(work).then(b64 => {
      if (b64 || work.file.is_dir && work.containers.some(node => node.isConnected)) {
        _thumbCache.set(work.key, b64);
        while (_thumbCache.size > 256) _thumbCache.delete(_thumbCache.keys().next().value);
      }
      for (const node of work.containers) {
        if (node.isConnected && b64) node.innerHTML = thumbnailSlotMarkup(work.file, b64);
      }
    }).catch(() => { /* Keep the original file icon if a preview is unavailable. */ }).finally(() => {
      _thumbnailPending.delete(work.key);
      _thumbnailWorkers--;
      pumpThumbnailQueue();
    });
  }
}

function selectContextTarget(index, pane, listId, isRight, repaint = true) {
  if (typeof resetTypeSearch === 'function') resetTypeSearch();
  delete pane._columnSelection;
  pane._keyboardRange = null;
  G.lastActivePane = isRight ? 'right' : 'left';
  if (typeof updatePaneFocusUI === 'function') updatePaneFocusUI();
  focusFilePane(document.getElementById(listId));
  if (!pane.sel.has(index)) {
    pane.sel.clear(); pane.sel.add(index); pane.lastIdx = index;
    if (repaint) renderFiles(pane, listId, null, null, isRight);
  }
  updateStatus(pane, isRight ? 'right-status-count' : 'status-count', isRight ? null : 'status-selection');
  updatePreviewForSelection();
  if (typeof fileChoiceRefreshSelection === 'function') fileChoiceRefreshSelection();
}

function selectColumnTarget(entry, pane, listId, isRight, context = {}) {
  if (typeof resetTypeSearch === 'function') resetTypeSearch();
  pane.sel.clear(); pane.lastIdx = -1; pane._keyboardRange = null;
  const state = context.state || {entries:[entry], sel:new Set(), lastIdx:-1};
  const index = context.index ?? 0;
  if (activeColumnSelection(pane)?.state !== state) { state.sel.clear(); state.lastIdx = -1; }
  if (!context.preserve || !state.sel.has(index)) applyMouseFileSelection(context.preserve ? {} : context.event || {}, index, state);
  pane._columnSelection = {root:pane.path, entry, state, column:context.column};
  G.lastActivePane = isRight ? 'right' : 'left';
  if (typeof updatePaneFocusUI === 'function') updatePaneFocusUI();
  focusFilePane(document.getElementById(listId));
  updateStatus(pane, isRight ? 'right-status-count' : 'status-count', isRight ? null : 'status-selection');
  updatePreviewForSelection();
}

function activeColumnSelection(pane) {
  return G.layout === 'columns' && pane?._columnSelection?.root === pane.path ? pane._columnSelection : null;
}

function paintColumnSelection(pane, isRight) {
  const list = document.getElementById(isRight ? 'right-file-list' : 'file-list');
  const nested = activeColumnSelection(pane);
  list?.querySelectorAll('.column-item').forEach(item => {
    const selected = nested ? nested.column?.contains(item) && nested.state.sel.has(Number(item.dataset.columnIndex))
      : item.hasAttribute('data-index') && pane.sel.has(Number(item.dataset.index));
    item.classList.toggle('selected', !!selected);
  });
  updateStatus(pane, isRight ? 'right-status-count' : 'status-count', isRight ? null : 'status-selection');
}

function selectedEntriesForPane(pane) {
  const column = activeColumnSelection(pane);
  if (column && !column.state) return [column.entry];
  const state = column?.state || pane;
  return [...(state.sel || [])].sort((a,b) => a-b).map(index => state.entries?.[index]).filter(Boolean);
}

function applyMouseFileSelection(e, index, tabOrPane) {
  const sel = tabOrPane.sel ||= new Set();
  tabOrPane._keyboardRange = null;
  if (e.shiftKey && tabOrPane.lastIdx >= 0) {
    const start = Math.min(tabOrPane.lastIdx, index);
    const end = Math.max(tabOrPane.lastIdx, index);
    if (!e.ctrlKey && !(IS_MAC && e.metaKey)) sel.clear();
    for (let i = start; i <= end; i++) sel.add(i);
  } else if (e.ctrlKey || (IS_MAC && e.metaKey)) {
    if (sel.has(index)) sel.delete(index);
    else sel.add(index);
    tabOrPane.lastIdx = index;
  } else {
    sel.clear();
    sel.add(index);
    tabOrPane.lastIdx = index;
  }
}

function handleRowClick(e, index, sel, tabOrPane, isRight) {
  if (typeof resetTypeSearch === 'function') resetTypeSearch();
  delete tabOrPane._columnSelection;
  G.lastActivePane = isRight ? 'right' : 'left';
  if (typeof updatePaneFocusUI === 'function') updatePaneFocusUI();
  const listId = isRight ? "right-file-list" : "file-list";
  const list = document.getElementById(listId);
  focusFilePane(list);
  // Read the live pane selection, never a Set captured by an older row render.
  applyMouseFileSelection(e, index, tabOrPane);
  sel = tabOrPane.sel;
  list.querySelectorAll(".file-row, .column-item[data-index]").forEach(row => {
    const idx = parseInt(row.dataset.index);
    if (isNaN(idx)) return;
    row.classList.toggle("selected", sel.has(idx));
  });
  const countId = isRight ? "right-status-count" : "status-count";
  const selId = isRight ? null : "status-selection";
  updateStatus(tabOrPane, countId, selId);
  updatePreviewForSelection();
  if (typeof fileChoiceRefreshSelection === "function") fileChoiceRefreshSelection();
}

function updateStatus(tabOrPane, countId, selId) {
  const entries = tabOrPane.entries || [];
  const sel = tabOrPane.sel || new Set();
  const count = entries.length;
  let txt = count === 1 ? t('status.item', {count: count}) : t('status.items', {count: count});
  const selected = selectedEntriesForPane(tabOrPane);
  if (selected.length > 0) {
    const dirs = selected.filter(f => f.is_dir).length;
    const files = selected.filter(f => !f.is_dir).length;
    const totalSize = selected.reduce((s, f) => s + (f.size||0), 0);
    let parts = [];
    if (dirs) parts.push(dirs === 1 ? t('status.folder', {count: dirs}) : t('status.folders', {count: dirs}));
    if (files) parts.push(files === 1 ? t('status.file', {count: files}) : t('status.files', {count: files}));
    if (totalSize > 0) parts.push(fmtSize(totalSize));
    txt += " \u00b7 " + parts.join(", ");
  }
  document.getElementById(countId).textContent = txt;
  if (selId) document.getElementById(selId).textContent = "";
  const activePane = (G.dualOn && G.lastActivePane === 'right') ? G.rp : getTab();
  const activeSelected = activePane ? selectedEntriesForPane(activePane) : selected;
  const hasSel = activeSelected && activeSelected.length > 0;
  document.body.dataset.hasSelection = hasSel ? "true" : "false";
  const selPill = document.getElementById("cmd-selection-pill");
  if (selPill) {
    selPill.hidden = !hasSel;
    selPill.textContent = hasSel ? `已选 ${activeSelected.length} 项` : "";
  }
}

function getSelectedPaths(isRight) {
  if (typeof isRight !== 'boolean') isRight = G.dualOn && G.lastActivePane === 'right';
  const tabOrPane = isRight ? G.rp : getTab();
  return selectedEntriesForPane(tabOrPane);
}

function selectAll(isRight) {
  if (typeof resetTypeSearch === 'function') resetTypeSearch();
  if (typeof isRight !== 'boolean') isRight = G.dualOn && G.lastActivePane === 'right';
  const tabOrPane = isRight ? G.rp : getTab();
  const target = activeColumnSelection(tabOrPane)?.state || tabOrPane;
  const entries = target.entries || [];
  const sel = target.sel ||= new Set();
  sel.clear();
  entries.forEach((_, i) => sel.add(i));
  if (target !== tabOrPane) { paintColumnSelection(tabOrPane, isRight); updatePreviewForSelection(); return; }
  if (isRight) renderFiles(tabOrPane, "right-file-list", "right-status-count", null, true);
  else { renderFiles(tabOrPane, "file-list", "status-count", "status-selection"); updatePreviewForSelection(); }
  if (typeof fileChoiceRefreshSelection === "function") fileChoiceRefreshSelection();
}

async function updateCloudStatus(listEl, entries) {
  const cloudEntries = entries.filter(e => {
    const pl = e.path.toLowerCase();
    return pl.includes("onedrive") || pl.includes("google drive") || pl.includes("my drive") || pl.includes("dropbox");
  });
  for (const ent of cloudEntries.slice(0, 100)) {
    try {
      const status = await call("get_cloud_status", { path: ent.path });
      if (status && status !== "none") {
        const row = listEl.querySelector('[data-path="' + CSS.escape(ent.path) + '"]');
        if (row) {
          const nameEl = row.querySelector('.row-fname') || row.querySelector('.row-name');
          if (nameEl && !nameEl.querySelector('.cloud-icon')) {
            const svg = getCloudStatusSvg(status);
            const span = document.createElement('span');
            span.className = 'cloud-icon';
            span.innerHTML = svg;
            span.title = getCloudStatusLabel(status);
            span.style.cssText = 'margin-left:4px;vertical-align:middle;';
            nameEl.appendChild(span);
          }
        }
      }
    } catch (e) {}
  }
}

function getCloudStatusSvg(status) {
  switch (status) {
    case "synced":
      return '<svg width="12" height="12" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="6.5" stroke="#107c10" stroke-width="1.2"/><path d="M5 8l2 2 4-4" stroke="#107c10" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    case "online_only":
      return '<svg width="12" height="12" viewBox="0 0 16 16" fill="none"><path d="M4 5.5a4.5 4.5 0 0 1 8 0c1.4.5 2.5 1.8 2.5 3.5 0 2-1.5 3.5-3.5 3.5H5c-2 0-3.5-1.5-3.5-3.5 0-1.2.6-2.2 1.5-2.8" stroke="#0078d4" stroke-width="1.1" fill="none"/><path d="M6.5 9h3" stroke="#0078d4" stroke-width="1.2" stroke-linecap="round"/></svg>';
    case "syncing":
      return '<svg width="12" height="12" viewBox="0 0 16 16" fill="none"><path d="M2 8a6 6 0 0 1 10.2-4.3" stroke="#0078d4" stroke-width="1.3" stroke-linecap="round"/><path d="M14 8a6 6 0 0 1-10.2 4.3" stroke="#0078d4" stroke-width="1.3" stroke-linecap="round"/><path d="M12 2v2.5h-2.5" stroke="#0078d4" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 14v-2.5h2.5" stroke="#0078d4" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    case "locally_available":
      return '<svg width="12" height="12" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="6.5" stroke="#8a8886" stroke-width="1.2"/><path d="M5 8l2 2 4-4" stroke="#8a8886" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    default:
      return '';
  }
}

function getCloudStatusLabel(status) {
  switch (status) {
    case "synced": return t('cloud.synced');
    case "online_only": return t('cloud.onlineOnly');
    case "syncing": return t('cloud.syncing');
    case "locally_available": return t('cloud.locallyAvailable');
    default: return status;
  }
}
