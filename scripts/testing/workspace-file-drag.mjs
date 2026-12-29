// Exercise the packaged native renderer, with input and files scoped to our
// own test process. Never drag to an external application or the real desktop.
import assert from 'node:assert/strict';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {launchApp,until,sleep} from './app-session.mjs';
import {checkTabBorder} from './tab-border.mjs';
import {folderComponents} from './drag-icon-count.mjs';

const profileDirectory=mkdtempSync(join(tmpdir(),'rhfiles-drag-profile-'));
process.env.WEBVIEW2_USER_DATA_FOLDER=join(profileDirectory,'webview');
mkdirSync(process.env.WEBVIEW2_USER_DATA_FOLDER);
const app=await launchApp({desktopId:'qa-file-drag',emulateFocus:true,profileDirectory,documentTimeoutMs:150000});
const ev=app.evaluate;
const wait=(expr,why)=>until(()=>ev(expr),why,20000);
const box=id=>until(async()=>(await ev('RHWorkspace.inspect()')).find(h=>h.id===id)?.rect,id);
const mouse=(type,x,y,ctrl=false,shift=false)=>app.send('Input.dispatchMouseEvent',{
  type,x,y,modifiers:ctrl?2:shift?8:0,buttons:type==='mouseReleased'?0:1,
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
  const folders=['A.one','B','C','D','E','F','G','H','I','J'],dest='K',files=['a.txt','b.txt','z.txt'];
  mkdirSync(base);
  for(const name of [...folders,dest]){
    mkdirSync(join(base,name));
    writeFileSync(join(base,name,'marker'),name);
  }
  const filler=Array.from({length:140},(_,i)=>'m'+i+'.txt');
  for(const name of [...files,...filler])writeFileSync(join(base,name),name);
  const dark=process.env.RHFILES_DRAG_DARK==='1';
  async function navigate(path,count){
    await ev('navigateTo('+JSON.stringify(path)+',false)');
    await wait('getTab()._loaded&&getTab().entries.length==='+count+'&&RHWorkspace.state().layout[0].count==='+count,'fixture list');
  }
  await ev('G.settings.autoUpdateEnabled=false;setLang("'+(dark?'en':'zh')+'");applyTheme("'+(dark?'dark':'light')+'",false);setInspectorMode("closed",false);G.groupBy="none";true');
  await navigate(base,154);
  const viewport=await ev('[innerWidth,innerHeight]');
  console.log(viewport,await ev('RHWorkspace.state().backend'));
  const index=name=>ev('getTab().entries.findIndex(e=>e.name==='+JSON.stringify(name)+')');
  const row=async name=>box('file:0:'+await index(name));
  const off=await index('z.txt');
  assert(off>100);
  assert(!(await ev('RHWorkspace.inspect()')).some(h=>h.id==='file:0:'+off));
  async function click(name,shift){
    const r=await row(name);
    for(const type of ['mousePressed','mouseReleased'])await mouse(type,r.x+32,r.y+r.h/2,false,shift);
  }
  async function start(name,selected,press,folderCount,ctrl=false,live=false){
    if(!live){
      const frame=await ev('RHWorkspace.state().frames');
      await ev('(()=>{const tab=getTab(),indices=new Map(tab.entries.map((e,i)=>[e.name,i]));tab.sel=new Set('+JSON.stringify(selected)+'.map(n=>indices.get(n)));tab.lastIdx=[...tab.sel][0];RHWorkspace.invalidate();return true;})()');
      await wait('RHWorkspace.state().frames>'+frame,'selection updated');
    }
    await wait('RHWorkspace.state().layout[0].selected==='+selected.length,'native selection');
    const icons=await ev('desktopWorkspaceBrowser.read(0,id=>id).model.dragIcons');
    const r=await row(press);
    await mouse('mousePressed',r.x+32,r.y+r.h/2);
    await mouse('mouseMoved',600,330,ctrl);
    await sleep(280);
    const bmp=await app.readMainFrame();
    copyFileSync(bmp.path,join(app.artifactDir,name+'.bmp'));
    const b=readFileSync(bmp.path);
    const n=selected.includes(press)?selected.length:1;
    const cols=n<=5?n:n<=10?Math.ceil(n/2):Math.ceil(Math.sqrt(1.6*n));
    const rows=Math.ceil(n/cols),pitch=Math.min(32,240/cols,160/rows);
    const card={x:616,y:346,w:n===1?240:pitch*cols+16+(ctrl?30:0),h:n===1?39:pitch*rows+16};
    for(const bottom of [false,true])checkTabBorder(b,viewport,card,bottom);
    const parts=folderComponents(b,viewport,card);
    console.log(name,icons,'folders in native frame',parts.length);
    assert.equal(parts.length,folderCount,name+' folder glyphs');
    if(name==='ten'){
      const top=parts.filter(p=>p.y<40),bottom=parts.filter(p=>p.y>=40);
      for(const line of [top,bottom]){
        assert.equal(line.length,5);
        line.sort((a,b)=>a.x-b.x);
        line.forEach((p,i)=>assert(Math.abs(p.x-(24+i*32))<2));
      }
      const start=await ev('RHWorkspace.state().frames');
      for(let i=0;i<75;i++){
        await mouse('mouseMoved',580+Math.sin(i/6)*80,330+Math.cos(i/7)*50);
        await sleep(9);
      }
      const frames=await ev('RHWorkspace.state().frames')-start;
      console.log('Native frame replies during 75 moves',frames);
      assert(frames>=12);
      await mouse('mouseMoved',600,330);
      await sleep(160);
      const after=await app.readMainFrame();
      assert.equal(folderComponents(readFileSync(after.path),viewport,card).length,10);
    }
  }
  await click('A.one',false);
  await wait('getTab().sel.size===1','first folder selected');
  await click('J',true);
  await wait('getTab().sel.size===10','shift range selected');
  assert.deepEqual(await ev('[...getTab().sel].map(i=>getTab().entries[i].name).sort()'),folders);
  await start('ten',folders,'B',10,false,true);await cancel();
  const clear=await app.readMainFrame();
  assert.equal(folderComponents(readFileSync(clear.path),viewport,{x:616,y:346,w:176,h:80}).length,0);
  await start('folders',folders.slice(0,3),'B',3);await cancel();
  await start('files',files,'a.txt',0);await cancel();
  await start('single',['A.one'],'A.one',1);await cancel();
  await start('unselected',folders,'b.txt',0);await cancel();
  assert.deepEqual(readdirSync(join(base,dest)),['marker']);
  const sources=['B','C','z.txt'];
  await start('mixed',sources,'C',2,true);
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
  const dense=join(app.directory,'dense');
  mkdirSync(dense);
  const names=Array.from({length:512},(_,i)=>'Folder-'+String(i).padStart(3,'0'));
  for(const name of names)mkdirSync(join(dense,name));
  await navigate(dense,names.length);
  for(const count of [50,143,512]){
    const selected=[...names.slice(0,count-1),names.at(-1)];
    await start('grid'+count,selected,names[0],count);await cancel();
  }
  console.log('PASS 10, 50, 143 and 512 individual folder icons including offscreen selection');
}finally{await app.close()}
