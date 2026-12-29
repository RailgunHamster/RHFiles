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
  const folders=['01 角色模型','02 场景模型','03 地表贴图','04 动作捕捉','05 界面设计','06 音效素材','07 美术资源','08 验收截图','09 星港宣传图夏季发布会最终修订稿横版','10 星港宣传图夏季发布会最终修订稿竖版'],dest='11 本月交付',files=['a.txt','b.txt','z.txt'];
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
  const key=async(code,down=true,ctrl=false,repeat=false)=>{
    const vk={Space:32,Home:36,End:35,PageDown:34,PageUp:33,ControlLeft:17};
    await app.send('Input.dispatchKeyEvent',{type:down?'keyDown':'keyUp',code,autoRepeat:repeat,
      key:code==='Space'?' ':code==='ControlLeft'?'Control':code,windowsVirtualKeyCode:vk[code],modifiers:ctrl?2:0});
  };
  const tap=async code=>{await key(code);await key(code,false)};
  let pos;
  async function capture(name,{count,folders,expanded=false,ctrl=false,target=false,page=0}){
    await sleep(220);
    const bmp=await app.readMainFrame();
    copyFileSync(bmp.path,join(app.artifactDir,name+'.bmp'));
    const b=readFileSync(bmp.path);
    const compact=count>10&&!expanded,cols=count>5&&!compact?2:1;
    const shown=compact?5:expanded?Math.min(20,count-page):count;
    const width=(expanded?(cols===2?672:464):cols===2?408:compact||target?292:248)+(ctrl?30:0);
    const h=12+Math.ceil(shown/cols)*(count===1?28:29)+(compact||expanded&&count>shown?28:0)+(target?28:0);
    const axis=(p,size,max)=>p+size+16<=max?p+16:Math.max(0,p-size-16);
    const card={x:axis(pos.x,width,viewport[0]),y:axis(pos.y,h,viewport[1]),w:width,h};
    const parts=folderComponents(b,viewport,card);
    console.log(name,JSON.stringify(card),'folder icons',parts.length);
    assert.equal(parts.length,folders,name+' visible folder icons');
    for(const bottom of [false,true])checkTabBorder(b,viewport,card,bottom);
    // Every visible row must contain ink to the right of its icon. This
    // rejects the previous icons-only release and empty/blank labels.
    const w=b.readInt32LE(18),height=b.readInt32LE(22),offset=b.readUInt32LE(10);
    const sx=w/viewport[0],sy=Math.abs(height)/viewport[1],cell=(width-16-(ctrl?30:0))/cols;
    const sig=(x,y)=>{
      const px=Math.floor((card.x+x)*sx),py=Math.floor((card.y+y)*sy);
      const i=offset+4*((height<0?py:height-1-py)*w+px);
      return [b[i+2],b[i+1],b[i]];
    };
    const background=sig(6,14);
    // Accent blue on the dark background has very little red contrast.
    const contrast=(x,y)=>Math.max(...sig(x,y).map((v,i)=>Math.abs(v-background[i])));
    function ink(x,y,width,rows=23){
      let n=0;
      for(let j=0;j<rows;j+=.5)for(let k=0;k<width;k+=.5)if(contrast(x+k,y+j)>60)n++;
      return n;
    }
    for(let i=0;i<shown;i++){
      const col=i%cols,line=Math.floor(i/cols);
      assert(ink(37+col*cell,9+line*29,cell-35)>14,'missing visible name '+i);
      if(i<folders)assert(parts.some(p=>Math.abs(p.x-20-col*cell)<3&&Math.abs(p.y-20-line*29)<4),'missing icon beside item '+i);
    }
    if(target||compact||expanded&&count>shown)assert(ink(12,h-30,width-24)>60,'missing action or paging footer');
    if(ctrl)assert(contrast(width-16,h/2+5)>100,'copy badge');
    assert(await ev('RHWorkspace.active()'));
    return card;
  }
  async function start(name,selected,press,folders,ctrl=false,live=false){
    if(!live){
      const frame=await ev('RHWorkspace.state().frames');
      await ev('(()=>{const tab=getTab(),indices=new Map(tab.entries.map((e,i)=>[e.name,i]));tab.sel=new Set('+JSON.stringify(selected)+'.map(n=>indices.get(n)));tab.lastIdx=[...tab.sel][0];RHWorkspace.invalidate();return true;})()');
      await wait('RHWorkspace.state().frames>'+frame,'selection updated');
    }
    await wait('RHWorkspace.state().layout[0].selected==='+selected.length,'native selection');
    const r=await row(press);
    pos={x:440,y:r.y+r.h/2};
    await mouse('mousePressed',r.x+32,pos.y);
    await mouse('mouseMoved',pos.x,pos.y,ctrl);
    return capture(name,{count:selected.includes(press)?selected.length:1,folders,ctrl});
  }
  await click(folders[0],false);
  await wait('getTab().sel.size===1','first folder selected');
  await click(folders[9],true);
  await wait('getTab().sel.size===10','shift range selected');
  assert.deepEqual(await ev('[...getTab().sel].map(i=>getTab().entries[i].name).sort()'),folders);
  const ten=await start('ten',folders,folders[1],10,false,true);
  const before=await ev('RHWorkspace.state().frames');
  for(let i=0;i<75;i++){
    await mouse('mouseMoved',480+Math.sin(i/6)*80,pos.y+Math.cos(i/7)*50);
    await sleep(9);
  }
  const frames=await ev('RHWorkspace.state().frames')-before;
  console.log('Native frame replies during 75 moves',frames);
  assert(frames>=12);
  await mouse('mouseMoved',pos.x,pos.y);
  await key('Space');await key('Space',true,false,true);
  await capture('ten-wide',{count:10,folders:10,expanded:true});
  await key('Space',false);await capture('ten-restored',{count:10,folders:10});
  await cancel();
  const clear=await app.readMainFrame();
  assert.equal(folderComponents(readFileSync(clear.path),viewport,ten).length,0);
  for(const n of [1,5,6]){
    await start('pick'+n,folders.slice(0,n),folders[0],n);await cancel();
  }
  await start('files',files,'a.txt',0);await cancel();
  await start('unselected',folders,'b.txt',0);await cancel();
  assert.deepEqual(readdirSync(join(base,dest)),['marker']);
  const sources=[folders[1],folders[2],'z.txt'];
  await start('mixed',sources,folders[2],2,true);
  await key('Space',true,true);
  const target=await row(dest),x=target.x+32,y=target.y+target.h/2;
  pos={x,y};
  await mouse('mouseMoved',x,y,true);
  await key('ControlLeft',false);
  await capture('move',{count:3,folders:2,expanded:true,target:true});
  await key('ControlLeft',true,true);
  await capture('target',{count:3,folders:2,expanded:true,ctrl:true,target:true});
  await mouse('mouseReleased',x,y,true);
  await key('Space',false,true);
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
  for(const count of [11,512]){
    const selected=[...names.slice(0,count-1),names.at(-1)];
    const scroll=()=>ev("RHWorkspace.state().scrolls.find(s=>s.id==='files:0')?.offset");
    await start('compact'+count,selected,names[0],5);
    const offset=await scroll();
    assert(Number.isFinite(offset),'underlying scroll offset is available');
    await key('Space');
    await capture('full'+count,{count,folders:Math.min(count,20),expanded:true});
    if(count===512){
      await app.send('Input.dispatchMouseEvent',{type:'mouseWheel',...pos,buttons:1,deltaX:0,deltaY:120});
      await capture('wheel',{count,folders:20,expanded:true,page:20});
      await tap('End');await key('Space',true,false,true);
      await capture('last',{count,folders:12,expanded:true,page:500});
      await tap('PageUp');await capture('previous',{count,folders:20,expanded:true,page:480});
      await tap('PageDown');await capture('forward',{count,folders:12,expanded:true,page:500});
      await tap('Home');
      await capture('first',{count,folders:20,expanded:true});
      assert.equal(await scroll(),offset,'underlying list must not scroll');
      assert.deepEqual(await ev('[...getTab().sel].map(i=>getTab().entries[i].name)'),selected);
    }
    await key('Space',false);
    await capture('collapsed'+count,{count,folders:5});
    await key('Space');await cancel();await key('Space',false);
    assert.equal(await ev('getTab().sel.size'),count);
  }
  console.log('PASS responsive names, hold/repeat/release, paging, cancellation and selection');
}finally{await app.close()}
