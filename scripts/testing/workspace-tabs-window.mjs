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
  // Open an actual sibling menu on the right, then choose a directory by
  // native pointer coordinates. The opposite pane must keep its location.
  const arrow=async pane=>(await hits()).filter(h=>h.id.startsWith('crumb-menu:'+pane+':')).at(-1);
  const rightArrow=await arrow(1);
  assert(rightArrow,'right pane parent arrow');
  await click(rightArrow.id);
  await wait('RHWorkspace.state().panels.includes("breadcrumb-menu")&&_bcMenu?.right&&_bcMenu.dirs.length===14','right sibling menu');
  const pt=await ev('(()=>{const item=document.querySelector("#right-bc-dropdown .bc-dropdown-item");const {x,y,width,height}=item.getBoundingClientRect();return {x:x+width/2,y:y+height/2,path:item.dataset.path}})()');
  assert(paths.includes(pt.path));
  for(const type of ['mousePressed','mouseReleased'])await app.send('Input.dispatchMouseEvent',{
    type,x:pt.x,y:pt.y,button:'left',clickCount:1
  });
  await wait('!_bcMenu&&G.rp.path==='+JSON.stringify(pt.path)+'&&G.rp._loaded','right row opens');
  assert.equal(await ev('getTab().path'),paths[5]);
  const leftArrow=await arrow(0);
  assert(leftArrow,'left pane parent arrow');
  await click(leftArrow.id);
  await wait('RHWorkspace.state().panels.includes("breadcrumb-menu")&&_bcMenu?.right===false','left sibling menu');
  await ev('RHFilesAPI.invoke("navigation.breadcrumb.choose",{pane:"left",path:'+JSON.stringify(paths[4])+'})');
  assert.equal(await ev('getTab().path'),paths[4]);
  assert.equal(await ev('G.rp.path'),pt.path);
  // The selected row now ends at 25. Tab 26 is still open, but can be
  // outside the three visible rows. Hover a visible, inactive neighbour.
  const anchor=await until(async()=>(await hits()).find(h=>h.id==='tab:1:24')?.rect,'visible right tab 24',9000);
  await app.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:anchor.x+26,y:anchor.y+anchor.h/2,button:'none'});
  await wait('RHWorkspace.state().panels.includes("tab-preview")&&document.querySelector(".tab-preview.visible")?.textContent.includes("项目目录 11")','right hover');
  assert.equal(await ev('G.activeRpTab'),25);
  assert.equal(await ev('getTab().path'),paths[4]);
  console.log('PASS native split path arrows, pointer and API navigation, actual right tab preview');
  await click('tabclose:1:25');
  await wait('G.rpTabs.length===6&&G.tabs.length===7&&!G.rpTabs.some(tab=>tab.id===25)','right close');
  assert.match(await ev('RHWorkspace.state().backend'),/wgpu/i);
  console.log('PASS independent wrapped tab rows, hit boxes, pinned tab, switch and close',await ev('RHWorkspace.state().backend'));
}finally{await app.close();}
