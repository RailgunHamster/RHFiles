import { test } from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {scan}=createRequire(import.meta.url)('../../src/js/device-waterfall.js');

const A = 'a'.repeat(64), B = 'b'.repeat(64), ROOT = `rhfiles-device://${A}/${B}/Media`;
const ent = (name, o = {}) => ({ name, is_dir: false, is_hidden: false, is_dot: false, is_system: false, extension: 'jpg', remote_mutation_revision:null, ...o });
const dir = (name, o = {}) => ent(name, { is_dir: true, extension: '', ...o });
const siblings = (n) => { const t = { [ROOT]: Array.from({ length: n }, (_, i) => dir(`d${i}`)) }; for (let i = 0; i < n; i++) t[`${ROOT}/d${i}`] = [ent(`p${i}.jpg`)]; return t; };
function fakeList(tree, onCall = () => {}) {
  const calls = [];
  const list = async (path) => {
    calls.push(path);
    await onCall(path, calls);
    return { entries: (tree[path] ?? []).map((e) => ({ path: `${path}/${encodeURIComponent(e.name)}`, ...e })) };
  };
  return { list, calls };
}

test('同级目录并发最多 3', async () => {
  let live = 0, peak = 0;
  const { list } = fakeList(siblings(6), async (p) => {
    if (p === ROOT) return;
    peak = Math.max(peak, ++live);
    await new Promise((r) => setTimeout(r, 5));
    live--;
  });
  const { items } = await scan(ROOT, { list, active: () => true });
  assert.ok(peak <= 3, `并发峰值=${peak}`);
  assert.equal(items.filter((it) => it.name.startsWith('p')).length, 6);
});

test('进入中文空格子目录，忽略非媒体/隐藏项与越界目录链接', async () => {
  const SUB = `${ROOT}/${encodeURIComponent('我的 照片')}`;
  const tree = { [ROOT]: [
    dir('我的 照片'), ent('note.txt', { extension: 'txt' }), ent('.secret.jpg', { is_dot: true }),
    ent('hidden.jpg', { is_hidden: true }), ent('sys.jpg', { is_system: true }),
    dir('junction',{remote_mutation_revision:'some-link'}), dir('escape', { path: `rhfiles-device://${A}/${B}/Other` }), dir('up', { path: `${ROOT}/../Other` }),
  ], [SUB]: [ent('图 1.jpg')] };
  const { list, calls } = fakeList(tree);
  const { items } = await scan(ROOT, { list, active: () => true, showHiddenAttr: false, showDotfiles: false, showSystem: false });
  assert.deepEqual(calls,[ROOT,SUB]);
  assert.deepEqual(items.map(it=>[it.name,it.relDir,it.kind]),[['图 1.jpg','我的 照片','image']]);
  assert.ok(items.every((it) => it.path.startsWith(`${ROOT}/`)), '结果越出根');
  assert.ok(!calls.some((p) => (p !== ROOT && !p.startsWith(`${ROOT}/`)) || p.includes('Other')), `越界请求: ${calls}`);
  assert.ok(!items.some((it) => ['note.txt', '.secret.jpg', 'hidden.jpg', 'sys.jpg'].includes(it.name)), '未过滤非媒体/隐藏项');
});

test('closing a view stops the next wave of requests',async()=>{
  let active=true;
  const {list,calls}=fakeList(siblings(10),async path=>{if(path!==ROOT){await Promise.resolve();active=false;}});
  await assert.rejects(scan(ROOT,{list,active:()=>active}),/SCAN_CANCELLED/);
  assert.ok(calls.length<=4);
});
test('cap directory reads, handle partial permission errors, preserve root errors',async()=>{
  const {list,calls}=fakeList(siblings(20),p=>{if(p.endsWith('/d1'))throw Error('[forbidden] denied');});
  const result=await scan(ROOT,{list,active:()=>true,maxDirs:5});
  assert.equal(calls.length,5);
  assert.equal(result.truncated,true);
  assert.equal(result.skipped,1);
  assert.equal(result.items.length,3);
  await assert.rejects(scan(ROOT,{list:async()=>{throw Error('[forbidden] denied');},active:()=>true}),/forbidden/);
});
test('a device root never scans every share, and a single directory honours maxItems',async()=>{
  const active=()=>true;
  const list=async()=>[{name:'a.MP4',path:ROOT+'/a.MP4'},{name:'b.png',path:ROOT+'/b.png'}];
  await assert.rejects(scan(ROOT.slice(0,-5),{list,active}),/invalid_path/);
  const {items,truncated}=await scan(ROOT,{list,active,maxItems:1});
  assert.ok(truncated);
  assert.deepEqual(items.map(it=>it.kind),['video']);
});