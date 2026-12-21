import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';

const layoutMod = createRequire(import.meta.url)('../../src/js/media-waterfall-layout.js');
const {
  DENSITY_PRESETS,
  computeMasonryLayout,
  visibleWindowRange,
  anchorAtScroll,
  scrollForAnchor,
  filterAndSortItems,
} = layoutMod;

test('computeMasonryLayout places items shortest-column-first with monotonic y and clamped ratios', () => {
  const items = [
    { path: 'a.png', name: 'a.png', relDir: '01', kind: 'image', width: 1000, height: 4000, modifiedTs: 10, createdTs: 10, size: 100 },
    { path: 'b.png', name: 'b.png', relDir: '02', kind: 'image', width: 4000, height: 500, modifiedTs: 20, createdTs: 20, size: 200 },
    { path: 'c.mp4', name: 'c.mp4', relDir: '03', kind: 'video', width: 0, height: 0, modifiedTs: 30, createdTs: 30, size: 300 },
    { path: 'd.png', name: 'd.png', relDir: '04', kind: 'image', width: 500, height: 500, modifiedTs: 40, createdTs: 40, size: 400 },
  ];

  const layout = computeMasonryLayout(items, 900, { density: 'large', gap: 6, captionHeight: 36 });
  assert.ok(layout.columns >= 3);
  assert.equal(layout.cells.length, 4);

  // Monotonic non-decreasing y invariant required by binary-search virtualization.
  for (let i = 1; i < layout.ys.length; i++) {
    assert.ok(layout.ys[i] >= layout.ys[i - 1], `ys[${i}] must be >= ys[${i - 1}]`);
  }

  // Tall image clamped to maxRatio 2.2, ultra-wide image clamped to minRatio 0.5.
  assert.equal(layout.cells[0].h, Math.round(layout.colWidth * 2.2) + 36);
  assert.equal(layout.cells[1].h, Math.round(layout.colWidth * 0.5) + 36);
  // Video without probed dimensions defaults to 16:9 (ratio 9/16).
  assert.equal(layout.cells[2].h, Math.round(layout.colWidth * (9 / 16)) + 36);
});

test('visibleWindowRange returns bounded intersecting slice on 10,000 items', () => {
  const items = Array.from({ length: 10_000 }, (_, i) => ({
    path: `D:\\gen\\${i}\\out.png`,
    name: `out_${i}.png`,
    relDir: `folder_${i}`,
    kind: i % 5 === 0 ? 'video' : 'image',
    width: 800,
    height: 600 + (i % 7) * 100,
    modifiedTs: 1000 + i,
    createdTs: 1000 + i,
    size: 1024 + i,
  }));

  const layout = computeMasonryLayout(items, 1280, { density: 'standard', gap: 6 });
  assert.ok(layout.totalHeight > 50_000);

  const [from, to] = visibleWindowRange(layout, layout.totalHeight * 0.5, 800, 260);
  assert.ok(from > 0);
  assert.ok(to < items.length);
  assert.ok(to - from > 0 && to - from < 250, `Expected bounded window, got ${to - from}`);

  // Verify every cell strictly inside viewport is included in [from, to).
  const viewTop = layout.totalHeight * 0.5;
  const viewBottom = viewTop + 800;
  for (let i = 0; i < layout.cells.length; i++) {
    const c = layout.cells[i];
    if (c.y + c.h >= viewTop && c.y <= viewBottom) {
      assert.ok(i >= from && i < to, `Cell ${i} intersects viewport but was outside [${from}, ${to})`);
    }
  }
});

test('anchorAtScroll and scrollForAnchor preserve relative scroll across density changes', () => {
  const items = Array.from({ length: 400 }, (_, i) => ({
    path: `img_${i}.png`,
    name: `img_${i}.png`,
    relDir: `d${i}`,
    kind: 'image',
    width: 512,
    height: 768,
    modifiedTs: i,
    createdTs: i,
    size: 1000,
  }));

  const standard = computeMasonryLayout(items, 1200, { density: 'standard' });
  const targetScroll = standard.totalHeight * 0.4;
  const anchor = anchorAtScroll(standard, targetScroll);
  assert.ok(anchor.index > 50 && anchor.index < 350);

  const dense = computeMasonryLayout(items, 1200, { density: 'dense' });
  const restoredScroll = scrollForAnchor(dense, anchor.index, anchor.offset);
  assert.ok(restoredScroll >= 0 && restoredScroll <= dense.totalHeight);
  assert.ok(Math.abs(restoredScroll - (dense.ys[anchor.index] + anchor.offset)) < 1e-6);
});

test('filterAndSortItems filters by mediaType, subfolder, multi-word query, and sorts/shuffles', () => {
  const items = [
    { path: 'r\\a\\img10.png', name: 'img10.png', relDir: 'a', kind: 'image', modifiedTs: 100, createdTs: 10, size: 500 },
    { path: 'r\\a\\sub\\img2.png', name: 'img2.png', relDir: 'a/sub', kind: 'image', modifiedTs: 300, createdTs: 30, size: 100 },
    { path: 'r\\b\\clip.mp4', name: 'clip.mp4', relDir: 'b', kind: 'video', modifiedTs: 200, createdTs: 20, size: 900 },
    { path: 'r\\top.jpg', name: 'top.jpg', relDir: '', kind: 'image', modifiedTs: 400, createdTs: 40, size: 200 },
  ];

  assert.equal(filterAndSortItems(items, { mediaType: 'video' }).length, 1);
  assert.equal(filterAndSortItems(items, { mediaType: 'image' }).length, 3);
  assert.deepEqual(
    filterAndSortItems(items, { folder: 'a', sort: 'nameAsc' }).map(i => i.name),
    ['img2.png', 'img10.png'],
  );
  assert.deepEqual(
    filterAndSortItems(items, { folder: '__root__' }).map(i => i.name),
    ['top.jpg'],
  );
  assert.deepEqual(
    filterAndSortItems(items, { query: 'sub img2' }).map(i => i.name),
    ['img2.png'],
  );
  assert.deepEqual(
    filterAndSortItems(items, { sort: 'sizeDesc' }).map(i => i.name),
    ['clip.mp4', 'img10.png', 'top.jpg', 'img2.png'],
  );
  assert.deepEqual(
    filterAndSortItems(items, { sort: 'folderAsc' }).map(i => i.name),
    ['top.jpg', 'img10.png', 'img2.png', 'clip.mp4'],
  );

  // Seeded shuffle is deterministic for the same seed.
  const s1 = filterAndSortItems(items, { sort: 'shuffle', seed: 42 }).map(i => i.path);
  const s2 = filterAndSortItems(items, { sort: 'shuffle', seed: 42 }).map(i => i.path);
  assert.deepEqual(s1, s2);
});

test('zh.json and en.json define all media waterfall i18n keys', () => {
  const zh = JSON.parse(fs.readFileSync('src/i18n/zh.json', 'utf8'));
  const en = JSON.parse(fs.readFileSync('src/i18n/en.json', 'utf8'));
  const requiredKeys = [
    'tb.mediaWaterfall',
    'cmd.mediaWaterfall',
    'ctx.mediaWaterfall',
    'waterfall.title',
    'waterfall.localOnly',
    'waterfall.all',
    'waterfall.images',
    'waterfall.videos',
    'waterfall.searchPlaceholder',
    'waterfall.allFolders',
    'waterfall.rootFolderOnly',
    'waterfall.densityLarge',
    'waterfall.densityRoomy',
    'waterfall.densityStandard',
    'waterfall.densityDense',
    'waterfall.captions',
    'waterfall.autoScrollStart',
    'waterfall.autoScrollPause',
    'waterfall.select',
    'waterfall.exitSelect',
    'waterfall.locateFolder',
    'waterfall.builtInViewer',
    'waterfall.systemApp',
    'waterfall.videoCodecUnsupported',
  ];
  for (const key of requiredKeys) {
    assert.ok(typeof zh[key] === 'string' && zh[key].length > 0, `Missing zh key: ${key}`);
    assert.ok(typeof en[key] === 'string' && en[key].length > 0, `Missing en key: ${key}`);
  }
  assert.ok(Object.keys(DENSITY_PRESETS).includes('standard'));
});

test('media-waterfall.css follows light/dark theme tokens and media-waterfall.js closes lightbox on outside clicks', () => {
  const css = fs.readFileSync('src/css/media-waterfall.css', 'utf8');
  assert.match(css, /\.media-waterfall-overlay\s*\{[\s\S]*background:\s*var\(--bg\)/);
  assert.match(css, /\.media-waterfall-overlay\s*\{[\s\S]*color:\s*var\(--text\)/);
  assert.match(css, /\.media-waterfall-overlay\s*\{[\s\S]*color-scheme:\s*light/);
  assert.match(css, /\[data-theme="dark"\]\s+\.media-waterfall-overlay\s*\{[\s\S]*color-scheme:\s*dark/);
  assert.match(css, /\.mw-topbar\s*\{[\s\S]*background:\s*var\(--bg-card\)/);
  assert.match(css, /\.mw-viewport\s*\{[\s\S]*background:\s*var\(--bg\)/);
  assert.match(css, /\.mw-tile\s*\{[\s\S]*background:\s*var\(--bg-card\)/);
  assert.match(css, /\.mw-select\s*\{[\s\S]*color-scheme:\s*inherit/);

  const js = fs.readFileSync('src/js/media-waterfall.js', 'utf8');
  assert.match(js, /function isClickOutsideLightboxMedia\(/);
  assert.match(js, /lbStageBackdropClick/);
  assert.match(js, /function scheduleRenderVisibleWindow\(/);
  assert.match(js, /translate3d\(/);
  assert.match(js, /thumbQueue\.pop\(\)/);
  assert.match(css, /contain:\s*layout style paint/);
  assert.match(css, /body\.media-waterfall-open\s+\.tab-bar\s*\{[\s\S]*-webkit-app-region:\s*no-drag/);
  assert.match(css, /\.media-waterfall-overlay\s*\{[\s\S]*-webkit-app-region:\s*no-drag/);
});
