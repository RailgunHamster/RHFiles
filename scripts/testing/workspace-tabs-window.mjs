// Operate the production UI on disposable, same-prefix directories only.
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {launchApp,until} from './app-session.mjs';

const app=await launchApp({desktopId:'qa-folder-tabs',emulateFocus:true});
const ev=q=>app.evaluate(q);
const wait=(q,label)=>until(()=>ev(q),label,17000);
const hits=()=>ev('RHWorkspace.inspect()');
async function click(id) {
  const {x,y,w,h}=await until(async()=>(await hits()).find(h=>h.id===id)?.rect,id,9000);
  for(const type of ['mousePressed','mouseReleased'])await app.send('Input.dispatchMouseEvent',{
    type,x:x+w*.5,y:y+h*.5,button:'left',clickCount:1
  });
}
try {
  const paths=Array.from({length:14},(_,i)=>join(app.directory,'Shared parent','Folder Manager','项目目录 '+i));
  paths.forEach(dir=>mkdirSync(dir,{recursive:true}));
  await wait('G.startupReady&&RHWorkspace.active()','native desktop');
  await ev('G.settings.autoUpdateEnabled=false;setInspectorMode("closed",false);navigateTo('+JSON.stringify(paths[0])+')');
  await wait('getTab()._loaded&&getTab().path==='+JSON.stringify(paths[0]),'temporary files');
  await ev('toggleDualPane(true);true');
  await wait('G.dualOn&&G.rp?._loaded&&G.rp.path===getTab().path','right pane');
  await ev('('+function install(paths){
    const clone=(tab,base)=>(path,index)=>({...tab,path,history:[path],id:base+index,pinned:index===0,sel:new Set()});
    G.tabs=paths.slice(0,7).map(clone(getTab(),10));
    G.rpTabs=paths.slice(7).map(clone(G.rp,20));
    G.activeTab=10;
    G.activeRpTab=26;
    G.rp=G.rpTabs[6];
    renderTabs();RHWorkspace.invalidate();return true;
  }+')('+JSON.stringify(paths)+')');
  await wait('(async()=>RHWorkspace.active()&&(await RHWorkspace.inspect()).some(h=>h.id==="tab:1:26"))()','active on right');
  const before=await hits();
  const rect=id=>before.find(h=>h.id===id)?.rect;
  assert(!rect('tabclose:0:10'));
  assert(rect('tab:0:10')?.w>250);
  assert(rect('tab:0:15').y>rect('tab:0:10').y);
  assert(rect('tab:1:26').w>160);
  assert(rect('address:0').y>rect('tab:0:15').y);
  assert(rect('address:1').y>rect('tab:1:26').y);
  await click('tab:0:15');
  await wait('G.activeTab===15&&G.activeRpTab===26','lower row switches left');
  await click('tab:1:25');
  await wait('G.activeTab===15&&G.activeRpTab===25','right independent tab');
  assert.equal(await ev('G.rp.path'),paths[12]);
  assert.equal(await ev('getTab().path'),paths[5]);
  await click('tabclose:1:25');
  await wait('G.rpTabs.length===6&&G.tabs.length===7&&!G.rpTabs.some(tab=>tab.id===25)','right close');
  assert.match(await ev('RHWorkspace.state().backend'),/wgpu/i);
  console.log('PASS independent wrapped tab rows, hit boxes, pinned tab, switch and close',await ev('RHWorkspace.state().backend'));
}finally{await app.close();}
