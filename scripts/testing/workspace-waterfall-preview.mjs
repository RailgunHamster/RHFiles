// Exercise pointer hover, lightbox playback, fullscreen and navigation using
// generated silent media, in the native protocol fixture or the staged host.
import {execFileSync} from 'node:child_process';
import {mkdirSync,readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
import {launchApp,until,sleep} from './app-session.mjs';
import {browserFixture} from '../../android/web/tests/browser-fixture.mjs';
import {runProtocol,workspaceArtifacts} from './workspace-protocol.mjs';
import {providePreviewFiles} from './workspace-preview-fixture.mjs';

const real=process.argv.includes('--real');
let app,renderer,fixture,page,server;
const device=process.argv.includes('--device');
const errors=[];
const evaluate=script=>real?app.evaluate(script):page.evaluate(script);
const invoke=(id,params={})=>evaluate('RHFilesAPI.invoke("media.waterfall.'+id+'",'+JSON.stringify(params)+')');
const state=()=>invoke('video.state');
const control=(command,value)=>invoke('video.control',{command,value});
const layer=async kind=>{
  const result=await until(()=>evaluate('(async()=>{await RHWorkspace.inspect();const {active,panels,backend}=RHWorkspace.state();return active&&panels.includes("'+kind+'-waterfall")&&{panels,backend};})()'),'native '+kind+' waterfall',15000);
  if(real)assert.match(result.backend,/wgpu/i);
  return result;
};
const key=async(key,code,vk)=>{
  if(!real)return page.keyboard.press(code);
  for(const type of ['keyDown','keyUp'])await app.send('Input.dispatchKeyEvent',{type,key,code,windowsVirtualKeyCode:vk});
};
const move=async(x,y)=>{
  if(!real)return page.mouse.move(x,y);
  return app.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
};
const click=async(x,y)=>{
  if(!real)return page.mouse.click(x,y);
  for(const type of ['mousePressed','mouseReleased'])await app.send('Input.dispatchMouseEvent',{type,x,y,button:'left',clickCount:1});
};
async function playing(){
  await until(async()=>{const s=await state();return s.playing&&s.frames>=3;},'rendered video frames',16000);
  return layer('video');
}
try{
  if(real)app=await launchApp({desktopId:'workspace-waterfall',emulateFocus:true});
  const folder=join(real?app.directory:workspaceArtifacts,'waterfall-test');
  mkdirSync(folder,{recursive:true});
  let dir=real?folder:'C:\\Media';
  const clip=real?'a.mp4':'a.webm',image='b.png';
  const generate=(...args)=>execFileSync(process.env.FFMPEG||resolve('src-tauri/thirdparty/ffmpeg.exe'),
    ['-hide_banner','-loglevel','error','-y','-f','lavfi','-i','testsrc2=size=320x180:rate=15',...args],
    {windowsHide:true,timeout:35000});
  generate('-t','15','-an','-c:v',...(real?['libx264','-preset','ultrafast']:['libvpx','-deadline','realtime']),join(folder,clip));
  const pictures=device?join(folder,'中文 相册'):folder;
  mkdirSync(pictures,{recursive:true});
  generate('-frames:v','1',join(pictures,image));
  if(!real){
    fixture=await browserFixture(resolve('src'));renderer=runProtocol();
    page=await fixture.browser.newPage({viewport:{width:1320,height:835},locale:'zh-CN'});
    page.on('pageerror',e=>errors.push(e.message));
    await renderer.bind(page);
    await providePreviewFiles(page,dir,[[clip,readFileSync(join(folder,clip)),'video/webm'],[image,readFileSync(join(pictures,image)),'image/png']]);
    await page.goto(fixture.url);
  }
  await until(()=>evaluate('!!window.RHWorkspace?.active()&&G.startupReady'),'desktop',20000);
  if(device&&!real){
    // Control only the fixture's transport. Delay the very first image source
    // until another file is playing to verify that stale responses are ignored.
    dir=await page.evaluate(({image,clip,thumb})=>{
      const P=RHFilesDevicePaths,root=P.make('a'.repeat(64),'b'.repeat(64),'/Media');
      const album=P.join(root,'中文 相册');
      const picture=P.join(album,image),movie=P.join(root,clip);
      const paths=new Map([[picture,image],[movie,clip]]);
      window.qaResources=0;
      deviceBrowser.fs=async(action,path)=>{
        if(action==='list'&&path===root)return [{name:clip,path:movie},{name:'中文 相册',is_dir:true,path:album}];
        if(action==='list'&&path===album)return [{name:image,path:picture}];
        if(action==='thumbnail'&&paths.has(path))return thumb;
        throw Error('Unexpected device request');
      };
      deviceBrowser.source=async path=>{
        window.qaResources++;
        if(path===picture&&window.qaDelay)await new Promise(done=>{window.qaDelayed=done;});
        return convertFileSrc('C:\\Media\\'+paths.get(path));
      };
      return root;
    },{image,clip,thumb:readFileSync(join(pictures,image)).toString('base64')});
  }
  if(device&&real){
    server=await launchApp({desktopId:'workspace-waterfall-server'});
    const invoke=(instance,command,args)=>instance.evaluate('call('+JSON.stringify(command)+','+JSON.stringify(args)+')');
    const groups=(instance,command,args={})=>invoke(instance,'device_groups',{command,args});
    const service=await invoke(server,'lan_service_start',{config:{port:0,shareRecycleBin:false,shares:[{name:'Media',path:folder}]}});
    const id=await groups(server,'create',{name:'QA preview',deviceName:'QA waterfall server'});
    await groups(server,'configure',{id,enabled:true,permissions:{write:false,delete:false}});
    const peer=(await groups(server,'state')).deviceId;
    const request=await groups(app,'request',{deviceName:'QA preview client'});
    const approval=await groups(server,'approve',{id,uri:request.uri,canInvite:false});
    await groups(app,'join',{uri:approval.uri,confirmed:true});
    const result=await groups(app,'connect',{id,peer,endpoint:'https://127.0.0.1:'+service.port});
    assert.equal(result.outcome,'connected');
    dir='rhfiles-device://'+id+'/'+peer+'/Media/';
  }
  if(!device||real)await evaluate('G.settings.autoUpdateEnabled=false;navigateTo('+JSON.stringify(dir)+')');
  await move(20,25);
  const opened=await invoke('open',{path:dir,sort:'nameAsc'});
  if(device){
    assert.equal(opened.error,'');
    assert.equal(opened.totalCount,2);
    await until(()=>evaluate('Array.from(document.querySelectorAll(".mw-tile:not(.is-video) img")).some(img=>img.naturalWidth>0&&img.src.startsWith("data:image/png"))'),'device thumbnail',20000);
    console.log('PASS recursive scan and device thumbnail');
  }
  if(device&&!real){
    assert.equal(await evaluate('qaResources'),0,'no originals fetched for a grid');
    await evaluate('window.qaDelay=true');
    await invoke('viewer',{action:'open',index:1});
    await until(()=>evaluate('!!window.qaDelayed'),'pending image request');
    await invoke('viewer',{action:'previous'});
    await playing();
    await evaluate('qaDelay=false;qaDelayed();true');
    await sleep(200);
    assert.equal((await state()).playing,true,'late image cannot replace current video');
    await invoke('viewer',{action:'close'});
    console.log('PASS device grid avoids originals and discards late image');
  }
  const point=await until(()=>evaluate('(()=>{const el=document.querySelector(".mw-tile.is-video");if(!el)return null;const r=el.getBoundingClientRect();return r.width&&{x:r.left+r.width/2,y:r.top+r.height/2};})()'),'visible tile',18000);
  await layer('image');
  await move(point.x,point.y);
  console.log('PASS playing hover',JSON.stringify(await playing()));
  assert.equal((await state()).muted,true);
  assert(await evaluate('(()=>{const v=window.qaHover=document.querySelector("#mw-floating-media video");return v.loop&&v.muted;})()'));
  await renderer?.capture('fixture-waterfall-hover');
  await move(25,23);
  await until(()=>evaluate('qaHover.paused&&!qaHover.isConnected&&!qaHover.hasAttribute("src")'),'release hover');
  await layer('image');
  await move(point.x,point.y);
  await click(point.x,point.y);
  await playing();
  assert.equal((await state()).muted,false);
  await key(' ','Space',32);
  await until(async()=>!(await state()).playing,'Space pauses playback');
  // Issue opposite requests before play() settles. An intentional stop must
  // not surface as an unhandled AbortError or leave an error label behind.
  await evaluate('Promise.all(["play","pause"].map(command=>RHPreviewMedia.waterfall.control(command))).then(()=>true)');
  assert.equal((await state()).playing,false);
  await control('seek',6);
  await control('volume',46);
  assert.equal((await control('rate',1.5)).rate,1.5);
  await sleep(350);
  await renderer?.capture('fixture-waterfall-video');
  console.log('PASS playing lightbox, pause, seek, volume and rate');
  const windowState=()=>evaluate('(async()=>{const w=__TAURI__.window.getCurrentWindow();return {fullscreen:await w.isFullscreen(),maximized:await w.isMaximized(),width:innerWidth,height:innerHeight}})()');
  const initialWindow=real?await windowState():null;
  if(real)console.log('Before F',initialWindow);
  await key('f','KeyF',70);
  await until(async()=>(await state()).fullscreen,'expanded lightbox');
  if(real)await until(()=>evaluate('__TAURI__.window.getCurrentWindow().isFullscreen()'),'real fullscreen');
  await layer('video');
  if(real)console.log('After F',await windowState());
  await key('Escape','Escape',27);
  await until(async()=>!(await state()).fullscreen,'restore window');
  if(real){
    const restored=async()=>{
      const w=await windowState();
      return w.fullscreen===initialWindow.fullscreen&&w.width===initialWindow.width&&w.height===initialWindow.height;
    };
    await until(restored,'native fullscreen exit');
    console.log('After Escape',await windowState());
    if(process.argv.includes('--stress')){
      for(let i=0;i<10;i++){
        await key('f','KeyF',70);
        await until(async()=>(await state()).fullscreen,'full state');
        if(i%2===0)await until(async()=>(await windowState()).fullscreen,'native enter');
        await key('Escape','Escape',27);
        await until(async()=>!(await state()).fullscreen,'exit state');
        await sleep(180);
        await until(restored,'cycle '+i+' window restoration',4000);
      }
      console.log('PASS ten rapid fullscreen transitions');
    }
  }
  assert.equal((await state()).opened,true);
  await evaluate('window.qaMovie=document.querySelector("#mw-lb-media-host video");true');
  await key('ArrowRight','ArrowRight',39);
  await layer('image');
  await until(()=>evaluate('qaMovie.paused&&!qaMovie.isConnected&&!qaMovie.hasAttribute("src")&&document.querySelector(".mw-lb-image")?.naturalWidth>0'),'switch to next picture');
  if(device){
    assert.equal(await evaluate('document.getElementById("mw-lb-folder").textContent'),'中文 相册');
    assert(await evaluate('!document.getElementById("mw-lb-path").textContent.includes("rhfiles-device://")'));
    console.log('PASS device image and readable path');
  }
  await invoke('viewer',{action:'previous'});
  await playing();
  assert.equal((await state()).volume,46);
  if(real){
    await key('f','KeyF',70);
    await until(async()=>(await windowState()).fullscreen,'enter before close');
  }
  await invoke('viewer',{action:'close'});
  if(real)await until(async()=>(await windowState()).fullscreen===initialWindow.fullscreen,'close restores system window');
  await layer('image');
  await invoke('viewer',{action:'open',index:0});
  await playing();
  await invoke('close');
  await until(()=>evaluate('RHWorkspace.active()&&!RHWorkspace.state().panels.some(k=>k.endsWith("-waterfall"))'),'native file list restored');
  assert.equal((await state()).opened,false);
  assert.deepEqual(errors,[]);
  console.log('PASS fullscreen, Escape, photo, video, persistent volume, automation and cleanup');
} catch(error){
  console.error(await evaluate('JSON.stringify({panels:window.RHWorkspace?.state().panels,reason:window.RHWorkspace?.state().reason,video:window.RHPreviewMedia?.waterfall.state(),items:window.mediaWaterfallState?.().filteredCount})').catch(()=>null),errors.slice(0,4));
  throw error;
} finally {try{await fixture?.close();await renderer?.close();}finally{try{await server?.close();}finally{await app?.close();}}}
