// Exercise the packaged native renderer, with input and files scoped to our
// own test process. Never drag to an external application or the real desktop.
import assert from 'node:assert/strict';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {launchApp,until,sleep} from './app-session.mjs';
import {checkTabBorder} from './tab-border.mjs';

const profileDirectory=mkdtempSync(join(tmpdir(),'rhfiles-drag-profile-'));
process.env.WEBVIEW2_USER_DATA_FOLDER=join(profileDirectory,'webview');
mkdirSync(process.env.WEBVIEW2_USER_DATA_FOLDER);
const app=await launchApp({desktopId:'qa-file-drag',emulateFocus:true,profileDirectory,documentTimeoutMs:150000});
const ev=app.evaluate;
const wait=(expr,why)=>until(()=>ev(expr),why,20000);
const box=id=>until(async()=>(await ev('RHWorkspace.inspect()')).find(h=>h.id===id)?.rect,id);
const mouse=(type,x,y,ctrl=false)=>app.send('Input.dispatchMouseEvent',{
  type,x,y,modifiers:ctrl?2:0,buttons:type==='mouseReleased'?0:1,
  button:type==='mouseMoved'?'none':'left',clickCount:type==='mouseMoved'?0:1,
});
async function cancel(){
  for(const type of ['keyDown','keyUp'])await app.send('Input.dispatchKeyEvent',
    {type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await mouse('mouseReleased',600,330);
  await sleep(180);
}
try{
  console.log('Evidence',app.artifactDir);
  await wait('G.startupReady&&RHWorkspace.active()&&I18N.zh','native workspace');
  const base=join(app.directory,'drag-fixture');
  const folders=['A.one','B','C'],dest='D',files=['a.txt','b.txt','z.txt'];
  mkdirSync(base);
  for(const name of [...folders,dest]){
    mkdirSync(join(base,name));
    writeFileSync(join(base,name,'marker'),name);
  }
  const filler=Array.from({length:140},(_,i)=>'m'+i+'.txt');
  for(const name of [...files,...filler])writeFileSync(join(base,name),name);
  await ev('G.settings.autoUpdateEnabled=false;setLang("zh");setInspectorMode("closed",false);G.groupBy="none";navigateTo('+JSON.stringify(base)+',false)');
  await wait('getTab()._loaded&&getTab().entries.length===147&&RHWorkspace.state().layout[0].count===147','fixture list');
  const viewport=await ev('[innerWidth,innerHeight]');
  console.log(viewport,await ev('RHWorkspace.state().backend'));
  const index=name=>ev('getTab().entries.findIndex(e=>e.name==='+JSON.stringify(name)+')');
  const row=async name=>box('file:0:'+await index(name));
  const off=await index('z.txt');
  assert(off>100);
  assert(!(await ev('RHWorkspace.inspect()')).some(h=>h.id==='file:0:'+off));
  async function start(name,selected,press,expected,ctrl=false){
    const frame=await ev('RHWorkspace.state().frames');
    const summary=await ev('(()=>{const tab=getTab(),names='+JSON.stringify(selected)+';tab.sel=new Set(names.map(n=>tab.entries.findIndex(e=>e.name===n)));tab.lastIdx=[...tab.sel][0];RHWorkspace.invalidate();return desktopWorkspaceBrowser.read(0,id=>id).model.dragSummary;})()');
    assert.equal(summary,expected);
    await wait('RHWorkspace.state().frames>'+frame+'&&RHWorkspace.state().layout[0].selected==='+selected.length,'native selection');
    const r=await row(press);
    await mouse('mousePressed',r.x+32,r.y+r.h/2);
    await mouse('mouseMoved',600,330,ctrl);
    await sleep(280);
    const bmp=await app.readMainFrame();
    copyFileSync(bmp.path,join(app.artifactDir,name+'.bmp'));
    const b=readFileSync(bmp.path);
    const card={x:616,y:346,w:selected.length>1&&selected.includes(press)?208:240,h:39};
    for(const bottom of [false,true])checkTabBorder(b,viewport,card,bottom);
    console.log(name,selected.includes(press)&&summary||press,ctrl?'copy':'move');
  }
  await start('folders',folders,'B','拖动 3 个文件夹');await cancel();
  await start('files',files,'a.txt','拖动 3 个文件');await cancel();
  await start('single',['A.one'],'A.one','');await cancel();
  await start('unselected',folders,'b.txt','拖动 3 个文件夹');await cancel();
  assert.deepEqual(readdirSync(join(base,dest)),['marker']);
  const sources=['B','C','z.txt'];
  await start('mixed',sources,'C','拖动 3 个项目',true);
  const target=await row(dest),x=target.x+32,y=target.y+target.h/2;
  await mouse('mouseMoved',x,y,true);
  await mouse('mouseReleased',x,y,true);
  // A .rhfiles-partial-* staging file may temporarily bring the count to four.
  const expected=['marker',...sources].sort();
  await until(()=>sources.every(name=>readdirSync(join(base,dest)).includes(name)),'copy including offscreen row',20000);
  assert.deepEqual(readdirSync(join(base,dest)).sort(),expected);
  for(const name of sources){
    const leaf=name==='z.txt'?name:join(name,'marker');
    for(const root of [base,join(base,dest)])assert.equal(readFileSync(join(root,leaf),'utf8'),name);
  }
  console.log('PASS native previews, cancellation, mixed Ctrl drop, original and copied contents');
}finally{await app.close()}
