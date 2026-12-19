'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../js/media-waterfall-layout.js');

test('computeMasonryLayout places cells in shortest columns with aspect ratios and no overlap', () => {
  const items = [
    { path: '/a.jpg', name: 'a.jpg', kind: 'image', width: 200, height: 400 },
    { path: '/b.jpg', name: 'b.jpg', kind: 'image', width: 400, height: 200 },
    { path: '/c.mp4', name: 'c.mp4', kind: 'video', width: 0, height: 0 },
    { path: '/d.jpg', name: 'd.jpg', kind: 'image', width: 300, height: 300 },
    { path: '/e.jpg', name: 'e.jpg', kind: 'image', width: 200, height: 320 },
  ];
  const layout = L.computeMasonryLayout(items, 412, { density: 'roomy', gap: 6, captionHeight: 0 });
  assert.ok(layout.columns >= 3, 'mobile roomy density should produce >= 3 columns');
  assert.equal(layout.cells.length, items.length);
  assert.ok(layout.totalHeight > 0);
  // Check pairwise non-overlap
  for (let i = 0; i < layout.cells.length; i++) {
    const a = layout.cells[i];
    for (let j = i + 1; j < layout.cells.length; j++) {
      const b = layout.cells[j];
      const overlapX = a.x < b.x + b.w && a.x + a.w > b.x;
      const overlapY = a.y < b.y + b.h && a.y + a.h > b.y;
      assert.equal(overlapX && overlapY, false, `cells ${i} and ${j} must not overlap`);
    }
  }
  // Portrait image is taller than landscape image
  assert.ok(layout.cells[0].h > layout.cells[1].h);
});

test('visibleWindowRange and anchor preservation work across scroll and density changes', () => {
  const items = Array.from({ length: 120 }, (_, i) => ({
    path: `/img_${i}.jpg`,
    name: `img_${i}.jpg`,
    kind: i % 5 === 0 ? 'video' : 'image',
    width: 300,
    height: 220 + (i % 4) * 80,
  }));
  const standard = L.computeMasonryLayout(items, 412, { density: 'standard', gap: 6 });
  const [from, to] = L.visibleWindowRange(standard, 800, 700, 200);
  assert.ok(from > 0 && to > from && to <= items.length);
  const anchor = L.anchorAtScroll(standard, 900);
  const large = L.computeMasonryLayout(items, 412, { density: 'large', gap: 6 });
  const restored = L.scrollForAnchor(large, anchor.index, anchor.offset);
  assert.ok(restored >= 0);
});

test('filterAndSortItems filters by mediaType, subfolder, query and sorts naturally or deterministically', () => {
  const items = [
    { path: '/r/img10.jpg', name: 'img10.jpg', kind: 'image', relDir: '', size: 100, modifiedTs: 10, createdTs: 10 },
    { path: '/r/img2.jpg', name: 'img2.jpg', kind: 'image', relDir: '', size: 500, modifiedTs: 30, createdTs: 30 },
    { path: '/r/trip/clip.mp4', name: 'clip.mp4', kind: 'video', relDir: 'trip', size: 2000, modifiedTs: 20, createdTs: 20 },
    { path: '/r/trip/day1/sunset.jpg', name: 'sunset.jpg', kind: 'image', relDir: 'trip/day1', size: 300, modifiedTs: 40, createdTs: 40 },
  ];
  assert.deepEqual(L.filterAndSortItems(items, { mediaType: 'video' }).map(i => i.name), ['clip.mp4']);
  assert.deepEqual(L.filterAndSortItems(items, { folder: '__root__', sort: 'nameAsc' }).map(i => i.name), ['img2.jpg', 'img10.jpg']);
  assert.deepEqual(L.filterAndSortItems(items, { folder: 'trip', sort: 'sizeDesc' }).map(i => i.name), ['clip.mp4', 'sunset.jpg']);
  assert.deepEqual(L.filterAndSortItems(items, { query: 'day1 sunset' }).map(i => i.name), ['sunset.jpg']);
  const s1 = L.filterAndSortItems(items, { sort: 'shuffle', seed: 42 }).map(i => i.path);
  const s2 = L.filterAndSortItems(items, { sort: 'shuffle', seed: 42 }).map(i => i.path);
  assert.deepEqual(s1, s2);
});
