// Cordis devices owns remote drive cards, aliases and share discovery on Home.
let _homeDevicesToken = 0;
function _createHomePeerCard(peer, subtitle) {
  const card = document.createElement("div");
  card.className = "home-drive-card";
  card.dataset.path = peer.path;
  const sub = subtitle || `${peer.groupName} · ${peer.address || ""}`;
  card.innerHTML = `<div class="home-drive-letter">${esc(peer.name)}</div><div class="home-drive-label">${esc(sub)}</div><div style="font-size:11px;color:var(--text-4);margin-top:6px">${String(_lang || "").startsWith("zh") ? "点击浏览设备共享" : "Click to browse shared folders"}</div>`;
  RHFilesUI.listen(card, "click", event => {
    window.RHFilesAPI.invoke("devices.open", { group: peer.group, peer: peer.peer, newTab: event.ctrlKey || event.metaKey }).catch(e => showNotice(String(e)));
  }, undefined, "src.js.tabs.renderHomeDevices.peerCard");
  if (typeof deviceBrowser !== "undefined" && deviceBrowser?.showPeerContextMenu) {
    RHFilesUI.listen(card, "contextmenu", event => deviceBrowser.showPeerContextMenu(event, peer), undefined, "src.js.tabs.renderHomeDevices.peerCardCtx");
  }
  return card;
}
function _createHomeShareCard(peer, entry) {
  const card = document.createElement("div");
  card.className = "home-drive-card";
  card.dataset.path = entry.path;
  const drive = sharedDrive(entry);
  const letterText = drive?.name || entry.name;
  const labelText = peer.alias ? `${peer.name} (${peer.rawName} · ${peer.groupName})` : `${peer.name} (${peer.groupName})`;
  const space = drive?.space;
  const kind = drive
    ? (String(_lang || "").startsWith("zh") ? "远端共享磁盘" : "Shared drive")
    : (String(_lang || "").startsWith("zh") ? "远端共享文件夹" : "Shared folder");
  card.innerHTML = `<div class="home-drive-letter">${esc(letterText)}</div><div class="home-drive-label">${esc(labelText)}</div>${space?.html ?? '<div class="home-drive-info">' + kind + '</div>'}`;
  RHFilesUI.listen(card, "click", event => {
    window.RHFilesAPI.invoke("devices.open", { group: peer.group, peer: peer.peer, path: "/" + entry.name, newTab: event.ctrlKey || event.metaKey }).catch(e => showNotice(String(e)));
  }, undefined, "src.js.tabs.renderHomeDevices.shareCard");
  if (typeof deviceBrowser !== "undefined" && deviceBrowser?.showPeerContextMenu) {
    RHFilesUI.listen(card, "contextmenu", event => deviceBrowser.showPeerContextMenu(event, peer), undefined, "src.js.tabs.renderHomeDevices.shareCardCtx");
  }
  return card;
}
function _createHomeDeviceGroupHeader(peer, zh) {
  const header = document.createElement("div");
  header.className = "home-device-machine-head";
  const info = document.createElement("div");
  info.className = "home-device-machine-title";
  info.title = (peer.alias ? `${peer.name} (${peer.rawName})` : peer.name) + " · " + peer.groupName + "\n" + (peer.address || "");
  const rawBadge = peer.alias ? `<span class="home-device-machine-raw">${esc(peer.rawName)}</span>` : "";
  info.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="3" y="3" width="14" height="11" rx="2"/><path d="M10 14v5M6 19h8"/><rect x="17" y="9" width="5" height="12" rx="1.5"/></svg><span class="home-device-machine-name">${esc(peer.name)}</span>${rawBadge}<span class="home-device-machine-meta">${esc(peer.groupName)}</span>`;
  RHFilesUI.listen(info, "click", event => {
    window.RHFilesAPI.invoke("devices.open", { group: peer.group, peer: peer.peer, newTab: event.ctrlKey || event.metaKey }).catch(e => showNotice(String(e)));
  }, undefined, "src.js.tabs.renderHomeDevices.machineHeadOpen");
  header.appendChild(info);
  if (typeof deviceBrowser !== "undefined" && deviceBrowser?.promptAlias) {
    const renameBtn = document.createElement("button");
    renameBtn.type = "button";
    renameBtn.className = "home-device-rename-btn";
    renameBtn.title = zh ? "设置自定义设备名称（随 WebDAV 配置同步）" : "Set custom device name (synced via WebDAV)";
    renameBtn.setAttribute("aria-label", renameBtn.title);
    renameBtn.innerHTML = `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><path d="M11.5 2.5l2 2-8 8H3.5v-2l8-8z"/></svg>`;
    RHFilesUI.listen(renameBtn, "click", event => {
      event.stopPropagation();
      deviceBrowser.promptAlias(peer);
    }, undefined, "src.js.tabs.renderHomeDevices.machineHeadRename");
    header.appendChild(renameBtn);
  }
  if (typeof deviceBrowser !== "undefined" && deviceBrowser?.showPeerContextMenu) {
    RHFilesUI.listen(header, "contextmenu", event => deviceBrowser.showPeerContextMenu(event, peer), undefined, "src.js.tabs.renderHomeDevices.machineHeadCtx");
  }
  return header;
}
async function renderHomeDevices() {
  const section = document.getElementById("home-devices-section");
  const heading = document.getElementById("home-devices-heading");
  const container = document.getElementById("home-devices");
  if (!section || !container || typeof window.RHFilesAPI?.invoke !== "function") return;
  const zh = String(_lang || "").startsWith("zh");
  if (heading) heading.textContent = zh ? "RHFiles 设备" : "RHFiles Devices";
  const token = ++_homeDevicesToken;
  try {
    const res = await window.RHFilesAPI.invoke("devices.list");
    if (token !== _homeDevicesToken) return;
    const devices = res?.devices || [];
    if (!devices.length) {
      section.hidden = true;
      container.replaceChildren();
      return;
    }
    section.hidden = false;
    container.className = "home-devices-groups";
    container.replaceChildren();
    for (const peer of devices) {
      const groupEl = document.createElement("div");
      groupEl.className = "home-device-machine-group";
      groupEl.dataset.peer = peer.peer;
      groupEl.appendChild(_createHomeDeviceGroupHeader(peer, zh));
      const grid = document.createElement("div");
      grid.className = "home-grid";
      grid.appendChild(_createHomePeerCard(peer));
      groupEl.appendChild(grid);
      container.appendChild(groupEl);
      window.RHFilesAPI.invoke("devices.entries", { path: peer.path }).then(entries => {
        if (token !== _homeDevicesToken || !grid.isConnected) return;
        const shares = (entries || []).filter(e => e && e.is_dir);
        if (!shares.length) return;
        grid.replaceChildren();
        for (const share of shares) {
          grid.appendChild(_createHomeShareCard(peer, share));
        }
      }).catch(() => {});
    }
  } catch (e) {
    section.hidden = true;
  }
}
