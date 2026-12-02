import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {launchApp, until} from '../testing/app-session.mjs';

function command(app, name, args = {}) {
  return app.evaluate('window.__TAURI__.core.invoke(' + JSON.stringify(name) + ',' + JSON.stringify(args) + ')');
}

test('plugin settings display the mounted desktop, byte and current-window services', async t => {
  const app = await launchApp();
  t.after(() => app.close());
  await app.evaluate("RHFilesAPI.invoke('settings.open',{section:'plugins'})");
  await until(() => app.evaluate("document.querySelector('#plugin-status li[data-plugin]') !== null"), 'plugin list');
  const rows = await app.evaluate("RHFilesAPI.invoke('plugins.list')");
  for (const [scope, id] of [['app', 'tortoise'], ['native', 'directory.encode'], ['window', 'settings'], ['components','pdf']])
    assert(rows.some(p => p.scope === scope && p.id === id && p.state === 'active'));
  const status = await app.evaluate("RHFilesAPI.invoke('plugins.update.status')");
  assert.equal(status.revision,'bundled');
  assert.match(await app.evaluate("document.baseURI"),/\/__rhfiles_cordis\/bundled\//);
  assert.equal(await app.evaluate("document.querySelectorAll('#plugin-status li[data-plugin]').length"), rows.length);
  assert.equal(await app.evaluate("document.getElementById('settings-nav-plugins').getAttribute('aria-selected')"), 'true');
});

test('a real Git working copy is served by the desktop VCS library', async t => {
  const app = await launchApp();
  t.after(() => app.close());
  const worktree = fs.mkdtempSync(path.join(app.directory, 'cordis-vcs-'));
  const invoke = (operation, args) => command(app, operation, args);
  await invoke('git_init', {path:worktree});
  fs.writeFileSync(path.join(worktree,'new.txt'),'fixture');
  const status = await invoke('git_status', {path:worktree});
  assert.ok(Object.hasOwn(status,'new.txt'));
  assert.equal((await invoke('vcs_workspace_info', {path:worktree})).kind, 'git');
  const rows = await app.evaluate("RHFilesAPI.invoke('plugins.list')");
  assert(rows.some(row => row.scope === 'native' && row.id === 'desktop-vcs' && row.state === 'active'));
});

test('the archive provider compresses, lists and extracts the same bytes through normal IPC', async t => {
  const app = await launchApp();
  t.after(() => app.close());
  const root = fs.mkdtempSync(path.join(app.directory, 'cordis-zip-'));
  const source = path.join(root, '归档.txt');
  const zip = path.join(root, 'test.zip');
  const dest = path.join(root, 'extracted');
  const content = Buffer.from('fixture\u0000中文');
  fs.writeFileSync(source, content);
  fs.mkdirSync(dest);
  await command(app, 'create_archive', {sources:[source], dest:zip});
  const entries = await command(app, 'list_archive', {path:zip});
  assert.ok(entries.some(e => e.name === path.basename(source) && e.size === content.length));
  await app.evaluate("window.archiveProgress=[];window.__TAURI__.event.listen('op-progress',e=>archiveProgress.push(e.payload))");
  await command(app, 'extract_archive', {path:zip, dest, operationId:'cordis-zip-test'});
  assert.deepEqual(fs.readFileSync(path.join(dest, path.basename(source))), content);
  await until(() => app.evaluate("archiveProgress.some(e=>e.operationId==='cordis-zip-test')"), 'archive progress');
  assert.ok((await app.evaluate("RHFilesAPI.invoke('plugins.list')")).some(p => p.id === 'archive-engine' && p.state === 'active'));
});

test('nearby transfer keeps its running identity until stopped', async t => {
  const app = await launchApp();
  t.after(() => app.close());
  const first = await command(app, 'nearby_start', {alias:'Cordis QA'});
  try {
    assert.equal(first.running, true);
    assert.equal((await command(app, 'nearby_status')).id, first.id);
    assert.equal((await command(app, 'nearby_start', {alias:'unused'})).alias, first.alias);
    assert.ok((await app.evaluate("RHFilesAPI.invoke('plugins.list')")).some(p => p.id === 'nearby-transfer' && p.state === 'active'));
  } finally {
    await command(app, 'nearby_stop');
  }
  assert.equal((await command(app, 'nearby_status')).running, false);
});

test('file properties use the cloud and permissions providers for the selected file', async t => {
  const app = await launchApp();
  t.after(() => app.close());
  const target = path.join(app.directory, 'properties.txt');
  fs.writeFileSync(target, 'properties');
  const size = await command(app, 'get_cloud_file_size', {path:target});
  assert.equal(size.local_size, fs.statSync(target).size);
  assert.ok(Array.isArray(await command(app, 'get_permissions', {path:target})));
  const rows = await app.evaluate("RHFilesAPI.invoke('plugins.list')");
  for (const id of ['desktop-cloud','desktop-permissions']) {
    assert.ok(rows.some(row => row.scope === 'native' && row.id === id && row.state === 'active'));
  }
});
