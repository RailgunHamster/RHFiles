// Browser integration: Android displays remaining/total disk space and usage bars
// for remote volume-level shares (e.g. C/D/E drives) in list, grid, and Properties.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserFixture } from './browser-fixture.mjs';

const fixture = await browserFixture(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
const context = await fixture.browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: 'reduce' });
const page = await context.newPage();
let checks = 0;
const errors = [];
page.on('pageerror', e => errors.push(e.message));
const check = (value, label) => { assert.ok(value, label); console.log('ok ' + (++checks) + ' - ' + label); };

await context.addInitScript(() => {
  const root = '/storage/emulated/0';
  const pcRoot = 'remote://11111111-1111-4111-8111-111111111111/';
  const GiB = 1024 ** 3;
  const model = window.__driveQA = {
    pcRoot,
    entries: [
      { name: 'C', path: pcRoot + 'C', isDir: true, kind: 'folder', size: 0, modifiedMs: 1700000000000, totalBytes: 512 * GiB, freeBytes: 40 * GiB },
      { name: 'D', path: pcRoot + 'D', isDir: true, kind: 'folder', size: 0, modifiedMs: 1700000000000, totalBytes: 2048 * GiB, freeBytes: 400 * GiB, isVolumeRoot:true, volumeName:'Data (D:)' },
      { name: 'E', path: pcRoot + 'E', isDir: true, kind: 'folder', size: 0, modifiedMs: 1700000000000, totalBytes: 1024 * GiB, freeBytes: 600 * GiB },
      { name: 'SharedFolder', path: pcRoot + 'SharedFolder', isDir: true, kind: 'folder', size: 0, modifiedMs: 1700000000000, totalBytes:512*GiB, freeBytes:40*GiB, isVolumeRoot:false },
    ],
  };
  window.__TAURI_INTERNALS__ = {
    invoke: async (cmd, args = {}) => {
      switch (cmd) {
        case 'get_permission_status': return { manageExternalStorage: true, sharedStorageReadable: true };
        case 'index_status': return { entryCount: 1, indexing: false, lastFinishedMs: Date.now() };
        case 'debug_note': return;
        case 'app_info': return { version: 'drive-qa' };
        case 'list_dir': return { path: args.path, entries: [] };
        default: throw Error('Unmocked Rust ' + cmd);
      }
    },
  };
  window.RHFilesNative = {
    postMessage(raw) {
      const { id, command, args = {} } = JSON.parse(raw);
      Promise.resolve().then(() => {
        switch (command) {
          case 'capabilities': return { version: 3, nativeBack: true };
          case 'theme': case 'permission': return true;
          case 'roots': return [{ path: root, label: '内部存储' }, { path: pcRoot, label: 'WorkPC', network: true, provider: true, protocol: 'rhfiles' }];
          case 'shares': case 'connection.retired': case 'jobs': return [];
          case 'fileServer.requested': return false;
          case 'connection.get': return { id: args.id, type: 'rhfiles', name: 'WorkPC', needsPassword: false };
          case 'list': return { path: args.path, entries: args.path.replace(/\/+$/, '') === pcRoot.slice(0, -1) ? structuredClone(model.entries) : [] };
          default: throw Error('Unmocked native ' + command);
        }
      }).then(
        result => window.RHFilesNative.onmessage({ data: JSON.stringify({ id, result }) }),
        error => window.RHFilesNative.onmessage({ data: JSON.stringify({ id, error: error.message }) }),
      );
    },
  };
});

try {
  await page.goto(fixture.url);
  await page.locator('[data-tile=storage-0]').waitFor();
  await page.locator('#btn-menu').click();
  await page.locator('#roots button').filter({ hasText: 'WorkPC' }).click();
  await page.locator('#filelist .name').getByText('C', { exact: true }).waitFor();

  // 1. Verify C/D/E drive rows show storage icon, free/total/used%, and color-coded meters; SharedFolder does not
  const listSummary = await page.evaluate(() => {
    const rowOf = name => [...document.querySelectorAll('#filelist .row')].find(r => r.querySelector('.name')?.textContent === name);
    const info = name => {
      const r = rowOf(name);
      return {
        hasVol: r.classList.contains('has-volume-space'),
        symbol: r.querySelector('.thumb svg')?.dataset.symbol || null,
        sub: r.querySelector('.sub')?.textContent || '',
        fillClass: r.querySelector('.entry-volume-fill')?.className || '',
        fillWidth: r.querySelector('.entry-volume-fill')?.style.width || '',
        height: r.getBoundingClientRect().height,
      };
    };
    return { C: info('C'), D: info('Data (D:)'), E: info('E'), SharedFolder: info('SharedFolder') };
  });
  check(listSummary.C.hasVol && listSummary.C.symbol === 'storage' && listSummary.C.sub.includes('可用 40 GB / 共 512 GB') && listSummary.C.sub.includes('已用 92%') && listSummary.C.fillClass.includes('high'), 'C drive renders free/total/used% and high-usage red meter');
  check(listSummary.D.hasVol && listSummary.D.sub.includes('可用 400 GB / 共 2.0 TB') && listSummary.D.fillClass.includes('warn'), 'D drive renders free/total and warning-usage meter');
  check(listSummary.E.hasVol && listSummary.E.sub.includes('可用 600 GB / 共 1.0 TB') && listSummary.E.fillClass.includes('normal'), 'E drive renders free/total and normal usage meter');
  check(!listSummary.SharedFolder.hasVol && listSummary.SharedFolder.symbol === 'folder' && !listSummary.SharedFolder.fillClass && listSummary.SharedFolder.sub.startsWith('文件夹'), 'ordinary shared folder with host space keeps standard folder row');
  check(Math.abs(listSummary.C.height - 64) <= 1, 'drive row keeps 64px virtualized row height');

  fs.mkdirSync('test-artifacts', { recursive: true });
  await page.screenshot({ path: 'test-artifacts/android-remote-drives-list.png' });

  // 2. Verify Properties sheet shows disk capacity
  await page.locator('#filelist .row').filter({ hasText: '40 GB' }).locator('button.entry-more').click();
  await page.locator('#sheet-panel button.sheet-item').getByText('属性', { exact: true }).click();
  const propText = await page.locator('#sheet-panel .sheet-note').innerText();
  check(propText.includes('类型：共享磁盘') && propText.includes('可用 40 GB') && propText.includes('共 512 GB'), 'Properties sheet shows shared disk capacity breakdown');
  await page.locator('#sheet-panel button.sheet-item').getByText('关闭', { exact: true }).click();

  // 3. Verify Grid view shows compact capacity and meter inside 136px cell
  await page.locator('#btn-view').click();
  await page.locator('#sheet-panel button.sheet-item').getByText('网格', { exact: true }).click();
  await page.locator('#filelist .cell.has-volume-space').first().waitFor();
  const gridInfo = await page.evaluate(() => {
    const c = document.querySelector('#filelist .cell.has-volume-space');
    return {
      sub: c.querySelector('.sub')?.textContent || '',
      hasMeter: !!c.querySelector('.entry-volume-meter'),
      height: c.getBoundingClientRect().height,
    };
  });
  check(gridInfo.sub.includes('40 GB / 512 GB') && gridInfo.hasMeter && Math.abs(gridInfo.height - 136) <= 1, 'grid view shows compact disk capacity and usage bar inside 136px cell');
  await page.screenshot({ path: 'test-artifacts/android-remote-drives-grid.png' });

  // 4. Verify refreshing updates free space when backend changes
  await page.evaluate(() => { window.__driveQA.entries[0].freeBytes = 256 * (1024 ** 3); });
  await page.locator('#btn-refresh').click();
  await page.waitForFunction(() => document.querySelector('#filelist .cell.has-volume-space .sub')?.textContent.includes('256 GB'));
  check(true, 'refresh detects changed freeBytes via sameEntries and updates UI');

  await page.evaluate(() => { window.__driveQA.entries[1].volumeName='Backup (D:)'; });
  await page.locator('#btn-refresh').click();
  await page.locator('#filelist .name').getByText('Backup (D:)',{exact:true}).waitFor();
  check(true,'refresh detects label-only changes');
  const flows=await page.evaluate(async()=>{
    const saved=api.native,confirm=ui.confirm;
    const run=async(mode)=>{
      let confirmations=0;
      const calls=[];
      ui.confirm=async(title,detail)=>{
        if(!detail.includes('WorkPC'))throw Error('missing target');
        return ++confirmations===1||mode!=='cancel';
      };
      api.native=async(op,args)=>{
        if(args.id!=='pc')throw Error('wrong device');
        calls.push(op.split('.').at(-1));
        if(op==='remote.recycle.list')return {permissions:{delete:mode!=='readonly'},truncated:mode==='partial',items:[{id:'one'}]};
        if(op==='remote.recycle.prepareDelete'&&args.ids.join(',')==='one')return {count:1,names:['test.txt'],planId:'test'};
        if(args.planId==='test'&&op==='remote.recycle.discardPlan')return {};
        if(args.planId==='test'&&op==='remote.recycle.delete'&&args.confirmed&&confirmations===2)return {completed:['one']};
        throw Error('bad plan');
      };
      try{await androidTrash.emptyRemote('pc','WorkPC',()=>true);}
      catch(e){if(!/删除权限|部分回收站/.test(e.message))throw e;}
      return calls.join(',');
    };
    try{return [await run('readonly'),await run('partial'),await run('cancel'),await run('confirmed')];}
    finally{api.native=saved;ui.confirm=confirm;}
  });
  assert.deepEqual(flows,['list','list','list,prepareDelete,discardPlan','list,prepareDelete,delete']);
  check(true,'remote empty requires full snapshot, permission and two confirmations');
  check(errors.length === 0, 'zero uncaught errors: ' + errors.join(';'));
  console.log('PASS ' + checks + ' remote drive space checks');
} finally {
  await context.close();
  await fixture.close();
}
