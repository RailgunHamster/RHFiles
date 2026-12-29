/* Only explicitly opened RHVideo elements participate. A browser slot keeps its
 * real HTMLVideoElement, including native buffering, controls and compositing.
 * Only a native slot has local property adapters. Never patch DOM prototypes. */
(() => {
    'use strict';
    if (!window.RHVideoHost?.media) return;
    const driver = RHVideoHost.media, slots = new Map(), elements = new WeakMap();
    const event = (node, name) => node.dispatchEvent(new Event(name));
    const preference = 'rhvideo_decoder';
    const nativeAvailable = driver.nativeAvailable !== false;
    const modes = nativeAvailable ? ['auto', 'browser', 'native'] : ['auto', 'browser'];
    const mode = () => {
        const value = RHVideoHost.storage.getItem(preference);
        return modes.includes(value) ? value : 'auto';
    };
    const select = document.createElement('select');
    select.id = 'rhvideo-decoder';
    for (const name of modes) select.add(new Option({auto:'自动', browser:'浏览器优先', native:'原生优先'}[name], name));
    const label = document.createElement('label');
    label.className = 'rh-decoder-setting';
    label.append('播放引擎', select);
    label.title = '从下一个视频开始生效';
    document.querySelector('#settings-modal .settings-body')?.prepend(label);
    const syncMode = () => { select.value = mode(); };
    syncMode();
    window.addEventListener('rhvideo-session', syncMode);
    function setMode(value) {
        if (!modes.includes(value)) throw new TypeError('当前设备不支持此播放引擎');
        RHVideoHost.storage.setItem(preference, value);
        syncMode();
        return mode();
    }
    select.addEventListener('change', () => setMode(select.value));
    RHVideo.ui.register({name:'media.decoder', description:'查看播放引擎设置', run:() => ({mode:mode(), modes:[...modes]})});
    RHVideo.ui.register({name:'media.setDecoder', parameters:['mode'], description:'选择播放引擎，下一次打开视频生效', run:setMode});
    let polling = false, closed = false, timer, frame, pageScale = 0.2;
    const nativeVolume = s => {
        const gain = Number.isFinite(s.gain) && s.gain > 0 ? s.gain : 1;
        if (s.muted || s.volume <= 0 || pageScale <= 0) return 0;
        return Math.max(1, Math.min(100, Math.round(s.volume * pageScale * gain * 100)));
    };
    const live = s => !s.retired && elements.get(s.node) === s;
    const nativeSlots = () => [...slots.values()].filter(s => s.native && !s.retired && !s.error);
    const elapsed = s => Math.round(performance.now() - s.start);
    function failure(slot, error) {
        if (!live(slot) || slot.error) return;
        slot.error = {code:4, message:String(error?.message || error)};
        if (slot.native && !slot.fallback && (!slot.data || error?.stalled)) {
            switchEngine(slot, false, slot.error.message);
            return;
        }
        event(slot.node, 'error');
    }
    function switchEngine(slot, native, reason) {
        if (!live(slot)) return;
        const node = slot.node;
        const seconds = node.currentTime || slot.seconds || 0;
        const resume = slot.native ? !slot.paused : slot.running || (!slot.data && node.autoplay);
        open(node, slot.src, {native, seconds, resume, fallback:reason, start:slot.start});
    }
    function open(node, value, options = {}) {
        if (!(node instanceof HTMLVideoElement)) throw new TypeError('Expected video');
        const old = elements.get(node);
        const volume = node.volume, rate = node.playbackRate, muted = node.muted;
        if (old) retire(old);
        if (!value) { node.removeAttribute('src'); node.load(); return; }
        const preferred = mode();
        const interactive = !options.preload && (node.controls || node.dataset.rhCustomControls === '1' || !node.muted);
        const native = options.native ?? (nativeAvailable && !options.preload &&
            (preferred === 'native' || (preferred === 'auto' && ((driver.preferNative && interactive) ||
                !node.canPlayType('video/mp4; codecs="avc1.42E01E"')))));
        const initialGain = Number(node.dataset?.rhvideoLoudnessGain);
        const slot = {node, key:crypto.randomUUID(), revision:1, input:null, src:String(value),
            native, interactive, fallback:options.fallback || '', start:options.start ?? performance.now(), seconds:options.seconds || 0,
            state:{}, serial:Promise.resolve(), paused:!(options.resume ?? node.autoplay), volume, muted, rate,
            gain: Number.isFinite(initialGain) && initialGain > 0 ? Math.min(2, Math.max(0.25, initialGain)) : 1,
            seeking:null, metadata:false, data:false, ended:false, error:null, retired:false, seekBarDragging:false,
            abort:new AbortController(), properties:[], controls:node.controls};
        slots.set(slot.key, slot); elements.set(node, slot);
        if (native) startNative(slot);
        else startBrowser(slot, options);
    }
    function startBrowser(slot, options) {
        const {node} = slot;
        const on = (name, handler) => node.addEventListener(name, handler, {signal:slot.abort.signal, capture:true});
        on('play', () => { slot.running = true; });
        on('pause', () => { if (!node.error) slot.running = false; });
        if (driver.preferNative && nativeAvailable && slot.interactive && !slot.fallback) {
            // WebKit can have a decoded frame and no clock on a network wake.
            // Check once per playback start. Pausing cancels the pending check.
            let watchdog;
            const clear = () => clearTimeout(watchdog);
            const check = () => {
                clear();
                const position = node.currentTime;
                watchdog = setTimeout(() => {
                    if (!live(slot) || node.paused || node.seeking || node.ended || document.hidden ||
                        node.readyState < 3 || Math.abs(node.currentTime - position) > 0.01) return;
                    switchEngine(slot, true, 'browser:clock-stalled');
                }, 3000);
            };
            on('playing', check); on('canplay', check); on('pause', clear);
            slot.abort.signal.addEventListener('abort', clear, {once:true});
        }
        on('loadedmetadata', () => { if (slot.seconds) node.currentTime = slot.seconds; });
        on('loadeddata', () => { if (!slot.data) slot.firstFrameMs = elapsed(slot); slot.data = true; });
        on('error', e => {
            const error = node.error;
            if (!live(slot) || !error) return;
            if (!options.preload && !slot.fallback && nativeAvailable && [3,4].includes(error.code)) {
                e.stopImmediatePropagation();
                switchEngine(slot, true, 'browser:' + error.code);
            } else slot.error = {code:error.code, message:error.message};
        });
        if (node.requestVideoFrameCallback) {
            const handle = node.requestVideoFrameCallback(() => {
                if (!live(slot)) return;
                slot.firstFrameMs = elapsed(slot); slot.data = true;
            });
            slot.abort.signal.addEventListener('abort', () => node.cancelVideoFrameCallback(handle), {once:true});
        }
        delete node.dataset.rhvideoNativeMedia;
        const resolved = RHVideoHost.asset(slot.src);
        try {
            if (new URL(resolved, location.href).origin !== location.origin) node.crossOrigin = 'anonymous';
        } catch (_) {}
        node.src = resolved;
        node.playbackRate = slot.rate;
        if (options.resume === true) void node.play().catch(() => {});
        if (options.resume === false && node.autoplay) {
            node.autoplay = false; slot.restoreAutoplay = true; node.pause();
        }
    }
    function startNative(slot) {
        const {node, revision} = slot;
        node.dataset.rhvideoNativeMedia = 'true';
        node.controls = false;
        bindNative(slot);
        if (slot.controls) controls(slot);
        resize.observe(node);
        event(node, 'loadstart');
        // Native startup can outlive a UI switch. Retire late replies immediately.
        slot.serial = Promise.resolve().then(() => {
            if (!live(slot)) return;
            return driver.request('open', {key:slot.key, revision, path:slot.src, paused:slot.paused, interactive:slot.interactive,
                seconds:slot.seconds, volume:nativeVolume(slot), rate:slot.rate});
        }).then(result => {
            if (!live(slot)) {
                if (result?.inputId) void driver.request('close', {key:slot.key,revision,expectedInput:result.inputId}).catch(() => {});
                return;
            }
            update(slot, result); layout(); schedule();
        }).catch(error => failure(slot, error));
    }
    function retire(slot) {
        slot.retired = true;
        const {node} = slot;
        slots.delete(slot.key); elements.delete(node); slot.abort.abort();
        resize.unobserve(node); slot.toolbar?.remove();
        if (slot.native) {
            delete node.dataset.rhvideoNativeMedia;
            for (const property of slot.properties) delete node[property];
            node.controls = slot.controls; node.volume = slot.volume; node.muted = slot.muted; node.playbackRate = slot.rate;
            void driver.request('close', {key:slot.key, revision:slot.revision, expectedInput:slot.input || undefined})
                .catch(error => console.warn('Native media release failed', error.message));
        } else {
            node.pause(); node.removeAttribute('src'); node.load();
            if (slot.restoreAutoplay) node.autoplay = true;
        }
    }
    function send(slot, command, value) {
        const revision = slot.revision;
        slot.serial = slot.serial.catch(() => {}).then(async () => {
            if (revision !== slot.revision || slot.retired || !slot.input) return;
            const result = await driver.request('control', {key: slot.key, revision, expectedInput: slot.input, command, value});
            if (live(slot)) { update(slot, result); schedule(); }
        });
        return slot.serial;
    }
    function update(slot, state) {
        if (!state?.opened || slot.retired) return;
        if (slot.input !== state.inputId) layout();
        slot.input = state.inputId;
        const before = slot.state; slot.state = state; progress(slot);
        // A decoder can claim to be playing after presenting one still frame.
        // Do not count normal buffering, a paused seek, or a hidden page as a stall.
        if (slot.paused || slot.seeking !== null || document.hidden || state.state !== 3 ||
            state.positionMs !== before.positionMs || !slot.data) slot.stillSince = null;
        else if (slot.stillSince == null) slot.stillSince = performance.now();
        else if (performance.now() - slot.stillSince > 3000) {
            failure(slot, Object.assign(Error('播放器时钟没有前进'), {stalled:true}));
            return;
        }
        if (!slot.data && !state.renderedFrames && !document.hidden && elapsed(slot) > 20000) {
            failure(slot, Error('原生播放器等待首帧超时'));
            return;
        }
        if (!slot.metadata && (state.durationMs > 0 || state.videoWidth > 0)) {
            slot.metadata = true; event(slot.node, 'loadedmetadata'); event(slot.node, 'durationchange');
        }
        if (!slot.data && state.renderedFrames > 0) {
            slot.data = true; slot.firstFrameMs = elapsed(slot); layout(); event(slot.node, 'loadeddata'); event(slot.node, 'canplay'); event(slot.node, 'canplaythrough');
        }
        if (slot.seeking !== null && state.pendingSeekMs == null && !state.restoringPausedFrame && Math.abs(state.positionMs / 1000 - slot.seeking) < 1) {
            slot.seeking = null; event(slot.node, 'seeked');
        }
        if (state.positionMs !== before.positionMs) event(slot.node, 'timeupdate');
        if (state.state === 7 || state.presentationError || state.seekError) {
            if (!slot.error) failure(slot, Error(state.presentationError || state.seekError || '原生解码失败'));
        } else if (state.state === 6 && !slot.ended) {
            slot.ended = true;
            if (slot.node.loop) { slot.node.currentTime = 0; void slot.node.play().catch(error => failure(slot, error)); }
            else { slot.paused = true; event(slot.node, 'ended'); }
        } else if (state.state === 3 && before.state !== 3) event(slot.node, 'playing');
    }
    function bounds(slot) {
        const node = slot.node, r = node.getBoundingClientRect();
        let visible = !document.hidden && !!node.getClientRects().length, opacity = 1;
        for (let p = node; p && p instanceof Element; p = p.parentElement) {
            const style = getComputedStyle(p);
            if (style.visibility === 'hidden' || style.display === 'none') visible = false;
            opacity *= Number(style.opacity || 1);
        }
        // Native planes must not cover another modal, toolbar or context menu.
        const top = document.elementFromPoint(Math.max(0, Math.min(innerWidth - 1, r.x + r.width / 2)), Math.max(0, Math.min(innerHeight - 1, r.y + r.height / 2)));
        if (top && top !== node && !node.contains(top) && !top.contains(node) && !top.closest('.rh-native-media-controls')) visible = false;
        const x = Math.max(0, r.x), y = Math.max(0, r.y), width = Math.max(1, Math.min(innerWidth, r.right) - x), height = Math.max(1, Math.min(innerHeight, r.bottom) - y);
        if (r.bottom <= 0 || r.right <= 0 || r.y >= innerHeight || r.x >= innerWidth) visible = false;
        const nativeToolbar = slot.toolbar && node.dataset.rhCustomControls !== '1';
        if (slot.toolbar) {
            Object.assign(slot.toolbar.style, {left: x + 'px', top: Math.max(y, Math.min(innerHeight - 38, r.bottom - 38)) + 'px', width: width + 'px', display: visible && nativeToolbar ? 'flex' : 'none'});
        }
        return {key: slot.key, revision: slot.revision, expectedInput: slot.input, x, y, width,
            height: Math.max(1, height - (nativeToolbar ? 38 : 0)), visible, opacity, viewportWidth: innerWidth,
            rotation: node.classList.contains('rotated') ? 90 : 0};
    }
    // Geometry is event driven, independent from the playback clock. Multiple
    // scroll/resize/mutation records share one layout read and one bounds IPC.
    const resize = new ResizeObserver(layout);
    function layout() {
        if (closed || frame || !nativeSlots().length) return;
        frame = requestAnimationFrame(async () => {
            frame = 0;
            const active = nativeSlots().filter(s => s.input);
            const items = active.map(bounds).filter((item, i) => {
                const key = JSON.stringify(item);
                if (active[i].geometry === key) return false;
                active[i].geometry = key;
                return true;
            });
            if (items.length) try { await driver.request('bounds', {items}); }
            catch (error) { for (const s of active) if (live(s)) failure(s, error); }
        });
    }
    function progress(slot) {
        if (!slot.toolbar) return;
        const icon = slot.paused ? '▶' : 'Ⅱ';
        if (slot.playButton.textContent !== icon) slot.playButton.textContent = icon;
        if (!slot.seekBarDragging) slot.seekBar.value = String(slot.state.durationMs > 0 ? slot.state.positionMs / slot.state.durationMs * 1000 : 0);
    }
    async function tick() {
        timer = null;
        if (polling || closed || !nativeSlots().length) return;
        polling = true;
        const active = nativeSlots();
        try {
            for (const row of await driver.request('state', {})) {
                const slot = slots.get(row.key);
                if (slot && row.revision === slot.revision) update(slot, row.state);
            }
        } catch (error) { for (const slot of active) failure(slot, error); }
        finally { polling = false; schedule(); }
    }
    function schedule() {
        if (timer || polling || closed) return;
        if (nativeSlots().some(s => !s.paused || !s.data || s.seeking !== null))
            timer = setTimeout(tick, document.hidden ? 1000 : 180);
    }
    function controls(slot) {
        // These controls also have regular DOM events and are enumerable via RHVideo.ui.
        const bar = document.createElement('div'); bar.className = 'rh-native-media-controls'; bar.style.display='none';
        const play = document.createElement('button'); play.type = 'button'; play.setAttribute('aria-label', '播放或暂停');
        play.addEventListener('click', () => { if (slot.paused) void slot.node.play().catch(error => failure(slot, error)); else slot.node.pause(); });
        const seek = document.createElement('input'); seek.type = 'range'; seek.min = 0; seek.max = 1000; seek.value = 0; seek.setAttribute('aria-label', '播放进度');
        const dragStart = () => { slot.seekBarDragging = true; };
        const dragEnd = () => { slot.seekBarDragging = false; };
        for (const ev of ['pointerdown', 'mousedown', 'touchstart', 'input']) seek.addEventListener(ev, dragStart);
        for (const ev of ['pointerup', 'pointercancel', 'mouseup', 'touchend', 'blur']) seek.addEventListener(ev, dragEnd);
        seek.addEventListener('change', () => {
            slot.seekBarDragging = false;
            if (slot.state.durationMs > 0) slot.node.currentTime = Number(seek.value) / 1000 * slot.state.durationMs / 1000;
            seek.blur();
        });
        const full = document.createElement('button'); full.type = 'button'; full.textContent = '⛶'; full.setAttribute('aria-label', '全屏');
        full.addEventListener('click', () => { void (document.fullscreenElement ? document.exitFullscreen() : slot.node.parentElement.requestFullscreen()).catch(error => failure(slot, error)); });
        const rotate = document.createElement('button'); rotate.type = 'button'; rotate.textContent = '↻'; rotate.setAttribute('aria-label', '旋转视频');
        rotate.setAttribute('aria-pressed', String(window.RHVideoControls?.rotationEnabled(slot.node) || false));
        rotate.addEventListener('click', () => rotate.setAttribute('aria-pressed', String(window.RHVideoControls.toggleRotation(slot.node))));
        bar.append(play, seek, rotate, full); document.body.append(bar); slot.toolbar = bar; slot.playButton = play; slot.seekBar = seek;
    }
    function bindNative(slot) {
        function property(name, get, set) {
            slot.properties.push(name);
            Object.defineProperty(slot.node, name, {configurable:true, get:() => get(slot),
                ...(set ? {set:value => set(slot, value)} : {})});
        }
        property('src', s => s.src, (s, v) => open(s.node, v));
        property('currentSrc', s => s.src);
        property('paused', s => s.paused);
        property('ended', s => s.ended);
        property('error', s => s.error);
        property('readyState', s => s.data ? 4 : s.metadata ? 1 : 0);
        property('networkState', s => s.error ? 3 : s.src ? s.data ? 1 : 2 : 0);
        property('duration', s => s.state.durationMs > 0 ? s.state.durationMs / 1000 : NaN);
        property('currentTime', s => s.seeking ?? (s.state.positionMs || 0) / 1000, (s, value) => {
            if (!Number.isFinite(Number(value)) || value < 0) throw new TypeError('Invalid media time');
            s.seeking = Number(value); s.ended = false; event(s.node, 'seeking');
            void send(s, 'seek', Math.round(value * 1000)).catch(error => failure(s, error));
        });
        property('seeking', s => s.seeking !== null);
        property('volume', s => s.volume, (s, value) => { if (!(value >= 0 && value <= 1)) throw new RangeError('Volume must be 0–1'); s.volume = Number(value); void send(s, 'volume', nativeVolume(s)).catch(error => failure(s, error)); event(s.node, 'volumechange'); });
        property('muted', s => s.muted, (s, value) => { s.muted = !!value; void send(s, 'volume', nativeVolume(s)).catch(error => failure(s, error)); event(s.node, 'volumechange'); });
        property('playbackRate', s => s.rate, (s, value) => { if (!(value >= .25 && value <= 4)) throw new RangeError('Rate must be .25–4'); s.rate = Number(value); void send(s, 'rate', value).catch(error => failure(s, error)); event(s.node, 'ratechange'); });
        property('videoWidth', s => s.state.sourceWidth || s.state.videoWidth || 0);
        property('videoHeight', s => s.state.sourceHeight || s.state.videoHeight || 0);
        function method(name, value) {
            slot.properties.push(name);
            Object.defineProperty(slot.node, name, {configurable:true, value});
        }
        method('play', () => {
            slot.paused = false; slot.ended = false; event(slot.node, 'play');
            return send(slot, 'resume');
        });
        method('pause', () => {
            slot.paused = true; event(slot.node, 'pause');
            void send(slot, 'pause').catch(error => failure(slot, error));
        });
        method('load', () => open(slot.node, slot.src));
    }
    const observer = new MutationObserver(records => {
        if (!slots.size) return;
        for (const slot of [...slots.values()]) if (!slot.node.isConnected) retire(slot);
        if (records.some(r => !r.target.closest?.('.rh-native-media-controls') &&
            (r.type === 'attributes' || [...r.addedNodes,...r.removedNodes].some(n => n.nodeType === 1)))) layout();
    });
    observer.observe(document.body, {subtree:true, childList:true, attributes:true, attributeFilter:['class','style','hidden','open']});
    window.addEventListener('pagehide', () => {
        closed = true; clearTimeout(timer); cancelAnimationFrame(frame); observer.disconnect(); resize.disconnect();
        for (const slot of slots.values()) retire(slot);
    });
    window.addEventListener('resize', layout);
    for (const name of ['scroll','transitionend','animationend','fullscreenchange','visibilitychange'])
        document.addEventListener(name, layout, true);
    window.addEventListener('rhvideo-session', () => { for (const slot of slots.values()) retire(slot); });
    function snapshot() {
        return [...slots.values()].map(s => {
            const v = s.node;
            const state = s.native ? s.state : {engine:'HTMLVideoElement', state:v.ended ? 6 : v.paused ? 4 : 3,
                positionMs:Math.round(v.currentTime * 1000), durationMs:Math.round(v.duration * 1000) || 0,
                videoWidth:v.videoWidth, videoHeight:v.videoHeight, renderedFrames:v.getVideoPlaybackQuality?.().totalVideoFrames || 0};
            return {key:s.key, revision:s.revision, elementId:v.id, src:s.src, input:s.input || s.key, error:s.error,
                firstFrameMs:s.firstFrameMs ?? null, fallback:s.fallback, state};
        });
    }
    function setPageVolume(value) {
        const next = Number(value);
        if (!Number.isFinite(next)) return;
        pageScale = Math.min(1, Math.max(0, next));
        for (const s of nativeSlots()) {
            void send(s, 'volume', nativeVolume(s)).catch(error => failure(s, error));
        }
    }
    function setVideoGain(node, value) {
        const next = Number(value);
        const gain = Number.isFinite(next) && next > 0 ? Math.min(2, Math.max(0.25, next)) : 1;
        if (node?.dataset) node.dataset.rhvideoLoudnessGain = String(gain);
        const s = node && elements.get(node);
        if (s && s.native && !s.retired) {
            s.gain = gain;
            void send(s, 'volume', nativeVolume(s)).catch(error => failure(s, error));
        }
    }
    window.RHVideoNativeMedia = Object.freeze({open, snapshot, setPageVolume, setVideoGain});
})();
