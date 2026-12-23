/* Unit tests for the frontend's pure helpers.
 *
 * The mobile frontend has no build step and no framework, so a bundler-based
 * test runner would be the only thing in the toolchain. `node --test` is built
 * into Node 18+, and `format.js` is written so it can be loaded directly.
 *
 *   node --test android/web/tests
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const fmt = require(path.join(__dirname, '..', 'js', 'format.js'));

test('size formats across unit boundaries', () => {
  assert.equal(fmt.size(0), '0 B');
  assert.equal(fmt.size(999), '999 B');
  assert.equal(fmt.size(1024), '1.0 KB');
  assert.equal(fmt.size(1536), '1.5 KB');
  assert.equal(fmt.size(10 * 1024), '10 KB');
  assert.equal(fmt.size(5 * 1024 * 1024 * 1024), '5.0 GB');
  assert.equal(fmt.size(2 * 1024 ** 4), '2.0 TB');
  assert.equal(fmt.size(null), '');
  assert.equal(fmt.size(undefined), '');
});

test('relative time is stable for a fixed now', () => {
  const now = 1_700_000_000_000;
  assert.equal(fmt.relative(now - 5_000, now), 'just now');
  assert.equal(fmt.relative(now - 5 * 60_000, now), '5 min ago');
  assert.equal(fmt.relative(now - 3 * 3_600_000, now), '3 h ago');
  assert.equal(fmt.relative(now - 4 * 86_400_000, now), '4 d ago');
  assert.equal(fmt.relative(0, now), '');
  // Older than a month falls back to an absolute date.
  assert.match(fmt.relative(now - 400 * 86_400_000, now), /^\d{4}-\d{2}-\d{2} /);
});

test('paths split into breadcrumbs with absolute prefixes', () => {
  assert.deepEqual(fmt.path2parts('/storage/emulated/0/DCIM'), [
    { name: 'storage', path: '/storage' },
    { name: 'emulated', path: '/storage/emulated' },
    { name: '0', path: '/storage/emulated/0' },
    { name: 'DCIM', path: '/storage/emulated/0/DCIM' },
  ]);
  assert.deepEqual(fmt.path2parts('/'), []);
  assert.deepEqual(fmt.path2parts('/data'), [{ name: 'data', path: '/data' }]);
});

test('parent and basename handle trailing slashes and roots', () => {
  assert.equal(fmt.parentOf('/storage/emulated/0/DCIM/'), '/storage/emulated/0');
  assert.equal(fmt.parentOf('/data'), '/');
  assert.equal(fmt.parentOf('/'), '/');
  assert.equal(fmt.baseName('/storage/emulated/0/photo.jpg'), 'photo.jpg');
  assert.equal(fmt.baseName('/storage/emulated/0/DCIM/'), 'DCIM');
  assert.equal(fmt.baseName('plain.txt'), 'plain.txt');
});

test('URI path display decodes Chinese once without changing local literal percent names', () => {
  const raw='remote://nas/'+encodeURIComponent('中文 文件 + #.jpg');
  assert.equal(fmt.displayPath(raw),'remote://nas/中文 文件 + #.jpg');
  assert.equal(fmt.displayPath('content://provider/document/'+encodeURIComponent('primary:图片/壁纸')),'content://provider/document/primary:图片%2F壁纸');
  assert.equal(fmt.displayPath('file:///storage/'+encodeURIComponent('下载')),'file:///storage/下载');
  assert.equal(fmt.displayPath('/storage/emulated/0/%E4%B8%AD.txt'),'/storage/emulated/0/%E4%B8%AD.txt');
  assert.equal(fmt.displayPath('remote://id/%25E4%25B8%25AD+name'),'remote://id/%E4%B8%AD+name');
  assert.equal(fmt.displayPath('remote://id/%E4%ZZ/%2F%5C%0A%00%E2%80%AE'),'remote://id/%E4%ZZ/%2F%5C%0A%00%E2%80%AE');
  assert.equal(fmt.displayPathText('正在核验来源：'+raw),'正在核验来源：remote://nas/中文 文件 + #.jpg');
  assert.equal(raw,'remote://nas/%E4%B8%AD%E6%96%87%20%E6%96%87%E4%BB%B6%20%2B%20%23.jpg');
});

const entry = (name, isDir, extra) =>
  Object.assign({ name, isDir, size: 0, modifiedMs: 0, kind: isDir ? 'folder' : 'other' }, extra || {});

test('folders sort before files regardless of the sort key', () => {
  const entries = [
    entry('zebra.txt', false, { size: 10 }),
    entry('alpha', true),
    entry('beta', true),
    entry('apple.txt', false, { size: 99 }),
  ];
  const shaped = fmt.shapeEntries(entries, { sort: 'name' });
  assert.deepEqual(shaped.map((e) => e.name), ['alpha', 'beta', 'apple.txt', 'zebra.txt']);
  const bySize = fmt.shapeEntries(entries, { sort: 'size' });
  assert.deepEqual(bySize.map((e) => e.name), ['alpha', 'beta', 'apple.txt', 'zebra.txt']);
});

test('hidden entries are dropped unless asked for', () => {
  const entries = [entry('.secret', false), entry('visible.txt', false), entry('.config', true)];
  assert.deepEqual(fmt.shapeEntries(entries, {}).map((e) => e.name), ['visible.txt']);
  assert.deepEqual(
    fmt.shapeEntries(entries, { showHidden: true }).map((e) => e.name),
    ['.config', '.secret', 'visible.txt'],
  );
});

test('name sorting is numeric-aware and case-insensitive', () => {
  const entries = [entry('file10.txt', false), entry('file2.txt', false), entry('File1.txt', false)];
  assert.deepEqual(
    fmt.shapeEntries(entries, { sort: 'name' }).map((e) => e.name),
    ['File1.txt', 'file2.txt', 'file10.txt'],
  );
});

test('date and kind sorting fall back to the name', () => {
  const entries = [
    entry('old.jpg', false, { modifiedMs: 1000, kind: 'image' }),
    entry('new.jpg', false, { modifiedMs: 9000, kind: 'image' }),
    entry('notes.txt', false, { modifiedMs: 5000, kind: 'document' }),
  ];
  assert.deepEqual(
    fmt.shapeEntries(entries, { sort: 'date' }).map((e) => e.name),
    ['new.jpg', 'notes.txt', 'old.jpg'],
  );
  assert.deepEqual(
    fmt.shapeEntries(entries, { sort: 'kind' }).map((e) => e.name),
    ['notes.txt', 'new.jpg', 'old.jpg'],
  );
});

test('shaping never mutates the caller array', () => {
  const entries = [entry('b.txt', false), entry('a.txt', false)];
  const shaped = fmt.shapeEntries(entries, { sort: 'name' });
  assert.deepEqual(entries.map((e) => e.name), ['b.txt', 'a.txt']);
  assert.notEqual(shaped, entries);
});

test('an unknown sort key falls back to name order', () => {
  const entries = [entry('b.txt', false), entry('a.txt', false)];
  assert.deepEqual(
    fmt.shapeEntries(entries, { sort: 'nonsense' }).map((e) => e.name),
    ['a.txt', 'b.txt'],
  );
});

test('every sort direction reverses within groups, never moving folders below files', () => {
  const entries = [
    entry('f2', true, {size:2, modifiedMs:20}), entry('f1', true, {size:1, modifiedMs:10}),
    entry('b.jpg', false, {size:3, modifiedMs:30, kind:'image'}),
    entry('a.txt', false, {size:2, modifiedMs:20, kind:'document'}),
    entry('c.jpg', false, {size:4, modifiedMs:40, kind:'image'}),
  ];
  for (const [normal, reverse] of [['name','name-desc'],['date','date-asc'],['size','size-asc'],['kind','kind-desc']]) {
    const a=fmt.shapeEntries(entries,{sort:normal}), b=fmt.shapeEntries(entries,{sort:reverse});
    assert.deepEqual(b.filter(e=>e.isDir), a.filter(e=>e.isDir).reverse());
    assert.deepEqual(b.filter(e=>!e.isDir), a.filter(e=>!e.isDir).reverse());
    assert.equal(b[0].isDir,true);assert.equal(b[1].isDir,true);
  }
  for (const [key] of fmt.sortChoices) {
    assert.equal(fmt.shapeEntries([], {sort:key}).length,0);
    assert.deepEqual(fmt.shapeEntries([entry('.hidden',false)],{sort:key}),[]);
  }
  assert.deepEqual(fmt.shapeEntries(entries,{sort:'size-asc'}).filter(e=>!e.isDir).map(e=>e.size),[2,3,4]);
  assert.deepEqual(fmt.shapeEntries(entries,{sort:'date-asc'}).filter(e=>!e.isDir).map(e=>e.modifiedMs),[20,30,40]);
  for(const key of ['__proto__','constructor','toString']) assert.doesNotThrow(()=>fmt.shapeEntries(entries,{sort:key}));
});

test('count uses locale grouping', () => {
  assert.equal(fmt.count(0), '0');
  assert.equal(fmt.count(1234567), (1234567).toLocaleString());
});

test('unchanged listing snapshots do not require a redraw', () => {
  const entries=[entry('a.txt',false,{size:12,modifiedMs:1234,kind:'document'})];
  assert.equal(fmt.sameEntries(entries,structuredClone(entries)),true);
  for (const change of [{size:13},{modifiedMs:1235},{path:'/different'},{name:'b.txt'},{isDir:true},{kind:'image'}]) {
    assert.equal(fmt.sameEntries(entries,[{...entries[0],...change}]),false);
  }
  assert.equal(fmt.sameEntries(entries,[]),false);
});

test('virtual recycle entry stays pinned after regular folders in both sort directions', () => {
  const entries = [
    entry('回收站', true, { isRecycleEntry: true, kind: 'trash' }),
    entry('D', true),
    entry('C', true),
    entry('readme.txt', false),
  ];
  assert.deepEqual(fmt.shapeEntries(entries, { sort: 'name' }).map((e) => e.name), ['C', 'D', '回收站', 'readme.txt']);
  assert.deepEqual(fmt.shapeEntries(entries, { sort: 'name-desc' }).map((e) => e.name), ['D', 'C', '回收站', 'readme.txt']);
});
