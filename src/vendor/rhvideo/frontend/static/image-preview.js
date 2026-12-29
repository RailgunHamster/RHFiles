/* Shared image preview. Existing galleries can keep their own interactions. */
(() => {
    'use strict';
    let dialog, image, returnFocus, sequence, swipe, browseSource, browseItem, escapeHeld = false;
    let lastWheel = -Infinity, ignoreClickUntil = 0;
    function ensureDialog() {
        if (dialog) return;
        dialog = document.createElement('dialog');
        dialog.id = 'image-preview';
        dialog.setAttribute('aria-label', '全屏图片预览');
        dialog.innerHTML = `<img alt="" decoding="async" draggable="false">
            <div class="image-preview-status" role="status">正在加载预览…</div>
            <button type="button" class="image-preview-close" aria-label="关闭图片预览" autofocus>×</button>
            <button type="button" class="image-preview-nav" data-image-preview-step="-1" aria-label="上一张" hidden>‹</button>
            <button type="button" class="image-preview-nav" data-image-preview-step="1" aria-label="下一张" hidden>›</button>
            <div class="image-preview-caption"><span class="image-preview-title"></span><span>点击任意位置或按 <kbd>ESC</kbd> 关闭</span></div>`;
        document.body.appendChild(dialog);
        image = dialog.querySelector('img');
        image.onload = () => { if (dialog.open) dialog.classList.remove('is-loading', 'is-error'); };
        image.onerror = () => {
            if (!dialog.open) return;
            dialog.classList.remove('is-loading'); dialog.classList.add('is-error');
            dialog.querySelector('.image-preview-status').textContent = '预览图暂时无法加载';
        };
        dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
        dialog.querySelectorAll('[data-image-preview-step]').forEach(button => {
            button.addEventListener('click', () => step(Number(button.dataset.imagePreviewStep)));
        });
        dialog.addEventListener('wheel', event => {
            const delta = event.deltaY || event.deltaX;
            if (!sequence || event.ctrlKey || !delta) return;
            event.preventDefault();
            if (performance.now() - lastWheel < 220) return;
            lastWheel = performance.now();
            step(Math.sign(delta));
        }, { passive: false });
        image.addEventListener('pointerdown', event => {
            if (sequence && event.isPrimary && event.pointerType === 'touch') {
                swipe = { id: event.pointerId, x: event.clientX, y: event.clientY };
                image.setPointerCapture(event.pointerId);
            }
        });
        image.addEventListener('pointercancel', () => { swipe = null; });
        image.addEventListener('pointerup', event => {
            if (swipe?.id !== event.pointerId) return;
            const dx = event.clientX - swipe.x, dy = event.clientY - swipe.y;
            swipe = null;
            const delta = Math.abs(dx) > Math.abs(dy) ? dx : dy;
            if (Math.abs(delta) < 42) return;
            ignoreClickUntil = performance.now() + 400;
            step(-Math.sign(delta));
        });
    }
    function close() {
        if (!dialog?.open) return;
        sequence?.pending?.abort();
        dialog.classList.remove('is-navigating', 'is-navigation-error');
        dialog.close();
        image.removeAttribute('src');
        image.alt = '';
        dialog.querySelector('.image-preview-title').textContent = '';
        document.documentElement.classList.remove('image-preview-open');
        document.body.classList.remove('image-preview-open');
        sequence = null; swipe = null;
        browseSource = null; browseItem = null;
        if (returnFocus?.isConnected && returnFocus.getClientRects().length) returnFocus.focus({preventScroll:true});
        returnFocus = null;
        window.dispatchEvent(new Event('rhimagepreviewclosed'));
    }
    function show(url, title) {
        dialog.querySelector('.image-preview-title').textContent = title;
        dialog.querySelector('.image-preview-status').textContent = '正在加载预览…';
        dialog.classList.remove('is-error'); dialog.classList.add('is-loading');
        image.alt = title; image.src = url;
    }
    async function step(delta) {
        if (!sequence) return;
        if (sequence.next) {
            const gallery = sequence;
            if (gallery.pending) return;
            const request = new AbortController();
            gallery.pending = request;
            dialog.classList.remove('is-navigation-error');
            dialog.classList.add('is-navigating');
            dialog.querySelector('.image-preview-status').textContent = '正在查找相邻图片…';
            try {
                const item = await gallery.next(delta, request.signal);
                if (!request.signal.aborted && sequence === gallery && item?.url) {
                    browseItem = item;
                    show(item.url, item.title || '图片预览');
                }
            } catch (error) {
                if (!request.signal.aborted && sequence === gallery) {
                    dialog.classList.add('is-navigation-error');
                    dialog.querySelector('.image-preview-status').textContent = '加载相邻图片失败，请重试';
                }
            } finally {
                if (sequence === gallery) {
                    gallery.pending = null;
                    dialog.classList.remove('is-navigating');
                }
            }
            return;
        }
        if (sequence.length < 2) return;
        sequence.index = (sequence.index + delta + sequence.length) % sequence.length;
        const item = sequence.itemAt(sequence.index);
        if (item?.url) {
            browseItem = item;
            show(item.url, item.title || '图片预览');
        }
    }
    function open(source, gallery) {
        const full = source.dataset.fullSrc;
        const url = full || source.currentSrc || source.getAttribute('src');
        if (!url || !full && source.complete && !source.naturalWidth) return;
        ensureDialog();
        returnFocus = source.closest('button, a, [tabindex]') || document.activeElement;
        const title = source.alt || source.closest('[data-image-preview]')?.dataset.previewTitle
            || source.closest('.tc-item, .video-card, .screenshot-item')?.querySelector('strong, h3, .fname')?.textContent || '图片预览';
        sequence = gallery?.length > 1 || gallery?.next ? { ...gallery } : null;
        browseSource = source;
        browseItem = gallery?.itemAt(gallery.index) || null;
        lastWheel = -Infinity; ignoreClickUntil = 0;
        dialog.querySelectorAll('[data-image-preview-step]').forEach(button => { button.hidden = !sequence; });
        show(url, title);
        document.documentElement.classList.add('image-preview-open');
        document.body.classList.add('image-preview-open');
        dialog.showModal();
    }
    function sourceAt(target) {
        // A transparent slideshow layer can receive the click over the visible one.
        const slideshow = target.closest('#kenburns-stage, #favshow-stage');
        if (slideshow) {
            const opacity = node => Number(getComputedStyle(node.closest('.favshow-layer') || node).opacity);
            const visible = [...slideshow.querySelectorAll('img, video')].sort((a,b) => opacity(b)-opacity(a))[0];
            return visible?.tagName === 'IMG' && opacity(visible) > 0 ? visible : null;
        }
        const direct = target.closest('img');
        if (direct) return direct;
        const owner = target.closest('[data-image-preview]');
        const control = target.closest('button,a,input,select,textarea,label,[role="button"]');
        // Empty markers designate a thumbnail hit area. Viewer on/off markers
        // only configure image clicks, and must not swallow its action buttons.
        return owner?.getAttribute('data-image-preview') === '' && (!control || control === owner) ? owner.querySelector('img') : null;
    }
    document.addEventListener('click', event => {
        if (dialog?.open) {
            if (dialog.contains(event.target) && !event.target.closest('[data-image-preview-step]')) {
                event.preventDefault(); event.stopImmediatePropagation();
                if (performance.now() >= ignoreClickUntil) close();
            }
            return;
        }
        if (event.button !== 0 || !(event.target instanceof Element)) return;
        if (event.target.closest('[data-image-preview="off"]')) return;
        // In selection mode the entire video row remains a checkbox.
        if (event.target.closest('#videos-grid .video-card.is-selecting')) return;
        const source = sourceAt(event.target);
        if (!source || !(source.currentSrc || source.getAttribute('src')) || source.complete && !source.naturalWidth) return;
        event.preventDefault(); event.stopImmediatePropagation(); open(source);
    }, true);
    // Capture before task dialogs, players and their shortcuts; closing this layer
    // must never close a parent viewer or submit its actions as well.
    window.addEventListener('keydown', event => {
        if (dialog?.open && document.activeElement?.closest('dialog[open]') !== dialog) return;
        if (event.key === 'Escape' && (dialog?.open || escapeHeld)) {
            event.preventDefault(); event.stopImmediatePropagation(); escapeHeld = true; close(); return;
        }
        if (dialog?.open) {
            if (sequence && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
                event.preventDefault();
                step(['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 1);
            }
            event.stopImmediatePropagation();
        }
    }, true);
    window.addEventListener('keyup', event => {
        if (event.key === 'Escape' && escapeHeld) { escapeHeld = false; event.stopImmediatePropagation(); }
        else if (dialog?.open) event.stopImmediatePropagation();
    }, true);
    window.addEventListener('blur', () => { escapeHeld = false; });
    window.RHImagePreview = {open,close,browseContext: () => ({ source: browseSource, item: browseItem })};
})();
