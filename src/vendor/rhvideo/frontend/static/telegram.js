/* Telegram media downloader UI module for RHVideo */
(() => {
    'use strict';

    let config = null;
    let visible = false;
    let initialized = false;
    let generation = 0;

    // UI state
    let subView = 'browse'; // browse | tasks | files | settings
    let authStatus = null;
    let settingsData = null;
    let watchFolders = [];
    let matchedWatchFolder = null;

    // Request cancellation & stale-response tickets
    let browseTicket = 0;
    let browseAbort = null;
    let fmTicket = 0;
    let fmAbort = null;

    // Dialogs & Browser state
    let dialogs = [];
    let dialogsLoaded = false;
    let dialogsLoading = false;
    let activeChannel = null; // {id, channel_key, title, username, is_forum, topic_id}
    let forumTopics = [];
    let mediaCategory = 'all';
    let mediaStatus = 'all';
    let mediaSort = 'msg_desc';
    let mediaSearch = '';
    let mediaDateFrom = '';
    let mediaDateTo = '';
    let mediaPage = 1;
    let mediaPages = 1;
    let mediaTotal = 0;
    let mediaCounts = {};
    let mediaItems = [];
    let mediaViewMode = 'grid'; // grid | list
    const selectedMsgIds = new Set();

    // Tasks polling state
    let tasksData = { tasks: [], history: [], flood_gate: { state: 'CLOSED', remaining_seconds: 0 } };
    let tasksPollTimer = null;

    // File manager state
    let fmChannel = 'all';
    let fmCategory = 'all';
    let fmStatus = 'all';
    let fmFavorite = 'all';
    let fmSort = 'downloaded_desc';
    let fmSearch = '';
    let fmPage = 1;
    let fmPages = 1;
    let fmTotal = 0;
    let fmTotalSize = 0;
    let fmFavoriteCount = 0;
    let fmItems = [];
    let fmView = null;
    let fmChannels = [];
    const fmSelected = new Set(); // "channel_id:msg_id"
    const fmFavMap = new Map(); // "channel_id:msg_id" -> boolean
    const fmFavPending = new Set();

    // Lazy thumbnail loader (authenticated fetch + bounded concurrency + AbortController + LRU cache)
    const thumbCache = new Map();
    const thumbQueue = [];
    let thumbRunning = 0;
    let thumbAbort = null;
    const thumbObserver = new IntersectionObserver(
        entries => {
            for (const entry of entries) {
                if (entry.isIntersecting) {
                    thumbObserver.unobserve(entry.target);
                    thumbQueue.push(entry.target);
                }
            }
            pumpThumbs();
        },
        { rootMargin: '140px' }
    );

    const $ = id => document.getElementById(id);
    const TG_MEDIA_SORT_KEY = 'rhvideo_tg_media_sort';
    const TG_FILE_SORT_KEY = 'rhvideo_tg_file_sort';
    function preferenceStorage() {
        return window.RHVideoHost?.storage || localStorage;
    }
    function loadSortPreference(selectId, key) {
        const select = $(selectId);
        if (!select) return;
        try {
            const saved = preferenceStorage().getItem(key);
            if (saved && Array.from(select.options).some(option => option.value === saved)) {
                select.value = saved;
            }
        } catch (_) {}
    }
    function bindSortPreference(selectId, key) {
        const select = $(selectId);
        if (!select) return;
        select.addEventListener('change', () => {
            try { preferenceStorage().setItem(key, select.value); } catch (_) {}
        });
    }
    const esc = val =>
        String(val ?? '').replace(/[&<>"']/g, c => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;',
        }[c]));

    function formatBytes(n) {
        let v = Number(n || 0);
        if (!Number.isFinite(v) || v <= 0) return '0 B';
        const units = ['B', 'KB', 'MB', 'GB', 'TB'];
        let i = 0;
        while (v >= 1024 && i < units.length - 1) {
            v /= 1024;
            i++;
        }
        return (i ? v.toFixed(1) : Math.round(v)) + ' ' + units[i];
    }

    function notify(msg, type = 'info') {
        if (typeof config?.notify === 'function') config.notify(msg, type);
    }

    async function api(path, method = 'GET', body = undefined, signal = undefined) {
        const token = config?.getToken?.();
        const opts = {
            method,
            headers: {
                Authorization: 'Bearer ' + token,
                ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            },
            cache: 'no-store',
            signal,
        };
        if (body !== undefined) opts.body = JSON.stringify(body);
        const res = await fetch(config.base + '/telegram' + path, opts);
        let data = {};
        try {
            data = await res.json();
        } catch (_) {}
        if (!res.ok) {
            const detail = typeof data.detail === 'string' ? data.detail : `请求失败 (HTTP ${res.status})`;
            throw new Error(detail);
        }
        return data;
    }

    // ------------------------------------------------------------------
    // Thumbnails
    // ------------------------------------------------------------------
    function cancelThumbs() {
        thumbObserver.disconnect();
        thumbQueue.length = 0;
        thumbAbort?.abort();
        thumbAbort = null;
    }

    function observeThumbs() {
        cancelThumbs();
        thumbAbort = new AbortController();
        const container = $('tg-media-grid');
        if (!container) return;
        container.querySelectorAll('img[data-tg-thumb]').forEach(img => {
            const url = img.dataset.tgThumb;
            const cached = thumbCache.get(url);
            if (cached) {
                img.src = cached;
                img.classList.remove('hidden');
                img.nextElementSibling?.classList.add('hidden');
            } else {
                thumbObserver.observe(img);
            }
        });
    }

    function pumpThumbs() {
        while (thumbRunning < 2 && thumbQueue.length) {
            const img = thumbQueue.shift();
            if (!img.isConnected || !visible) continue;
            const url = img.dataset.tgThumb;
            if (!url) continue;
            if (thumbCache.has(url)) {
                img.src = thumbCache.get(url);
                img.classList.remove('hidden');
                img.nextElementSibling?.classList.add('hidden');
                continue;
            }
            const token = config?.getToken?.();
            const ticket = generation;
            const signal = thumbAbort?.signal;
            if (signal?.aborted) break;
            thumbRunning++;
            fetch(url, { headers: { Authorization: 'Bearer ' + token }, signal })
                .then(res => (res.status === 200 ? res.blob() : null))
                .then(blob => {
                    if (!blob || !blob.size || ticket !== generation || !visible || signal?.aborted) return;
                    const objUrl = thumbCache.get(url) || URL.createObjectURL(blob);
                    thumbCache.set(url, objUrl);
                    while (thumbCache.size > 240) {
                        const [k, v] = thumbCache.entries().next().value;
                        URL.revokeObjectURL(v);
                        thumbCache.delete(k);
                    }
                    if (img.isConnected) {
                        img.src = objUrl;
                        img.classList.remove('hidden');
                        img.nextElementSibling?.classList.add('hidden');
                    }
                })
                .catch(() => {})
                .finally(() => {
                    thumbRunning--;
                    pumpThumbs();
                });
        }
    }

    // ------------------------------------------------------------------
    // Auth & Status
    // ------------------------------------------------------------------
    async function refreshStatus(loadInitial = false) {
        try {
            authStatus = await api('/status');
            renderHeaderStatus();
            renderAuthOrWorkspace();
            if (loadInitial && authStatus.state === 'authorized') {
                if (!dialogsLoaded) void loadDialogs();
                void pollTasks();
            }
        } catch (err) {
            notify('读取 Telegram 状态失败：' + err.message, 'error');
        }
    }

    function renderHeaderStatus() {
        const pill = $('tg-status-pill');
        const logoutBtn = $('tg-logout-btn');
        const reconnectBtn = $('tg-reconnect-btn');
        const floodPill = $('tg-flood-pill');
        if (!pill || !authStatus) return;

        pill.classList.remove('is-ok', 'is-warn', 'is-err');
        const st = authStatus.state;
        if (st === 'authorized') {
            pill.classList.add('is-ok');
            const u = authStatus.user || {};
            const label = u.username ? `@${u.username}` : [u.first_name, u.last_name].filter(Boolean).join(' ') || u.phone || '已登录';
            pill.innerHTML = `<span class="tg-dot"></span><span>已登录 · ${esc(label)}</span>`;
            logoutBtn?.classList.remove('hidden');
            reconnectBtn?.classList.add('hidden');
        } else if (st === 'connecting') {
            pill.classList.add('is-warn');
            pill.innerHTML = `<span class="tg-dot"></span><span>正在连接 Telegram…</span>`;
            logoutBtn?.classList.add('hidden');
            reconnectBtn?.classList.add('hidden');
        } else if (st === 'error') {
            pill.classList.add('is-err');
            pill.innerHTML = `<span class="tg-dot"></span><span>连接异常</span>`;
            logoutBtn?.classList.add('hidden');
            reconnectBtn?.classList.remove('hidden');
        } else {
            pill.innerHTML = `<span class="tg-dot"></span><span>未登录</span>`;
            logoutBtn?.classList.add('hidden');
            reconnectBtn?.classList.toggle('hidden', !authStatus.has_session);
        }

        const fg = authStatus.flood_gate || tasksData.flood_gate;
        if (floodPill) {
            if (fg && fg.state === 'OPEN' && fg.remaining_seconds > 0) {
                floodPill.classList.remove('hidden');
                floodPill.textContent = `限流保护暂停中 · 约 ${Math.ceil(fg.remaining_seconds)}s`;
            } else if (fg && fg.state === 'HALF_OPEN') {
                floodPill.classList.remove('hidden');
                floodPill.textContent = '限流冷却恢复中…';
            } else {
                floodPill.classList.add('hidden');
            }
        }
    }

    function renderAuthOrWorkspace() {
        const authPanel = $('tg-auth-panel');
        const workPanel = $('tg-workspace');
        if (!authPanel || !workPanel || !authStatus) return;

        const isAuthorized = authStatus.state === 'authorized';
        // Allow user to open settings even when not logged in (for pre-login proxy setup!)
        const showAuth = !isAuthorized && subView !== 'settings';
        authPanel.classList.toggle('hidden', !showAuth);
        workPanel.classList.toggle('hidden', showAuth);
        $('tg-settings-back-login-btn')?.classList.toggle('hidden', isAuthorized);

        if (showAuth) {
            const errBox = $('tg-auth-error');
            if (errBox) {
                errBox.textContent = authStatus.error || '';
                errBox.classList.toggle('hidden', !authStatus.error);
            }
            const stepPhone = $('tg-auth-step-phone');
            const stepCode = $('tg-auth-step-code');
            const stepPwd = $('tg-auth-step-password');
            stepPhone?.classList.toggle('hidden', authStatus.state === 'code_needed' || authStatus.state === 'password_needed');
            stepCode?.classList.toggle('hidden', authStatus.state !== 'code_needed');
            stepPwd?.classList.toggle('hidden', authStatus.state !== 'password_needed');

            const apiIdEl = $('tg-login-api-id');
            if (apiIdEl && !apiIdEl.value && authStatus.api_id) {
                apiIdEl.value = authStatus.api_id;
            }
            const hashHint = $('tg-login-hash-hint');
            if (hashHint) {
                hashHint.textContent = authStatus.has_api_hash ? '已保存 API Hash，留空则沿用已保存值' : '从 my.telegram.org 获取';
            }
            const connectBtn = $('tg-login-reuse-btn');
            if (connectBtn) {
                connectBtn.classList.toggle('hidden', !authStatus.has_session);
            }
        } else {
            ['browse', 'tasks', 'files', 'settings'].forEach(v => {
                $(`tg-pane-${v}`)?.classList.toggle('hidden', subView !== v);
            });
        }
        document.querySelectorAll('[data-tg-subview]').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.tgSubview === subView);
        });
    }

    async function doConnectExisting() {
        const btn = $('tg-login-reuse-btn');
        if (btn) btn.disabled = true;
        try {
            authStatus = await api('/auth/connect', 'POST');
            renderHeaderStatus();
            renderAuthOrWorkspace();
            if (authStatus.state === 'authorized') {
                notify('Telegram 连接成功', 'success');
                void loadDialogs();
                void pollTasks();
            } else if (authStatus.error) {
                notify('连接失败：' + authStatus.error, 'error');
            }
        } catch (err) {
            notify('连接失败：' + err.message, 'error');
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    async function doSendCode() {
        const apiId = $('tg-login-api-id')?.value.trim() || '';
        const apiHash = $('tg-login-api-hash')?.value.trim() || '';
        const phone = $('tg-login-phone')?.value.trim() || '';
        const btn = $('tg-send-code-btn');
        if (btn) btn.disabled = true;
        try {
            authStatus = await api('/auth/send-code', 'POST', { api_id: apiId, api_hash: apiHash, phone });
            renderHeaderStatus();
            renderAuthOrWorkspace();
            if (authStatus.state === 'authorized') {
                notify('Telegram 登录成功', 'success');
                void loadDialogs();
            } else {
                notify('验证码已发送，请查收 Telegram 消息或短信', 'success');
            }
        } catch (err) {
            if (authStatus) authStatus.error = err.message;
            renderAuthOrWorkspace();
            notify(err.message, 'error');
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    async function doVerifyCode() {
        const code = $('tg-login-code')?.value.trim() || '';
        const btn = $('tg-verify-code-btn');
        if (btn) btn.disabled = true;
        try {
            authStatus = await api('/auth/verify-code', 'POST', { code });
            renderHeaderStatus();
            renderAuthOrWorkspace();
            if (authStatus.state === 'authorized') {
                notify('Telegram 登录成功', 'success');
                void loadDialogs();
            } else if (authStatus.state === 'password_needed') {
                notify('该账号开启了两步验证，请输入密码', 'info');
            }
        } catch (err) {
            if (authStatus) authStatus.error = err.message;
            renderAuthOrWorkspace();
            notify(err.message, 'error');
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    async function doVerifyPassword() {
        const password = $('tg-login-password')?.value || '';
        const btn = $('tg-verify-pwd-btn');
        if (btn) btn.disabled = true;
        try {
            authStatus = await api('/auth/verify-password', 'POST', { password });
            renderHeaderStatus();
            renderAuthOrWorkspace();
            if (authStatus.state === 'authorized') {
                notify('Telegram 登录成功', 'success');
                void loadDialogs();
            }
        } catch (err) {
            if (authStatus) authStatus.error = err.message;
            renderAuthOrWorkspace();
            notify(err.message, 'error');
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    async function doLogout() {
        if (!confirm('确定退出当前 Telegram 账号吗？未完成的下载任务将暂停。')) return;
        try {
            authStatus = await api('/auth/logout', 'POST');
            dialogs = [];
            dialogsLoaded = false;
            activeChannel = null;
            renderHeaderStatus();
            renderAuthOrWorkspace();
            notify('已退出 Telegram 账号', 'info');
        } catch (err) {
            notify('退出失败：' + err.message, 'error');
        }
    }

    // ------------------------------------------------------------------
    // Sub-view Navigation
    // ------------------------------------------------------------------
    function setSubView(view) {
        if (view !== 'browse') cancelThumbs();
        subView = view;
        renderAuthOrWorkspace();
        if (view === 'tasks') {
            void pollTasks();
        } else if (view === 'files') {
            void loadFileManager();
        } else if (view === 'settings') {
            void loadSettings();
        } else if (view === 'browse') {
            if (authStatus?.state === 'authorized' && !dialogsLoaded) void loadDialogs();
            else if (activeChannel && mediaItems.length) observeThumbs();
        }
    }

    // ------------------------------------------------------------------
    // Dialogs & Media Browser
    // ------------------------------------------------------------------
    async function loadDialogs(forceRefresh = false) {
        if (dialogsLoading) return;
        dialogsLoading = true;
        const listEl = $('tg-dialogs-list');
        if (listEl && !dialogs.length) {
            listEl.innerHTML = '<div class="tg-empty-box">正在加载对话列表…</div>';
        }
        try {
            const search = $('tg-dialog-search')?.value.trim() || '';
            const includeArchived = Boolean($('tg-dialog-archived')?.checked);
            const params = new URLSearchParams({
                limit: '250',
                include_archived: String(includeArchived),
                force_refresh: String(forceRefresh),
            });
            if (search) params.set('search', search);
            const data = await api('/dialogs?' + params.toString());
            dialogs = data.items || [];
            dialogsLoaded = true;
            renderDialogs();
        } catch (err) {
            if (listEl) listEl.innerHTML = `<div class="tg-empty-box">加载失败：${esc(err.message)}</div>`;
        } finally {
            dialogsLoading = false;
        }
    }

    function renderDialogs() {
        const listEl = $('tg-dialogs-list');
        if (!listEl) return;
        const q = ($('tg-dialog-search')?.value || '').trim().toLowerCase();
        const filtered = q
            ? dialogs.filter(d =>
                  (d.title || '').toLowerCase().includes(q) ||
                  (d.username || '').toLowerCase().includes(q) ||
                  (d.channel_key || '').toLowerCase().includes(q)
              )
            : dialogs;

        if (!filtered.length) {
            listEl.innerHTML = '<div class="tg-empty-box">没有匹配的频道或对话</div>';
            return;
        }
        const typeLabels = { channel: '频道', group: '群组', forum: '论坛', user: '私聊' };
        listEl.innerHTML = filtered
            .map(d => {
                const isActive = activeChannel && activeChannel.channel_key === d.channel_key;
                const tagCls = d.is_forum ? 'tg-type-tag is-forum' : 'tg-type-tag';
                return `<button type="button" class="tg-dialog-item${isActive ? ' active' : ''}" data-tg-dialog="${esc(d.id)}" data-tg-key="${esc(d.channel_key)}" data-tg-forum="${d.is_forum ? '1' : '0'}">
                    <div class="tg-dialog-row-top">
                        <span class="tg-dialog-name" title="${esc(d.title)}">${esc(d.title)}</span>
                        <span class="${tagCls}">${esc(typeLabels[d.type] || d.type)}</span>
                    </div>
                    <div class="tg-dialog-meta">
                        <span>${d.username ? '@' + esc(d.username) : esc(d.channel_key)}</span>
                        ${d.archived ? '<span>· 归档</span>' : ''}
                    </div>
                </button>`;
            })
            .join('');
    }

    function highlightActiveDialog(channelKey) {
        const listEl = $('tg-dialogs-list');
        if (!listEl) return;
        listEl.querySelectorAll('.tg-dialog-item.active').forEach(el => el.classList.remove('active'));
        if (!channelKey) return;
        listEl.querySelectorAll('.tg-dialog-item').forEach(el => {
            if (el.dataset.tgKey === String(channelKey)) el.classList.add('active');
        });
    }

    async function openChannel(channelInput, forceRefresh = false, topicId = null) {
        const input = String(channelInput || '').trim();
        if (!input) {
            notify('请输入频道用户名、链接或数字 ID', 'error');
            return;
        }
        cancelThumbs();
        const inputEl = $('tg-channel-input');
        if (inputEl) inputEl.value = input;

        const gridEl = $('tg-media-grid');
        if (gridEl) {
            gridEl.innerHTML = `<div class="tg-empty-box">${forceRefresh ? '正在拉取最新消息（首批 150 条）…' : '正在打开频道…'}</div>`;
        }
        const ticket = ++browseTicket;
        browseAbort?.abort();
        browseAbort = new AbortController();

        const scanBtn = $('tg-scan-btn');
        const refreshBtn = $('tg-refresh-channel-btn');
        if (scanBtn) scanBtn.disabled = true;
        if (refreshBtn) refreshBtn.disabled = true;

        try {
            const data = await api(
                '/channels/scan',
                'POST',
                {
                    channel_input: input,
                    topic_id: topicId,
                    force_refresh: forceRefresh,
                },
                browseAbort.signal
            );
            if (ticket !== browseTicket) return;
            activeChannel = data.channel;
            selectedMsgIds.clear();
            mediaCategory = 'all';
            mediaStatus = 'all';
            mediaPage = 1;
            mediaItems = data.items || [];
            mediaTotal = data.total || 0;
            mediaPages = data.pages || 1;
            mediaCounts = data.counts || {};
            highlightActiveDialog(activeChannel?.channel_key);
            renderChannelBanner();
            renderCategoryTabs();
            renderMediaGrid();
            if (activeChannel?.is_forum) {
                void loadForumTopics(activeChannel.id);
            } else {
                forumTopics = [];
                renderTopicSelect();
            }
            if (data.fetched_fresh) {
                notify(`已加载「${activeChannel.title}」，当前已缓存 ${mediaTotal} 条`, 'success');
            }
        } catch (err) {
            if (err.name === 'AbortError' || ticket !== browseTicket) return;
            if (gridEl) gridEl.innerHTML = `<div class="tg-empty-box">读取失败：${esc(err.message)}</div>`;
            notify('读取频道失败：' + err.message, 'error');
        } finally {
            if (ticket === browseTicket) {
                if (scanBtn) scanBtn.disabled = false;
                if (refreshBtn) refreshBtn.disabled = false;
            }
        }
    }

    async function loadMoreChannelHistory() {
        if (!activeChannel) return;
        const btn = $('tg-load-more-history-btn');
        if (btn) {
            btn.disabled = true;
            btn.textContent = '加载中…';
        }
        try {
            const data = await api('/channels/load-more', 'POST', {
                channel_input: activeChannel.id,
                batch_size: 300,
                topic_id: activeChannel.topic_id,
            });
            if (data.fetched_count > 0) {
                notify(`已向前加载 ${data.fetched_count} 条更早消息（共 ${data.total} 条）`, 'success');
                await loadChannelMediaPage(false);
            } else {
                notify('已经到达该频道最早的消息', 'info');
            }
        } catch (err) {
            notify('加载更早消息失败：' + err.message, 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = '加载更早 (+300)';
            }
        }
    }

    async function loadForumTopics(channelId) {
        try {
            const data = await api('/topics?channel=' + encodeURIComponent(channelId));
            forumTopics = data.items || [];
            renderTopicSelect();
        } catch (_) {
            forumTopics = [];
            renderTopicSelect();
        }
    }

    function renderTopicSelect() {
        const sel = $('tg-topic-select');
        if (!sel) return;
        if (!activeChannel?.is_forum || !forumTopics.length) {
            sel.classList.add('hidden');
            sel.innerHTML = '';
            return;
        }
        sel.classList.remove('hidden');
        const cur = activeChannel.topic_id != null ? String(activeChannel.topic_id) : '';
        sel.innerHTML =
            `<option value="">全部话题 (${forumTopics.length})</option>` +
            forumTopics
                .map(t => `<option value="${t.id}"${String(t.id) === cur ? ' selected' : ''}># ${esc(t.title)}</option>`)
                .join('');
    }

    async function loadChannelMediaPage(resetPage = false) {
        if (!activeChannel) return;
        if (resetPage) mediaPage = 1;
        mediaSearch = $('tg-media-search')?.value.trim() || '';
        mediaStatus = $('tg-media-status')?.value || 'all';
        mediaSort = $('tg-media-sort')?.value || 'msg_desc';
        mediaDateFrom = $('tg-media-date-from')?.value || '';
        mediaDateTo = $('tg-media-date-to')?.value || '';

        const params = new URLSearchParams({
            category: mediaCategory,
            status: mediaStatus,
            sort: mediaSort,
            page: String(mediaPage),
            page_size: '60',
        });
        if (mediaSearch) params.set('search', mediaSearch);
        if (mediaDateFrom) params.set('date_from', mediaDateFrom);
        if (mediaDateTo) params.set('date_to', mediaDateTo);
        if (activeChannel.topic_id != null) params.set('topic_id', String(activeChannel.topic_id));

        const ticket = ++browseTicket;
        browseAbort?.abort();
        browseAbort = new AbortController();
        cancelThumbs();

        try {
            const data = await api(
                `/channels/${encodeURIComponent(activeChannel.channel_key)}/media?` + params.toString(),
                'GET',
                undefined,
                browseAbort.signal
            );
            if (ticket !== browseTicket) return;
            mediaItems = data.items || [];
            mediaTotal = data.total || 0;
            mediaPages = data.pages || 1;
            mediaCounts = data.counts || {};
            renderCategoryTabs();
            renderMediaGrid();
        } catch (err) {
            if (err.name === 'AbortError' || ticket !== browseTicket) return;
            notify('筛选媒体失败：' + err.message, 'error');
        }
    }

    function renderChannelBanner() {
        const banner = $('tg-channel-banner');
        const controls = $('tg-browser-controls');
        const loadMoreBtn = $('tg-load-more-history-btn');
        if (!banner || !controls) return;
        if (!activeChannel) {
            banner.classList.add('hidden');
            controls.classList.add('hidden');
            loadMoreBtn?.classList.add('hidden');
            return;
        }
        banner.classList.remove('hidden');
        controls.classList.remove('hidden');
        loadMoreBtn?.classList.remove('hidden');
        $('tg-active-channel-title').textContent = activeChannel.title || activeChannel.channel_key;
        $('tg-active-channel-meta').textContent =
            (activeChannel.username ? `@${activeChannel.username} · ` : '') +
            `ID: ${activeChannel.channel_key}` +
            (activeChannel.topic_id != null ? ` · 话题 #${activeChannel.topic_id}` : '');
    }

    function renderCategoryTabs() {
        const wrap = $('tg-category-tabs');
        if (!wrap) return;
        const defs = [
            ['all', '全部'],
            ['media', '媒体'],
            ['photos', '图片'],
            ['videos', '视频'],
            ['files', '文件'],
            ['zips', '压缩包'],
            ['music', '音频'],
            ['voice', '语音'],
            ['gifs', 'GIF'],
            ['links', '链接'],
            ['chat', '文字'],
        ];
        wrap.innerHTML = defs
            .map(([key, label]) => {
                const count = mediaCounts[key];
                const badge = typeof count === 'number' ? `<small>${count}</small>` : '';
                return `<button type="button" class="tg-cat-chip${mediaCategory === key ? ' active' : ''}" data-tg-cat="${key}">${label}${badge}</button>`;
            })
            .join('');
    }

    function typeEmoji(item) {
        const mt = (item.media_type || '').toLowerCase();
        const mime = (item.mime_type || '').toLowerCase();
        if (mt === 'photos' || mime.startsWith('image/')) return '🖼️';
        if (mt === 'videos' || mime.startsWith('video/')) return '🎬';
        if (mt === 'zips') return '📦';
        if (mt === 'music' || mime.startsWith('audio/')) return '🎵';
        if (mt === 'voice') return '🎤';
        if (mt === 'gifs') return '🎞️';
        if (mt === 'links') return '🔗';
        if (mt === 'chat') return '💬';
        return '📄';
    }

    function renderMediaGrid() {
        const grid = $('tg-media-grid');
        if (!grid) return;
        grid.classList.toggle('is-list', mediaViewMode === 'list');
        updateSelectionBar();

        if (!activeChannel) {
            grid.innerHTML = '<div class="tg-empty-box">从左侧选择一个频道/群组，或在上方输入频道链接/用户名开始浏览媒体</div>';
            $('tg-media-paginator')?.classList.add('hidden');
            return;
        }

        if (!mediaItems.length) {
            grid.innerHTML = '<div class="tg-empty-box">当前筛选条件下没有媒体记录。可点击「强制刷新」从 Telegram 拉取最新消息。</div>';
            $('tg-media-paginator')?.classList.add('hidden');
            return;
        }

        const cKey = activeChannel.channel_key;
        grid.innerHTML = mediaItems
            .map(item => {
                const sel = selectedMsgIds.has(item.msg_id);
                const thumbUrl = item.has_thumb
                    ? `${config.base}/telegram/channels/${encodeURIComponent(cKey)}/messages/${item.msg_id}/thumbnail`
                    : '';
                const dateStr = (item.date || '').slice(0, 16).replace('T', ' ');
                return `<article class="tg-media-card${sel ? ' is-selected' : ''}" data-tg-msg="${item.msg_id}">
                    <input type="checkbox" class="tg-media-check" data-tg-check="${item.msg_id}" ${sel ? 'checked' : ''} aria-label="选择 ${esc(item.title)}">
                    <div class="tg-media-thumb">
                        ${thumbUrl ? `<img class="hidden" data-tg-thumb="${esc(thumbUrl)}" alt="" loading="lazy" decoding="async">` : ''}
                        <span class="tg-media-thumb-fallback">${typeEmoji(item)}</span>
                        <div class="tg-media-badges">
                            ${item.completed ? '<span class="tg-type-tag is-done">已下载</span>' : ''}
                            <span class="tg-type-tag">${esc(item.media_type || 'Media')}</span>
                        </div>
                    </div>
                    <div class="tg-media-body">
                        <div class="tg-media-title" title="${esc(item.title)}">${esc(item.title || 'Msg #' + item.msg_id)}</div>
                        ${item.caption ? `<div class="tg-media-caption" title="${esc(item.caption)}">${esc(item.caption)}</div>` : ''}
                        <div class="tg-media-meta">
                            <span>${formatBytes(item.size)} · ${esc(dateStr || '#' + item.msg_id)}</span>
                            <button type="button" class="btn btn-secondary tg-media-quick-dl" data-tg-quick-dl="${item.msg_id}">下载</button>
                        </div>
                    </div>
                </article>`;
            })
            .join('');

        $('tg-media-paginator')?.classList.remove('hidden');
        $('tg-media-page-info').textContent = `第 ${mediaPage} / ${mediaPages} 页（共 ${mediaTotal} 条）`;
        $('tg-media-prev').disabled = mediaPage <= 1;
        $('tg-media-next').disabled = mediaPage >= mediaPages;
        const jumpEl = $('tg-media-page-jump');
        if (jumpEl) {
            jumpEl.max = String(mediaPages);
            jumpEl.value = String(mediaPage);
        }

        observeThumbs();
    }

    function updateSelectionBar() {
        const bar = $('tg-selection-bar');
        const countEl = $('tg-selected-count');
        const dlSelBtn = $('tg-dl-selected-btn');
        if (!bar) return;
        bar.classList.toggle('hidden', !activeChannel);
        if (countEl) countEl.textContent = `已选 ${selectedMsgIds.size} 项 · 当前筛选共 ${mediaTotal} 条`;
        if (dlSelBtn) dlSelBtn.disabled = selectedMsgIds.size === 0;
    }

    async function startSelectedDownload(msgIds = null) {
        if (!activeChannel) return;
        const ids = msgIds || Array.from(selectedMsgIds);
        if (!ids.length) {
            notify('请先勾选要下载的条目', 'error');
            return;
        }
        try {
            await api('/downloads/start', 'POST', {
                channel_input: activeChannel.id,
                media_id: 6,
                selected_message_ids: ids,
                topic_id: activeChannel.topic_id,
            });
            notify(`已加入下载队列（${ids.length} 项）`, 'success');
            if (!msgIds) {
                selectedMsgIds.clear();
                renderMediaGrid();
            }
            void pollTasks();
        } catch (err) {
            notify('启动下载失败：' + err.message, 'error');
        }
    }

    async function startFilteredDownload() {
        if (!activeChannel) return;
        if (!confirm(`确定下载当前筛选条件下的未下载条目吗？（支持后台断点续传与防限流）`)) return;
        try {
            await api('/downloads/start', 'POST', {
                channel_input: activeChannel.id,
                media_id: 6,
                select_filtered: true,
                category: mediaCategory,
                search: mediaSearch,
                status: mediaStatus === 'downloaded' ? 'all' : 'pending',
                date_from: mediaDateFrom,
                date_to: mediaDateTo,
                topic_id: activeChannel.topic_id,
            });
            notify('已启动筛选结果批量下载', 'success');
            setSubView('tasks');
        } catch (err) {
            notify('启动失败：' + err.message, 'error');
        }
    }

    async function startBulkCategoryDownload() {
        if (!activeChannel) return;
        const mediaId = parseInt($('tg-bulk-type-select')?.value || '6', 10);
        const label = $('tg-bulk-type-select')?.selectedOptions?.[0]?.textContent || '全部媒体';
        if (!confirm(`确定整频道批量下载「${activeChannel.title}」的【${label}】吗？已下载的文件会自动跳过。`)) return;
        try {
            await api('/downloads/start', 'POST', {
                channel_input: activeChannel.id,
                media_id: mediaId,
                topic_id: activeChannel.topic_id,
            });
            notify(`已启动整频道下载（${label}）`, 'success');
            setSubView('tasks');
        } catch (err) {
            notify('启动批量下载失败：' + err.message, 'error');
        }
    }

    // ------------------------------------------------------------------
    // Tasks Queue & Polling
    // ------------------------------------------------------------------
    async function pollTasks() {
        if (!visible) return;
        try {
            tasksData = await api('/tasks');
            renderTasksBadge();
            renderHeaderStatus();
            if (subView === 'tasks') renderTasksView();
        } catch (_) {}
        scheduleTasksPoll();
    }

    function syncMediaSelectionDOM() {
        const grid = $('tg-media-grid');
        if (grid) {
            grid.querySelectorAll('.tg-media-card[data-tg-msg]').forEach(card => {
                const id = parseInt(card.dataset.tgMsg, 10);
                const isSel = selectedMsgIds.has(id);
                card.classList.toggle('is-selected', isSel);
                const cb = card.querySelector('.tg-media-check');
                if (cb) cb.checked = isSel;
            });
        }
        updateSelectionBar();
    }

    function updateFmStats() {
        const stats = $('tg-fm-stats');
        if (stats) stats.textContent = `共 ${fmTotal} 个文件 · 合计 ${formatBytes(fmTotalSize)} · 已收藏 ${fmFavoriteCount} 项 · 已选 ${fmSelected.size} 项`;
        const moveBtn = $('tg-fm-move-favs-btn');
        if (moveBtn) {
            moveBtn.textContent = fmFavoriteCount > 0 ? `📦 移动已收藏 (${fmFavoriteCount})` : '📦 移动已收藏';
        }
    }

    function syncFmSelectionDOM() {
        const grid = $('tg-fm-grid');
        if (grid) {
            grid.querySelectorAll('.video-card[data-tg-fm-card]').forEach(card => {
                const key = card.dataset.tgFmCard;
                const checked = fmSelected.has(key);
                card.classList.toggle('is-selected', checked);
                const cb = card.querySelector('input[data-tg-fm-check]');
                if (cb) cb.checked = checked;
            });
        }
        updateFmStats();
    }

    async function pauseDownloads(taskId, afterCurrent = false) {
        const path = taskId ? `/tasks/${encodeURIComponent(taskId)}/pause` : '/tasks/pause-all';
        const result = await api(path + (afterCurrent ? '?after_current=true' : ''), 'POST');
        notify(afterCurrent ? '已停止领取新文件，正在下载的文件完成后暂停' : '已暂停下载', 'info');
        await pollTasks();
        return result;
    }

    function scheduleTasksPoll() {
        clearTimeout(tasksPollTimer);
        if (!visible) return;
        const hasRunning = (tasksData.tasks || []).some(t => t.status === 'pausing' || (!t.paused && t.status !== 'error' && t.status !== 'partial_failed'));
        // Avoid idle background HTTP polling while user is browsing channels
        if (!hasRunning && subView !== 'tasks') return;
        const delay = hasRunning ? 1500 : 5000;
        tasksPollTimer = setTimeout(() => void pollTasks(), delay);
    }

    function renderTasksBadge() {
        const badge = $('tg-tasks-badge');
        if (!badge) return;
        const count = (tasksData.tasks || []).length;
        badge.textContent = String(count);
        badge.classList.toggle('is-empty', count === 0);
    }

    function renderTasksView() {
        const activeWrap = $('tg-active-tasks');
        const histWrap = $('tg-history-tasks');
        if (!activeWrap || !histWrap) return;

        const tasks = tasksData.tasks || [];
        const statusMap = {
            queued: '等待自动继续',
            starting: '准备中',
            fetching: '获取消息列表',
            downloading: '下载中',
            pausing: '当前文件完成后暂停',
            paused: '已暂停',
            partial_failed: '部分失败',
            error: '出错',
        };

        if (!tasks.length) {
            activeWrap.innerHTML = '<div class="tg-empty-box">当前没有进行中或暂停的下载任务。可在「浏览与下载」页勾选媒体加入队列。</div>';
        } else {
            activeWrap.innerHTML = tasks
                .map(t => {
                    const total = Number(t.total_items || 0);
                    const done = Number(t.completed_items || 0);
                    const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
                    const activeFiles = t.active_files || [];
                    return `<article class="tg-task-card">
                        <div class="tg-task-head">
                            <div class="tg-task-title">
                                <strong>${esc(t.title || t.channel_input)}</strong>
                                <small>保存目录：${esc(t.folder_name || t.download_path || '-')} · 并发 ${t.download_limit || 1}${t.max_speed_kb ? ` · 限速 ${t.max_speed_kb} KB/s` : ''}</small>
                            </div>
                            <div class="tg-task-actions">
                                <span class="tg-type-tag${t.status === 'downloading' ? ' is-done' : ''}">${esc(
                                    t.status === 'fetching' && t.scanned_items
                                        ? `获取消息列表（已扫 ${t.scanned_items} 条）`
                                        : statusMap[t.status] || t.status
                                )}</span>
                                <span style="font-size:12px;color:var(--muted)">${done} / ${total || '?'} (${pct}%)</span>
                                ${
                                    t.status === 'partial_failed' && (t.failed_msg_ids || []).length
                                        ? `<button type="button" class="btn btn-play" data-tg-task-retry="${esc(t.task_id)}">重试失败项 (${t.failed_msg_ids.length})</button>`
                                        : t.status === 'pausing'
                                          ? `<button type="button" class="btn btn-secondary" data-tg-task-pause="${esc(t.task_id)}">立即暂停</button>`
                                          : t.paused || t.status === 'error'
                                          ? `<button type="button" class="btn btn-success" data-tg-task-resume="${esc(t.task_id)}">继续</button>`
                                          : `<button type="button" class="btn btn-secondary" data-tg-task-pause="${esc(t.task_id)}" data-after-current title="已开始的文件下载完后暂停，不再领取新文件">温和暂停</button>
                                             <button type="button" class="btn btn-secondary" data-tg-task-pause="${esc(t.task_id)}">立即暂停</button>`
                                }
                                <button type="button" class="btn btn-danger" data-tg-task-cancel="${esc(t.task_id)}">移除</button>
                            </div>
                        </div>
                        <div class="tg-progress-track"><div class="tg-progress-fill${t.paused ? ' is-paused' : ''}" style="width:${pct}%"></div></div>
                        ${t.error ? `<div class="tg-inline-alert" style="margin:0">${esc(t.error)}</div>` : ''}
                        ${
                            activeFiles.length
                                ? `<div class="tg-active-files">${activeFiles
                                      .map(
                                          f => `<div class="tg-active-file-row">
                                              <span class="tg-active-file-name" title="${esc(f.name)}">${esc(f.name)}</span>
                                              <div class="tg-progress-track"><div class="tg-progress-fill" style="width:${Number(f.percent || 0)}%"></div></div>
                                              <span class="tg-active-file-speed">${formatBytes(f.current)} / ${formatBytes(f.total)} · ${esc(f.speed || '')}</span>
                                          </div>`
                                      )
                                      .join('')}</div>`
                                : ''
                        }
                    </article>`;
                })
                .join('');
        }

        const history = tasksData.history || [];
        if (!history.length) {
            histWrap.innerHTML = '<div class="tg-empty-box">暂无已完成的历史任务记录</div>';
        } else {
            histWrap.innerHTML = history
                .map(h => {
                    const dt = h.completed_at ? new Date(h.completed_at).toLocaleString() : '';
                    return `<article class="tg-task-card">
                        <div class="tg-task-head">
                            <div class="tg-task-title">
                                <strong>✅ ${esc(h.title || h.channel_id)}</strong>
                                <small>${esc(h.folder_name || '')} · 完成 ${h.completed_items}/${h.total_items} · ${esc(dt)}</small>
                            </div>
                            <button type="button" class="btn btn-secondary" data-tg-copy-path="${esc(h.folder_name || '')}">复制目录</button>
                        </div>
                    </article>`;
                })
                .join('');
        }
    }

    // ------------------------------------------------------------------
    // File Manager
    // ------------------------------------------------------------------
    async function loadFileManager(resetPage = false) {
        if (resetPage) fmPage = 1;
        fmChannel = $('tg-fm-channel')?.value || 'all';
        fmCategory = $('tg-fm-category')?.value || 'all';
        fmStatus = $('tg-fm-status')?.value || 'all';
        fmFavorite = $('tg-fm-favorite')?.value || 'all';
        fmSort = $('tg-fm-sort')?.value || 'downloaded_desc';
        fmSearch = $('tg-fm-search')?.value.trim() || '';

        const params = new URLSearchParams({
            channel_id: fmChannel,
            category: fmCategory,
            disk_status: fmStatus,
            favorite_status: fmFavorite,
            sort: fmSort,
            page: String(fmPage),
            page_size: '50',
        });
        if (fmSearch) params.set('search', fmSearch);

        const ticket = ++fmTicket;
        fmAbort?.abort();
        fmAbort = new AbortController();

        try {
            const data = await api('/files?' + params.toString(), 'GET', undefined, fmAbort.signal);
            if (ticket !== fmTicket) return;
            fmItems = data.items || [];
            fmTotal = data.total || 0;
            fmTotalSize = data.total_size || 0;
            fmFavoriteCount = Number(data.favorite_count || 0);
            fmPages = data.pages || 1;
            fmView = { params, page: Number(data.page || fmPage), pages: fmPages };
            fmChannels = data.channels || [];
            for (const it of fmItems) {
                fmFavMap.set(`${it.channel_id}:${it.msg_id}`, Boolean(it.favorited));
            }
            renderFileManagerChannels();
            renderFileManagerTable();
        } catch (err) {
            if (err.name === 'AbortError' || ticket !== fmTicket) return;
            notify('加载已下载文件失败：' + err.message, 'error');
        }
    }

    function renderFileManagerChannels() {
        const sel = $('tg-fm-channel');
        if (!sel) return;
        const cur = fmChannel;
        sel.innerHTML =
            `<option value="all">全部频道 (${fmChannels.length})</option>` +
            fmChannels
                .map(
                    c =>
                        `<option value="${esc(c.channel_id)}"${String(c.channel_id) === String(cur) ? ' selected' : ''}>${esc(c.channel_title || c.channel_id)} (${c.count})</option>`
                )
                .join('');
    }

    function fmThumbSvg(kind) {
        if (kind === 'image') {
            return '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><path d="m3 17 5-5 4 4 4-5 5 6"></path></svg>';
        }
        if (kind === 'audio') {
            return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>';
        }
        if (kind === 'video') {
            return '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"></rect><path d="m10 9 5 3-5 3V9Z"></path></svg>';
        }
        return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"></path><path d="M14 2v6h6"></path></svg>';
    }

    function fmMediaUrl(channelId, msgId, kind) {
        const token = encodeURIComponent(config?.getToken?.() || '');
        const base = `${config.base}/telegram/files/${encodeURIComponent(channelId)}/${msgId}/${kind}`;
        return token ? `${base}?token=${token}` : base;
    }

    function renderFileManagerTable() {
        const grid = $('tg-fm-grid');
        updateFmStats();
        if (!grid) return;

        if (!fmItems.length) {
            grid.innerHTML = '<p class="empty">暂无符合条件的已下载记录</p>';
        } else {
            grid.innerHTML = fmItems
                .map(item => {
                    const key = `${item.channel_id}:${item.msg_id}`;
                    const checked = fmSelected.has(key);
                    const dateStr = (item.date || '').slice(0, 16).replace('T', ' ');
                    const title = item.title || 'Msg #' + item.msg_id;
                    const kind = item.file_kind || 'other';
                    const thumbUrl = fmMediaUrl(item.channel_id, item.msg_id, 'thumbnail');
                    const contentUrl = fmMediaUrl(item.channel_id, item.msg_id, 'content');
                    const fullSrcAttr = item.exists_on_disk && kind === 'image' ? ` data-full-src="${esc(contentUrl)}"` : '';
                    const playBtnLabel = kind === 'image' ? '查看' : '播放';
                    const canInlinePlay = item.exists_on_disk && (kind === 'video' || kind === 'image' || kind === 'audio');
                    const isFav = isFileFavorited(item.channel_id, item.msg_id, Boolean(item.favorited));

                    return `<div class="video-card${checked ? ' is-selected' : ''}" data-tg-fm-card="${esc(key)}">
                        <input type="checkbox" class="tg-fm-card-check" data-tg-fm-check="${esc(key)}" ${checked ? 'checked' : ''} aria-label="选择 ${esc(title)}">
                        <div class="video-thumbnail" data-image-preview data-preview-title="${esc(title)}" aria-label="文件缩略图">
                            ${fmThumbSvg(kind)}
                            <img src="${esc(thumbUrl)}"${fullSrcAttr} width="192" height="108" loading="lazy" decoding="async" fetchpriority="low" alt="${esc(title)}" data-rh-load="h320" data-rh-a-h320="${RHVideoBindings.encode([null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null])}" data-rh-error="h321" data-rh-a-h321="${RHVideoBindings.encode([null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null])}">
                        </div>
                        <div class="video-info">
                            <h3 title="${esc(title)}">${esc(title)}</h3>
                            <div class="meta">
                                <span class="folder-badge">${esc(item.resolved_channel_title || item.channel_id)}</span>
                                <span class="status-badge ${item.exists_on_disk ? 'status-ready' : 'status-failed'}">${item.exists_on_disk ? '本地存在' : '已缺失'}</span>
                                <span class="ref-badge">${esc(item.media_type || kind)}</span>
                                <span>${formatBytes(item.size)}</span>
                                ${dateStr ? `<span>&bull; ${esc(dateStr)}</span>` : ''}
                            </div>
                            ${item.resolved_path ? `<span class="tg-file-path-sub" title="${esc(item.resolved_path)}">${esc(item.resolved_path)}</span>` : ''}
                        </div>
                        <div class="video-actions">
                            <button type="button" class="fav-star${isFav ? ' active' : ''}" data-tg-fav-key="${esc(key)}" data-tg-fm-fav="${esc(key)}" title="${isFav ? '取消收藏' : '收藏'}" aria-pressed="${isFav}">${isFav ? '★' : '☆'}</button>
                            ${canInlinePlay ? `<button type="button" class="btn btn-success" data-tg-fm-play="${esc(key)}">${playBtnLabel}</button>` : ''}
                            ${item.exists_on_disk ? `<button type="button" class="btn" data-tg-fm-open-folder="${esc(key)}">打开文件夹</button>` : ''}
                            <button type="button" class="btn btn-secondary" data-tg-fm-redl="${esc(key)}">重下</button>
                            <button type="button" class="btn btn-danger" data-tg-fm-del="${esc(key)}" title="移除下载记录">&times;</button>
                        </div>
                    </div>`;
                })
                .join('');
        }

        $('tg-fm-page-info').textContent = `第 ${fmPage} / ${fmPages} 页（共 ${fmTotal} 条）`;
        $('tg-fm-prev').disabled = fmPage <= 1;
        $('tg-fm-next').disabled = fmPage >= fmPages;
        const fmJumpEl = $('tg-fm-page-jump');
        if (fmJumpEl) {
            fmJumpEl.max = String(fmPages);
            fmJumpEl.value = String(fmPage);
        }
    }

    function isFileFavorited(channelId, msgId, fallback = false) {
        const key = `${channelId}:${msgId}`;
        if (fmFavMap.has(key)) return Boolean(fmFavMap.get(key));
        return Boolean(fallback);
    }

    function syncFavoriteButtonsDOM(channelId, msgId, active) {
        const key = `${channelId}:${msgId}`;
        document.querySelectorAll(`[data-tg-fav-key="${CSS.escape(key)}"]`).forEach(btn => {
            btn.classList.toggle('active', active);
            btn.textContent = active ? '★' : '☆';
            btn.title = active ? '取消收藏' : '收藏';
            btn.setAttribute('aria-pressed', String(active));
        });
    }

    async function toggleFileFavorite(channelId, msgId, desired = undefined) {
        const cId = String(channelId);
        const mId = parseInt(msgId, 10);
        if (!cId || !Number.isFinite(mId)) return false;
        const key = `${cId}:${mId}`;
        if (fmFavPending.has(key)) return isFileFavorited(cId, mId);

        const prev = isFileFavorited(cId, mId, false);
        const next = typeof desired === 'boolean' ? desired : !prev;
        fmFavPending.add(key);
        fmFavMap.set(key, next);
        for (const it of fmItems) {
            if (String(it.channel_id) === cId && Number(it.msg_id) === mId) it.favorited = next;
        }
        syncFavoriteButtonsDOM(cId, mId, next);
        if (next !== prev) {
            fmFavoriteCount = Math.max(0, fmFavoriteCount + (next ? 1 : -1));
            updateFmStats();
        }
        try {
            const res = await api(`/files/${encodeURIComponent(cId)}/${mId}/favorite`, 'PUT', {
                favorited: next,
            });
            const actual = Boolean(res.favorited);
            fmFavMap.set(key, actual);
            if (typeof res.favorite_count === 'number') fmFavoriteCount = res.favorite_count;
            syncFavoriteButtonsDOM(cId, mId, actual);
            updateFmStats();
            notify(actual ? '已收藏到 Telegram 精选' : '已取消收藏', 'success');
            if (fmFavorite !== 'all' && ((fmFavorite === 'favorited' && !actual) || (fmFavorite === 'unfavorited' && actual))) {
                void loadFileManager(false);
            }
            return actual;
        } catch (err) {
            fmFavMap.set(key, prev);
            for (const it of fmItems) {
                if (String(it.channel_id) === cId && Number(it.msg_id) === mId) it.favorited = prev;
            }
            syncFavoriteButtonsDOM(cId, mId, prev);
            if (next !== prev) {
                fmFavoriteCount = Math.max(0, fmFavoriteCount + (prev ? 1 : -1));
                updateFmStats();
            }
            notify('收藏操作失败：' + err.message, 'error');
            return prev;
        } finally {
            fmFavPending.delete(key);
        }
    }

    async function refreshMoveFavoritesSummary() {
        const scope = $('tg-move-favs-scope')?.value || 'all';
        const channelId = scope === 'current' ? (fmChannel || 'all') : 'all';
        const summaryEl = $('tg-move-favs-summary');
        const confirmBtn = $('tg-move-favs-confirm');
        if (summaryEl) summaryEl.textContent = '正在统计已收藏文件…';
        try {
            const data = await api('/files/favorites/summary?channel_id=' + encodeURIComponent(channelId));
            const onDisk = Number(data.on_disk || 0);
            const missing = Number(data.missing || 0);
            const totalSize = formatBytes(data.total_size || 0);
            if (summaryEl) {
                summaryEl.innerHTML =
                    onDisk > 0
                        ? `待移动 <strong>${onDisk}</strong> 个本地已收藏文件（合计 ${totalSize}）` +
                          (missing > 0 ? `；另有 ${missing} 条缺失记录将自动跳过` : '')
                        : `当前范围内没有可移动的本地已收藏文件${missing > 0 ? `（有 ${missing} 条记录本地文件已缺失）` : ''}`;
            }
            if (confirmBtn) confirmBtn.disabled = onDisk === 0;

            const targetInput = $('tg-move-favs-target');
            if (targetInput && !targetInput.value.trim() && data.last_target_dir) {
                targetInput.value = data.last_target_dir;
            }
            const wfWrap = $('tg-move-favs-wf-chips');
            const wfs = data.watch_folders || watchFolders || [];
            if (wfWrap) {
                if (!wfs.length) {
                    wfWrap.innerHTML = '<small style="color:var(--muted)">尚未配置 RHVideo 监控目录</small>';
                } else {
                    wfWrap.innerHTML = wfs
                        .map(
                            wf =>
                                `<button type="button" class="tg-watch-chip" data-tg-move-wf="${esc(wf.path)}" title="点击填入目标路径">📁 ${esc(wf.path)}</button>`
                        )
                        .join('');
                }
            }
        } catch (err) {
            if (summaryEl) summaryEl.textContent = '统计失败：' + err.message;
        }
    }

    async function openMoveFavoritesDialog() {
        const dlg = $('tg-move-favs-dialog');
        if (!dlg) return;
        const resultEl = $('tg-move-favs-result');
        if (resultEl) {
            resultEl.classList.add('hidden');
            resultEl.textContent = '';
        }
        const scopeSel = $('tg-move-favs-scope');
        if (scopeSel) {
            const curOpt = scopeSel.querySelector('option[value="current"]');
            if (curOpt) {
                const hasChannel = fmChannel && fmChannel !== 'all';
                curOpt.disabled = !hasChannel;
                if (!hasChannel && scopeSel.value === 'current') scopeSel.value = 'all';
            }
        }
        if (typeof dlg.showModal === 'function' && !dlg.open) dlg.showModal();
        await refreshMoveFavoritesSummary();
    }

    async function executeMoveFavorites() {
        const targetDir = $('tg-move-favs-target')?.value.trim() || '';
        if (!targetDir) {
            notify('请输入目标文件夹路径', 'error');
            $('tg-move-favs-target')?.focus();
            return;
        }
        const scope = $('tg-move-favs-scope')?.value || 'all';
        const channelId = scope === 'current' ? (fmChannel || 'all') : 'all';
        const byChannel = Boolean($('tg-move-favs-by-channel')?.checked);
        const clearFav = Boolean($('tg-move-favs-clear-fav')?.checked);
        const watchScan = Boolean($('tg-move-favs-watch-scan')?.checked);

        const btn = $('tg-move-favs-confirm');
        const resultEl = $('tg-move-favs-result');
        if (btn) {
            btn.disabled = true;
            btn.textContent = '移动中…';
        }
        try {
            const res = await api('/files/favorites/move', 'POST', {
                target_dir: targetDir,
                channel_id: channelId,
                by_channel_subdir: byChannel,
                clear_favorite_after: clearFav,
                trigger_watch_scan: watchScan,
            });
            const parts = [`成功移动 ${res.moved_count} 个文件`];
            if (res.skipped_same_dir) parts.push(`已在目标目录跳过 ${res.skipped_same_dir} 个`);
            if (res.skipped_missing) parts.push(`本地缺失跳过 ${res.skipped_missing} 个`);
            if (res.failed_count) parts.push(`失败 ${res.failed_count} 个`);
            if (res.watch_scan_triggered) parts.push('已触发监控目录自动扫描入库');
            const summaryText = parts.join('，');
            notify(summaryText, res.failed_count ? 'info' : 'success');
            if (resultEl) {
                resultEl.classList.remove('hidden');
                resultEl.textContent =
                    summaryText +
                    (res.errors?.length ? `\n错误详情：${res.errors.join('；')}` : '');
            }
            if (clearFav) fmFavMap.clear();
            await loadFileManager(false);
            await refreshMoveFavoritesSummary();
            if (!res.failed_count && res.moved_count > 0) {
                const dlg = $('tg-move-favs-dialog');
                if (dlg?.open) dlg.close();
            }
        } catch (err) {
            notify('移动已收藏文件失败：' + err.message, 'error');
            if (resultEl) {
                resultEl.classList.remove('hidden');
                resultEl.textContent = '移动失败：' + err.message;
            }
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = '开始移动';
            }
        }
    }

    function openFmMasonry() {
        if (typeof config?.openMasonry !== 'function') {
            notify('瀑布流组件未就绪', 'error');
            return;
        }
        const filters = new URLSearchParams({
            channel_id: $('tg-fm-channel')?.value || 'all',
            category: $('tg-fm-category')?.value || 'all',
            // Page the database first; checking "present" across the entire
            // library would stat every downloaded file on every request.
            disk_status: 'all',
            favorite_status: $('tg-fm-favorite')?.value || 'all',
            sort: $('tg-fm-sort')?.value || 'downloaded_desc',
            page_size: '100',
        });
        const q = $('tg-fm-search')?.value.trim() || '';
        if (q) filters.set('search', q);
        config.openMasonry([], {
            key: filters.toString(),
            favoriteStatus: filters.get('favorite_status'),
            sort: filters.get('sort'),
            async loadPage(page, signal) {
                const params = new URLSearchParams(filters);
                params.set('page', String(page));
                const data = await api('/files?' + params.toString(), 'GET', undefined, signal);
                if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
                const items = (data.items || [])
                    .filter(it => it.exists_on_disk && (it.file_kind === 'video' || it.file_kind === 'image'))
                    .map(it => {
                        const key = `${it.channel_id}:${it.msg_id}`;
                        if (!fmFavMap.has(key)) fmFavMap.set(key, Boolean(it.favorited));
                        const title = `[${it.resolved_channel_title || it.channel_id}] ${it.title || 'Msg #' + it.msg_id}`;
                        const info = `${formatBytes(it.size)} · ${(it.date || '').slice(0, 16).replace('T', ' ')}`;
                        const thumbUrl = fmMediaUrl(it.channel_id, it.msg_id, 'thumbnail');
                        const contentUrl = fmMediaUrl(it.channel_id, it.msg_id, 'content');
                        const tgMeta = {
                            tgChannelId: String(it.channel_id),
                            tgMsgId: Number(it.msg_id),
                            tgFavorited: isFileFavorited(it.channel_id, it.msg_id, it.favorited),
                            tgPath: it.resolved_path || '',
                            canFavorite: true,
                        };
                        if (it.file_kind === 'video') {
                            return {
                                videoId: `tg:${it.channel_id}:${it.msg_id}`,
                                playUrl: contentUrl,
                                url: thumbUrl,
                                title,
                                info,
                                resolution: '1920x1080',
                                ...tgMeta,
                            };
                        }
                        return {
                            id: `tg:${it.channel_id}:${it.msg_id}`,
                            url: contentUrl,
                            thumbUrl,
                            title,
                            info,
                            resolution: '1600x1200',
                            ...tgMeta,
                        };
                    });
                return { items, pages: Number(data.pages) || 1 };
            },
        });
    }

    function parseFmKeys(keys) {
        return keys.map(k => {
            const idx = k.lastIndexOf(':');
            return { channel_id: k.slice(0, idx), msg_id: parseInt(k.slice(idx + 1), 10) };
        });
    }

    async function fmRedownload(keys) {
        const items = parseFmKeys(keys);
        if (!items.length) return;
        try {
            await api('/files/redownload', 'POST', { items });
            notify(`已重新加入下载队列（${items.length} 项）`, 'success');
            fmSelected.clear();
            setSubView('tasks');
        } catch (err) {
            notify('重新下载失败：' + err.message, 'error');
        }
    }

    async function fmDelete(keys, deleteFromDisk = false) {
        const items = parseFmKeys(keys);
        if (!items.length) return;
        const msg = deleteFromDisk
            ? `确定删除选中的 ${items.length} 条记录，并永久删除对应的本地磁盘文件吗？`
            : `确定从 Telegram 下载记录中移除这 ${items.length} 项吗？（不删除本地文件）`;
        if (!confirm(msg)) return;
        try {
            const res = await api('/files/delete', 'POST', { items, delete_from_disk: deleteFromDisk });
            notify(`已移除 ${res.records_removed} 条记录` + (deleteFromDisk ? `，删除 ${res.files_removed} 个本地文件` : ''), 'success');
            keys.forEach(k => fmSelected.delete(k));
            void loadFileManager();
            return true;
        } catch (err) {
            notify('删除失败：' + err.message, 'error');
        }
    }

    async function fmPurgeMissing() {
        const scopeText =
            fmChannel && fmChannel !== 'all'
                ? '当前筛选频道中所有本地已缺失/移动的下载记录'
                : '全部频道中所有本地已缺失/移动的下载记录';
        if (!confirm(`确定清空${scopeText}吗？（仅删除数据库记录，不影响磁盘上存在的文件）`)) return;
        const btn = $('tg-fm-purge-missing');
        if (btn) {
            btn.disabled = true;
            btn.textContent = '清理中…';
        }
        try {
            const res = await api('/files/purge-missing', 'POST', { channel_id: fmChannel || 'all' });
            fmSelected.clear();
            notify(`已清空 ${res.removed_count} 条缺失记录（剩余 ${res.remaining_count} 条）`, 'success');
            await loadFileManager(true);
        } catch (err) {
            notify('清空缺失记录失败：' + err.message, 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.textContent = '清空所有缺失记录';
            }
        }
    }

    function fmPlayableItems(items) {
        return items.filter(
            it => it.exists_on_disk && ['video', 'image', 'audio'].includes(it.file_kind || '')
        ).map(it => {
            const kind = it.file_kind || 'video';
            const title = `[${it.resolved_channel_title || it.channel_id}] ${it.title || 'Msg #' + it.msg_id}`;
            return {
                type: kind,
                url: fmMediaUrl(it.channel_id, it.msg_id, 'content'),
                title,
                info: `${formatBytes(it.size)} · ${(it.date || '').slice(0, 16).replace('T', ' ')}`,
                tgChannelId: String(it.channel_id),
                tgMsgId: Number(it.msg_id),
                tgFavorited: isFileFavorited(it.channel_id, it.msg_id, it.favorited),
                tgPath: it.resolved_path || '',
            };
        });
    }

    function fmPlayItem(key) {
        const playlist = fmPlayableItems(fmItems);
        const targetIdx = playlist.findIndex(it => `${it.tgChannelId}:${it.tgMsgId}` === key);
        if (targetIdx < 0) {
            notify('当前文件不支持内置预览', 'info');
            return;
        }
        if (typeof config?.openMedia === 'function') {
            const view = fmView;
            const pageSource = view && view.pages > 1 ? {
                page: view.page,
                pages: view.pages,
                async loadPage(page, signal) {
                    const params = new URLSearchParams(view.params);
                    params.set('page', String(page));
                    const data = await api('/files?' + params.toString(), 'GET', undefined, signal);
                    return { items: fmPlayableItems(data.items || []), pages: Number(data.pages) || 1 };
                },
            } : null;
            config.openMedia(playlist, targetIdx, pageSource);
        } else {
            window.open(playlist[targetIdx].url, '_blank', 'noopener');
        }
    }

    async function fmOpenFolder(key) {
        const [{ channel_id, msg_id }] = parseFmKeys([key]);
        try {
            await api(`/files/${encodeURIComponent(channel_id)}/${msg_id}/open-folder`, 'POST');
        } catch (err) {
            notify('打开文件夹失败：' + err.message, 'error');
        }
    }

    // ------------------------------------------------------------------
    // Settings
    // ------------------------------------------------------------------
    async function loadSettings() {
        try {
            const data = await api('/settings');
            settingsData = data.config || {};
            watchFolders = data.watch_folders || [];
            matchedWatchFolder = data.matched_watch_folder || null;
            renderSettingsForm();
        } catch (err) {
            notify('读取 Telegram 设置失败：' + err.message, 'error');
        }
    }

    function renderSettingsForm() {
        if (!settingsData) return;
        const c = settingsData;
        const p = c.proxy || {};
        const setVal = (id, v) => { const el = $(id); if (el) el.value = v ?? ''; };
        const setChk = (id, v) => { const el = $(id); if (el) el.checked = Boolean(v); };

        setVal('tg-set-download-path', c.download_path || '');
        setVal('tg-set-download-limit', c.download_limit ?? 2);
        setVal('tg-set-fetch-limit', c.initial_fetch_limit ?? 2000);
        setVal('tg-set-max-speed', c.max_speed_kb ?? 0);

        setChk('tg-set-auto-scan', c.auto_scan_watch_folders !== false);
        setChk('tg-set-auto-resume', c.auto_resume_on_startup !== false);
        setChk('tg-set-forum-sep', c.forum_auto_separation !== false);
        setChk('tg-set-rename-dup', c.rename_duplicates !== false);
        setChk('tg-set-msg-date', c.use_message_date !== false);
        setChk('tg-set-prefix-date', c.prefix_file_date !== false);
        setChk('tg-set-prefix-handle', Boolean(c.prefix_channel_handle));
        setChk('tg-set-redl-deleted', Boolean(c.redownload_deleted));
        setChk('tg-set-sidecar-txt', Boolean(c.save_caption_sidecar));

        setVal('tg-set-api-id', c.api_id || '');
        setVal('tg-set-api-hash', '');
        const hashPlaceholder = $('tg-set-api-hash');
        if (hashPlaceholder) {
            hashPlaceholder.placeholder = c.has_api_hash ? `已配置 (${c.api_hash_masked})，留空不修改` : '输入 API Hash';
        }

        setChk('tg-set-proxy-enabled', Boolean(p.enabled));
        setVal('tg-set-proxy-type', p.type || 'SOCKS5');
        setVal('tg-set-proxy-host', p.host || '');
        setVal('tg-set-proxy-port', p.port || '');
        setVal('tg-set-proxy-user', p.user || '');
        setVal('tg-set-proxy-pass', '');

        const wfWrap = $('tg-watch-folder-chips');
        if (wfWrap) {
            if (!watchFolders.length) {
                wfWrap.innerHTML = '<small style="color:var(--muted)">尚未配置 RHVideo 监控文件夹（可去视频/图片页添加）</small>';
            } else {
                wfWrap.innerHTML = watchFolders
                    .map(
                        wf =>
                            `<button type="button" class="tg-watch-chip" data-tg-pick-wf="${esc(wf.path)}" title="点击设为下载目标目录">📁 ${esc(wf.path)}</button>`
                    )
                    .join('');
            }
        }
        const matchHint = $('tg-watch-match-hint');
        if (matchHint) {
            if (matchedWatchFolder) {
                matchHint.textContent = `✓ 当前下载目录位于监控目录「${matchedWatchFolder.path}」内，下载完成后将自动扫描入库`;
                matchHint.style.color = 'var(--green)';
            } else {
                matchHint.textContent = '当前为独立下载目录（未落在已启用的 RHVideo 监控目录内，不会自动入库）';
                matchHint.style.color = 'var(--muted)';
            }
        }
    }

    async function saveSettings() {
        const btn = $('tg-save-settings-btn');
        if (btn) btn.disabled = true;
        try {
            const payload = {
                download_path: $('tg-set-download-path')?.value.trim() || '',
                download_limit: parseInt($('tg-set-download-limit')?.value || '2', 10),
                initial_fetch_limit: parseInt($('tg-set-fetch-limit')?.value || '2000', 10),
                max_speed_kb: parseInt($('tg-set-max-speed')?.value || '0', 10),
                auto_scan_watch_folders: Boolean($('tg-set-auto-scan')?.checked),
                auto_resume_on_startup: Boolean($('tg-set-auto-resume')?.checked),
                forum_auto_separation: Boolean($('tg-set-forum-sep')?.checked),
                rename_duplicates: Boolean($('tg-set-rename-dup')?.checked),
                use_message_date: Boolean($('tg-set-msg-date')?.checked),
                prefix_file_date: Boolean($('tg-set-prefix-date')?.checked),
                prefix_channel_handle: Boolean($('tg-set-prefix-handle')?.checked),
                redownload_deleted: Boolean($('tg-set-redl-deleted')?.checked),
                save_caption_sidecar: Boolean($('tg-set-sidecar-txt')?.checked),
                api_id: $('tg-set-api-id')?.value.trim() || undefined,
                api_hash: $('tg-set-api-hash')?.value.trim() || undefined,
                proxy: {
                    enabled: Boolean($('tg-set-proxy-enabled')?.checked),
                    type: $('tg-set-proxy-type')?.value || 'SOCKS5',
                    host: $('tg-set-proxy-host')?.value.trim() || '',
                    port: $('tg-set-proxy-port')?.value.trim() || '',
                    user: $('tg-set-proxy-user')?.value.trim() || '',
                    pass: $('tg-set-proxy-pass')?.value || '',
                },
            };
            const res = await api('/settings', 'PUT', payload);
            settingsData = res.config || settingsData;
            if (res.watch_folders) watchFolders = res.watch_folders;
            matchedWatchFolder = res.matched_watch_folder || null;
            if (res.status) authStatus = res.status;
            renderHeaderStatus();
            renderSettingsForm();
            notify('Telegram 设置已保存', 'success');
        } catch (err) {
            notify('保存设置失败：' + err.message, 'error');
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    // ------------------------------------------------------------------
    // Event Binding
    // ------------------------------------------------------------------
    function bindEvents() {
        const root = $('tab-telegram');
        if (!root || initialized) return;
        initialized = true;

        loadSortPreference('tg-media-sort', TG_MEDIA_SORT_KEY);
        bindSortPreference('tg-media-sort', TG_MEDIA_SORT_KEY);
        loadSortPreference('tg-fm-sort', TG_FILE_SORT_KEY);
        bindSortPreference('tg-fm-sort', TG_FILE_SORT_KEY);

        root.addEventListener('click', e => {
            const subBtn = e.target.closest('[data-tg-subview]');
            if (subBtn) {
                setSubView(subBtn.dataset.tgSubview);
                return;
            }
            const dlgBtn = e.target.closest('[data-tg-dialog]');
            if (dlgBtn) {
                highlightActiveDialog(dlgBtn.dataset.tgKey);
                void openChannel(dlgBtn.dataset.tgDialog, false, null);
                return;
            }
            const catBtn = e.target.closest('[data-tg-cat]');
            if (catBtn) {
                mediaCategory = catBtn.dataset.tgCat;
                // Optimistic active highlight for instant click feedback
                $('tg-category-tabs')?.querySelectorAll('.tg-cat-chip').forEach(el => {
                    el.classList.toggle('active', el.dataset.tgCat === mediaCategory);
                });
                void loadChannelMediaPage(true);
                return;
            }
            const qdlBtn = e.target.closest('[data-tg-quick-dl]');
            if (qdlBtn) {
                e.stopPropagation();
                const id = parseInt(qdlBtn.dataset.tgQuickDl, 10);
                void startSelectedDownload([id]);
                return;
            }
            const chk = e.target.closest('[data-tg-check]');
            if (chk) {
                e.stopPropagation();
                const id = parseInt(chk.dataset.tgCheck, 10);
                if (chk.checked) selectedMsgIds.add(id);
                else selectedMsgIds.delete(id);
                chk.closest('.tg-media-card')?.classList.toggle('is-selected', chk.checked);
                updateSelectionBar();
                return;
            }
            const card = e.target.closest('.tg-media-card[data-tg-msg]');
            if (card) {
                const id = parseInt(card.dataset.tgMsg, 10);
                if (selectedMsgIds.has(id)) selectedMsgIds.delete(id);
                else selectedMsgIds.add(id);
                const cb = card.querySelector('.tg-media-check');
                if (cb) cb.checked = selectedMsgIds.has(id);
                card.classList.toggle('is-selected', selectedMsgIds.has(id));
                updateSelectionBar();
                return;
            }
            const retryBtn = e.target.closest('[data-tg-task-retry]');
            if (retryBtn) {
                api(`/tasks/${encodeURIComponent(retryBtn.dataset.tgTaskRetry)}/retry-failed`, 'POST')
                    .then(() => { notify('已重新下载失败项', 'success'); void pollTasks(); })
                    .catch(err => notify(err.message, 'error'));
                return;
            }
            const resumeBtn = e.target.closest('[data-tg-task-resume]');
            if (resumeBtn) {
                api(`/tasks/${encodeURIComponent(resumeBtn.dataset.tgTaskResume)}/resume`, 'POST')
                    .then(() => { notify('已继续下载', 'success'); void pollTasks(); })
                    .catch(err => notify(err.message, 'error'));
                return;
            }
            const pauseBtn = e.target.closest('[data-tg-task-pause]');
            if (pauseBtn) {
                pauseDownloads(pauseBtn.dataset.tgTaskPause, pauseBtn.hasAttribute('data-after-current'))
                    .catch(err => notify(err.message, 'error'));
                return;
            }
            const cancelBtn = e.target.closest('[data-tg-task-cancel]');
            if (cancelBtn) {
                if (!confirm('确定移除该下载任务吗？')) return;
                api(`/tasks/${encodeURIComponent(cancelBtn.dataset.tgTaskCancel)}`, 'DELETE')
                    .then(() => { notify('已移除任务', 'info'); void pollTasks(); })
                    .catch(err => notify(err.message, 'error'));
                return;
            }
            const copyBtn = e.target.closest('[data-tg-copy-path]');
            if (copyBtn) {
                navigator.clipboard?.writeText(copyBtn.dataset.tgCopyPath || '')
                    .then(() => notify('已复制路径', 'success'))
                    .catch(() => {});
                return;
            }
            const wfBtn = e.target.closest('[data-tg-pick-wf]');
            if (wfBtn) {
                const base = wfBtn.dataset.tgPickWf.replace(/[\\/]+$/, '');
                const sep = base.includes('\\') ? '\\' : '/';
                const el = $('tg-set-download-path');
                if (el) el.value = `${base}${sep}Telegram`;
                notify('已填入监控目录子文件夹（下载后将自动触发扫描入库）', 'info');
                return;
            }
            const fmFav = e.target.closest('[data-tg-fm-fav]');
            if (fmFav) {
                e.stopPropagation();
                const [{ channel_id, msg_id }] = parseFmKeys([fmFav.dataset.tgFmFav]);
                void toggleFileFavorite(channel_id, msg_id);
                return;
            }
            const fmPlay = e.target.closest('[data-tg-fm-play]');
            if (fmPlay) { void fmPlayItem(fmPlay.dataset.tgFmPlay); return; }
            const fmFolder = e.target.closest('[data-tg-fm-open-folder]');
            if (fmFolder) { void fmOpenFolder(fmFolder.dataset.tgFmOpenFolder); return; }
            const fmRedl = e.target.closest('[data-tg-fm-redl]');
            if (fmRedl) { void fmRedownload([fmRedl.dataset.tgFmRedl]); return; }
            const fmDel = e.target.closest('[data-tg-fm-del]');
            if (fmDel) { void fmDelete([fmDel.dataset.tgFmDel], false); return; }
        });

        root.addEventListener('change', e => {
            const fmChk = e.target.closest('[data-tg-fm-check]');
            if (fmChk) {
                const k = fmChk.dataset.tgFmCheck;
                if (fmChk.checked) fmSelected.add(k);
                else fmSelected.delete(k);
                fmChk.closest('.video-card')?.classList.toggle('is-selected', fmChk.checked);
                updateFmStats();
            }
        });

        // Auth buttons
        $('tg-login-reuse-btn')?.addEventListener('click', () => void doConnectExisting());
        $('tg-reconnect-btn')?.addEventListener('click', () => void doConnectExisting());
        $('tg-send-code-btn')?.addEventListener('click', () => void doSendCode());
        $('tg-verify-code-btn')?.addEventListener('click', () => void doVerifyCode());
        $('tg-verify-pwd-btn')?.addEventListener('click', () => void doVerifyPassword());
        $('tg-auth-back-btn')?.addEventListener('click', () => {
            if (authStatus) { authStatus.state = 'auth_needed'; authStatus.error = ''; }
            renderAuthOrWorkspace();
        });
        $('tg-auth-proxy-btn')?.addEventListener('click', () => setSubView('settings'));
        $('tg-logout-btn')?.addEventListener('click', () => void doLogout());

        // Dialogs sidebar controls
        $('tg-dialog-search')?.addEventListener('input', () => renderDialogs());
        $('tg-dialog-refresh-btn')?.addEventListener('click', () => void loadDialogs(true));
        $('tg-dialog-archived')?.addEventListener('change', () => void loadDialogs(true));

        // Channel input & browser controls
        $('tg-scan-btn')?.addEventListener('click', () => void openChannel($('tg-channel-input')?.value, false, null));
        $('tg-channel-input')?.addEventListener('keydown', e => {
            if (e.key === 'Enter') void openChannel(e.target.value, false, null);
        });
        $('tg-refresh-channel-btn')?.addEventListener('click', () => {
            if (activeChannel) void openChannel(activeChannel.id, true, activeChannel.topic_id);
        });
        $('tg-load-more-history-btn')?.addEventListener('click', () => void loadMoreChannelHistory());
        $('tg-topic-select')?.addEventListener('change', e => {
            if (!activeChannel) return;
            const val = e.target.value ? parseInt(e.target.value, 10) : null;
            void openChannel(activeChannel.id, false, val);
        });

        let mediaSearchTimer = null;
        $('tg-media-search')?.addEventListener('input', () => {
            clearTimeout(mediaSearchTimer);
            mediaSearchTimer = setTimeout(() => void loadChannelMediaPage(true), 260);
        });
        $('tg-media-status')?.addEventListener('change', () => void loadChannelMediaPage(true));
        $('tg-media-sort')?.addEventListener('change', () => void loadChannelMediaPage(true));
        $('tg-media-date-from')?.addEventListener('change', () => void loadChannelMediaPage(true));
        $('tg-media-date-to')?.addEventListener('change', () => void loadChannelMediaPage(true));
        $('tg-view-mode-btn')?.addEventListener('click', () => {
            mediaViewMode = mediaViewMode === 'grid' ? 'list' : 'grid';
            const btn = $('tg-view-mode-btn');
            if (btn) btn.textContent = mediaViewMode === 'grid' ? '切换列表视图' : '切换网格缩略图';
            renderMediaGrid();
        });

        $('tg-select-page-btn')?.addEventListener('click', () => {
            mediaItems.forEach(item => selectedMsgIds.add(item.msg_id));
            syncMediaSelectionDOM();
        });
        $('tg-clear-sel-btn')?.addEventListener('click', () => {
            selectedMsgIds.clear();
            syncMediaSelectionDOM();
        });
        $('tg-dl-selected-btn')?.addEventListener('click', () => void startSelectedDownload());
        $('tg-dl-filtered-btn')?.addEventListener('click', () => void startFilteredDownload());
        $('tg-bulk-dl-btn')?.addEventListener('click', () => void startBulkCategoryDownload());

        $('tg-media-prev')?.addEventListener('click', () => {
            if (mediaPage > 1) { mediaPage--; void loadChannelMediaPage(false); }
        });
        $('tg-media-next')?.addEventListener('click', () => {
            if (mediaPage < mediaPages) { mediaPage++; void loadChannelMediaPage(false); }
        });
        const jumpMediaPage = () => {
            const raw = parseInt($('tg-media-page-jump')?.value || '', 10);
            if (!Number.isFinite(raw)) return;
            const target = Math.max(1, Math.min(mediaPages, raw));
            if (target !== mediaPage) { mediaPage = target; void loadChannelMediaPage(false); }
        };
        $('tg-media-jump-btn')?.addEventListener('click', jumpMediaPage);
        $('tg-media-page-jump')?.addEventListener('keydown', e => { if (e.key === 'Enter') jumpMediaPage(); });

        // Tasks buttons
        $('tg-tasks-pause-all')?.addEventListener('click', () =>
            pauseDownloads(null).catch(e => notify(e.message, 'error'))
        );
        $('tg-tasks-drain-all')?.addEventListener('click', () =>
            pauseDownloads(null, true).catch(e => notify(e.message, 'error'))
        );
        $('tg-tasks-resume-all')?.addEventListener('click', () =>
            api('/tasks/resume-all', 'POST').then(() => { notify('已恢复全部任务', 'success'); void pollTasks(); }).catch(e => notify(e.message, 'error'))
        );
        $('tg-tasks-refresh')?.addEventListener('click', () => void pollTasks());
        $('tg-clear-history-btn')?.addEventListener('click', () => {
            if (!confirm('确定清空已完成的历史记录吗？')) return;
            api('/history', 'DELETE').then(() => { notify('历史记录已清空', 'info'); void pollTasks(); }).catch(e => notify(e.message, 'error'));
        });

        // File manager controls
        let fmSearchTimer = null;
        $('tg-fm-search')?.addEventListener('input', () => {
            clearTimeout(fmSearchTimer);
            fmSearchTimer = setTimeout(() => void loadFileManager(true), 280);
        });
        $('tg-fm-channel')?.addEventListener('change', () => void loadFileManager(true));
        $('tg-fm-category')?.addEventListener('change', () => void loadFileManager(true));
        $('tg-fm-status')?.addEventListener('change', () => void loadFileManager(true));
        $('tg-fm-favorite')?.addEventListener('change', () => void loadFileManager(true));
        $('tg-fm-sort')?.addEventListener('change', () => void loadFileManager(true));
        $('tg-fm-masonry-btn')?.addEventListener('click', () => void openFmMasonry());
        $('tg-fm-move-favs-btn')?.addEventListener('click', () => void openMoveFavoritesDialog());
        $('tg-fm-refresh')?.addEventListener('click', () => void loadFileManager(false));

        // Move favorites dialog events
        const moveDlg = $('tg-move-favs-dialog');
        if (moveDlg) {
            moveDlg.addEventListener('click', e => {
                const chip = e.target.closest('[data-tg-move-wf]');
                if (chip) {
                    const input = $('tg-move-favs-target');
                    if (input) input.value = chip.dataset.tgMoveWf || '';
                }
            });
        }
        $('tg-move-favs-close')?.addEventListener('click', () => $('tg-move-favs-dialog')?.close());
        $('tg-move-favs-cancel')?.addEventListener('click', () => $('tg-move-favs-dialog')?.close());
        $('tg-move-favs-scope')?.addEventListener('change', () => void refreshMoveFavoritesSummary());
        $('tg-move-favs-confirm')?.addEventListener('click', () => void executeMoveFavorites());
        $('tg-fm-select-page')?.addEventListener('click', () => {
            fmItems.forEach(i => fmSelected.add(`${i.channel_id}:${i.msg_id}`));
            syncFmSelectionDOM();
        });
        $('tg-fm-clear-sel')?.addEventListener('click', () => {
            fmSelected.clear();
            syncFmSelectionDOM();
        });
        $('tg-fm-batch-redl')?.addEventListener('click', () => void fmRedownload(Array.from(fmSelected)));
        $('tg-fm-batch-del')?.addEventListener('click', () => void fmDelete(Array.from(fmSelected), false));
        $('tg-fm-batch-del-disk')?.addEventListener('click', () => void fmDelete(Array.from(fmSelected), true));
        $('tg-fm-purge-missing')?.addEventListener('click', () => void fmPurgeMissing());
        $('tg-fm-prev')?.addEventListener('click', () => {
            if (fmPage > 1) { fmPage--; void loadFileManager(false); }
        });
        $('tg-fm-next')?.addEventListener('click', () => {
            if (fmPage < fmPages) { fmPage++; void loadFileManager(false); }
        });
        const jumpFmPage = () => {
            const raw = parseInt($('tg-fm-page-jump')?.value || '', 10);
            if (!Number.isFinite(raw)) return;
            const target = Math.max(1, Math.min(fmPages, raw));
            if (target !== fmPage) { fmPage = target; void loadFileManager(false); }
        };
        $('tg-fm-jump-btn')?.addEventListener('click', jumpFmPage);
        $('tg-fm-page-jump')?.addEventListener('keydown', e => { if (e.key === 'Enter') jumpFmPage(); });

        // Settings
        $('tg-save-settings-btn')?.addEventListener('click', () => void saveSettings());
        $('tg-reload-settings-btn')?.addEventListener('click', () => void loadSettings());
        $('tg-settings-back-login-btn')?.addEventListener('click', () => setSubView('browse'));
    }

    // ------------------------------------------------------------------
    // Public lifecycle
    // ------------------------------------------------------------------
    window.RHTelegram = {
        init(opts) {
            config = opts;
            bindEvents();
        },
        show() {
            visible = true;
            bindEvents();
            void refreshStatus(true);
            if (subView === 'files') void loadFileManager();
            if (subView === 'settings') void loadSettings();
            scheduleTasksPoll();
        },
        hide() {
            visible = false;
            clearTimeout(tasksPollTimer);
            browseAbort?.abort();
            fmAbort?.abort();
            cancelThumbs();
        },
        reset() {
            generation++;
            visible = false;
            clearTimeout(tasksPollTimer);
            browseAbort?.abort();
            fmAbort?.abort();
            $('tab-telegram')?.classList.add('hidden');
            cancelThumbs();
            for (const url of thumbCache.values()) URL.revokeObjectURL(url);
            thumbCache.clear();
            authStatus = null;
            dialogs = [];
            dialogsLoaded = false;
            activeChannel = null;
            selectedMsgIds.clear();
            fmSelected.clear();
            fmFavMap.clear();
            fmFavoriteCount = 0;
        },
        pauseTask(taskId, afterCurrent = false) {
            if (!taskId) throw new Error('请指定任务');
            return pauseDownloads(taskId, afterCurrent);
        },
        pauseAll: (afterCurrent = false) => pauseDownloads(null, afterCurrent),
        toggleFileFavorite,
        isFileFavorited,
        deleteFile: (channelId, msgId) => fmDelete([`${channelId}:${msgId}`], true),
    };
})();
