// verso-plugin.js — Runtime-toggleable Verso VCS integration plugin for RHFiles.
// Mirrors the Cordis `verso` plugin state so users can enable, pause, or disable
// all Verso UI affordances (toolbar chip, status button, context submenu, Open With)
// live without restarting RHFiles.
var versoPlugin = (() => {
  'use strict';

  const PLUGIN_ID = 'verso';
  let enabled = typeof IS_MAC === 'undefined' ? true : !IS_MAC;
  let initialized = false;

  function isEnabled() {
    if (typeof IS_MAC !== 'undefined' && IS_MAC) return false;
    return enabled === true;
  }

  function applyState(nextEnabled) {
    const normalized = Boolean(nextEnabled) && !(typeof IS_MAC !== 'undefined' && IS_MAC);
    if (enabled === normalized && initialized) return;
    enabled = normalized;
    if (typeof updateVersoToolbarAndStatusUI === 'function') {
      updateVersoToolbarAndStatusUI(typeof G !== 'undefined' ? G.vcsWorkspaceInfo : null);
    }
    if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('rhfiles-plugin-state', {
        detail: { id: PLUGIN_ID, enabled },
      }));
    }
  }

  async function syncFromCatalog() {
    if (typeof IS_MAC !== 'undefined' && IS_MAC) {
      applyState(false);
      return false;
    }
    if (typeof call !== 'function') return isEnabled();
    try {
      const plugins = await call('plugin_catalog', {});
      const entry = Array.isArray(plugins)
        ? plugins.find(p => p && p.id === PLUGIN_ID && p.scope === 'app')
        : null;
      if (entry) applyState(entry.state === 'active');
    } catch {}
    return isEnabled();
  }

  async function setEnabled(nextEnabled) {
    if (typeof call !== 'function') {
      applyState(nextEnabled);
      return { id: PLUGIN_ID, state: isEnabled() ? 'active' : 'disabled', toggleable: true };
    }
    const info = await call('set_plugin_enabled', { id: PLUGIN_ID, enabled: !!nextEnabled });
    applyState(info?.state === 'active');
    return info;
  }

  function buildContextMenuItem(targetPath, { blank = false } = {}) {
    const zh = typeof _lang !== 'undefined' && String(_lang).startsWith('zh');
    const inRepo = Boolean(typeof G !== 'undefined' && G.vcsWorkspaceInfo?.kind);
    return {
      label: 'Verso',
      icon: 'git-bash',
      hidden: !isEnabled() || !inRepo,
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

  function buildOpenWithItems(targetPath) {
    if (!isEnabled()) return [];
    return [
      { label: 'Verso', icon: 'git-bash', action: () => openWithProgramFromMenu(targetPath, 'verso', 'Verso') },
      { label: 'Verso Diff', icon: 'code', action: () => openWithProgramFromMenu(targetPath, 'verso_changes', 'Verso') },
      { label: 'Verso History', icon: 'calendar', action: () => openWithProgramFromMenu(targetPath, 'verso_history', 'Verso') },
    ];
  }

  function init() {
    if (initialized) return;
    initialized = true;
    const tauriListen = typeof window !== 'undefined'
      ? (window.__TAURI_INTERNALS__?.event?.listen || window.__TAURI__?.event?.listen)
      : null;
    if (typeof tauriListen === 'function') {
      tauriListen('plugin-state-changed', event => {
        const payload = event?.payload;
        if (payload && payload.id === PLUGIN_ID) {
          applyState(payload.state === 'active');
        }
      });
    }
    void syncFromCatalog();
  }

  if (typeof document !== 'undefined' && document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else if (typeof window !== 'undefined') {
    init();
  }

  return Object.freeze({
    id: PLUGIN_ID,
    isEnabled,
    applyState,
    syncFromCatalog,
    setEnabled,
    buildContextMenuItem,
    buildOpenWithItems,
    init,
  });
})();
