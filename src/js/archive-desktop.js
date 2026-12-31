// Cordis archive owns multipart recognition, password and conflict queues, extraction and compression.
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
