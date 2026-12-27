// Real DX12/WebView2, recursive lookup and image decoding in an isolated app.
import assert from 'node:assert/strict';
import {mkdirSync,realpathSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {launchApp,until,sleep} from './app-session.mjs';

const app=await launchApp({desktopId:'qa-native-search',emulateFocus:true});
const ev=q=>app.evaluate(q);
const wait=(q,label)=>until(()=>ev(q),label,18000);
async function click(id){
  // Both the initial folders and the image results occupy rows 0 and 1.
  // Wait for the two-line result bounds before sending the first pointer event.
  const b=await until(async()=>{
    const rect=await ev('(async()=>(await RHWorkspace.inspect()).find(h=>h.id==='+JSON.stringify(id)+')?.rect)()');
    return id.startsWith('file:')&&!(rect?.h>=44)?null:rect;
  },id,9500);
  for(const type of ['mousePressed','mouseReleased']){
    await app.send('Input.dispatchMouseEvent',{type,x:b.x+b.w*.3,y:b.y+b.h*.5,button:'left',clickCount:1});
  }
}
try{
  await wait('G.startupReady&&RHWorkspace.active()','startup');
  const dir=join(process.argv.includes('--long')?realpathSync.native(app.directory):app.directory,'TestPhotos');
  const name='春日同名.png';
  for(const [folder,width,color] of [['Summer',117,'#057888'],['Winter',225,'#fa7620']]){
    const path=join(dir,folder);
    mkdirSync(path,{recursive:true});
    const png=await ev(`(()=>{const c=document.createElement("canvas");c.width=${width};c.height=90;
      const ctx=c.getContext('2d');ctx.fillStyle='${color}';ctx.fillRect(0,0,c.width,c.height);return c.toDataURL().split(',')[1]})()`);
    writeFileSync(join(path,name),Buffer.from(png,'base64'));
  }
  await ev('G.settings.autoUpdateEnabled=false;setInspectorMode("preview",false);navigateTo('+JSON.stringify(dir)+')');
  await wait('getTab()._loaded&&getTab().entries.length===2','folders');
  await ev('showTypeSearchHud("Summer",1,1,false,false);true');
  await wait('RHWorkspace.active()&&RHWorkspace.state().panels.includes("type-search")','quick search indicator');
  const hudHit=await ev(`(()=>{const b=document.querySelector('.type-search-hud').getBoundingClientRect();
    return document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)?.id;})()`);
  await ev('resetTypeSearch();true');
  console.log('Quick search indicator pointer target',hudHit);
  await click('search');
  await wait('RHWorkspace.active()&&RHWorkspace.state().panels.includes("search-editor")','search-editor');
  await app.send('Input.imeSetComposition',{text:'chunri',selectionStart:6,selectionEnd:6});
  await sleep(480);
  assert(await ev('RHWorkspace.active()&&!getTab()._searchResult&&!_searchRunning&&!_searchTimer'));
  await app.send('Input.insertText',{text:'春日同名'});
  await wait('getTab()._searchResult?.query==="春日同名"&&!_searchRunning','IME submitted');
  const items=await ev('getTab().entries.map(f=>f.path)');
  assert.deepEqual(items.slice().sort(),['Summer','Winter'].map(f=>join(dir,f,name)));
  for(const [i,path] of items.entries()){
    await click('file:0:'+i);
    const w=path===join(dir,'Summer',name)?117:225;
    await wait(`RHWorkspace.active()&&RHWorkspace.state().panels.includes('image-preview')&&
      getTab().sel.has(${i})&&document.querySelector('.preview-image-stage img')?.naturalWidth===${w}`,'preview width '+w);
  }
  console.log('PASS native search, Chinese IME composition, real recursive search, two same-name PNGs and distinct image previews');
  await ev('RHFilesAPI.invoke("search.close",{pane:"left"})');
  await wait('getTab().entries.length===2&&getTab().entries.every(f=>f.is_dir)','leave search');
  await ev('toggleDualPane(true);true');
  await wait('G.rp?._loaded&&G.rp.path==='+JSON.stringify(dir),'second pane');
  const result=await ev('RHFilesAPI.invoke("search.run",{query:"春日同名",scope:"folder",pane:"right"})');
  assert.equal(result.count,2);
  await click('file:1:0');
  await wait('G.rp.sel.has(0)','selected in right pane');
  const target=await ev('G.rp.entries[0].path');
  await ev(`showContextMenu(220,200,true);true`);
  const action=await ev(`(()=>{const el=[...document.querySelectorAll('.context-menu .ctx-item')].find(e=>e.querySelector('.ctx-label')?.textContent===t('search.openLocation'));if(!el)return false;el.click();return true;})()`);
  assert(action,'open location item');
  await wait('G.rp.entries.length===1&&G.rp.sel.has(0)&&!G.rp._searchResult','open containing folder');
  assert.equal(await ev('G.rp.entries[0].path'),target);
  assert.equal(await ev('getTab().path'),dir);
  assert.equal(await ev('getTab().entries.length'),2);
  console.log('PASS right search, open containing folder and reselect, left pane untouched',await ev('RHWorkspace.state().backend'));
  assert.equal(hudHit,'rh-workspace-input','indicator must leave the native pointer surface active');
}catch(error){
  console.error(await ev(`JSON.stringify({pane:G.lastActivePane,count:getTab()?.entries?.length,right:G.rp?.entries?.length,
    query:G.searchQuery,mode:RHWorkspace.state().panels,why:RHWorkspace.state().reason,selection:[...getTab().sel],
    width:document.querySelector('.preview-image-stage img')?.naturalWidth,focus:document.activeElement?.id})`).catch(()=>null));
  throw error;
}finally{await app.close();}
