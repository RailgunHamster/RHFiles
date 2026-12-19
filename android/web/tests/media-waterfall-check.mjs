import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserFixture } from './browser-fixture.mjs';

const fixture = await browserFixture(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
const page = await fixture.browser.newPage({ viewport: { width: 412, height: 892 }, hasTouch: true });
let checks = 0;
const errors = [];
page.on('pageerror', err => errors.push(err.message));
const check = (value, label) => {
  assert.ok(value, label);
  console.log('ok ' + (++checks) + ' - ' + label);
};

await page.addInitScript(() => {
  const root = '/storage/emulated/0';
  const svgThumb = (w, h, bg, accent, text) =>
    'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
      `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${bg}"/><stop offset="100%" stop-color="${accent}"/></linearGradient></defs>` +
      `<rect width="${w}" height="${h}" fill="url(#g)"/>` +
      `<circle cx="${Math.round(w * 0.3)}" cy="${Math.round(h * 0.32)}" r="${Math.round(Math.min(w, h) * 0.16)}" fill="#ffffff55"/>` +
      `<text x="50%" y="85%" text-anchor="middle" fill="#fff" font-family="sans-serif" font-size="18" font-weight="600">${text}</text></svg>`
    );

  const thumbs = {
    [root + '/DCIM/cover.jpg']: svgThumb(360, 240, '#2a6f97', '#61a5c2', 'Cover 3:2'),
    [root + '/DCIM/Camera/portrait1.jpg']: svgThumb(240, 420, '#b56576', '#e56b6f', 'Portrait'),
    [root + '/DCIM/Camera/square2.png']: svgThumb(300, 300, '#386641', '#6a994e', 'Square'),
    [root + '/DCIM/Camera/clip1.mp4']: svgThumb(400, 225, '#3c096c', '#7b2cbf', 'Clip 1'),
    [root + '/DCIM/Travel/Day1/sunset.jpg']: svgThumb(420, 260, '#e07a5f', '#f2cc8f', 'Sunset'),
    [root + '/DCIM/Travel/Day1/tower.jpg']: svgThumb(250, 400, '#1d3557', '#457b9d', 'Tower'),
    [root + '/DCIM/Travel/Day2/beach.webp']: svgThumb(380, 280, '#0077b6', '#00b4d8', 'Beach'),
    [root + '/DCIM/Travel/Day2/drone.mp4']: svgThumb(400, 225, '#264653', '#2a9d8f', 'Drone'),
  };

  const entry = (p, kind, size = 2048, modifiedMs = 1000) => ({
    path: p,
    name: p.split('/').pop(),
    kind,
    isDir: kind === 'folder',
    size,
    modifiedMs,
  });

  const fs = {
    [root]: [entry(root + '/DCIM', 'folder', 0, 5000)],
    [root + '/DCIM']: [
      entry(root + '/DCIM/Camera', 'folder', 0, 4000),
      entry(root + '/DCIM/Travel', 'folder', 0, 4500),
      entry(root + '/DCIM/cover.jpg', 'image', 120000, 8000),
      entry(root + '/DCIM/readme.txt', 'document', 512, 7000),
      entry(root + '/DCIM/.hidden.jpg', 'image', 40000, 9000),
    ],
    [root + '/DCIM/Camera']: [
      entry(root + '/DCIM/Camera/portrait1.jpg', 'image', 310000, 7500),
      entry(root + '/DCIM/Camera/square2.png', 'image', 220000, 7100),
      entry(root + '/DCIM/Camera/clip1.mp4', 'video', 4500000, 7200),
    ],
    [root + '/DCIM/Travel']: [
      entry(root + '/DCIM/Travel/Day1', 'folder', 0, 6000),
      entry(root + '/DCIM/Travel/Day2', 'folder', 0, 6500),
      entry(root + '/DCIM/Travel/notes.pdf', 'document', 12000, 6100),
    ],
    [root + '/DCIM/Travel/Day1']: [
      entry(root + '/DCIM/Travel/Day1/sunset.jpg', 'image', 420000, 8500),
      entry(root + '/DCIM/Travel/Day1/tower.jpg', 'image', 380000, 8300),
    ],
    [root + '/DCIM/Travel/Day2']: [
      entry(root + '/DCIM/Travel/Day2/beach.webp', 'image', 290000, 8700),
      entry(root + '/DCIM/Travel/Day2/drone.mp4', 'video', 8900000, 8600),
    ],
  };

  window.__wfMock = { root, fs, played: [] };
  window.__TAURI_INTERNALS__ = {
    convertFileSrc: p => thumbs[p] || '',
    invoke: async (cmd, args = {}) => {
      switch (cmd) {
        case 'debug_note': return;
        case 'get_permission_status': return { manageExternalStorage: true, sharedStorageReadable: true };
        case 'get_storage_roots': return [{ path: root, label: 'Internal storage' }];
        case 'index_status': return { entryCount: 12, indexing: false };
        case 'app_info': return { version: '0.1.71-test' };
        case 'list_dir': {
          if (!fs[args.path]) throw Error('missing fixture dir: ' + args.path);
          return { path: args.path, entries: structuredClone(fs[args.path]) };
        }
        case 'read_thumbnail':
          return thumbs[args.path] || '';
        case 'delete_entries': {
          const deleted = [];
          for (const p of args.paths || []) {
            const dir = p.slice(0, p.lastIndexOf('/'));
            if (fs[dir]) {
              fs[dir] = fs[dir].filter(item => item.path !== p);
              deleted.push(p);
            }
          }
          return { deleted, failures: [] };
        }
        default:
          throw Error('Unmocked command: ' + cmd);
      }
    },
  };
});

try {
  await page.goto(fixture.url);
  await page.waitForFunction(() => window.rhfilesPane?.snapshot().ready);

  // Navigate to Internal storage -> DCIM
  await page.locator('[data-tile="storage-0"]').click();
  await page.locator('#filelist [role="option"]').filter({ hasText: 'DCIM' }).click();
  await page.locator('#filelist [role="option"]').filter({ hasText: 'cover.jpg' }).waitFor();

  // Open waterfall from bottom bar "视图" menu
  await page.locator('#btn-view').click();
  await page.getByRole('button', { name: '媒体瀑布流预览（含子文件夹）', exact: true }).click();
  await page.locator('#media-waterfall-overlay:not([hidden])').waitFor();
  await page.waitForFunction(() => {
    const s = window.RHFilesAPI?.invoke ? null : null;
    return document.querySelectorAll('#mw-track .mw-tile').length === 8;
  });

  // Wait for thumbnails to decode and aspect ratios to settle
  await page.waitForFunction(() => {
    const imgs = [...document.querySelectorAll('#mw-track .mw-tile-img')];
    return imgs.length === 8 && imgs.every(img => img.classList.contains('is-loaded'));
  });
  await page.waitForTimeout(220);

  const initialState = await page.evaluate(() => window.RHFilesAPI.invoke('waterfall.state', {}));
  check(initialState.open === true && initialState.total === 8 && initialState.shown === 8, 'recursive scan collects all 8 images & videos across nested subfolders (ignoring txt/pdf/hidden)');
  check(initialState.columns >= 3, 'mobile standard layout computes multi-column masonry (' + initialState.columns + ' columns)');

  // Check distinct aspect ratios and zero overlap
  const geometry = await page.evaluate(() => {
    const tiles = [...document.querySelectorAll('#mw-track .mw-tile')];
    const rects = tiles.map(t => ({
      path: t.dataset.path,
      kind: t.dataset.kind,
      rect: t.getBoundingClientRect(),
    }));
    let overlap = false;
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i].rect, b = rects[j].rect;
        if (a.left + 1 < b.right && a.right - 1 > b.left && a.top + 1 < b.bottom && a.bottom - 1 > b.top) {
          overlap = true;
        }
      }
    }
    const portrait = rects.find(r => r.path.endsWith('portrait1.jpg'));
    const landscape = rects.find(r => r.path.endsWith('sunset.jpg'));
    return {
      overlap,
      portraitHeight: portrait?.rect.height || 0,
      landscapeHeight: landscape?.rect.height || 0,
      videoBadges: document.querySelectorAll('#mw-track .mw-tile-badge').length,
    };
  });
  check(!geometry.overlap, 'masonry tiles do not overlap');
  check(geometry.portraitHeight > geometry.landscapeHeight + 25, 'dynamic thumbnail decode updates masonry aspect ratios (portrait taller than landscape)');
  check(geometry.videoBadges === 2, 'video tiles display video badge');

  await page.screenshot({ path: 'test-artifacts/android-waterfall-mobile.png' });

  // Toggle captions & density large
  await page.locator('#mw-captions-btn').click();
  await page.locator('#mw-density').selectOption('large');
  await page.waitForFunction(() => {
    const imgs = [...document.querySelectorAll('#mw-track .mw-tile-img')];
    return imgs.length === 8 && imgs.every(img => img.classList.contains('is-loaded'));
  });
  await page.waitForTimeout(150);
  check(await page.locator('#mw-track .mw-tile-caption').count() > 0, 'captions toggle shows filename & subfolder captions with cached thumbnails still rendered');
  await page.screenshot({ path: 'test-artifacts/android-waterfall-captions.png' });

  // Reset density to standard & captions off
  await page.locator('#mw-density').selectOption('standard');
  await page.locator('#mw-captions-btn').click();

  // Type filters
  await page.locator('[data-mw-type="video"]').click();
  await page.waitForFunction(() => document.querySelectorAll('#mw-track .mw-tile').length === 2);
  check(true, 'video filter narrows waterfall to 2 videos');

  await page.locator('[data-mw-type="image"]').click();
  await page.waitForFunction(() => document.querySelectorAll('#mw-track .mw-tile').length === 6);
  check(true, 'image filter narrows waterfall to 6 images');

  await page.locator('[data-mw-type="all"]').click();
  await page.waitForFunction(() => document.querySelectorAll('#mw-track .mw-tile').length === 8);

  // Subfolder filter
  await page.locator('#mw-folder').selectOption('Travel/Day1');
  await page.waitForFunction(() => document.querySelectorAll('#mw-track .mw-tile').length === 2);
  check(true, 'subfolder filter shows only Travel/Day1 media');

  await page.locator('#mw-folder').selectOption('__root__');
  await page.waitForFunction(() => document.querySelectorAll('#mw-track .mw-tile').length === 1);
  check(true, 'root-only filter shows only cover.jpg');

  await page.locator('#mw-folder').selectOption('');
  await page.waitForFunction(() => document.querySelectorAll('#mw-track .mw-tile').length === 8);

  // Search filter
  await page.locator('#mw-search-toggle').click();
  await page.locator('#mw-search').fill('day2');
  await page.waitForFunction(() => document.querySelectorAll('#mw-track .mw-tile').length === 2);
  check(true, 'search filters by relative subfolder name');
  await page.locator('#mw-search-clear').click();
  await page.waitForFunction(() => document.querySelectorAll('#mw-track .mw-tile').length === 8);

  // Shuffle sort
  await page.locator('#mw-sort').selectOption('shuffle');
  check(await page.locator('#mw-reshuffle').isVisible(), 'shuffle sort reveals reshuffle button');
  await page.locator('#mw-reshuffle').click();
  await page.locator('#mw-sort').selectOption('modifiedDesc');

  // Auto-scroll controls
  await page.locator('#mw-auto-toggle').click();
  check(await page.locator('#mw-auto-bar').isVisible(), 'auto-scroll bar opens');
  await page.locator('#mw-auto-run').click();
  await page.locator('#mw-auto-run').click();
  await page.locator('#mw-auto-toggle').click();

  // Clicking an image opens Android gallery above waterfall; back closes gallery first, keeping waterfall open
  await page.locator('#mw-track .mw-tile[data-kind="image"]').first().click();
  await page.locator('#sheet:not([hidden]) .image-viewer').waitFor();
  check(true, 'tapping an image tile opens Android gallery above waterfall');

  const back1 = await page.evaluate(() => window.rhfilesHandleBack());
  check(back1 === true && await page.locator('#sheet').isHidden() && await page.locator('#media-waterfall-overlay').isVisible(), 'first back closes gallery while keeping waterfall open');

  // Multi-select + back exits selection before closing waterfall
  await page.locator('#mw-select-toggle').click();
  await page.locator('#mw-track .mw-tile').first().click();
  check(await page.locator('#mw-selection-count').innerText() === '已选 1 项', 'selection mode selects clicked tile');
  const back2 = await page.evaluate(() => window.rhfilesHandleBack());
  check(back2 === true && await page.locator('#mw-selection-bar').isHidden() && await page.locator('#media-waterfall-overlay').isVisible(), 'back exits selection mode before closing waterfall');

  // Tile menu -> locate in original folder
  const sunsetTile = page.locator('#mw-track .mw-tile[data-path$="sunset.jpg"]');
  await sunsetTile.locator('.mw-tile-more').click();
  await page.getByRole('button', { name: '定位到所在文件夹', exact: true }).click();
  await page.locator('#media-waterfall-overlay').waitFor({ state: 'hidden' });
  await page.locator('#filelist [role="option"]').filter({ hasText: 'sunset.jpg' }).waitFor();
  check(await page.locator('#title').innerText() === 'Day1', 'locate-in-folder closes waterfall and opens Travel/Day1');

  // Open waterfall via folder row context menu
  await page.locator('#btn-up').click();
  await page.locator('#filelist [role="option"]').filter({ hasText: 'Day2' }).waitFor();
  await page.locator('#filelist [role="option"]').filter({ hasText: 'Day2' }).locator('.entry-more').click();
  await page.getByRole('button', { name: '瀑布流预览此文件夹', exact: true }).click();
  await page.locator('#media-waterfall-overlay:not([hidden])').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('#mw-track .mw-tile').length === 2);
  check(true, 'folder context menu launches waterfall for target folder');

  // Back closes waterfall cleanly
  const back3 = await page.evaluate(() => window.rhfilesHandleBack());
  check(back3 === true && await page.locator('#media-waterfall-overlay').isHidden(), 'back closes waterfall overlay cleanly');

  check(errors.length === 0, 'no unhandled page errors: ' + errors.join('; '));
  console.log('PASS ' + checks + ' Android media waterfall checks');
} finally {
  await fixture.close();
}
