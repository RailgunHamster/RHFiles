// The settings page and the command line both read plugins.list.
const pluginSettings = (() => {
  const requests = new WeakMap();
  let visiblePanel;
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && visiblePanel?.root.isConnected && visiblePanel.root.getClientRects().length)
      show(visiblePanel.root, visiblePanel.language);
  });
  const labels = {
    zh: {
      loading: '正在读取插件状态…', failed: '读取插件状态失败', loaded: '已加载', bundled:'内置版本', updated:'已热更',
      inactive: '未加载', empty: '无', disabled: '已暂停', unsupported: '当前平台不支持',
      enable: '启用', pause: '暂停', toggling: '切换中…', toggleFailed: '切换插件状态失败',
      pending: '等待服务注册', activity: '首次使用此界面时加载', dependency: '等待依赖',
      failure: '加载失败', unknown: '无法读取状态', app: '应用服务', native: '原生接口', window: '当前窗口',
      components: '可独立更新的组件', runtime:'已安装的工具组件', 'managed-components':'已安装的 Android 插件更新', 'android-managed':'Android 插件运行状态', 'native-components':'已更新的原生插件', 'android-main': 'Android 系统功能', 'android-reader': '电子书阅读窗口', 'android-rhvideo': 'RHVideo 窗口',
    },
    en: {
      loading: 'Reading plugin status…', failed: 'Could not read plugin status', loaded: 'Loaded', bundled:'Bundled', updated:'Updated',
      inactive: 'Not loaded', empty: 'None', disabled: 'Paused', unsupported: 'Unavailable on this platform',
      enable: 'Enable', pause: 'Pause', toggling: 'Updating…', toggleFailed: 'Failed to change plugin state',
      pending: 'Waiting for registration', activity: 'Loads on first use', dependency: 'Waiting for',
      failure: 'Failed to load', unknown: 'Status unavailable', app: 'Application services', native: 'Native interfaces', window: 'Current window',
      components: 'Independently updatable components', runtime:'Installed tool components', 'managed-components':'Installed Android plugin updates', 'android-managed':'Android plugin runtime', 'native-components':'Updated native plugins', 'android-main': 'Android services', 'android-reader': 'E-book reader window', 'android-rhvideo': 'RHVideo window',
    },
  };
  function element(tag, text) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function reason(plugin, words) {
    if (plugin.state === 'pending' && plugin.detail.length)
      return words.dependency + ' · ' + plugin.detail.join(', ');
    if (plugin.state === 'pending' && ['android-reader', 'android-rhvideo', 'native'].includes(plugin.scope))
      return words.activity;
    if (plugin.state === 'failed' || plugin.state === 'unknown')
      return [plugin.state === 'failed' ? words.failure : words.unknown, ...plugin.detail].join(' · ');
    return words[plugin.state] || plugin.state;
  }
  function bindToggle(button, plugin, words) {
    const handler = async () => {
      if (button.disabled) return;
      const nextEnabled = plugin.state !== 'active';
      button.disabled = true;
      button.textContent = words.toggling;
      try {
        await RHFilesAPI.invoke('plugins.setEnabled', { id: plugin.id, enabled: nextEnabled });
        if (visiblePanel?.root.isConnected) await show(visiblePanel.root, visiblePanel.language);
      } catch (error) {
        button.disabled = false;
        button.textContent = plugin.state === 'active' ? words.pause : words.enable;
        if (typeof showNotice === 'function') showNotice(words.toggleFailed + ' · ' + String(error.message || error));
      }
    };
    RHFilesUI.listen(button, 'click', handler, undefined, 'plugin.toggle.' + plugin.id);
  }
  function group(title, plugins, words) {
    const section = element('section');
    section.className = 'plugin-group';
    section.append(element('h3', title + ' (' + plugins.length + ')'));
    if (!plugins.length) section.append(element('p', words.empty));
    const scopes = new Map();
    for (const plugin of plugins) {
      if (!scopes.has(plugin.scope)) scopes.set(plugin.scope, []);
      scopes.get(plugin.scope).push(plugin);
    }
    for (const [scope, entries] of scopes) {
      section.append(element('h4', words[scope] || scope));
      const list = element('ul');
      for (const plugin of entries.sort((a, b) => a.id.localeCompare(b.id))) {
        const row = element('li');
        row.dataset.plugin = plugin.id;
        row.dataset.state = plugin.state;
        const head = element('div');
        head.className = 'plugin-row-head';
        head.append(element('span', plugin.id));
        if (plugin.toggleable && plugin.state !== 'unsupported') {
          const btn = element('button', plugin.state === 'active' ? words.pause : words.enable);
          btn.type = 'button';
          btn.className = 'plugin-toggle-btn' + (plugin.state === 'active' ? ' is-active' : '');
          btn.dataset.pluginToggle = plugin.id;
          btn.setAttribute('aria-pressed', String(plugin.state === 'active'));
          bindToggle(btn, plugin, words);
          head.append(btn);
        }
        row.append(head);
        if (plugin.state !== 'active') row.append(element('small', reason(plugin, words)));
        if (plugin.origin === 'bundled') row.append(element('small', words.bundled));
        if (plugin.origin === 'update') {
          const digest = plugin.package?.digest;
          row.append(element('small', digest ? words.updated + ' · ' + digest.slice(0, 8) : words.updated));
        }
        list.append(row);
      }
      section.append(list);
    }
    return section;
  }
  async function show(root, language) {
    if (!root) return;
    visiblePanel = {root, language};
    const words = labels[language] || labels.en;
    const request = {};
    requests.set(root, request);
    root.setAttribute('aria-busy', 'true');
    root.textContent = words.loading;
    try {
      const plugins = await RHFilesAPI.invoke('plugins.list');
      if (requests.get(root) !== request) return;
      const unknown = plugins.filter(p => p.state === 'unknown');
      const sections = [];
      if (unknown.length) sections.push(group(words.unknown, unknown, words));
      sections.push(group(words.inactive, plugins.filter(p => p.state !== 'active' && p.state !== 'unknown'), words));
      sections.push(group(words.loaded, plugins.filter(p => p.state === 'active'), words));
      root.replaceChildren(...sections);
    } catch (error) {
      if (requests.get(root) === request) root.textContent = words.failed + ' · ' + String(error.message || error);
    } finally {
      if (requests.get(root) === request) root.setAttribute('aria-busy', 'false');
    }
  }
  return {show};
})();
