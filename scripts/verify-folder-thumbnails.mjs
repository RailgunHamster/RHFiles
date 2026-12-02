// Exercise actual directory IPC, image decoding and the four desktop layouts.
// An optional directory argument supplies real PNGs to copy into the fixture.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {launchApp, until} from './testing/app-session.mjs';

const fixture=await fs.mkdtemp(path.join(os.tmpdir(),'rhfiles-folder-cover-'));
let app;
try {
  const assets=process.argv[2];
  const sources=assets ? (await fs.readdir(assets)).filter(f=>f.toLowerCase().endsWith('.png')) : [];
  const tiny=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  for(let i=0;i<8;i++){
    const output=path.join(fixture,`photo${i}.png`);
    if(sources.length)await fs.copyFile(path.join(assets,sources[i%sources.length]),output);
    else await fs.writeFile(output,tiny);
  }
  for(const dir of ['Album','Empty','nested-a','nested-b','nested-c','nested-d'])await fs.mkdir(path.join(fixture,dir));
  for(const name of ['x.glb','y.glb'])await fs.writeFile(path.join(fixture,name),'fixture');
  await fs.copyFile(path.join(fixture,'photo0.png'),path.join(fixture,'Album','2.png'));
  await fs.copyFile(path.join(fixture,'photo1.png'),path.join(fixture,'Album','10.png'));
  app=await launchApp();
  const evaluate=app.evaluate;
  await evaluate('G.settings.adaptiveLayout=true');
  await evaluate(`navigateTo(${JSON.stringify(fixture)})`);
  assert.equal(await evaluate('G.layout'),'thumbnails');
  const catalog=await evaluate('RHFilesAPI.invoke("modules.list")');
  assert(catalog.native.files.includes('list_dir_batch'));
  const same=await evaluate(`(async()=>{const args={path:${JSON.stringify(fixture)}};const plain=await invoke('list_dir',args),batch=await call('list_dir',args);return plain.length===batch.length && plain.every((v,i)=>Object.keys(v).every(k=>v[k]===batch[i][k]));})()`);
  assert.equal(same,true,'binary and legacy IPC must agree on every field');
  const expected=await evaluate(`call("get_thumbnail",{path:${JSON.stringify(path.join(fixture,'Album','2.png'))},size:128})`);
  for(const layout of ['thumbnails','cards','details','columns']){
    await evaluate(`setLayout('${layout}')`);
    for(const [name,cover] of [['Album',true],['photo0.png',false]]){
      const selector=`#file-list [data-path="${path.join(fixture,name).replaceAll('\\','\\\\')}"]`;
      const find=`document.querySelector(${JSON.stringify(selector)})`;
      await evaluate(`${find}?.scrollIntoView({block:'nearest'})`);
      const data=await until(()=>evaluate(`(()=>{const img=${find}?.querySelector('img.thumb-img');return img?.complete && img.naturalWidth && img.src;})()`),layout+' '+name);
      if(cover)assert.equal(data,'data:image/png;base64,'+expected);
    }
    console.log(layout+' passed');
  }
  assert.equal(await evaluate(`[...document.querySelectorAll('#file-list [data-path]')].find(n=>n.dataset.path.endsWith('Empty'))?.querySelector('img.thumb-img')==null`),true);
} finally {
  await app?.close();
  await fs.rm(fixture,{recursive:true,force:true});
}
