// ops.js — file operations + context menu

function resolveRightPane(isRight) {
  return typeof isRight === 'boolean' ? isRight : (G.dualOn && G.lastActivePane === 'right');
}

function isCloudPath(isRight) {
  if (IS_MAC) return false; // Windows Cloud Files pin/unpin commands have no macOS equivalent.
  const path = isRight ? G.rp.path : getTab().path;
  const pl = path.toLowerCase();
  return pl.includes("onedrive") || pl.includes("google drive") || pl.includes("my drive") || pl.includes("dropbox");
}

function showConfirmDialog(options) {
  const config = options || {};
  return new Promise(resolve => {
    document.querySelector('.app-confirm-overlay')?.remove();
    const overlay = document.createElement('div');
    overlay.className = 'overlay app-confirm-overlay';
    overlay.tabIndex = -1;
    const backdrop = document.createElement('div');
    backdrop.className = 'dialog-backdrop';
    const box = document.createElement('div');
    box.className = 'dialog-box app-confirm-box';
    if (config.kind === 'update') box.classList.add('app-confirm-box-update');
    box.setAttribute('role', 'alertdialog');
    box.setAttribute('aria-modal', 'true');
    const body = document.createElement('div');
    body.className = 'app-confirm-body';
    const icon = document.createElement('div');
    icon.className = 'app-confirm-icon';
    if (config.kind === 'update') {
      icon.classList.add('update');
      icon.innerHTML = '<svg viewBox="0 0 24 24" fill="none"><path d="M12 4v11m0 0 4-4m-4 4-4-4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><path d="M5 17v2h14v-2" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
    } else if(config.kind === 'restore') {
      icon.innerHTML='<svg viewBox="0 0 24 24" fill="none"><path d="M4 8h9a7 7 0 0 1 0 14M4 8l4-4M4 8l4 4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    } else {
      icon.innerHTML = '<svg viewBox="0 0 24 24" fill="none"><path d="M8 3h8l1 3h3v2H4V6h3l1-3zM6.5 9h11l-.7 11H7.2L6.5 9z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M10 12v5M14 12v5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
    }
    const copy = document.createElement('div');
    copy.className = 'app-confirm-copy';
    const title = document.createElement('div');
    title.className = 'app-confirm-title';
    title.textContent = config.title || t('confirm.deleteTitle');
    const message = document.createElement('div');
    message.className = 'app-confirm-message';
    message.textContent = config.message || '';
    const detail = document.createElement('div');
    detail.className = 'app-confirm-detail';
    const detailText = String(config.detail || '');
    if (config.detailMarkdown && typeof renderMarkdown === 'function') {
      detail.classList.add('app-confirm-detail-markdown');
      detail.innerHTML = renderMarkdown(detailText);
    } else {
      detail.textContent = detailText;
    }
    copy.append(title, message);
    if (detailText) copy.appendChild(detail);
    body.append(icon, copy);
    const actions = document.createElement('div');
    actions.className = 'dialog-actions';
    const cancel = document.createElement('button');
    cancel.className = 'dialog-btn';
    cancel.textContent = config.cancelLabel || t('btn.cancel');
    const confirm = document.createElement('button');
    confirm.className = config.kind === 'update' || config.kind === 'restore' ? 'dialog-btn primary' : 'dialog-btn danger';
    confirm.textContent = config.confirmLabel || t('btn.delete');
    actions.append(cancel, confirm);
    box.append(body, actions);
    overlay.append(backdrop, box);
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      overlay.remove();
      resolve(value);
    };
    RHFilesUI.listen(cancel,'click', () => finish(false),undefined,"src.js.ops.showConfirmDialog.6c6d1843e1da");
    RHFilesUI.listen(confirm,'click', () => finish(true),undefined,"src.js.ops.showConfirmDialog.a741b6cfd265");
    RHFilesUI.listen(backdrop,'click', () => finish(false),undefined,"src.js.ops.showConfirmDialog.e8769f2da61b");
    RHFilesUI.listen(overlay,'keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); finish(false); }
    },undefined,"src.js.ops.showConfirmDialog.ab0cc42416e2");
    document.body.appendChild(overlay);
    requestAnimationFrame(() => { overlay.focus(); cancel.focus(); });
  });
}

// --- file ops ---
let _deleteRequestActive = false;

function archiveSelectionIsReadOnly(selection) {
  if(selection.some(file=>file.recycle_id)){showNotice(recycleText('restoreFirst'));return true;}
  if(selection.some(file=>file.is_recycle_entry||(typeof isRecyclePath==='function'&&isRecyclePath(file.path)))){
    showNotice(String(_lang||'').startsWith('zh')
      ?'回收站是虚拟入口，不能复制、剪切、重命名或删除。'
      :'Recycle Bin is a virtual entry and cannot be copied, moved, renamed, or deleted.');
    return true;
  }
  if (!selection.some(file => file.archive_entry)) return false;
  showNotice(t('archive.readOnly'));
  return true;
}

async function deleteSelected(isRight) {
  isRight = resolveRightPane(isRight);
  if(typeof isRecyclePath==='function'&&isRecyclePath((isRight?G.rp:getTab()).path))return recycleDelete(false,isRight?G.rp:getTab());
  const sel = getSelectedPaths(isRight);
  if (archiveSelectionIsReadOnly(sel)) return;
  if (!sel.length || _deleteRequestActive) return;
  _deleteRequestActive = true;
  const message = sel.length === 1
    ? t('confirm.deleteItem', {name: sel[0].name})
    : t('confirm.deleteItems', {count: sel.length});
  const onNetwork = sel.some(file => /^\\\\/.test(String(file.path || '')) || isFtpPath(file.path));
  const onDevice = sel.some(file => typeof isDevicePath==='function'&&isDevicePath(file.path));
  const detail = onNetwork ? t('confirm.networkDeleteHint') : t(onDevice ? 'confirm.deviceRecycleBinHint' : 'confirm.recycleBinHint');
  let confirmed = true;
  if (G.settings.confirmRecycleDelete !== false) {
    try {
      confirmed = await showConfirmDialog({
        title: t('confirm.deleteTitle'),
        message,
        detail,
        confirmLabel: t('btn.delete'),
      });
    } finally {
      _deleteRequestActive = false;
    }
  } else {
    _deleteRequestActive = false;
  }
  if (!confirmed) return;
  const deletedPaths = sel.map(function(file) { return file.path; });
  const taskId = showProgress(t('status.deleting'), {
    indeterminate: true,
    cancellable: true,
    currentName: sel[0]?.name || '',
    currentPath: deletedPaths[0] || '',
    totalItems: deletedPaths.length,
    aggregateProgress: true,
  });
  try {
    const outcome = await call('delete_files', {paths: deletedPaths, operationId: taskId,
      ...(sel.some(f=>f.remote_revision)?{revisions:Object.fromEntries(sel.filter(f=>f.remote_revision).map(f=>[f.path,f.remote_mutation_revision||f.remote_revision]))}:{})});
    const actuallyDeleted = Array.isArray(outcome?.deleted) ? outcome.deleted : deletedPaths;
    const recyclable = actuallyDeleted.filter(path => !isFtpPath(path) && !String(path).startsWith('\\\\') && !(typeof isDevicePath==='function'&&isDevicePath(path)));
    if (recyclable.length || outcome?.historyId) trackDelete(recyclable, outcome?.historyId, actuallyDeleted.length);
    await refresh();
    if (outcome?.cancelled) {
      cancelOperationTask(taskId, t('tasks.deleteCancelledDetail', {
        completed: actuallyDeleted.length,
        total: deletedPaths.length,
      }));
    } else if (outcome?.errors?.length) {
      failOperationTask(taskId, outcome.errors);
      alert(t('alert.deleteFailed', {error: outcome.errors.join('\n')}));
    } else {
      completeOperationTask(taskId);
    }
  } catch (error) {
    failOperationTask(taskId, error);
    alert(t('alert.deleteFailed', {error}));
  }
}

async function deleteSelectedPermanently(isRight) {
  isRight=resolveRightPane(isRight);
  if(typeof isRecyclePath==='function'&&isRecyclePath((isRight?G.rp:getTab()).path))return recycleDelete(false,isRight?G.rp:getTab());
  const sel = getSelectedPaths(isRight);
  if (archiveSelectionIsReadOnly(sel)) return;
  if (!sel.length || _deleteRequestActive) return;
  if (sel.some(file => typeof isDevicePath === 'function' && isDevicePath(file.path))) {
    showNotice(String(_lang || '').startsWith('zh')
      ? 'RHFiles 设备不支持直接彻底删除，已转发为「删除」移入对方回收站。'
      : 'RHFiles devices do not support direct permanent deletion; forwarded to Delete (moved to the device’s Recycle Bin).');
    return deleteSelected(isRight);
  }
  _deleteRequestActive = true;
  const message = sel.length === 1
    ? t('confirm.permanentDeleteItem', {name: sel[0].name})
    : t('confirm.permanentDeleteItems', {count: sel.length});
  let finalConfirmation = false;
  try {
    const firstConfirmation = await showConfirmDialog({
      title: t('confirm.permanentDeleteTitle'),
      message,
      detail: t('confirm.permanentDeleteWarning'),
      confirmLabel: t('btn.continue'),
    });
    if (!firstConfirmation) return;

    finalConfirmation = await showConfirmDialog({
      title: t('confirm.permanentDeleteFinalTitle'),
      message,
      detail: t('confirm.permanentDeleteFinalWarning'),
      confirmLabel: t('btn.deletePermanently'),
    });
  } finally {
    _deleteRequestActive = false;
  }
  if (!finalConfirmation) return;

  const deletedPaths = sel.map(function(file) { return file.path; });
  const taskId = showProgress(t('status.deletingPermanently'), {
    indeterminate: true,
    cancellable: true,
    currentName: sel[0]?.name || '',
    currentPath: deletedPaths[0] || '',
    totalItems: deletedPaths.length,
    aggregateProgress: true,
  });
  try {
    const outcome = await call('delete_files_permanently', {
      paths: deletedPaths,
      operationId: taskId,
      ...(sel.some(f=>f.remote_revision)?{revisions:Object.fromEntries(sel.filter(f=>f.remote_revision).map(f=>[f.path,f.remote_mutation_revision||f.remote_revision]))}:{}),
    });
    await refresh();
    const actuallyDeleted = Array.isArray(outcome?.deleted) ? outcome.deleted : [];
    if (outcome?.cancelled) {
      cancelOperationTask(taskId, t('tasks.deleteCancelledDetail', {
        completed: actuallyDeleted.length,
        total: deletedPaths.length,
      }));
    } else if (outcome?.errors?.length) {
      failOperationTask(taskId, outcome.errors);
      alert(t('alert.deleteFailed', {error: outcome.errors.join('\n')}));
    } else {
      completeOperationTask(taskId);
    }
  } catch (error) {
    failOperationTask(taskId, error);
    alert(t('alert.deleteFailed', {error}));
  }
}

async function renameEntry(file, newName, isRight) {
  const oldPath = file.path;
  const parent = parentFolderPath(oldPath);
  const target = await call('inspect_rename_target', {path: oldPath, newName});
  let finalName = newName;
  if (target.exists && !target.sameEntry) {
    const action = await new Promise(resolve => showConflictDialog(file.name, newName, oldPath, target.path,
      choice => resolve(choice), {canMerge: target.canMerge, replaceDirectory: target.isDirectory, allowApplyAll:false}));
    if (action === 'cancel' || action === 'skip') return false;
    if (action === 'rename') {
      finalName = await allocateUniqueName(parent, newName, new Set());
    } else {
      const taskId = createOperationTaskId();
      const state = {action:null};
      try {
        if (action === 'merge') {
          const result = await mergeFoldersIfNeeded(oldPath, target.path, 'move', taskId,
            (src, dest, options) => chooseTransferConflict(src, dest, state, options),
            (path, index, total, merging = true) => showProgress(t(merging ? 'status.merging' : 'tasks.preparing'), {
              taskId, indeterminate:true, cancellable:true, currentPath:path, currentName:pathLeaf(path), currentIndex:index, totalItems:total,
            }));
          if (!result) throw new Error(t('alert.mergeTargetChanged'));
          if (result.errors.length) throw new Error(result.errors.join('\n'));
          if (result.cancelled) cancelOperationTask(taskId);
          else {
            completeOperationTask(taskId);
            if (!result.sourceRemoved) showNotice(t('status.mergeSourceRetained'));
          }
          return result.changed;
        }
        if (action !== 'replace' && action !== 'replace-directory') return false;
        showProgress(t('status.moving'), {taskId, indeterminate:true, cancellable:true, currentPath:oldPath});
        // The backend stages the incoming item and rolls back failed commits.
        // Never pre-delete the existing destination just to make rename succeed.
        await call('move_with_progress', {src:oldPath, dest:parent, targetName:newName,
          overwrite:true, replaceDirectory:action === 'replace-directory', operationId:taskId,
          expectedSourceRevision:target.sourceRevision,expectedTargetRevision:target.targetRevision});
        completeOperationTask(taskId);
        return true;
      } catch (error) {
        failOperationTask(taskId, error);
        throw error;
      } finally {
        await refresh(isRight);
        selectNavigatedPath(target.path, isRight);
      }
    }
  }
  const renamed = await call('rename_file', {path:oldPath, newName:finalName,expectedSourceRevision:target.sourceRevision});
  const newPath = joinFolderPath(parent, finalName);
  trackRename(oldPath, newPath, renamed?.revision);
  await refresh(isRight);
  selectNavigatedPath(newPath, isRight);
  return true;
}

function inlineRenameNameElement(rowEl) {
  if (!rowEl || typeof rowEl.querySelector !== 'function') return null;
  return rowEl.querySelector(".row-fname, .card-file-name, .tile-file-name, .thumb-name, .column-item-name");
}

function startInlineRename(rowEl, file, isRight, onCancel) {
  const nameEl = inlineRenameNameElement(rowEl);
  if (!nameEl) return false;
  const listId = isRight ? "right-file-list" : "file-list";
  const listEl = typeof document.getElementById === 'function' ? document.getElementById(listId) : null;
  const origName = file.name;
  const ext = file.is_dir ? "" : (file.extension ? "." + file.extension : "");
  const baseName = file.is_dir ? origName : (ext ? origName.slice(0, -ext.length) : origName);

  const input = document.createElement("input");
  input.type = "text";
  input.className = "rename-input";
  input.value = origName;
  // Chromium can start HTML drag on a draggable ancestor before an input
  // receives a text selection. Give the editor ownership until it closes.
  const wasDraggable=rowEl.draggable;
  rowEl.draggable=false;
  nameEl.replaceWith(input);
  try {
    input.focus({ preventScroll: true });
  } catch (_) {
    input.focus();
  }
  if (!file.is_dir && ext) {
    input.setSelectionRange(0, baseName.length);
  } else {
    input.select();
  }

  const flushDeferredRefresh = () => {
    if (!listEl?._pendingBackgroundRefresh) return;
    listEl._pendingBackgroundRefresh = false;
    const pane = isRight ? G.rp : getTab();
    if (pane && typeof _refreshTabInBackground === 'function') {
      _refreshTabInBackground(pane, isRight);
    }
  };

  let done = false;
  const commit = async () => {
    if (done) return; done = true;
    rowEl.draggable=wasDraggable;
    const newName = input.value.trim();
    if (!input.isConnected) {
      flushDeferredRefresh();
      return;
    }
    input.replaceWith(nameEl);
    nameEl.textContent = file.name;
    if (!newName || newName === origName) {
      flushDeferredRefresh();
      return;
    }
    if (listEl) listEl._pendingBackgroundRefresh = false;
    try {
      await renameEntry(file, newName, isRight);
    } catch (e) { alert(t('alert.renameFailed', { error: e })); }
  };
  const cancel = async () => {
    if (done) return; done = true;
    rowEl.draggable=wasDraggable;
    if (input.isConnected) input.replaceWith(nameEl);
    nameEl.textContent = file.name;
    // Cancelling restores the original row, so keep it selected instead of
    // dropping the selection the user had before starting the rename.
    selectNavigatedPath(file.path, isRight);
    if (onCancel) { try { await onCancel(); } catch(e) {} }
    flushDeferredRefresh();
  };

  RHFilesUI.listen(input,"dragstart", e => { e.stopPropagation(); },undefined,"desktop.rename.dragtext");
  RHFilesUI.listen(input,"contextmenu", e => { e.stopPropagation(); },undefined,"desktop.rename.context");
  RHFilesUI.listen(input,"mousedown", e => {
    e.stopPropagation();
    // F2 preselects the stem. A plain press should start a fresh selection,
    // including when it lands inside the old one. Keep Shift-click extension.
    if(e.button===0&&!e.shiftKey&&e.detail===1&&input.selectionStart!==input.selectionEnd)
      input.setSelectionRange(input.selectionStart,input.selectionStart);
  },undefined,"src.js.ops.startInlineRename.e8f3c0a4d1b2");
  RHFilesUI.listen(input,"click", e => { e.stopPropagation(); },undefined,"src.js.ops.startInlineRename.7a91c5d4e2f3");
  RHFilesUI.listen(input,"dblclick", e => { e.stopPropagation(); },undefined,"src.js.ops.startInlineRename.4b62e8a1c9d0");
  RHFilesUI.listen(input,"keydown", e => {
    e.stopPropagation();
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter") { e.preventDefault(); commit(); }
    if (e.key === "Escape") { e.preventDefault(); cancel(); }
  },undefined,"src.js.ops.startInlineRename.b139a679e52e");
  RHFilesUI.listen(input,"blur", () => commit(),undefined,"src.js.ops.startInlineRename.1a8f1cf4d832");
  return true;
}

async function renamePrompt(isRight) {
  isRight = resolveRightPane(isRight);
  const sel = getSelectedPaths(isRight);
  if (archiveSelectionIsReadOnly(sel)) return;
  if (sel.length !== 1) return;
  const target = sel[0];
  const pane = isRight ? G.rp : getTab();
  const listId = isRight ? "right-file-list" : "file-list";
  const listEl = document.getElementById(listId);
  const key = path => windowsPathKey(typeof normalizeWindowsPathInput === 'function' ? normalizeWindowsPathInput(path) : path);
  const targetKey = key(target.path);
  let row = null;
  if (pane?.entries?.length && !(typeof activeColumnSelection === 'function' && activeColumnSelection(pane))) {
    const idx = pane.entries.findIndex(entry => key(entry.path) === targetKey);
    if (idx >= 0) {
      if (typeof listEl?._revealFileIndex === 'function') row = listEl._revealFileIndex(idx);
      else if (typeof scrollToVisible === 'function') row = scrollToVisible(idx, isRight);
    }
  }
  if (!row) {
    const rows = document.querySelectorAll(`#${listId} .file-row, #${listId} .column-item`);
    for (const candidate of rows) {
      if (key(candidate.dataset.path) === targetKey) {
        row = candidate;
        break;
      }
    }
  }
  if (!row) return;
  if (G.layout !== 'details' && typeof row.scrollIntoView === 'function') {
    row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  startInlineRename(row, target, isRight);
}

async function newFolder(isRight) {
  isRight = resolveRightPane(isRight);
  const destPath = isRight ? G.rp.path : getTab().path;
  if(typeof isRecyclePath==='function'&&isRecyclePath(destPath)){showNotice(recycleText('restoreFirst'));return;}
  try {
    const baseName = typeof defaultNewFolderName === 'function'
      ? defaultNewFolderName()
      : t('dialog.newFolderDefault');
    const createdPath = await call("new_folder", { parent: destPath, baseName });
    G.lastActivePane = isRight ? 'right' : 'left';
    if (typeof updatePaneFocusUI === 'function') updatePaneFocusUI();
    await refresh(isRight);
    _findAndRename(isRight, createdPath);
  } catch (e) { alert(t('alert.newFolderFailed', { error: e })); }
}

async function copySelected(isRight) {
  isRight = resolveRightPane(isRight);
  const sel = getSelectedPaths(isRight);
  if (archiveSelectionIsReadOnly(sel)) return;
  if (!sel.length) return;
  const clipboard = { op: "copy", paths: new Set(sel.map(f => f.path)), sequence: 0 };
  G.clipboard = clipboard;
  renderClipboardSelection(isRight);
  if (!window.__rhfilesSuppressNativeClipboard) {
    try {
      clipboard.sequence = Number(await call('set_windows_file_clipboard', {
        paths: [...clipboard.paths],
        cut: false,
      })) || 0;
    } catch (error) {}
  }
}

async function cutSelected(isRight) {
  isRight = resolveRightPane(isRight);
  const sel = getSelectedPaths(isRight);
  if (archiveSelectionIsReadOnly(sel)) return;
  if (!sel.length) return;
  const clipboard = { op: "cut", paths: new Set(sel.map(f => f.path)), sequence: 0 };
  G.clipboard = clipboard;
  renderClipboardSelection(isRight);
  if (!window.__rhfilesSuppressNativeClipboard) {
    try {
      clipboard.sequence = Number(await call('set_windows_file_clipboard', {
        paths: [...clipboard.paths],
        cut: true,
      })) || 0;
    } catch (error) {}
  }
}

function renderClipboardSelection(isRight) {
  if (G.layout === 'columns') {
    // Rebuilding the root list here would close all child columns and discard
    // the very selection the user just copied/cut.
    document.getElementById(isRight ? 'right-file-list' : 'file-list')?.querySelectorAll('.column-item').forEach(item => {
      item.classList.toggle('cut-item', G.clipboard?.op === 'cut' && G.clipboard.paths.has(item.dataset.path));
    });
  } else if (isRight) renderFiles(G.rp, 'right-file-list', 'right-status-count', null, true);
  else renderFiles(getTab(), 'file-list', 'status-count', 'status-selection');
}

function _findAndRename(isRight, createdPath) {
  if (!createdPath) return false;
  const listId = isRight ? "right-file-list" : "file-list";
  const key = p => windowsPathKey(typeof normalizeWindowsPathInput === 'function' ? normalizeWindowsPathInput(p) : p);
  const targetKey = key(createdPath);
  const nameSelector = ".row-fname, .card-file-name, .tile-file-name, .thumb-name, .column-item-name";
  const pane = isRight
    ? (typeof G !== 'undefined' ? G.rp : null)
    : (typeof getTab === 'function' ? getTab() : null);

  if (pane && Array.isArray(pane.entries) && pane.entries.length) {
    const idx = pane.entries.findIndex(entry => entry && key(entry.path) === targetKey);
    if (idx >= 0) {
      if (pane.sel && typeof pane.sel.clear === 'function') {
        pane.sel.clear();
        pane.sel.add(idx);
      } else {
        pane.sel = new Set([idx]);
      }
      pane.lastIdx = idx;
      if (typeof G !== 'undefined') G.lastActivePane = isRight ? 'right' : 'left';
      if (typeof updatePaneFocusUI === 'function') updatePaneFocusUI();
      if (typeof renderFiles === 'function') {
        renderFiles(
          pane,
          listId,
          isRight ? 'right-status-count' : 'status-count',
          isRight ? null : 'status-selection',
          isRight,
        );
      }
      const listEl = typeof document.getElementById === 'function' ? document.getElementById(listId) : null;
      let row = null;
      if (typeof listEl?._revealFileIndex === 'function') {
        row = listEl._revealFileIndex(idx);
      } else if (typeof scrollToVisible === 'function') {
        row = scrollToVisible(idx, isRight);
      }
      if (typeof updatePreviewForSelection === 'function') updatePreviewForSelection();
      if (!row) {
        const candidates = document.querySelectorAll(`#${listId} .file-row, #${listId} .column-item`);
        for (const candidate of candidates) {
          if (key(candidate.dataset.path) === targetKey) {
            row = candidate;
            break;
          }
        }
      }
      if (row) {
        if ((typeof G === 'undefined' || G.layout !== 'details') && typeof row.scrollIntoView === 'function') {
          row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
        // Escape cancels the rename, not the creation (and never deletes data).
        startInlineRename(row, pane.entries[idx], isRight);
        return true;
      }
    }
  }

  const rows = document.querySelectorAll(`#${listId} .file-row, #${listId} .column-item`);
  for (const row of rows) {
    const nameEl = row.querySelector(nameSelector);
    if (!nameEl) continue;
    if (key(row.dataset.path) === targetKey) {
      const fname = pathLeaf(row.dataset.path);
      if (fname) {
        const file = { name: fname, path: row.dataset.path, is_dir: row.classList.contains("dir") || row.dataset.isDir === 'true' ? 1 : 0, extension: fname.includes(".") ? fname.split(".").pop() : "" };
        if (typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        // Escape cancels the rename, not the creation (and never deletes data).
        startInlineRename(row, file, isRight);
        return true;
      }
    }
  }
  return false;
}

async function refreshPastedFolder(destPath, isRight, tabId) {
  const target = isRight ? G.rpTabs.find(tab => tab.id === tabId) : getTab(tabId);
  if (!target || target.path !== destPath) return;
  if (isRight) {
    if (G.activeRpTab === tabId) await rpNavigateTo(destPath, false);
    return;
  }
  if (G.activeTab === tabId) await navigateTo(destPath, false);
  else await _refreshTabInBackground(target);
}

async function mergeFoldersIfNeeded(src, target, operation, taskId, chooseConflict, startProgress) {
  startProgress(src, 0, 0, false);
  let plan;
  try { plan = await call('plan_folder_merge', {src, dest: target, operation, operationId:taskId}); }
  catch (error) {
    if (/cancel/i.test(String(error))) return {changed:false, cancelled:true, errors:[], sourceRemoved:false};
    throw error;
  }
  if (!plan) return null;
  const completed = [], errors = [], removed = [];
  let changed = false, cancelled = false;
  startProgress(src, 0, plan.entries.length);
  try {
    for (let index = 0; index < plan.entries.length; index++) {
      if (isOperationCancellationRequested(taskId)) { cancelled = true; break; }
      const entry = plan.entries[index];
      try {
        const parent = parentFolderPath(entry.dest), name = pathLeaf(entry.dest);
        const exists = await call('path_exists', {path: entry.dest});
        const action = exists ? await chooseConflict(entry.src, entry.dest, {mergeContext:true}) : 'copy';
        if (action === 'cancel') { cancelled = true; break; }
        if (action === 'skip') continue;
        if (isOperationCancellationRequested(taskId)) { cancelled = true; break; }
        const targetName = action === 'rename' ? await allocateUniqueName(parent, name, new Set()) : name;
        const dest = joinFolderPath(parent, targetName);
        const overwrite = exists && (action === 'replace' || action === 'replace-directory');
        startProgress(entry.src, index + 1, plan.entries.length);
        await call(operation + '_with_progress', {
          src: entry.src, dest: parent, overwrite, replaceDirectory:action === 'replace-directory',
          targetName: targetName === pathLeaf(entry.src) ? null : targetName, operationId: taskId,
          ...(chooseConflict.revision?.(dest)?{expectedTargetRevision:chooseConflict.revision(dest)}:{}),
        });
        changed = true;
        if (!overwrite) completed.push([entry.src, dest]);
      } catch (error) {
        if (/cancel/i.test(String(error))) { cancelled = true; break; }
        errors.push(pathLeaf(entry.src) + ': ' + String(error));
      }
    }
    if (operation === 'move' && !cancelled) {
      const cleanup = await call('remove_empty_merge_folders', {paths: plan.sourceDirectories});
      removed.push(...cleanup.removed);
      errors.push(...cleanup.errors);
      changed ||= removed.length > 0;
    }
  } catch (error) { errors.push(String(error)); }
  finally {
    // Never register the existing target root for undo: it belongs to the user.
    if (completed.length || removed.length) trackMergedTransfer(operation, completed, removed);
  }
  return {changed, cancelled, errors, sourceRemoved: operation === 'move' && !errors.length && !await call('path_exists', {path: src})};
}

async function pasteWindowsFileClipboard(destPath, isRight, tabId) {
  const taskId = createOperationTaskId();
  showProgress(t('status.pastingWindowsClipboard'), {
    taskId,
    indeterminate: true,
    cancellable: true,
    currentPath: destPath,
  });
  try {
    const result = await call('paste_windows_file_clipboard', {
      destination: destPath,
      operationId: taskId,
    });
    await refreshPastedFolder(destPath, !!isRight, tabId);
    if (result?.aborted) cancelOperationTask(taskId);
    else completeOperationTask(taskId);
  } catch (error) {
    if (isBenignUserCancel(error) || isSamePathTransferError(error)) {
      await refreshPastedFolder(destPath, !!isRight, tabId);
      completeOperationTask(taskId);
      return;
    }
    failOperationTask(taskId, error);
    alert(t('alert.pasteFailed', { error }));
  }
}

async function reconcileCutClipboard(clipboard, originalCount) {
  if (clipboard?.op !== 'cut') return;
  if (clipboard.sequence) {
    try {
      const info = await call('get_windows_file_clipboard_info', {});
      if (Number(info?.sequence) && Number(info.sequence) !== clipboard.sequence) {
        if (G.clipboard === clipboard) G.clipboard = null;
        return;
      }
    } catch (error) {}
  }
  if (!clipboard.paths.size) {
    if (G.clipboard === clipboard) G.clipboard = null;
    if (clipboard.sequence) {
      try {
        await call('clear_windows_file_clipboard', { expectedSequence: clipboard.sequence });
      } catch (error) {}
    }
  } else if (clipboard.paths.size !== originalCount && clipboard.sequence) {
    try {
      clipboard.sequence = Number(await call('set_windows_file_clipboard', {
        paths: [...clipboard.paths],
        cut: true,
      })) || clipboard.sequence;
    } catch (error) {}
  }
}

async function paste(isRight) {
  isRight = resolveRightPane(isRight);
  const destTab = isRight ? G.rp : getTab();
  const destPath = destTab.path;
  if(typeof isRecyclePath==='function'&&isRecyclePath(destPath)){showNotice(recycleText('restoreFirst'));return;}
  if (IS_MAC && window.__TAURI_INTERNALS__ && !window.__rhfilesSuppressNativeClipboard) {
    try {
      const info = await call('read_macos_file_clipboard', {});
      if (!info?.paths?.length) { G.clipboard = null; return; }
      if (G.clipboard?.sequence !== Number(info.sequence)) {
        G.clipboard = {op:info.cut ? 'cut' : 'copy', paths:new Set(info.paths), sequence:Number(info.sequence)};
      }
    } catch (error) { showNotice(String(error)); return; }
  }
  if (G.clipboard?.sequence) {
    try {
      const info = await call('get_windows_file_clipboard_info', {});
      if (Number(info?.sequence) && Number(info.sequence) !== G.clipboard.sequence) {
        G.clipboard = null;
      }
    } catch (error) {}
  }
  if (!G.clipboard && window.__TAURI_INTERNALS__ && !window.__rhfilesSuppressNativeClipboard) {
    try {
      const info = await call('read_native_file_clipboard', {});
      if (info?.paths?.length) G.clipboard = {op:info.cut ? 'cut' : 'copy', paths:new Set(info.paths), sequence:Number(info.sequence)};
    } catch (error) { console.warn('Read native file clipboard:', error); }
  }
  if (!G.clipboard) return pasteWindowsFileClipboard(destPath, isRight, destTab.id);
  const destEntries = destTab.entries || [];
  const existingNames = new Set(destEntries.map(entry => fileNameKey(entry.name)));
  const conflictState = {action:null};
  const clipboard = G.clipboard;
  const sources = Array.from(clipboard.paths);
  const taskId = createOperationTaskId();
  const errors = [];
  let taskStarted = false;
  let userCancelled = false;
  const chooseConflict = (src, dest, options) => chooseTransferConflict(src, dest, conflictState, options);
  chooseConflict.revision = path => conflictState.targetRevisions?.get(windowsPathKey(path)) ?? null;
  try {
    for (let sourceIndex = 0; sourceIndex < sources.length; sourceIndex++) {
      if (taskStarted && isOperationCancellationRequested(taskId)) {
        userCancelled = true;
        break;
      }
      const srcPath = sources[sourceIndex];
      const srcName = pathLeaf(srcPath);
      const destFullPath = joinFolderPath(destPath, srcName);
      const sameTarget = windowsPathKey(srcPath) === windowsPathKey(destFullPath);
      if (sameTarget && clipboard.op === 'cut') {
        clipboard.paths.delete(srcPath);
        continue;
      }
      const conflict = sameTarget || existingNames.has(fileNameKey(srcName)) || await call('path_exists', { path:destFullPath });
      let action = sameTarget ? 'rename' : 'replace';
      if (conflict && !sameTarget) {
        const merged = await mergeFoldersIfNeeded(srcPath, destFullPath, clipboard.op === 'cut' ? 'move' : 'copy', taskId, chooseConflict,
          (path, index, total, merging = true) => {
            taskStarted = true;
            showProgress(t(merging ? 'status.merging' : 'tasks.preparing'), {taskId, indeterminate:true, cancellable:true, currentPath:path, currentName:pathLeaf(path), currentIndex:index, totalItems:total});
          });
        if (merged) {
          errors.push(...merged.errors);
          if (merged.sourceRemoved) clipboard.paths.delete(srcPath);
          if (merged.cancelled) { userCancelled = true; break; }
          continue;
        }
        action = await chooseConflict(srcPath, destFullPath);
      }
      if (action === 'cancel') {
        userCancelled = true;
        break;
      }
      if (action === 'skip') continue;
      if (taskStarted && isOperationCancellationRequested(taskId)) {
        userCancelled = true;
        break;
      }
      const targetName = action === 'rename'
        ? await allocateUniqueName(destPath, srcName, existingNames)
        : srcName;
      const targetPath = joinFolderPath(destPath, targetName);
      const overwrites = conflict && (action === 'replace' || action === 'replace-directory');
      taskStarted = true;
      showProgress(clipboard.op === 'cut' ? t('status.moving') : t('status.copying'), {
        taskId,
        indeterminate: true,
        cancellable: true,
        currentName: srcName,
        currentPath: srcPath,
        currentIndex: sourceIndex + 1,
        totalItems: sources.length,
      });
      if (isOperationCancellationRequested(taskId)) {
        userCancelled = true;
        break;
      }
      try {
        const args = {
          src: srcPath,
          dest: destPath,
          overwrite: overwrites,
          replaceDirectory: action === 'replace-directory',
          targetName: targetName === srcName ? null : targetName,
          operationId: taskId,
          ...(chooseConflict.revision(targetPath)?{expectedTargetRevision:chooseConflict.revision(targetPath)}:{}),
        };
        if (clipboard.op === "cut") {
          await call("move_with_progress", args);
          if (!overwrites) trackMove(srcPath, targetPath);
          clipboard.paths.delete(srcPath);
        } else {
          await call("copy_with_progress", args);
          if (!overwrites) trackCopy(srcPath, targetPath);
        }
        existingNames.add(fileNameKey(targetName));
      } catch (error) {
        if (/cancel/i.test(String(error))) {
          userCancelled = true;
          break;
        }
        if (isSamePathTransferError(error) && clipboard.op === 'copy') {
          try {
            const fallbackName = await allocateUniqueName(destPath, srcName, existingNames);
            const fallbackPath = joinFolderPath(destPath, fallbackName);
            await call("copy_with_progress", {
              src: srcPath,
              dest: destPath,
              overwrite: false,
              targetName: fallbackName,
              operationId: taskId,
            });
            trackCopy(srcPath, fallbackPath);
            existingNames.add(fileNameKey(fallbackName));
            continue;
          } catch (retryError) {
            if (isSamePathTransferError(retryError) || isBenignUserCancel(retryError)) continue;
            errors.push(srcName + ': ' + String(retryError));
            continue;
          }
        }
        if (isSamePathTransferError(error) || isBenignUserCancel(error)) continue;
        errors.push(srcName + ': ' + String(error));
      }
    }
    await reconcileCutClipboard(clipboard, sources.length);
    await refresh();
    if (taskStarted) {
      if (errors.length) {
        failOperationTask(taskId, errors);
        alert(t('alert.pasteFailed', { error: errors.join('\n') }));
      } else if (userCancelled) {
        cancelOperationTask(taskId);
      } else {
        completeOperationTask(taskId);
      }
    }
  } catch (error) {
    if (taskStarted) failOperationTask(taskId, error);
    alert(t('alert.pasteFailed', { error }));
  }
}

async function openFileHandler(path,file,isRight=G.lastActivePane==='right') {
  if(typeof isRecyclePath==='function'&&isRecyclePath(path)){showNotice(recycleText('restoreFirst'));return;}
  try {
    if(typeof desktopMediaViewer!=='undefined'&&await desktopMediaViewer.open(path,file,isRight))return;
    await call("open_file", { path });
  } catch (e) {
    alert(t('alert.openFileFailed', { error: e }));
  }
}

// Single entry point for "open this item" so double-click and Enter behave
// identically: folders navigate, archives are browsed in place, everything
// else is handed to the system shell.
async function activateEntry(file, isRight, index) {
  if (!file) return;
  if(file.recycle_id)return recycleInspect(file,isRight?G.rp:getTab());
  if(file.is_recycle_entry||(typeof isRecyclePath==='function'&&isRecyclePath(file.path))){
    if(isRight)await rpNavigateTo(file.path);
    else await navigateTo(file.path);
    return;
  }
  if (IS_MAC && file.is_dir && /\.app$/i.test(file.name) && !file.archive_entry) {
    await openFileHandler(file.path);
    return;
  }
  if (file.archive_entry) {
    if (file.is_dir) {
      enterArchiveDirectory(file.path, isRight);
    } else {
      await extractArchiveEntry(index, isRight);
    }
    return;
  }
  if (file.is_dir) {
    if (isRight) await rpNavigateTo(file.path);
    else await navigateTo(file.path);
    return;
  }
  const extension = (file.extension || "").toLowerCase();
  if (extension === "zip" || (isArchiveEntry(file) && archiveNameInfo(file.name || file.path).volume)) {
    await openArchive(file.path, isRight);
    return;
  }
  try {
    await openFileHandler(file.path,file,isRight);
    addRecentFile(file.path, file.name, false, file.extension);
  } catch (error) {}
}

function activePaneSelection() {
  const isRight = G.dualOn && G.lastActivePane === 'right';
  const pane = isRight ? G.rp : getTab();
  const entries = pane?.entries || [];
  const indices = [...(pane?.sel || new Set())];
  const index = indices.length ? indices[indices.length - 1] : -1;
  return { isRight, entries, index, file: index >= 0 ? entries[index] : null, count: indices.length };
}

async function openActiveSelection() {
  const selection = activePaneSelection();
  if (!selection.file || selection.count !== 1) return;
  await activateEntry(selection.file, selection.isRight, selection.index);
}

async function quicklookSelected(isRight) {
  const targetIsRight = typeof isRight === 'boolean' ? isRight : G.lastActivePane === 'right';
  const sel = getSelectedPaths(targetIsRight);
  if (sel.length === 1) {
    toggleQuickPreview(targetIsRight);
  }
}

function archiveFolderName(name) {
  const raw = archiveNameInfo(name)?.folder || 'archive';
  const folder = raw.replace(/[. ]+$/, '') || 'archive';
  return folder === '.' || folder === '..' ? 'archive' : folder;
}

const ARCHIVE_EXTENSIONS = ['zip','rar','7z','tar','gz','bz2','xz','zst','cab','iso','dmg','tgz','tbz2','txz'];

// Several selected volumes are one archive. Keep numbered splits separate from
// ordinary archives: foo.7z and foo.7z.001 may be two independent archives.
function archiveNameInfo(name) {
  const leaf = String(name || '').split(/[\\/]/).pop();
  if (!leaf) return null;
  const strip = value => value.replace(/\.(?:tar\.(?:gz|bz2|xz|zst)|zip|rar|7z|tar|gz|bz2|xz|zst|cab|iso|dmg|tgz|tbz2|txz)$/i, '') || 'archive';
  let match = /^(.*)\.part(\d+)\.rar$/i.exec(leaf);
  if (match && /[1-9]/.test(match[2])) return {folder:match[1] || 'archive', family:'rar-part:' + match[1], volume:true};
  match = /^(.*)\.([r-y]\d{2}|z\d{2,})$/i.exec(leaf);
  if (match) {
    const format = /^z/i.test(match[2]) ? 'zip' : 'rar';
    return {folder:match[1] || 'archive', family:'archive:' + match[1] + '.' + format, volume:true};
  }
  match = /^(.+)\.(\d{3,})$/.exec(leaf);
  if (match && /[1-9]/.test(match[2]) && (match[2].length === 3 || ARCHIVE_EXTENSIONS.includes(match[1].split('.').pop().toLowerCase()))) {
    return {folder:strip(match[1]), family:'split:' + match[1], volume:true};
  }
  if (!leaf.includes('.') || !ARCHIVE_EXTENSIONS.includes(leaf.split('.').pop().toLowerCase())) return null;
  return {folder:strip(leaf), family:'archive:' + leaf, volume:false};
}

function isArchiveEntry(entry) {
  return !!entry && !entry.is_dir && !!archiveNameInfo(entry.name || entry.path);
}

function selectedArchiveGroups(entries) {
  const groups = new Map();
  for (const entry of entries || []) {
    if (!isArchiveEntry(entry)) continue;
    const info = archiveNameInfo(entry.name || entry.path);
    const parent = parentFolderPath(entry.path || '');
    const parentKey = parent ? windowsPathKey(parent) : '';
    const familyKey = IS_MAC
      ? String(info.family || '').normalize('NFC')
      : String(info.family || '').normalize('NFC').toLocaleLowerCase();
    const key = parentKey + '\0' + familyKey;
    if (!groups.has(key)) groups.set(key, entry);
  }
  return [...groups.values()];
}

// Everything the multi-selection Properties sheet needs, derived from the
// listing itself so no extra backend round-trip is required. Folder sizes are
// deliberately not part of this: they cost a scan each and are filled in later.
function summarizeSelection(entries) {
  const list = (Array.isArray(entries) ? entries : []).filter(Boolean);
  const files = list.filter(entry => !entry.is_dir);
  const folders = list.filter(entry => entry.is_dir);
  const totalBytes = files.reduce((sum, entry) => sum + (Number(entry.size) || 0), 0);
  const timestamps = list.map(entry => Number(entry.modified_ts) || 0).filter(value => value > 0);
  let parentPath = '';
  if (list.length) {
    parentPath = parentFolderPath(list[0].path);
    // A selection spanning folders has no single location; report that instead
    // of pretending the first entry's parent is the answer.
    if (list.some(entry => windowsPathKey(parentFolderPath(entry.path)) !== windowsPathKey(parentPath))) {
      parentPath = '';
    }
  }
  return {
    count: list.length,
    fileCount: files.length,
    folderCount: folders.length,
    totalBytes,
    parentPath,
    latestModifiedTs: timestamps.length ? Math.max(...timestamps) : 0,
    folders,
  };
}

function joinFolderPath(parent, child) {
  if(typeof isDevicePath==='function'&&isDevicePath(parent))return RHFilesDevicePaths.join(parent,child);
  if (isFtpPath(parent)) return String(parent).replace(/\/+$/, '') + '/' + encodeURIComponent(child);
  if (IS_MAC) return String(parent || '').replace(/\/+$/, '') + '/' + child;
  return String(parent || '').replace(/[\\/]+$/, '') + '\\' + child;
}

function windowsPathKey(path) {
  if(typeof isDevicePath==='function'&&isDevicePath(path))return RHFilesDevicePaths.parse(path).uri;
  if (IS_MAC && !isFtpPath(path)) return String(path || '').replace(/\/+$/, '') || '/';
  if (isFtpPath(path)) return new URL(path).href.replace(/\/+$/, '').normalize('NFC');
  return String(path || '')
    .replace(/\//g, '\\')
    .replace(/\\+$/, '')
    .normalize('NFC')
    .toLocaleLowerCase();
}

function isArchivePasswordError(error) {
  // Only genuine password rejections. 7-Zip's "Sub items Errors" summary shows
  // up whenever any entry fails (damaged data, locked files), so treating it as
  // a password problem re-opened the prompt even with the correct password.
  return /wrong password|password is incorrect|cannot open encrypted/i.test(String(error));
}

// Promise-based password prompt for encrypted archives (non-modal floating).
// Multiple prompts can stay open simultaneously without blocking or queueing.
// When `batchAuth` has multiple archives, users can apply one password to all.
let _archivePasswordZIndex = 10020;
let _openArchivePasswordDialogs = 0;

function promptArchivePassword(label, retry, batchAuth) {
  if (batchAuth && !retry && batchAuth.sharedPassword !== null) {
    return Promise.resolve(batchAuth.sharedPassword);
  }
  return new Promise(resolve => {
    const slot = _openArchivePasswordDialogs++;
    const offset = (slot % 6) * 28 - 40;
    const dlg = document.createElement("dialog");
    dlg.className = "archive-password-dialog";
    dlg.style.cssText = `position:fixed;left:calc(50% + ${offset}px);top:calc(50% + ${offset}px);transform:translate(-50%,-50%);margin:0;z-index:${++_archivePasswordZIndex};border:1px solid var(--border);border-radius:8px;padding:16px;background:var(--bg-1);color:var(--text-1);min-width:380px;max-width:460px;box-shadow:0 12px 32px rgba(0,0,0,0.45);`;
    const applyAllLabel = typeof t === 'function' ? t('archive.passwordApplyAll') : 'Use the same password for all';
    const showApplyAll = !!(batchAuth && batchAuth.total > 1);
    dlg.innerHTML = `
      <h3 data-drag-handle style="margin:0 0 8px;font-size:14px;cursor:move;user-select:none;">${t('archive.passwordTitle')}</h3>
      <div style="font-size:12px;color:var(--text-4);margin-bottom:10px;word-break:break-all;">${esc(String(label || ''))}</div>
      ${retry ? `<div style="font-size:12px;color:var(--git-deleted);margin-bottom:8px;">${t('archive.passwordRetry')}</div>` : ''}
      <input type="password" autocomplete="off" placeholder="${t('archive.passwordPrompt')}"
        style="width:100%;box-sizing:border-box;padding:6px 8px;background:var(--bg-input);color:var(--text);border:1px solid var(--border);border-radius:4px;">
      ${showApplyAll ? `<label style="display:flex;align-items:center;gap:6px;margin-top:10px;font-size:12px;color:var(--text-2);cursor:pointer;user-select:none;"><input type="checkbox" data-act="apply-all"> <span>${esc(applyAllLabel)}</span></label>` : ''}
      <div style="margin-top:12px;display:flex;gap:8px;justify-content:flex-end;">
        <button class="dialog-btn" data-act="cancel">${t('btn.cancel')}</button>
        <button class="dialog-btn primary" data-act="ok">${t('archive.passwordUnlock')}</button>
      </div>`;
    const input = dlg.querySelector('input[type="password"]');
    const applyAllBox = dlg.querySelector('[data-act="apply-all"]');
    const dragHandle = dlg.querySelector('[data-drag-handle]');
    let settled = false;
    let sharedListener = null;
    const finish = value => {
      if (settled) return;
      settled = true;
      _openArchivePasswordDialogs = Math.max(0, _openArchivePasswordDialogs - 1);
      if (sharedListener && batchAuth?.waiters) batchAuth.waiters.delete(sharedListener);
      if (typeof dlg.close === 'function') dlg.close();
      dlg.remove();
      resolve(value);
    };
    const submit = () => {
      const value = input.value === "" ? null : input.value;
      if (value !== null && applyAllBox?.checked && batchAuth?.applyShared) {
        if (sharedListener && batchAuth.waiters) batchAuth.waiters.delete(sharedListener);
        batchAuth.applyShared(value);
      }
      finish(value);
    };
    if (batchAuth && !retry && batchAuth.waiters) {
      sharedListener = shared => finish(shared);
      batchAuth.waiters.add(sharedListener);
    }
    RHFilesUI.listen(dlg,"mousedown", () => { dlg.style.zIndex = String(++_archivePasswordZIndex); },undefined,"src.js.ops.promptArchivePassword.focus");
    if (dragHandle && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      RHFilesUI.listen(dragHandle,"mousedown", event => {
        if (event.button !== 0) return;
        event.preventDefault();
        const rect = dlg.getBoundingClientRect();
        dlg.style.transform = "none";
        dlg.style.left = rect.left + "px";
        dlg.style.top = rect.top + "px";
        const startX = event.clientX - rect.left;
        const startY = event.clientY - rect.top;
        const onMove = moveEvent => {
          dlg.style.left = Math.max(0, Math.min(window.innerWidth - 80, moveEvent.clientX - startX)) + "px";
          dlg.style.top = Math.max(0, Math.min(window.innerHeight - 40, moveEvent.clientY - startY)) + "px";
        };
        const onUp = () => {
          RHFilesUI.remove(window,"mousemove", onMove);
          RHFilesUI.remove(window,"mouseup", onUp);
        };
        RHFilesUI.listen(window,"mousemove", onMove,undefined,"src.js.ops.promptArchivePassword.dragMove");
        RHFilesUI.listen(window,"mouseup", onUp,undefined,"src.js.ops.promptArchivePassword.dragUp");
      },undefined,"src.js.ops.promptArchivePassword.dragStart");
    }
    RHFilesUI.assign(dlg.querySelector('[data-act="cancel"]'),"click",() => finish(null),"src.js.ops.promptArchivePassword.2b1c51edc245");
    RHFilesUI.assign(dlg.querySelector('[data-act="ok"]'),"click",submit,"src.js.ops.promptArchivePassword.e20bc3882c91");
    RHFilesUI.listen(input,"keydown", event => {
      if (event.key === "Enter") { event.preventDefault(); submit(); }
      else if (event.key === "Escape") { event.preventDefault(); finish(null); }
    },undefined,"src.js.ops.promptArchivePassword.b139a679e52e");
    RHFilesUI.listen(dlg,"keydown", event => {
      if (event.key === "Escape") { event.preventDefault(); finish(null); }
    },undefined,"src.js.ops.promptArchivePassword.escape");
    dlg.addEventListener("cancel", event => { event.preventDefault(); finish(null); });
    document.body.appendChild(dlg);
    if (typeof dlg.show === 'function') dlg.show();
    else if (typeof dlg.showModal === 'function') dlg.showModal();
    input.focus();
  });
}

// Ask for a password until it verifies against the archive's smallest
// encrypted entry, so a long extraction never starts with a wrong password.
// Returns null when the user cancels.
async function resolveArchivePassword(path, sample, label, batchAuth) {
  for (let retry = 0; ; retry++) {
    const password = await promptArchivePassword(label, retry > 0, batchAuth);
    if (password === null) return null;
    let verified = false;
    try {
      verified = await call('verify_archive_password', { path, entry: sample, password });
    } catch (e) {
      // The backend could not verify; let the extraction itself decide.
      return password;
    }
    if (verified) return password;
  }
}

let _archiveConflictQueue = Promise.resolve();

function chooseArchiveOverwrite(file, conflicts) {
  const run = () => {
    const first = conflicts[0];
    return new Promise(resolve => {
      showConflictDialog(first.entryPath, pathLeaf(first.targetPath),
        file.path + ' / ' + first.entryPath, first.targetPath, choice => resolve(choice),
        {allowApplyAll:false, disableReplace:conflicts.some(conflict => conflict.protectedInput)});
      const message = document.querySelector('#conflict-content .conflict-message');
      if (message) {
        message.innerHTML = esc(t('archive.actualConflicts', {count:conflicts.length}));
        if (conflicts.some(conflict => conflict.protectedInput)) message.innerHTML += '<p>' + esc(t('archive.inputProtected')) + '</p>';
        if (conflicts.length > 1) {
          message.innerHTML += `<details style="margin-top:8px"><summary>${esc(t('archive.viewConflicts'))}</summary><div style="max-height:160px;overflow:auto;font-size:12px;word-break:break-all">` +
            conflicts.slice(0,100).map(conflict => `<p>${esc(conflict.entryPath)} → ${esc(conflict.targetPath)}</p>`).join('') +
            (conflicts.length > 100 ? esc(t('archive.moreConflicts', {count:conflicts.length-100})) : '') + '</div></details>';
        }
      }
    });
  };
  const next = _archiveConflictQueue.then(run, run);
  _archiveConflictQueue = next.catch(() => {});
  return next;
}

function captureArchiveRefresh() {
  const isRight = !!G.dualOn && G.lastActivePane === 'right';
  const pane = isRight ? G.rp : getTab();
  return {pane, isRight, path:pane.path, archiveToken:pane._archiveToken || 0};
}

async function refreshArchiveOrigin(origin) {
  const {pane, isRight, path, archiveToken} = origin;
  if (G.searchActive || pane !== (isRight ? G.rp : getTab()) || pane.path !== path ||
      (pane._archiveToken || 0) !== archiveToken || pane.archivePath || pane._archiveOpening) return;
  // Background listing keeps selection/scroll and cannot cancel a later
  // archive request. Never navigate whichever tab happens to be active now.
  await _refreshTabInBackground(pane, isRight);
}

// Extracts a single archive. With `options.silent` the failure is returned
// instead of alerted, so a multi-archive run can report one summary; the
// returned value is also the error text (null on success or user cancel).
async function extractArchiveTo(file, destination, password, options) {
  if (!file) return null;
  const origin = captureArchiveRefresh();
  const opts = options || {};
  const silent = opts.silent === true;
  const refreshAfter = opts.refreshAfter !== false;
  const report = error => {
    if (silent) return String(error);
    alert(String(error));
    return null;
  };
  let currentPassword = password || null;
  let passwordVerified = false;
  let inspection;
  for (let attempt = 0; ; attempt++) {
    try {
      inspection = await call('inspect_archive_extraction', {
        path:file.path, dest:destination, entryPath:opts.entryPath || null, password:currentPassword,
      });
      break;
    } catch (error) {
      if (!isArchivePasswordError(error)) return report(error);
      currentPassword = await promptArchivePassword(file.name, attempt > 0, opts.batchAuth);
      if (currentPassword === null) return null;
    }
  }
  if (!currentPassword && inspection.passwordEntry) {
    currentPassword = await resolveArchivePassword(file.path, inspection.passwordEntry, file.name, opts.batchAuth);
    if (currentPassword === null) return null;
    passwordVerified = true;
  }
  const overwrite = inspection.conflicts.length ? await chooseArchiveOverwrite(file, inspection.conflicts) : 'rename';
  if (overwrite === 'cancel') return null;
  for (let attempt = 0; ; attempt++) {
    const taskId = showProgress(t('status.extracting', { name: file.name }), {
      currentName: file.name,
      currentPath: file.path,
    });
    try {
      const ext = (file.extension || '').toLowerCase();
      if (ext === 'zip' || opts.entryPath) {
        await call('extract_archive', {
          path: file.path,
          dest: destination,
          entryPath: opts.entryPath || null,
          password: currentPassword,
          operationId: taskId,
          overwrite,
          extractionPlanId:inspection.planId,
        });
      } else {
        await call('extract_7z', {
          archive: file.path,
          dest: destination,
          password: currentPassword,
          operationId: taskId,
          overwrite,
          extractionPlanId:inspection.planId,
        });
      }
      completeOperationTask(taskId);
      if (refreshAfter) await refreshArchiveOrigin(origin);
      return null;
    } catch (e) {
      if (/cancel/i.test(String(e))) {
        cancelOperationTask(taskId);
        return null;
      }
      if (isArchivePasswordError(e)) {
        if (!passwordVerified && attempt < 2) {
          cancelOperationTask(taskId);
          const next = await promptArchivePassword(file.name, attempt > 0 || currentPassword !== null, opts.batchAuth);
          if (next !== null) {
            currentPassword = next;
            continue;
          }
        }
        failOperationTask(taskId, e);
        return report(passwordVerified
          ? t('alert.archivePartialExtract', { error: e })
          : t('alert.archivePasswordFailed', { error: e }));
      }
      failOperationTask(taskId, e);
      return report(t('alert.extractFailed', { error: e }));
    }
  }
}

// Extract several archives in parallel. Each one keeps its own progress task
// and non-modal password prompt (with an option to reuse one password across
// the batch), and a single failure must not abort the rest.
async function extractArchives(archives, destinationFor) {
  const list = selectedArchiveGroups(archives);
  if (!list.length) return;
  const origin = captureArchiveRefresh();
  const batchAuth = list.length > 1 ? {
    total: list.length,
    sharedPassword: null,
    waiters: new Set(),
    applyShared(password) {
      this.sharedPassword = password;
      for (const notify of [...this.waiters]) notify(password);
    },
  } : null;
  const results = await Promise.all(
    list.map(async file => {
      const error = await extractArchiveTo(file, destinationFor(file), null, {
        silent: true,
        refreshAfter: false,
        batchAuth,
      });
      return error ? file.name : null;
    })
  );
  const failures = results.filter(Boolean);
  await refreshArchiveOrigin(origin);
  if (failures.length) {
    alert(t('alert.extractSomeFailed', {
      failed: failures.length,
      total: list.length,
      names: failures.join(', '),
    }));
  }
}

// The archive is named after the first selected item (file extensions are
// stripped), falling back to a generic name when nothing usable is selected.
function compressionBaseName(files) {
  const first = files && files[0];
  const raw = String(first?.name || '').trim();
  if (!raw) return 'archive';
  if (first?.is_dir) return raw;
  const dot = raw.lastIndexOf('.');
  const stem = dot > 0 ? raw.slice(0, dot) : raw;
  return stem || 'archive';
}

function compressionExtension(tool) {
  return tool === 'winrar' ? 'rar' : tool === '7zip' ? '7z' : 'zip';
}

function makeCompressionRequest(files, currentPath, tool, baseNameOverride) {
  const sources = files.map(file => file.path);
  const baseName = String(baseNameOverride || compressionBaseName(files));
  const extension = compressionExtension(tool);
  const destination = joinFolderPath(currentPath, `${baseName}.${extension}`);
  const externalConfig = tool === 'zip'
    ? null
    : normalizeArchiveToolSettings(G.settings.archiveTools)[tool];
  return {
    baseName,
    command: tool === 'zip' ? 'create_archive' : 'compress_with',
    args: tool === 'zip'
      ? { sources, dest: destination }
      : {
          sources,
          dest: destination,
          tool,
          executable: String(externalConfig?.executable || '').trim() || null,
          arguments: [...(externalConfig?.arguments || [])],
        },
  };
}

// Picks a base name that does not collide with an entry that is already in the
// folder or on disk, so compressing twice creates "name (1).zip" instead of
// silently overwriting.
async function uniqueCompressionBaseName(files, currentPath, tool) {
  const baseName = compressionBaseName(files);
  const archiveName = `${baseName}.${compressionExtension(tool)}`;
  const pane = G.dualOn && G.lastActivePane === 'right' ? G.rp : getTab();
  const known = pane && windowsPathKey(pane.path || '') === windowsPathKey(currentPath || '')
    ? (pane.entries || []).map(entry => entry.name)
    : [];
  const used = new Set(known.map(fileNameKey));
  let exists = used.has(fileNameKey(archiveName));
  if (!exists) {
    try {
      exists = await call('path_exists', { path: joinFolderPath(currentPath, archiveName) });
    } catch (error) {
      exists = false;
    }
  }
  if (!exists) return baseName;
  const unique = await allocateUniqueName(currentPath, archiveName, used);
  const dot = unique.lastIndexOf('.');
  return dot > 0 ? unique.slice(0, dot) : unique;
}

async function compressSelection(files, currentPath, tool) {
  if (!files.length) return;
  const baseName = await uniqueCompressionBaseName(files, currentPath, tool);
  const request = makeCompressionRequest(files, currentPath, tool, baseName);
  const taskId = showProgress(t('status.compressing', { name: request.baseName }), {
    indeterminate: true,
    cancellable: false,
    currentName: request.baseName,
  });
  try {
    await call(request.command, request.args);
    completeOperationTask(taskId);
    await refresh();
  } catch (e) {
    failOperationTask(taskId, e);
    alert(t('alert.compressFailed', { error: e }));
  }
}

async function openWithProgramFromMenu(path, program, displayName) {
  showNotice(t('status.openingProgram', { name: displayName }));
  try {
    await call('open_with_program', { path, program });
  } catch (e) {
    alert(t('alert.openProgramFailed', { name: displayName, error: e }));
  }
}

function formatPathsForClipboard(paths) {
  const values = Array.isArray(paths) ? paths : [paths];
  return values
    .map(value => typeof value === 'string' ? value : value?.path)
    .filter(value => typeof value === 'string' && value.length > 0)
    .map(value => typeof isDevicePath==='function'&&isDevicePath(value)?deviceBrowser.copyAddress(value):value)
    .join('\r\n');
}

async function copyPathsFromMenu(paths) {
  try {
    // Snapshot the entire selection before awaiting local trust. Resolve every
    // alias before touching the clipboard: mixed/ambiguous batches are atomic.
    const values = (Array.isArray(paths) ? paths : [paths]).map(value=>typeof value==='string'?value:value?.path).filter(value=>typeof value==='string'&&value.length>0);
    if(values.some(value=>typeof isDevicePath==='function'&&isDevicePath(value)))await deviceBrowser.refreshForCopy();
    const text = formatPathsForClipboard(values);
    if (!text) return false;
    const count = values.length;
    // WebView clipboard is immediate and avoids launching PowerShell. Keep the
    // backend command as a compatibility fallback for restricted environments.
    if (!await writeTextClipboard(text)) await call('copy_file_path', { path: text });
    showNotice(count === 1 ? t('notice.pathCopied') : t('notice.pathsCopied', { count }));
    return true;
  } catch (e) {
    alert(t('alert.copyPathFailed', { error: e }));
    return false;
  }
}

function copyPathFromMenu(path) {
  return copyPathsFromMenu([path]);
}

function shareSelection(files) {
  const paths = (files || []).map(file => file?.path).filter(Boolean);
  if (!paths.length) return false;
  return shareFiles(paths);
}

async function shareFiles(paths) {
  showNotice(t('status.processingAction', { name: t('ctx.share') }));
  try {
    await call('share_files', { paths });
  } catch (error) {
    if (isBenignUserCancel(error)) return;
    alert(t('alert.actionFailed', { name: t('ctx.share'), error }));
  }
}

function copySelectedPaths(isRight) {
  isRight = resolveRightPane(isRight);
  const pane = isRight ? G.rp : getTab();
  if(typeof isRecyclePath==='function'&&isRecyclePath(pane.path))return recycleCopyPaths(pane);
  const paths = selectedEntriesForPane(pane).map(entry => entry.path).filter(Boolean);
  return copyPathsFromMenu(paths);
}

async function runContextCommand(command, args, label, options = {}) {
  const { refreshAfter = false, successMessage = '' } = options;
  showNotice(t('status.processingAction', { name: label }));
  try {
    await call(command, args);
    if (refreshAfter) await refresh();
    if (successMessage) showNotice(successMessage);
  } catch (e) {
    alert(t('alert.actionFailed', { name: label, error: e }));
  }
}

function openTerminalFromMenu(path) {
  const terminal = G.settings.terminal || 'wt';
  const displayName = IS_MAC ? (terminal === 'iterm' ? 'iTerm' : 'Terminal') : terminal === 'wt' ? 'Windows Terminal' : terminal === 'powershell' ? 'PowerShell' : 'CMD';
  return runContextCommand('open_terminal', { path, terminal }, displayName);
}

// Accepts one path (the historical callers), one entry, or a whole selection.
// The Windows shell sheet only handles a single item, so a multi-selection is
// summarized by the in-app dialog instead.
async function showPropertiesDialog(pathOrEntries) {
  const entries = (Array.isArray(pathOrEntries) ? pathOrEntries : [pathOrEntries]).filter(Boolean);
  if (!entries.length) return;
  if(entries.length===1&&entries[0].recycle_id)return recycleInspect(entries[0]);
  if(entries.length===1&&(entries[0].is_recycle_entry||(typeof isRecyclePath==='function'&&isRecyclePath(entries[0].path))))return;
  if (entries.length > 1) {
    showSelectionProperties(entries);
    return;
  }
  const target = entries[0];
  const path = typeof target === "string" ? target : target.path;
  if (!path) return;
  try { await call("show_properties", { path }); } catch (e) {
    const info = await call("get_file_info", { path });
    if (info) showCustomProperties(info);
  }
}

// Explorer's multi-selection summary: counts, combined size and the newest
// timestamp. Directory contents are added asynchronously because each folder
// costs a scan.
function showSelectionProperties(entries) {
  const summary = summarizeSelection(entries);
  if (!summary.count) return;
  const dlg = document.getElementById("properties-dialog");
  const content = document.getElementById("props-content");
  if (!dlg || !content) return;

  const location = summary.parentPath ? ((typeof isDevicePath === 'function' && isDevicePath(summary.parentPath)) ? deviceBrowser.address(summary.parentPath) : displayPath(summary.parentPath)) : t('properties.multipleLocations');
  let html = `
    <div class="props-row"><span class="props-label">${t('properties.name')}</span><span class="props-value">${esc(t('properties.itemsSelected', {count: summary.count}))}</span></div>
    <div class="props-row"><span class="props-label">${t('properties.path')}</span><span class="props-value">${esc(location)}</span></div>
    <div class="props-row"><span class="props-label">${t('properties.type')}</span><span class="props-value">${esc(t('properties.selectionBreakdown', {files: summary.fileCount, folders: summary.folderCount}))}</span></div>
    <div class="props-row"><span class="props-label">${t('properties.size')}</span><span class="props-value" id="props-selection-size">${esc(fmtSize(summary.totalBytes))}</span></div>`;

  if (summary.folderCount) {
    html += `<div class="props-row"><span class="props-label">${t('properties.folderSize')}</span><span class="props-value" id="props-folder-size">${t('properties.calculating')}</span></div>`;
  }
  if (summary.latestModifiedTs) {
    html += `<div class="props-row"><span class="props-label">${t('properties.modified')}</span><span class="props-value">${esc(formatFileDate(summary.latestModifiedTs, ''))}</span></div>`;
  }

  content.innerHTML = html;
  dlg.style.display = "flex";

  if (!summary.folderCount) return;
  Promise.all(summary.folders.map(entry =>
    call("folder_size", { path: entry.path }).catch(() => null)
  )).then(sizes => {
    const row = document.getElementById("props-folder-size");
    if (!row) return;
    if (sizes.some(size => size === null)) {
      row.textContent = t('properties.unableToCalc');
      return;
    }
    const folderBytes = sizes.reduce((sum, size) => sum + (Number(size) || 0), 0);
    row.textContent = fmtSize(folderBytes);
    const total = document.getElementById("props-selection-size");
    if (total) total.textContent = fmtSize(summary.totalBytes + folderBytes);
  });
}

function showCustomProperties(info) {
  const dlg = document.getElementById("properties-dialog");
  const content = document.getElementById("props-content");
  const ext = (info.extension || "").toLowerCase();
  const isShortcut = ext === "lnk";
  const isDir = info.is_dir;

  let html = `
    <div class="props-row"><span class="props-label">${t('properties.name')}</span><span class="props-value">${esc(info.name)}</span></div>
    <div class="props-row"><span class="props-label">${t('properties.path')}</span><span class="props-value">${esc((typeof isDevicePath === 'function' && isDevicePath(info.path)) ? deviceBrowser.address(info.path) : displayPath(info.path))}</span></div>
    <div class="props-row"><span class="props-label">${t('properties.type')}</span><span class="props-value">${esc(isDir ? t('properties.fileFolder') : ext.toUpperCase() + ' ' + t('properties.file'))}</span></div>
    <div class="props-row"><span class="props-label">${t('properties.size')}</span><span class="props-value">${esc(info.size_display)}</span></div>`;

  if (isDir) {
    html += `<div class="props-row"><span class="props-label">${t('properties.folderSize')}</span><span class="props-value" id="props-folder-size">${t('properties.calculating')}</span></div>`;
  }

  html += `
    <div class="props-row"><span class="props-label">${t('properties.modified')}</span><span class="props-value">${esc(formatFileDate(info.modified_ts, info.modified))}</span></div>
    <div class="props-row"><span class="props-label">${t('properties.created')}</span><span class="props-value">${esc(formatFileDate(info.created_ts, info.created))}</span></div>
    <div class="props-row"><span class="props-label">${t('properties.readonly')}</span><span class="props-value">${info.readonly ? t('properties.yes') : t('properties.no')}</span></div>`;

  if (isShortcut) {
    html += `<div class="props-row"><span class="props-label">${t('properties.shortcutTarget')}</span><span class="props-value" id="props-shortcut-target">${t('properties.loading')}</span></div>`;
  }

  html += `<div class="props-row"><span class="props-label">${t('properties.fileHash')}</span><span class="props-value">
    <button class="dialog-btn" id="hash-md5-btn">MD5</button>
    <button class="dialog-btn" id="hash-sha256-btn">SHA256</button>
    <span id="props-hash-result" style="margin-left:8px;font-size:11px;color:var(--text-3);word-break:break-all;"></span>
  </span></div>`;

  html += `<div class="props-row"><span class="props-label">${t('properties.opensWith')}</span><span class="props-value" id="props-association">${t('properties.loading')}</span></div>`;

  content.innerHTML = html;
  const md5Btn = content.querySelector("#hash-md5-btn");
  const sha256Btn = content.querySelector("#hash-sha256-btn");
  if (md5Btn) RHFilesUI.listen(md5Btn,"click", () => computeAndShowHash('md5', info.path),undefined,"src.js.ops.showCustomProperties.a0b00f29da88");
  if (sha256Btn) RHFilesUI.listen(sha256Btn,"click", () => computeAndShowHash('sha256', info.path),undefined,"src.js.ops.showCustomProperties.3ffaa447081e");
  dlg.style.display = "flex";

  if (isDir) {
    call("folder_size", { path: info.path }).then(size => {
      const el = document.getElementById("props-folder-size");
      if (el) el.textContent = fmtSize(size);
    }).catch(() => {
      const el = document.getElementById("props-folder-size");
      if (el) el.textContent = t('properties.unableToCalc');
    });
  }
  if (isShortcut) {
    call("read_shortcut", { path: info.path }).then(data => {
      const el = document.getElementById("props-shortcut-target");
      if (el) el.textContent = data && data.target ? data.target : t('properties.unknown');
    }).catch(() => {
      const el = document.getElementById("props-shortcut-target");
      if (el) el.textContent = t('properties.unableToRead');
    });
  }
  call("get_file_association", { extension: info.extension }).then(data => {
    const el = document.getElementById("props-association");
    if (el) el.textContent = data || t('properties.unknown');
  }).catch(() => {
    const el = document.getElementById("props-association");
    if (el) el.textContent = t('properties.unknown');
  });
}

async function computeAndShowHash(algo, path) {
  const el = document.getElementById("props-hash-result");
  if (el) el.textContent = t('properties.computing');
  try {
    const result = await call("compute_hash", { path, algo });
    if (el) el.textContent = algo.toUpperCase() + ": " + result;
  } catch (e) {
    if (el) el.textContent = t('status.error', {error: e});
  }
}

function closeProperties() {
  document.getElementById("properties-dialog").style.display = "none";
}

// --- context menu ---
let contextMenu = null;

// Context-menu icons are intentionally kept in one small, built-in set.  Menu
// definitions only refer to a semantic name, so translated labels and future
// user-configured menu entries never need to embed (or trust) arbitrary HTML.
const CONTEXT_MENU_ICON_PATHS = Object.freeze({
  vcs: '<circle cx="4" cy="3" r="1.5"/><circle cx="4" cy="13" r="1.5"/><circle cx="12" cy="4" r="1.5"/><path d="M4 4.5v7M12 5.5C12 9 8 9 4 9"/>',
  open: '<path d="M2.5 4.5h4l1.4 1.5h5.6v6.8h-11z"/><path d="m7 9 2-2 2 2M9 7v4.5"/>',
  preview: '<path d="M1.5 8s2.2-3.6 6.5-3.6S14.5 8 14.5 8s-2.2 3.6-6.5 3.6S1.5 8 1.5 8Z"/><circle cx="8" cy="8" r="1.7"/>',
  tab: '<rect x="2" y="3" width="9" height="10" rx="1.5"/><path d="M5 6h8.5v7.5M9 9v4M7 11h4"/>',
  window: '<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M2 6h12M8.5 9.5 11 7m0 0v2.2M11 7H8.8"/>',
  convert: '<path d="M2.5 5h9m0 0L9.5 3m2 2-2 2M13.5 11h-9m0 0 2-2m-2 2 2 2"/>',
  document:'<path d="M4 1.5h5l3 3V14H4zM9 1.5v3h3M6 7h4M6 9.5h4M6 12h3"/>',
  explorer: '<path d="M2 4.5h4.2L7.7 6H14v6.5H2z"/><path d="M9.5 9h3m-1.2-1.2L12.5 9l-1.2 1.2"/>',
  star: '<path d="m8 2 1.8 3.6 4 .6-2.9 2.8.7 4-3.6-1.9L4.4 13l.7-4-2.9-2.8 4-.6Z"/>',
  cut: '<circle cx="4.2" cy="4.2" r="1.7"/><circle cx="4.2" cy="11.8" r="1.7"/><path d="m5.6 5.2 7 5.3M5.6 10.8l7-5.3"/>',
  copy: '<rect x="5" y="4" width="8" height="9" rx="1.3"/><path d="M3 11V3.8C3 3.35 3.35 3 3.8 3H10"/>',
  paste: '<path d="M6 3h4M6.5 2h3v2h-3z"/><rect x="3" y="3" width="10" height="11" rx="1.5"/><path d="M5.5 7h5M5.5 9.5h5M5.5 12h3"/>',
  rename: '<path d="M3 12.5h2.4L13 4.9 11.1 3 3.5 10.6 3 12.5Z"/><path d="m9.9 4.2 1.9 1.9M2 14h12"/>',
  batch: '<path d="M3 4h7M3 8h5M3 12h4"/><path d="m10 11 2.5-2.5L14 10l-2.5 2.5-2 .5Z"/>',
  delete: '<path d="M3 4.5h10M6 2.5h4l.5 2H5.5l.5-2ZM4.5 5.5l.7 8h5.6l.7-8M7 7.5v3.5M9 7.5v3.5"/>',
  deleteForever: '<path d="M3 4.5h10M6 2.5h4l.5 2H5.5l.5-2ZM4.5 5.5l.7 8h5.6l.7-8"/><path d="m6.6 8 2.8 3m0-3-2.8 3"/>',
  tag: '<path d="M2.5 3h5.2l5.8 5.8-4.7 4.7L3 7.7Z"/><circle cx="5.3" cy="5.3" r=".8"/>',
  path: '<path d="M6.2 9.8 4.8 11.2a2.1 2.1 0 0 1-3-3l2-2a2.1 2.1 0 0 1 3 0M9.8 6.2l1.4-1.4a2.1 2.1 0 1 1 3 3l-2 2a2.1 2.1 0 0 1-3 0M5.8 10.2l4.4-4.4"/>',
  location: '<path d="M8 14s4-3.8 4-7.3a4 4 0 1 0-8 0C4 10.2 8 14 8 14Z"/><circle cx="8" cy="6.7" r="1.3"/>',
  share: '<circle cx="4" cy="8" r="1.5"/><circle cx="11.8" cy="4" r="1.5"/><circle cx="11.8" cy="12" r="1.5"/><path d="m5.3 7.3 5.2-2.6M5.3 8.7l5.2 2.6"/>',
  archive: '<path d="M3 3h10v3H3zM4 6h8v7H4zM6.5 8.5h3"/>',
  filePlus: '<path d="M4 2.5h5l3 3V14H4zM9 2.5v3h3M8 8v4M6 10h4"/>',
  folderPlus: '<path d="M2 4.5h4.2L7.7 6H14v6.5H2zM8 8v3M6.5 9.5h3"/>',
  image: '<rect x="2" y="3" width="12" height="10" rx="1.5"/><circle cx="5.2" cy="6.2" r="1"/><path d="m3.5 11 3-3 2.2 2 1.5-1.5 2.3 2.5"/>',
  rotateLeft: '<path d="M4.5 5H2V2.5M2.3 5A6 6 0 1 1 2.7 11"/>',
  rotateRight: '<path d="M11.5 5H14V2.5M13.7 5A6 6 0 1 0 13.3 11"/>',
  extract: '<path d="M3 2.5h10v4H3zM4 6.5h8v7H4zM8 5v6m0 0-2-2m2 2 2-2"/>',
  shield: '<path d="M8 2 13 4v3.5c0 3-2 5.3-5 6.5-3-1.2-5-3.5-5-6.5V4Z"/><path d="M8 5v5M5.5 7.5h5"/>',
  certificate: '<circle cx="8" cy="6.3" r="3.3"/><path d="m6 9-1 4 3-1.5L11 13l-1-4"/>',
  font: '<path d="M3 13 7.2 3h1.6L13 13M5 9.5h6"/>',
  properties: '<path d="M4 2.5h5l3 3V14H4zM9 2.5v3h3M6 8h4M6 10h4M6 12h2.5"/>',
  permissions: '<rect x="3" y="7" width="10" height="7" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2M8 10v1.5"/>',
  pin: '<path d="M5 2.5h6l-.8 3 1.8 2H8.8V13L8 14l-.8-1V7.5H4l1.8-2Z"/>',
  duplicate: '<rect x="5" y="5" width="8" height="8" rx="1.3"/><path d="M3 10V4.2C3 3.55 3.55 3 4.2 3H10"/>',
  close: '<path d="m4 4 8 8m0-8-8 8"/>',
  refresh: '<path d="M13 6a5.5 5.5 0 1 0 .1 4M13 2.5V6H9.5"/>',
  selectAll: '<rect x="4" y="4" width="9" height="9" rx="1"/><path d="M2 10V3a1 1 0 0 1 1-1h7M6.5 8.5 8 10l3-3"/>',
  clear: '<path d="M3 4.5h10M6 2.5h4l.5 2H5.5l.5-2ZM4.5 5.5l.7 8h5.6l.7-8"/>',
  searchFolder: '<path d="M2 4.5h4L7.5 6H11v2"/><circle cx="10" cy="10" r="3"/><path d="m12.2 12.2 2 2"/>',
  globe: '<circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c1.7 1.7 2.5 3.7 2.5 6S9.7 12.3 8 14M8 2C6.3 3.7 5.5 5.7 5.5 8s.8 4.3 2.5 6"/>',
  terminal: '<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="m4.5 6 2 2-2 2M8 10h3"/>',
  code: '<path d="m5.5 4-4 4 4 4M10.5 4l4 4-4 4M9 2.5 7 13.5"/>',
  media: '<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="m6.5 5.5 4 2.5-4 2.5Z"/>',
  vscode: '<path d="m2.7 5.5 2.2-2.1 2.9 2.3 3.9-3.2 1.6.8v9.4l-1.6.8-3.9-3.2-2.9 2.3-2.2-2.1L5.4 8Z"/><path d="M7.8 5.7v4.6L11.7 8Z"/>',
  'visual-studio': '<path d="M2.3 5.3 4.7 3 8 6.1l3.8-3.3 2.2 1v8.4l-2.2 1L8 9.9 4.7 13l-2.4-2.3L5 8Z"/><path d="M8 6.1v3.8M11.8 2.8v10.4"/>',
  cmd: '<rect x="1.8" y="3" width="12.4" height="10" rx="1.4"/><path d="M1.8 5.5h12.4M4 7.5l1.7 1.7L4 10.9M8 10.9h3"/>',
  powershell: '<path d="M5 2.7h7.2c.9 0 1.5.8 1.2 1.7L11.1 12c-.2.7-.8 1.2-1.6 1.2H3c-.9 0-1.5-.8-1.2-1.7l2.3-7.6C4.3 3.2 4.5 2.7 5 2.7Z"/><path d="m5 6 2.2 2L5 10M8.4 10h2.1"/>',
  'git-bash': '<path d="M8 1.8 14.2 8 8 14.2 1.8 8Z"/><circle cx="5.8" cy="5.8" r=".8"/><circle cx="10.2" cy="5.8" r=".8"/><circle cx="10.2" cy="10.2" r=".8"/><path d="M6.6 5.8h2.8M6.4 6.4l3.2 3.2"/>',
  vlc: '<path d="m8 2 4.5 11h-9ZM5 9h6M6 6.5h4M2.5 13h11"/>',
  potplayer: '<path d="M8 2.2c3.4 0 5.8 2.1 5.8 5.2 0 3.7-2.7 6.4-6.2 6.4-3.1 0-5.4-2.3-5.4-5.3C2.2 5.1 4.7 2.2 8 2.2Z"/><path d="m6.5 5.5 4 2.5-4 2.5Z"/>',
  qq: '<circle cx="8" cy="4.5" r="2.4"/><path d="M5.8 6.2c-1.3 1.1-1.6 4.6-.7 6.3.8 1.4 5 1.4 5.8 0 .9-1.7.6-5.2-.7-6.3M5 8h6M5.2 13l-1.8.6M10.8 13l1.8.6"/><circle cx="7.2" cy="4.2" r=".25"/><circle cx="8.8" cy="4.2" r=".25"/>',
  wechat: '<path d="M8.8 9.8c-.8.5-1.8.8-2.9.8-.5 0-1-.1-1.5-.2l-1.8 1 .5-1.7C2.4 9 2 8.1 2 7.1c0-2 1.8-3.7 4-3.7 2 0 3.7 1.3 4 3"/><path d="M14 9.2c0 1-.4 1.9-1.1 2.5l.4 1.5-1.5-.8c-.4.1-.8.2-1.3.2-1.9 0-3.5-1.4-3.5-3.2s1.6-3.2 3.5-3.2S14 7.4 14 9.2Z"/><circle cx="4.8" cy="6.7" r=".25"/><circle cx="7.2" cy="6.7" r=".25"/><circle cx="9.6" cy="8.8" r=".25"/><circle cx="11.6" cy="8.8" r=".25"/>',
  feishu: '<path d="m8 2.1 1.5 3.2 3.4-1.2-1.2 3.4 2.9 1.7-3.2 1-.1 3.6-2.7-2.4L6 13.8l-.2-3.6-3.2-1 2.9-1.7-1.2-3.4 3.4 1.2Z"/>',
  'windows-share': '<path d="M2.5 3.5 7.2 2.8v4.6H2.5ZM8.2 2.7l5.3-.8v5.5H8.2ZM2.5 8.4h4.7V13l-4.7-.7ZM8.2 8.4h5.3v5.7l-5.3-.9Z"/>',
  zip: '<path d="M4 2.5h5l3 3V14H4ZM9 2.5v3h3M7 3.2h2M7 5.2h2M7 7.2h2M6.3 10h3.4l-3.4 2h3.4"/>',
  'seven-zip': '<rect x="2.5" y="3" width="11" height="10" rx="1.4"/><path d="M4.5 5.5h5L7 10.8M10.5 7v3.5M12 7v3.5"/>',
  bandizip: '<rect x="2.5" y="2.8" width="11" height="10.4" rx="1.5"/><path d="M5.2 4.7v6.6h3.3a1.7 1.7 0 0 0 0-3.4H5.2h3a1.6 1.6 0 0 0 0-3.2Z"/>',
  winrar: '<path d="M3 2.5h10v3H3ZM3 6.5h10v3H3ZM3 10.5h10v3H3ZM7.2 2.5v11h2v-2h-2"/>',
  settings: '<circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v1.4M8 12.8v1.4M1.8 8h1.4M12.8 8h1.4M3.6 3.6l1 1M11.4 11.4l1 1M12.4 3.6l-1 1M4.6 11.4l-1 1"/>',
  disk: '<ellipse cx="8" cy="4" rx="5.5" ry="2"/><path d="M2.5 4v8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2V4M2.5 8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2"/>',
  format: '<path d="m3 11 7-7 3 3-7 7H3ZM8.5 5.5l3 3M9 12h5"/>',
  remove: '<circle cx="8" cy="8" r="6"/><path d="M5 8h6"/>',
  folder: '<path d="M2 4.5h4.2L7.7 6H14v6.5H2z"/>',
  type: '<path d="M2.5 3.5h5v4h-5zM8.5 3.5h5v4h-5zM2.5 8.5h5v4h-5zM8.5 8.5h5v4h-5z"/>',
  calendar: '<rect x="2.5" y="3.5" width="11" height="10" rx="1.5"/><path d="M5 2v3M11 2v3M2.5 6.5h11M5 9h2M9 9h2M5 11.5h2"/>',
  size: '<path d="M3 13 13 3M7 3h6v6M3 7v6h6"/>',
  extension: '<path d="M4 2.5h5l3 3V14H4zM9 2.5v3h3"/><path d="M6 9h4M6 11h2.5"/>',
  check: '<path d="m3 8 3 3 7-7"/>',
});

const CONTEXT_MENU_ICON_TONES = Object.freeze({
  delete: 'danger',
  deleteForever: 'danger',
  close: 'danger',
  clear: 'danger',
  star: 'favorite',
  shield: 'security',
  permissions: 'security',
  vscode: 'brand',
  'visual-studio': 'brand',
  cmd: 'brand',
  powershell: 'brand',
  'git-bash': 'brand',
  vlc: 'brand',
  potplayer: 'brand',
  qq: 'brand',
  wechat: 'brand',
  feishu: 'brand',
  'windows-share': 'brand',
  zip: 'brand',
  'seven-zip': 'brand',
  bandizip: 'brand',
  winrar: 'brand',
});

function contextMenuIconMarkup(name) {
  const path = typeof name === 'string' ? CONTEXT_MENU_ICON_PATHS[name] : null;
  if (!path) return '<span class="ctx-icon ctx-icon-empty" aria-hidden="true"></span>';
  const tone = CONTEXT_MENU_ICON_TONES[name];
  const classes = `ctx-icon ctx-icon-${name}${tone ? ` ctx-icon-${tone}` : ''}`;
  return `<span class="${classes}" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none">${path}</svg></span>`;
}

function contextMenuLabelMarkup(item) {
  return `<span class="ctx-item-main">${contextMenuIconMarkup(item.icon)}<span class="ctx-label">${esc(item.label)}</span></span>`;
}

// Keep one chain of active rows. Fixed submenus are positioned against the
// panel edge, never against the pointer or an off-screen part of a scrolled row.
function clampMenuPosition(menu, x, y) {
  if (!menu.isConnected) return;
  menu._anchor = {x, y};
  const place = (p, length, limit) => Math.max(4, Math.min(limit - length - 4,
    p + length <= limit - 4 ? p : p >= length + 4 ? p - length : limit - length - 4));
  menu.style.left = place(x, menu.offsetWidth, innerWidth) + 'px';
  menu.style.top = place(y, menu.offsetHeight, innerHeight) + 'px';
  positionContextChildren(menu);
}
function positionContextChildren(panel) {
  const row = panel.querySelector(':scope > .ctx-open');
  if (!row) return;
  const sub = row.querySelector(':scope > .ctx-submenu');
  const box = panel.getBoundingClientRect(), r = row.getBoundingClientRect();
  if (r.bottom <= box.top || r.top >= box.bottom) return closeContextBranch(row);
  const right = innerWidth - 4 - box.right, left = box.left - 4;
  const flip = right < sub.offsetWidth && left > right;
  const x = flip ? box.left - sub.offsetWidth : box.right;
  sub.style.left = Math.max(4, Math.min(x, innerWidth - 4 - sub.offsetWidth)) + 'px';
  sub.style.top = Math.max(4, Math.min(r.top - sub.clientTop - parseFloat(getComputedStyle(sub).paddingTop),
    innerHeight - sub.offsetHeight - 4)) + 'px';
  row.classList.toggle('ctx-flip', flip);
  positionContextChildren(sub);
}
function closeContextBranch(row) {
  row.classList.remove('ctx-open','ctx-flip');
  row.setAttribute('aria-expanded','false');
  for (const el of row.querySelectorAll('.ctx-current,.ctx-open')) {
    if (el.classList.contains('ctx-open')) el.setAttribute('aria-expanded','false');
    el.classList.remove('ctx-current','ctx-open','ctx-flip');
  }
}
function chooseContextRow(row, expand, keyboard=false) {
  const panel = row.parentElement, menu = row.closest('.context-menu');
  if (!menu || !panel || row.matches('.disabled')) return;
  clearTimeout(menu._switch);
  const prev = panel.querySelector(':scope > .ctx-current');
  if (prev && prev !== row) {
    if (prev.matches('.ctx-open')) closeContextBranch(prev);
    prev.classList.remove('ctx-current');
  }
  row.classList.add('ctx-current');
  if (keyboard) {
    const b = panel.getBoundingClientRect(), r = row.getBoundingClientRect();
    if (r.top < b.top + 5) panel.scrollTop -= b.top + 5 - r.top;
    else if (r.bottom > b.bottom - 5) panel.scrollTop += r.bottom - b.bottom + 5;
  }
  const sub = row.querySelector(':scope > .ctx-submenu');
  if (expand && sub) {
    // A transform establishes a new containing block for position:fixed.
    for (const a of menu.getAnimations()) {
      if (a.effect?.getKeyframes().some(k=>k.transform) && a.playState==='running') a.finish();
    }
    if (!row.classList.contains('ctx-open')) {
      row.classList.add('ctx-open');
      row.setAttribute('aria-expanded','true');
      sub.scrollTop = 0;
    }
    positionContextChildren(panel);
    const first = sub.querySelector(':scope > .ctx-item:not(.disabled)');
    if (keyboard && first) chooseContextRow(first,false,true);
  }
  window.RHWorkspace?.invalidate();
}
function contextHover(e) {
  const menu = e.currentTarget, row = e.target.closest('.ctx-item');
  clearTimeout(menu._switch);
  if (!row || row.matches('.disabled') || row.matches('.ctx-open') ||
      row.matches('.ctx-current') && !row.querySelector(':scope > .ctx-submenu')) return;
  const panel = row.parentElement;
  // Allow diagonal motion into the open child across a neighbouring row.
  if (panel.querySelector(':scope > .ctx-open')) {
    menu._switch = setTimeout(()=>{
      if (menu.isConnected && row.matches(':hover')) chooseContextRow(row,true);
    }, 190);
  } else chooseContextRow(row,true);
}
function contextKey(e) {
  const menu = contextMenu;
  if (!menu?.isConnected || !menu.querySelector('.ctx-item')) return;
  let panel = menu, owner;
  while ((owner=panel.querySelector(':scope > .ctx-open'))) panel=owner.querySelector(':scope > .ctx-submenu');
  const rows = Array.from(panel.querySelectorAll(':scope > .ctx-item:not(.disabled):not([hidden])'));
  const current = panel.querySelector(':scope > .ctx-current');
  const i = rows.indexOf(current), n = rows.length;
  e.preventDefault();
  e.stopImmediatePropagation();
  clearTimeout(menu._switch);
  if (e.key==='Escape' || e.key==='ArrowLeft') {
    if (panel!==menu) closeContextBranch(panel.parentElement);
    else if (e.key==='Escape') removeContextMenu();
  } else if (e.key==='Tab') removeContextMenu();
  else if (n && ['ArrowDown','ArrowUp','Home','End'].includes(e.key)) {
    const index = {Home:0, End:n-1, ArrowDown:(i+1)%n, ArrowUp:i<=0?n-1:i-1}[e.key];
    chooseContextRow(rows[index],false,true);
  } else if (e.key==='ArrowRight') {
    if (current || rows[0]) chooseContextRow(current || rows[0],true,true);
  } else if (e.key==='Delete' || e.key==='F2' || e.key==='Enter' && e.altKey) {
    const shortcut = e.key==='Delete' ? (e.shiftKey?'Shift+Del':'Del') : e.key==='F2'?'F2':'Alt+Enter';
    if (panel===menu) rows.find(row=>row.querySelector(':scope > .ctx-shortcut')?.textContent===shortcut)?.click();
  } else if (e.key==='Enter' || e.key===' ') {
    const target = current || (panel===menu ? rows.find(r=>r.querySelector(':scope > .ctx-shortcut')?.textContent==='Enter') : rows[0]);
    if (target?.querySelector(':scope > .ctx-submenu')) chooseContextRow(target,true,true);
    else target?.click();
  }
}
function resizeContextMenu() {
  const p = contextMenu?._anchor;
  if (p) clampMenuPosition(contextMenu,p.x,p.y);
}

function renderMenuItems(parent, items, x, y) {
  const normalized = [];
  items.filter(item => !item.hidden && (!IS_MAC || !['powershell','git-bash','visual-studio','potplayer','bandizip','winrar','shield'].includes(item.icon))).forEach(item => {
    const isSep = item === "-" || item.label === "-";
    if (isSep && (normalized.length === 0 || normalized[normalized.length - 1] === "-" || normalized[normalized.length - 1].label === "-")) return;
    normalized.push(item);
  });
  while (normalized.length && (normalized[normalized.length - 1] === "-" || normalized[normalized.length - 1].label === "-")) normalized.pop();

  let lastWasSep = false;
  normalized.forEach(item => {
    if (item === "-" || item.label === "-") {
      if (lastWasSep) return;
      lastWasSep = true;
      const sep = document.createElement("div"); sep.className = "ctx-sep"; parent.appendChild(sep);
    } else if (item.submenu) {
      lastWasSep = false;
      const mi = document.createElement("div");
      mi.className = "ctx-item" + (item.disabled ? " disabled" : "");
      mi.setAttribute("role","menuitem");
      if (item.disabled) mi.setAttribute("aria-disabled","true");
      mi.innerHTML = `${contextMenuLabelMarkup(item)}<span class="ctx-arrow">\u25B6</span>`;
      const sub = document.createElement("div");
      sub.className = "ctx-submenu";
      sub.setAttribute("role","menu");
      renderMenuItems(sub, item.submenu, x, y);
      mi.appendChild(sub);
      mi.setAttribute('aria-haspopup','menu');
      mi.setAttribute('aria-expanded','false');
      RHFilesUI.listen(mi,"click", e => {
        if (e.target.closest('.ctx-item')!==mi || item.disabled) return;
        e.stopPropagation();
        chooseContextRow(mi,true,true);
      },undefined,"src.js.ops.renderMenuItems.53031fa66cf5");
      parent.appendChild(mi);
    } else {
      lastWasSep = false;
      const mi = document.createElement("div");
      mi.className = "ctx-item" + (item.disabled ? " disabled" : "");
      mi.setAttribute("role","menuitem");
      if (item.disabled) mi.setAttribute("aria-disabled","true");
      mi.innerHTML = `${contextMenuLabelMarkup(item)}${item.shortcut ? `<span class="ctx-shortcut">${esc(IS_MAC ? item.shortcut.replace('Ctrl+', '⌘').replace('Alt+', '⌥') : item.shortcut)}</span>` : ""}`;
      RHFilesUI.listen(mi,"click", e => {
        if (item.disabled) return;
        const actionFn = item.action;
        if (item._flash) {
          const rect = mi.getBoundingClientRect();
          flashAt(rect.left + rect.width / 2, rect.top + rect.height / 2);
          setTimeout(() => {
            removeContextMenu();
            if (actionFn) actionFn();
          }, 80);
        } else {
          removeContextMenu();
          if (actionFn) actionFn();
        }
      },undefined,"src.js.ops.renderMenuItems.53031fa66cf5");
      parent.appendChild(mi);
    }
  });
}

function flashAt(x, y) {
  const d = document.createElement("div");
  d.style.position = "fixed";
  d.style.zIndex = "9999";
  d.style.pointerEvents = "none";
  d.style.background = "var(--accent)";
  d.style.opacity = "0.18";
  d.style.left = "0";
  d.style.top = "0";
  d.style.width = "100vw";
  d.style.height = "100vh";
  d.style.borderRadius = "0";
  document.body.appendChild(d);
  requestAnimationFrame(() => {
    d.style.transition = "all .4s ease-out";
    d.style.left = (x - 4) + "px";
    d.style.top = (y - 4) + "px";
    d.style.width = "8px";
    d.style.height = "8px";
    d.style.borderRadius = "50%";
    d.style.opacity = "0";
  });
  setTimeout(() => d.remove(), 450);
}

function buildVersoContextMenuItem(targetPath, { blank = false } = {}) {
  if (typeof versoPlugin === 'object' && versoPlugin && typeof versoPlugin.buildContextMenuItem === 'function') {
    return versoPlugin.buildContextMenuItem(targetPath, { blank });
  }
  const zh = String(_lang).startsWith('zh');
  return {
    label: 'Verso',
    icon: 'git-bash',
    hidden: IS_MAC || !G.vcsWorkspaceInfo?.kind,
    submenu: [
      {
        label: blank
          ? (zh ? '在 Verso 中打开此仓库' : 'Open Repository in Verso')
          : (zh ? '在 Verso 中定位' : 'Open in Verso'),
        icon: 'git-bash',
        action: () => openInVerso(targetPath, 'files'),
      },
      {
        label: blank
          ? (zh ? '在 Verso 中审阅修改' : 'Review Changes in Verso')
          : (zh ? '在 Verso 中审阅差异' : 'Review Diff in Verso'),
        icon: 'code',
        action: () => openInVerso(targetPath, 'changes'),
      },
      {
        label: zh ? '在 Verso 中查看历史' : 'View History in Verso',
        icon: 'calendar',
        action: () => openInVerso(targetPath, 'history'),
      },
    ],
  };
}

function buildProgramOpenMenu(targetPath, options) {
  const opts = options || {};
  if (IS_MAC) {
    const programs = [['VS Code', 'vscode', 'vscode'], ['Terminal', 'terminal', 'cmd'], ['iTerm', 'iterm', 'cmd']];
    if (!opts.isDirectory) programs.push(['TextEdit', 'textedit', 'file'], ['Preview', 'preview', 'preview']);
    if (opts.isMedia) programs.push(['VLC', 'vlc', 'vlc']);
    const items = programs.map(([label, program, icon]) => ({label, icon, action: () => openWithProgramFromMenu(targetPath, program, label)}));
    if (opts.includeSystemDialog !== false) items.push({label:t('ctx.openWithDialog'), icon:'window', action:() => runContextCommand('show_open_with_dialog', {path:targetPath}, t('ctx.openWithDialog'))});
    if (opts.includeNewWindow) items.push({label:t('ctx.newWindow'), icon:'window', action:() => call('open_new_window', {initialPath:targetPath})});
    return items;
  }
  const items = [
    { label: "VS Code", icon: "vscode", action: () => openWithProgramFromMenu(targetPath, "vscode", "VS Code") },
    { label: "Visual Studio", icon: "visual-studio", action: () => openWithProgramFromMenu(targetPath, "visual_studio", "Visual Studio") },
    { label: "-" },
    { label: "CMD", icon: "cmd", action: () => openWithProgramFromMenu(targetPath, "cmd", "CMD") },
    { label: "PowerShell", icon: "powershell", action: () => openWithProgramFromMenu(targetPath, "powershell", "PowerShell") },
    { label: "Git Bash", icon: "git-bash", action: () => openWithProgramFromMenu(targetPath, "git_bash", "Git Bash") },
    ...(typeof versoPlugin === 'object' && versoPlugin && typeof versoPlugin.buildOpenWithItems === 'function'
      ? versoPlugin.buildOpenWithItems(targetPath)
      : [
          { label: "Verso", icon: "git-bash", action: () => openWithProgramFromMenu(targetPath, "verso", "Verso") },
          { label: "Verso Diff", icon: "code", action: () => openWithProgramFromMenu(targetPath, "verso_changes", "Verso") },
          { label: "Verso History", icon: "calendar", action: () => openWithProgramFromMenu(targetPath, "verso_history", "Verso") },
        ]),
  ];
  if (opts.isMedia) {
    items.push({ label: "VLC", icon: "vlc", action: () => openWithProgramFromMenu(targetPath, "vlc", "VLC") });
    items.push({ label: "PotPlayer", icon: "potplayer", action: () => openWithProgramFromMenu(targetPath, "potplayer", "PotPlayer") });
  }
  if (opts.isDirectory) {
    items.push({ label: t('ctx.playFolderWithVlc'), icon: "vlc", action: () => openWithProgramFromMenu(targetPath, "vlc_folder", "VLC") });
  }
  if (opts.isMedia || opts.isDirectory) items.push({ label: "-" });
  if (opts.includeSystemDialog !== false) {
    items.push({ label: t('ctx.openWithDialog'), icon: "window", action: () => runContextCommand("show_open_with_dialog", { path: targetPath }, t('ctx.openWithDialog')) });
  }
  if (opts.includeNewWindow) {
    items.push({ label: t('ctx.newWindow'), icon: "window", action: () => call("open_new_window", { initialPath: targetPath }) });
  }
  return items;
}

async function addTortoiseMenus(menu, paths, x, y) {
  if (!/Win/i.test(globalThis.navigator?.platform || '') || !paths.length ||
      !paths.every(path => /^(?:[a-z]:[\\/]|\\\\)/i.test(path))) return;
  const clients = await call('tortoise_actions', {paths}).catch(() => []);
  if (contextMenu !== menu || !clients?.length) return;
  const items = clients.map(({client, actions}) => {
    const label = client === 'git' ? 'TortoiseGit' : 'TortoiseSVN';
    return {label, icon:'vcs', submenu:actions.map(action => ({
      label:t('tortoise.' + action),
      action:() => call('tortoise_open', {client, action, paths})
        .catch(error => alert(t('alert.openProgramFailed', {name:label, error}))),
    }))};
  });
  const group = document.createDocumentFragment();
  renderMenuItems(group, items, x, y);
  menu.insertBefore(group, menu.querySelector(':scope > .ctx-sep'));
  clampMenuPosition(menu, x, y);
}

function showContextMenu(x, y, isRight) {
  isRight=resolveRightPane(isRight);
  if(typeof isRecyclePath==='function'&&isRecyclePath((isRight?G.rp:getTab()).path))return recycleShowMenu(x,y,isRight?G.rp:getTab());
  removeContextMenu();
  const sel = getSelectedPaths(isRight);
  if (!sel.length) return showBlankListContextMenu(x,y,isRight);
  const singleSelection = sel.length === 1;
  const hasVirtualRecycle = sel.some(file => file.is_recycle_entry || (typeof isRecyclePath === 'function' && isRecyclePath(file.path)));
  if (singleSelection && hasVirtualRecycle) {
    const path=sel[0].path;
    const remote=parseRecycleDevice(path);
    showMenuAt(x, y, [
      { label: t('ctx.open'), icon: 'open', shortcut: 'Enter', action: () => isRight ? rpNavigateTo(sel[0].path) : navigateTo(sel[0].path) },
      { label: t('ctx.newTab'), icon: 'tab', action: () => addTab(sel[0].path, isRight) },
      ...(remote||path===RECYCLE_ROOT ? [{label:'-'},{
        label:recycleText('empty'),icon:'delete',disabled:recycleBusy,
        action:()=>remote?RHFilesAPI.invoke('recycle.emptyRemote',{path:remote.uri}):RHFilesAPI.invoke('recycle.empty')
      }] : []),
    ]);
    return;
  }
  const singleFile = singleSelection && !sel[0].is_dir ? sel[0] : null;
  const singleDir = singleSelection && sel[0].is_dir ? sel[0] : null;
  const isDir = singleSelection && sel[0].is_dir;
  const ext = singleFile ? (singleFile.extension || "").toLowerCase() : "";
  const isImage = ["jpg","jpeg","png","gif","bmp","webp","svg","ico","tiff"].includes(ext);
  const isMedia = ["mp4","mkv","avi","mov","wmv","flv","webm","mp3","flac","wav","aac","ogg","m4a","wma","ape","alac"].includes(ext);
  const conversionKind = singleFile && typeof mediaConversionKind === 'function' ? mediaConversionKind(singleFile) : null;
  const isPs1 = ext === "ps1";
  const isExe = ext === "exe" || ext === "msi" || ext === "bat" || ext === "cmd" || isPs1;
  const isFont = ["ttf","otf","fon"].includes(ext);
  const isCert = ["cer","crt","p7b","pfx","p12"].includes(ext);
  const currentPath = isRight ? G.rp.path : getTab().path;
  const openTarget = singleSelection ? sel[0].path : currentPath;
  const selectedArchives = selectedArchiveGroups(sel);
  // With several archives selected the two single-archive routes ("here" vs.
  // "into its own folder") no longer make sense, so they are replaced by the
  // merge-here and extract-each-into-its-own-folder pair.
  const extractItems = selectedArchives.length > 1
    ? [
        { label: t('ctx.extractHere'), icon:"extract", action: () => extractArchives(selectedArchives, () => currentPath) },
        { label: t('ctx.extractEach'), icon:"extract", action: () => extractArchives(selectedArchives, file => joinFolderPath(currentPath, archiveFolderName(file.name))) },
      ]
    : selectedArchives.length === 1
      ? (() => {
          const archive = selectedArchives[0];
          const folder = archiveFolderName(archive.name);
          return [
            { label: t('ctx.extractHere'), icon:"extract", action: () => extractArchiveTo(archive, currentPath) },
            { label: t('ctx.extractTo', {name: folder}), icon:"extract", action: () => extractArchiveTo(archive, joinFolderPath(currentPath, folder)) },
          ];
        })()
      : [];

  const menu = document.createElement("div");
  menu.className = "context-menu";
  menu.style.cssText = `left:${x}px;top:${y}px;z-index:9999;`;

  const openWithSubmenu = buildProgramOpenMenu(openTarget, {
    isDirectory: isDir,
    isMedia,
    includeNewWindow: isDir,
  });

  const items = [
    { label: t('ctx.open'), icon:"open", shortcut:"Enter", action: () => { if (singleSelection) { if (sel[0].is_dir) { if (isRight) rpNavigateTo(sel[0].path); else navigateTo(sel[0].path); } else openFileHandler(sel[0].path); } }, hidden: !singleSelection },
    { label: t('ctx.preview'), icon:"preview", shortcut:"Space", action: () => previewSelected(isRight), hidden: !singleSelection },
    { label: t('ctx.mediaWaterfall'), icon:"preview", hidden: !singleDir || singleDir.archive_entry || /^(?:home|recycle|ftp|remote|rhfiles-device):/i.test(singleDir.path), action: () => openMediaWaterfall(singleDir.path) },
    { label: t('ctx.newTab'), icon:"tab", action: () => addTab(singleDir.path), hidden: !singleDir },
    { label: t('ctx.openWith'), icon:"window", submenu: openWithSubmenu, hidden: !singleSelection },
    { label: t('ctx.convertFormat'), icon:"convert", action: () => showMediaConvertDialog(singleFile, isRight), hidden: !conversionKind },
    { label:t('ctx.generateAs'),icon:"document",submenu:[{label:'PDF',icon:'document',action:()=>showMarkdownPdfDialog(singleFile)}],hidden:IS_MAC || !singleFile || !['md','markdown'].includes(ext) },
    { label: isDir ? t('ctx.openFolderInExplorer') : t('ctx.openContainingFolderInExplorer'), icon:"explorer", action: () => runContextCommand('open_in_windows_explorer', {path: sel[0].path, isDirectory: isDir}, isDir ? t('ctx.openFolderInExplorer') : t('ctx.openContainingFolderInExplorer')), hidden: !singleSelection },
    buildVersoContextMenuItem(singleSelection ? sel[0].path : currentPath),
    { label: isFavoriteFolder(singleDir?.path) ? t('favorites.remove') : t('favorites.add'), icon:"star", action: () => toggleFavoriteFolder(singleDir.path, singleDir.name), hidden: !singleDir },
    { label: "-", action: null },
    { label: t('ctx.cut'), icon:"cut", shortcut:"Ctrl+X", action: () => cutSelected(isRight), disabled: hasVirtualRecycle },
    { label: t('ctx.copy'), icon:"copy", shortcut:"Ctrl+C", action: () => copySelected(isRight), disabled: hasVirtualRecycle },
    { label: t('ctx.paste'), icon:"paste", shortcut:"Ctrl+V", action: () => paste(isRight) },
    { label: "-", action: null },
    { label: t('ctx.rename'), icon:"rename", shortcut:"F2", action: () => renamePrompt(isRight), hidden: !singleSelection, disabled: hasVirtualRecycle },
    { label: t('ctx.batchRename'), icon:"batch", action: () => openBatchRename(isRight), hidden: sel.length < 2 || hasVirtualRecycle },
    { label: t('ctx.delete'), icon:"delete", shortcut:"Del", action: () => deleteSelected(isRight), disabled: hasVirtualRecycle },
    { label: t('ctx.deletePermanently'), icon:"deleteForever", shortcut:"Shift+Del", action: () => deleteSelectedPermanently(isRight), disabled: hasVirtualRecycle, hidden: sel.some(file => typeof isDevicePath === 'function' && isDevicePath(file.path)) },
    { label: t('ctx.addTag'), icon:"tag", action: () => openTagDialog(isRight), disabled: hasVirtualRecycle },
    { label: "-", action: null },
    { label: sel.length > 1 ? t('ctx.copyPaths', {count: sel.length}) : t('ctx.copyPath'), icon:"path", shortcut:"Ctrl+Shift+C", action: () => copySelectedPaths(isRight) },
    ...(!IS_MAC&&sel.some(file=>isDevicePath(file.path)||isFtpPath(file.path))?[{label:String(_lang).startsWith('zh')?'准备拖到其他应用…':'Prepare for dragging into other apps…',icon:'copy',action:()=>RHFilesAPI.invoke('files.prepareExternalDrag',{paths:sel.map(file=>file.path)}).catch(error=>showNotice(String(error)))}]:[]),
    { label: t('search.openLocation'), icon:"location", action: () => {
        if (singleSelection) {
            const f = sel[0];
            const parent = parentFolderPath(f.path);
            const tab=isRight?G.rp:getTab();
            (isRight?rpNavigateTo:navigateTo)(parent).then(ok => {
                if(ok!==false&&tab===(isRight?G.rp:getTab()))selectNavigatedPath(f.path,!!isRight);
            });
        }
    }, hidden: !(isRight?G.rp:getTab())?._searchResult || !singleSelection },
    { label: t('ctx.share'), icon:"windows-share", action: () => shareSelection(sel), disabled: hasVirtualRecycle },
    { label: t('ctx.compress'), icon:"archive", submenu: [
      { label: "ZIP", icon:"zip", action: () => compressSelection(sel, currentPath, "zip") },
      { label: "7-Zip (.7z)", icon:"seven-zip", action: () => compressSelection(sel, currentPath, "7zip") },
      { label: "Bandizip", icon:"bandizip", action: () => compressSelection(sel, currentPath, "bandizip") },
      { label: "WinRAR (.rar)", icon:"winrar", action: () => compressSelection(sel, currentPath, "winrar") },
    ], disabled: hasVirtualRecycle },
    { label: "-", action: null },
    { label: t('ctx.setWallpaper'), icon:"image", action: () => runContextCommand("set_wallpaper", { path: sel[0].path }, t('ctx.setWallpaper')), disabled: !singleFile || !isImage, hidden: !singleFile || !isImage },
    { label: t('ctx.rotateLeft'), icon:"rotateLeft", action: () => runContextCommand("rotate_image", { path: sel[0].path, degrees: -90 }, t('ctx.rotateLeft'), { refreshAfter: true }), disabled: !singleFile || !isImage, hidden: !singleFile || !isImage },
    { label: t('ctx.rotateRight'), icon:"rotateRight", action: () => runContextCommand("rotate_image", { path: sel[0].path, degrees: 90 }, t('ctx.rotateRight'), { refreshAfter: true }), disabled: !singleFile || !isImage, hidden: !singleFile || !isImage },
    { label: "-", action: null, hidden: !extractItems.length },
    ...extractItems,
    { label: "-", action: null, hidden: !extractItems.length },
    { label: String(_lang).startsWith('zh') ? '使用 PowerShell 运行' : 'Run with PowerShell', icon:"powershell", action: () => openWithProgramFromMenu(sel[0].path, "powershell_script", "PowerShell"), disabled: !singleFile || !isPs1, hidden: IS_MAC || !singleFile || !isPs1 },
    { label: String(_lang).startsWith('zh') ? '在 PowerShell 中运行（保留窗口）' : 'Run in PowerShell (Keep Open)', icon:"terminal", action: () => openWithProgramFromMenu(sel[0].path, "powershell_keep_open", "PowerShell"), disabled: !singleFile || !isPs1, hidden: IS_MAC || !singleFile || !isPs1 },
    { label: t('ctx.runAsAdmin'), icon:"shield", action: () => runContextCommand("run_as_admin", { path: sel[0].path }, t('ctx.runAsAdmin')), disabled: !singleFile || !isExe, hidden: !singleFile || !isExe },
    { label: t('ctx.installCert'), icon:"certificate", action: () => runContextCommand("install_certificate", { path: sel[0].path }, t('ctx.installCert'), { successMessage: t('notice.certInstalled') }), disabled: !singleFile || !isCert, hidden: !singleFile || !isCert },
    { label: t('ctx.installFont'), icon:"font", action: () => runContextCommand("install_font", { path: sel[0].path }, t('ctx.installFont'), { successMessage: t('notice.fontInstalled') }), disabled: !singleFile || !isFont, hidden: !singleFile || !isFont },
    { label: "-", action: null },
    { label: t('ctx.properties'), icon:"properties", shortcut:"Alt+Enter", action: () => showPropertiesDialog(sel), disabled: hasVirtualRecycle },
    { label: t('ctx.permissions'), icon:"permissions", action: () => { if (singleSelection) showPermissionsDialog(sel[0].path); }, hidden: !singleSelection },
  ];

  renderMenuItems(menu, items, x, y);

  document.body.appendChild(menu);
  _ctxShow(menu);

  if (!(isRight ? G.rp : getTab()).archivePath && !sel.some(entry => entry.archive_entry)) {
    addTortoiseMenus(menu, sel.map(entry => entry.path), x, y);
  }

  menu.tabIndex = -1;
  menu.focus();

  requestAnimationFrame(() => clampMenuPosition(menu, x, y));
}

function removeContextMenu() {
  if (contextMenu) {
    clearTimeout(contextMenu._switch);
    contextMenu.remove();
    contextMenu = null;
  }
  // Belt and suspenders: remove any orphaned context menus
  document.querySelectorAll(".context-menu").forEach(el => {
    el.remove();
  });
  RHFilesUI.remove(window,'keydown',contextKey,true);
  RHFilesUI.remove(window,'resize',resizeContextMenu);
  RHFilesUI.remove(document,"pointerdown", _ctxClosePtr, true);
  RHFilesUI.remove(window,"blur", _ctxCloseBlur);
}
function _ctxClosePtr(e) {
  if (e.target === window.RHWorkspace?.input) return;
  if (contextMenu && !contextMenu.contains(e.target) && !e.target.closest('.ctx-submenu')) removeContextMenu();
}
function _ctxCloseBlur() {
  if (contextMenu) removeContextMenu();
}
function _ctxShow(menu) {
  contextMenu = menu;
  menu.setAttribute('role','menu');
  clampMenuPosition(menu,parseFloat(menu.style.left)||0,parseFloat(menu.style.top)||0);
  RHFilesUI.listen(menu,'pointerover',contextHover,false,'desktop.context.hover');
  RHFilesUI.listen(menu,'scroll',e=>{
    positionContextChildren(e.target);
    window.RHWorkspace?.invalidate();
  },true,'desktop.context.scroll');
  RHFilesUI.listen(window,'resize',resizeContextMenu,undefined,'desktop.context.resize');
  RHFilesUI.listen(window,'keydown',contextKey,true,'desktop.context.key');
  RHFilesUI.listen(document,"pointerdown", _ctxClosePtr, true,"src.js.ops._ctxShow.39082eac571c");
  RHFilesUI.listen(window,"blur", _ctxCloseBlur,undefined,"src.js.ops._ctxShow.4e004454fa02");
}

function showMenuAt(x, y, items, className) {
  removeContextMenu();
  const menu = document.createElement('div');
  menu.className = 'context-menu' + (className ? ' ' + className : '');
  menu.style.left = x + 'px';
  menu.style.top = y + 'px';
  menu.style.zIndex = '9999';
  renderMenuItems(menu, items, x, y);
  document.body.appendChild(menu);
  _ctxShow(menu);
  menu.tabIndex = -1;
  requestAnimationFrame(() => { if(menu.isConnected){clampMenuPosition(menu, x, y); menu.focus({preventScroll:true});} });
  return menu;
}

function showTabContextMenu(x, y, tabId, isRight) {
  const tabs = isRight ? G.rpTabs : G.tabs;
  const tab = isRight ? getRightTab(tabId) : getTab(tabId);
  if (!tab) return;
  const index = tabs.findIndex(item => item.id === tabId);
  const folderPath = tab.path;
  const hasClosableOthers = tabsKeptAfterCloseOthers(tabs, tabId).length < tabs.length;
  const hasClosableRight = closableTabIdsToRight(tabs, tabId).size > 0;
  showMenuAt(x, y, [
    { label: t(tab.pinned ? 'tab.unpin' : 'tab.pin'), icon: 'pin', action: () => toggleTabPinned(tabId, isRight) },
    { label: t('tab.duplicate'), icon: 'duplicate', action: () => duplicateTab(tabId, isRight) },
    { label: '-' },
    { label: t('tab.close'), icon: 'close', shortcut: 'Ctrl+W', action: () => closeTab(tabId, isRight), disabled: tabs.length <= 1 },
    { label: t('tab.reopen'), icon: 'duplicate', shortcut: 'Ctrl+Shift+T', action: restoreClosedTab, disabled: !(G.closedTabs && G.closedTabs.length) },
    { label: t('tab.closeOthers'), icon: 'close', action: () => closeOtherTabs(tabId, isRight), disabled: !hasClosableOthers },
    { label: t('tab.closeRight'), icon: 'close', action: () => closeTabsToRight(tabId, isRight), disabled: index < 0 || !hasClosableRight },
    { label: '-' },
    { label: t('ctx.copyPath'), icon: 'path', action: () => copyPathFromMenu(folderPath), disabled: folderPath === 'home://' },
    { label: t('ctx.openFolderInExplorer'), icon: 'explorer', action: () => runContextCommand('open_in_windows_explorer', {path: folderPath, isDirectory: true}, t('ctx.openFolderInExplorer')), disabled: folderPath === 'home://' },
    { label: t('ctx.openCmd'), icon: 'cmd', action: () => runContextCommand('open_terminal', {path: folderPath, terminal: 'cmd'}, 'CMD'), disabled: folderPath === 'home://' },
    { label: t('ctx.openPowerShell'), icon: 'powershell', action: () => runContextCommand('open_terminal', {path: folderPath, terminal: 'powershell'}, 'PowerShell'), disabled: folderPath === 'home://' },
    { label: '-' },
    { label: t('cmd.refresh'), icon: 'refresh', shortcut: 'F5', action: () => { if (isRight) switchRightTab(tabId); else if (G.activeTab !== tabId) switchTab(tabId); refresh(); } },
  ], 'tab-context-menu');
}

async function writeTextClipboard(text) {
  try {
    await navigator.clipboard.writeText(String(text || ''));
    return true;
  } catch (e) {
    return false;
  }
}

function replaceInputSelection(input, text) {
  const start = input.selectionStart == null ? input.value.length : input.selectionStart;
  const end = input.selectionEnd == null ? start : input.selectionEnd;
  input.setRangeText(text, start, end, 'end');
  input.dispatchEvent(new Event('input', {bubbles: true}));
}

function showInputContextMenu(x, y, input, options) {
  const selected = input.value.slice(input.selectionStart || 0, input.selectionEnd || 0);
  const editable = !input.readOnly && !input.disabled;
  const items = [
    { label: t('ctx.cut'), icon: 'cut', shortcut: 'Ctrl+X', disabled: !editable || !selected, action: async () => { if (await writeTextClipboard(selected)) replaceInputSelection(input, ''); } },
    { label: t('ctx.copy'), icon: 'copy', shortcut: 'Ctrl+C', disabled: !selected, action: () => writeTextClipboard(selected) },
    { label: t('ctx.paste'), icon: 'paste', shortcut: 'Ctrl+V', disabled: !editable, action: async () => { try { replaceInputSelection(input, await navigator.clipboard.readText()); } catch (e) {} } },
    { label: t('ctx.selectAll'), icon: 'selectAll', shortcut: 'Ctrl+A', disabled: !input.value, action: () => { input.focus(); input.select(); } },
    { label: t('search.clear'), icon: 'clear', disabled: !editable || !input.value, action: () => { input.value = ''; input.dispatchEvent(new Event('input', {bubbles: true})); } },
  ];
  if (options && options.search) {
    const folderName = getSearchFolderPath()?.split('\\').filter(Boolean).pop() || t('nav.home');
    items.push({label: '-'});
    items.push({ label: (_searchScope === 'folder' ? '\u2713 ' : '') + t('search.scopeFolder', {folder: folderName}), icon: 'searchFolder', action: () => setSearchScope('folder') });
    items.push({ label: (_searchScope === 'global' ? '\u2713 ' : '') + t('search.scopeGlobal'), icon: 'globe', shortcut: 'Ctrl+Shift+F', disabled: G.settings.globalSearchEnabled === false, action: () => setSearchScope('global') });
  }
  showMenuAt(x, y, items, 'input-context-menu');
}

function showPathContextMenu(x, y, path, isDir, isRight) {
  if (!path || path === 'home://') {
    showMenuAt(x, y, [
      { label: t('cmd.refresh'), icon: 'refresh', shortcut: 'F5', action: refresh },
      { label: t('cmd.newTab'), icon: 'tab', shortcut: 'Ctrl+T', action: () => addTab('home://') },
      { label: t('cmd.settings'), icon: 'settings', shortcut: 'Ctrl+,', action: openSettings },
    ]);
    return;
  }
  const terminalPath = isDir ? path : parentFolderPath(path);
  const openAction = () => {
    if (isDir) { if (isRight) rpNavigateTo(path); else navigateTo(path); }
    else openFileHandler(path);
  };
  const items = [
    { label: t('ctx.open'), icon: 'open', action: openAction },
    { label: t('ctx.newTab'), icon: 'tab', action: () => addTab(path, isRight), hidden: !isDir },
    { label: '-' },
    { label: t('ctx.copyPath'), icon: 'path', action: () => copyPathFromMenu(path) },
    { label: isDir ? t('ctx.openFolderInExplorer') : t('ctx.openContainingFolderInExplorer'), icon: 'explorer', action: () => runContextCommand('open_in_windows_explorer', {path, isDirectory: isDir}, isDir ? t('ctx.openFolderInExplorer') : t('ctx.openContainingFolderInExplorer')) },
    { label: t('ctx.openCmd'), icon: 'cmd', action: () => runContextCommand('open_terminal', {path: terminalPath, terminal: 'cmd'}, 'CMD') },
    { label: t('ctx.openPowerShell'), icon: 'powershell', action: () => runContextCommand('open_terminal', {path: terminalPath, terminal: 'powershell'}, 'PowerShell') },
    { label: t('diskUsage.analyze'), icon: 'disk', hidden: !isDir, action: () => showDiskUsageDialog(path) },
    { label: t('ctx.mediaWaterfall'), icon: 'preview', hidden: !isDir || /^(?:home|recycle|ftp|remote|rhfiles-device):/i.test(path), action: () => openMediaWaterfall(path) },
    { label: isFavoriteFolder(path) ? t('favorites.remove') : t('favorites.add'), icon: 'star', hidden: !isDir, action: () => toggleFavoriteFolder(path, favoriteDisplayName(path)) },
    { label: '-' },
    { label: t('ctx.properties'), icon: 'properties', action: () => showPropertiesDialog(path) },
  ];
  const menu = showMenuAt(x, y, items, 'path-context-menu');
  addTortoiseMenus(menu, [path], x, y);
}

function showBlankListContextMenu(x, y, isRight) {
  G.lastActivePane = isRight ? 'right' : 'left';
  if (typeof updatePaneFocusUI === 'function') updatePaneFocusUI();
  const path = isRight ? G.rp.path : getTab().path;
  const menu = showMenuAt(x, y, [
    { label: t('ctx.newFolder'), icon: 'folderPlus', shortcut: 'F7', action: () => newFolder(isRight) },
    { label: t('ctx.newFile'), icon: 'filePlus', shortcut: 'Ctrl+Shift+N', action: () => showNewFileDialog(isRight) },
    { label: '-' },
    { label: t('ctx.paste'), icon: 'paste', shortcut: 'Ctrl+V', action: () => paste(isRight) },
    { label: t('cmd.refresh'), icon: 'refresh', shortcut: 'F5', action: refresh },
    { label: t('ctx.selectAll'), icon: 'selectAll', shortcut: 'Ctrl+A', action: () => selectAll(isRight) },
    { label: '-' },
    { label: t('ctx.copyPath'), icon: 'path', action: () => copyPathFromMenu(path) },
    { label: t('ctx.openFolderInExplorer'), icon: 'explorer', action: () => runContextCommand('open_in_windows_explorer', {path, isDirectory: true}, t('ctx.openFolderInExplorer')) },
    buildVersoContextMenuItem(path, { blank: true }),
    { label: t('ctx.openWith'), icon: 'window', submenu: buildProgramOpenMenu(path, {isDirectory:true, includeNewWindow:true}) },
    { label: t('ctx.openCmd'), icon: 'cmd', action: () => runContextCommand('open_terminal', {path, terminal: 'cmd'}, 'CMD') },
    { label: t('ctx.openPowerShell'), icon: 'powershell', action: () => runContextCommand('open_terminal', {path, terminal: 'powershell'}, 'PowerShell') },
    { label: t('diskUsage.analyze'), icon: 'disk', action: () => showDiskUsageDialog(path) },
    { label: t('ctx.mediaWaterfall'), icon: 'preview', hidden: !!(isRight ? G.rp : getTab()).archivePath || /^(?:home|recycle|ftp|remote|rhfiles-device):/i.test(path), action: () => openMediaWaterfall(path) },
    { label: isFavoriteFolder(path) ? t('favorites.removeCurrent') : t('favorites.addCurrent'), icon: 'star', action: () => toggleFavoriteFolder(path, favoriteDisplayName(path)) },
    { label: t('ctx.properties'), icon: 'properties', action: () => showPropertiesDialog(path) },
  ]);
  if (!(isRight ? G.rp : getTab()).archivePath) addTortoiseMenus(menu, [path], x, y);
}

function showApplicationContextMenu(event) {
  event.preventDefault();
  if (event.target.closest('.context-menu, .ctx-submenu, #media-waterfall-overlay')) return;
  if(event.target.closest('#sidebar-recycle')){
    event.stopPropagation();recycleShowSidebarMenu(event.clientX,event.clientY);return;
  }
  const tabEl = event.target.closest('#tab-bar .tab, #right-tab-bar .tab');
  if (tabEl) {
    event.stopPropagation();
    showTabContextMenu(event.clientX, event.clientY, Number(tabEl.dataset.tabId), tabEl.dataset.pane === 'right');
    return;
  }
  const input = event.target.closest('input[type="text"], input[type="search"], textarea');
  if (input) {
    event.stopPropagation();
    showInputContextMenu(event.clientX, event.clientY, input, {search: input.id === 'filter-input'});
    return;
  }
  const address = event.target.closest('.address-bar');
  if (address) {
    event.stopPropagation();
    const isRight = address.id === 'right-address-bar';
    const path = isRight ? G.rp.path : getTab().path;
    showPathContextMenu(event.clientX, event.clientY, path, true, isRight);
    return;
  }
  const search = event.target.closest('.search-box');
  if (search) {
    event.stopPropagation();
    showInputContextMenu(event.clientX, event.clientY, document.getElementById('filter-input'), {search: true});
    return;
  }
  const list = event.target.closest('.file-list');
  if (list && !event.target.closest('.file-row, .column-item')) {
    event.stopPropagation();
    showBlankListContextMenu(event.clientX, event.clientY, list.id === 'right-file-list');
    return;
  }
  const sidebar = event.target.closest('.sidebar');
  if (sidebar) {
    event.stopPropagation();
    const item = event.target.closest('[data-path], [data-nav]');
    const path = item?.dataset.path || (item?.dataset.nav ? homeDir(item.dataset.nav) : null);
    if (path) showPathContextMenu(event.clientX, event.clientY, path, true, false);
    else showMenuAt(event.clientX, event.clientY, [{label: t('cmd.refresh'), icon: 'refresh', action: refresh}, {label: t('cmd.settings'), icon: 'settings', action: openSettings}]);
    return;
  }
  event.stopPropagation();
  showMenuAt(event.clientX, event.clientY, [
    { label: t('cmd.refresh'), icon: 'refresh', shortcut: 'F5', action: refresh },
    { label: t('cmd.newTab'), icon: 'tab', shortcut: 'Ctrl+T', action: () => addTab(getTab().path) },
    { label: t('cmd.settings'), icon: 'settings', shortcut: 'Ctrl+,', action: openSettings },
  ], 'app-context-menu');
}
RHFilesUI.listen(document,"keydown", e => {
  if (e.key === "Escape" && contextMenu) removeContextMenu();
},undefined,"src.js.ops.top.1ed4e9f445ad");
RHFilesUI.listen(document,"contextmenu", e => {
  if (contextMenu && !contextMenu.contains(e.target)) removeContextMenu();
},undefined,"src.js.ops.top.758bd09f74b7");

// --- drag & drop ---
function showFileDropOperationDialog(paths, destination) {
  return new Promise(resolve => {
    document.querySelector('.app-file-drop-overlay')?.remove();
    const overlay = document.createElement('div');
    overlay.className = 'overlay app-file-drop-overlay app-confirm-overlay';
    overlay.tabIndex = -1;
    const backdrop = document.createElement('div');
    backdrop.className = 'dialog-backdrop';
    const box = document.createElement('div');
    box.className = 'dialog-box app-confirm-box';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    const body = document.createElement('div');
    body.className = 'app-confirm-body';
    const icon = document.createElement('div');
    icon.className = 'app-confirm-icon transfer';
    icon.innerHTML = '<svg viewBox="0 0 24 24" fill="none"><path d="M4 8h13m0 0-3-3m3 3-3 3M20 16H7m0 0 3-3m-3 3 3 3" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    const copy = document.createElement('div');
    copy.className = 'app-confirm-copy';
    const title = document.createElement('div');
    title.className = 'app-confirm-title';
    title.textContent = t('dragDrop.title');
    const message = document.createElement('div');
    message.className = 'app-confirm-message';
    message.textContent = paths.length === 1
      ? t('dragDrop.item', {name: String(paths[0]).split(/[\\/]/).pop()})
      : t('dragDrop.items', {count: paths.length});
    const detail = document.createElement('div');
    detail.className = 'app-confirm-detail';
    detail.textContent = t('dragDrop.destination', {path: displayPath(destination)});
    copy.append(title, message, detail);
    body.append(icon, copy);
    const actions = document.createElement('div');
    actions.className = 'dialog-actions';
    const cancel = document.createElement('button');
    cancel.className = 'dialog-btn';
    cancel.textContent = t('btn.cancel');
    const copyButton = document.createElement('button');
    copyButton.className = 'dialog-btn';
    copyButton.textContent = t('btn.copy');
    const moveButton = document.createElement('button');
    moveButton.className = 'dialog-btn primary';
    moveButton.textContent = t('btn.move');
    actions.append(cancel, copyButton, moveButton);
    box.append(body, actions);
    overlay.append(backdrop, box);
    let settled = false;
    const finish = choice => {
      if (settled) return;
      settled = true;
      overlay.remove();
      resolve(choice);
    };
    RHFilesUI.listen(cancel,'click', () => finish('cancel'),undefined,"src.js.ops.showFileDropOperationDialog.6c6d1843e1da");
    RHFilesUI.listen(copyButton,'click', () => finish('copy'),undefined,"src.js.ops.showFileDropOperationDialog.907cf7574b4f");
    RHFilesUI.listen(moveButton,'click', () => finish('move'),undefined,"src.js.ops.showFileDropOperationDialog.3c174fd99905");
    RHFilesUI.listen(backdrop,'click', () => finish('cancel'),undefined,"src.js.ops.showFileDropOperationDialog.e8769f2da61b");
    RHFilesUI.listen(overlay,'keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        finish('cancel');
      }
    },undefined,"src.js.ops.showFileDropOperationDialog.ab0cc42416e2");
    document.body.appendChild(overlay);
    requestAnimationFrame(() => { overlay.focus(); cancel.focus(); });
  });
}

async function broadcastFileDropChanges(paths) {
  const emit = window.__TAURI_INTERNALS__?.event?.emit || window.__TAURI__?.event?.emit;
  if (!emit) return;
  await emit('fs-change', {
    paths: [...new Set(paths)],
    originWindow: currentFileDragWindowId(),
  });
}

async function performDroppedFileOperation(paths, destination, destinationEntries, operation, reportOutcome, taskOptions={}) {
  if(typeof isRecyclePath==='function'&&[destination,...paths].some(isRecyclePath))throw Error(recycleText('restoreFirst'));
  const existingNames = new Set((destinationEntries || []).map(entry => fileNameKey(entry.name)));
  const changedFolders = [destination];
  const conflictState = {action:null};
  let changed = false;
  let userCancelled = false;
  const taskId = taskOptions.taskId || createOperationTaskId();
  const errors = [];
  let taskStarted = false;
  const chooseConflict = (src, dest, options) => chooseTransferConflict(src, dest, conflictState, options);
  chooseConflict.revision = path => conflictState.targetRevisions?.get(windowsPathKey(path)) ?? null;

  try {
    for (let sourceIndex = 0; sourceIndex < paths.length; sourceIndex++) {
      if (taskStarted && isOperationCancellationRequested(taskId)) {
        userCancelled = true;
        break;
      }
      const src = paths[sourceIndex];
      const sourceName = pathLeaf(src);
      const originalTarget = joinFolderPath(destination, sourceName);
      const sameTarget = windowsPathKey(src) === windowsPathKey(originalTarget);
      if (operation === 'move' && sameTarget) continue;

      const conflict = sameTarget
        || existingNames.has(fileNameKey(sourceName))
        || await call('path_exists', {path: originalTarget});
      let conflictAction = sameTarget ? 'rename' : 'move';
      if (conflict && !sameTarget) {
        const merged = await mergeFoldersIfNeeded(src, originalTarget, operation, taskId, chooseConflict,
          (path, index, total, merging = true) => {
            taskStarted = true;
            showProgress(t(merging ? 'status.merging' : 'tasks.preparing'), {taskId, indeterminate:true, cancellable:true, currentPath:path, currentName:pathLeaf(path), currentIndex:index, totalItems:total});
          });
        if (merged) {
          changed ||= merged.changed;
          errors.push(...merged.errors);
          if (operation === 'move' && merged.changed) changedFolders.push(parentFolderPath(src));
          if (merged.cancelled) { userCancelled = true; break; }
          continue;
        }
        conflictAction = await chooseConflict(src, originalTarget);
      }
      if (conflictAction === 'cancel') {
        userCancelled = true;
        break;
      }
      if (conflictAction === 'skip') continue;
      if (taskStarted && isOperationCancellationRequested(taskId)) {
        userCancelled = true;
        break;
      }

      const targetName = conflictAction === 'rename'
        ? await allocateUniqueName(destination, sourceName, existingNames)
        : sourceName;
      const targetPath = joinFolderPath(destination, targetName);
      const overwrites = conflict && (conflictAction === 'replace' || conflictAction === 'replace-directory');
      taskStarted = true;
      showProgress(operation === 'copy' ? t('status.copying') : t('status.moving'), {
        taskId,
        indeterminate: true,
        cancellable: true,
        currentName: sourceName,
        currentPath: src,
        currentIndex: sourceIndex + 1,
        totalItems: paths.length,
      });
      if (isOperationCancellationRequested(taskId)) {
        userCancelled = true;
        break;
      }
      try {
        const args = {
          src,
          dest: destination,
          overwrite: overwrites,
          replaceDirectory: conflictAction === 'replace-directory',
          targetName: targetName === sourceName ? null : targetName,
          operationId: taskId,
          ...(chooseConflict.revision(targetPath)?{expectedTargetRevision:chooseConflict.revision(targetPath)}:{}),
        };
        if (operation === 'copy') {
          await call('copy_with_progress', args);
          if (!overwrites) trackCopy(src, targetPath);
        } else {
          await call('move_with_progress', args);
          if (!overwrites) trackMove(src, targetPath);
          changedFolders.push(parentFolderPath(src));
        }
        changed = true;
        existingNames.add(fileNameKey(targetName));
      } catch (error) {
        if (/cancel/i.test(String(error))) {
          userCancelled = true;
          break;
        }
        errors.push(sourceName + ': ' + String(error));
      }
    }
  } catch (error) {
    errors.push(String(error));
  }
  if (taskStarted) {
    if (errors.length) {
      failOperationTask(taskId, errors);
      if(!taskOptions.silent)alert(t(operation === 'copy' ? 'alert.copyFailed' : 'alert.moveFailed', {
        error: errors.join('\n'),
      }));
    } else if (userCancelled) {
      cancelOperationTask(taskId);
    } else {
      completeOperationTask(taskId);
    }
  }
  if(typeof reportOutcome==='function')reportOutcome({changed,changedFolders:changed?changedFolders:[],errors,cancelled:userCancelled,taskId});
  return changed ? changedFolders : [];
}

async function handleRhfilesFileDrop(payload, destination, destinationEntries, isRightDrop, requestedOperation) {
  const paths = Array.isArray(payload?.paths)
    ? payload.paths.filter(path => typeof path === 'string' && path)
    : [];
  if (!paths.length || !destination || destination === 'home://') return false;

  activatePane(isRightDrop ? 'right' : 'left');
  const operation = requestedOperation === 'move' || requestedOperation === 'copy'
    ? requestedOperation : await showFileDropOperationDialog(paths, destination);
  if (operation === 'cancel') return false;

  try {
    const changedFolders = await performDroppedFileOperation(
      paths,
      destination,
      destinationEntries,
      operation,
    );
    if (!changedFolders.length) return false;
    await navigateTo(getTab().path, false);
    if (G.dualOn) await rpNavigateTo(G.rp.path, false);
    await broadcastFileDropChanges(changedFolders);
    return true;
  } catch (error) {
    alert(t(operation === 'copy' ? 'alert.copyFailed' : 'alert.moveFailed', {error}));
    return false;
  }
}

// --- sidebar drop targets (tree, favorites, quick access, drives, libraries,
// cloud, recent) ---
let _sidebarDropHover = null;
let _sidebarExpandTimer = null;
let _sidebarExpandTarget = null;

function sidebarDropElement(target) {
  return target?.closest?.('.sidebar [data-tpath], .sidebar [data-path]') || null;
}

function sidebarDropDestination(target) {
  const element = sidebarDropElement(target);
  if (!element) return null;
  const treeItem = element.closest('[data-tpath]');
  const path = treeItem ? treeItem.dataset.tpath : element.dataset.path;
  if (!path || path === 'home://') return null;
  return { path, treeItem: treeItem && treeItem.contains(element) ? treeItem : null };
}

function clearSidebarDropHover() {
  if (_sidebarDropHover) _sidebarDropHover.classList.remove('drop-target');
  _sidebarDropHover = null;
  if (_sidebarExpandTimer) clearTimeout(_sidebarExpandTimer);
  _sidebarExpandTimer = null;
  _sidebarExpandTarget = null;
}

function highlightSidebarDropTarget(element, destination) {
  if (_sidebarDropHover !== element) {
    if (_sidebarDropHover) _sidebarDropHover.classList.remove('drop-target');
    _sidebarDropHover = element;
    element.classList.add('drop-target');
  }
  const treeItem = destination?.treeItem;
  if (!treeItem) {
    // Quick access, libraries and drives are flat rows: spring-load them by
    // navigating after a short hover, so the user can keep drilling into the
    // folder while still dragging (the tree expands instead).
    const path = destination?.path || null;
    if (!path || path === _sidebarExpandTarget) return;
    _sidebarExpandTarget = path;
    if (_sidebarExpandTimer) clearTimeout(_sidebarExpandTimer);
    _sidebarExpandTimer = setTimeout(() => {
      _sidebarExpandTimer = null;
      const pane = G.dualOn && G.lastActivePane === 'right' ? G.rp : getTab();
      if (pane && windowsPathKey(pane.path || '') !== windowsPathKey(path)) navigateTo(path);
    }, 700);
    return;
  }
  if (treeItem === _sidebarExpandTarget) return;
  _sidebarExpandTarget = treeItem;
  if (_sidebarExpandTimer) clearTimeout(_sidebarExpandTimer);
  _sidebarExpandTimer = setTimeout(() => {
    _sidebarExpandTimer = null;
    if (typeof expandTreeNodeForDrop === 'function') expandTreeNodeForDrop(treeItem);
  }, 700);
}

RHFilesUI.listen(document,'dragover', event => {
  if (!isRhfilesFileDrag(event.dataTransfer)) return;
  event.preventDefault();
  // Native external drags advertise COPY only. The internal drop dialog still
  // chooses copy/move; advertising MOVE here would reject our own Shell object.
  event.dataTransfer.dropEffect = G._nativeFileDrag || event.ctrlKey ? 'copy' : 'move';
  const destination = sidebarDropDestination(event.target);
  if (destination) highlightSidebarDropTarget(sidebarDropElement(event.target), destination);
  else clearSidebarDropHover();
},undefined,"src.js.ops.top.bad28af00d29");

RHFilesUI.listen(document,'dragend', clearSidebarDropHover,undefined,"src.js.ops.top.fb1153cf3078");
RHFilesUI.listen(document,'dragleave', event => { if (!event.relatedTarget) clearSidebarDropHover(); },undefined,"src.js.ops.top.56cd542a1279");
RHFilesUI.listen(window,'blur', clearSidebarDropHover,undefined,"src.js.ops.top.b2b0aa44134d");

RHFilesUI.listen(document,'drop', async event => {
  const payload = readRhfilesFileDragData(event.dataTransfer);
  if (!payload) return;
  event.preventDefault();
  const sidebarDestination = sidebarDropDestination(event.target);
  clearSidebarDropHover();
  if (sidebarDestination && !event.target.closest('.file-list')) {
    const destination = sidebarDestination.path;
    const activePane = getTab();
    const destinationEntries = windowsPathKey(activePane.path || '') === windowsPathKey(destination)
      ? activePane.entries
      : [];
    activatePane('left');
    await handleRhfilesFileDrop(payload, destination, destinationEntries, false);
    return;
  }
  const dropTarget = event.target.closest('.file-list');
  if (!dropTarget) return;
  const isRightDrop = dropTarget.id === 'right-file-list';
  const destinationPane = isRightDrop ? G.rp : getTab();
  const pathRow = event.target.closest('[data-path]');
  const folderRow = pathRow && (pathRow.classList.contains('dir') || pathRow.dataset.isDir === 'true')
    ? pathRow
    : null;
  const destination = folderRow?.dataset.path || destinationPane.path;
  const destinationEntries = folderRow ? [] : destinationPane.entries;
  await handleRhfilesFileDrop(payload, destination, destinationEntries, isRightDrop);
},undefined,"src.js.ops.top.e4bcd070fb82");

// --- ADS streams dialog ---
function showStreamsDialog(path, streams) {
  const dlg = document.createElement("dialog");
  dlg.className = "ads-dialog";
  dlg.style.cssText = "border:1px solid var(--border);border-radius:8px;padding:16px;background:var(--bg-1);color:var(--text-1);max-width:500px;";
  let listHtml = streams.length
    ? streams.map(s => `<div style="display:flex;justify-content:space-between;align-items:center;padding:4px 0;border-bottom:1px solid var(--border)">
        <span style="cursor:pointer;text-decoration:underline" data-stream="${esc(s)}">${esc(s)}</span>
        <button class="dialog-btn danger" data-del="${esc(s)}" style="font-size:11px">${t('btn.delete')}</button>
      </div>`).join("")
    : `<div style='color:var(--text-3);padding:8px'>${t('dialog.streamsEmpty')}</div>`;
  dlg.innerHTML = `<h3 style="margin:0 0 8px;font-size:14px">${t('dialog.streamsTitle')}</h3>
    <div style="font-size:11px;color:var(--text-3);margin-bottom:8px">${esc(path)}</div>
    <div style="max-height:300px;overflow:auto">${listHtml}</div>
    <div style="margin-top:12px;text-align:right">
      <button class="dialog-btn" id="ads-close">${t('btn.close')}</button>
    </div>`;
  document.body.appendChild(dlg);
  RHFilesUI.assign(dlg.querySelector("#ads-close"),"click",() => { dlg.close(); dlg.remove(); },"src.js.ops.showStreamsDialog.4af16fe6a6d3");
  dlg.querySelectorAll("[data-del]").forEach(btn => {
    RHFilesUI.assign(btn,"click",async () => {
      const stream = btn.dataset.del;
      try {
        await call("delete_ads", { path, stream });
        btn.closest("div[style]").remove();
        showNotice(t('notice.streamDeleted'));
      } catch(e) { alert(t('alert.streamDeleteFailed')); }
    },"src.js.ops.showStreamsDialog.d5bf69b34ef9");
  });
  dlg.querySelectorAll("[data-stream]").forEach(el => {
    RHFilesUI.assign(el,"click",async () => {
      const stream = el.dataset.stream;
      try {
        const content = await call("read_ads", { path, stream });
        const pre = document.createElement("pre");
        pre.style.cssText = "margin-top:8px;padding:8px;background:var(--bg-2);border-radius:4px;max-height:200px;overflow:auto;white-space:pre-wrap;font-size:12px";
        pre.textContent = content;
        const existing = dlg.querySelector("pre");
        if (existing) existing.remove();
        el.closest("div[style]").after(pre);
      } catch(e) { alert(t('alert.streamReadFailed')); }
    },"src.js.ops.showStreamsDialog.f21e5781c28f");
  });
  dlg.showModal();
  dlg.onclose = () => dlg.remove();
}

// --- notice toast ---
function showNotice(msg) {
  let toast = document.getElementById("rhfiles-toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "rhfiles-toast";
    toast.style.cssText = "position:fixed;bottom:20px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:10px;padding:8px 16px;border-radius:6px;background:var(--bg-2);color:var(--text-1);border:1px solid var(--border);font-size:12px;z-index:99999;transition:opacity 0.3s";
    document.body.appendChild(toast);
  }
  toast.replaceChildren();
  const label = document.createElement('span');
  label.textContent = msg;
  toast.appendChild(label);

  const duration = Number(G.settings?.noticeDurationMs);
  const permanent = Number.isFinite(duration) && duration <= 0;
  if (permanent) {
    // A notice that never expires needs an explicit way to dismiss it.
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '×';
    close.setAttribute('aria-label', t('btn.close'));
    close.style.cssText = 'border:0;background:transparent;color:inherit;font-size:15px;line-height:1;cursor:pointer;padding:0 2px;opacity:.7';
    RHFilesUI.listen(close,'click', () => { toast.style.opacity = '0'; },undefined,"src.js.ops.showNotice.34017e540014");
    toast.appendChild(close);
  }

  toast.style.opacity = "1";
  clearTimeout(toast._timer);
  toast._timer = permanent
    ? null
    : setTimeout(() => { toast.style.opacity = "0"; }, Number.isFinite(duration) && duration > 0 ? duration : 15000);
}

// --- 7z availability ---
async function check7zAvailable() {
  try { G._7zAvailable = await call("is_7z_available", {}); } catch(e) { G._7zAvailable = false; }
}
check7zAvailable();

// --- compatibility settings dialog ---
function showCompatDialog(path) {
  const modes = [
    { value: "", label: t('dialog.compatNone') },
    { value: "WIN95", label: "Windows 95" },
    { value: "WIN98", label: "Windows 98" },
    { value: "WINXPSP2", label: "Windows XP (SP2)" },
    { value: "WINXPSP3", label: "Windows XP (SP3)" },
    { value: "VISTARTM", label: "Windows Vista" },
    { value: "WIN7RTM", label: "Windows 7" },
    { value: "WIN8RTM", label: "Windows 8" },
  ];
  const dlg = document.createElement("dialog");
  dlg.style.cssText = "border:1px solid var(--border);border-radius:8px;padding:16px;background:var(--bg-1);color:var(--text-1);min-width:320px;";
  dlg.innerHTML = `
    <h3 style="margin:0 0 12px;font-size:14px">${t('dialog.compatTitle')}</h3>
    <div style="font-size:11px;color:var(--text-3);margin-bottom:8px;word-break:break-all;">${esc(path)}</div>
    <label style="display:flex;align-items:center;gap:8px;font-size:12px;">${t('dialog.compatMode')}
      <select id="compat-mode" style="flex:1;padding:4px 8px;background:var(--bg-input);color:var(--text);border:1px solid var(--border);border-radius:4px;">
        ${modes.map(m => `<option value="${m.value}">${esc(m.label)}</option>`).join("")}
      </select>
    </label>
    <div style="margin-top:12px;display:flex;gap:8px;justify-content:flex-end;">
      <button class="dialog-btn" id="compat-cancel">${t('btn.cancel')}</button>
      <button class="dialog-btn primary" id="compat-ok">${t('btn.apply')}</button>
    </div>`;
  document.body.appendChild(dlg);
  RHFilesUI.assign(dlg.querySelector("#compat-cancel"),"click",() => { dlg.close(); dlg.remove(); },"src.js.ops.showCompatDialog.ccb25e357317");
  RHFilesUI.assign(dlg.querySelector("#compat-ok"),"click",async () => {
    const mode = dlg.querySelector("#compat-mode").value;
    try {
      await call("set_compat_mode", { path, mode });
      showNotice(mode ? t('notice.compatSet') : t('notice.compatCleared'));
    } catch (e) { alert(t('alert.compatFailed')); }
    dlg.close(); dlg.remove();
  },"src.js.ops.showCompatDialog.c2d408e952c0");
  call("get_compat_mode", { path }).then(current => {
    const sel = dlg.querySelector("#compat-mode");
    if (sel && current) sel.value = current;
  }).catch(() => {});
  dlg.showModal();
  dlg.onclose = () => dlg.remove();
}

// --- NTFS permissions dialog ---
async function showPermissionsDialog(path) {
  if (IS_MAC) return runContextCommand('show_properties', {path}, t('ctx.permissions'));
  const dlg = document.createElement("dialog");
  dlg.style.cssText = "border:1px solid var(--border);border-radius:8px;padding:16px;background:var(--bg-1);color:var(--text-1);min-width:420px;";
  dlg.innerHTML = `
    <h3 style="margin:0 0 8px;font-size:14px">${t('dialog.permTitle', {path: esc(path.split(/[\\/]/).pop())})}</h3>
    <div style="font-size:11px;color:var(--text-4);margin-bottom:8px;word-break:break-all;">${esc(path)}</div>
    <div id="perm-dialog-content" aria-live="polite">
      <div style="padding:20px 8px;text-align:center;color:var(--text-3);">${t('dialog.permLoading')}</div>
      <div style="text-align:right;"><button class="dialog-btn" id="perm-close">${t('btn.close')}</button></div>
    </div>`;
  document.body.appendChild(dlg);
  RHFilesUI.assign(dlg.querySelector("#perm-close"),"click",() => dlg.close(),"src.js.ops.showPermissionsDialog.c770f2bf5f2f");
  dlg.showModal();
  dlg.onclose = () => dlg.remove();

  try {
    const perms = await call("get_permissions", { path });
    if (!dlg.isConnected) return;
    let rows = perms.map(p => `
      <tr>
        <td style="padding:4px 8px;font-size:12px;color:var(--text-2)">${esc(p.account)}</td>
        <td style="padding:4px 8px;font-size:12px;color:var(--text-3)">${esc(p.display)}</td>
        <td style="padding:4px 8px;"><button class="dialog-btn" style="font-size:11px;padding:2px 8px;" data-remove-account="${esc(p.account)}">${t('btn.remove')}</button></td>
      </tr>
    `).join("");

    const content = dlg.querySelector("#perm-dialog-content");
    content.innerHTML = `
      <table style="width:100%;border-collapse:collapse;">
        <thead><tr style="border-bottom:1px solid var(--border);">
          <th style="text-align:left;padding:4px 8px;font-size:11px;color:var(--text-4);">${t('dialog.permAccount')}</th>
          <th style="text-align:left;padding:4px 8px;font-size:11px;color:var(--text-4);">${t('dialog.permAccess')}</th>
          <th style="width:80px;"></th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div style="display:flex;align-items:center;gap:8px;margin-top:10px;font-size:12px;">
        <input type="text" id="perm-account" placeholder="${t('dialog.permPlaceholder')}" style="flex:1;padding:4px 8px;background:var(--bg-input);color:var(--text);border:1px solid var(--border);border-radius:4px;font-size:12px;">
        <select id="perm-level" style="padding:4px 8px;background:var(--bg-input);color:var(--text);border:1px solid var(--border);border-radius:4px;font-size:12px;">
          <option value="F">${t('dialog.permFullControl')}</option>
          <option value="M">${t('dialog.permModify')}</option>
          <option value="RX">${t('dialog.permReadExec')}</option>
          <option value="R">${t('dialog.permRead')}</option>
          <option value="W">${t('dialog.permWrite')}</option>
        </select>
        <button class="dialog-btn primary" id="perm-add" style="font-size:12px;">${t('btn.add')}</button>
      </div>
      <div style="margin-top:12px;display:flex;gap:8px;justify-content:flex-end;">
        <button class="dialog-btn" id="perm-close">${t('btn.close')}</button>
        <button class="dialog-btn" id="perm-inherit-toggle">${t('dialog.permDisableInherit')}</button>
      </div>`;

    RHFilesUI.assign(dlg.querySelector("#perm-close"),"click",() => dlg.close(),"src.js.ops.showPermissionsDialog.c770f2bf5f2f");
    RHFilesUI.assign(dlg.querySelector("#perm-add"),"click",async () => {
      const account = dlg.querySelector("#perm-account").value.trim();
      const level = dlg.querySelector("#perm-level").value;
      if (!account) return;
      try {
        await call("set_permission", { path, account, permission: level });
        showNotice(t('notice.permAdded'));
        dlg.close(); dlg.remove();
        showPermissionsDialog(path);
      } catch (e) { alert(t('alert.permFailed')); }
    },"src.js.ops.showPermissionsDialog.33a38b9a7652");
    dlg.querySelectorAll("[data-remove-account]").forEach(btn => {
      RHFilesUI.assign(btn,"click",async () => {
        try {
          await call("remove_permission", { path, account: btn.dataset.removeAccount });
          showNotice(t('notice.permRemoved'));
          dlg.close(); dlg.remove();
          showPermissionsDialog(path);
        } catch (e) { alert(t('alert.permRemoveFailed')); }
      },"src.js.ops.showPermissionsDialog.d5bf69b34ef9");
    });
    RHFilesUI.assign(dlg.querySelector("#perm-inherit-toggle"),"click",async () => {
      try {
        await call("inherit_permissions", { path, enable: false });
        showNotice(t('notice.inheritDisabled'));
        dlg.close(); dlg.remove();
        showPermissionsDialog(path);
      } catch (e) { alert(t('alert.inheritFailed')); }
    },"src.js.ops.showPermissionsDialog.c8ed0e2214d2");

  } catch (e) {
    if (!dlg.isConnected) return;
    const content = dlg.querySelector("#perm-dialog-content");
    const errorText = String(e);
    const errorMessage = errorText.includes('timed out')
      ? t('dialog.permTimedOut')
      : t('dialog.permLoadFailed', {error: errorText});
    content.innerHTML = `
      <div style="padding:16px 8px;color:var(--danger,#d13438);word-break:break-word;">${esc(errorMessage)}</div>
      <div style="display:flex;gap:8px;justify-content:flex-end;">
        <button class="dialog-btn" id="perm-close">${t('btn.close')}</button>
        <button class="dialog-btn primary" id="perm-retry">${t('btn.retry')}</button>
      </div>`;
    RHFilesUI.assign(content.querySelector("#perm-close"),"click",() => dlg.close(),"src.js.ops.showPermissionsDialog.cf23e5c37aa0");
    RHFilesUI.assign(content.querySelector("#perm-retry"),"click",() => {
      dlg.close();
      showPermissionsDialog(path);
    },"src.js.ops.showPermissionsDialog.6d7d0a08fb88");
  }
}
