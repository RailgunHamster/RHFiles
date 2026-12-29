/* Custom HTML5 Video Player Controls for RHVideo
 * Replaces browser native <video controls> so every option (seek, play/pause,
 * ±5s, speed pills, loop, volume, PiP, download, fullscreen) is directly
 * exposed on the bar with zero ⋮ overflow menu and full wheel-event isolation.
 */
(() => {
    'use strict';

    const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
    const instances = new WeakMap();
    const autoplayRequests = new WeakMap();
    const rotations = new WeakMap();

    const ICONS = {
        play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.14v13.72a1 1 0 0 0 1.53.85l10.8-6.86a1 1 0 0 0 0-1.7L9.53 4.29A1 1 0 0 0 8 5.14Z"/></svg>',
        pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="4" width="4.5" height="16" rx="1.2"/><rect x="13.5" y="4" width="4.5" height="16" rx="1.2"/></svg>',
        volHigh: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9v6h4l5 4V5L7 9H3Zm13.5 3a4.5 4.5 0 0 0-2.5-4.03v8.05A4.48 4.48 0 0 0 16.5 12ZM14 3.23v2.06a7 7 0 0 1 0 13.42v2.06a9 9 0 0 0 0-17.54Z"/></svg>',
        volLow: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9v6h4l5 4V5L7 9H3Zm13.5 3a4.5 4.5 0 0 0-2.5-4.03v8.05A4.48 4.48 0 0 0 16.5 12Z"/></svg>',
        volMute: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16.5 12a4.5 4.5 0 0 0-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63ZM19 12c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.8 8.8 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71ZM4.27 3 3 4.27 7.73 9H3v6h4l5 4v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3ZM12 5 9.91 7.09 12 9.18V5Z"/></svg>',
        loop: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7h10v3l4-4-4-4v3H5v6h2V7Zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4Z"/></svg>',
        rotate: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17.65 6.35A8 8 0 1 0 19.73 14h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35Z"/></svg>',
        pip: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 11h-8v6h8v-6Zm4 8V5a2 2 0 0 0-2-2H3a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h18a2 2 0 0 0 2-2Zm-2 0H3V5h18v14Z"/></svg>',
        download: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 20h14v-2H5v2Zm7-18v10.17l3.59-3.58L17 10l-5 5-5-5 1.41-1.41L11 12.17V2h1Z"/></svg>',
        fsEnter: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 14H5v5h5v-2H7v-3Zm-2-4h2V7h3V5H5v5Zm12 7h-3v2h5v-5h-2v3ZM14 5v2h3v3h2V5h-5Z"/></svg>',
        fsExit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 16h3v3h2v-5H5v2Zm3-8H5v2h5V5H8v3Zm6 11h2v-3h3v-2h-5v5Zm2-11V5h-2v5h5V8h-3Z"/></svg>',
    };

    function fmtTime(sec) {
        if (!Number.isFinite(sec) || sec < 0) return '0:00';
        const s = Math.floor(sec);
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        const r = s % 60;
        if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
        return `${m}:${String(r).padStart(2, '0')}`;
    }

    function cancelAutoplay(video, paused = false) {
        const request = autoplayRequests.get(video);
        if (!request?.pending) return;
        request.pending = false;
        request.controller.abort();
        clearTimeout(request.retryTimer);
        video.autoplay = false;
        sync(video);
        if (paused) request.onPaused?.();
    }

    function playbackRequested(video) {
        return Boolean(autoplayRequests.get(video)?.pending) || (!video.paused && !video.ended);
    }

    function togglePlayback(video) {
        if (playbackRequested(video)) {
            cancelAutoplay(video, true);
            video.pause();
            return Promise.resolve();
        }
        const previous = autoplayRequests.get(video);
        if (previous && video.readyState < 2) return startAutoplay(video, previous.options);
        return video.play();
    }

    function startAutoplay(video, options = {}) {
        cancelAutoplay(video);
        video.autoplay = true;
        const request = { controller: new AbortController(), revision: 0, readyAttempted: false,
            abortRetries: 0, onPaused: options.onPaused, mutedFallback: false, pending: true, options };
        autoplayRequests.set(video, request);
        const { signal } = request.controller;
        const active = () => request.pending && autoplayRequests.get(video) === request && video.isConnected && !video.error;
        function attempt() {
            if (!active()) return Promise.resolve();
            const revision = ++request.revision;
            return Promise.resolve(video.play()).catch(error => {
                if (!active() || revision !== request.revision) return;
                if (error.name === 'AbortError') {
                    // A source change or a seek can cancel play before data is
                    // ready. Keep the request until a readiness event arrives.
                    if (video.readyState >= 2 && request.abortRetries < 2) {
                        request.abortRetries++;
                        request.retryTimer = setTimeout(attempt, 100);
                    }
                    return;
                }
                if (error.name === 'NotAllowedError' && !video.muted) {
                    video.muted = true;
                    request.mutedFallback = true;
                    return attempt();
                }
                cancelAutoplay(video);
                options.onError?.(error);
            });
        }
        function onReady() {
            if (!active()) return;
            if (!request.readyAttempted || video.paused) {
                request.readyAttempted = true;
                clearTimeout(request.retryTimer);
                attempt();
            }
        }
        video.addEventListener('loadeddata', onReady, { signal });
        video.addEventListener('canplay', onReady, { signal });
        video.addEventListener('playing', () => {
            cancelAutoplay(video);
            if (request.mutedFallback) options.onMuted?.();
        }, { signal });
        video.addEventListener('error', () => cancelAutoplay(video), { signal });
        // The native media adapter's pause event signifies an explicit pause.
        video.addEventListener('pause', () => {
            if (video.dataset.rhvideoNativeMedia === 'true') cancelAutoplay(video, true);
        }, { signal });
        sync(video);
        return attempt();
    }

    function rotationEnabled(video) {
        return rotations.has(video);
    }

    function shouldRotate(video) {
        const host = video.parentElement;
        const width = video.videoWidth;
        const height = video.videoHeight;
        if (!host || !width || !height || !host.clientWidth || !host.clientHeight) return false;
        const container = host.clientWidth / host.clientHeight;
        const aspect = width / height;
        const normal = Math.min(container / aspect, aspect / container);
        const turned = Math.min(container * aspect, 1 / (container * aspect));
        return turned > normal * 1.05;
    }

    function refreshRotation(video) {
        const host = video.parentElement;
        if (!host) return;
        const turned = rotationEnabled(video) && shouldRotate(video);
        const changed = video.classList.contains('rotated') !== turned;
        video.classList.toggle('rotated', turned);
        host.classList.toggle('rh-video-rotation-host', Boolean(host.querySelector(':scope > video.rotated')));
        const inst = instances.get(video);
        inst?.refreshRotation?.();
        if (changed) inst?.onRotationLayout?.();
    }

    function setRotation(video, enabled) {
        if (!video) return false;
        const existing = rotations.get(video);
        if (enabled && !existing) {
            const controller = new AbortController();
            const refresh = () => video.isConnected ? refreshRotation(video) : setRotation(video, false);
            const observer = new ResizeObserver(refresh);
            if (video.parentElement) observer.observe(video.parentElement);
            video.addEventListener('loadedmetadata', refresh, { signal: controller.signal });
            video.addEventListener('resize', refresh, { signal: controller.signal });
            rotations.set(video, { observer, controller });
        } else if (!enabled && existing) {
            rotations.delete(video);
            existing.observer.disconnect();
            existing.controller.abort();
        }
        refreshRotation(video);
        return rotationEnabled(video);
    }

    function toggleRotation(video) {
        const enabled = setRotation(video, !rotationEnabled(video));
        instances.get(video)?.onRotationChange?.(enabled);
        return enabled;
    }

    function detach(video) {
        if (!video) return;
        cancelAutoplay(video);
        autoplayRequests.delete(video);
        setRotation(video, false);
        const inst = instances.get(video);
        if (!inst) return;
        clearTimeout(inst.hideTimer);
        inst.abort.abort();
        inst.bar.remove();
        delete video.dataset.rhCustomControls;
        instances.delete(video);
    }

    function sync(video) {
        const inst = instances.get(video);
        if (inst) inst.refreshAll();
    }

    function attach(video, options = {}) {
        if (!(video instanceof HTMLVideoElement)) return null;
        // Skip if Cordis native media host is actively driving this element
        if (window.RHVideoHost?.media && video.closest?.('.rh-native-media')) return null;

        detach(video);

        const host = options.host || video.parentElement;
        if (!host) return null;

        // Remove any stale bar left in the same host from a previous video element
        host.querySelectorAll(':scope > .rh-vc-bar').forEach(el => el.remove());

        video.controls = false;
        video.removeAttribute('controls');
        video.dataset.rhCustomControls = '1';
        host.classList.add('rh-vc-host');

        const bar = document.createElement('div');
        bar.className = 'rh-vc-bar is-visible';
        bar.setAttribute('role', 'group');
        bar.setAttribute('aria-label', '视频播放控制栏');

        const canPip = Boolean(document.pictureInPictureEnabled && !video.disablePictureInPicture);
        const allowDownload = options.allowDownload !== false;

        bar.innerHTML = `
            <div class="rh-vc-progress-wrap" role="slider" tabindex="0" aria-label="播放进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
                <div class="rh-vc-track">
                    <div class="rh-vc-buffered"></div>
                    <div class="rh-vc-filled"></div>
                    <div class="rh-vc-thumb"></div>
                </div>
                <div class="rh-vc-hover-time">0:00</div>
            </div>
            <div class="rh-vc-row">
                <div class="rh-vc-group">
                    <button type="button" class="rh-vc-btn rh-vc-btn-play" data-vc="play" title="播放 / 暂停 (空格)" aria-label="播放或暂停">${ICONS.play}</button>
                    <button type="button" class="rh-vc-btn rh-vc-btn-seek" data-vc="back5" title="后退 5 秒">-5s</button>
                    <button type="button" class="rh-vc-btn rh-vc-btn-seek" data-vc="fwd5" title="快进 5 秒">+5s</button>
                    <span class="rh-vc-time" data-vc="time">0:00 / 0:00</span>
                </div>
                <span class="rh-vc-spacer"></span>
                <div class="rh-vc-group">
                    <div class="rh-vc-speeds" role="group" aria-label="播放倍速">
                        ${SPEEDS.map(sp => `<button type="button" class="rh-vc-speed-btn" data-vc-speed="${sp}" title="倍速 ${sp}x">${sp}x</button>`).join('')}
                    </div>
                    <button type="button" class="rh-vc-btn" data-vc="loop" title="循环播放" aria-label="循环播放" aria-pressed="false">${ICONS.loop}</button>
                    <button type="button" class="rh-vc-btn" data-vc="rotate" title="旋转视频" aria-label="旋转视频" aria-pressed="false">${ICONS.rotate}</button>
                    <div class="rh-vc-vol-wrap">
                        <button type="button" class="rh-vc-btn" data-vc="mute" title="静音 / 取消静音" aria-label="静音切换">${ICONS.volHigh}</button>
                        <input type="range" class="rh-vc-vol-slider" data-vc="vol" min="0" max="1" step="0.02" value="1" aria-label="视频音量" title="调整当前视频音量">
                    </div>
                    ${canPip ? `<button type="button" class="rh-vc-btn" data-vc="pip" title="画中画" aria-label="画中画">${ICONS.pip}</button>` : ''}
                    ${allowDownload ? `<button type="button" class="rh-vc-btn" data-vc="download" title="下载视频" aria-label="下载视频">${ICONS.download}</button>` : ''}
                    <button type="button" class="rh-vc-btn" data-vc="fs" title="全屏播放" aria-label="全屏播放">${ICONS.fsEnter}</button>
                </div>
            </div>
        `;
        host.appendChild(bar);

        const abort = new AbortController();
        const sig = { signal: abort.signal };

        const progressWrap = bar.querySelector('.rh-vc-progress-wrap');
        const bufferedEl = bar.querySelector('.rh-vc-buffered');
        const filledEl = bar.querySelector('.rh-vc-filled');
        const thumbEl = bar.querySelector('.rh-vc-thumb');
        const hoverTimeEl = bar.querySelector('.rh-vc-hover-time');
        const playBtn = bar.querySelector('[data-vc="play"]');
        const timeEl = bar.querySelector('[data-vc="time"]');
        const loopBtn = bar.querySelector('[data-vc="loop"]');
        if (options.loopTitle) {
            loopBtn.title = options.loopTitle;
            loopBtn.setAttribute('aria-label', options.loopTitle);
        }
        const rotateBtn = bar.querySelector('[data-vc="rotate"]');
        const muteBtn = bar.querySelector('[data-vc="mute"]');
        const volSlider = bar.querySelector('[data-vc="vol"]');
        const pipBtn = bar.querySelector('[data-vc="pip"]');
        const dlBtn = bar.querySelector('[data-vc="download"]');
        const fsBtn = bar.querySelector('[data-vc="fs"]');
        const speedBtns = Array.from(bar.querySelectorAll('[data-vc-speed]'));

        let dragPointerId = null;
        let lastNonZeroVol = Number.isFinite(video.volume) && video.volume > 0 ? video.volume : 1;

        const inst = {
            video,
            host,
            bar,
            abort,
            hideTimer: null,
            refreshAll: null,
            onRotationChange: options.onRotationChange,
            onRotationLayout: options.onRotationLayout,
        };

        // 1) Completely isolate wheel, pointer, and click events on the control bar
        bar.addEventListener('wheel', e => {
            e.preventDefault();
            e.stopPropagation();
        }, { signal: abort.signal, passive: false });

        // Pointer capture doesn't also capture TouchEvents. Never forward the
        // end of a control gesture to a viewer that didn't receive its start.
        for (const evName of ['pointerdown', 'pointerup', 'pointercancel', 'mousedown', 'mouseup',
            'touchstart', 'touchmove', 'touchend', 'touchcancel', 'click', 'dblclick']) {
            bar.addEventListener(evName, e => {
                e.stopPropagation();
            }, sig);
        }

        // 2) Auto-hide visibility logic
        function showBar(autoHide = true) {
            clearTimeout(inst.hideTimer);
            bar.classList.add('is-visible');
            if (autoHide && !video.paused && !video.ended && dragPointerId === null) {
                inst.hideTimer = setTimeout(() => {
                    if (!video.paused && !video.ended && dragPointerId === null && !bar.matches(':hover')) {
                        bar.classList.remove('is-visible');
                    }
                }, 2600);
            }
        }

        host.addEventListener('pointermove', () => showBar(true), { signal: abort.signal, passive: true });
        host.addEventListener('pointerdown', () => showBar(true), { signal: abort.signal, passive: true });
        host.addEventListener('pointerleave', event => {
            // Releasing a finger isn't a mouse leaving the player.
            if (event.pointerType === 'touch') return;
            if (!video.paused && !video.ended && dragPointerId === null) {
                clearTimeout(inst.hideTimer);
                inst.hideTimer = setTimeout(() => {
                    if (!video.paused && !video.ended && dragPointerId === null && !bar.matches(':hover')) {
                        bar.classList.remove('is-visible');
                    }
                }, 600);
            }
        }, sig);

        // 3) UI Sync functions
        function updatePlayState() {
            const playing = playbackRequested(video);
            playBtn.innerHTML = playing ? ICONS.pause : ICONS.play;
            playBtn.setAttribute('aria-label', playing ? '暂停' : '播放');
            if (!playing) showBar(false);
            else showBar(true);
        }

        function updateTimeAndProgress(overrideTime = null) {
            const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
            const cur = overrideTime !== null ? overrideTime : (Number.isFinite(video.currentTime) ? video.currentTime : 0);
            const pct = dur > 0 ? Math.max(0, Math.min(100, (cur / dur) * 100)) : 0;
            filledEl.style.width = pct + '%';
            thumbEl.style.left = pct + '%';
            progressWrap.setAttribute('aria-valuenow', String(Math.round(pct)));
            timeEl.textContent = `${fmtTime(cur)} / ${fmtTime(dur)}`;
        }

        function updateBuffered() {
            const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
            if (!dur || !video.buffered || !video.buffered.length) {
                bufferedEl.style.width = '0%';
                return;
            }
            const cur = video.currentTime || 0;
            let end = 0;
            for (let i = 0; i < video.buffered.length; i++) {
                if (video.buffered.start(i) <= cur + 0.5 && video.buffered.end(i) >= end) {
                    end = video.buffered.end(i);
                }
            }
            if (!end) end = video.buffered.end(video.buffered.length - 1);
            bufferedEl.style.width = Math.max(0, Math.min(100, (end / dur) * 100)) + '%';
        }

        function updateVolume() {
            const vol = Number.isFinite(video.volume) ? video.volume : 1;
            const muted = Boolean(video.muted) || vol <= 0.001;
            if (!muted && vol > 0) lastNonZeroVol = vol;
            volSlider.value = String(muted ? 0 : vol);
            muteBtn.innerHTML = muted ? ICONS.volMute : (vol < 0.5 ? ICONS.volLow : ICONS.volHigh);
            muteBtn.setAttribute('aria-label', muted ? '取消静音' : '静音');
        }

        function updateSpeed() {
            const rate = Number(video.playbackRate || 1);
            for (const btn of speedBtns) {
                const sp = Number(btn.dataset.vcSpeed);
                const active = Math.abs(sp - rate) < 0.01;
                btn.classList.toggle('is-active', active);
                btn.setAttribute('aria-pressed', String(active));
            }
        }

        function updateLoop() {
            const on = typeof options.getLoop === 'function' ? Boolean(options.getLoop()) : Boolean(video.loop);
            loopBtn.classList.toggle('is-active', on);
            loopBtn.setAttribute('aria-pressed', String(on));
        }

        function updateRotate() {
            const enabled = rotationEnabled(video);
            rotateBtn.classList.toggle('is-active', enabled);
            rotateBtn.setAttribute('aria-pressed', String(enabled));
            rotateBtn.title = enabled ? '关闭旋转' : '旋转视频';
        }
        inst.refreshRotation = updateRotate;

        function updateFullscreen() {
            const active = document.fullscreenElement === host || document.fullscreenElement === video;
            fsBtn.innerHTML = active ? ICONS.fsExit : ICONS.fsEnter;
            fsBtn.title = active ? '退出全屏' : '全屏播放';
        }

        function refreshAll() {
            updatePlayState();
            updateTimeAndProgress();
            updateBuffered();
            updateVolume();
            updateSpeed();
            updateLoop();
            updateRotate();
            updateFullscreen();
        }
        inst.refreshAll = refreshAll;

        // 4) Progress bar scrubbing (pointer drag + hover preview)
        function ratioFromClientX(clientX) {
            const rect = progressWrap.getBoundingClientRect();
            if (!rect.width) return 0;
            return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        }

        function seekToClientX(clientX, previewOnly = false) {
            const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
            const ratio = ratioFromClientX(clientX);
            if (dur > 0) {
                const target = ratio * dur;
                // Preview touch drags locally. Seeking through the end of a
                // playlist item during a drag would advance to the next video.
                if (!previewOnly) video.currentTime = target;
                updateTimeAndProgress(target);
            }
        }

        progressWrap.addEventListener('pointerdown', e => {
            if (e.button !== 0 || dragPointerId !== null || (e.pointerType === 'touch' && !e.isPrimary)) return;
            e.preventDefault();
            e.stopPropagation();
            dragPointerId = e.pointerId;
            bar.classList.add('is-dragging');
            try { progressWrap.setPointerCapture(e.pointerId); } catch (_) {}
            seekToClientX(e.clientX, e.pointerType === 'touch');
        }, sig);

        progressWrap.addEventListener('touchmove', e => {
            // Don't let a quick seek start a fling that cancels the next tap.
            if (dragPointerId !== null && e.cancelable) e.preventDefault();
        }, { signal: abort.signal, passive: false });

        progressWrap.addEventListener('pointermove', e => {
            if (dragPointerId !== null && e.pointerId !== dragPointerId) return;
            const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
            const ratio = ratioFromClientX(e.clientX);
            if (dur > 0) {
                const rect = progressWrap.getBoundingClientRect();
                hoverTimeEl.textContent = fmtTime(ratio * dur);
                hoverTimeEl.style.left = Math.max(18, Math.min(rect.width - 18, ratio * rect.width)) + 'px';
                hoverTimeEl.classList.add('is-shown');
            }
            if (dragPointerId !== null) {
                e.preventDefault();
                seekToClientX(e.clientX, e.pointerType === 'touch');
            }
        }, sig);

        const endDrag = e => {
            if (dragPointerId !== e.pointerId) return;
            dragPointerId = null;
            bar.classList.remove('is-dragging');
            if (e.pointerType === 'touch') {
                hoverTimeEl.classList.remove('is-shown');
                if (e.type === 'pointerup') seekToClientX(e.clientX);
                else updateTimeAndProgress();
            }
            try { progressWrap.releasePointerCapture(e.pointerId); } catch (_) {}
            showBar(true);
        };
        progressWrap.addEventListener('pointerup', endDrag, sig);
        progressWrap.addEventListener('pointercancel', endDrag, sig);
        progressWrap.addEventListener('lostpointercapture', endDrag, sig);
        progressWrap.addEventListener('pointerleave', () => {
            if (dragPointerId === null) hoverTimeEl.classList.remove('is-shown');
        }, sig);

        progressWrap.addEventListener('keydown', e => {
            if (!Number.isFinite(video.duration) || video.duration <= 0) return;
            if (e.key === 'ArrowLeft') {
                e.preventDefault();
                e.stopPropagation();
                video.currentTime = Math.max(0, (video.currentTime || 0) - 5);
            } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                e.stopPropagation();
                video.currentTime = Math.min(video.duration, (video.currentTime || 0) + 5);
            }
        }, sig);

        // 5) Button actions
        function togglePlay() {
            togglePlayback(video).catch(() => {});
        }

        playBtn.addEventListener('click', togglePlay, sig);

        bar.querySelector('[data-vc="back5"]').addEventListener('click', () => {
            video.currentTime = Math.max(0, (video.currentTime || 0) - 5);
            updateTimeAndProgress();
        }, sig);

        bar.querySelector('[data-vc="fwd5"]').addEventListener('click', () => {
            const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
            video.currentTime = Math.min(dur, (video.currentTime || 0) + 5);
            updateTimeAndProgress();
        }, sig);

        for (const btn of speedBtns) {
            btn.addEventListener('click', () => {
                const sp = Number(btn.dataset.vcSpeed);
                if (!Number.isFinite(sp) || sp <= 0) return;
                video.playbackRate = sp;
                updateSpeed();
                if (typeof options.onSpeedChange === 'function') options.onSpeedChange(sp);
            }, sig);
        }

        loopBtn.addEventListener('click', () => {
            const on = typeof options.getLoop === 'function' ? !options.getLoop() : !video.loop;
            if (typeof options.getLoop !== 'function') video.loop = on;
            if (typeof options.onLoopChange === 'function') options.onLoopChange(on);
            updateLoop();
        }, sig);
        rotateBtn.addEventListener('click', () => toggleRotation(video), sig);

        muteBtn.addEventListener('click', () => {
            if (video.muted || video.volume <= 0.001) {
                video.muted = false;
                if (video.volume <= 0.001) video.volume = Math.max(0.2, lastNonZeroVol || 1);
            } else {
                lastNonZeroVol = video.volume;
                video.muted = true;
            }
            updateVolume();
        }, sig);

        volSlider.addEventListener('input', () => {
            const v = Math.max(0, Math.min(1, parseFloat(volSlider.value) || 0));
            video.muted = v <= 0.001;
            video.volume = v;
            if (v > 0.001) lastNonZeroVol = v;
            updateVolume();
        }, sig);

        if (pipBtn) {
            pipBtn.addEventListener('click', async () => {
                try {
                    if (document.pictureInPictureElement === video) {
                        await document.exitPictureInPicture();
                    } else if (document.pictureInPictureEnabled) {
                        await video.requestPictureInPicture();
                    }
                } catch (_) {}
            }, sig);
        }

        if (dlBtn) {
            dlBtn.addEventListener('click', () => {
                const src = options.downloadUrl || video.currentSrc || video.src;
                if (!src) return;
                const a = document.createElement('a');
                a.href = src;
                a.download = options.downloadName || '';
                a.rel = 'noopener';
                document.body.appendChild(a);
                a.click();
                a.remove();
            }, sig);
        }

        async function toggleFullscreen() {
            try {
                if (document.fullscreenElement === host || document.fullscreenElement === video) {
                    await document.exitFullscreen();
                } else if (host.requestFullscreen) {
                    await host.requestFullscreen();
                } else if (video.requestFullscreen) {
                    await video.requestFullscreen();
                }
            } catch (_) {}
        }

        fsBtn.addEventListener('click', () => void toggleFullscreen(), sig);

        // 6) Clicking directly on the video frame toggles play/pause; dblclick toggles fullscreen
        video.addEventListener('click', e => {
            if (typeof options.canClickToggle === 'function' && !options.canClickToggle(e)) return;
            const outsideCheck = options.isPointOutside || window.isPointOutsideMediaElement;
            if (typeof outsideCheck === 'function' && outsideCheck(video, e.clientX, e.clientY)) return;
            togglePlay();
        }, sig);

        video.addEventListener('dblclick', e => {
            if (typeof options.canClickToggle === 'function' && !options.canClickToggle(e)) return;
            const outsideCheck = options.isPointOutside || window.isPointOutsideMediaElement;
            if (typeof outsideCheck === 'function' && outsideCheck(video, e.clientX, e.clientY)) return;
            e.preventDefault();
            e.stopPropagation();
            void toggleFullscreen();
        }, sig);

        // 7) Bind media events
        video.addEventListener('play', updatePlayState, sig);
        video.addEventListener('playing', updatePlayState, sig);
        video.addEventListener('pause', updatePlayState, sig);
        video.addEventListener('ended', updatePlayState, sig);
        video.addEventListener('timeupdate', () => { if (dragPointerId === null) updateTimeAndProgress(); }, sig);
        video.addEventListener('loadedmetadata', () => { updateTimeAndProgress(); updateBuffered(); updateSpeed(); updateLoop(); updateVolume(); }, sig);
        video.addEventListener('durationchange', () => updateTimeAndProgress(), sig);
        video.addEventListener('progress', updateBuffered, sig);
        video.addEventListener('volumechange', updateVolume, sig);
        video.addEventListener('ratechange', updateSpeed, sig);
        document.addEventListener('fullscreenchange', updateFullscreen, sig);

        instances.set(video, inst);
        setRotation(video, Boolean(options.rotation));
        refreshAll();
        return inst;
    }

    window.RHVideoControls = { attach, detach, sync, startAutoplay, cancelAutoplay, playbackRequested, togglePlayback,
        setRotation, toggleRotation, rotationEnabled, shouldRotate, refreshRotation };
})();
