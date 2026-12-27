// Windows QA only. Exercise actual workspace hits and IME via WebView2, with
// generated rows. No native recycle operations or user files are required.
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {launchApp,until,sleep} from './app-session.mjs';

const app=await launchApp({desktopId:'qa-recycle-results',emulateFocus:true});
const evaluate=s=>app.evaluate(s);
const wait=(predicate,label)=>until(()=>evaluate(predicate),label,17000);
const hit=id=>until(()=>evaluate('(async()=>{const r=(await RHWorkspace.inspect()).find(h=>h.id==='+JSON.stringify(id)+')?.rect;return r&&{x:r.x+r.w*.5,y:r.y+r.h*.5}})()'),id,11000);
async function click(point){
  if(typeof point==='string')point=await hit(point);
  for(const type of ['mousePressed','mouseReleased'])await app.send('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
}
async function escape(){
  for(const type of ['keyDown','keyUp'])await app.send('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
}
try{
  const dir=join(app.directory,'Empty');
  mkdirSync(dir);
  await wait('G.startupReady&&RHWorkspace.active()','workspace');
  await evaluate('G.settings.autoUpdateEnabled=false;setInspectorMode("closed",false);navigateTo('+JSON.stringify(dir)+')');
  await wait('getTab()._loaded&&getTab().path==='+JSON.stringify(dir),'isolated directory');
  await evaluate('toggleDualPane(true);true');
  await wait('G.dualOn&&G.rp?._loaded&&G.rp.path==='+JSON.stringify(dir),'empty right pane');
  await evaluate('RHFilesAPI.invoke("navigation.address.edit",{pane:"left"})');
  await wait('RHWorkspace.active()&&RHWorkspace.state().panels.includes("address-editor")','left native address');
  await evaluate('window.qaOriginalList=listPathEntries;listPathEntries=async()=>new Promise(resolve=>window.qaRelease=resolve);true');
  await app.send('Input.insertText',{text:'C:\\Testing\\late'});
  await wait('!!window.qaRelease','pending left address request');
  await evaluate('listPathEntries=window.qaOriginalList;RHFilesAPI.invoke("navigation.address.edit",{pane:"right"})');
  await wait('document.activeElement.id==="right-path-input"&&RHWorkspace.state().panels.includes("address-editor")','right address');
  await app.send('Input.imeSetComposition',{text:'zhong',selectionStart:5,selectionEnd:5});
  await evaluate('qaRelease([{name:"late",path:"C:\\\\Testing\\\\late",is_dir:true}]);true');
  await sleep(170);
  assert(await evaluate('document.activeElement.id==="right-path-input"&&document.getElementById("address-suggest").hidden'));
  await app.send('Input.insertText',{text:'中文路径'});
  await wait('document.getElementById("right-path-input").value==="中文路径"','right address IME');
  await evaluate('RHFilesAPI.invoke("navigation.address.close",{pane:"right"})');
  await wait('RHWorkspace.active()&&!RHWorkspace.state().panels.includes("address-editor")','address closed');
  assert(await evaluate('getTab().path===G.rp.path&&getTab().path==='+JSON.stringify(dir)));
  console.log('PASS late address response after pane switch and IME in the right address bar');
  await evaluate('('+async function setup(){
    const data=prefix=>({total:150,items:Array.from({length:150},(_,i)=>({
      id:i.toString(16).padStart(16,'0'),name:prefix+i+'.txt',originalFolder:'QA',
      originalPath:'QA/'+prefix+i+'.txt',size:500+i,deletedAt:1700000000000+i
    }))});
    const old=window.call;
    window.call=async(cmd,args)=>{
      if(cmd==='recycle_bin_list')return data('local');
      if(cmd.startsWith('recycle_bin_'))throw Error('Unexpected recycle command');
      return old(cmd,args);
    };
    deviceBrowser.fs=async cmd=>{
      if(cmd==='recycle_list')return data('中文');
      if(cmd==='capabilities')return {permissions:{write:false,delete:false}};
      throw Error('Unexpected device command');
    };
    await navigateRecycleLocation(getTab(),false,false);
    await navigateRecycleLocation(G.rp,false,true,makeRemoteRecyclePath('a'.repeat(64),'b'.repeat(64)));
    for(const p of [getTab(),G.rp]){
      p.sel=new Set([0,1,2]);
      const m=recycleModel(p);
      m.report={completed:[],skipped:[],failed:Array.from({length:81},(_,i)=>({name:(p===G.rp?'right ':'left ')+i+'.png',code:'conflict'}))};
      recyclePaint(p);
    }
    RHWorkspace.invalidate();
    return true;
  }+')()');
  await wait('getTab().entries.length===150&&G.rp.entries.length===150&&RHWorkspace.active()','generated recycle panes');
  const backend=await evaluate('RHWorkspace.state().backend');
  assert.match(backend,/wgpu/i);
  const pick=async selector=>click(await evaluate('(()=>{const r=document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()'));
  for(const i of [1,0]){
    const label=i?'right':'left';
    await click('trash:'+i+':notice');
    await wait('RHWorkspace.active()&&RHWorkspace.state().panels.includes("file-dialog")','native result details');
    assert.equal(await evaluate('document.querySelector(".recycle-details-body strong").textContent'),label+' 0.png');
    await pick('.recycle-details [data-page="next"]');
    await wait('document.querySelector(".recycle-details-body strong")?.textContent.endsWith(" 40.png")','next page');
    const last=await evaluate('RHFilesAPI.invoke("recycle.results.page",{page:2})');
    assert.equal(last.rows.length,1);
    assert.equal(last.rows[0].name,label+' 80.png');
    assert(await evaluate('!!document.activeElement.closest(".recycle-details")'),'keep focus when Next is disabled');
    if(!i){
      await pick('.recycle-details h2');
      assert(await evaluate('!!document.activeElement.closest(".recycle-details")'),'keep focus on a title click');
    }
    await escape();
    await wait('RHWorkspace.active()&&!document.querySelector(".recycle-details")','exit details');
    assert(await evaluate('getTab().sel.size===3&&G.rp.sel.size===3'));
  }
  console.log('PASS dual panes, isolated local and read-only remote entries, pagination and Escape',backend);
  await click('trash:1:search');
  await wait('RHWorkspace.active()&&RHWorkspace.state().panels.includes("recycle-filter")','native input');
  await app.send('Input.imeSetComposition',{text:'zhong',selectionStart:5,selectionEnd:5});
  await sleep(130);
  assert.equal(await evaluate('G.rp.entries.length'),150,'composition must not rebuild rows');
  await app.send('Input.insertText',{text:'中文14'});
  await wait('RHWorkspace.active()&&G.rp.entries.length===11&&recycleModel(G.rp).query==="中文14"','finish IME');
  assert.equal(await evaluate('getTab().entries.length'),150);
  await escape();
  await wait('!document.querySelector(".workspace-recycle-filter")&&RHWorkspace.active()','filter closed');
  assert(await evaluate('getTab().sel.size===3&&G.rp.entries.length===11&&G.rp.sel.size===0'));
  console.log('PASS Chinese composition, filtered right pane and left selection');
} catch(e){
  console.error(await evaluate('JSON.stringify({left:getTab().entries.length,right:G.rp?.entries?.length,active:RHWorkspace.active(),panels:RHWorkspace.state().panels,reason:RHWorkspace.state().reason})').catch(()=>null));
  throw e;
} finally {await app.close();}
