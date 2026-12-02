import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import {mobi} from '../android/reader/tests/fixtures.mjs';
import {androidSession, until} from './testing/android-session.mjs';

const session = await androidSession();
const {adb, evaluate, artifactDir} = session;
const book = 'cordis-' + path.basename(artifactDir) + '.mobi';
const remote = '/sdcard/Download/' + book;
const pane = "document.querySelector('.file-pane')?.contentWindow || window";
const rows = () => evaluate('(' + pane + ").RHFilesAPI.invoke('plugins.list')");
const state = (list, scope, id) => list.find(p => p.scope === scope && p.id === id)?.state;
const share = '/storage/emulated/0/Download/cordis-' + path.basename(artifactDir);
let forwarding, serving = false;
const invoke = (name, args = {}) => evaluate('api.raw(' + JSON.stringify(name) + ',' + JSON.stringify(args) + ')');
function capabilities(port, ca) {
  return new Promise((resolve, reject) => {
    const req = https.get({host:'127.0.0.1', port, ca, path:'/api/v1/capabilities', agent:false}, res => {
      res.resume();
      res.once('end', () => resolve(res.statusCode));
    });
    req.setTimeout(5000, () => req.destroy(Error('Phone server timed out')));
    req.once('error', reject);
  });
}
try {
  const initial = await rows();
  assert.equal(state(initial, 'android-main', 'files'), 'active');
  assert.equal(state(initial, 'components', 'pdf'), 'active');
  assert.match(await evaluate('('+pane+').document.baseURI'),/\/__rhfiles_cordis\/bundled\//);
  assert.equal(state(initial, 'android-reader', 'reader'), 'pending');
  adb('shell', 'mkdir', share);
  const name = '插件测试.json';
  const localFile = await invoke('create_file', {parent:share,name});
  try {
    assert.equal(await invoke('entry_exists', {path:localFile}), true);
    assert.ok((await invoke('list_dir', {path:share})).entries.some(e => e.name === name));
    assert.equal((await invoke('read_text_preview',{path:localFile})).text,'');
    assert.equal(state(await rows(),'native','phone-files'),'active');
  } finally {
    await invoke('delete_entries',{paths:[localFile],permanent:true});
  }
  const nearby = await invoke('nearby_start', {alias:'Cordis emulator'});
  try {
    assert.equal(nearby.running,true);
    assert.equal((await invoke('nearby_status')).id,nearby.id);
    assert.equal(state(await rows(),'native','nearby-transfer'),'active');
  } finally {
    await invoke('nearby_stop');
  }
  const settings = {port:39483, roots:[{name:'Cordis', path:share}]};
  const started = await evaluate("api.native('fileServer.start'," + JSON.stringify(settings) + ")");
  serving = true;
  assert.equal(started.running, true);
  assert.deepEqual(started.shares.map(root => root.name), ['Cordis']);
  forwarding = adb('forward', 'tcp:0', 'tcp:' + started.port);
  assert.equal(await capabilities(Number(forwarding), started.certificatePem), 401);
  assert.equal(state(await rows(), 'native', 'phone-file-server'), 'active');
  assert.equal((await evaluate("api.native('fileServer.stop',{})")).running, false);
  serving = false;
  await evaluate('(' + pane + ").RHFilesAPI.invoke('settings.open',{section:'plugins'})");
  await until(() => evaluate('(' + pane + ").document.querySelector('#plugin-status [data-plugin=reader][data-state=pending]') !== null"), 'pending reader in settings');
  const local = path.join(artifactDir, book);
  fs.writeFileSync(local, mobi());
  adb('push', local, remote);
  await evaluate("api.native('ebook.open'," + JSON.stringify({path: remote, name: book}) + ")");
  await until(async () => state(await rows(), 'android-reader', 'reader') === 'active', 'registration in isolated reader process', 90000);
  adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
  await until(async () => state(await rows(), 'android-reader', 'reader') === 'active', 'mounted reader visible from main process');
  await until(() => evaluate('(' + pane + ").document.querySelector('#plugin-status [data-plugin=reader][data-state=active]') !== null"), 'settings refresh after returning to main');
  const pid = adb('shell', 'pidof', 'com.railgunhamster.rhfiles:ebook');
  assert.match(pid, /^\d+$/);
  adb('shell', 'run-as', 'com.railgunhamster.rhfiles', 'kill', pid);
  await until(async () => state(await rows(), 'android-reader', 'reader') === 'pending', 'reader lease released on process exit');
  console.log('Android settings, authenticated HTTPS listener and isolated reader lifecycle passed');
} finally {
  if (serving) await evaluate("api.native('fileServer.stop',{})").catch(() => {});
  if (forwarding) adb('forward', '--remove', 'tcp:' + forwarding);
  adb('shell', 'rmdir', share);
  adb('shell', 'rm', '-f', remote);
  session.close();
}
