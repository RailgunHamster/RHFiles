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
  if(process.argv.includes('--documents')){
    const sample='预览样本.json';
    writeFileSync(join(app.directory,sample),JSON.stringify({label:'QA-Tree',items:Array.from({length:600},(_,n)=>'item-'+n)},null,2));
    await app.evaluate('navigateTo('+JSON.stringify(app.directory)+')');
    await until(()=>app.evaluate('getTab().entries.some(row=>row.name==='+JSON.stringify(sample)+')'),'generated JSON file',20000);
    await app.evaluate(`(async()=>{
      const tab=getTab();G.lastActivePane='left';
      tab.sel=new Set([tab.entries.findIndex(row=>row.name===${JSON.stringify(sample)})]);
      setInspectorMode('preview',false);await updatePreviewForSelection();
    })()`);
    await until(()=>app.evaluate(`jsonPreviewState().open&&RHWorkspace.state().panels.includes('text-preview')`),'docked JSON preview',20000);
    await app.evaluate(`setJsonPreviewMode('tree');togglePreviewFullscreen(true);true`);
    const tree=await until(()=>app.evaluate(`(async()=>{
      const w=RHWorkspace;
      if(!w.active()||!w.state().panels.includes('text-preview-fullscreen'))return null;
      await w.inspect();
      const scene=RHWorkspaceDocuments.snapshot({kind:'text-preview-fullscreen',node:document.getElementById('preview-pane')});
      if(!scene.model.presentation.draw.some(p=>p.Text?.[3].includes('QA-Tree')))return null;
      const {backend,panels,frames}=w.state();return {backend,panels,frames};
    })()`),'actual native JSON tree',20000);
    assert.match(tree.backend,/wgpu/i);
    log.push({key:'json',...tree});
    console.log('PASS real native JSON tree',JSON.stringify(tree));
    await app.evaluate(`togglePreviewFullscreen(false);
      setInspectorMode('disk',false);
      renderDiskUsage({name:'Workspace',size:'1 GB',children:[
        {name:'Folder',size:'750 MB',children:[]},
        {name:'image.png',size:'250 MB',is_dir:false}
      ]});true`);
    await until(()=>app.evaluate("RHWorkspace.state().panels.includes('disk-usage')"),'native disk inspector',20000);
    assert.ok(await app.evaluate(`(()=>{
      const rows=document.querySelectorAll('.disk-usage-row');
      const before=JSON.stringify([...getTab().sel]);
      rows[0].click();
      rows[0].dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));
      return rows[1].getAttribute('aria-selected')==='true'&&before===JSON.stringify([...getTab().sel]);
    })()`));
    await app.evaluate("setInspectorMode('preview',false);true");
    await until(()=>app.evaluate("RHWorkspace.state().panels.includes('text-preview')"),'return from disk inspector',20000);
    console.log('PASS real native disk inspector, arrow key selection and return');
    await app.evaluate(`showProgress('QA',{taskId:'fixture-operation',currentName:'file.png'});
      updateProgress({percentage:46,totalBytes:200,bytesTransferred:92},'fixture-operation');true`);
    const panel=key=>until(()=>app.evaluate(`(()=>{
      const {backend,active,panels,frames}=RHWorkspace.state();
      if(!active||!panels.includes(${JSON.stringify(key)})||!/wgpu/i.test(backend))return null;
      return {backend,panels,frames}
    })()`),key+' overlay in app',20000);
    await panel('operation-center');
    assert.ok(await app.evaluate(`(()=>{
      const button=document.querySelector('.operation-task-cancel');
      updateProgress({percentage:85,totalBytes:200,bytesTransferred:170},'fixture-operation');
      return button?.isConnected&&document.querySelector('.operation-task-percent').textContent==='85%';
    })()`));
    await app.evaluate(`failOperationTask('fixture-operation','QA');dismissOperationTask('fixture-operation');true`);
    await panel('text-preview');
    await app.evaluate(`closeInspector();openSettings();switchSettingsSection('appearance',false);true`);
    await panel('settings-appearance');
    await app.evaluate(`switchSettingsSection('sync',false);true`);
    await panel('settings-sync');
    await app.evaluate(`document.getElementById('config-sync-password').focus();true`);
    await app.evaluate('RHWorkspace.inspect().then(()=>true)');
    console.log('PASS real native task and settings overlays',JSON.stringify(await panel('settings-sync')));
    await app.evaluate('closeSettings();true');
    await app.evaluate(`window.__qaDialog=showConfirmDialog({title:'QA',message:'Sample only'});true`);
    console.log('PASS real file dialog',JSON.stringify(await panel('file-dialog')));
    assert.equal(await app.evaluate(`document.querySelector('.app-confirm-overlay button').click();window.__qaDialog`),false);
  }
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
  if(!page)console.error(await app.evaluate('JSON.stringify({workspace:RHWorkspace.state(),json:jsonPreviewState().open,preview:G.previewOn,tab:G.inspectorTab,selected:getTab()?.sel?.size,focus:document.activeElement?.id})').catch(()=>null));
  else console.error(await page.evaluate('JSON.stringify({state:window.RHWorkspace?.state(),images:[...document.images].map(i=>[i.naturalWidth,i.crossOrigin,i.complete]),status:document.body.innerText.slice(0,160)})').catch(()=>null));
  throw error;
} finally {
  writeFileSync(join(app.artifactDir,'picture-host.json'),JSON.stringify(log,null,2));
  page?.close();
  await app.close();
}
