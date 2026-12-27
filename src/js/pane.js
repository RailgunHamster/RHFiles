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
let _jsonPreview = null;
let _htmlPreview = null;
const TEXT_PREVIEW_MAX_CHARS = 40000;
const TEXT_PREVIEW_MAX_LINES = 1200;
const IMAGE_PREVIEW_MODES = new Set(['contain', 'cover', 'width', 'actual']);
const MODEL_PREVIEW_EXTENSIONS = new Set(['glb', 'gltf', 'obj', 'fbx', 'stl', 'ply', '3mf']);
const MODEL_PREVIEW_MAX_BYTES = 128 * 1024 * 1024;
let _preview3DModule = null;
let _preview3DModulePromise = null;

async function loadPreview3DModule() {
  if (_preview3DModule || window.RHFiles3D) {
    _preview3DModule = window.RHFiles3D || _preview3DModule;
    return _preview3DModule;
  }
  if (!_preview3DModulePromise) {
    _preview3DModulePromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = new URL('js/preview3d.bundle.js', document.baseURI).href;
      script.async = true;
      script.dataset.rhfilesPreview3d = 'true';
      script.addEventListener('load', () => {
        if (!window.RHFiles3D?.render3DPreview) {
          reject(new Error('3D preview bundle did not expose its API'));
          return;
        }
        _preview3DModule = window.RHFiles3D;
        resolve(_preview3DModule);
      }, {once: true});
      script.addEventListener('error', () => reject(new Error('3D preview bundle could not be loaded')), {once: true});
      document.head.appendChild(script);
    }).catch(error => {
      document.querySelector('script[data-rhfiles-preview3d="true"]')?.remove();
      _preview3DModulePromise = null;
      throw error;
    });
  }
  return _preview3DModulePromise;
}

function dispose3DPreview() {
  _preview3DModule?.dispose3DPreview?.();
}

function modelPreviewErrorMessage(error) {
  switch (error?.code) {
    case 'MODEL_TOO_LARGE': return t('preview.model.tooLarge', {limit: fmtSize(MODEL_PREVIEW_MAX_BYTES)});
    case 'MODEL_TOO_COMPLEX': return t('preview.model.tooComplex');
    case 'MODEL_EMPTY': return t('preview.model.empty');
    case 'WEBGL_UNAVAILABLE': return t('preview.model.webglUnavailable');
    case 'MODEL_UNSUPPORTED': return t('preview.model.unsupported');
    default: return t('preview.model.failed', {error: error?.message || t('properties.unknown')});
  }
}

async function renderModelPreview(file, extension, requestToken, isRight) {
  const content = document.getElementById('preview-content');
  if (Number(file.size) > MODEL_PREVIEW_MAX_BYTES) {
    content.innerHTML = `<div class="preview-empty preview-model-limit">
      <div class="preview-model-limit-icon">3D</div>
      <div>${esc(t('preview.model.tooLarge', {limit: fmtSize(MODEL_PREVIEW_MAX_BYTES)}))}</div>
      <div class="preview-model-limit-detail">${esc(t('preview.model.tooLargeDetail', {size: fmtSize(file.size)}))}</div>
    </div>`;
    return;
  }
  try {
    const module = await loadPreview3DModule();
    if (!previewRequestIsCurrent(requestToken, file.path, isRight)) return;
    await module.render3DPreview({
      container: content,
      extension,
      sourceUrl: convertFileSrc(file.path),
      fileName: file.name,
      isCurrent: () => previewRequestIsCurrent(requestToken, file.path, isRight),
      labels: {
        loading: t('preview.model.loading'),
        parsing: t('preview.model.parsing'),
        reset: t('preview.model.reset'),
        resetTitle: t('preview.model.resetTitle'),
        wireframe: t('preview.model.wireframe'),
        wireframeTitle: t('preview.model.wireframeTitle'),
        rotate: t('preview.model.rotate'),
        rotateTitle: t('preview.model.rotateTitle'),
        play: t('preview.model.play'),
        pause: t('preview.model.pause'),
        animationTitle: t('preview.model.animationTitle'),
        meshes: t('preview.model.meshes'),
        triangles: t('preview.model.triangles'),
        vertices: t('preview.model.vertices'),
        controls: t('preview.model.controls'),
      },
    });
  } catch (error) {
    if (!previewRequestIsCurrent(requestToken, file.path, isRight) || error?.name === 'AbortError') return;
    dispose3DPreview();
    content.innerHTML = `<div class="preview-empty preview-model-error">
      <div class="preview-model-limit-icon">3D</div>
      <div>${esc(modelPreviewErrorMessage(error))}</div>
    </div>`;
  }
}

function truncatePreviewText(value) {
  const source = String(value == null ? '' : value);
  let end = Math.min(source.length, TEXT_PREVIEW_MAX_CHARS);
  let lines = 1;
  for (let i = 0; i < end; i++) {
    if (source.charCodeAt(i) === 10 && ++lines > TEXT_PREVIEW_MAX_LINES) {
      end = i;
      break;
    }
  }
  return { text: source.slice(0, end), truncated: end < source.length, totalChars: source.length };
}

function renderImagePreview(imageData, fileName, sourceIsUrl) {
  const savedMode = IMAGE_PREVIEW_MODES.has(G.settings.imagePreviewMode) ? G.settings.imagePreviewMode : 'contain';
  const modes = ['contain', 'cover', 'width', 'actual'];
  const buttons = modes.map(mode =>
    `<button class="preview-image-mode${mode === savedMode ? ' active' : ''}" data-image-mode="${mode}" onclick="setImagePreviewMode('${mode}')">${esc(t('preview.image.' + mode))}</button>`
  ).join('');
  const source = sourceIsUrl ? imageData : 'data:image/png;base64,' + imageData;
  return `<div class="preview-image-shell">
    <div class="preview-image-toolbar" role="group" aria-label="${esc(t('preview.image.displayMode'))}">${buttons}</div>
    <div class="preview-image-stage mode-${savedMode}"><img crossorigin="anonymous" src="${esc(source)}" alt="${esc(fileName)}" decoding="async"></div>
  </div>`;
}

function setImagePreviewMode(mode) {
  if (!IMAGE_PREVIEW_MODES.has(mode)) return;
  G.settings.imagePreviewMode = mode;
  saveSettings();
  const stage = document.querySelector('#preview-content .preview-image-stage');
  if (stage) stage.className = 'preview-image-stage mode-' + mode;
  document.querySelectorAll('#preview-content .preview-image-mode').forEach(button => {
    button.classList.toggle('active', button.dataset.imageMode === mode);
  });
}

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
  _jsonPreview = null;
  _htmlPreview = null;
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
    const src = convertFileSrc(file.path);
    const previewContent = document.getElementById("preview-content");
    const openBtn = document.createElement("button");
    openBtn.className = "dialog-btn";
    openBtn.style.marginTop = "8px";
    openBtn.textContent = t('btn.openPdf');
    RHFilesUI.listen(openBtn,"click", () => call('open_file', { path: file.path }),undefined,"src.js.pane.updatePreviewForSelection.0ea8088fba4a");
    const container = document.createElement("div");
    container.style.cssText = "text-align:center;padding:12px;";
    container.innerHTML = `<div style="font-size:36px;color:#d32f2f">&#128196;</div>
      <div style="margin-top:4px;font-size:14px;color:var(--text-2)">${esc(file.name)}</div>
      <div style="margin-top:2px;color:var(--text-4)">${fmtSize(file.size)}</div>`;
    container.appendChild(openBtn);
    // The viewer is mounted straight away, but only after the information above
    // has painted: creating it starts a PDF viewer inside this same renderer, and
    // large or scanned documents make that expensive. Deferring keeps the click,
    // the selection and the panel update responsive while the viewer loads in the
    // background, instead of freezing the UI inside the selection handler.
    const mountViewer = () => {
      if (!previewRequestIsCurrent(requestToken, file.path, isRight)) return;
      const frame = document.createElement('iframe');
      frame.src = src;
      frame.style.cssText = "width:100%;height:280px;border:1px solid var(--border);margin-top:8px;border-radius:4px;";
      container.appendChild(frame);
    };
    previewContent.innerHTML = "";
    previewContent.appendChild(container);
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => setTimeout(mountViewer, 0));
    } else {
      setTimeout(mountViewer, 0);
    }
    return;
  }
  if (is_audio) {
    const src = convertFileSrc(file.path);
    document.getElementById("preview-content").innerHTML = `<div style="text-align:center;padding:20px;">
      <div style="font-size:48px">&#127925;</div>
      <div style="margin-top:8px;font-size:14px;color:var(--text-2)">${esc(file.name)}</div>
      <div style="margin-top:4px;color:var(--text-4)">${fmtSize(file.size)}</div>
      <audio controls style="width:100%;margin-top:12px" src="${esc(src)}"></audio>
    </div>`;
    applyPreviewVolume();
    return;
  }
  if (is_video) {
    const src = convertFileSrc(file.path);
    document.getElementById("preview-content").innerHTML = `<div style="text-align:center;padding:12px;">
      <video controls style="width:100%;max-height:300px" src="${esc(src)}"></video>
      <div style="margin-top:4px;font-size:12px;color:var(--text-3)">${esc(file.name)}</div>
    </div>`;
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
  _searchRequestToken++;
  G.searchActive = false;
  G.searchQuery = '';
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

// --- lightweight, dependency-free syntax highlighting ---
// Tokens are escaped one at a time so previewed files can never inject markup.
const PREVIEW_LANGUAGES = Object.freeze({
  js: ['javascript', 'JavaScript', 'code'], jsx: ['javascript', 'JavaScript JSX', 'code'], mjs: ['javascript', 'JavaScript', 'code'], cjs: ['javascript', 'JavaScript', 'code'],
  ts: ['typescript', 'TypeScript', 'code'], tsx: ['typescript', 'TypeScript TSX', 'code'],
  rs: ['rust', 'Rust', 'code'], py: ['python', 'Python', 'code'], pyw: ['python', 'Python', 'code'],
  c: ['c', 'C', 'code'], h: ['c', 'C Header', 'code'], cpp: ['cpp', 'C++', 'code'], cc: ['cpp', 'C++', 'code'], cxx: ['cpp', 'C++', 'code'], hpp: ['cpp', 'C++ Header', 'code'], hxx: ['cpp', 'C++ Header', 'code'],
  cs: ['csharp', 'C#', 'code'], java: ['java', 'Java', 'code'], go: ['go', 'Go', 'code'], rb: ['ruby', 'Ruby', 'code'], php: ['php', 'PHP', 'code'],
  swift: ['swift', 'Swift', 'code'], kt: ['kotlin', 'Kotlin', 'code'], kts: ['kotlin', 'Kotlin', 'code'], dart: ['dart', 'Dart', 'code'], lua: ['lua', 'Lua', 'code'], vim: ['vim', 'Vim Script', 'code'],
  sh: ['shell', 'Shell', 'code'], bash: ['shell', 'Bash', 'code'], zsh: ['shell', 'Zsh', 'code'], ps1: ['powershell', 'PowerShell', 'code'], bat: ['batch', 'Batch', 'code'], cmd: ['batch', 'Batch', 'code'],
  sql: ['sql', 'SQL', 'code'], dockerfile: ['dockerfile', 'Dockerfile', 'code'], makefile: ['makefile', 'Makefile', 'code'],
  json: ['json', 'JSON', 'json'], jsonc: ['jsonc', 'JSON with Comments', 'json'],
  html: ['markup', 'HTML', 'markup'], htm: ['markup', 'HTML', 'markup'], xhtml: ['markup', 'HTML', 'markup'], xml: ['markup', 'XML', 'markup'], svg: ['markup', 'SVG', 'markup'], xaml: ['markup', 'XAML', 'markup'], vue: ['markup', 'Vue', 'markup'], svelte: ['markup', 'Svelte', 'markup'],
  css: ['css', 'CSS', 'css'], scss: ['css', 'SCSS', 'css'], sass: ['css', 'Sass', 'css'], less: ['css', 'Less', 'css'],
  yaml: ['config', 'YAML', 'config'], yml: ['config', 'YAML', 'config'], toml: ['config', 'TOML', 'config'], ini: ['config', 'INI', 'config'], cfg: ['config', 'Config', 'config'], conf: ['config', 'Config', 'config'], env: ['config', 'Environment', 'config'], properties: ['config', 'Properties', 'config'], lock: ['config', 'Lock File', 'config'], gitignore: ['config', 'Git Ignore', 'config'], editorconfig: ['config', 'EditorConfig', 'config'],
  log: ['log', 'Log', 'log'], md: ['markdown', 'Markdown', 'markdown'], markdown: ['markdown', 'Markdown', 'markdown'],
  txt: ['text', 'Text', 'plain'], csv: ['text', 'CSV', 'plain'], tsv: ['text', 'TSV', 'plain'],
});

function _keywordSet(words) {
  return new Set(words.split(/\s+/).filter(Boolean));
}

const PREVIEW_KEYWORDS = Object.freeze({
  javascript: _keywordSet('as async await break case catch class const continue debugger default delete do else export extends false finally for from function get if import in instanceof let new null of return set static super switch this throw true try typeof undefined var void while with yield'),
  typescript: _keywordSet('abstract any as asserts async await bigint boolean break case catch class const constructor continue declare default delete do else enum export extends false finally for from function get if implements import in infer instanceof interface is keyof let module namespace never new null number object of override private protected public readonly require return set static string super switch symbol this throw true try type typeof undefined unique unknown var void while with yield'),
  rust: _keywordSet('Self as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self static struct super trait true type unsafe use where while None Some Ok Err'),
  python: _keywordSet('False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return self try while with yield'),
  c: _keywordSet('auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while true false null'),
  cpp: _keywordSet('alignas alignof and asm auto bool break case catch char class const constexpr consteval constinit continue co_await co_return co_yield decltype default delete do double dynamic_cast else enum explicit export extern false float for friend goto if inline int long mutable namespace new noexcept nullptr operator override private protected public register reinterpret_cast requires return short signed sizeof static static_assert static_cast struct switch template this thread_local throw true try typedef typeid typename union unsigned using virtual void volatile while'),
  csharp: _keywordSet('abstract as async await base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern false finally fixed float for foreach get goto if implicit in int interface internal is lock long namespace new null object operator out override params private protected public readonly record ref return sbyte sealed set short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using var virtual void volatile while yield'),
  java: _keywordSet('abstract assert boolean break byte case catch char class const continue default do double else enum exports extends false final finally float for if implements import instanceof int interface long module native new null package private protected public requires return short static strictfp super switch synchronized this throw throws transient true try var void volatile while'),
  go: _keywordSet('break case chan const continue default defer else fallthrough false for func go goto if import interface map nil package range return select struct switch true type var'),
  ruby: _keywordSet('BEGIN END alias and begin break case class def defined do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield'),
  php: _keywordSet('abstract and array as break callable case catch class clone const continue declare default die do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile eval exit extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new null or print private protected public readonly require require_once return static switch throw trait true try unset use var while xor yield'),
  swift: _keywordSet('associatedtype break case catch class continue convenience default defer deinit do dynamic else enum extension fallthrough false fileprivate final for func get guard if import in indirect init inout internal is lazy let mutating nil nonmutating open operator override private protocol public repeat required rethrows return self set some static struct subscript super switch throw throws true try typealias var weak where while'),
  kotlin: _keywordSet('as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while by catch constructor delegate dynamic field file finally get import init param property receiver set setparam where'),
  dart: _keywordSet('abstract as assert async await break case catch class const continue covariant default deferred do dynamic else enum export extends extension external factory false final finally for function get hide if implements import in interface is late library mixin new null on operator part required rethrow return set show static super switch sync this throw true try typedef var void while with yield'),
  lua: _keywordSet('and break do else elseif end false for function goto if in local nil not or repeat return then true until while'),
  shell: _keywordSet('case do done elif else esac export fi for function if in local readonly return select shift then time trap true false until while'),
  powershell: _keywordSet('begin break catch class continue data do dynamicparam else elseif end enum exit filter finally for foreach from function hidden if in param process return static switch throw trap try until using var while true false null'),
  batch: _keywordSet('call choice cls copy del do echo else endlocal errorlevel exist exit for goto if in move not pause rem ren set setlocal shift start title type'),
  sql: _keywordSet('add all alter and any as asc backup begin between by case check column constraint create database default delete desc distinct drop else end exists foreign from full group having in index inner insert into is join key left like limit not null on or order outer primary procedure right rownum select set table top truncate union unique update values view when where with'),
  dockerfile: _keywordSet('add arg cmd copy entrypoint env expose from healthcheck label maintainer onbuild run shell stopsignal user volume workdir as'),
  makefile: _keywordSet('define else endef endif export ifdef ifeq ifndef ifneq include override private sinclude undefine unexport vpath'),
  vim: _keywordSet('autocmd call command echo else elseif endfor endif endfunction endtry endwhile execute for function if let return set try while'),
  css: _keywordSet('and from important in not only or to var calc clamp min max url rgb rgba hsl hsla inherit initial revert unset none auto'),
  config: _keywordSet('true false null none yes no on off'),
  json: _keywordSet('true false null'),
  jsonc: _keywordSet('true false null'),
});

function getPreviewLanguage(ext, fileName) {
  const normalized = String(ext || '').toLowerCase().replace(/^\./, '');
  const base = String(fileName || '').toLowerCase().split(/[\\/]/).pop();
  let key = normalized;
  if (base === 'dockerfile' || base.startsWith('dockerfile.')) key = 'dockerfile';
  else if (base === 'makefile' || base.startsWith('makefile.')) key = 'makefile';
  else if (base === '.gitignore' || base === '.gitattributes') key = 'gitignore';
  else if (base === '.editorconfig') key = 'editorconfig';
  else if (base === '.env' || base.startsWith('.env.')) key = 'env';
  const info = PREVIEW_LANGUAGES[key];
  if (info) return { id: info[0], label: info[1], family: info[2] };
  return { id: 'text', label: normalized ? normalized.toUpperCase() : 'Text', family: 'plain' };
}

function renderTextPreview(text, ext, fileName) {
  const prepared = truncatePreviewText(text);
  const language = getPreviewLanguage(ext, fileName);
  const body = language.family === 'markdown'
    ? '<div class="preview-text markdown-preview">' + renderMarkdown(prepared.text) + '</div>'
    : '<pre class="preview-text">' + syntaxHighlight(prepared.text, ext, fileName) + '</pre>';
  const truncated = prepared.truncated
    ? '<span class="preview-truncated" title="' + esc(t('preview.truncatedDetail', {count: prepared.totalChars})) + '">' + esc(t('preview.truncated')) + '</span>'
    : '';
  return '<div class="preview-code-shell preview-lang-' + esc(language.id) + '">' +
    '<div class="preview-code-toolbar"><span class="preview-language">' + esc(language.label) + '</span>' + truncated + '</div>' +
    body + '</div>';
}

function jsonPreviewState() {
  const preview = _jsonPreview;
  return preview?.current() ? { open: true, mode: preview.mode, treeError: preview.result?.error ?? null } : { open: false };
}

function setJsonPreviewMode(mode) {
  const preview = _jsonPreview;
  if (!preview?.current() || !['source', 'tree'].includes(mode)) throw Error(t('preview.json.unavailable'));
  if (mode === 'tree' && !preview.result) {
    preview.result = RHFilesJsonTree.parse(preview.text, preview.truncated);
    RHFilesJsonTree.mount(preview.tree, preview.result, {
      count: count => t('group.items', { count }),
      previous: t('preview.json.previous'), next: t('preview.json.next'),
      incomplete: t('preview.json.incomplete'), invalid: t('preview.json.invalid'), limit: t('preview.json.limit'),
    });
  }
  preview.mode = mode;
  preview.source.hidden = mode !== 'source';
  preview.tree.hidden = mode !== 'tree';
  for (const [value, button] of preview.buttons) button.setAttribute('aria-pressed', String(value === mode));
  return jsonPreviewState();
}

function mountJsonPreview(content, preview, file, token, isRight) {
  const shell = content.querySelector('.preview-code-shell');
  const source = shell.querySelector('.preview-text');
  const tree = document.createElement('div');
  tree.className = 'json-tree-view';
  tree.hidden = true;
  shell.append(tree);
  const group = document.createElement('div');
  group.className = 'preview-json-modes';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', t('preview.json.mode'));
  const buttons = new Map();
  for (const mode of ['source', 'tree']) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.jsonMode = mode;
    button.textContent = t('preview.json.' + mode);
    button.setAttribute('aria-pressed', String(mode === 'source'));
    RHFilesUI.listen(button, 'click', () => setJsonPreviewMode(mode), undefined, 'desktop.preview.json.' + mode);
    group.append(button);
    buttons.set(mode, button);
  }
  shell.querySelector('.preview-code-toolbar').append(group);
  _jsonPreview = {
    text: preview.text_content, truncated: preview.truncated === true, source, tree, buttons, mode: 'source',
    current: () => previewRequestIsCurrent(token, file.path, isRight),
  };
}

const HTML_PREVIEW_EXTENSIONS = new Set(['html', 'htm', 'xhtml']);
const HTML_PREVIEW_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src 'none'; script-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";
const HTML_PREVIEW_BASE_STYLE = ':where(html){color-scheme:light;background:#fff;color:#1b2434;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;line-height:1.6}:where(body){margin:14px;overflow-wrap:anywhere}:where(img,svg,video,canvas,table){max-width:100%}:where(img,svg){height:auto}:where(pre){overflow:auto}';

function isHtmlPreviewExt(ext) {
  return HTML_PREVIEW_EXTENSIONS.has(String(ext || '').toLowerCase().replace(/^\./, ''));
}

function buildHtmlPreviewDocument(rawHtml, parser) {
  const text = String(rawHtml ?? '');
  const Parser = parser || (typeof DOMParser === 'function' ? DOMParser : null);
  if (Parser) {
    const doc = new Parser().parseFromString(text, 'text/html');
    for (const node of doc.querySelectorAll('script,iframe,frame,frameset,object,embed,applet,base,link,meta[http-equiv]')) node.remove();
    for (const el of doc.querySelectorAll('*')) {
      for (const attr of [...el.attributes]) {
        const name = attr.name.toLowerCase(), val = String(attr.value || '').trim();
        if (name.startsWith('on') || name === 'srcdoc') { el.removeAttribute(attr.name); continue; }
        if (name === 'href' || name === 'xlink:href') {
          if (!val.startsWith('#')) el.removeAttribute(attr.name);
          continue;
        }
        if (name === 'src' || name === 'poster' || name === 'data') {
          if (!/^data:image\//i.test(val) && !val.startsWith('#')) el.removeAttribute(attr.name);
          continue;
        }
        if (name === 'srcset') {
          const safe = val.split(',').every(part => /^data:image\//i.test(part.trim().split(/\s+/)[0] || ''));
          if (!safe) el.removeAttribute(attr.name);
          continue;
        }
        if (name === 'action' || name === 'formaction') { el.removeAttribute(attr.name); continue; }
        if (/^\s*(?:javascript|vbscript):/i.test(val)) el.removeAttribute(attr.name);
      }
    }
    const head = doc.head || doc.documentElement.insertBefore(doc.createElement('head'), doc.documentElement.firstChild);
    const baseStyle = doc.createElement('style');
    baseStyle.dataset.rhfilesHtmlBase = '1';
    baseStyle.textContent = HTML_PREVIEW_BASE_STYLE;
    const prepend = [baseStyle];
    if (!doc.querySelector('meta[name="viewport" i]')) {
      const vp = doc.createElement('meta');
      vp.name = 'viewport';
      vp.content = 'width=device-width, initial-scale=1.0';
      prepend.unshift(vp);
    }
    const csp = doc.createElement('meta');
    csp.httpEquiv = 'Content-Security-Policy';
    csp.content = HTML_PREVIEW_CSP;
    const charset = doc.createElement('meta');
    charset.setAttribute('charset', 'utf-8');
    prepend.unshift(charset, csp);
    const first = head.firstChild;
    for (const node of prepend) head.insertBefore(node, first);
    return '<!DOCTYPE html>\n' + doc.documentElement.outerHTML;
  }
  const stripped = text
    .replace(/<(script|iframe|frame|frameset|object|embed|applet)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|iframe|frame|frameset|object|embed|applet|base|link)\b[^>]*\/?>/gi, '')
    .replace(/<meta\b[^>]*http-equiv\s*=[^>]*>/gi, '')
    .replace(/\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\b(?:javascript|vbscript):/gi, 'blocked:');
  const inject = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}"><meta name="viewport" content="width=device-width, initial-scale=1.0"><style data-rhfiles-html-base="1">${HTML_PREVIEW_BASE_STYLE}</style>`;
  if (/<head\b[^>]*>/i.test(stripped)) return stripped.replace(/<head\b[^>]*>/i, m => m + inject);
  return `<!DOCTYPE html><html><head>${inject}</head><body>${stripped}</body></html>`;
}

function htmlPreviewState() {
  const preview = _htmlPreview;
  return preview?.current() ? { open: true, mode: preview.mode, truncated: preview.truncated } : { open: false };
}

function setHtmlPreviewMode(mode) {
  const preview = _htmlPreview;
  if (!preview?.current() || !['preview', 'source'].includes(mode)) throw Error(t('preview.html.unavailable'));
  if (mode === 'preview' && !preview.mounted) {
    preview.frame.srcdoc = buildHtmlPreviewDocument(preview.text);
    preview.mounted = true;
  }
  preview.mode = mode;
  preview.source.hidden = mode !== 'source';
  preview.frame.hidden = mode !== 'preview';
  preview.shell.classList.toggle('preview-html-active', mode === 'preview');
  for (const [value, button] of preview.buttons) button.setAttribute('aria-pressed', String(value === mode));
  return htmlPreviewState();
}

function mountHtmlPreview(content, preview, file, token, isRight) {
  const shell = content.querySelector('.preview-code-shell');
  const source = shell.querySelector('.preview-text');
  const frame = document.createElement('iframe');
  frame.className = 'preview-html-frame';
  frame.setAttribute('sandbox', '');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.title = file.name;
  shell.append(frame);
  const group = document.createElement('div');
  group.className = 'preview-json-modes preview-html-modes';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', t('preview.html.mode'));
  const buttons = new Map();
  for (const mode of ['preview', 'source']) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.htmlMode = mode;
    button.textContent = t('preview.html.' + mode);
    button.setAttribute('aria-pressed', String(mode === 'preview'));
    RHFilesUI.listen(button, 'click', () => setHtmlPreviewMode(mode), undefined, 'desktop.preview.html.' + mode);
    group.append(button);
    buttons.set(mode, button);
  }
  shell.querySelector('.preview-code-toolbar').append(group);
  _htmlPreview = {
    text: preview.text_content, truncated: preview.truncated === true, shell, source, frame, buttons, mode: 'preview', mounted: false,
    current: () => previewRequestIsCurrent(token, file.path, isRight),
  };
  setHtmlPreviewMode('preview');
}

function _token(kind, value) {
  return '<span class="tok-' + kind + '">' + esc(value) + '</span>';
}

function _isIdentStart(ch) {
  return !!ch && /[A-Za-z_$]/.test(ch);
}

function _isIdentPart(ch) {
  return !!ch && /[A-Za-z0-9_$]/.test(ch);
}

function _readQuoted(text, start) {
  const quote = text[start];
  const triple = (quote === '"' || quote === "'") && text.slice(start, start + 3) === quote.repeat(3);
  const delimiter = triple ? quote.repeat(3) : quote;
  let i = start + delimiter.length;
  while (i < text.length) {
    if (text[i] === '\\') {
      i += Math.min(2, text.length - i);
      continue;
    }
    if (text.slice(i, i + delimiter.length) === delimiter) return i + delimiter.length;
    i++;
  }
  return text.length;
}

function _commentConfig(id) {
  if (id === 'python' || id === 'ruby' || id === 'shell' || id === 'makefile' || id === 'vim') return { line: ['#'], block: [] };
  if (id === 'powershell') return { line: ['#'], block: [['<#', '#>']] };
  if (id === 'sql') return { line: ['--'], block: [['/*', '*/']] };
  if (id === 'lua') return { line: ['--'], block: [['--[[', ']]']] };
  if (id === 'batch') return { line: ['::', 'REM '], block: [] };
  if (id === 'json') return { line: [], block: [] };
  if (id === 'jsonc') return { line: ['//'], block: [['/*', '*/']] };
  if (id === 'config') return { line: ['#', ';'], block: [] };
  return { line: ['//'], block: [['/*', '*/']] };
}

function _linePrefixIsWhitespace(text, index) {
  const lineStart = text.lastIndexOf('\n', index - 1) + 1;
  return text.slice(lineStart, index).trim() === '';
}

function _highlightCode(text, language) {
  const config = _commentConfig(language.id);
  const keywords = PREVIEW_KEYWORDS[language.id] || new Set();
  const operators = '{}[]()<>.=:+-*/%!?&|^~;,@\\';
  let output = '';
  let i = 0;
  while (i < text.length) {
    let matched = false;
    for (const pair of config.block) {
      if (text.startsWith(pair[0], i)) {
        const end = text.indexOf(pair[1], i + pair[0].length);
        const next = end < 0 ? text.length : end + pair[1].length;
        output += _token('comment', text.slice(i, next));
        i = next;
        matched = true;
        break;
      }
    }
    if (matched) continue;

    for (const marker of config.line) {
      const needsLineStart = marker === '::' || marker === 'REM ';
      const sameIgnoringCase = text.slice(i, i + marker.length).toUpperCase() === marker.toUpperCase();
      if (sameIgnoringCase && (!needsLineStart || _linePrefixIsWhitespace(text, i))) {
        const end = text.indexOf('\n', i);
        const next = end < 0 ? text.length : end;
        output += _token('comment', text.slice(i, next));
        i = next;
        matched = true;
        break;
      }
    }
    if (matched) continue;

    const ch = text[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const next = _readQuoted(text, i);
      const raw = text.slice(i, next);
      let kind = 'string';
      if ((language.id === 'json' || language.id === 'jsonc')) {
        let after = next;
        while (/\s/.test(text[after] || '')) after++;
        if (text[after] === ':') kind = 'property';
      }
      output += _token(kind, raw);
      i = next;
      continue;
    }

    if ((language.id === 'c' || language.id === 'cpp') && ch === '#' && _linePrefixIsWhitespace(text, i)) {
      const end = text.indexOf('\n', i);
      const next = end < 0 ? text.length : end;
      output += _token('meta', text.slice(i, next));
      i = next;
      continue;
    }

    if (language.id === 'css' && ch === '@' && _isIdentStart(text[i + 1])) {
      let next = i + 2;
      while (_isIdentPart(text[next]) || text[next] === '-') next++;
      output += _token('meta', text.slice(i, next));
      i = next;
      continue;
    }

    const number = text.slice(i).match(/^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/);
    if (number) {
      output += _token('number', number[0]);
      i += number[0].length;
      continue;
    }

    if (_isIdentStart(ch)) {
      let next = i + 1;
      while (_isIdentPart(text[next]) || (language.id === 'css' && text[next] === '-')) next++;
      const word = text.slice(i, next);
      const lower = word.toLowerCase();
      let lookahead = next;
      while (/\s/.test(text[lookahead] || '')) lookahead++;
      let kind = '';
      if (keywords.has(word) || keywords.has(lower)) kind = 'keyword';
      else if (language.id === 'css' && text[lookahead] === ':') kind = 'property';
      else if (text[lookahead] === '(') kind = 'function';
      else if (/^[A-Z][A-Za-z0-9_$]*$/.test(word) && word.length > 1) kind = 'type';
      output += kind ? _token(kind, word) : esc(word);
      i = next;
      continue;
    }

    if (operators.includes(ch)) {
      let next = i + 1;
      while (next < text.length && operators.includes(text[next])) next++;
      output += _token('operator', text.slice(i, next));
      i = next;
      continue;
    }

    output += esc(ch);
    i++;
  }
  return output;
}

function _highlightMarkupTag(raw) {
  let output = '';
  let i = 0;
  let sawTagName = false;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '"' || ch === "'") {
      const next = _readQuoted(raw, i);
      output += _token('string', raw.slice(i, next));
      i = next;
      continue;
    }
    if (/[A-Za-z_:]/.test(ch)) {
      let next = i + 1;
      while (/[A-Za-z0-9_:.-]/.test(raw[next] || '')) next++;
      const name = raw.slice(i, next);
      output += _token(sawTagName ? 'attribute' : 'tag', name);
      sawTagName = true;
      i = next;
      continue;
    }
    if ('<>/={!}?'.includes(ch)) output += _token('operator', ch);
    else output += esc(ch);
    i++;
  }
  return output;
}

function _highlightMarkup(text) {
  let output = '';
  let i = 0;
  while (i < text.length) {
    if (text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4);
      const next = end < 0 ? text.length : end + 3;
      output += _token('comment', text.slice(i, next));
      i = next;
      continue;
    }
    if (text.startsWith('<![CDATA[', i)) {
      const end = text.indexOf(']]>', i + 9);
      const next = end < 0 ? text.length : end + 3;
      output += _token('meta', text.slice(i, next));
      i = next;
      continue;
    }
    if (text[i] !== '<') {
      const next = text.indexOf('<', i);
      const end = next < 0 ? text.length : next;
      output += esc(text.slice(i, end));
      i = end;
      continue;
    }
    let next = i + 1;
    let quote = '';
    while (next < text.length) {
      const ch = text[next];
      if (quote) {
        if (ch === '\\') next++;
        else if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') { next++; break; }
      next++;
    }
    const raw = text.slice(i, next);
    output += /^<!doctype/i.test(raw) || raw.startsWith('<?') ? _token('meta', raw) : _highlightMarkupTag(raw);
    i = next;
  }
  return output;
}

function _highlightConfig(text) {
  return String(text).split(/\r?\n/).map(line => {
    const trimmed = line.trimStart();
    if (trimmed.startsWith('#') || trimmed.startsWith(';') || trimmed.startsWith('//')) return _token('comment', line);
    if (/^\s*\[[^\]]+\]\s*$/.test(line) || /^\s*(---|\.\.\.)\s*$/.test(line)) return _token('meta', line);
    const match = line.match(/^(\s*(?:-\s+)?(?:export\s+)?)([A-Za-z_][A-Za-z0-9_.-]*)(\s*)(=|:)(.*)$/);
    if (!match) return _highlightCode(line, { id: 'config' });
    return esc(match[1]) + _token('property', match[2]) + esc(match[3]) + _token('operator', match[4]) + _highlightCode(match[5], { id: 'config' });
  }).join('\n');
}

function _highlightLog(text) {
  const tokenPattern = /\b(?:TRACE|DEBUG|INFO|NOTICE|WARN(?:ING)?|ERROR|FATAL|CRITICAL|PANIC|SUCCESS|PASS|FAIL(?:ED)?)\b|\b\d{4}-\d{2}-\d{2}(?:[T ][0-9:.+\-Z]+)?\b|\b(?:0x[0-9a-f]+|\d+(?:\.\d+)?)\b/gi;
  let output = '';
  let index = 0;
  for (const match of String(text).matchAll(tokenPattern)) {
    output += esc(text.slice(index, match.index));
    const upper = match[0].toUpperCase();
    let kind = 'number';
    if (/^(ERROR|FATAL|CRITICAL|PANIC|FAIL|FAILED)$/.test(upper)) kind = 'error';
    else if (/^WARN/.test(upper)) kind = 'warning';
    else if (/^(INFO|NOTICE)$/.test(upper)) kind = 'info';
    else if (/^(SUCCESS|PASS)$/.test(upper)) kind = 'string';
    else if (/^(TRACE|DEBUG)$/.test(upper)) kind = 'comment';
    else if (/^\d{4}-\d{2}-\d{2}/.test(match[0])) kind = 'meta';
    output += _token(kind, match[0]);
    index = match.index + match[0].length;
  }
  return output + esc(text.slice(index));
}

function syntaxHighlight(text, ext, fileName) {
  const source = String(text == null ? '' : text);
  const language = getPreviewLanguage(ext, fileName);
  if (language.family === 'markup') return _highlightMarkup(source);
  if (language.family === 'config') return _highlightConfig(source);
  if (language.family === 'log') return _highlightLog(source);
  if (language.family === 'code' || language.family === 'json' || language.family === 'css') return _highlightCode(source, language);
  return esc(source);
}

// --- markdown rendering ---
function renderMarkdown(text) {
  let html = esc(text);
  html = html.replace(/^### (.+)$/gm, '<h3 class="md-heading" style="margin:8px 0 4px;font-size:14px;">$1</h3>');
  html = html.replace(/^## (.+)$/gm, '<h2 class="md-heading" style="margin:10px 0 4px;font-size:15px;">$1</h2>');
  html = html.replace(/^# (.+)$/gm, '<h1 class="md-heading" style="margin:12px 0 6px;font-size:17px;">$1</h1>');
  html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\*(.+?)\*/g, '<em>$1</em>');
  html = html.replace(/`([^`]+)`/g, '<code class="md-inline-code">$1</code>');
  html = html.replace(/^\- (.+)$/gm, '<div style="padding-left:16px;">&#8226; $1</div>');
  html = html.replace(/^\* (.+)$/gm, '<div style="padding-left:16px;">&#8226; $1</div>');
  html = html.replace(/^\d+\. (.+)$/gm, '<div style="padding-left:16px;">&#8226; $1</div>');
  html = html.replace(/^&gt; (.+)$/gm, '<blockquote class="md-quote">$1</blockquote>');
  html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="#" class="md-link">$1</a>');
  html = html.replace(/^---$/gm, '<hr style="border:none;border-top:1px solid var(--border);margin:8px 0;">');
  html = html.replace(/\n/g, '<br>');
  return html;
}
