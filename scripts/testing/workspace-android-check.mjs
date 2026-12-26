// Only for the disposable WorkspaceQA AVD. See docs/NATIVE-WORKSPACE.md.
// The debug application must already be installed and running.
import {execFileSync as exec} from 'node:child_process';
import {mkdirSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {root} from './source.mjs';

const serial=process.argv[2];
assert.match(serial||'',/^emulator-[0-9]+$/,'Pass an explicit emulator serial');
const bin=process.env.ANDROID_HOME?path.join(process.env.ANDROID_HOME,'platform-tools',process.platform==='win32'?'adb.exe':'adb'):'adb';
const adb=(...args)=>exec(bin,['-s',serial,...args],{windowsHide:true,timeout:30000,encoding:'utf8'}).trim();
assert.equal(adb('emu','avd','name').split(/\s/)[0],'WorkspaceQA');
const directory=path.join(root,'test-artifacts','workspace');
mkdirSync(directory,{recursive:true});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const pkg='com.railgunhamster.rhfiles';
const pid=adb('shell','pidof',pkg);
assert.match(pid,/^[0-9]+$/);
const port=adb('forward','tcp:0','localabstract:webview_devtools_remote_'+pid);
assert.match(port,/^[0-9]+$/);
const info={pid,checks:[]};
let ws;
const check=t=>{info.checks.push(t);console.log(t);writeFileSync(path.join(directory,'android-vulkan.json'),JSON.stringify(info,null,2))};
const same=()=>assert.equal(adb('shell','pidof',pkg),pid);
async function wait(fn,n=60) {
  for(let i=0;i<n;i++){
    const v=await fn();if(v)return v;await sleep(1000);
  }
  throw new Error('Timed out: '+fn.toString().slice(0,120))
}
async function run(){
  same();
  const target=await wait(async()=>{
    try{const urls=await(await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(3500)})).json();
      return urls.find(t=>/^https?:\/\/tauri\.localhost\//.test(t.url)&&t.webSocketDebuggerUrl)
    }catch{return false}
  },130);
  ws=new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject});
  let num=0;
  const send=(method,params)=>new Promise((resolve,reject)=>{
    const id=++num;
    const timer=setTimeout(()=>reject(new Error('No CDP response '+method)),35000);
    ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id!==id)return;clearTimeout(timer);if(m.error||m.result?.exceptionDetails)reject(Error(JSON.stringify(m.error||m.result.exceptionDetails)));else resolve(m.result)};
    ws.send(JSON.stringify({id,method,params}));
  });
  const evaluate=async expression=>(await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})).result.value;
  const state=()=>evaluate('window.RHWorkspace?.state()');
  const hit=async id=>evaluate('RHWorkspace.inspect().then(h=>h.find(i=>i.id==='+JSON.stringify(id)+')?.rect)');
  const touch=(type,pt)=>send('Input.dispatchTouchEvent',{type,touchPoints:pt?[pt]:[]});
  const targetPoint=async id=>{const r=await wait(()=>hit(id),12);return{x:r.x+r.w*.39,y:r.y+r.h*.5}};
  const tap=async (id,delay=120)=>{await touch('touchStart',await targetPoint(id));await sleep(delay);await touch('touchEnd')};
  const compare=async name=>{
    if(process.env.RHFILES_WORKSPACE_COMPARE!=='1')return;
    const offsets=await evaluate(`(async()=>{
      const frame=document.querySelector('#workbench iframe'),origin=frame.getBoundingClientRect();
      const actual=await RHWorkspace.inspect();
      return ['btn-menu','btn-search','btn-overflow','btn-home','btn-up'].flatMap(id=>{
        const b=frame.contentDocument.getElementById(id).getBoundingClientRect();
        const h=actual.find(i=>i.id==='phone:0:'+id)?.rect;
        if(!b.width&&!h)return [];
        if(!b.width||!h)throw Error('Missing navigation button '+id);
        return [{id,dx:origin.x+b.x+b.width/2-h.x-h.w/2,dy:origin.y+b.y+b.height/2-h.y-h.h/2,
          width:h.w,height:h.h}];
      });
    })()`);
    assert.equal(offsets.length,name==='home'?3:5);
    for(const {id,dx,dy,width,height} of offsets){
      assert.ok(Math.abs(dx)<=2 && Math.abs(dy)<=2 && width>=40 && height>=40,
        name+' navigation '+id+' has offset '+dx+','+dy+' and size '+width+'x'+height);
    }
    info[name+'Navigation']=offsets;
    async function screenshot(suffix){
      await sleep(1600);
      const png=exec(bin,['-s',serial,'exec-out','screencap','-p'],{windowsHide:true,timeout:30000,maxBuffer:20*1024*1024});
      assert.equal(png.subarray(1,4).toString(),'PNG');
      writeFileSync(path.join(directory,'fixture-emulator-'+name+suffix+'.png'),png);
    }
    await screenshot('');
    try {
      await evaluate("RHWorkspace.setMode('web')");
      await wait(async()=>!(await state()).active);
      await screenshot('-reference');
    }finally{
      await evaluate("RHWorkspace.setMode('native')");
      await wait(async()=>(await state()).active);
    }
    same();
    check('Compared Android '+name+' with system insets');
  };
  let previous='';
  info.first=await wait(async()=>{
    const s=await state();
    if(previous!==s?.reason){previous=s?.reason;console.log('startup',previous)}
    if(s && !s.active && s.reason && !['boot','storage','loading','hidden','placeholder','startup','pane','layout','zero-size'].includes(s.reason))throw Error(s.reason);
    return s?.active&&s.frames>0?s:false;
  },205);
  assert.match(info.first.backend,/Vulkan/);
  check('Vulkan first frame '+info.first.backend);
  if(!info.first.layout[0].home){await tap('phone:0:btn-home');await wait(async()=> (await state()).layout[0].home)}
  await compare('home');
  await tap('phone:0:tile-downloads');
  await wait(async()=>{const s=await state();return s.active&&!s.layout[0].home&&s.layout[0].count===1});
  assert.equal(await evaluate("document.querySelector('iframe').contentDocument.body.innerText.includes('WorkspaceTest')"),true);
  check('Opened downloads with only the generated fixture');
  await tap('file:0:0');
  info.list=await wait(async()=>{const s=await state();return s.active&&s.layout[0].count===130?s:false});
  check('Displayed 130 generated files');
  const parent=await hit('phone:0:crumb-0'),leaf=await hit('phone:0:crumb-1');
  assert.ok(parent && leaf && parent.x+parent.w<=leaf.x,'Both download breadcrumbs must be tappable');
  check('Parent and current folder have separate breadcrumb targets');
  await compare('folder');
  await tap('file:0:2',1300);
  await wait(async()=>(await state()).layout[0].selected===1,20);
  await tap('file:0:3');
  await wait(async()=>(await state()).layout[0].selected===2,20);
  check('Long press and select two files');
  await tap('phone:0:sel-close');
  await wait(async()=>(await state()).layout[0].selected===0);
  check('Exit selection');
  const view=(await state()).scrolls.find(x=>x.id==='files:0');
  const x=view.rect.x+view.rect.w*.5,y=view.rect.y+view.rect.h*.75;
  await touch('touchStart',{x,y});
  for(const step of [24,88,135,267])await touch('touchMove',{x,y:y-step});
  await touch('touchEnd');
  info.end=await wait(async()=>{const s=await state();return s.active&&s.scrolls.find(r=>r.id==='files:0'&&r.offset>0)&&!s.layout[0].selected?s:false});
  check('Scrolled while keeping selection empty');
  assert.match(info.end.backend,/Vulkan/);
  // Wait for any trailing gesture frames, not just the first move.
  await sleep(5500);
  const healthy=async()=>{
    const v=await state();assert(v.active,'No presentation after scrolling: '+v.reason);
    assert.match(v.backend,/Vulkan/);assert.equal(v.layout[0].selected,0);
    return v;
  };
  await healthy();
  for(let n=0;n<3;n++){
    await touch('touchStart',{x,y});
    for(const step of [24,76,115,165])await touch('touchMove',{x,y:y-step});
    await touch('touchEnd');
    await sleep(800);
    await healthy();
  }
  await sleep(3000);
  info.idle=await healthy();check('Three additional swipes and idle frame stable');
  same();
  await tap('phone:0:btn-home');
  await wait(async()=>{const s=await state();return s?.active&&s.layout[0].home},30);
  check('Returned home');
  adb('shell','input','keyevent','3');
  await sleep(3500);
  adb('shell','am','start','-n',pkg+'/.MainActivity');
  info.resumed=await wait(async()=>{const s=await state();return s?.active&&s.frames>0&&s.layout[0].home?s:false},45);
  await sleep(3000);
  info.resumed=await healthy();check('Vulkan after resume');
  const log=adb('logcat','-d','--pid',pid,'-t','1200');
  if(/panicked at|GPU workspace panic|Time shouldn't move backwards|Fatal signal|FATAL EXCEPTION/.test(log))throw Error('Panic or driver crash recorded by the application process');
  same();info.passed=true;check('Same process, no panic or driver crash');
}

try {
  await run();
} finally {
  ws?.close();
  adb('forward','--remove','tcp:'+port);
}
