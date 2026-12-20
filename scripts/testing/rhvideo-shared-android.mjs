// Emulator by default. Physical devices require an isolated, debug-only application ID.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {cdpSession} from '../rhfiles-api.mjs';
import {until} from './app-session.mjs';
import {rhvideoFixture} from './rhvideo-fixture.mjs';
import {makePresentationMarkers} from './rhvideo-presentation-input.mjs';
import {verify} from '../rhvideo-frontend.mjs';
import {browserPort} from './browser-loopback.mjs';

const root=fileURLToPath(new URL('../..',import.meta.url));
const serial=process.argv[2],apk=process.argv[3];
const isolated=process.argv.includes('--isolated');
assert(isolated ? serial && !serial.startsWith('-') : /^emulator-\d{4,5}$/.test(serial),'Use --isolated for a physical device');
assert(apk&&fs.statSync(apk).isFile(),'Use the freshly assembled debug APK');
const adb=process.env.ADB||path.join(process.env.ANDROID_HOME||process.env.ANDROID_SDK_ROOT,'platform-tools',process.platform==='win32'?'adb.exe':'adb');
const run=(...args)=>execFileSync(adb,['-s',serial,...args],{windowsHide:true,encoding:'utf8',timeout:args[0]==='install'?180000:45000}).trim();
if(!isolated) assert.equal(run('shell','getprop','ro.boot.qemu.avd_name'),'RHFilesSharedQA');
assert.equal(run('shell','getprop','sys.boot_completed'),'1');
if(!isolated) assert.equal(run('shell','id','-u'),'0','Enable ADB root only on the owned RHFilesSharedQA emulator to launch its non-exported media activity');
const directory=fs.mkdtempSync(path.join(root,'test-artifacts','shared-frontend-android-'));
const receipt={passed:false,frontend:verify().id};let fixture,port,library,remote;
const app='com.railgunhamster.rhfiles'+(isolated?'.mediaqa':'');
let installedByTest=false;
if(isolated){
 const sdk=process.env.ANDROID_HOME||process.env.ANDROID_SDK_ROOT;
 const dir=path.join(sdk,'build-tools');
 const aapt=path.join(dir,fs.readdirSync(dir).sort().reverse().find(v=>/^\d+\.\d+\.\d+$/.test(v)),process.platform==='win32'?'aapt.exe':'aapt');
 const meta=execFileSync(aapt,['dump','badging',path.resolve(apk)],{windowsHide:true,encoding:'utf8'});
 assert.equal(meta.match(/^package: name='([^']+)'/m)?.[1],app,'Refuse a production package on a phone');
 assert(meta.includes('application-debuggable'),'Expected isolated debug APK');
 assert(!process.argv.includes('--installed'),'An isolated run never reuses user data');
 assert(!run('shell','pm','list','packages',app).includes('package:'+app),'A matching app is already installed');
 receipt.device=run('shell','getprop','ro.product.model');
}
const screenshot=()=>{
 if(isolated){
  const focus=run('shell','dumpsys','window','windows').split('\n').find(line=>line.includes('mCurrentFocus='));
  if(!focus?.includes(app+'/'))return null;
 }
 return execFileSync(adb,['-s',serial,'exec-out','screencap','-p'],{windowsHide:true,timeout:12000,maxBuffer:12*1024*1024});
};
const api=(name,args={})=>library.evaluate('RHFilesAPI.invoke('+JSON.stringify('rhvideo.'+name)+','+JSON.stringify(args)+')');
const call=(name,args=[])=>api('shared.call',{name,args});
try{
 const markers=path.join(directory,'markers.mp4');makePresentationMarkers(markers);
 receipt.audio=!process.argv.includes('--video-only');
 const movie=receipt.audio ? markers : path.join(directory,'silent.mp4');
 if(!receipt.audio) execFileSync(process.env.FFMPEG||'ffmpeg',['-hide_banner','-loglevel','error','-i',markers,'-an','-c:v','copy','-movflags','+faststart',movie],{windowsHide:true,timeout:30000});
 fixture=await rhvideoFixture({videoFile:movie,videoCount:3,pictureCount:3,videoDuration:20});
 remote=new URL(fixture.url).port;
 run('reverse','tcp:'+remote,'tcp:'+remote);
 if(process.argv.includes('--installed')){
   const installed=run('shell','pm','path',app).match(/^package:(\/[^\s]+\/base\.apk)$/m)?.[1];
   assert(installed,'Expected a previously installed APK on the owned emulator');
   const hash=createHash('sha256');
   for await(const bytes of fs.createReadStream(apk))hash.update(bytes);
   assert.equal(run('shell','sha256sum',installed).split(/\s+/)[0],hash.digest('hex'),'Installed APK differs from the selected APK');
 }else if(isolated){
   assert.match(run('install',path.resolve(apk)),/Success/);installedByTest=true;
 }else assert.match(run('install','-r',path.resolve(apk)),/Success/);
 if(!isolated) run('shell','appops','set',app,'MANAGE_EXTERNAL_STORAGE','allow');
 run('shell','am','start','-W','-n',app+'/com.railgunhamster.rhfiles.RhVideoActivity');
 const pid=await until(()=>run('shell','pidof',app).split(/\s+/)[0],'owned Android process',20000);
 for(let tries=0;tries<16;tries++){
   port=run('forward','tcp:0','localabstract:webview_devtools_remote_'+pid);
   if(browserPort(Number(port)))break;
   run('forward','--remove','tcp:'+port);port=null;
 }
 assert(port,'No usable browser debugging port');
 const targets=async()=>await(await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(1500)})).json();
 const view=await until(async()=> (await targets()).find(t=>t.url==='https://appassets.androidplatform.net/rhvideo/rhvideo-shared.html'), 'shared media activity',90000);
 library=await cdpSession(view,30000);
 await until(()=>library.evaluate('globalThis.RHFilesAPI?.snapshot().state.application?.ready===true'),'canonical UI ready',30000);
 const bundled=await library.evaluate('fetch("vendor/rhvideo/frontend/manifest.json").then(response=>response.json())');
 assert.equal(bundled.id,receipt.frontend,'The APK must contain the exact imported frontend');
 receipt.connected=await api('connect',{server:'http://127.0.0.1:'+remote,username:'preview',password:'fixture-only'});assert(receipt.connected.connected);
 await call('navigation.tab',['grid']);
 await until(()=>library.evaluate('gridMedia.length>=2 && [...document.querySelectorAll("#tab-grid img")].some(i=>i.naturalWidth>0) && !document.querySelector("#toast-container .toast")'),'authenticated screenshot grid',30000);
 const grid=screenshot(); if(grid) fs.writeFileSync(path.join(directory,'shared-grid.png'),grid);
 await call('navigation.tab',['list']);
 await until(()=>library.evaluate('document.querySelectorAll("#videos-grid .video-card").length===3'),'video list',30000);
 receipt.operations=await library.evaluate('(()=>{const actual=new Set(RHFilesAPI.list().map(a=>a.id));return RHFilesAPI.invoke("rhvideo.shared.operations").then(({actions})=>({count:actions.length,missing:actions.filter(a=>!actual.has(a.id)).map(a=>a.name)}))})()');
 assert.deepEqual(receipt.operations.missing,[]);
 assert(receipt.operations.count>300);
 assert(['auto','browser','native'].includes((await api('ui.media.decoder')).mode));
 assert.equal(await call('media.setDecoder',['browser']),'browser');
 const play = await library.send('Runtime.evaluate',{expression:"RHVideo.ui.call('app.playVideoLocal',['video-2'])",awaitPromise:true,userGesture:true});
 assert(!play.exceptionDetails, 'User-initiated play');
 receipt.browser=await until(async()=> (await api('shared.media')).find(row=>row.src.includes('video-2')&&row.state.engine==='HTMLVideoElement'&&row.state.positionMs>0&&row.state.videoWidth>0),'browser playback through authenticated range stream',30000);
 await api('shared.control',{target:'#media-content video',action:'media',options:{command:'pause'}});
 await api('shared.control',{target:'#media-content video',action:'media',value:9,options:{command:'seek'}});
 await until(()=>library.evaluate('(()=>{const v=document.querySelector("#media-content video");return !v.seeking&&v.paused&&Math.abs(v.currentTime-9)<0.25})()'),'browser paused seek');
 assert.equal(await call('media.setDecoder',['native']),'native');
 assert.equal((await api('shared.media'))[0].state.engine,'HTMLVideoElement','changing preference must not interrupt playback');
 await call('app.closeMediaViewer');
 await call('app.playVideoLocal',['video-0']);
 receipt.playing=await until(async()=> (await api('shared.media')).find(row=>row.src.includes('video-0')&&row.state.renderedFrames>0&&row.state.positionMs>100), 'Media3 rendered first frame',40000);
 assert(receipt.playing.state.nativeSurface);
 await api('shared.control',{target:'#media-content video',action:'media',options:{command:'pause'}});
 await until(async()=> (await api('shared.media')).some(row=>row.state.state===4),'native pause');
 await api('shared.control',{target:'#media-content video',action:'media',value:7,options:{command:'seek'}});
 await until(async()=> (await api('shared.media')).some(row=>Math.abs(row.state.positionMs-7000)<500),'native seek');
 await call('app.toggleFavorite',['video','video-0',true]);assert(fixture.favorites.has('video:video-0'));
 await call('app.playVideoLocal',['video-1']);
 receipt.next=await until(async()=> (await api('shared.media')).find(row=>row.src.includes('video-1')&&row.state.renderedFrames>0&&row.state.positionMs>100), 'next input with native or automatic browser recovery',30000);
 assert(receipt.next.state.nativeSurface || (receipt.next.state.engine==='HTMLVideoElement' && receipt.next.fallback), 'Decoder fallback requires a diagnostic');
 assert(!receipt.next.error);
 await until(async()=> (await api('shared.media')).filter(row=>row.src).length===1,'old decoder released');
 const png=screenshot();
 if(png) fs.writeFileSync(path.join(directory,'shared-player.png'),png);
 await call('app.closeMediaViewer');
 await call('media.setDecoder',['auto']);
 await call('app.logout');
 await until(()=>library.evaluate('document.getElementById("app").classList.contains("hidden")'),'logout returned to login');
 receipt.passed=true;
}catch(error){receipt.failure=String(error.stack||error);if(library)try{receipt.dom=await library.evaluate('document.body.innerText.slice(-5000)');receipt.media=await api('shared.media');}catch{}throw error;}
finally{
 library?.close();
 if(port)try{run('forward','--remove','tcp:'+port);}catch{}
 if(remote)try{run('reverse','--remove','tcp:'+remote);}catch{}
 if(!isolated)try{run('shell','am','force-stop',app);}catch{}
 if(installedByTest)try{receipt.removed=run('uninstall',app).includes('Success');}catch{receipt.removed=false;}
 await fixture?.close();fs.writeFileSync(path.join(directory,'result.json'),JSON.stringify(receipt,null,2));
 console.log('Android shared frontend evidence: '+directory);
 if(installedByTest&&!receipt.removed)throw Error('Isolated test package still installed');
}
