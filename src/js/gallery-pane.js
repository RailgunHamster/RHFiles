// Image inspector and fit mode selection.
const IMAGE_PREVIEW_MODES = new Set(['contain', 'cover', 'width', 'actual']);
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
