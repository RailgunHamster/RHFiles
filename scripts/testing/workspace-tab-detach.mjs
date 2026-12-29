// Windows release E2E. Use app-session's private data root and WebView2 port.
// Only input to our own WebView is synthesized. No global mouse or desktop capture.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdirSync,writeFileSync,copyFileSync,readFileSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {launchApp,until,sleep} from './app-session.mjs';
import {isLoadedMainTarget} from './app-startup-target.mjs';
import {checkTabBorder} from './tab-border.mjs';

const profileDirectory=mkdtempSync(join(tmpdir(),'rhfiles-tab-profile-'));
// A fresh Server RDP profile can spend over a minute creating its initial
// WebView. This allowance is only for startup, never for the gesture itself.
process.env.WEBVIEW2_USER_DATA_FOLDER=join(profileDirectory,'webview');
mkdirSync(process.env.WEBVIEW2_USER_DATA_FOLDER);
const app=await launchApp({desktopId:'qa-tab-transfer',emulateFocus:true,profileDirectory,documentTimeoutMs:150000});
const ev=app.evaluate;
const wait=(expr,why)=>until(()=>ev(expr),why,20000);
const list=async()=> (await (await fetch('http://127.0.0.1:'+app.port+'/json/list')).json()).filter(isLoadedMainTarget);
async function inspectWindow(target){
  const socket=new WebSocket(target.webSocketDebuggerUrl);
  try{
    await once(socket,'open');
    socket.send(JSON.stringify({id:1,method:'Runtime.evaluate',params:{
      expression:'G.startupReady&&({label:G.windowLabel,path:getTab().path,loaded:getTab()._loaded,sort:getTab().sortF,ascending:getTab().sortAsc,native:RHWorkspace.active()})',
      returnByValue:true,
    }}));
    const [reply]=await once(socket,'message',{signal:AbortSignal.timeout(4000)});
    return JSON.parse(reply.data)?.result?.result?.value;
  } finally {socket.close()}
}
const mouse=(type,x,y,buttons=1)=>app.send('Input.dispatchMouseEvent',{
  type,x,y,buttons,button:type==='mouseMoved'?'none':'left',clickCount:type==='mouseMoved'?0:1,
});
const press=({x,y,h})=>mouse('mousePressed',x+23,y+h/2);
const box=id=>until(async()=>(await ev('RHWorkspace.inspect()')).find(h=>h.id===id)?.rect,id);
let baseline;
const shot=async (name,rect,edges=[])=>{
  if(process.env.RHFILES_TAB_PIXELS==='1'){
    const frame=await app.readMainFrame();
    copyFileSync(frame.path,join(app.artifactDir,name+'.bmp'));
    const pixels=readFileSync(frame.path);
    const viewport=await ev('[innerWidth,innerHeight]');
    for(const [id,r,bottom,accent] of edges){
      console.log(name,id,checkTabBorder(pixels,viewport,r,bottom,accent));
    }
    if(!rect){baseline=pixels;return}
    const w=pixels.readInt32LE(18),h=pixels.readInt32LE(22),offset=pixels.readUInt32LE(10);
    assert.equal(pixels.readUInt16LE(28),32);
    assert.equal(baseline.length,pixels.length);
    const [width,height]=viewport;
    const x0=Math.floor(rect.x*w/width),x1=Math.min(w,Math.floor((rect.x+rect.w)*w/width));
    const y0=Math.floor(rect.y*Math.abs(h)/height),y1=Math.min(Math.abs(h),Math.floor((rect.y+rect.h)*Math.abs(h)/height));
    let changed=0;
    for(let row=y0;row<y1;row++)for(let x=x0;x<x1;x++){
      const i=offset+4*((h<0?row:h-1-row)*w+x);
      if(Math.abs(pixels[i]-baseline[i])+Math.abs(pixels[i+1]-baseline[i+1])+Math.abs(pixels[i+2]-baseline[i+2])>50)changed++;
    }
    assert(changed>100,'expected a moving tab in the indicated region: '+name);
    console.log(name,'changed pixels',changed);
  }
};
try{
  console.log('Evidence',app.artifactDir);
  await wait('G.startupReady&&RHWorkspace.active()','native workspace');
  const paths=['资料甲','资料乙','资料丙'].map(n=>join(app.directory,n));
  paths.forEach(p=>mkdirSync(p));
  await ev('G.settings.autoUpdateEnabled=false;setInspectorMode("closed",false);navigateTo('+JSON.stringify(paths[0])+',false)');
  for(const p of paths.slice(1)){
    await ev('addTab('+JSON.stringify(p)+',false)');
    await wait('getTab()._loaded&&getTab().path==='+JSON.stringify(p),'open fixture');
  }
  const ids=await ev('G.tabs.map(t=>t.id)');
  assert.equal(ids.length,3);
  const [a,b,c]=ids;
  const target=await box('tab:0:'+b);
  const source=await box('tab:0:'+a);
  const pos=target.x+target.w/2, y=target.y+target.h/2;
  console.log('Rects',source,target,await ev('RHWorkspace.state().backend'));
  const before=await list();
  assert.equal(before.length,1);
  const active=await box('tab:0:'+c);
  await shot('before',null,[['active',active],['inactive',target,false,false]]);
  await press(source);
  await mouse('mouseMoved',pos,y);
  await wait('document.querySelector("[style*=grabbing]")!==null','grabbing cursor');
  const ghost={x:pos-23,y:y+source.h/2+3,w:source.w,h:source.h};
  await shot('dragging',{x:target.x+target.w+1,y:target.y,w:3,h:target.h},
    [['active',active],['preview-top',ghost],['preview-bottom',ghost,true]]);
  await mouse('mouseReleased',pos,y,0);
  await wait('JSON.stringify(G.tabs.map(t=>t.id))==='+JSON.stringify(JSON.stringify([b,a,c])),'native reorder');
  const moved=await box('tab:0:'+a);
  await press(moved);
  await mouse('mouseMoved',-35,95);
  await app.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await app.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await mouse('mouseReleased',-35,95,0);
  await sleep(500);
  assert.equal((await list()).length,1);
  assert.deepEqual(await ev('G.tabs.map(t=>t.id)'),[b,a,c]);
  const d=await box('tab:0:'+a);
  await press(d);
  await mouse('mouseMoved',d.x+30,90);
  await wait('document.querySelector("[style*=grabbing]")!==null','drag started');
  await ev('window.__tabSample=[];window.__tabTimer=setInterval(()=>{let s=RHWorkspace.state(),v=__tabSample;if(v.at(-1)?.frame!==s.frames)v.push({frame:s.frames,ms:s.frameMs,at:performance.now(),nativeUs:s.tabDragUs})},3);true');
  for(let i=0;i<135;i++){
    await mouse('mouseMoved',d.x+45+Math.sin(i/14)*65,100+Math.cos(i/9)*30);
    await sleep(7);
  }
  const samples=await ev('clearInterval(__tabTimer);__tabSample');
  const durations=samples.map(s=>s.ms).sort((a,b)=>a-b);
  const gaps=samples.slice(1).map((s,i)=>s.at-samples[i].at).sort((a,b)=>a-b);
  const pct=(xs,p)=>xs[Math.ceil(xs.length*p)-1];
  const summary={frames:samples.length,firstMs:samples[0]?.ms,medianMs:pct(durations,.5),p95Ms:pct(durations,.95),
    p99Ms:pct(durations,.99),maxMs:durations.at(-1),p95Gap:pct(gaps,.95),p99Gap:pct(gaps,.99)};
  writeFileSync(join(app.artifactDir,'drag-frames.json'),JSON.stringify({summary,samples}));
  console.log('Native frame replies',summary);
  assert(samples.length>=12,'drag needs multiple native frames');
  await shot('moving',{x:d.x,y:83,w:d.w,h:100});
  await mouse('mouseMoved',-65,130);
  await sleep(150);
  assert.equal((await list()).length,1);
  await mouse('mouseReleased',-65,130,0);
  const child=await until(async()=>(await list()).find(t=>t.id!==before[0].id),'new WebView',30000);
  const accepted=await until(async()=>{const value=await inspectWindow(child);return value?.native&&value},'new workspace',20000);
  console.log('Destination',accepted);
  assert.equal(accepted.path,paths[0]);
  assert.equal(accepted.loaded,true);
  assert.notEqual(accepted.label,'main');
  await wait('G.tabs.length===2','source released only after navigation');
  assert.deepEqual(await ev('G.tabs.map(t=>t.id)'),[b,c]);
  assert.equal((await list()).length,2);
  console.log('PASS native tab feedback, reorder, Escape, tear-off and acknowledged source close');
  if(process.env.RHFILES_TAB_SPLIT==='1'){
    // Keep the right pane's replacement folder inside this disposable fixture.
    const left=await ev('G.tabs.map(t=>t.path)');
    await ev('G.homeDirPath='+JSON.stringify(paths[1])+';toggleDualPane(true);true');
    await wait('G.dualOn&&G.rpTabs.length===1&&G.rp?._loaded','one right tab');
    const oldRight=await ev('({path:G.rp.path,id:G.rp.id})');
    assert.equal(oldRight.path,paths[2]);
    const right=await box('tab:1:'+oldRight.id);
    const existing=new Set((await list()).map(t=>t.id));
    const x=await ev('innerWidth+65');
    await press(right);
    await mouse('mouseMoved',right.x+48,85);
    await wait('document.querySelector("[style*=grabbing]")!==null','right drag started');
    await mouse('mouseMoved',x,120);
    await mouse('mouseReleased',x,120,0);
    const next=await until(async()=>(await list()).find(t=>!existing.has(t.id)),'right tear-off',30000);
    const other=await until(async()=>{const v=await inspectWindow(next);return v?.native&&v},'right destination',20000);
    assert.equal(other.path,oldRight.path);
    assert.equal(other.loaded,true);
    await wait('G.rpTabs.length===1&&G.rp?._loaded&&G.rp.path===G.homeDirPath','right replacement folder');
    assert.deepEqual(await ev('G.tabs.map(t=>t.path)'),left);
    assert.equal((await list()).length,3);
    console.log('PASS right pane tear-off, replacement folder and unchanged left pane');
  }
} catch(error){
  console.error(await ev('({active:RHWorkspace.active(),backend:RHWorkspace.state().backend,reason:RHWorkspace.state().reason,ids:G.tabs.map(t=>t.id),url:location.pathname})').catch(()=>null));
  throw error;
} finally {await app.close()}
