// Saved network locations on Home. No device-group credentials or discovery here.
function renderHomeNetworkLocations(profiles = []) {
  const section = document.getElementById("home-network-section");
  const heading = document.getElementById("home-network-heading");
  const container = document.getElementById("home-network-locations");
  if (!section || !container || typeof window.RHFilesAPI?.invoke !== "function") return;
  const zh = String(_lang || "").startsWith("zh");
  if (heading) heading.textContent = zh ? "网络位置" : "Network Locations";
  try {
    if (!profiles.length) {
      section.hidden = true;
      container.replaceChildren();
      return;
    }
    section.hidden = false;
    container.replaceChildren();
    for (const p of profiles) {
      const c = p.config || {};
      const proto = String(c.type || "").toUpperCase();
      const target = c.url || (c.host ? (c.share ? `${c.host}/${c.share}` : `${c.host}${c.port ? ":" + c.port : ""}`) : "");
      const card = document.createElement("div");
      card.className = "home-drive-card";
      card.dataset.path = "remote://" + p.id + "/";
      card.innerHTML = `<div class="home-drive-letter" style="display:flex;align-items:center;gap:6px;font-size:15px"><span class="network-protocol-badge">${esc(proto)}</span><span>${esc(c.name || proto)}</span></div><div class="home-drive-label" style="margin-top:4px">${esc(target)}</div><div style="font-size:11px;color:var(--text-4);margin-top:6px">${esc(c.username ? (zh ? "账号：" + c.username : "User: " + c.username) : (zh ? "点击连接并浏览" : "Click to open"))}</div>`;
      RHFilesUI.listen(card, "click", event => {
        window.RHFilesAPI.invoke("networkLocations.open", { id: p.id, newTab: event.ctrlKey || event.metaKey }).catch(e => showNotice(String(e)));
      }, undefined, "src.js.tabs.renderHomeNetworkLocations.card");
      container.appendChild(card);
    }
  } catch (e) {
    section.hidden = true;
  }
}
