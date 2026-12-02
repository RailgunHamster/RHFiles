// Exercise the installed debug APK. The shared harness accepts only emulators.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {androidSession,until} from './testing/android-session.mjs';

const session=await androidSession(process.env.RHFILES_TEST_EMULATOR,{attachOnly:true});
const folder='/storage/emulated/0/Download/rhfiles-cover-'+randomUUID();
const local=await fs.mkdtemp(path.join(os.tmpdir(),'rhfiles-cover-'));
try {
  const adb=session.adb;
  const temp=path.join(local,'sample.png');
  await fs.writeFile(temp,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'));
  const assets=process.argv[2];
  const samples=assets?(await fs.readdir(assets)).filter(p=>p.toLowerCase().endsWith('.png')):[];
  adb('shell','mkdir','-p',folder+'/Album',folder+'/Empty');
  for(const [i,name] of ['2.png','10.png'].entries()){
    adb('push',samples.length?path.join(assets,samples[i%samples.length]):temp,folder+'/Album/'+name);
  }
  const fixture=JSON.stringify(folder);
  const pane="(document.querySelector('.file-pane')?.contentWindow || window)";
  await until(()=>session.evaluate(`${pane}.RHFilesAPI?.list().some(s=>s.id==='modules.list')`),'module actions',60000);
  const c=await session.evaluate(`${pane}.RHFilesAPI.invoke('modules.list')`);
  assert(c.android.files.includes('create') && c.android.updates.includes('update.install'));
  const check=await session.evaluate(`(async()=>{const args={path:${fixture}},old=await api.raw('list_dir',args),current=await api.listDir(args);return current.entries.length===2 && old.entries.every((e,i)=>Object.keys(e).every(k=>e[k]===current.entries[i][k]));})()`);
  assert.equal(check,true);
  await session.evaluate(`${pane}.RHFilesAPI.invoke('navigation.open',{path:${fixture}})`);
  const element=name=>`[...${pane}.document.querySelectorAll('[data-path]')].find(n=>n.dataset.path===${fixture}+'/${name}')`;
  await until(()=>session.evaluate(`${element('Album')}?.querySelector('.thumb img')?.naturalWidth`),'folder cover',45000);
  assert(await session.evaluate(`(async()=>{const a=await api.readThumbnail({path:${fixture}+'/Album/2.png',kind:'image',maxEdge:160});return ${element('Album')}.querySelector('.thumb img').src===(a.dataUrl||a);})()`));
  assert(await session.evaluate(`!!${element('Empty')} && !${element('Empty')}.querySelector('.thumb img')`));
  console.log('Android folder cover, empty folder, directory fields and native module catalog passed');
} finally {
  try {
    // The next attached test starts on Home. Leave the fixture before removing it.
    await session.evaluate("(document.querySelector('.file-pane')?.contentWindow || window).RHFilesAPI.invoke('navigation.home')");
  } finally {
    try {
      session.adb('shell','rm','-f',folder+'/Album/2.png',folder+'/Album/10.png');
      session.adb('shell','rmdir',folder+'/Album',folder+'/Empty',folder);
    } finally {
      session.close();
      await fs.rm(local,{recursive:true,force:true});
    }
  }
}
