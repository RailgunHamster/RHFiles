// Run after the workspace fixture suite. Only the isolated profile and
// generated, synthetic GPU captures are passed to the actual file viewer.
import {launchApp,until} from './app-session.mjs';
import {cdpSession} from '../rhfiles-api.mjs';
import {workspaceArtifacts} from './workspace-protocol.mjs';
import {join} from 'node:path';
import {copyFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const app=await launchApp({desktopId:'workspace-photos',emulateFocus:true});
const log=[];
let page;
try {
  const entries=['portrait','continuous','focused'].map((kind,index)=>{
    const name='test '+index+' 图片.png',path=join(app.directory,name);
    copyFileSync(join(workspaceArtifacts,'fixture-viewer-'+kind+'.png'),path);
    return {path,name};
  });
  const args={entries,index:0,mode:'paged',language:'zh-CN',videoDefaultVolume:25};
  await app.evaluate('call("file_viewer_request",{action:"open",args:'+JSON.stringify(args)+'})');
  const target=await until(async()=>(await(await fetch('http://127.0.0.1:'+app.port+'/json/list')).json()).find(row=>new URL(row.url).pathname.endsWith('/file-viewer.html')),'actual file viewer');
  page=await cdpSession(target,30000);
  const action=(key,params={})=>page.evaluate('RHFilesAPI.invoke("media.viewer.'+key+'",'+JSON.stringify(params)+')');
  for(const [key,p] of [['state',{}],['mode.set',{mode:'continuous'}],['next',{}],['rotate',{}],['zoomIn',{}]]){
    await action(key,p);
    const snapshot=await until(()=>page.evaluate(String.raw`(async()=>{
      const w=window.RHWorkspace;
      if(!w?.state()?.panels.includes('image-viewer'))return null;
      const snapshot=RHWorkspaceDocuments.snapshot({kind:'image-viewer',node:document.body});
      const key=snapshot.bitmaps.keys().next().value;
      if(!key)return null;
      const data=await snapshot.image(key);
      if(!data)return null;
      await w.inspect();
      const {active,backend,frames,reason,panels}=w.state();
      return {active,backend,frames,reason,panels,tiles:snapshot.bitmaps.size,decoded:data.length};
    })()`),'native gallery and readable asset',20000);
    assert(snapshot.active&&/wgpu/i.test(snapshot.backend));
    log.push({key,...snapshot});
  }
  assert.equal((await action('state')).index,1);
  console.log('PASS real Tauri viewer',JSON.stringify(log));
} catch(error){
  console.error(page&&await page.evaluate('JSON.stringify({state:window.RHWorkspace?.state(),images:[...document.images].map(i=>[i.naturalWidth,i.crossOrigin,i.complete]),status:document.body.innerText.slice(0,160)})').catch(()=>null));
  throw error;
} finally {
  writeFileSync(join(app.artifactDir,'picture-host.json'),JSON.stringify(log,null,2));
  page?.close();
  await app.close();
}
