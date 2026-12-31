// 3D inspector. Load the renderer only for a supported selection.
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
