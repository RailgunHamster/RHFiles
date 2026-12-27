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
  if(process.argv.includes('--documents')){
    const openWindow=async html=>{
      const target=await until(async()=>(await(await fetch('http://127.0.0.1:'+app.port+'/json/list')).json())
        .find(row=>new URL(row.url).pathname.endsWith('/'+html+'.html')),html+' window',30000);
      return cdpSession(target,30000);
    };
    const nativePanel=async(session,kind)=>until(()=>session.evaluate(`(async()=>{
      const w=window.RHWorkspace;
      if(!w?.state()?.panels.includes("${kind}"))return null;
      await w.inspect();
      const {active,backend,panels,frames}=w.state();
      if(!active||!/wgpu/i.test(backend))return null;
      return {active,backend,panels,frames};
    })()`),'native '+kind,35000);
    const name='测试 pages.pdf',path=join(app.directory,name);
    copyFileSync(join(workspaceArtifacts,'../pdf-reader-fixtures/normal.pdf'),path);
    await app.evaluate('call("pdf_viewer_request",{action:"open",args:'+JSON.stringify({path,name,language:'zh'})+'})');
    const pdf=await openWindow('pdf-viewer');
    try{
      await until(()=>pdf.evaluate('!!document.querySelector(".canvasWrapper canvas[data-rh-page]")'),'rasterized page',35000);
      const panel=await nativePanel(pdf,'pdf-reader');
      const bytes=await pdf.evaluate(`(async()=>{
        const view=RHWorkspaceDocuments.snapshot({kind:'pdf-reader',node:document.body});
        const tile=[...view.bitmaps.keys()].find(k=>k.startsWith('photo:'));
        return tile?(await view.image(tile))?.length:0;
      })()`);
      assert(bytes>0,'readable PDF canvas');
      log.push({key:'pdf',...panel,bytes});
      await pdf.evaluate('window.testSave=RHFilesAPI.invoke("pdf.reader.saveAs",{}).then(()=>true,()=>false);true');
      const save=await openWindow('save-dialog');
      try{
        const savePanel=await nativePanel(save,'save-dialog');
        log.push({key:'save',...savePanel});
        await save.evaluate('document.getElementById("cancel").click();true').catch(()=>{});
        await until(async()=>!(await(await fetch('http://127.0.0.1:'+app.port+'/json/list')).json())
          .some(t=>new URL(t.url).pathname.endsWith('/save-dialog.html')),'cancel closes save dialog',15000);
      }finally{save.close();}
      await nativePanel(pdf,'pdf-reader');
      console.log('PASS real PDF, Save As and cancel',JSON.stringify(log.slice(-2)));
    }catch(error){
      console.error(await pdf.evaluate('JSON.stringify({state:window.RHWorkspace?.state()?.panels,status:document.body.innerText.slice(0,160)})').catch(()=>null));
      throw error;
    }finally{pdf.close();}
  }
} catch(error){
  console.error(page&&await page.evaluate('JSON.stringify({state:window.RHWorkspace?.state(),images:[...document.images].map(i=>[i.naturalWidth,i.crossOrigin,i.complete]),status:document.body.innerText.slice(0,160)})').catch(()=>null));
  throw error;
} finally {
  writeFileSync(join(app.artifactDir,'picture-host.json'),JSON.stringify(log,null,2));
  page?.close();
  await app.close();
}
