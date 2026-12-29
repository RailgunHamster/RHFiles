// Real native layout commands in a private test profile. No system pointer
// events. Requires the admitted owned-frame reader and RHFILES_NATIVE_PLAYER_QA.
import assert from 'node:assert/strict';
import {launchApp,until,sleep} from './app-session.mjs';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const profileDirectory=fs.mkdtempSync(join(tmpdir(),'rhfiles-views-'));
process.env.WEBVIEW2_USER_DATA_FOLDER=join(profileDirectory,'webview');
fs.mkdirSync(process.env.WEBVIEW2_USER_DATA_FOLDER);
const app=await launchApp({emulateFocus:true,profileDirectory,documentTimeoutMs:120000});
const ev=app.evaluate;
const box=id=>until(async()=>(await ev('RHWorkspace.inspect()')).find(h=>h.id===id)?.rect,id);
const send=(type,b)=>app.send('Input.dispatchMouseEvent',{type,x:b.x+b.w/2,y:b.y+b.h/2,button:type==='mouseMoved'?'none':'left',buttons:type==='mousePressed'?1:0,clickCount:type==='mouseMoved'?0:1});
const click=async b=>{await send('mouseMoved',b);await send('mousePressed',b);await send('mouseReleased',b);await sleep(160)};
const capture=async name=>{
  const bmp=await app.readMainFrame();
  fs.copyFileSync(bmp.path,join(app.artifactDir,name+'.bmp'));
  return fs.readFileSync(bmp.path);
};
function count(b,viewport,rect,accept){
  const w=b.readInt32LE(18),h=b.readInt32LE(22),start=b.readUInt32LE(10);
  const sx=w/viewport[0],sy=Math.abs(h)/viewport[1];
  assert.equal(b.readUInt16LE(28),32);
  let pixels=0;
  for(let x=Math.ceil(rect.x*sx);x<(rect.x+rect.w)*sx;x++)
    for(let y=Math.ceil(rect.y*sy);y<(rect.y+rect.h)*sy;y++){
      const p=start+4*((h>0?h-y-1:y)*w+x);
      if(accept(b[p+2],b[p+1],b[p]))pixels++;
    }
  return pixels;
}
try{
  const base=join(app.directory,'sort-fixture');
  fs.mkdirSync(base);
  for(const n of [3,1,2]){fs.writeFileSync(join(base,'name-'+n+['','.txt','.csv','.log'][n]),'x'.repeat(4-n));await sleep(110);}
  await until(()=>ev('G.startupReady&&RHWorkspace.active()'),'native');
  await ev('G.settings.autoUpdateEnabled=false;setLang("zh");applyTheme("light",false);setInspectorMode("closed",false);G.groupBy="none";navigateTo('+JSON.stringify(base)+',false)');
  await until(()=>ev('getTab()._loaded&&getTab().entries.length===3&&RHWorkspace.state().layout[0].count===3'),'list');
  const viewport=await ev('[innerWidth,innerHeight,devicePixelRatio,RHWorkspace.state().backend]');
  console.log('Evidence',app.artifactDir,viewport);
  for(const mode of ['details','thumbnails','cards','columns']){
    const b=await box('layout:'+mode);
    await send('mouseMoved',b); await sleep(850);
    console.log('hover',mode,b);
    const hovered=await capture('hover-'+mode);
    const ink=count(hovered,viewport,{x:b.x+1,y:b.y+b.h+9,w:b.w-2,h:22},(r,g,b)=>Math.max(r,g,b)<100);
    assert(ink>10,mode+' lacks tooltip text');
    await click(b);
    await until(()=>ev('G.layout==='+JSON.stringify(mode)),'mode '+mode);
    if(mode==='cards'||mode==='thumbnails'){
      const sorted=await capture('sort-'+mode);
      for(const key of ['details','thumbnails','cards','columns']){
        const hit=await box('layout:'+key);
        const blue=count(sorted,viewport,hit,(r,g,b)=>b>195&&b-r>120&&b-g>75);
        assert.equal(blue>8,key===mode,'selected glyph for '+mode+' / '+key+' pixels='+blue);
      }
      for(const field of ['name','modified','created','type','size']){
        const id='sort:0:'+field;
        const h=await box(id);
        await click(h);
        await until(()=>ev('getTab().sortF==='+JSON.stringify(field)),'sort '+field);
        const before=await ev('[getTab().sortAsc,getTab().entries.map(e=>e.name)]');
        await click(await box(id));
        const after=await until(async()=>{const a=await ev('[getTab().sortAsc,getTab().entries.map(e=>e.name)]');return a[0]!==before[0]&&a},'reverse '+field);
        assert.deepEqual(before[1].slice().reverse(),after[1]);
        console.log('PASS',mode,field,before,after);
      }
    }
  }
  console.log('PASS all four layout commands and ten sorting controls both directions');
}finally{await app.close()}
