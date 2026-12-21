// git.js — git integration + archive browsing

G.vcsWorkspaceInfo = null;
function applyGitBadgesToVisibleRows() {
  const icons = { modified: '\u25cf', added: '+', deleted: '\u2715', untracked: '?' };
  const listEl = document.getElementById("file-list");
  if (!listEl) return;
  listEl.querySelectorAll(".file-row[data-index]").forEach(row => {
    const idx = Number(row.dataset.index);
    const entry = getTab()?.entries?.[idx];
    const cell = row.querySelector(".row-git");
    if (!entry || !cell) return;
    const st = G.gitCache?.[entry.name];
    cell.className = "row-git" + (st ? " git-" + st : "");
    cell.title = st ? st : "";
    cell.textContent = st ? (icons[st] || "") : "";
  });
}
function updateVersoToolbarAndStatusUI(wsInfo) {
  const topBtn = document.getElementById("btn-open-verso");
  const topLabel = document.getElementById("btn-open-verso-label");
  const statusBtn = document.getElementById("status-verso-btn");
  const versoEnabled = typeof versoPlugin === 'object' && versoPlugin
    ? versoPlugin.isEnabled()
    : (typeof IS_MAC === 'undefined' ? true : !IS_MAC);
  const inRepo = Boolean(versoEnabled && wsInfo && wsInfo.kind);
  if (topBtn) {
    topBtn.hidden = !inRepo;
    if (topLabel) {
      topLabel.textContent = wsInfo?.branch ? `Verso · ${wsInfo.branch}` : "Verso";
    }
  }
  if (statusBtn) {
    statusBtn.hidden = !inRepo;
  }
}
async function loadGitStatus(path) {
  try {
    const [cache, wsInfo] = await Promise.all([
      call("git_status", { path }),
      call("vcs_workspace_info", { path }).catch(() => null),
    ]);
    if (!getTab() || getTab().path !== path) return;
    G.gitCache = cache || {};
    G.vcsWorkspaceInfo = wsInfo;
    updateVersoToolbarAndStatusUI(wsInfo);
    applyGitBadgesToVisibleRows();
    const statusEl = document.getElementById("status-git");
    if (statusEl) {
      const counts = { modified: 0, added: 0, deleted: 0, untracked: 0 };
      for (const s of Object.values(G.gitCache)) { if (counts[s] !== undefined) counts[s]++; }
      const parts = [];
      if (wsInfo?.branch) parts.push(wsInfo.branch);
      if (wsInfo?.ahead) parts.push("\u2191" + wsInfo.ahead);
      if (wsInfo?.behind) parts.push("\u2193" + wsInfo.behind);
      if (counts.modified) parts.push("M:" + counts.modified);
      if (counts.added) parts.push("A:" + counts.added);
      if (counts.deleted) parts.push("D:" + counts.deleted);
      if (counts.untracked) parts.push("?:" + counts.untracked);
      const prefix = wsInfo?.kind === 'verso' ? 'Verso: ' : 'Git: ';
      if (parts.length) statusEl.textContent = prefix + parts.join(" ");
      else statusEl.textContent = "";
    }
  } catch (e) {
    if (!getTab() || getTab().path !== path) return;
    G.gitCache = {};
    G.vcsWorkspaceInfo = null;
    updateVersoToolbarAndStatusUI(null);
    applyGitBadgesToVisibleRows();
    const statusEl = document.getElementById("status-git");
    if (statusEl) statusEl.textContent = "";
  }
}
async function openInVerso(targetPath, page = "files") {
  if (typeof versoPlugin === 'object' && versoPlugin && !versoPlugin.isEnabled()) return;
  const path = targetPath || (G.lastActivePane === 'right' ? G.rp?.path : getTab()?.path);
  if (!path || path === 'home://') return;
  try {
    await call("open_in_verso", { path, page });
  } catch (e) {
    alert(String(e));
  }
}
async function openActiveSelectionInVerso(defaultPage = "files") {
  const isRight = G.dualOn && G.lastActivePane === 'right';
  const pane = isRight ? G.rp : getTab();
  if (!pane?.path || pane.path === 'home://') return;
  const sel = typeof getSelectedPaths === 'function' ? getSelectedPaths(isRight) : [];
  const target = sel.length === 1 ? sel[0].path : pane.path;
  await openInVerso(target, defaultPage);
}
async function gitPull(targetPath) {
  const path = targetPath || getTab()?.path;
  if (!path) return;
  try {
    showNotice("Git pull in progress...");
    const out = await call("git_pull", { path });
    showNotice(out || "Git pull complete");
    await refresh();
    await loadGitStatus(path);
  } catch (e) { alert("Git pull failed: " + e); }
}
async function gitPush(targetPath) {
  const path = targetPath || getTab()?.path;
  if (!path) return;
  try {
    showNotice("Git push in progress...");
    const out = await call("git_push", { path });
    showNotice(out || "Git push complete");
    await loadGitStatus(path);
  } catch (e) { alert("Git push failed: " + e); }
}
async function gitCommit(message, targets) {
  const isRight = G.lastActivePane === 'right';
  const pane = isRight ? G.rp : getTab();
  if (!pane?.path) return;
  const msg = message !== undefined ? message : prompt("Git commit message:");
  if (!msg) return;
  const selectedNames = Array.isArray(targets)
    ? targets
    : [...(pane.sel || new Set())].map(i => pane.entries?.[i]?.name).filter(Boolean);
  try {
    const out = await call("git_commit", { path: pane.path, message: msg, targets: selectedNames });
    showNotice(out || "Git commit complete");
    await refresh();
    await loadGitStatus(pane.path);
  } catch (e) { alert("Git commit failed: " + e); }
}
async function gitRevert(targets) {
  const isRight = G.lastActivePane === 'right';
  const pane = isRight ? G.rp : getTab();
  if (!pane?.path) return;
  const selectedNames = Array.isArray(targets)
    ? targets
    : [...(pane.sel || new Set())].map(i => pane.entries?.[i]?.name).filter(Boolean);
  if (!selectedNames.length) return;
  try {
    await call("git_revert", { path: pane.path, targets: selectedNames });
    showNotice("Git revert complete");
    await refresh();
    await loadGitStatus(pane.path);
  } catch (e) { alert("Git revert failed: " + e); }
}
async function gitLog(limit = 25) {
  const path = getTab()?.path;
  if (!path) return [];
  return await call("git_log", { path, limit });
}

// --- archive browsing: state belongs to the originating tab/pane ---
function archivePane(isRight) { return isRight ? G.rp : getTab(); }

function archiveDirectoryEntries(members, prefix = '') {
  const children = new Map();
  for (const member of members || []) {
    const path = String(member.path || '').replace(/\\/g, '/').replace(/\/+$/, '');
    if (!path.startsWith(prefix) || path === prefix.replace(/\/$/, '')) continue;
    const remainder = path.slice(prefix.length);
    const slash = remainder.indexOf('/');
    const name = slash < 0 ? remainder : remainder.slice(0, slash);
    if (!name || name === '.' || name === '..') continue;
    const directory = slash >= 0 || member.is_dir;
    const childPath = prefix + name;
    const key = childPath + (directory ? '/' : '');
    if (!children.has(key) || (slash < 0 && member.is_dir)) {
      children.set(key, {
        ...member, name, path: slash < 0 ? member.path : childPath,
        extension: directory ? '' : (name.includes('.') ? name.split('.').pop() : ''),
        is_dir: directory, is_hidden:false, is_system:false, is_dot:name.startsWith('.'),
        size:directory ? 0 : member.size, size_display:directory ? '' : fmtSize(member.size),
        created:'', encrypted:!!member.encrypted, archive_entry:true,
      });
    }
  }
  return [...children.values()];
}

function showArchiveDirectory(pane, prefix, isRight) {
  pane.archivePrefix = prefix;
  pane.entries = archiveDirectoryEntries(pane.archiveEntries, prefix);
  pane.sel.clear(); pane.lastIdx = -1;
  if (pane === archivePane(isRight)) renderFiles(pane, isRight ? 'right-file-list' : 'file-list',
    isRight ? 'right-status-count' : 'status-count', isRight ? null : 'status-selection', isRight);
}

function enterArchiveDirectory(path, isRight = false) {
  const pane = archivePane(isRight);
  if (!pane?.archivePath) return;
  const entry = pane.entries.find(entry => entry.is_dir && entry.path === path);
  if (entry) showArchiveDirectory(pane, String(entry.path).replace(/\\/g, '/').replace(/\/+$/, '') + '/', isRight);
}

async function goUpArchive(isRight = false) {
  const pane = archivePane(isRight);
  if (!pane?.archivePath) return;
  if (!pane.archivePrefix) return closeArchive(isRight);
  const segments = pane.archivePrefix.replace(/\/$/, '').split('/'); segments.pop();
  showArchiveDirectory(pane, segments.length ? segments.join('/') + '/' : '', isRight);
}

function renderArchiveHeader(pane, list, isRight) {
  const content = list.closest('.content');
  content?.querySelector('.archive-header')?.remove();
  if (!pane.archivePath || !content) return;
  const header = document.createElement('div');
  header.className = 'archive-header';
  const title = document.createElement('span');
  title.textContent = t('archive.title') + ': ' + pane.archivePath.split(/[\\/]/).pop() + (pane.archivePrefix ? ' / ' + pane.archivePrefix : '');
  const up = document.createElement('button');
  up.className = 'dialog-btn'; up.textContent = t('cmd.goUp');
  RHFilesUI.assign(up,"click",() => goUpArchive(isRight),"src.js.git.renderArchiveHeader.3cf0eb6c4edc");
  const close = document.createElement('button');
  close.className = 'archive-close';
  close.textContent = '×';
  RHFilesUI.assign(close,"click",() => closeArchive(isRight),"src.js.git.renderArchiveHeader.60ff1ccb78ed");
  const extract = document.createElement('button');
  extract.className = 'dialog-btn';
  extract.textContent = t('ctx.extractAll');
  RHFilesUI.assign(extract,"click",() => extractArchiveAll(isRight),"src.js.git.renderArchiveHeader.dd81a87670cb");
  header.append(up, title, close, extract);
  (list.closest('.file-body') || list).before(header);
}

async function openArchive(path, isRight = false) {
  const pane = archivePane(isRight);
  const directory = pane.path;
  const token = pane._archiveToken = (pane._archiveToken || 0) + 1;
  pane._archiveOpening = token;
  pane._refreshToken = (pane._refreshToken || 0) + 1;
  try {
    const entries = await call('list_archive', { path });
    if (pane._archiveToken !== token || pane.path !== directory) return;
    pane.archivePath = path;
    pane.archiveEntries = entries;
    showArchiveDirectory(pane, '', isRight);
  } catch (error) {
    if (pane._archiveToken === token && pane.path === directory) alert(t('alert.openArchiveFailed', {error}));
  } finally {
    if (pane._archiveOpening === token) pane._archiveOpening = null;
  }
}

async function closeArchive(isRight = false) {
  const pane = archivePane(isRight);
  pane.archivePath = null;
  pane.archiveEntries = null; pane.archivePrefix = '';
  if (isRight) await rpNavigateTo(pane.path, false);
  else await navigateTo(pane.path, false);
}

async function extractArchiveAll(isRight = false) {
  const pane = archivePane(isRight);
  const path = pane.archivePath;
  if (!path) return;
  await extractArchiveTo({ path, name: path.split(/[\\/]/).pop(), extension: 'zip' }, pane.path);
}

async function extractArchiveEntry(index, isRight = false) {
  const pane = archivePane(isRight);
  const path = pane.archivePath;
  const entry = pane.entries[index];
  if (!path || !entry) return;
  await extractArchiveTo({ path, name: path.split(/[\\/]/).pop(), extension: 'zip' }, pane.path,
    null, { entryPath: entry.path });
}

// --- git branch management ---
async function loadGitBranches(path) {
  try {
    const data = await call("git_branches", { path });
    const el = document.getElementById("git-branch-selector");
    if (!el) return data;
    const branches = Array.isArray(data) ? data : (data.branches || []);
    const current = Array.isArray(data)
      ? (branches.find(b => b.is_current)?.name || "")
      : (data.current || "");
    el.innerHTML = branches.map(b => {
      const name = typeof b === 'string' ? b : b.name;
      return '<option value="' + esc(name) + '"' + (name === current ? ' selected' : '') + '>' + esc(name) + (name === current ? ' *' : '') + '</option>';
    }).join("");
    el.style.display = branches.length ? "inline-block" : "none";
    return data;
  } catch (e) { return []; }
}

async function gitCheckout(branch) {
  try {
    await call("git_checkout", { path: getTab().path, branch });
    await refresh();
    await loadGitStatus(getTab().path);
    await loadGitBranches(getTab().path);
  } catch (e) { alert(t('alert.checkoutFailed', {error: e})); }
}

async function gitCreateBranch(name) {
  if (!name) return;
  try {
    await call("git_create_branch", { path: getTab().path, name });
    await gitCheckout(name);
  } catch (e) { alert(t('alert.branchFailed', {error: e})); }
}

async function gitInit() {
  try {
    await call("git_init", { path: getTab().path });
    await refresh();
    await loadGitStatus(getTab().path);
    await loadGitBranches(getTab().path);
  } catch (e) { alert(t('alert.gitInitFailed', {error: e})); }
}

function renderGitBranchSelector() {
  let container = document.getElementById("git-branch-container");
  if (!container) {
    container = document.createElement("span");
    container.id = "git-branch-container";
    container.style.cssText = "margin-left:8px;display:inline-flex;align-items:center;gap:4px;";
    const statusEl = document.getElementById("status-git");
    if (statusEl && statusEl.parentNode) {
      statusEl.parentNode.insertBefore(container, statusEl.nextSibling);
    }
    container.innerHTML = '<select id="git-branch-selector" onchange="gitCheckout(this.value)" style="font-size:11px;max-width:120px;background:var(--bg-2);color:var(--text-2);border:1px solid var(--border);border-radius:3px;padding:1px 4px;"></select>' +
      '<button onclick="gitCreateBranchPrompt()" style="font-size:10px;background:var(--bg-3);border:1px solid var(--border);border-radius:3px;color:var(--text-3);padding:0 4px;cursor:pointer;" title="New Branch">+</button>';
  }
  loadGitBranches(getTab().path);
}

function gitCreateBranchPrompt() {
  const name = prompt(t('prompt.newBranchName'));
  if (name) gitCreateBranch(name);
}

// --- git clone ---
function showGitCloneDialog() {
  const dlg = document.createElement("dialog");
  dlg.style.cssText = "border:1px solid var(--border);border-radius:8px;padding:16px;background:var(--bg-1);color:var(--text-1);min-width:400px;";
  dlg.innerHTML = `
    <h3 style="margin:0 0 12px;font-size:14px">${t('dialog.gitCloneTitle')}</h3>
    <div style="display:flex;flex-direction:column;gap:8px;font-size:12px;">
      <label style="display:flex;align-items:center;gap:8px;">${t('dialog.repoUrl')}
        <input id="git-clone-url" type="text" placeholder="${t('dialog.repoUrlPlaceholder')}" style="flex:1;padding:4px 8px;background:var(--bg-input);color:var(--text);border:1px solid var(--border);border-radius:4px;">
      </label>
      <label style="display:flex;align-items:center;gap:8px;">${t('dialog.destination')}
        <input id="git-clone-dest" type="text" value="${esc(getTab().path)}" style="flex:1;padding:4px 8px;background:var(--bg-input);color:var(--text);border:1px solid var(--border);border-radius:4px;">
      </label>
    </div>
    <div id="git-clone-status" style="margin-top:8px;font-size:11px;color:var(--text-4);"></div>
    <div style="margin-top:12px;display:flex;gap:8px;justify-content:flex-end;">
      <button class="dialog-btn" id="git-clone-cancel">${t('btn.cancel')}</button>
      <button class="dialog-btn primary" id="git-clone-ok">${t('btn.clone')}</button>
    </div>`;
  document.body.appendChild(dlg);
  RHFilesUI.assign(dlg.querySelector("#git-clone-cancel"),"click",() => { dlg.close(); dlg.remove(); },"src.js.git.showGitCloneDialog.fcc6f6fee9ae");
  RHFilesUI.assign(dlg.querySelector("#git-clone-ok"),"click",async () => {
    const url = dlg.querySelector("#git-clone-url").value.trim();
    const dest = dlg.querySelector("#git-clone-dest").value.trim();
    if (!url) { alert(t('alert.enterUrl')); return; }
    if (!dest) { alert(t('alert.enterDest')); return; }
    const statusEl = dlg.querySelector("#git-clone-status");
    statusEl.textContent = t('status.cloning');
    statusEl.style.color = "var(--text-3)";
    try {
      const repoName = url.split('/').pop().replace('.git', '') || "repo";
      const fullDest = dest + "\\" + repoName;
      await call("git_clone", { url, dest: fullDest });
      statusEl.textContent = t('notice.cloneSuccess');
      statusEl.style.color = "var(--accent)";
      dlg.close(); dlg.remove();
      navigateTo(fullDest);
    } catch (e) {
      statusEl.textContent = t('alert.cloneFailed', {error: e});
      statusEl.style.color = "var(--git-deleted)";
    }
  },"src.js.git.showGitCloneDialog.fa3517024dfb");
  dlg.showModal();
  dlg.onclose = () => dlg.remove();
}
