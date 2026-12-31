// pane.js — preview pane + dual pane

function convertFileSrc(filePath) {
  if(typeof isDevicePath==='function'&&isDevicePath(filePath))return deviceBrowser.cachedSource(filePath);
  const converter = window.__TAURI_INTERNALS__?.convertFileSrc || window.__TAURI__?.core?.convertFileSrc;
  if (converter) {
    try { return converter(filePath); } catch (e) {}
  }
  if (window.__TAURI_INTERNALS__) {
    const path = filePath.replace(/\\/g, '/');
    return 'https://asset.localhost/' + encodeURIComponent(path).replace(/%3A/g, ':').replace(/%2F/g, '/');
  }
  return filePath;
}

// --- preview pane ---
let _previewRequestToken = 0;
let _previewedFile = null;
// --- preview volume ---
function previewVolumePercent() {
  const value = Number(G.settings && G.settings.previewVolume);
  if (!Number.isFinite(value)) return 100;
  return Math.min(100, Math.max(0, Math.round(value)));
}

function previewVolumeGain(percent) {
  return typeof RHFilesVolume !== 'undefined'
    ? RHFilesVolume.percentToGain(percent)
    : Math.min(100, Math.max(0, Number(percent) || 0)) / 100;
}

function previewVolumeFromGain(gain) {
  return typeof RHFilesVolume !== 'undefined'
    ? RHFilesVolume.gainToPercent(gain)
    : Math.round(Math.min(1, Math.max(0, Number(gain) || 0)) * 100);
}

function setPreviewVolume(percent, options) {
  const value = Math.min(100, Math.max(0, Math.round(Number(percent) || 0)));
  G.settings.previewVolume = value;
  if (!options || options.persist !== false) saveSettings();
  const label = document.getElementById('settings-preview-volume-value');
  if (label) label.textContent = value + '%';
  const slider = document.getElementById('settings-preview-volume');
  if (slider && Number(slider.value) !== value) slider.value = String(value);
  const gain = previewVolumeGain(value);
  document.querySelectorAll('#preview-content audio, #preview-content video').forEach(el => {
    if (previewVolumeFromGain(el.volume) !== value) el.volume = gain;
  });
}

// Applies the configured default volume to the freshly rendered player, and
// remembers later manual adjustments so the next preview starts at that level.
function applyPreviewVolume() {
  const percent = previewVolumePercent();
  const gain = previewVolumeGain(percent);
  document.querySelectorAll('#preview-content audio, #preview-content video').forEach(el => {
    el.volume = gain;
    if (el.dataset.volumeBound === '1') return;
    el.dataset.volumeBound = '1';
    el.addEventListener('volumechange', () => {
      if (el.isConnected === false) return;
      const next = previewVolumeFromGain(el.volume);
      if (next !== previewVolumePercent()) setPreviewVolume(next, { persist: true });
    });
  });
}

function inspectorModeIcon(mode) {
  return mode === 'disk'
    ? '<svg viewBox="0 0 16 16" fill="none"><path d="M2 12.8h12M3.2 11V8.3h2.2V11M6.9 11V5.7h2.2V11M10.6 11V3h2.2v8" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>'
    : '<svg viewBox="0 0 16 16" fill="none"><rect x="2" y="3" width="12" height="10" rx="1.5" stroke="currentColor" stroke-width="1.2"/><path d="m4.2 10 2.5-2.6 1.9 1.8 1.4-1.4 1.8 2.2" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/></svg>';
}

function setInspectorMode(mode, persistPreviewPreference = false) {
  const next = mode === 'disk' ? 'disk' : mode === 'preview' ? 'preview' : 'closed';
  const wasMode = G.previewOn ? G.inspectorTab : 'closed';
  G.previewOn = next !== 'closed';
  if (G.previewOn) G.inspectorTab = next;
  const pane = document.getElementById("preview-pane");
  const divider = document.getElementById("preview-divider");
  const previewButton = document.getElementById("btn-preview");
  const diskButton = document.getElementById("btn-disk-usage");
  if (G.previewOn) {
    pane.style.display = "flex";
    divider.style.display = "block";
    const savedWidth = parseInt(localStorage.getItem('rhfiles-preview-width') || '300', 10);
    pane.style.width = Math.max(200, Math.min(savedWidth || 300, 500)) + 'px';
  } else {
    togglePreviewFullscreen(false);
    _previewRequestToken++;
    dispose3DPreview();
    _previewedFile = null;
    pane.style.display = "none";
    divider.style.display = "none";
    setPreviewHeader(null);
    const content = document.getElementById("preview-content");
    if (content) content.innerHTML = `<div class="preview-empty">${t('preview.selectFile')}</div>`;
  }

  pane?.classList.toggle('inspector-disk-active', next === 'disk');
  for (const name of ['preview', 'disk']) {
    const active = name === next;
    const view = document.getElementById('inspector-' + name + '-view');
    if (view) {
      view.classList.toggle('active', active);
      view.style.display = active ? 'flex' : 'none';
    }
  }
  previewButton?.classList.toggle('active', next === 'preview');
  diskButton?.classList.toggle('active', next === 'disk');
  const modeLabel = document.getElementById('inspector-mode-label');
  if (modeLabel) {
    const labelKey = next === 'disk' ? 'diskUsage.tab' : 'preview.title';
    modeLabel.dataset.i18n = labelKey;
    modeLabel.textContent = t(labelKey);
  }
  const modeMark = document.getElementById('inspector-mode-mark');
  if (modeMark) modeMark.innerHTML = inspectorModeIcon(next);

  if (wasMode === 'preview' && next !== 'preview') {
    window.RHPreviewMedia?.dispose();
    window.RHPreviewPdf?.dispose();
    _previewRequestToken++;
    dispose3DPreview();
  }
  if (wasMode === 'disk' && next !== 'disk' && typeof pauseDiskUsageAnalysis === 'function') {
    pauseDiskUsageAnalysis();
  }
  if (persistPreviewPreference && G.settings) {
    G.settings.previewDefaultOpen = next === 'preview';
    saveSettings();
  }
  if (next === 'preview') updatePreviewForSelection();
}

function setPreviewPaneVisible(visible, persist) {
  if (visible) setInspectorMode(G.inspectorTab === 'disk' ? 'disk' : 'preview', persist !== false);
  else setInspectorMode('closed', persist !== false);
}

function restorePreviewPane() {
  setInspectorMode(G.previewOn ? 'preview' : 'closed', false);
}

function togglePreviewPane() {
  if (G.previewOn && G.inspectorTab === 'preview') setInspectorMode('closed', true);
  else setInspectorMode('preview', true);
}

function closeInspector() {
  setInspectorMode('closed', false);
}

function switchInspectorTab(tab) {
  setInspectorMode(tab === 'disk' ? 'disk' : 'preview', false);
}

function togglePreviewFullscreen(force) {
  const pane = document.getElementById('preview-pane');
  if (!pane) return;
  const shouldOpen = typeof force === 'boolean'
    ? force
    : !document.body.classList.contains('preview-fullscreen-active');
  if (shouldOpen && !G.previewOn) setPreviewPaneVisible(true);
  document.body.classList.toggle('preview-fullscreen-active', shouldOpen);
  pane.classList.toggle('fullscreen-preview', shouldOpen);
  window.RHPreviewPdf?.fullscreen(shouldOpen);
  const button = document.getElementById('preview-fullscreen');
  if (button) {
    const label = t(shouldOpen ? 'preview.exitFullscreen' : 'preview.fullscreen');
    button.title = label;
    button.setAttribute('aria-label', label);
    button.classList.toggle('active', shouldOpen);
  }
}

function setPreviewDefaultOpen(enabled) {
  G.settings.previewDefaultOpen = !!enabled;
  saveSettings();
  if (enabled) setInspectorMode('preview', false);
  else if (G.previewOn && G.inspectorTab === 'preview') setInspectorMode('closed', false);
}

function previewSelected(isRight) {
  if (typeof isRight === 'boolean') G.lastActivePane = isRight ? 'right' : 'left';
  setInspectorMode('preview', true);
}

function toggleQuickPreview(isRight) {
  if (G.previewOn && G.inspectorTab === 'preview') setPreviewPaneVisible(false);
  else previewSelected(isRight);
}

function setPreviewHeader(file, extraMeta) {
  _previewedFile = file || null;
  const name = document.getElementById('preview-file-name');
  const open = document.getElementById('preview-open');
  if (name) {
    name.textContent = file ? file.name : '';
    name.title = file ? file.path : '';
  }
  if (open) {
    open.style.display = file ? 'flex' : 'none';
    open.title = file ? t('preview.open') : t('ctx.open');
    open.setAttribute('aria-label', open.title);
  }
  renderPreviewMetaCard(file, extraMeta || {});
}

function renderPreviewMetaCard(file, extraMeta) {
  const card = document.getElementById('preview-meta-card');
  const grid = document.getElementById('preview-meta-grid');
  const actions = document.getElementById('preview-quick-actions');
  if (!card || !grid || !actions) return;
  if (!file) {
    card.hidden = true;
    grid.innerHTML = '';
    actions.innerHTML = '';
    return;
  }
  card.hidden = false;
  const extUpper = file.is_dir ? 'DIR' : String(file.extension || 'FILE').toUpperCase();
  const sizeLabel = file.is_dir
    ? (extraMeta.itemCount != null ? `${extraMeta.itemCount} 项` : '目录')
    : fmtSize(file.size || 0);
  const specLabel = extraMeta.lineEndings
    ? `UTF-8 · ${extraMeta.lineEndings} · ${extraMeta.lineCount || 1}行`
    : (file.modified || '-');
  const gitState = G.gitStatus && (G.gitStatus[file.name] || G.gitStatus[file.path]);
  const gitLabel = gitState === 'M' ? 'M 已修改'
    : gitState === 'A' ? 'A 新增'
    : gitState === '?' ? '? 未跟踪'
    : (G.gitBranch ? `✓ ${G.gitBranch}` : '本地文件');
  const gitClass = gitState === 'M' ? 'git-modified' : gitState === 'A' ? 'git-added' : '';

  grid.innerHTML =
    `<div class="preview-meta-row"><span class="preview-meta-key">规格</span><span class="preview-meta-val mono">${esc(extUpper)} · ${esc(sizeLabel)}</span></div>` +
    `<div class="preview-meta-row"><span class="preview-meta-key">${extraMeta.lineEndings ? '编码' : '修改'}</span><span class="preview-meta-val mono">${esc(specLabel)}</span></div>` +
    `<div class="preview-meta-row"><span class="preview-meta-key">状态</span><span class="preview-meta-val mono ${gitClass}">${esc(gitLabel)}</span></div>`;

  actions.innerHTML = '';
  const isRight = G.lastActivePane === 'right';
  if (!file.is_dir && typeof mediaConversionKind === 'function' && mediaConversionKind(file)) {
    const convBtn = document.createElement('button');
    convBtn.type = 'button';
    convBtn.className = 'preview-chip accent';
    convBtn.textContent = '⚡ FFmpeg 转换';
    RHFilesUI.listen(convBtn,'click', () => showMediaConvertDialog(file, isRight),undefined,"src.js.pane.renderPreviewMetaCard.ef721964dcdb");
    actions.appendChild(convBtn);
  }
  const extLow = String(file.extension || '').toLowerCase();
  if (!file.is_dir && ['zip','7z','rar','tar','gz','bz2','xz'].includes(extLow) && typeof extractArchiveTo === 'function') {
    const extBtn = document.createElement('button');
    extBtn.type = 'button';
    extBtn.className = 'preview-chip accent';
    extBtn.textContent = '📦 解压到当前';
    RHFilesUI.listen(extBtn,'click', () => {
      const parentDir = typeof parentFolderPath === 'function' ? parentFolderPath(file.path) : getTab()?.path;
      if (parentDir) extractArchiveTo(file, parentDir);
    },undefined,"src.js.pane.renderPreviewMetaCard.66d4ad1e9f5d");
    actions.appendChild(extBtn);
  }
  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'preview-chip';
  copyBtn.textContent = '📋 复制路径';
  RHFilesUI.listen(copyBtn,'click', () => {
    if (typeof copyPathFromMenu === 'function') copyPathFromMenu(file.path);
  },undefined,"src.js.pane.renderPreviewMetaCard.a611321b58a5");
  actions.appendChild(copyBtn);

  const propBtn = document.createElement('button');
  propBtn.type = 'button';
  propBtn.className = 'preview-chip';
  propBtn.textContent = '🔍 属性';
  RHFilesUI.listen(propBtn,'click', () => {
    if (typeof showPropertiesDialog === 'function') showPropertiesDialog(file.path);
  },undefined,"src.js.pane.renderPreviewMetaCard.beda6809e7a5");
  actions.appendChild(propBtn);
}

function openPreviewedFile() {
  const file = _previewedFile;
  if (!file) return;
  if (file.is_dir) {
    if (G.lastActivePane === 'right') rpNavigateTo(file.path);
    else navigateTo(file.path);
  } else {
    openFileHandler(file.path);
  }
}

function previewRequestIsCurrent(token, path, isRight) {
  if (token !== _previewRequestToken || !G.previewOn || G.inspectorTab !== 'preview') return false;
  if ((G.lastActivePane === 'right') !== isRight) return false;
  const selected = getSelectedPaths(isRight);
  return selected.length === 1 && selected[0].path === path;
}

async function updatePreviewForSelection() {
  if (!G.previewOn || G.inspectorTab !== 'preview') return;
  resetTextPreview();
  window.RHPreviewMedia?.dispose();
  window.RHPreviewPdf?.dispose();
  dispose3DPreview();
  const isRight = G.lastActivePane === 'right';
  const sel = getSelectedPaths(isRight);
  if (sel.length !== 1) {
    _previewRequestToken++;
    setPreviewHeader(null);
    document.getElementById("preview-content").innerHTML = `<div class="preview-empty">${t('preview.selectFile')}</div>`;
    return;
  }
  const file = sel[0];
  if(file.recycle_id){_previewRequestToken++;setPreviewHeader(null);document.getElementById('preview-content').innerHTML='<div class="preview-empty">'+esc(recycleText('restoreFirst'))+'</div>';return;}
  if(file.is_recycle_entry||(typeof isRecyclePath==='function'&&isRecyclePath(file.path))){
    _previewRequestToken++;
    setPreviewHeader(file);
    const hint=String(_lang||'').startsWith('zh')?'双击打开此设备的远程回收站':'Double-click to open this device’s remote Recycle Bin';
    document.getElementById('preview-content').innerHTML='<div style="text-align:center;padding:24px 16px;color:var(--text-3);">'+
      '<div style="display:flex;justify-content:center;margin-bottom:8px;">'+bigFileIcon(file,48)+'</div>'+
      '<div style="font-size:14px;color:var(--text-2);margin:4px 0;">'+esc(file.name)+'</div>'+
      '<div style="font-size:12px;color:var(--text-4);margin-top:6px;">'+esc(hint)+'</div></div>';
    return;
  }
  const requestToken = ++_previewRequestToken;
  setPreviewHeader(file);
  document.getElementById("preview-content").innerHTML = `<div class="preview-empty preview-loading">${t('preview.loading')}</div>`;
  const ext = (file.extension || "").toLowerCase();
  if (file.is_dir) {
    try {
      const dirEntries = await call("list_dir", { path: file.path, filter: "" });
      if (!previewRequestIsCurrent(requestToken, file.path, isRight)) return;
      renderPreviewMetaCard(file, { itemCount: dirEntries.length });
      const preview = dirEntries.slice(0, 20);
      document.getElementById("preview-content").innerHTML =
        '<div style="text-align:center;padding:12px;">' +
        '<div style="font-size:36px;">' + bigFileIcon(file) + '</div>' +
        '<div style="font-size:14px;color:var(--text-2);margin:4px 0;">' + esc(file.name) + '</div>' +
        '<div style="font-size:11px;color:var(--text-4);margin-bottom:8px;">' + t('group.items', {count: dirEntries.length}) + '</div>' +
        '<div style="text-align:left;font-size:11px;color:var(--text-3);">' +
        preview.map(e => '<div style="padding:2px 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' +
          (e.is_dir ? '&#128193; ' : '&#128196; ') + esc(e.name) + '</div>').join("") +
        (dirEntries.length > 20 ? '<div style="color:var(--text-4);">' + t('nav.moreTabs', {count: dirEntries.length - 20}) + '</div>' : '') +
        '</div></div>';
    } catch (e) {
      if (!previewRequestIsCurrent(requestToken, file.path, isRight)) return;
      document.getElementById("preview-content").innerHTML = `<div style="text-align:center;padding:20px;color:var(--text-3);">
        <div style="font-size:48px;">${bigFileIcon(file)}</div>
        <div style="margin-top:8px;font-size:14px;color:var(--text-2);">${esc(file.name)}</div>
      </div>`;
    }
    return;
  }
  if (typeof isDevicePath==='function'&&isDevicePath(file.path)) {
    try{await deviceBrowser.source(file.path);}catch(error){if(previewRequestIsCurrent(requestToken,file.path,isRight))document.getElementById('preview-content').innerHTML='<div class="preview-empty">'+esc(String(error))+'</div>';return;}
    if(!previewRequestIsCurrent(requestToken,file.path,isRight))return;
  }
  if (ext === "lnk") {
    try {
      const scData = await call("read_shortcut", { path: file.path });
      if (!previewRequestIsCurrent(requestToken, file.path, isRight)) return;
      document.getElementById("preview-content").innerHTML =
        '<div style="padding:16px;">' +
        '<div style="font-size:36px;text-align:center;">' + bigFileIcon(file) + '</div>' +
        '<div style="text-align:center;font-size:14px;color:var(--text-2);margin:4px 0;">' + esc(file.name) + '</div>' +
        '<div style="margin-top:12px;font-size:11px;">' +
        '<div class="props-row"><span class="props-label">' + t('preview.target') + '</span><span class="props-value">' + esc(scData && scData.target ? scData.target : t('properties.unknown')) + '</span></div>' +
        '<div class="props-row"><span class="props-label">' + t('preview.args') + '</span><span class="props-value">' + esc(scData && scData.args ? scData.args : "") + '</span></div>' +
        '<div class="props-row"><span class="props-label">' + t('preview.workDir') + '</span><span class="props-value">' + esc(scData && scData.work_dir ? scData.work_dir : "") + '</span></div>' +
        '</div></div>';
    } catch (e) {
      if (!previewRequestIsCurrent(requestToken, file.path, isRight)) return;
      document.getElementById("preview-content").innerHTML = `<div class="preview-empty">${t('preview.noPreview')}</div>`;
    }
    return;
  }
  let is_pdf = ext === "pdf";
  let is_image = ['png','jpg','jpeg','gif','bmp','webp','ico','tiff','tif','avif'].includes(ext);
  let is_audio = ['mp3','wav','flac','ogg','aac','wma','m4a'].includes(ext);
  let is_video = ['mp4','mkv','avi','webm','mov','wmv','m4v'].includes(ext);
  if (MODEL_PREVIEW_EXTENSIONS.has(ext)) {
    await renderModelPreview(file, ext, requestToken, isRight);
    return;
  }
  if (is_image) {
    document.getElementById("preview-content").innerHTML = renderImagePreview(convertFileSrc(file.path), file.name, true);
    return;
  }
  if (is_pdf) {
    RHPreviewPdf.mount(file,()=>previewRequestIsCurrent(requestToken,file.path,isRight));
    return;
  }
  if (is_audio || is_video) {
    RHPreviewMedia.mount(file, is_video, convertFileSrc(file.path));
    applyPreviewVolume();
    return;
  }
  if (ext === "rtf") {
    try {
      const html = await call("rtf_to_html", { path: file.path });
      if (!previewRequestIsCurrent(requestToken, file.path, isRight)) return;
      document.getElementById("preview-content").innerHTML =
        '<div style="text-align:center;padding:8px;">' +
        '<div style="font-size:36px;color:#2b579a">&#128196;</div>' +
        '<div style="margin-top:4px;font-size:14px;color:var(--text-2)">' + esc(file.name) + '</div>' +
        '</div>' +
        '<div class="rtf-preview" style="padding:8px;font-size:12px;line-height:1.5;border-top:1px solid var(--border);">' + html + '</div>';
    } catch (e) {
      if (!previewRequestIsCurrent(requestToken, file.path, isRight)) return;
      document.getElementById("preview-content").innerHTML = `<div class="preview-empty">${t('alert.rtfPreviewFailed')}</div>`;
    }
    return;
  }
  if (ext === "docx") {
    try {
      const html = await call("docx_to_text", { path: file.path });
      if (!previewRequestIsCurrent(requestToken, file.path, isRight)) return;
      document.getElementById("preview-content").innerHTML =
        '<div style="text-align:center;padding:8px;">' +
        '<div style="font-size:36px;color:#2b579a">&#128196;</div>' +
        '<div style="margin-top:4px;font-size:14px;color:var(--text-2)">' + esc(file.name) + '</div>' +
        '</div>' +
        '<div class="docx-preview" style="padding:8px;font-size:12px;line-height:1.5;border-top:1px solid var(--border);">' + html + '</div>';
    } catch (e) {
      if (!previewRequestIsCurrent(requestToken, file.path, isRight)) return;
      document.getElementById("preview-content").innerHTML = `<div class="preview-empty">${t('alert.docxPreviewFailed')}</div>`;
    }
    return;
  }
  try {
    const preview = await call("read_file_preview", { path: file.path });
    if (!previewRequestIsCurrent(requestToken, file.path, isRight)) return;
    const content = document.getElementById("preview-content");
    if (preview.preview_type === "image" && preview.image_data) {
      content.innerHTML = renderImagePreview(preview.image_data, file.name);
    } else if (preview.preview_type === "text" && preview.text_content != null) {
      const extL = (file.extension || "").toLowerCase();
      const lineEndings = preview.text_content.includes("\r\n") ? "CRLF" : "LF";
      const lineCount = preview.text_content.split("\n").length;
      renderPreviewMetaCard(file, { lineEndings, lineCount });
      content.innerHTML = renderTextPreview(preview.text_content, extL, file.name);
      if (extL === 'json') mountJsonPreview(content, preview, file, requestToken, isRight);
      else if (isHtmlPreviewExt(extL)) mountHtmlPreview(content, preview, file, requestToken, isRight);
    } else {
      content.innerHTML = `<div class="preview-empty">
        <div style="font-size:48px;">${bigFileIcon(file)}</div>
        <div style="margin-top:8px;font-size:14px;color:var(--text-2);">${esc(file.name)}</div>
        <div style="margin-top:4px;color:var(--text-4);">${fmtSize(preview.size)}</div>
        <div style="margin-top:12px;color:var(--text-4);">${t('preview.binary')}</div>
      </div>`;
    }
  } catch (e) {
    if (!previewRequestIsCurrent(requestToken, file.path, isRight)) return;
    document.getElementById("preview-content").innerHTML = `<div class="preview-empty">${t('preview.noPreview')}</div>`;
  }
}

// --- dual pane ---
let _tabBarAnchor = null;
let _toolbarAnchor = null;
let _searchBoxAnchor = null;
let _previewAutoClosedForDual = false;

function arrangeDualPaneChrome(enabled) {
  const tabBar = document.getElementById('tab-bar');
  const toolbar = document.getElementById('main-toolbar');
  const commandBar = document.getElementById('command-bar');
  const paneLeft = document.getElementById('pane-left');
  if (!tabBar || !toolbar || !paneLeft) return;
  if (enabled) {
    if (!_tabBarAnchor) {
      _tabBarAnchor = document.createComment('rhfiles-tab-bar-home');
      tabBar.parentNode.insertBefore(_tabBarAnchor, tabBar);
    }
    if (!_toolbarAnchor) {
      _toolbarAnchor = document.createComment('rhfiles-toolbar-home');
      toolbar.parentNode.insertBefore(_toolbarAnchor, toolbar);
    }
    paneLeft.insertBefore(toolbar, paneLeft.firstChild);
    paneLeft.insertBefore(tabBar, toolbar);
    const searchBox = toolbar.querySelector('.search-box');
    if (searchBox && commandBar) {
      if (!_searchBoxAnchor) {
        _searchBoxAnchor = document.createComment('rhfiles-search-box-home');
        searchBox.parentNode.insertBefore(_searchBoxAnchor, searchBox);
      }
      commandBar.insertBefore(searchBox, commandBar.querySelector('.cmd-stretch'));
      searchBox.classList.add('dual-global-search');
    }
  } else {
    if (_tabBarAnchor?.parentNode) _tabBarAnchor.parentNode.insertBefore(tabBar, _tabBarAnchor.nextSibling);
    if (_toolbarAnchor?.parentNode) _toolbarAnchor.parentNode.insertBefore(toolbar, _toolbarAnchor.nextSibling);
    const searchBox = commandBar?.querySelector('.search-box');
    if (searchBox && _searchBoxAnchor?.parentNode) {
      _searchBoxAnchor.parentNode.insertBefore(searchBox, _searchBoxAnchor.nextSibling);
      searchBox.classList.remove('dual-global-search');
    }
  }
}

function setDualPaneOrientation(orientation) {
  G.settings.dualPaneOrientation = orientation === 'horizontal' ? 'horizontal' : 'vertical';
  saveSettings();
  const container = document.getElementById('pane-container');
  container?.classList.toggle('horizontal-panes', G.settings.dualPaneOrientation === 'horizontal');
  document.getElementById('pane-divider')?.classList.toggle('horizontal-divider', G.settings.dualPaneOrientation === 'horizontal');
  if (G.dualOn) restoreDualPaneSplit();
}

function restoreDualPaneSplit() {
  const rightPane = document.getElementById('pane-right');
  if (!rightPane) return;
  const ratio = Math.max(.25, Math.min(.75, Number(localStorage.getItem('rhfiles-dual-split') || .5)));
  if (G.settings.dualPaneOrientation === 'horizontal') {
    rightPane.style.width = '';
    rightPane.style.height = (ratio * 100) + '%';
    rightPane.style.flex = `0 0 ${ratio * 100}%`;
  } else {
    rightPane.style.height = '';
    rightPane.style.width = (ratio * 100) + '%';
    rightPane.style.flex = `0 0 ${ratio * 100}%`;
  }
}

function activatePane(side) {
  G.lastActivePane = G.dualOn && side === 'right' ? 'right' : 'left';
  updatePaneFocusUI();
  updateSearchScopeUI();
  updatePreviewForSelection();
  if (typeof scheduleFileDialogIntegrationSync === 'function') scheduleFileDialogIntegrationSync();
}

function toggleDualPane(force) {
  G.dualOn = typeof force === 'boolean' ? force : !G.dualOn;
  const rightPane = document.getElementById("pane-right");
  const divider = document.getElementById("pane-divider");
  const btn = document.getElementById("btn-dual");
  if (G.dualOn) {
    if (!G.rpInitialized) {
      const initialRightPath = getTab()?.path === 'home://' ? (G.homeDirPath || FS_ROOT) : (getTab()?.path || FS_ROOT);
      G.rp.path = initialRightPath;
      G.rp.history = [initialRightPath];
      G.rp.histIdx = 0;
      G.rpInitialized = true;
    }
    document.body.classList.add('dual-pane-active');
    arrangeDualPaneChrome(true);
    rightPane.style.display = "flex";
    divider.style.display = "block";
    btn.style.background = "var(--accent-light)";
    btn.style.color = "var(--accent)";
    if (G.previewOn && window.innerWidth < 1100) {
      _previewAutoClosedForDual = true;
      setPreviewPaneVisible(false, false);
    }
    setDualPaneOrientation(G.settings.dualPaneOrientation);
    restoreDualPaneSplit();
    if (G.rp.history.length === 0) {
      G.rp.history = [G.rp.path];
      G.rp.histIdx = 0;
    }
    rpNavigateTo(G.rp.path, false);
  } else {
    arrangeDualPaneChrome(false);
    document.body.classList.remove('dual-pane-active');
    G.lastActivePane = 'left';
    rightPane.style.display = "none";
    divider.style.display = "none";
    btn.style.background = "";
    btn.style.color = "";
    if (_previewAutoClosedForDual && !G.previewOn) setPreviewPaneVisible(true, false);
    _previewAutoClosedForDual = false;
  }
  renderTabs();
  updatePaneFocusUI();
  renderFiles(getTab(), "file-list", "status-count", "status-selection");
}

function updatePaneFocusUI() {
  syncSearchPane();
  const rightActive = G.dualOn && G.lastActivePane === 'right';
  document.getElementById('pane-left')?.classList.toggle('active-pane', !rightActive);
  document.getElementById('pane-right')?.classList.toggle('active-pane', rightActive);
  if (typeof syncDiskUsageWithActiveFolder === 'function') {
    queueMicrotask(() => syncDiskUsageWithActiveFolder(undefined, rightActive));
  }
}

let _rpNavigationToken = 0;
async function rpNavigateTo(path, pushHistory) {
  const pane = G.rp;
  resetPaneSearch(pane);
  pane._archiveToken = (pane._archiveToken || 0) + 1;
  pane._refreshToken = (pane._refreshToken || 0) + 1;
  pane._archiveOpening = null;
  pane.archivePath = null;
  const navigationToken = ++_rpNavigationToken;
  if (pushHistory === undefined) pushHistory = true;
  path = normalizeWindowsPathInput(path);
  if(typeof isRecyclePath==='function'&&isRecyclePath(path))return navigateRecycleLocation(pane,pushHistory,true,path);
  if (!(pane.entries || []).length) renderNavigationLoading(path, true);
  try {
    if(IS_MAC&&networkLocations.isMacSmbPath(path)){
      path=await networkLocations.resolveMacSmbPath(path);
      if(navigationToken!==_rpNavigationToken||pane!==G.rp)return false;
    }
    let entries = await withTimeout(
      typeof listPathEntriesWithDeviceRecycle === 'function'
        ? listPathEntriesWithDeviceRecycle(path, "")
        : listPathEntries(path, ""),
      typeof isDevicePath==='function'&&isDevicePath(path)?50000:10000,
      t('nav.folderLoadTimedOut'),
    );
    if (navigationToken !== _rpNavigationToken || pane !== G.rp) return false;
    entries = entries.filter(entryVisible);
    entries = sortEntriesList(entries, pane.sortF, pane.sortAsc);
    pane.entries = entries;
    if (pushHistory && path !== pane.path) {
      pane.history = pane.history.slice(0, pane.histIdx + 1);
      pane.history.push(path);
      pane.histIdx = pane.history.length - 1;
    }
    pane.path = path;
    pane._loaded = true;
    if (typeof syncDiskUsageWithActiveFolder === 'function') syncDiskUsageWithActiveFolder(path, true);
    pane.sel.clear();
    pane.lastIdx = -1;
    document.getElementById("right-path-input").value = path;
    renderBreadcrumb(path, "right-breadcrumb", "right-bc-dropdown", "right-path-input", true);
    renderFiles(pane, "right-file-list", "right-status-count", null, true);
    renderRightTabs();
    saveTabState();
    if (typeof updateFavoriteButtons === 'function') updateFavoriteButtons();
    updateSidebarSelection();
    if (typeof scheduleFileDialogIntegrationSync === 'function') scheduleFileDialogIntegrationSync();
    return true;
  } catch (e) {
    if (navigationToken !== _rpNavigationToken || pane !== G.rp) return false;
    pane._loaded = false;
    renderNavigationError(path, e, true);
    return false;
  }
}

function paneGoBack(pane) {
  if (pane === "right" && G.rp.histIdx > 0) { G.rp.histIdx--; rpNavigateTo(G.rp.history[G.rp.histIdx], false); }
}
function paneGoForward(pane) {
  if (pane === "right" && G.rp.histIdx < G.rp.history.length - 1) { G.rp.histIdx++; rpNavigateTo(G.rp.history[G.rp.histIdx], false); }
}
function paneGoUp(pane) {
  if (pane === "right") {
    if(typeof isRecyclePath==='function'&&isRecyclePath(G.rp.path))return rpNavigateTo(FS_ROOT);
    if (G.rp.archivePath) return goUpArchive(true);
    try { call("parent_path", { path: G.rp.path }).then(parent => { if (parent) rpNavigateTo(parent); }); } catch (e) {}
  }
}
function paneSortBy(pane, field) {
  if (pane === "right") {
    if(typeof isRecyclePath==='function'&&isRecyclePath(G.rp.path)){const state=recycleModel(G.rp),key=({modified:'deletedAt',created:'deletedAt',type:'itemType'})[field]||field;return recycleSetSort(key,state.sort===key?!state.descending:false,G.rp);}
    if (G.rp.sortF === field) G.rp.sortAsc = !G.rp.sortAsc;
    else { G.rp.sortF = field; G.rp.sortAsc = true; }
    sortStateEntries(G.rp, G.rp.sortF, G.rp.sortAsc);
  }
  updateSortArrows();
  renderFiles(G.rp, "right-file-list", "right-status-count", null, true);
  saveTabState();
}

// --- resizable panes ---
RHFilesUI.listen(document,"mousedown", e => {
  if (e.target.id === "pane-divider") startResize(e, "pane-container", "pane-left", "pane-right");
  if (e.target.id === "preview-divider") startResize(e, "main-area", "pane-container", "preview-pane");
},undefined,"src.js.pane.top.62456ff266d1");

function startResize(e, containerId, leftId, rightId) {
  e.preventDefault();
  const container = document.getElementById(containerId);
  const rightEl = document.getElementById(rightId);
  const horizontal = containerId === 'pane-container' && G.settings.dualPaneOrientation === 'horizontal';
  const startPointer = horizontal ? e.clientY : e.clientX;
  const startRightSize = horizontal ? rightEl.getBoundingClientRect().height : rightEl.getBoundingClientRect().width;
  const containerSize = horizontal ? container.clientHeight : container.clientWidth;
  const onMove = (ev) => {
    const delta = (horizontal ? ev.clientY : ev.clientX) - startPointer;
    const minimum = horizontal ? 150 : 240;
    const newRightSize = Math.max(minimum, Math.min(startRightSize - delta, containerSize - minimum));
    rightEl.style.flex = '0 0 ' + newRightSize + 'px';
    if (horizontal) rightEl.style.height = newRightSize + 'px';
    else rightEl.style.width = newRightSize + 'px';
  };
  const onUp = () => {
    RHFilesUI.remove(document,"mousemove", onMove);
    RHFilesUI.remove(document,"mouseup", onUp);
    if (rightId === 'preview-pane') localStorage.setItem('rhfiles-preview-width', String(Math.round(rightEl.getBoundingClientRect().width)));
    if (rightId === 'pane-right') {
      const size = horizontal ? rightEl.getBoundingClientRect().height : rightEl.getBoundingClientRect().width;
      localStorage.setItem('rhfiles-dual-split', String(size / containerSize));
    }
  };
  RHFilesUI.listen(document,"mousemove", onMove,undefined,"src.js.pane.startResize.9f7eeb060c8c");
  RHFilesUI.listen(document,"mouseup", onUp,undefined,"src.js.pane.startResize.d9d1488ee569");
}

document.addEventListener('DOMContentLoaded', () => {
  RHFilesUI.listen(document.getElementById('pane-left'),'pointerdown', () => activatePane('left'),undefined,"src.js.pane.top.2e48d7a86df0");
  RHFilesUI.listen(document.getElementById('pane-right'),'pointerdown', () => activatePane('right'),undefined,"src.js.pane.top.40b247cebe41");
  RHFilesUI.listen(document.getElementById('pane-divider'),'dblclick', () => {
    localStorage.setItem('rhfiles-dual-split', '.5');
    restoreDualPaneSplit();
  },undefined,"src.js.pane.top.19d323ce63a3");
  RHFilesUI.listen(document.getElementById('btn-dual'),'contextmenu', event => {
    event.preventDefault();
    event.stopPropagation();
    showMenuAt(event.clientX, event.clientY, [
      {label:(G.settings.dualPaneOrientation === 'vertical' ? '\u2713 ' : '') + t('pane.vertical'), action:() => { setDualPaneOrientation('vertical'); if (!G.dualOn) toggleDualPane(true); }},
      {label:(G.settings.dualPaneOrientation === 'horizontal' ? '\u2713 ' : '') + t('pane.horizontal'), action:() => { setDualPaneOrientation('horizontal'); if (!G.dualOn) toggleDualPane(true); }},
      {label:'-'},
      {label:t('pane.resetSplit'), action:() => { localStorage.setItem('rhfiles-dual-split', '.5'); restoreDualPaneSplit(); }},
    ]);
  },undefined,"src.js.pane.top.e5513f8167b3");
  RHFilesUI.listen(document.getElementById('preview-content'),'dblclick', event => {
    if (event.target.closest('.preview-image-stage, video, iframe')) togglePreviewFullscreen();
  },undefined,"src.js.pane.top.c5dc209be627");
});
