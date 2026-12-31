// dialogs.js — batch rename, tag dialog, settings

let batchRenameSource = null;

function openBatchRename(isRight) {
  const sel = getSelectedPaths(isRight);
  if (!sel.length) return;
  batchRenameSource = { isRight, files: sel };
  document.getElementById("br-find").value = "";
  document.getElementById("br-replace").value = "";
  document.getElementById("batch-rename-dialog").style.display = "flex";
  document.getElementById("br-find").focus();
  previewBatchRename();
}

function closeBatchRename() {
  document.getElementById("batch-rename-dialog").style.display = "none";
}

function previewBatchRename() {
  if (!batchRenameSource) return;
  const find = document.getElementById("br-find").value;
  const replace = document.getElementById("br-replace").value;
  const isRegex = document.getElementById("br-regex").checked;
  const isCase = document.getElementById("br-case").checked;
  const preview = document.getElementById("br-preview");
  if (!find) { preview.innerHTML = ""; return; }
  preview.innerHTML = batchRenameSource.files.map(f => {
    let newName = f.name;
    try {
      if (isRegex) {
        const re = new RegExp(find, isCase ? "g" : "gi");
        newName = newName.replace(re, replace);
      } else {
        const escaped = find.replace(/[.*+?^${'$'}{}()|[\]\\]/g, '\\$&');
        newName = isCase ? newName.replaceAll(find, replace) : newName.replace(new RegExp(escaped, 'gi'), replace);
      }
    } catch (e) { newName = f.name + " [error]"; }
    return '<div class="br-row"><span class="br-old">' + esc(f.name) + '</span> → <span class="br-new">' + esc(newName) + '</span></div>';
  }).join("");
}

async function executeBatchRename() {
  if (!batchRenameSource) return;
  const find = document.getElementById("br-find").value;
  const replace = document.getElementById("br-replace").value;
  const isRegex = document.getElementById("br-regex").checked;
  const isCase = document.getElementById("br-case").checked;
  const renames = batchRenameSource.files.map(f => {
    let newName = f.name;
    try {
      if (isRegex) {
        const re = new RegExp(find, isCase ? "g" : "gi");
        newName = newName.replace(re, replace);
      } else {
        const escaped = find.replace(/[.*+?^${'$'}{}()|[\]\\]/g, '\\$&');
        newName = isCase ? newName.replaceAll(find, replace) : newName.replace(new RegExp(escaped, 'gi'), replace);
      }
    } catch (e) { newName = f.name; }
    return [f.path, newName];
  });
  try {
    const result=await call("batch_rename", { renames,revisions:Object.fromEntries(batchRenameSource.files.filter(f=>f.remote_revision).map(f=>[f.path,f.remote_mutation_revision||f.remote_revision])) });
    const completed = renames
      .filter(([oldPath, newName]) => pathLeaf(oldPath) !== newName)
      .map(([oldPath, newName]) => [oldPath, joinFolderPath(parentFolderPath(oldPath), newName)]);
    if (completed.length) trackBatchRename(completed,result?.entries);
    closeBatchRename();
    await refresh();
  } catch (e) { alert(t('alert.renameFailed', { error:e })); }
}

// --- tag dialog ---
let tagDialogSource = null;

async function openTagDialog(isRight) {
  const sel = getSelectedPaths(isRight);
  if (!sel.length) return;
  tagDialogSource = isRight;
  document.getElementById("tag-dialog").style.display = "flex";
  document.getElementById("tag-input").focus();
  await renderCurrentTags();
}

function closeTagDialog() {
  const dialog = document.getElementById("tag-dialog");
  if (!dialog || dialog.style.display !== "flex") return;
  dialog.style.display = "none";
  refresh();
}

async function renderCurrentTags() {
  const sel = getSelectedPaths(tagDialogSource);
  if (!sel.length) return;
  const file = sel[0];
  const container = document.getElementById("tag-current");
  const tags = G.tagCache[file.path] || [];
  container.innerHTML = "";
  tags.forEach((tag, i) => {
    const span = document.createElement("span");
    span.className = "tag-pill-edit";
    span.style.background = tagColor(i) + "22";
    span.style.color = tagColor(i);
    span.textContent = tag;
    const remove = document.createElement("span");
    remove.className = "tag-remove";
    remove.textContent = "\u00d7";
    RHFilesUI.listen(remove,"click", () => removeTag(tag),undefined,"src.js.dialogs.renderCurrentTags.389eaa401506");
    span.appendChild(remove);
    container.appendChild(span);
  });
}

function addTagToSelected() {
  const input = document.getElementById("tag-input");
  const tag = input.value.trim();
  if (!tag) return;
  const sel = getSelectedPaths(tagDialogSource);
  if (!sel.length) return;
  const path = sel[0].path;
  if (!G.tagCache[path]) G.tagCache[path] = [];
  if (!G.tagCache[path].includes(tag)) G.tagCache[path].push(tag);
  call("db_save_tags", { path, tags: G.tagCache[path] });
  input.value = "";
  renderCurrentTags();
  renderFiles(getTab(), "file-list", "status-count", "status-selection");
}

function removeTag(tag) {
  const sel = getSelectedPaths(tagDialogSource);
  if (!sel.length) return;
  const path = sel[0].path;
  if (G.tagCache[path]) G.tagCache[path] = G.tagCache[path].filter(t => t !== tag);
  call("db_save_tags", { path, tags: G.tagCache[path] || [] });
  renderCurrentTags();
  renderFiles(getTab(), "file-list", "status-count", "status-selection");
}

// --- settings ---
const SETTINGS_SECTIONS = Object.freeze([
  ['general', 'settings.categoryGeneral'],
  ['appearance', 'settings.categoryAppearance'],
  ['files', 'settings.categoryFiles'],
  ['preview', 'settings.categoryPreview'],
  ['search', 'settings.categorySearch'],
  ...(!IS_MAC ? [['integration', 'settings.categoryIntegration']] : []),
  ['updates', 'settings.categoryUpdates'],
  ['lan', 'settings.categoryLan'],
  ['shortcuts', 'settings.categoryShortcuts'],
  ['data', 'settings.categoryData'],
  ['sync', 'settings.categorySync'],
  ['plugins', 'settings.categoryPlugins'],
]);

function settingsSectionIcon(id) {
  const paths = {
    plugins: '<rect x="2" y="2" width="5" height="5" rx="1"/><rect x="9" y="2" width="5" height="5" rx="1"/><rect x="2" y="9" width="5" height="5" rx="1"/><rect x="9" y="9" width="5" height="5" rx="1"/>',
    general: '<circle cx="8" cy="8" r="2.2"/><path d="M8 1.7v1.4M8 12.9v1.4M1.7 8h1.4M12.9 8h1.4M3.55 3.55l1 1M11.45 11.45l1 1M12.45 3.55l-1 1M4.55 11.45l-1 1"/>',
    appearance: '<path d="M8 2a6 6 0 1 0 0 12c1.1 0 1.5-.7 1.1-1.5-.4-.7.1-1.5 1-1.5h1.4A2.5 2.5 0 0 0 14 8.5 6.5 6.5 0 0 0 8 2z"/><circle cx="5" cy="6" r=".6"/><circle cx="8" cy="4.8" r=".6"/><circle cx="11" cy="6.3" r=".6"/>',
    files: '<path d="M1.8 4.5h5l1.6 1.7h5.8v6.6H1.8V4.5z"/><path d="M1.8 4.5V3.2h4.4l1.3 1.3"/>',
    preview: '<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="m4.2 10 2.5-2.6 1.9 1.8 1.4-1.4 1.8 2.2"/><circle cx="10.8" cy="5.7" r=".8"/>',
    search: '<circle cx="7" cy="7" r="4.2"/><path d="m10.2 10.2 3.4 3.4"/>',
    integration: '<path d="M3 3.2h4.3v4.3H3zM8.7 8.5H13v4.3H8.7z"/><path d="M7.3 5.35h2.1a1.6 1.6 0 0 1 1.6 1.6V8.5M8.7 10.65H6.6A1.6 1.6 0 0 1 5 9.05V7.5"/>',
    updates: '<path d="M8 2.2v7.1M5.2 6.7 8 9.5l2.8-2.8"/><path d="M2.5 11.2v2h11v-2"/>',
    lan: '<rect x="4" y="1.5" width="8" height="5" rx="1"/><path d="M8 6.5v3M2 9.5h12M2 9.5v2M8 9.5v2M14 9.5v2"/><circle cx="2" cy="13" r="1.2"/><circle cx="8" cy="13" r="1.2"/><circle cx="14" cy="13" r="1.2"/>',
    shortcuts: '<rect x="1.7" y="3.1" width="12.6" height="9.8" rx="1.5"/><path d="M4 6h1M7.5 6h1M11 6h1M4 9h1M7 9h5"/>',
    data: '<ellipse cx="8" cy="3.7" rx="5" ry="2"/><path d="M3 3.7v4.2c0 1.1 2.2 2 5 2s5-.9 5-2V3.7M3 7.8V12c0 1.1 2.2 2 5 2s5-.9 5-2V7.8"/>',
    sync: '<path d="M4 10a3 3 0 0 1 0-6 4 4 0 0 1 7.7 0 3 3 0 0 1 .3 6M5 12l2 2 2-2M7 8v6M11 14V8l-2 2"/>',
  };
  return '<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round">' + (paths[id] || paths.general) + '</svg>';
}

function settingsPage(id, titleKey, descriptionKey, body) {
  return '<section class="settings-page" id="settings-page-' + id + '" role="tabpanel" aria-labelledby="settings-nav-' + id + '" data-settings-page="' + id + '">' +
    '<header class="settings-page-header"><h2>' + esc(t(titleKey)) + '</h2><p>' + esc(t(descriptionKey)) + '</p></header>' +
    body + '</section>';
}

function switchSettingsSection(sectionId, persist = true) {
  if (!SETTINGS_SECTIONS.some(([id]) => id === sectionId)) sectionId = 'general';
  const changed = document.querySelector('#settings-content .settings-page.active')?.dataset.settingsPage !== sectionId;
  document.querySelectorAll('#settings-nav .settings-nav-item').forEach(button => {
    const active = button.dataset.settingsSection === sectionId;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', active ? 'true' : 'false');
    button.tabIndex = active ? 0 : -1;
  });
  document.querySelectorAll('#settings-content .settings-page').forEach(page => {
    const active = page.dataset.settingsPage === sectionId;
    page.classList.toggle('active', active);
    page.hidden = !active;
  });
  const content = document.getElementById('settings-content');
  if (changed && content) {
    content.scrollTop = 0;
    document.querySelector('#settings-nav .settings-nav-item.active')?.scrollIntoView({block:'nearest',inline:'nearest'});
    // Native pages share the same overlay ID and title. Clearing the DOM
    // scroll position alone leaves the next page at the previous offset.
    if (window.RHWorkspace?.state?.()?.scrolls?.some(s => s.id === 'overlay')) {
      window.RHWorkspace.scroll('overlay', 0);
    }
  }
  if (sectionId === 'plugins') pluginSettings.show(document.getElementById('plugin-status'), _lang);
  const resetShortcutsButton = document.getElementById('settings-reset-shortcuts-footer');
  if (resetShortcutsButton) resetShortcutsButton.hidden = sectionId !== 'shortcuts';
  if (persist) localStorage.setItem('rhfiles-settings-section', sectionId);
}

function handleSettingsNavKey(event, sectionId) {
  const currentIndex = SETTINGS_SECTIONS.findIndex(([id]) => id === sectionId);
  if (currentIndex < 0) return;
  let nextIndex = currentIndex;
  if (event.key === 'ArrowDown' || event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % SETTINGS_SECTIONS.length;
  else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + SETTINGS_SECTIONS.length) % SETTINGS_SECTIONS.length;
  else if (event.key === 'Home') nextIndex = 0;
  else if (event.key === 'End') nextIndex = SETTINGS_SECTIONS.length - 1;
  else return;
  event.preventDefault();
  const nextId = SETTINGS_SECTIONS[nextIndex][0];
  switchSettingsSection(nextId);
  document.querySelector(`#settings-nav [data-settings-section="${nextId}"]`)?.focus();
}

function archiveToolSettings() {
  const normalized = normalizeArchiveToolSettings(G.settings.archiveTools);
  G.settings.archiveTools = normalized;
  return normalized;
}

function archiveToolEditorHtml(tool, displayName) {
  const config = archiveToolSettings()[tool];
  const executableId = `settings-archive-${tool}-executable`;
  const argumentsId = `settings-archive-${tool}-arguments`;
  return '<details class="archive-tool-editor" data-archive-tool="' + tool + '">' +
    '<summary><span>' + esc(displayName) + '</span><span class="archive-tool-mode">' + t(config.executable ? 'settings.archiveCustomPath' : 'settings.archiveAutoDetect') + '</span></summary>' +
    '<div class="archive-tool-editor-body">' +
      '<label for="' + executableId + '">' + t('settings.archiveExecutable') + '</label>' +
      '<input id="' + executableId + '" class="archive-tool-path" type="text" spellcheck="false" placeholder="' + esc(t('settings.archiveExecutablePlaceholder')) + '" value="' + esc(config.executable) + '" onchange="setArchiveToolExecutable(\'' + tool + '\',this.value)">' +
      '<label for="' + argumentsId + '">' + t('settings.archiveArguments') + '</label>' +
      '<textarea id="' + argumentsId + '" class="settings-code-input archive-tool-arguments" rows="6" spellcheck="false" onchange="setArchiveToolArguments(\'' + tool + '\',this.value,this)">' + esc(config.arguments.join('\n')) + '</textarea>' +
      '<p class="archive-tool-help">' + t('settings.archiveArgumentsHelp') + '</p>' +
      '<div class="settings-inline-actions"><button type="button" class="dialog-btn" onclick="resetArchiveToolConfig(\'' + tool + '\')">' + t('settings.archiveResetTool') + '</button></div>' +
    '</div></details>';
}

function setArchiveToolExecutable(tool, value) {
  const settings = archiveToolSettings();
  if (!settings[tool]) return;
  settings[tool].executable = String(value || '').trim();
  saveSettings();
  const editor = document.querySelector(`.archive-tool-editor[data-archive-tool="${tool}"]`);
  const mode = editor?.querySelector('.archive-tool-mode');
  if (mode) mode.textContent = t(settings[tool].executable ? 'settings.archiveCustomPath' : 'settings.archiveAutoDetect');
}

function setArchiveToolArguments(tool, value, textarea) {
  const args = String(value || '').split(/\r?\n/).filter(argument => argument.length > 0);
  let error = '';
  if (!args.some(argument => argument.includes('{dest}'))) error = t('settings.archiveMissingDestination');
  else if (!args.includes('{sources}')) error = t('settings.archiveMissingSources');
  if (textarea) {
    textarea.setCustomValidity(error);
    if (error) textarea.reportValidity();
  }
  if (error) return false;
  const settings = archiveToolSettings();
  if (!settings[tool]) return false;
  settings[tool].arguments = args;
  saveSettings();
  return true;
}

function resetArchiveToolConfig(tool) {
  const defaults = defaultArchiveToolSettings();
  if (!defaults[tool]) return;
  const settings = archiveToolSettings();
  settings[tool] = defaults[tool];
  saveSettings();
  const editor = document.querySelector(`.archive-tool-editor[data-archive-tool="${tool}"]`);
  const executable = editor?.querySelector('.archive-tool-path');
  const args = editor?.querySelector('.archive-tool-arguments');
  const mode = editor?.querySelector('.archive-tool-mode');
  if (executable) executable.value = '';
  if (args) {
    args.value = defaults[tool].arguments.join('\n');
    args.setCustomValidity('');
  }
  if (mode) mode.textContent = t('settings.archiveAutoDetect');
}

const NOTICE_DURATION_PRESETS = [
  [1000, 'settings.noticeDuration1s'],
  [2000, 'settings.noticeDuration2s'],
  [5000, 'settings.noticeDuration5s'],
  [10000, 'settings.noticeDuration10s'],
  [15000, 'settings.noticeDuration15s'],
  [30000, 'settings.noticeDuration30s'],
  [60000, 'settings.noticeDuration60s'],
  [120000, 'settings.noticeDuration120s'],
  [180000, 'settings.noticeDuration180s'],
  [360000, 'settings.noticeDuration360s'],
  [0, 'settings.noticeDurationPermanent'],
];

function buildNoticeDurationOptions(currentValue) {
  const numeric = Number(currentValue);
  const current = Number.isFinite(numeric) && numeric >= 0 ? numeric : 15000;
  const presets = NOTICE_DURATION_PRESETS.slice();
  if (current > 0 && !presets.some(([ms]) => ms === current)) {
    const secs = Math.max(1, Math.round(current / 1000));
    const idx = presets.findIndex(([ms]) => ms === 0 || ms > current);
    const entry = [current, null, t('tasks.seconds', { count: secs })];
    if (idx < 0) presets.push(entry); else presets.splice(idx, 0, entry);
  }
  return presets.map(([ms, key, fallbackLabel]) => {
    const selected = (ms === 0 ? current === 0 : current === ms) ? ' selected' : '';
    const label = key ? t(key) : fallbackLabel;
    return '<option value="' + ms + '"' + selected + '>' + esc(label) + '</option>';
  }).join('');
}

function setNoticeDurationMs(rawValue) {
  const numeric = Number(rawValue);
  G.settings.noticeDurationMs = Number.isFinite(numeric) && numeric >= 0 ? numeric : 15000;
  saveSettings();
  if (typeof rescheduleCompletedOperationTasks === 'function') rescheduleCompletedOperationTasks();
}

function openSettings() {
  const dlg = document.getElementById("settings-dialog");
  const nav = document.getElementById("settings-nav");
  const content = document.getElementById("settings-content");
  const themeVal = G.theme || 'light';
  const langOptions = getAvailableLanguages().map(l =>
    '<option value="' + l.code + '"' + (_lang===l.code?" selected":"") + '>' + esc(l.name) + '</option>'
  ).join("");
  nav.setAttribute('aria-label', t('settings.categories'));
  nav.innerHTML = SETTINGS_SECTIONS.filter(([id]) => !IS_MAC || id !== 'integration').map(([id, labelKey]) =>
    '<button type="button" class="settings-nav-item" id="settings-nav-' + id + '" role="tab" aria-controls="settings-page-' + id + '" data-settings-section="' + id + '" onclick="switchSettingsSection(\'' + id + '\')" onkeydown="handleSettingsNavKey(event,\'' + id + '\')">' +
      settingsSectionIcon(id) + '<span>' + esc(t(labelKey)) + '</span></button>'
  ).join('');

  const general = '<div class="settings-card">' +
    '<div class="settings-row"><label>' + t('settings.language') + '</label>' +
    '<select onchange="setLang(this.value)">' + langOptions + '</select></div>' +
    (window.RHWorkspace ? '<div class="settings-row"><label for="settings-native-workspace">' + t('settings.nativeWorkspace') + '</label>' +
      '<input id="settings-native-workspace" type="checkbox" onchange="RHWorkspace.setMode(this.checked?&quot;native&quot;:&quot;web&quot;)"' +
      (window.RHWorkspace.enabled() ? ' checked' : '') + '></div>' : '') +
    '<div class="settings-row"><label>' + t('settings.defaultTerminal') + '</label>' +
    '<select onchange="G.settings.terminal=this.value;saveSettings()"><option value="wt"' + ((G.settings.terminal||'wt')==='wt'?" selected":"") + '>' + t('settings.termWt') + '</option><option value="powershell"' + (G.settings.terminal==='powershell'?" selected":"") + '>' + t('settings.termPs') + '</option><option value="cmd"' + (G.settings.terminal==='cmd'?" selected":"") + '>' + t('settings.termCmd') + '</option></select></div>' +
    '<div class="settings-row"><label>' + t('settings.adaptiveLayout') + '</label>' +
    '<input type="checkbox" onchange="G.settings.adaptiveLayout=this.checked;saveSettings()"' + (G.settings.adaptiveLayout!==false?' checked':'') + '></div>' +
    '<div class="settings-row"><label for="settings-show-dotfiles">' + t('settings.showHidden') + '</label>' +
    '<input id="settings-show-dotfiles" type="checkbox" onchange="setShowDotfiles(this.checked)"' + (G.showDotfiles?' checked':'') + '></div>' +
    '<div class="settings-feature-note"><span>' + t('settings.showHiddenHelp') + '</span></div>' +
    '<div class="settings-row"><label for="settings-show-hidden-attr">' + t('settings.showHiddenAttr') + '</label>' +
    '<input id="settings-show-hidden-attr" type="checkbox" onchange="setShowHiddenAttr(this.checked)"' + (G.showHiddenAttr?' checked':'') + '></div>' +
    '<div class="settings-row"><label for="settings-show-system">' + t('settings.showSystem') + '</label>' +
    '<input id="settings-show-system" type="checkbox" onchange="setShowSystem(this.checked)"' + (G.showSystem?' checked':'') + '></div>' +
    '<div class="settings-feature-note"><span>' + t('settings.showWindowsHiddenHelp') + '</span></div>' +
    '<div class="settings-row"><label for="settings-notice-duration">' + t('settings.noticeDuration') + '</label>' +
    '<select id="settings-notice-duration" onchange="setNoticeDurationMs(this.value)">' +
      buildNoticeDurationOptions(G.settings.noticeDurationMs) +
    '</select></div>' +
    '<div class="settings-feature-note"><span>' + t('settings.noticeDurationHelp') + '</span></div>' +
    '<div class="settings-row"><label for="settings-confirm-delete">' + t('settings.confirmDelete') + '</label>' +
    '<input id="settings-confirm-delete" type="checkbox" onchange="G.settings.confirmRecycleDelete=this.checked;saveSettings()"' + (G.settings.confirmRecycleDelete!==false?' checked':'') + '></div>' +
    '<div class="settings-row"><label for="settings-typesearch-timeout">' + t('settings.typeSearchTimeout') + '</label>' +
    '<select id="settings-typesearch-timeout" onchange="G.settings.typeSearchTimeoutMs=Number(this.value);saveSettings()">' +
      '<option value="3000"' + (Number(G.settings.typeSearchTimeoutMs)===3000?" selected":"") + '>' + t('settings.typeSearchTimeout3s') + '</option>' +
      '<option value="10000"' + (Number(G.settings.typeSearchTimeoutMs)===10000?" selected":"") + '>' + t('settings.typeSearchTimeout10s') + '</option>' +
      '<option value="30000"' + (Number(G.settings.typeSearchTimeoutMs)===30000?" selected":"") + '>' + t('settings.typeSearchTimeout30s') + '</option>' +
      '<option value="0"' + (!Number(G.settings.typeSearchTimeoutMs)?" selected":"") + '>' + t('settings.typeSearchTimeoutPermanent') + '</option>' +
    '</select></div>' +
    '<div class="settings-feature-note"><span>' + t('settings.typeSearchTimeoutHelp') + '</span></div>' +
    '<div class="settings-feature-note"><span>' + t('settings.confirmDeleteHelp') + '</span></div></div>';

  const appearance = '<div class="settings-card">' +
    '<div class="settings-row"><label>' + t('settings.theme') + '</label>' +
    '<select id="settings-theme-select" onchange="onThemeSelectChange(this.value)">' + themeOptionsHtml(themeVal) + '</select></div>' +
    '<div class="settings-theme-folder">' +
      '<div><strong>' + t('settings.userThemes') + '</strong><span id="settings-theme-directory">' + esc(_themeDirectory || t('settings.themeFolderUnknown')) + '</span></div>' +
      '<div class="settings-inline-actions"><button class="dialog-btn" onclick="openThemeFolder()">' + t('settings.openThemeFolder') + '</button>' +
      '<button class="dialog-btn" onclick="reloadThemePacks()">' + t('settings.reloadThemes') + '</button></div>' +
    '</div>' +
    '<div class="settings-row"><label>' + t('settings.bgEffect') + '</label>' +
    '<select onchange="applyWindowEffect(this.value)"><option value="none"' + (G.windowEffect==="none"||!G.windowEffect?" selected":"") + '>' + t('settings.effectNone') + '</option><option value="mica"' + (G.windowEffect==="mica"?" selected":"") + '>' + t('settings.effectMica') + '</option><option value="acrylic"' + (G.windowEffect==="acrylic"?" selected":"") + '>' + t('settings.effectAcrylic') + '</option><option value="mica-alt"' + (G.windowEffect==="mica-alt"?" selected":"") + '>' + t('settings.effectMicaAlt') + '</option></select></div>' +
    '<div class="settings-row"><label>' + t('settings.iconStyle') + '</label>' +
    '<select onchange="setIconMode(this.value)">' +
      '<option value="builtin"' + (G.settings.iconMode==='builtin'?" selected":"") + '>' + t('settings.iconBuiltin') + '</option>' +
      '<option value="fluent"' + (G.settings.iconMode==='fluent'?" selected":"") + '>' + t('settings.iconFluent') + '</option>' +
      '<option value="system"' + (G.settings.iconMode==='system'?" selected":"") + '>' + t('settings.iconSystem') + '</option>' +
      '<option value="mixed"' + ((G.settings.iconMode||'mixed')==='mixed'?" selected":"") + '>' + t('settings.iconMixed') + '</option>' +
    '</select></div></div>' +
    '<div class="settings-card" id="sidebar-order-card"><div class="settings-card-title">' + t('sidebar.customizeOrder') + '</div>' +
      '<p class="settings-card-description">' + t('sidebar.orderHelp') + '</p><div id="sidebar-order-list"></div>' +
      '<button type="button" class="dialog-btn" id="sidebar-order-reset" data-api-action="sidebar.order.reset">' + t('btn.resetDefault') + '</button></div>' +
    '<div class="settings-card"><div class="settings-card-title">' + t('settings.advancedCss') + '</div>' +
      '<p class="settings-card-description">' + t('settings.advancedCssHelp') + '</p>' +
    '<div id="custom-theme-section" class="settings-nested">' +
      '<div class="settings-row settings-row-stack">' +
        '<label>' + t('settings.customCss') + '</label>' +
        '<textarea id="custom-theme-css" rows="8" class="settings-code-input">' + esc(localStorage.getItem('rhfiles-custom-theme') || '') + '</textarea>' +
      '</div>' +
      '<div class="settings-inline-actions">' +
        '<button class="dialog-btn" onclick="uploadThemeFile()">' + t('btn.uploadCss') + '</button>' +
        '<button class="dialog-btn primary" onclick="applyCustomThemeFromSettings()">' + t('btn.apply') + '</button>' +
        '<button class="dialog-btn" onclick="resetCustomTheme()">' + t('btn.reset') + '</button>' +
      '</div>' +
    '</div></div>';

  const files = '<div class="settings-card">' +
    '<div class="settings-row"><label>' + t('settings.layout') + '</label>' +
    '<select onchange="setDefaultLayout(this.value)"><option value="details"' + ((G.settings.defaultLayout||"details")==="details"?" selected":"") + '>' + t('settings.layoutDetails') + '</option><option value="cards"' + (G.settings.defaultLayout==="cards"?" selected":"") + '>' + t('settings.layoutCards') + '</option><option value="thumbnails"' + (G.settings.defaultLayout==="thumbnails"?" selected":"") + '>' + t('settings.layoutThumbnails') + '</option><option value="columns"' + (G.settings.defaultLayout==="columns"?" selected":"") + '>' + t('settings.layoutColumns') + '</option></select></div>' +
    '<div class="settings-row"><label>' + t('settings.dualOrientation') + '</label>' +
    '<select onchange="setDualPaneOrientation(this.value)"><option value="vertical"' + (G.settings.dualPaneOrientation!=="horizontal"?" selected":"") + '>' + t('pane.vertical') + '</option><option value="horizontal"' + (G.settings.dualPaneOrientation==="horizontal"?" selected":"") + '>' + t('pane.horizontal') + '</option></select></div>' +
    '<div class="settings-row"><label>' + t('settings.showExtensions') + '</label>' +
    '<input type="checkbox" onchange="G.showExtensions=this.checked;renderFiles(getTab(),\'file-list\',\'status-count\',\'status-selection\')"' + (G.showExtensions!==false?' checked':'') + '></div>' +
    '<div class="settings-row"><label>' + t('settings.grouping') + '</label>' +
    '<select onchange="toggleGrouping(this.value)"><option value="none"' + (G.groupBy==='none'||!G.groupBy?" selected":"") + '>' + t('settings.groupNone') + '</option><option value="type"' + (G.groupBy==='type'?" selected":"") + '>' + t('settings.groupType') + '</option><option value="date"' + (G.groupBy==='date'?" selected":"") + '>' + t('settings.groupDate') + '</option><option value="size"' + (G.groupBy==='size'?" selected":"") + '>' + t('settings.groupSize') + '</option><option value="extension"' + (G.groupBy==='extension'?" selected":"") + '>' + t('settings.groupExt') + '</option></select></div></div>' +
    '<div class="settings-card"><div class="settings-card-title">' + t('settings.ffmpegTitle') + '</div>' +
    '<p class="settings-card-description">' + t('settings.ffmpegHelp') + '</p>' +
    '<div class="settings-row update-location-row"><label for="settings-ffmpeg-path">' + t('settings.ffmpegPath') + '</label>' +
    '<input id="settings-ffmpeg-path" type="text" spellcheck="false" placeholder="C:\\Tools\\ffmpeg\\bin\\ffmpeg.exe" value="' + esc(String(G.settings.ffmpegPath || '')) + '" onchange="setFfmpegPath(this.value,this)"></div>' +
    '<div class="settings-inline-actions"><button class="dialog-btn" type="button" onclick="refreshFfmpegSettingsStatus()">' + t('settings.ffmpegDetect') + '</button></div>' +
    '<div id="settings-ffmpeg-status" class="media-convert-engine" role="status"></div></div>' +
    '<div class="settings-card"><div class="settings-card-title">'+t('pdf.title')+'</div><p class="settings-card-description">'+t('pdf.configHelp')+'</p><button class="dialog-btn" onclick="editDocumentConverterConfig()">'+t('pdf.editConfig')+'</button></div>' +
    '<div class="settings-card archive-tools-card"><div class="settings-card-title">' + t('settings.archiveToolsTitle') + '</div>' +
    '<p class="settings-card-description">' + t('settings.archiveToolsHelp') + '</p>' +
    '<div class="archive-tool-list">' +
      archiveToolEditorHtml('7zip', '7-Zip') +
      archiveToolEditorHtml('bandizip', 'Bandizip') +
      archiveToolEditorHtml('winrar', 'WinRAR') +
    '</div></div>' +
    '<div class="settings-card"><div class="settings-card-title">' + t('settings.customizeToolbar') + '</div>' +
    '<div id="toolbar-config-list" class="settings-config-list toolbar-config-list"></div>' +
    '<button class="dialog-btn" onclick="resetToolbarConfig()">' + t('btn.resetDefault') + '</button></div>';

  const preview = (typeof desktopMediaViewer!=='undefined'&&/Win/i.test(navigator.platform)?desktopMediaViewer.settingsHtml():'')+'<div class="settings-card">' +
    '<div class="settings-row"><label for="settings-preview-default">' + t('settings.previewDefaultOpen') + '</label>' +
    '<input id="settings-preview-default" type="checkbox" onchange="setPreviewDefaultOpen(this.checked)"' + (G.settings.previewDefaultOpen!==false?' checked':'') + '></div>' +
    '<div class="settings-row"><label for="settings-preview-volume">' + t('settings.previewVolume') + '</label>' +
    '<div style="display:flex;align-items:center;gap:8px;">' +
      '<input id="settings-preview-volume" type="range" min="0" max="100" step="5" style="width:150px" value="' + previewVolumePercent() + '" oninput="setPreviewVolume(this.value)">' +
      '<span id="settings-preview-volume-value" style="min-width:40px;text-align:right;">' + previewVolumePercent() + '%</span>' +
    '</div></div>' +
    '<div class="settings-feature-note"><span>' + t('settings.previewVolumeHelp') + '</span></div>' +
    '<div class="settings-feature-note"><strong>' + t('settings.previewFormatsTitle') + '</strong><span>' + t('settings.previewFormatsBody') + '</span></div></div>';

  const search = '<div class="settings-card">' +
    '<div class="settings-row"><label for="settings-global-search">' + t('settings.enableGlobalSearch') + '</label>' +
    '<input id="settings-global-search" type="checkbox" onchange="setGlobalSearchEnabled(this.checked)"' + (G.settings.globalSearchEnabled!==false?' checked':'') + '></div>' +
    '<div class="settings-feature-note"><strong>' + t('settings.searchBehaviorTitle') + '</strong><span>' + t('settings.searchBehaviorBody') + '</span></div></div>';

  const integration = '<div class="settings-card">' +
    '<div class="settings-row"><label for="settings-integration-explorer"><span class="settings-label-title">' + t('settings.integrationExplorer') + '</span><span class="settings-experimental-badge">' + t('settings.integrationExperimental') + '</span></label>' +
    '<input id="settings-integration-explorer" type="checkbox" onchange="setFileDialogIntegrationTarget(\'explorer\', this.checked)"' + (G.settings.fileDialogIntegrationExplorer===true?' checked':'') + '></div>' +
    '<div class="settings-feature-note"><span>' + t('settings.integrationExplorerHelp') + '</span></div>' +
    '<div class="settings-row"><label for="settings-integration-file-dialog"><span class="settings-label-title">' + t('settings.integrationFileDialog') + '</span></label>' +
    '<input id="settings-integration-file-dialog" type="checkbox" onchange="setFileDialogIntegrationTarget(\'fileDialog\', this.checked)"' + (G.settings.fileDialogIntegrationFileDialog===true?' checked':'') + '></div>' +
    '<div class="settings-feature-note"><span>' + t('settings.integrationFileDialogHelp') + '</span></div>' +
    '<input id="settings-integration-enabled" type="checkbox" hidden' + (G.settings.fileDialogIntegrationEnabled===true?' checked':'') + '>' +
    '<div class="settings-feature-note"><strong>' + t('settings.integrationBehaviorTitle') + '</strong><span>' + t('settings.integrationBehaviorBody') + '</span></div>' +
    '<div class="settings-feature-note"><strong>' + t('settings.integrationTargetsTitle') + '</strong><span>' + t('settings.integrationTargetsBody') + '</span></div></div>' +
    '<div class="settings-card settings-integration-card"><div class="settings-card-title">' + t('settings.integrationShortcutTitle') + '</div>' +
    '<div class="settings-integration-shortcut-row"><kbd id="settings-integration-shortcut"></kbd><button type="button" class="dialog-btn" onclick="openIntegrationShortcutSettings()">' + t('settings.integrationEditShortcut') + '</button></div>' +
    '<p class="settings-card-description">' + t('settings.integrationShortcutHelp') + '</p>' +
    '<div id="settings-integration-status" class="settings-integration-status" role="status"></div></div>';

  const proxyParts = proxyAddressParts(G.settings.proxyUrl);
  const proxyDisabled = G.settings.proxyEnabled === true ? '' : ' disabled';
  const updates = '<div class="settings-card settings-updates-card">' +
    '<section class="update-settings-row"><h3>' + t('settings.appUpdate') + '</h3>' +
    '<div class="settings-update-copy">' +
      '<span id="settings-update-status" class="settings-help" role="status">' + t('update.statusUnknown') + '</span>' +
      '<div id="settings-update-failure" class="settings-update-failure" hidden>' +
        '<span id="settings-update-failure-text"></span>' +
        '<button type="button" id="settings-update-log" class="settings-text-button" hidden onclick="openUpdateFailureLog()">' + t('update.openLog') + '</button>' +
      '</div></div>' +
    '<button class="dialog-btn" id="settings-check-update" onclick="checkForUpdates(true,null,false)">' + t('settings.checkUpdates') + '</button></section>' +
    '<div class="settings-update-divider" aria-hidden="true"></div>' +
    '<section class="update-settings-row" id="component-updates"></section></div>' +
    '<div class="settings-card">' +
    '<div class="settings-row"><label for="settings-auto-update">' + t('settings.autoUpdate') + '</label>' +
    '<input id="settings-auto-update" type="checkbox" onchange="setAutoUpdateEnabled(this.checked)"' + (G.settings.autoUpdateEnabled!==false?' checked':'') + '></div>' +
    (/Win/i.test(globalThis.navigator?.platform || '') ? '<div class="settings-row"><label for="settings-auto-install-update">' + t('settings.autoInstallUpdates') + '</label><input id="settings-auto-install-update" type="checkbox" onchange="setAutoInstallUpdates(this.checked)"' + (G.settings.autoInstallUpdates===true?' checked':'') + (G.settings.autoUpdateEnabled===false?' disabled':'') + '></div><p class="settings-card-description">' + t('settings.autoInstallUpdatesHint') + '</p>' : '') +
    '<div class="settings-row"><label for="settings-update-source">' + t('settings.updateSource') + '</label>' +
    '<select id="settings-update-source" onchange="setUpdateSourceMode(this.value)">' +
      '<option value="cnb"' + (G.settings.updateSourceMode==='cnb'?' selected':'') + '>' + t('settings.updateSourceCnb') + '</option>' +
      '<option value="github"' + (G.settings.updateSourceMode==='github'?' selected':'') + '>' + t('settings.updateSourceGithub') + '</option>' +
    '</select></div>' +
    '<div class="settings-row update-location-row"><label for="settings-update-cnb">' + t('settings.cnbUpdateSource') + '</label>' +
    '<input id="settings-update-cnb" type="text" spellcheck="false" value="' + esc(getCnbUpdateSource()) + '" onchange="setUpdateSourceLocation(\'cnb\',this.value,this)"></div>' +
    '<div class="settings-row update-location-row"><label for="settings-update-github">' + t('settings.githubUpdateSource') + '</label>' +
    '<input id="settings-update-github" type="text" spellcheck="false" value="' + esc(getGithubUpdateSource()) + '" onchange="setUpdateSourceLocation(\'github\',this.value,this)"></div>' +
    '<div class="settings-source-help">' + t('settings.updateSourceHelp') + '</div>' +
    '<div class="settings-row"><label for="settings-proxy-enabled">' + t('settings.proxyEnabled') + '</label>' +
    '<input id="settings-proxy-enabled" type="checkbox" onchange="setProxyEnabled(this.checked)"' + (G.settings.proxyEnabled===true?' checked':'') + '></div>' +
    '<div class="settings-row settings-proxy-row"><span id="settings-proxy-label">' + t('settings.proxyAddress') + '</span>' +
    '<div class="settings-proxy-fields" role="group" aria-labelledby="settings-proxy-label">' +
      '<label for="settings-proxy-protocol">' + t('settings.proxyProtocol') + '<select id="settings-proxy-protocol" onchange="setProxyPart(\'protocol\',this.value,this)"' + proxyDisabled + '>' +
        '<option value="http"' + (proxyParts.protocol==='http'?' selected':'') + '>HTTP</option><option value="https"' + (proxyParts.protocol==='https'?' selected':'') + '>HTTPS</option></select></label>' +
      '<label for="settings-proxy-host">' + t('settings.proxyHost') + '<input id="settings-proxy-host" type="text" spellcheck="false" autocapitalize="off" placeholder="127.0.0.1" value="' + esc(proxyParts.host) + '" oninput="this.setCustomValidity(\'\')" onchange="setProxyPart(\'host\',this.value,this)"' + proxyDisabled + '></label>' +
      '<label for="settings-proxy-port">' + t('settings.proxyPort') + '<input id="settings-proxy-port" type="text" inputmode="numeric" spellcheck="false" placeholder="7890" value="' + esc(proxyParts.port) + '" oninput="this.setCustomValidity(\'\')" onchange="setProxyPart(\'port\',this.value,this)"' + proxyDisabled + '></label>' +
    '</div></div>' +
    '<div class="settings-source-help">' + t('settings.proxyHelp') + '</div></div>' +
    '<div class="settings-card settings-history-card"><div class="settings-card-heading"><div><div class="settings-card-title">' + t('settings.releaseHistory') + '</div><div class="settings-card-description">' + t('settings.releaseHistoryHelp') + '</div></div>' +
    '<button class="dialog-btn" id="settings-refresh-history" onclick="loadReleaseHistory(true)">' + t('settings.refreshHistory') + '</button></div>' +
    '<div id="settings-release-history" class="settings-release-history"><div class="settings-history-state">' + t('settings.historyLoading') + '</div></div></div>';

  const shortcuts = '<div class="settings-card settings-shortcut-card">' +
    '<p class="settings-card-description settings-shortcut-help">' + t('settings.shortcutHelp') + '</p>' +
    '<div id="shortcut-config-list" class="settings-config-list shortcut-config-list"></div></div>';

  const data = '<div class="settings-card"><div class="settings-card-title">' + t('settings.dataManagement') + '</div>' +
    '<p class="settings-card-description">' + t('settings.desktopIsolation') + '</p>' +
    '<div id="settings-instance-profile" class="settings-card-description" style="overflow-wrap:anywhere;white-space:pre-wrap"></div>' +
    '<div class="settings-inline-actions">' +
      '<button class="dialog-btn" onclick="exportAllData()">' + t('btn.export') + '</button>' +
      '<button class="dialog-btn" onclick="importAllData()">' + t('btn.import') + '</button>' +
      '<button class="dialog-btn danger" onclick="clearAllData()">' + t('btn.clearAll') + '</button>' +
    '</div>' +
    '<p class="settings-card-description">' + t('settings.dataHelp') + '</p></div>';

  content.innerHTML =
    settingsPage('general', 'settings.categoryGeneral', 'settings.categoryGeneralDesc', general) +
    settingsPage('appearance', 'settings.categoryAppearance', 'settings.categoryAppearanceDesc', appearance) +
    settingsPage('files', 'settings.categoryFiles', 'settings.categoryFilesDesc', files) +
    settingsPage('preview', 'settings.categoryPreview', 'settings.categoryPreviewDesc', preview) +
    settingsPage('search', 'settings.categorySearch', 'settings.categorySearchDesc', search) +
    settingsPage('integration', 'settings.categoryIntegration', 'settings.categoryIntegrationDesc', '<div id="shell-default-settings"></div>'+integration) +
    settingsPage('updates', 'settings.categoryUpdates', 'settings.categoryUpdatesDesc', updates) +
    settingsPage('lan', 'settings.categoryLan', 'settings.categoryLanDesc',
      '<div class="settings-card"><div class="settings-card-title">'+t('settings.deviceDownloads')+'</div>'+
      '<div class="settings-row"><label for="settings-download-streams">'+t('settings.downloadStreams')+'</label><select id="settings-download-streams" data-api-action="devices.downloadSettings" onchange="RHFilesAPI.invoke(\'devices.downloadSettings\',{parallelism:Number(this.value),rateMiB:Number(G.settings.deviceDownloadRateMiB)||0})">'+[1,2,3,4].map(n=>'<option value="'+n+'"'+(deviceDownloadOptions().parallelism===n?' selected':'')+'>'+n+'</option>').join('')+'</select></div>'+
      '<div class="settings-row"><label for="settings-download-rate">'+t('settings.downloadRate')+'</label><input id="settings-download-rate" type="number" min="0" max="1000" step="0.5" value="'+(deviceDownloadOptions().bytesPerSecond/1048576)+'" data-api-action="devices.downloadSettings" onchange="if(this.checkValidity())RHFilesAPI.invoke(\'devices.downloadSettings\',{parallelism:deviceDownloadOptions().parallelism,rateMiB:Number(this.value)})"></div><p class="settings-card-description">'+t('settings.downloadHelp')+'</p></div><div id="lan-service-settings"></div>') +
    settingsPage('shortcuts', 'settings.categoryShortcuts', 'settings.categoryShortcutsDesc', shortcuts) +
    settingsPage('data', 'settings.categoryData', 'settings.categoryDataDesc', data) +
    settingsPage('sync', 'settings.categorySync', 'settings.categorySyncDesc', '<div id="desktop-config-sync"></div>') +
    settingsPage('plugins', 'settings.categoryPlugins', 'settings.categoryPluginsDesc', '<div id="plugin-status"></div>');
  desktopConfigSync.mount(document.getElementById('desktop-config-sync'));
  componentUpdates.mount(document.getElementById('component-updates'));
  shellDefaults.mount(document.getElementById('shell-default-settings'));
  if(typeof desktopMediaViewer!=='undefined')desktopMediaViewer.bind();
  dlg.style.display = "flex";
  lanService.mount(document.getElementById('lan-service-settings'));
  if (IS_MAC && typeof configureMacSettings === 'function') configureMacSettings();
  call('get_instance_profile', {}).then(profile => {
    const element = document.getElementById('settings-instance-profile');
    if (element && profile) element.textContent = (profile.desktopIdentified === false ? t('settings.desktopFallback') + '\n\n' : '') + t('settings.profileDetails', {
      desktop: profile.desktopId, data: profile.dataDirectory, webview: profile.webviewDirectory,
    });
  }).catch(() => {});
  const initialSection = localStorage.getItem('rhfiles-settings-section') || 'general';
  switchSettingsSection(initialSection, false);
  renderToolbarConfig();
  renderSidebarOrderSettings();
  RHFilesUI.listen(document.getElementById('sidebar-order-reset'),'click',()=>sidebarOrderAction('sidebar.order.reset'),undefined,'settings.sidebar.order.reset');
  renderShortcutConfig();
  updateThemeSettingsControls();
  refreshUpdateSettingsStatus();
  loadReleaseHistory(false);
  if (typeof renderFileDialogIntegrationStatus === 'function') renderFileDialogIntegrationStatus();
  if (typeof refreshFfmpegSettingsStatus === 'function') refreshFfmpegSettingsStatus();
}

function setAutoUpdateEnabled(enabled) {
  G.settings.autoUpdateEnabled = !!enabled;
  if(!enabled)clearAutomaticUpdateDefer();
  saveSettings();
  const install=document.getElementById('settings-auto-install-update');if(install)install.disabled=!enabled;
  refreshUpdateSettingsStatus();
  loadReleaseHistory(false);
}

function setAutoInstallUpdates(enabled) {
  G.settings.autoInstallUpdates = /Win/i.test(globalThis.navigator?.platform || '') && !!enabled;
  if(!G.settings.autoInstallUpdates)clearAutomaticUpdateDefer();
  saveSettings();
  if(!enabled)G._automaticUpdatePending=false;
  if(enabled)void runAutomaticPluginCheck();
  refreshUpdateSettingsStatus();
}

function setUpdateSourceMode(mode) {
  G.settings.updateSourceMode = ['cnb','github'].includes(mode) ? mode : 'cnb';
  G.settings.updateSourceChoiceVersion = 2;
  G.settings.updateSource = getUpdateSource();
  saveSettings();
  G._updateStatus = null;
  refreshUpdateSettingsStatus();
  loadReleaseHistory(false);
}

function setUpdateSourceLocation(kind, value, input) {
  if (!['cnb','github'].includes(kind)) return;
  const fallback = {github:DEFAULT_GITHUB_UPDATE_SOURCE,cnb:DEFAULT_CNB_UPDATE_SOURCE}[kind];
  const normalized = String(value || '').trim() || fallback;
  G.settings[{github:'githubUpdateSource',cnb:'cnbUpdateSource'}[kind]] = normalized;
  if (input) input.value = normalized;
  G.settings.updateSource = getUpdateSource();
  saveSettings();
  if (kind === G.settings.updateSourceMode) {
    G._updateStatus = null;
    refreshUpdateSettingsStatus();
    loadReleaseHistory(false);
  }
}

function setProxyEnabled(enabled) {
  G.settings.proxyEnabled = !!enabled;
  if (G.settings.proxyEnabled && !String(G.settings.proxyUrl || '').trim()) G.settings.proxyUrl = getUpdateProxy();
  for (const field of ['protocol','host','port']) {
    const input = document.getElementById('settings-proxy-' + field);
    if (input) input.disabled = !G.settings.proxyEnabled;
  }
  saveSettings();
  refreshUpdateSettingsStatus();
  loadReleaseHistory(false);
}

function setProxyPart(field, value, input) {
  if (!['protocol','host','port'].includes(field)) return;
  const parts = {...proxyAddressParts(G.settings.proxyUrl),[field]:String(value ?? '').trim()};
  try {
    G.settings.proxyUrl = proxyAddressFromParts(parts);
    if (input) {
      input.setCustomValidity('');
      input.value = proxyAddressParts(G.settings.proxyUrl)[field];
    }
  } catch (error) {
    if (input) { input.setCustomValidity(t(error.message)); input.reportValidity(); }
    else throw error;
    return;
  }
  saveSettings();
  if (G.settings.proxyEnabled === true) {
    refreshUpdateSettingsStatus();
    loadReleaseHistory(false);
  }
}

let _releaseHistoryRequestToken = 0;
let _releaseHistoryEntries = [];
let _releaseHistorySnapshot = null;
let _releaseHistoryPage = 1;
let _releaseHistoryCurrentVersion = '';

function releaseHistoryState(){return releaseHistoryPages.split(_releaseHistoryEntries,_releaseHistoryPage);}
function releaseHistoryItems(entries,offset,openFirst=false){
  return entries.map((entry,i)=>{
    const published=formatReleasePublishedAt(entry.publishedAt),index=offset+i;
    return `<details class="settings-release-item" data-release-index="${index}"${openFirst&&i===0?' open':''}>
      <summary><span class="settings-release-version">v${esc(String(entry.version||''))}</span>${String(entry.version)===_releaseHistoryCurrentVersion?`<span class="settings-release-current">${esc(t('settings.currentVersion'))}</span>`:''}<span class="settings-release-date">${esc(published?t('settings.releasePublishedAt',{date:published}):t('settings.releaseDateUnknown'))}</span></summary>
      <div class="settings-release-notes"></div></details>`;
  }).join('');
}
function bindReleaseHistoryItems(container){
  container.querySelectorAll('.settings-release-item').forEach(details=>{
    RHFilesUI.listen(details,'toggle',()=>{if(details.open)hydrateReleaseHistoryItem(details);},undefined,'settings.history.expand');
    if(details.open)hydrateReleaseHistoryItem(details);
  });
}
function renderReleaseHistoryOlder(){
  const node=document.getElementById('settings-release-older');if(!node)return;
  const state=releaseHistoryState();_releaseHistoryPage=state.page;
  const focused=document.activeElement?.id;
  node.innerHTML=`<div class="settings-history-section-heading"><h3>${esc(t('settings.historyOlder'))}</h3>${state.totalOlder?`<nav class="settings-history-pagination" aria-label="${esc(t('settings.historyOlder'))}"><button type="button" class="dialog-btn" id="settings-history-previous"${state.page===1?' disabled':''}>${esc(t('settings.historyPrevious'))}</button><output aria-live="polite">${state.page}/${state.pages}</output><button type="button" class="dialog-btn" id="settings-history-next"${state.page===state.pages?' disabled':''}>${esc(t('settings.historyNext'))}</button></nav>`:''}</div>`+
    (state.totalOlder?releaseHistoryItems(state.older,state.offset):`<div class="settings-history-state">${esc(t('settings.historyNoOlder'))}</div>`);
  bindReleaseHistoryItems(node);
  const previous=document.getElementById('settings-history-previous'),next=document.getElementById('settings-history-next');
  RHFilesUI.listen(previous,'click',()=>setReleaseHistoryPage(_releaseHistoryPage-1),undefined,'settings.history.previous');
  RHFilesUI.listen(next,'click',()=>setReleaseHistoryPage(_releaseHistoryPage+1),undefined,'settings.history.next');
  if(focused==='settings-history-previous'||focused==='settings-history-next'){
    const wanted=document.getElementById(focused);(wanted&&!wanted.disabled?wanted:focused==='settings-history-next'?previous:next)?.focus({preventScroll:true});
  }
}
function setReleaseHistoryPage(page){
  _releaseHistoryPage=releaseHistoryPages.split(_releaseHistoryEntries,page).page;
  renderReleaseHistoryOlder();return releaseHistoryState();
}

function hydrateReleaseHistoryItem(details) {
  if (!details || details.dataset.loaded === 'true') return;
  const index = Number(details.dataset.releaseIndex);
  const entry = _releaseHistoryEntries[index];
  const body = details.querySelector('.settings-release-notes');
  if (!entry || !body) return;
  // Keep markers out of the wrapping text column. Rendering each line once
  // avoids Markdown's extra <br> after every block and preserves numbering.
  const lines = String(entry.notesMarkdown || '').trim().split(/\r?\n/);
  body.innerHTML = lines.map(line => {
    const value = line.trim();
    if (!value) return '';
    if (/^#{1,3}\s/.test(value)) return renderMarkdown(value);
    const list = /^(\d+[.)、]|[-*+•])\s+(.+)$/.exec(value);
    if (!list) return '<div class="release-line">' + renderMarkdown(value) + '</div>';
    const marker = /^\d/.test(list[1]) ? list[1] : '•';
    return '<div class="release-line release-list"><span class="release-marker">' + esc(marker) +
      '</span><div>' + renderMarkdown(list[2]) + '</div></div>';
  }).join('');
  details.dataset.loaded = 'true';
}

function renderReleaseHistory(response) {
  const container = document.getElementById('settings-release-history');
  if (!container) return;
  _releaseHistoryEntries = Array.isArray(response?.releases) ? response.releases : [];
  if (!_releaseHistoryEntries.length) {
    container.innerHTML = `<div class="settings-history-state">${esc(t('settings.historyEmpty'))}</div>`;
    return;
  }
  _releaseHistoryCurrentVersion = String(response.currentVersion || '');
  const state=releaseHistoryState();_releaseHistoryPage=state.page;
  const sourceLabel = response.source === 'remote' ? t('settings.historyRemote') : t('settings.historyBundled');
  const refreshing = response.refreshing
    ? `<div class="settings-history-refreshing"><span aria-hidden="true"></span>${esc(t('settings.historyRefreshing'))}</div>`
    : '';
  const warning = response.warning
    ? `<div class="settings-history-warning" title="${esc(String(response.warning))}">${esc(t('settings.historyFallback'))}</div>`
    : '';
  container.innerHTML = `<div class="settings-history-source">${esc(sourceLabel)}</div>${refreshing}${warning}`+
    `<section class="settings-history-section" id="settings-release-recent"><div class="settings-history-section-heading"><h3>${esc(t('settings.historyRecent'))}</h3></div>${releaseHistoryItems(state.recent,0,true)}</section>`+
    '<section class="settings-history-section" id="settings-release-older"></section>';
  bindReleaseHistoryItems(container);renderReleaseHistoryOlder();
}

async function loadReleaseHistory(manual) {
  const container = document.getElementById('settings-release-history');
  if (!container) return;
  const button = document.getElementById('settings-refresh-history');
  const token = ++_releaseHistoryRequestToken;
  const allowRemote = !!manual || isAutomaticUpdateCheckEnabled();
  if (_releaseHistorySnapshot) {
    renderReleaseHistory({..._releaseHistorySnapshot, refreshing:allowRemote});
  } else {
    container.innerHTML = `<div class="settings-history-state">${esc(t('settings.historyLoading'))}</div>`;
  }
  if (button) button.disabled = true;
  let bundled = null;
  try {
    bundled = await withTimeout(call('get_release_history', {
      source: getUpdateSource(),
      proxy: null,
      allowRemote: false,
    }), 5000, 'Bundled release history request timed out');
    if (token !== _releaseHistoryRequestToken) return;
    _releaseHistorySnapshot = bundled;
    renderReleaseHistory({...bundled, refreshing:allowRemote});
  } catch (error) {
    if (token !== _releaseHistoryRequestToken) return;
    if (!_releaseHistorySnapshot) {
      container.innerHTML = `<div class="settings-history-state settings-history-warning" title="${esc(String(error))}">${esc(t('settings.historyFailed'))}</div>`;
    }
  }

  if (allowRemote && token === _releaseHistoryRequestToken) {
    try {
      const response = await withTimeout(call('get_release_history', {
        source: getUpdateSource(),
        proxy: getUpdateProxy(),
        allowRemote: true,
      }), 35000, 'Release history request timed out');
      if (token !== _releaseHistoryRequestToken) return;
      _releaseHistorySnapshot = response;
      renderReleaseHistory(response);
    } catch (error) {
      if (token !== _releaseHistoryRequestToken) return;
      const fallback = bundled || _releaseHistorySnapshot;
      if (fallback) {
        _releaseHistorySnapshot = {...fallback, warning:String(error), refreshing:false};
        renderReleaseHistory(_releaseHistorySnapshot);
      } else {
        container.innerHTML = `<div class="settings-history-state settings-history-warning" title="${esc(String(error))}">${esc(t('settings.historyFailed'))}</div>`;
      }
    }
  }
  if (token === _releaseHistoryRequestToken && button) button.disabled = false;
}

function onThemeSelectChange(val) {
  applyTheme(val);
}

function applyCustomThemeFromSettings() {
  const textarea = document.getElementById("custom-theme-css");
  if (textarea) {
    localStorage.setItem("rhfiles-custom-theme", textarea.value);
    applyCustomTheme();
  }
}

function resetCustomTheme() {
  localStorage.removeItem("rhfiles-custom-theme");
  const textarea = document.getElementById("custom-theme-css");
  if (textarea) textarea.value = "";
  applyCustomTheme();
}

function uploadThemeFile() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".css";
  RHFilesUI.assign(input,"change",() => {
    const file = input.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const textarea = document.getElementById("custom-theme-css");
      if (textarea) textarea.value = reader.result;
      localStorage.setItem("rhfiles-custom-theme", reader.result);
      applyCustomTheme();
    };
    reader.readAsText(file);
  },"src.js.dialogs.uploadThemeFile.184c403be692");
  input.click();
}

function closeSettings() {
  document.getElementById("settings-dialog").style.display = "none";
}

// --- new file dialog ---
let _newFileTemplates = [];
let _newFileDest = "";
let _newFileIsRight = false;

function newFileTemplateExt(tpl) {
  return String(tpl?.extension || tpl?.ext || "").replace(/^\./, "");
}

function newFileTemplateLabelKey(extension) {
  const keyByExtension = {
    txt: 'template.textFile', md: 'template.markdownFile', html: 'template.htmlFile',
    css: 'template.cssFile', js: 'template.jsFile', py: 'template.pythonFile',
    rs: 'template.rustFile', json: 'template.jsonFile', xml: 'template.xmlFile',
    yaml: 'template.yamlFile', yml: 'template.yamlFile', sh: 'template.shellFile',
    bat: 'template.batchFile',
  };
  const ext = extension.toLowerCase();
  return Object.hasOwn(keyByExtension, ext) ? keyByExtension[ext] : null;
}

function allocateNewFileDialogStem(baseStem, ext, isRight) {
  const pane = isRight ? G.rp : getTab();
  const used = new Set((pane?.entries || []).map(entry => String(entry?.name || '').toLowerCase()));
  const suffix = ext ? "." + ext : "";
  let candidate = baseStem;
  let index = 1;
  while (used.has((candidate + suffix).toLowerCase())) {
    candidate = `${baseStem} (${index++})`;
  }
  return candidate;
}

function syncNewFileDialogDefaultName() {
  const dialogEl = document.getElementById("newfile-dialog");
  const nameInput = document.getElementById("newfile-name");
  if (!dialogEl || dialogEl.style.display !== "flex" || !nameInput) return;
  const current = nameInput.value.trim();
  const prevDefaultStem = nameInput.dataset.defaultStem;
  if (!prevDefaultStem) return;
  const dot = current.lastIndexOf(".");
  const currentStem = dot > 0 ? current.slice(0, dot) : current;
  const ext = dot > 0 ? current.slice(dot + 1) : "";
  if (currentStem !== prevDefaultStem) return;
  const baseStem = typeof defaultNewFileName === 'function' ? defaultNewFileName() : t('dialog.newFileDefault');
  const nextStem = allocateNewFileDialogStem(baseStem, ext, _newFileIsRight);
  nameInput.value = nextStem + (ext ? "." + ext : "");
  nameInput.dataset.defaultStem = nextStem;
}

async function showNewFileDialog(isRight) {
  const dialogEl = document.getElementById("newfile-dialog");
  const container = document.getElementById("newfile-templates");
  const nameInput = document.getElementById("newfile-name");
  if (!dialogEl || !container || !nameInput) return;
  _newFileIsRight = !!isRight;
  _newFileDest = _newFileIsRight ? G.rp.path : getTab().path;
  let templates = [];
  try {
    templates = await call("get_new_file_templates", {});
  } catch (e) { /* fall back to built-in templates below */ }
  if (!Array.isArray(templates) || templates.length === 0) {
    templates = [
      { name: t('template.textFile'), ext: ".txt", content: "" },
      { name: t('template.htmlFile'), ext: ".html", content: "<!DOCTYPE html>\n<html>\n<head><title></title></head>\n<body>\n\n</body>\n</html>" },
      { name: t('template.jsonFile'), ext: ".json", content: "{\n  \n}" },
      { name: t('template.markdownFile'), ext: ".md", content: "# Title\n\n" },
      { name: t('template.jsFile'), ext: ".js", content: "// \n" },
      { name: t('template.cssFile'), ext: ".css", content: "/* */\n" },
      { name: t('template.pythonFile'), ext: ".py", content: "# -*- coding: utf-8 -*-\n\n" },
      { name: t('template.batchFile'), ext: ".bat", content: "@echo off\n\n" },
    ];
  }
  _newFileTemplates = templates;
  container.innerHTML = templates.map((tpl, i) => {
    const ext = newFileTemplateExt(tpl);
    const key = newFileTemplateLabelKey(ext);
    const icon = templateFileIcon(ext);
    return `<button type="button" class="newfile-template${i === 0 ? " selected" : ""}" aria-pressed="${i === 0}" data-idx="${i}" onclick="selectNewFileTemplate(${i})">
      <span class="nft-icon" aria-hidden="true">${icon}</span>
      <span class="nft-name"${key ? ` data-i18n="${key}"` : ""}>${esc(key ? t(key) : tpl.name || ext)}</span>
      <span class="nft-extension">${ext ? "." + esc(ext) : ""}</span>
    </button>`;
  }).join("");
  const defaultExt = templates.length ? newFileTemplateExt(templates[0]) : "txt";
  const baseStem = typeof defaultNewFileName === 'function' ? defaultNewFileName() : t('dialog.newFileDefault');
  const stem = allocateNewFileDialogStem(baseStem, defaultExt, _newFileIsRight);
  nameInput.value = stem + (defaultExt ? "." + defaultExt : "");
  nameInput.dataset.defaultStem = stem;
  RHFilesUI.assign(nameInput,"keydown",e => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter") { e.preventDefault(); createNewFileFromDialog(); }
    else if (e.key === "Escape") { e.preventDefault(); closeNewFile(); }
  },"src.js.dialogs.showNewFileDialog.79e39b3377a3");
  dialogEl.style.display = "flex";
  nameInput.focus();
  nameInput.setSelectionRange(0, stem.length);
}

function selectNewFileTemplate(idx) {
  const tpl = _newFileTemplates[idx];
  if (!tpl) return;
  document.querySelectorAll("#newfile-templates .newfile-template").forEach(el => {
    const selected = Number(el.dataset.idx) === idx;
    el.classList.toggle("selected", selected);
    el.setAttribute("aria-pressed", String(selected));
  });
  const input = document.getElementById("newfile-name");
  if (!input) return;
  const fallbackStem = typeof defaultNewFileName === 'function' ? defaultNewFileName() : t('dialog.newFileDefault');
  let base = input.value.trim();
  if (!base) base = fallbackStem;
  const dot = base.lastIndexOf(".");
  const rawStem = dot > 0 ? base.slice(0, dot) : base;
  const ext = newFileTemplateExt(tpl);
  const stem = input.dataset.defaultStem && rawStem === input.dataset.defaultStem
    ? allocateNewFileDialogStem(fallbackStem, ext, _newFileIsRight)
    : rawStem;
  if (input.dataset.defaultStem && rawStem === input.dataset.defaultStem) {
    input.dataset.defaultStem = stem;
  }
  input.value = stem + (ext ? "." + ext : "");
  input.focus();
  input.setSelectionRange(0, stem.length);
}

async function createNewFileFromDialog() {
  const nameEl = document.getElementById("newfile-name");
  const name = nameEl ? nameEl.value.trim() : "";
  if (!name) return;
  const sel = document.querySelector("#newfile-templates .newfile-template.selected");
  let idx = sel ? parseInt(sel.dataset.idx) : 0;
  const byExt = _newFileTemplates.findIndex(tpl => {
    const ext = newFileTemplateExt(tpl);
    return ext && name.toLowerCase().endsWith("." + ext.toLowerCase());
  });
  if (byExt >= 0) idx = byExt;
  const tpl = _newFileTemplates[idx];
  try {
    await call("create_new_file", { parent: _newFileDest, template: newFileTemplateExt(tpl), name });
    closeNewFile();
    G.lastActivePane = _newFileIsRight ? 'right' : 'left';
    if (typeof updatePaneFocusUI === 'function') updatePaneFocusUI();
    await refresh(_newFileIsRight);
    if (typeof selectNavigatedPath === 'function') {
      selectNavigatedPath(joinFolderPath(_newFileDest, name), _newFileIsRight);
    }
  } catch (e) { alert(t('alert.createFileFailed', {error: e})); }
}

function closeNewFile() {
  const dlg = document.getElementById("newfile-dialog");
  if (dlg) dlg.style.display = "none";
}

// --- folder disk-usage analysis (bundled dust) ---
let _diskUsagePath = '';
let _diskUsageToken = 0;
let _diskUsageRows = [];
let _diskUsageSelected = null;
let _diskUsageRefreshTimer = null;
let _diskUsagePendingPath = '';
let _diskUsageRenderedPath = '';
const DISK_USAGE_NAV_REFRESH_DELAY = 180;

function diskUsageTargetPath(path) {
  const requested = path || getActivePaneState()?.path;
  if (!requested) return '';
  if(typeof isRecyclePath==='function'&&isRecyclePath(requested))return '';
  return requested === 'home://'
    ? (G.homeDirPath || FS_ROOT)
    : normalizeWindowsPathInput(requested);
}

function diskUsagePathsEqual(left, right) {
  return String(left || '').toLocaleLowerCase() === String(right || '').toLocaleLowerCase();
}

function resetDiskUsageSurface(loading) {
  _diskUsageSelected = null;
  _diskUsageRows = [];
  updateDiskUsageActionState();
  const summary = document.getElementById('disk-usage-summary');
  const results = document.getElementById('disk-usage-results');
  if (summary) summary.innerHTML = '';
  if (results) {
    results.innerHTML = loading
      ? `<div class="disk-usage-loading"><span></span>${esc(t('diskUsage.analyzing'))}</div>`
      : '';
  }
}

function pauseDiskUsageAnalysis() {
  if (_diskUsageRefreshTimer) clearTimeout(_diskUsageRefreshTimer);
  _diskUsageRefreshTimer = null;
  _diskUsagePendingPath = '';
  ++_diskUsageToken;
}

function syncDiskUsageWithActiveFolder(path, isRight) {
  if (!G.previewOn || G.inspectorTab !== 'disk') return false;
  const rightActive = G.dualOn && G.lastActivePane === 'right';
  if (typeof isRight === 'boolean' && rightActive !== isRight) return false;
  const nextPath = diskUsageTargetPath(path);
  if (!nextPath) return false;
  const pathChanged = !diskUsagePathsEqual(nextPath, _diskUsagePath);
  if (!pathChanged && (diskUsagePathsEqual(nextPath, _diskUsageRenderedPath) || diskUsagePathsEqual(nextPath, _diskUsagePendingPath))) return false;

  if (_diskUsageRefreshTimer) clearTimeout(_diskUsageRefreshTimer);
  _diskUsageRefreshTimer = null;
  _diskUsagePath = nextPath;
  _diskUsagePendingPath = nextPath;
  ++_diskUsageToken; // invalidate a dust result that belongs to the previous folder
  const pathLabel = document.getElementById('disk-usage-path');
  if (pathLabel) pathLabel.textContent = displayPath(nextPath);
  resetDiskUsageSurface(true);

  _diskUsageRefreshTimer = setTimeout(() => {
    _diskUsageRefreshTimer = null;
    if (!G.previewOn || G.inspectorTab !== 'disk' || !diskUsagePathsEqual(nextPath, _diskUsagePath)) {
      if (diskUsagePathsEqual(nextPath, _diskUsagePendingPath)) _diskUsagePendingPath = '';
      return;
    }
    refreshDiskUsage();
  }, DISK_USAGE_NAV_REFRESH_DELAY);
  return true;
}

function parseDustSize(value) {
  const text = String(value == null ? '' : value).trim().replace(/\s+/g, '');
  const match = /^([\d.]+)([kmgtpe]?)(?:i?b)?$/i.exec(text);
  if (!match) return Number(value) || 0;
  const powers = { '':0, k:1, m:2, g:3, t:4, p:5, e:6 };
  return Number(match[1]) * Math.pow(1024, powers[match[2].toLowerCase()] || 0);
}

function dustDisplayName(path) {
  if(typeof isDevicePath==='function'&&isDevicePath(path))return pathLeaf(path);
  const normalized = String(path || '').replace(/[\\/]+$/, '');
  return normalized.split(/[\\/]/).filter(Boolean).pop() || displayPath(path);
}

function flattenDustTree(node, level, rows) {
  const children = Array.isArray(node?.children) ? node.children : [];
  children.forEach(child => {
    rows.push({ node:child, level });
    flattenDustTree(child, level + 1, rows);
  });
  return rows;
}

function diskUsageNodeIsDirectory(node) {
  return node?.is_dir === true || (Array.isArray(node?.children) && node.children.length > 0);
}

function updateDiskUsageActionState() {
  const enabled = !!_diskUsageSelected;
  ['disk-usage-open', 'disk-usage-reveal', 'disk-usage-copy', 'disk-usage-properties'].forEach(id => {
    const button = document.getElementById(id);
    if (button) button.disabled = !enabled;
  });
}

function selectDiskUsageRow(row, node) {
  document.querySelectorAll('.disk-usage-row.selected').forEach(item => {
    item.classList.remove('selected');
    item.setAttribute('aria-selected', 'false');
  });
  _diskUsageSelected = node || null;
  if (row && node) {
    row.classList.add('selected');
    row.setAttribute('aria-selected', 'true');
    row.focus({preventScroll:true});
  }
  updateDiskUsageActionState();
}

async function revealDiskUsageNode(node) {
  if (!node?.name) return false;
  const path = String(node.name);
  const parent = parentFolderPath(path);
  const isRight = G.dualOn && G.lastActivePane === 'right';
  const opened = isRight ? await rpNavigateTo(parent) : await navigateTo(parent);
  if (opened === false) return false;
  const pane = isRight ? G.rp : getTab();
  const index = (pane.entries || []).findIndex(entry => entry.path.toLowerCase() === path.toLowerCase());
  if (index >= 0) {
    pane.sel.clear();
    pane.sel.add(index);
    pane.lastIdx = index;
    renderFiles(pane, isRight ? 'right-file-list' : 'file-list', isRight ? 'right-status-count' : 'status-count', isRight ? null : 'status-selection', isRight);
    scrollToVisible(index);
    updatePreviewForSelection();
  }
  return true;
}

async function openDiskUsageNode(node) {
  if (!node?.name) return;
  const path = String(node.name);
  if (diskUsageNodeIsDirectory(node)) {
    if (G.dualOn && G.lastActivePane === 'right') await rpNavigateTo(path);
    else await navigateTo(path);
  } else {
    await openFileHandler(path);
  }
}

function showDiskUsageNodeContextMenu(event, node) {
  event.preventDefault();
  event.stopPropagation();
  const path = String(node?.name || '');
  const isDirectory = diskUsageNodeIsDirectory(node);
  showMenuAt(event.clientX, event.clientY, [
    {label:t('ctx.open'), icon:'open', action:() => openDiskUsageNode(node)},
    {label:t('ctx.newTab'), icon:'tab', hidden:!isDirectory, action:() => addTab(path)},
    {label:t('sidebar.openLocation'), icon:'location', action:() => revealDiskUsageNode(node)},
    {label:t('ctx.preview'), icon:'preview', hidden:isDirectory, action:async () => { if (await revealDiskUsageNode(node)) switchInspectorTab('preview'); }},
    {label:'-'},
    {label:t('ctx.copyPath'), icon:'path', action:() => copyPathFromMenu(path)},
    {label:t('diskUsage.analyze'), icon:'disk', hidden:!isDirectory, action:() => showDiskUsageDialog(path)},
    {label:t('ctx.openCmd'), icon:'cmd', hidden:!isDirectory, action:() => runContextCommand('open_terminal', {path, terminal:'cmd'}, 'CMD')},
    {label:t('ctx.openPowerShell'), icon:'powershell', hidden:!isDirectory, action:() => runContextCommand('open_terminal', {path, terminal:'powershell'}, 'PowerShell')},
    {label:'-'},
    {label:t('ctx.properties'), icon:'properties', action:() => showPropertiesDialog(path)},
  ], 'disk-usage-context-menu');
}

function renderDiskUsage(data) {
  const results = document.getElementById('disk-usage-results');
  const summary = document.getElementById('disk-usage-summary');
  if (!results || !summary) return;
  const rows = flattenDustTree(data, 0, []);
  _diskUsageRenderedPath = _diskUsagePath;
  _diskUsagePendingPath = '';
  _diskUsageRows = rows;
  _diskUsageSelected = null;
  updateDiskUsageActionState();
  const total = Math.max(parseDustSize(data?.size), ...rows.map(row => parseDustSize(row.node.size)), 1);
  summary.innerHTML = `<span>${esc(t('diskUsage.total'))}</span><strong>${esc(String(data?.size || fmtSize(total)))}</strong><span class="disk-usage-count">${esc(t('diskUsage.entries', {count:rows.length}))}</span>`;
  if (!rows.length) {
    results.innerHTML = `<div class="disk-usage-empty">${esc(t('diskUsage.empty'))}</div>`;
    return;
  }
  results.innerHTML = rows.map(({node, level}, index) => {
    const bytes = parseDustSize(node.size);
    const percent = Math.max(1, Math.min(100, bytes / total * 100));
    const path = String(node.name || '');
    const isDirectory = typeof node.is_dir==='boolean'?node.is_dir:Array.isArray(node.children);
    return `<button class="disk-usage-row${isDirectory ? ' is-directory' : ''}" data-index="${index}" data-path="${esc(path)}" title="${esc(displayPath(path))}" aria-selected="false">
      <span class="disk-usage-indent" style="width:${Math.min(level, 8) * 16}px"></span>
      <span class="disk-usage-icon">${_fluentIcon({is_dir:isDirectory,path,name:dustDisplayName(path),extension:path.split('.').pop()})}</span>
      <span class="disk-usage-name">${esc(dustDisplayName(path))}</span>
      <span class="disk-usage-bar-track"><span class="disk-usage-bar" style="width:${percent.toFixed(2)}%"></span></span>
      <span class="disk-usage-size">${esc(String(node.size || ''))}</span>
    </button>`;
  }).join('');
  results.querySelectorAll('.disk-usage-row').forEach((row, index) => {
    const node = rows[index]?.node;
    RHFilesUI.listen(row,'click', () => selectDiskUsageRow(row, node),undefined,"src.js.dialogs.renderDiskUsage.d988c3899b0a");
    RHFilesUI.listen(row,'dblclick', () => openDiskUsageNode(node),undefined,"src.js.dialogs.renderDiskUsage.b4c862e1b939");
    RHFilesUI.listen(row,'contextmenu', event => {
      selectDiskUsageRow(row, node);
      showDiskUsageNodeContextMenu(event, node);
    },undefined,"src.js.dialogs.renderDiskUsage.72cc46291a76");
  });
}

async function refreshDiskUsage() {
  if (_diskUsageRefreshTimer) clearTimeout(_diskUsageRefreshTimer);
  _diskUsageRefreshTimer = null;
  const token = ++_diskUsageToken;
  const results = document.getElementById('disk-usage-results');
  const depth = Number(document.getElementById('disk-usage-depth')?.value || 2);
  const analysisPath = _diskUsagePath;
  if (!analysisPath) return;
  _diskUsagePendingPath = analysisPath;
  _diskUsageRenderedPath = '';
  resetDiskUsageSurface(true);
  try {
    const data = await call('analyze_disk_usage', { path:analysisPath, depth, maxEntries:250 });
    if (token !== _diskUsageToken || G.inspectorTab !== 'disk' || !G.previewOn || !diskUsagePathsEqual(analysisPath, _diskUsagePath)) return;
    renderDiskUsage(data);
  } catch (error) {
    if (token !== _diskUsageToken || G.inspectorTab !== 'disk' || !G.previewOn || !diskUsagePathsEqual(analysisPath, _diskUsagePath) || !results) return;
    _diskUsagePendingPath = '';
    results.innerHTML = `<div class="disk-usage-empty"><strong>${esc(t('diskUsage.failed'))}</strong><span>${esc(String(error))}</span></div>`;
  }
}

function showDiskUsageDialog(path) {
  if (_diskUsageRefreshTimer) clearTimeout(_diskUsageRefreshTimer);
  _diskUsageRefreshTimer = null;
  _diskUsagePath = diskUsageTargetPath(path);
  _diskUsagePendingPath = _diskUsagePath;
  ++_diskUsageToken;
  switchInspectorTab('disk');
  document.getElementById('disk-usage-path').textContent = displayPath(_diskUsagePath);
  applyI18n();
  refreshDiskUsage();
}

function activateDiskUsageTab() {
  switchInspectorTab('disk');
  if (!syncDiskUsageWithActiveFolder()) {
    if (!_diskUsagePath) showDiskUsageDialog();
    else document.getElementById('disk-usage-path').textContent = displayPath(_diskUsagePath);
  }
}

function closeDiskUsageDialog() {
  if (G.inspectorTab === 'disk') setInspectorMode('closed', false);
}

function openSelectedDiskUsageItem() {
  return openDiskUsageNode(_diskUsageSelected);
}

function revealSelectedDiskUsageItem() {
  return revealDiskUsageNode(_diskUsageSelected);
}

function copySelectedDiskUsagePath() {
  if (_diskUsageSelected?.name) return copyPathFromMenu(String(_diskUsageSelected.name));
}

function showSelectedDiskUsageProperties() {
  if (_diskUsageSelected?.name) return showPropertiesDialog(String(_diskUsageSelected.name));
}

document.addEventListener('DOMContentLoaded', () => {
  RHFilesUI.listen(document.getElementById('disk-usage-results'),'keydown', event => {
    const row = event.target.closest('.disk-usage-row');
    if (!row) return;
    const index = Number(row.dataset.index);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      const nextIndex = Math.max(0, Math.min(_diskUsageRows.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
      const nextRow = document.querySelector(`.disk-usage-row[data-index="${nextIndex}"]`);
      if (nextRow) selectDiskUsageRow(nextRow, _diskUsageRows[nextIndex]?.node);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      openDiskUsageNode(_diskUsageRows[index]?.node);
    } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault();
      event.stopPropagation();
      const rect = row.getBoundingClientRect();
      showDiskUsageNodeContextMenu({preventDefault(){}, stopPropagation(){}, clientX:rect.left + 18, clientY:rect.bottom}, _diskUsageRows[index]?.node);
    }
  },undefined,"src.js.dialogs.top.2774774f09a1");
});

// --- toolbar customization ---
const TOOLBAR_BUTTONS = [
  { id: "btn-new", labelKey: 'tb.newFolder' },
  { id: "btn-cut", labelKey: 'tb.cut' },
  { id: "btn-copy", labelKey: 'tb.copy' },
  { id: "btn-paste", labelKey: 'tb.paste' },
  { id: "btn-rename", labelKey: 'tb.rename' },
  { id: "btn-delete", labelKey: 'tb.delete' },
  { id: "btn-sort", labelKey: 'tb.sort' },
  { id: "btn-hidden", labelKey: 'tb.hidden' },
  { id: "btn-group", labelKey: 'tb.group' },
  { id: "btn-layout-details", labelKey: 'tb.details' },
  { id: "btn-layout-thumbnails", labelKey: 'tb.thumbnails' },
  { id: "btn-layout-cards", labelKey: 'tb.cards' },
  { id: "btn-layout-columns", labelKey: 'tb.columns' },
  { id: "btn-disk-usage", labelKey: 'tb.diskUsage' },
  { id: "btn-media-waterfall", labelKey: 'tb.mediaWaterfall' },
  { id: "btn-preview", labelKey: 'tb.preview' },
  { id: "btn-dual", labelKey: 'tb.dualPane' },
  { id: "btn-theme", labelKey: 'tb.theme' },
  { id: "btn-refresh", labelKey: 'tb.refresh' },
  { id: "btn-nearby", labelKey: 'nearby.title' },
];

function loadToolbarConfig() {
  try {
    const saved = localStorage.getItem("rhfiles-toolbar");
    if (saved) {
      const config = JSON.parse(saved);
      if ((config.version || 1) < 2) {
        if (!config.visible.includes('btn-disk-usage')) config.visible.push('btn-disk-usage');
      }
      if ((config.version || 1) < 3) {
        config.visible = config.visible.filter(id => id !== 'btn-layout-icons');
        if (!config.visible.includes('btn-layout-cards')) config.visible.push('btn-layout-cards');
        config.version = 3;
        localStorage.setItem('rhfiles-toolbar', JSON.stringify(config));
      }
      if ((config.version || 1) < 4) {
        if (!config.visible.includes('btn-nearby')) config.visible.push('btn-nearby');
        config.version=4;localStorage.setItem('rhfiles-toolbar',JSON.stringify(config));
      }
      if ((config.version || 1) < 5) {
        if (!config.visible.includes('btn-media-waterfall')) config.visible.push('btn-media-waterfall');
        config.version=5;localStorage.setItem('rhfiles-toolbar',JSON.stringify(config));
      }
      return config;
    }
  } catch(e) {}
  return { version: 5, visible: TOOLBAR_BUTTONS.map(b => b.id) };
}

function applyToolbarConfig() {
  const config = loadToolbarConfig();
  const toolbar = document.querySelector(".command-bar");
  if (!toolbar) return;
  const allBtns = toolbar.querySelectorAll(":scope > .cmd, :scope > .tb[id], .layout-switcher > .layout-btn");
  const visibleSet = new Set(config.visible);
  allBtns.forEach(btn => {
    const id = btn.id || btn.dataset.layout && ("btn-layout-" + btn.dataset.layout);
    if (!id) return;
    // Settings must never disappear behind a toolbar customization. Otherwise
    // the neighboring sun/theme button is easily mistaken for Settings.
    if (id === 'btn-settings') {
      btn.style.display = '';
      return;
    }
    if (visibleSet.has(id)) {
      btn.style.display = "";
    } else {
      btn.style.display = "none";
    }
  });
}

function renderToolbarConfig() {
  const container = document.getElementById("toolbar-config-list");
  if (!container) return;
  const config = loadToolbarConfig();
  const visibleSet = new Set(config.visible);
  container.innerHTML = TOOLBAR_BUTTONS.map(b =>
    `<label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;padding:2px 0">
      <input type="checkbox" ${visibleSet.has(b.id) ? "checked" : ""} onchange="toggleToolbarBtn('${b.id}', this.checked)">
      ${esc(t(b.labelKey))}
    </label>`
  ).join("");
}

function toggleToolbarBtn(id, visible) {
  const config = loadToolbarConfig();
  if (visible) {
    if (!config.visible.includes(id)) config.visible.push(id);
  } else {
    config.visible = config.visible.filter(v => v !== id);
  }
  localStorage.setItem("rhfiles-toolbar", JSON.stringify(config));
  applyToolbarConfig();
}

function resetToolbarConfig() {
  localStorage.removeItem("rhfiles-toolbar");
  applyToolbarConfig();
  renderToolbarConfig();
}

// --- shortcut customization ---
const SHORTCUT_LABEL_KEYS = {
  "nav.up": "cmd.goUp",
  "nav.down": "cmd.openInto",
  "nav.back": "cmd.goBack",
  "nav.forward": "cmd.goForward",
  "nav.refresh": "cmd.refresh",
  "nav.address": "cmd.focusAddress",
  "nav.open": "cmd.openInto",
  "nav.home": "cmd.jumpFirst",
  "nav.end": "cmd.jumpLast",
  "file.contextMenu": "cmd.contextMenu",
  "file.copy": "cmd.copy",
  "file.copyPaths": "cmd.copyPaths",
  "file.cut": "cmd.cut",
  "file.paste": "cmd.paste",
  "file.delete": "cmd.delete",
  "file.deletePermanently": "cmd.deletePermanently",
  "file.rename": "cmd.rename",
  "file.newFolder": "cmd.newFolder",
  "file.newFile": "cmd.newFile",
  "file.selectAll": "cmd.selectAll",
  "file.invertSelection": "cmd.invertSelection",
  "file.properties": "cmd.properties",
  "file.quicklook": "cmd.quickLook",
  "file.toggleFavorite": "cmd.toggleFavorite",
  "file.undo": "cmd.undo",
  "file.redo": "cmd.redo",
  "view.fullscreen": "cmd.fullscreen",
  "view.previewFullscreen": "cmd.previewFullscreen",
  "view.diskUsage": "cmd.diskUsage",
  "view.dualPane": "cmd.toggleDualPane",
  "view.hidden": "cmd.toggleHidden",
  "view.switchPane": "cmd.switchPane",
  "view.grouping": "cmd.toggleGrouping",
  "window.new": "cmd.newWindow",
  "window.pip": "cmd.togglePip",
  "palette": "cmd.commandPalette",
  "settings": "cmd.settings",
  "tab.new": "cmd.newTab",
  "tab.close": "cmd.closeTab",
  "tab.reopen": "cmd.reopenTab",
  "tab.next": "cmd.nextTab",
  "tab.previous": "cmd.previousTab",
  "typeSearch.next": "cmd.typeSearchNext",
  "typeSearch.previous": "cmd.typeSearchPrevious",
  "search.toggleScope": "cmd.toggleSearchScope",
  "integration.quickSwitch": "cmd.syncSystemDialog",
};

function renderShortcutConfig() {
  const container = document.getElementById("shortcut-config-list");
  if (!container) return;
  const bindings = getShortcutBindings();
  const entries = Object.entries(SHORTCUT_LABEL_KEYS).filter(([id]) => !IS_MAC || id !== 'integration.quickSwitch');
  container.innerHTML = entries.map(([actionId, labelKey]) => {
    const label = t(labelKey);
    const keys = bindings[actionId] || [];
    const keyInputs = keys.map((k, i) =>
      `<input type="text" class="shortcut-key-input" readonly value="${esc(k)}" data-action="${actionId}" data-index="${i}" data-original="${esc(k)}" style="width:140px;font-size:12px;padding:3px 8px;background:var(--bg-input);color:var(--text);border:1px solid var(--border);border-radius:3px;cursor:pointer;text-align:center" onclick="recordShortcut(this)">`
    ).join("");
    return `<div style="display:flex;align-items:center;gap:8px;padding:2px 0">
      <span style="width:160px;font-size:12px;flex-shrink:0">${esc(label)}</span>
      <div style="display:flex;gap:4px;align-items:center">${keyInputs}</div>
       <button class="shortcut-binding-btn add" title="${esc(t('settings.addShortcut'))}" aria-label="${esc(t('settings.addShortcut'))}" onclick="addShortcutBinding('${actionId}')"><span aria-hidden="true"></span></button>
       <button class="shortcut-binding-btn remove" title="${esc(t('settings.removeShortcut'))}" aria-label="${esc(t('settings.removeShortcut'))}" onclick="removeShortcutBinding('${actionId}')"><span aria-hidden="true"></span></button>
    </div>`;
  }).join("");
}

function recordShortcut(input) {
  input.classList.add("shortcut-recorder");
  input.value = t('notice.shortcutHelp');
  input.focus();
}

function addShortcutBinding(actionId) {
  const bindings = getShortcutBindings();
  if (!bindings[actionId]) bindings[actionId] = [];
  if (bindings[actionId].length < 4) {
    bindings[actionId].push("");
    saveShortcutBindings(bindings);
    _shortcutBindings = bindings;
    renderShortcutConfig();
    const inputs = document.querySelectorAll(`.shortcut-key-input[data-action="${actionId}"]`);
    const last = inputs[inputs.length - 1];
    if (last) recordShortcut(last);
  }
}

function removeShortcutBinding(actionId) {
  const bindings = getShortcutBindings();
  if (bindings[actionId] && bindings[actionId].length > 0) {
    bindings[actionId].pop();
    saveShortcutBindings(bindings);
    _shortcutBindings = bindings;
    renderShortcutConfig();
  }
}

function resetShortcuts() {
  localStorage.removeItem("rhfiles-shortcuts");
  _shortcutBindings = null;
  renderShortcutConfig();
  if (typeof scheduleFileDialogIntegrationSync === 'function') scheduleFileDialogIntegrationSync(true);
  showNotice(t('notice.shortcutsReset'));
}

// --- import/export ---
async function collectAllLocalData() {
  const data = { _version: 2, _exportDate: new Date().toISOString() };
  const keys = [
    "rhfiles-settings", "rhfiles-lang", "rhfiles-layout", "rhfiles-tabs",
    "rhfiles-shortcuts", "rhfiles-toolbar", "rhfiles-custom-theme",
    "rhfiles-groupBy", "rhfiles-theme", "rhfiles-folder-layouts",
    "rhfiles-tags", "rhfiles-pinned", "rhfiles-recent", "rhfiles-search-history",
  ];
  for (const k of keys) {
    const v = localStorage.getItem(k);
    if (v !== null) data[k] = v;
  }
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k.startsWith("rhfiles-") && !data.hasOwnProperty(k)) {
      data[k] = localStorage.getItem(k);
    }
  }
  try {
    const dbData = await call("db_export_all", {});
    if (dbData) {
      if (dbData.db_tags) data._db_tags = dbData.db_tags;
      if (dbData.db_layouts) data._db_layouts = dbData.db_layouts;
      if (dbData.db_pinned) data._db_pinned = dbData.db_pinned;
      if (dbData.db_network_favorites) data._db_network_favorites = dbData.db_network_favorites;
    }
  } catch (e) {}
  return data;
}

function exportAllData() {
  collectAllLocalData().then(data => {
    const json = JSON.stringify(data, null, 2);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `rhfiles-backup-${new Date().toISOString().slice(0,10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showNotice(t('notice.dataExported'));
  });
}

function importAllData() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".json";
  RHFilesUI.assign(input,"change",() => {
    const file = input.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const data = JSON.parse(reader.result);
        if (!data._version) { alert(t('alert.invalidBackup')); return; }
        await call('config_sync_disable',{});
        for (const k in data) {
          if (k.startsWith("_")) continue;
          localStorage.setItem(k, data[k]);
        }
        _shortcutBindings = null;
        const dbTags = data._db_tags || "";
        const dbLayouts = data._db_layouts || "";
        const dbPinned = data._db_pinned || "";
        const dbNetFavs = data._db_network_favorites || "";
        if (dbTags || dbLayouts || dbPinned || dbNetFavs) {
          call("db_import_all", { tagsJson: dbTags, layoutsJson: dbLayouts, pinnedJson: dbPinned, networkFavoritesJson: dbNetFavs }).then(() => {
            showNotice(t('notice.dataImported'));
            setTimeout(() => location.reload(), 1500);
          }).catch(e => {
            showNotice(t('alert.importSqliteFailed', {error: e}));
            setTimeout(() => location.reload(), 1500);
          });
        } else {
          showNotice(t('notice.dataImportedLsOnly'));
          setTimeout(() => location.reload(), 1500);
        }
      } catch (e) {
        alert(t('alert.parseBackupFailed', {error: e.message}));
      }
    };
    reader.readAsText(file);
  },"src.js.dialogs.importAllData.184c403be692");
  input.click();
}

async function clearAllData() {
  if (!confirm(t('confirm.clearAllData'))) return;
  try { await call('db_clear_all',{}); } catch(error) { showNotice(String(error));return; }
  const keysToRemove = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k.startsWith("rhfiles-")) keysToRemove.push(k);
  }
  for (const k of keysToRemove) localStorage.removeItem(k);
  _shortcutBindings = null;
  showNotice(t('notice.dataCleared'));
  setTimeout(() => location.reload(), 1500);
}
