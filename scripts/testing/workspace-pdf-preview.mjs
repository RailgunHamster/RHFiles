// Run after scripts/testing/pdf-reader-fixtures.py. Browser mode verifies
// actual GPU output. --real uses an isolated profile and the staged binary.
import assert from 'node:assert/strict';
import {readFileSync,copyFileSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {providePreviewFiles} from './workspace-preview-fixture.mjs';
import {launchApp,until,sleep} from './app-session.mjs';
import {runProtocol,workspaceArtifacts} from './workspace-protocol.mjs';
import {browserFixture} from '../../android/web/tests/browser-fixture.mjs';

const real=process.argv.includes('--real'),folder=resolve(workspaceArtifacts,'../pdf-reader-fixtures');
const names=['normal.pdf','encrypted.pdf','rotated.pdf'];
let app,fixture,renderer,page,server;
const errors=[];
const evaluate=script=>real?app.evaluate(script):page.evaluate(script);
const call=(name,args={})=>evaluate('RHFilesAPI.invoke("preview.pdf.'+name+'",'+JSON.stringify(args)+')');
const select=name=>evaluate('(()=>{const tab=getTab(),i=tab.entries.findIndex(f=>f.name==='+JSON.stringify(name)+');if(i<0)throw Error("Missing test PDF");tab.sel=new Set([i]);G.lastActivePane="left";setInspectorMode("preview",false);return true;})()');
async function panel(expanded=false){
  const p=await until(()=>evaluate('(async()=>{const w=RHWorkspace;await w.inspect();const {active,panels,backend}=w.state();return active&&panels.includes("pdf-preview'+(expanded?'-fullscreen':'')+'")?{panels,backend}:null})()'),'native PDF inspector',16000);
  if(real)assert.match(p.backend,/wgpu/i);else assert.equal(p.backend,'native-cordis-test');
  return p;
}
async function ready(){
  await until(async()=>{const s=await call('state');if(s.error)throw Error(s.error);
    return s.opened&&!s.loading&&s.renderedPages&&evaluate('!!document.querySelector(".pdf-preview-host canvas[data-rh-page]")');},'rendered page',real?30000:11000);
  await panel();
}
const key=async(key,vk)=>{
  if(!real)return page.keyboard.press(key);
  for(const type of ['keyDown','keyUp'])await app.send('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:vk});
};
async function capture(name){
  await evaluate('RHWorkspace.inspect()');
  if(renderer){
    await page.waitForFunction(()=>{const photos=window.previewDraw?.filter(p=>p.Photo);return photos?.length&&photos.every(p=>window.uploads.has(p.Photo[1]));},null,{timeout:15000});
    await renderer.capture('fixture-pdf-'+name);
  }
}
try{
  let dir;
  if(real){
    app=await launchApp({desktopId:'workspace-pdf-pane',emulateFocus:true});
    dir=join(app.directory,'Documents');
    mkdirSync(dir);
    for(const file of names)copyFileSync(join(folder,file),join(dir,file));
  }else{
    fixture=await browserFixture(resolve('src'));
    renderer=runProtocol();
    page=await fixture.browser.newPage({viewport:{width:1320,height:835},locale:'zh-CN'});
    page.on('pageerror',e=>errors.push(e.message));
    await renderer.bind(page);
    dir='C:\\Documents';
    await providePreviewFiles(page,dir,names.map(name=>[name,readFileSync(join(folder,name)),'application/pdf']));
    await page.goto(fixture.url);
  }
  await until(()=>evaluate('!!window.RHWorkspace?.active()&&G.startupReady'),'initial file list',18000);
  await evaluate('G.settings.autoUpdateEnabled=false;navigateTo('+JSON.stringify(dir)+')');
  await until(()=>evaluate('getTab().entries.some(f=>f.name==="normal.pdf")'),'synthetic files');
  await select(names[0]);
  await ready();
  const initial=await call('state');
  assert.equal(initial.pageCount,3);
  assert(await evaluate('!document.querySelector("#preview-content iframe")&&!document.activeElement.closest(".pdf-reader")'));
  const pixel=await evaluate('(()=>{const c=document.querySelector(".canvasWrapper canvas[data-rh-page]");return [...c.getContext("2d").getImageData(c.width*.7,c.height*.09,1,1).data]})()');
  assert(pixel[0]<60&&pixel[1]>35&&pixel[2]>80&&pixel[3]>235,'page contains the blue QA title band');
  await capture('docked');
  console.log('PASS initial PDF canvas, native view and file focus',JSON.stringify(await panel()));
  await evaluate('document.querySelector(".pdf-scroll").focus();true');
  await key('ArrowRight',39);
  await until(async()=>(await call('state')).page===2,'arrow advances PDF');
  assert(await evaluate('getTab().entries[[...getTab().sel][0]].name==="normal.pdf"'));
  await call('fullscreen.toggle');await panel(true);
  await until(async()=>(await call('state')).scale>initial.scale*1.5,'auto-fit expanded pane');
  await sleep(350);
  assert.equal((await call('state')).page,2);
  await capture('expanded');
  await key('Escape',27);
  await panel();
  await until(async()=>(await call('state')).outline.length===3,'three chapters');
  await call('outline.toggle');await capture('outline');
  await call('outline.go',{index:2});
  await until(async()=>(await call('state')).page===3,'jump to last chapter');
  assert.equal((await call('state')).outlineOpen,false,'chapter navigation reveals the page');
  await call('zoom.set',{value:1.3});
  await evaluate('document.getElementById("preview-pane").style.width="420px";true');
  await sleep(300);
  assert(Math.abs((await call('state')).scale-1.3)<.005,'manual zoom survives resize');
  await call('tools.toggle');
  await call('search.toggle');
  await call('search',{query:'needle-3'});
  await until(async()=>(await call('state')).matches.total>0,'offline PDF search',18000);
  await panel();
  await capture('search');
  await call('rotate');
  assert.equal((await call('state')).rotation,90);
  console.log('PASS PDF keyboard navigation, full preview, resize, zoom, search and rotation');
  await select(names[1]);
  await until(async()=>(await call('state')).passwordRequired,'password required',16000);
  await call('password.submit',{password:'qa-reader'});
  await ready();
  await select(names[1]);await select(names[2]);await select(names[0]);
  await ready();
  assert.equal((await call('state')).name,names[0]);
  await call('close');
  await until(()=>evaluate('RHWorkspace.active()&&!RHWorkspace.state().panels.some(k=>k.startsWith("pdf-preview"))'),'close the PDF pane');
  assert.equal((await call('state')).opened,false);
  console.log('PASS encrypted PDF, rapid selection and return');
  if(real&&process.argv.includes('--device')){
    server=await launchApp({desktopId:'workspace-pdf-server'});
    const invoke=(instance,command,args)=>instance.evaluate('call('+JSON.stringify(command)+','+JSON.stringify(args)+')');
    const groups=(instance,command,args={})=>invoke(instance,'device_groups',{command,args});
    const service=await invoke(server,'lan_service_start',{config:{port:0,shareRecycleBin:false,shares:[{name:'Books',path:dir}]}});
    const id=await groups(server,'create',{name:'QA preview',deviceName:'QA documents server'});
    await groups(server,'configure',{id,enabled:true,permissions:{write:false,delete:false}});
    const peer=(await groups(server,'state')).deviceId;
    const request=await groups(app,'request',{deviceName:'QA preview client'});
    const approval=await groups(server,'approve',{id,uri:request.uri,canInvite:false});
    await groups(app,'join',{uri:approval.uri,confirmed:true});
    const result=await groups(app,'connect',{id,peer,endpoint:'https://127.0.0.1:'+service.port});
    assert.equal(result.outcome,'connected');
    const path='rhfiles-device://'+id+'/'+peer+'/Books/';
    await evaluate('navigateTo('+JSON.stringify(path)+')');
    await until(()=>evaluate('getTab().entries.some(f=>f.name==="normal.pdf"&&isDevicePath(f.path))'),'remote fixture documents',18000);
    await select(names[0]);await ready();
    assert.match((await call('state')).path,/^rhfiles-device:/);
    await call('next');
    await until(async()=>(await call('state')).page===2,'device page two');
    await call('close');
    console.log('PASS RHFiles device PDF in preview and navigation over loopback');
  }
  assert.deepEqual(errors,[]);
} catch(e){
  console.error(await evaluate('JSON.stringify({panels:window.RHWorkspace?.state().panels,reason:window.RHWorkspace?.state().reason,pdf:typeof RHFilesPdfReader!=="undefined"?RHFilesPdfReader.state().error:null})').catch(()=>null),errors.slice(0,3));
  throw e;
} finally {
  try{await fixture?.close();await renderer?.close();}finally{try{await server?.close();}finally{await app?.close();}}
}