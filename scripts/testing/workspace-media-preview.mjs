// Exercise the real asset protocol, playback events, wgpu preview and inspector
// lifecycle in a disposable profile. All media is generated silence/test patterns.
import {launchApp,until,sleep} from './app-session.mjs';
import {join,resolve} from 'node:path';
import {mkdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';

let server;
const app=await launchApp({desktopId:'workspace-media',emulateFocus:true});
try {
  const generate=(src,...args)=>execFileSync(process.env.FFMPEG||resolve('src-tauri/thirdparty/ffmpeg.exe'),
    ['-hide_banner','-loglevel','error','-f','lavfi','-i',src,...args],{windowsHide:true,timeout:30000});
  const clips=join(app.directory,'Generated files');
  mkdirSync(clips);
  const video='sample.mp4',audio='silence.wav';
  generate('testsrc2=size=640x360:rate=25','-t','24','-an','-c:v','libx264','-preset','ultrafast','-movflags','+faststart',join(clips,video));
  generate('anullsrc=r=44100:cl=mono','-t','24',join(clips,audio));
  const state=()=>app.evaluate('RHFilesAPI.invoke("preview.media.state",{})');
  const control=(command,value)=>app.evaluate('RHFilesAPI.invoke("preview.media.control",'+JSON.stringify({command,value})+')');
  const select=name=>app.evaluate('(async()=>{G.lastActivePane="left";const tab=getTab(),i=tab.entries.findIndex(e=>e.name==='+JSON.stringify(name)+');if(i<0)throw Error("missing generated media");tab.sel=new Set([i]);setInspectorMode("preview",false);})()');
  const panel=expected=>until(()=>app.evaluate('(async()=>{const w=RHWorkspace;await w.inspect();const {active,backend,panels,frames}=w.state();return active&&panels.includes("'+expected+'")&&/wgpu/i.test(backend)?{backend,panels,frames}:null})()'),expected,18000);
  await app.evaluate('G.settings.autoUpdateEnabled=false;G.previewOn=false;navigateTo('+JSON.stringify(clips)+')');
  await until(()=>app.evaluate('getTab().entries.some(e=>e.name==="sample.mp4")'),'generated clip');
  await select(video);
  await until(async()=>{const s=await state();if(s.error)throw Error('media code '+s.error);return s.duration>20;},'clip metadata',18000);
  await control('play');
  await until(async()=>{const s=await state();return s.playing&&s.frames>=4;},'decoded video frames uploaded',15000);
  const docked=await panel('media-preview');
  const start=await state();
  await sleep(1500);
  const next=await state();
  assert(next.seconds>start.seconds&&next.frames>start.frames);
  console.log('PASS playing docked preview',JSON.stringify({...docked,seconds:next.seconds-start.seconds,uploads:next.frames-start.frames}));
  await control('pause');
  await control('seek',7);
  await until(async()=>Math.abs((await state()).seconds-7)<.3,'live seek');
  assert.equal((await control('rate',1.5)).rate,1.5);
  assert.equal((await control('volume',34)).volume,34);
  assert.equal((await control('mute',1)).muted,true);
  assert.equal((await control('mute',0)).muted,false);
  const key=async(key,code,windowsVirtualKeyCode)=>{
    for(const type of ['keyDown','keyUp'])await app.send('Input.dispatchKeyEvent',{type,key,code,windowsVirtualKeyCode});
  };
  await app.evaluate('document.querySelector(".preview-player div input[type=range]").focus();true');
  await key('ArrowLeft','ArrowLeft',37);
  await until(async()=>(await state()).volume===33,'volume with arrow key');
  await panel('media-preview');
  await key('ArrowRight','ArrowRight',39);
  await until(async()=>(await state()).volume===34,'restore volume');
  await app.evaluate('document.querySelector(".preview-player button").focus();true');
  await key(' ','Space',32);
  await until(async()=>(await state()).playing,'Space activates focused Play');
  await key(' ','Space',32);
  await until(async()=>!(await state()).playing,'Space activates focused Pause');
  assert(await app.evaluate('getTab().sel.size===1&&getTab().entries[[...getTab().sel][0]].name==="sample.mp4"'));
  console.log('PASS preview range focus, arrow keys and Space keep the selected file');
  const point=await app.evaluate('(()=>{const r=document.querySelector(".preview-player video").getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()');
  for(const count of [1,2]){
    for(const type of ['mousePressed','mouseReleased']){
      await app.send('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:count});
    }
  }
  await until(async()=>(await state()).fullscreen,'double click toggles exactly once',4000);
  await sleep(200);
  assert((await state()).fullscreen,'video double click must leave preview expanded');
  await control('pause');
  console.log('PASS mouse double click expands the actual video only once');
  console.log('PASS expanded view, seek, rate, volume and mute',JSON.stringify(await panel('media-preview-fullscreen')));
  await control('fullscreen',0);
  await panel('media-preview');
  await sleep(500);
  const paused=await state();
  await sleep(500);
  assert.equal((await state()).frames,paused.frames,'pause must stop texture uploads');
  await app.evaluate('window.__qaVideo=document.querySelector("#preview-content video");true');
  await control('play');
  await select(audio);
  await until(()=>app.evaluate('__qaVideo.paused&&!__qaVideo.isConnected&&!__qaVideo.hasAttribute("src")'),'previous playback released');
  await panel('media-preview');
  const sound=await control('play');
  assert.equal(sound.kind,'audio');
  assert.equal(sound.volume,34);
  await until(async()=>(await state()).seconds>.2,'silent audio playback');
  await app.evaluate('window.__qaSound=document.querySelector("#preview-content audio");setInspectorMode("disk",false);true');
  await until(()=>app.evaluate('__qaSound.paused&&!__qaSound.hasAttribute("src")'),'switching inspector stops audio');
  assert.equal((await state()).opened,false);
  await select(video);
  await select(audio);
  await select(video);
  await control('play');
  await until(async()=>(await state()).frames>=3,'rapid selection ends on current video');
  await app.evaluate('setInspectorMode("closed",false);true');
  assert.equal((await state()).opened,false);
  await until(()=>app.evaluate('RHWorkspace.active()&&!RHWorkspace.state().panels.some(k=>k.startsWith("media-preview"))'),'native file list restored');
  console.log('PASS audio, rapid selection, texture idle, volume retention, disk switch and cleanup');

  if(process.argv.includes('--device')){
    // A separate test profile shares only the generated clips with our loopback client.
    server=await launchApp({desktopId:'workspace-media-server'});
    const invoke=(instance,command,args)=>instance.evaluate('call('+JSON.stringify(command)+','+JSON.stringify(args)+')');
    const groups=(instance,command,args={})=>invoke(instance,'device_groups',{command,args});
    const service=await invoke(server,'lan_service_start',{config:{port:0,shareRecycleBin:false,shares:[{name:'Clips',path:clips}]}});
    const id=await groups(server,'create',{name:'QA preview',deviceName:'QA media server'});
    await groups(server,'configure',{id,enabled:true,permissions:{write:false,delete:false}});
    const peer=(await groups(server,'state')).deviceId;
    const request=await groups(app,'request',{deviceName:'QA preview client'});
    const approval=await groups(server,'approve',{id,uri:request.uri,canInvite:false});
    await groups(app,'join',{uri:approval.uri,confirmed:true});
    const result=await groups(app,'connect',{id,peer,endpoint:'https://127.0.0.1:'+service.port});
    assert.equal(result.outcome,'connected');
    const path='rhfiles-device://'+id+'/'+peer+'/Clips/';
    await invoke(app,'device_fs',{action:'list',args:{path}});
    await app.evaluate('RHFilesAPI.invoke("navigation.open",'+JSON.stringify({path})+')');
    await select(video);
    await until(async()=>{const s=await state();return s.opened&&s.duration>20;},'remote clip metadata',20000);
    await control('play');
    await until(async()=>(await state()).frames>3,'real remote video frames',20000);
    assert(await app.evaluate('document.querySelector("#preview-content video").currentSrc.startsWith("http://127.0.0.1:")'));
    await control('seek',15);
    await until(async()=>(await state()).seconds>=15,'seeked into remote video');
    console.log('PASS RHFiles device stream and seek over loopback',JSON.stringify(await panel('media-preview')));
    await select(audio);
    await until(async()=>(await state()).kind==='audio','remote audio');
    await control('play');
    await until(async()=>(await state()).seconds>.2,'remote audio playing');
    await app.evaluate('setInspectorMode("closed",false);true');
    assert.equal((await state()).opened,false);
    console.log('PASS device audio and cleanup');
  }
} catch(error) {
  console.log(await app.evaluate('JSON.stringify({media:window.RHPreviewMedia?.state(),workspace:RHWorkspace.state().panels,reason:RHWorkspace.state().reason})').catch(()=>null));
  throw error;
} finally {
  try{await server?.close();}finally{await app.close();}
}