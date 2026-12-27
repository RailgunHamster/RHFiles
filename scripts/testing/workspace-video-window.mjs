// Requires the test-only owned-native-frame helper and a staged Windows build.
// Use a generated silent clip and still image, never the user's library or other windows.
import {launchApp,until,sleep} from './app-session.mjs';
import {cdpSession} from '../rhfiles-api.mjs';
import {join,resolve} from 'node:path';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';

const app=await launchApp({desktopId:'workspace-videos',emulateFocus:true});
let page;
try {
  const video=join(app.directory,'QA sample.mp4'),image=join(app.directory,'QA picture.png');
  function generate(...args) {
    execFileSync(process.env.FFMPEG||resolve('src-tauri/thirdparty/ffmpeg.exe'),
      ['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=size=480x270:rate=15',...args],
      {windowsHide:true,timeout:30000});
  }
  generate('-t','60','-an','-c:v','mpeg4',video);
  generate('-frames:v','1',image);
  const main=(name,args)=>app.evaluate('RHFilesAPI.invoke('+JSON.stringify(name)+','+JSON.stringify(args)+')');
  const open=path=>main('media.viewer.open',{path});
  await app.evaluate('G.settings.autoUpdateEnabled=false;G.previewOn=false;true');
  await main('navigation.open',{path:app.directory});
  await open(video);
  const target=await until(async()=>(await(await fetch('http://127.0.0.1:'+app.port+'/json/list')).json())
    .find(row=>new URL(row.url).pathname==='/file-viewer.html'),'isolated file viewer');
  page=await cdpSession(target,20000);
  const call=(action,args={})=>page.evaluate('RHFilesAPI.invoke("media.viewer.'+action+'",'+JSON.stringify(args)+')');
  await until(()=>page.evaluate('RHFilesAPI.snapshot().state.application?.ready'),'viewer API ready');
  async function workspace(kind) {
    const result=await until(()=>page.evaluate('(async()=>{const w=window.RHWorkspace;if(!w?.active())return null;await w.inspect();'+
      'const {panels,backend,frames}=w.state();return panels.includes("'+kind+'-viewer")?{panels,backend,frames}:null})()'),
      'wgpu '+kind+' workspace',20000);
    assert.match(result.backend,/wgpu/i);
    assert(!result.panels.includes(kind==='video'?'image-viewer':'video-viewer'));
    return result;
  }
  async function checkVideo(stage) {
    const state=await until(async()=>{
      const s=await call('state');
      return s.path===video&&s.video?.renderedFrames>3&&s.video.positionMs>300&&s;
    },'real video playback',45000);
    assert.equal(state.video.engine,'libVLC');
    assert(!state.video.presentationError);
    const w=await workspace('video');
    const frame=await app.readFileVideoFrame(),pixels=readFileSync(frame.path);
    let colored=0;
    for(let i=54;i<pixels.length;i+=4) {
      const b=pixels[i],g=pixels[i+1],r=pixels[i+2];
      if(Math.max(r,g,b)-Math.min(r,g,b)>40)colored++;
    }
    const colorFraction=colored/(frame.width*frame.height);
    console.log(stage,JSON.stringify({...w,renderer:frame.renderer,aboveWorkspace:frame.aboveWorkspace,colorFraction}));
    assert(frame.aboveWorkspace,'native video must be immediately above the visible workspace');
    assert(colorFraction>.05,'video must contain visible test pattern pixels');
  }
  await checkVideo('video');
  await call('fullscreen');
  await until(async()=>(await call('window.state')).fullscreen,'real fullscreen');
  await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:170,y:190});
  await until(async()=>(await call('state')).controlsVisible===false,'hide fullscreen controls',8000);
  await checkVideo('fullscreen hidden');
  await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:50,y:18});
  await until(async()=>(await call('state')).controlsVisible,'reveal controls');
  await sleep(300);
  await checkVideo('fullscreen shown');
  await call('fullscreen');
  await until(async()=>!(await call('window.state')).fullscreen,'exit fullscreen');
  await open(image);
  await until(async()=>(await call('state')).path===image,'same window now showing a picture');
  await until(()=>page.evaluate('[...document.querySelectorAll(".image-page img")].some(i=>i.naturalWidth===480)'),'real photo decoded');
  console.log('photo',JSON.stringify(await workspace('image')));
  await open(video);
  await checkVideo('video reopened');
  // The viewer itself disappears during close. The CLI follows completion on the main host.
  const closed=execFileSync(process.execPath,['scripts/rhfiles-api.mjs','--port',String(app.port),
    '--window','window-file-viewer','--wait','run','media.viewer.close','{}'],
    {encoding:'utf8',windowsHide:true,timeout:45000});
  assert.match(closed,/closed|succeeded/);
  console.log('PASS native video, fullscreen, controls, picture and replay');
} finally {
  page?.close();
  await app.close();
}