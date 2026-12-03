import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {createHash} from 'node:crypto';import {spawnSync} from 'node:child_process';
import {launchApp,until,sleep} from '../testing/app-session.mjs';import {cdpSession} from '../rhfiles-api.mjs';
test('filesystem media viewer: real images, continuous input, native video, independent RHFiles group streaming and stale controls',{timeout:240000},async()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'rhfiles-file-viewer-')),ffmpeg=process.env.FFMPEG||path.resolve('src-tauri/thirdparty/ffmpeg.exe');let app,server,page;
  function encode(args){const r=spawnSync(ffmpeg,['-hide_banner','-loglevel','error',...args],{windowsHide:true,encoding:'utf8',timeout:30000});assert.equal(r.status,0,r.stderr);}
  const corners='drawbox=x=0:y=0:w=128:h=128:color=red:t=fill,drawbox=x=iw-128:y=0:w=128:h=128:color=red:t=fill,drawbox=x=0:y=ih-128:w=128:h=128:color=red:t=fill,drawbox=x=iw-128:y=ih-128:w=128:h=128:color=red:t=fill';
  for(const [name,color,size]of [['a.png','teal','6000x4000'],['b.png','cornflowerblue','4000x6000'],['c.png','coral','10000x1000']])encode(['-f','lavfi','-i','color=c='+color+':s='+size,'-vf',corners,'-frames:v','1',path.join(directory,name)]);
  for(const ext of ['mp4','mkv'])encode(['-f','lavfi','-i','testsrc2=size=320x180:rate=15','-f','lavfi','-i','sine=frequency=600:sample_rate=44100','-t','120','-c:v','mpeg4','-q:v','6','-c:a','aac',path.join(directory,'sample.'+ext)]);
  const hash=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const sourceHashes=new Map(fs.readdirSync(directory).map(name=>[name,hash(path.join(directory,name))]));
  try{
    app=await launchApp();const main=(name,args={})=>app.evaluate(`RHFilesAPI.invoke(${JSON.stringify(name)},${JSON.stringify(args)})`);
    await app.evaluate("setLang('zh');G.settings.autoUpdateEnabled=false;G.previewOn=false;true");await main('navigation.open',{path:directory});
    await main('media.preferences.set',{imageOpenWith:'rhfiles',videoOpenWith:'rhfiles',imageBrowseMode:'paged'});
    await app.evaluate(`openFileHandler(${JSON.stringify(path.join(directory,'b.png'))})`);
    const target=await until(async()=>(await(await fetch('http://127.0.0.1:'+app.port+'/json/list')).json()).find(row=>new URL(row.url).pathname==='/file-viewer.html'),'owned filesystem viewer');page=await cdpSession(target,30000);
    const call=(name,args={})=>page.evaluate(`RHFilesAPI.invoke(${JSON.stringify(name)},${JSON.stringify(args)})`);
    await until(()=>page.evaluate('RHFilesAPI.snapshot().state.application?.ready'),'viewer action registry');await until(()=>page.evaluate('[...document.querySelectorAll(".image-page img")].every(i=>i.naturalWidth>0)'),'real local images');
    let state=await call('media.viewer.state');assert.equal(state.entries.length,3);assert.equal(state.entries[state.index].name,'b.png');assert.equal(state.mode,'paged');
    const saves=path.join(directory,'Saved images');fs.mkdirSync(saves);const saved=path.join(saves,'中文另存为.png');
    const saveResult=await call('media.viewer.saveAs',{index:1,destination:saved});assert.equal(saveResult.saved,true);assert.equal(hash(saved),sourceHashes.get('b.png'));assert.equal((await call('media.viewer.state')).saveTask.status,'complete');
    await until(async()=>(await main('tasks.list')).some(task=>task.id===saveResult.operationId&&task.status==='complete'),'image save completion also reaches the main task center');
    await assert.rejects(()=>call('media.viewer.saveAs',{index:0,destination:saved}),/conflict|已存在/);assert.equal(hash(saved),sourceHashes.get('b.png'),'an existing favorite is not overwritten implicitly');
    const revision=await app.evaluate(`call('device_transfer',{action:'inspect',args:{path:${JSON.stringify(saved)}}})`);fs.writeFileSync(saved,'changed after review');
    await assert.rejects(()=>call('media.viewer.saveAs',{index:0,destination:saved,overwrite:true,expectedTargetRevision:revision.revision}),/conflict|改变/);assert.equal(fs.readFileSync(saved,'utf8'),'changed after review');
    await call('media.viewer.saveAs',{index:0,destination:saved,overwrite:true});assert.equal(hash(saved),sourceHashes.get('a.png'),'explicit replace saves exactly the requested picture');
    await assert.rejects(()=>call('media.viewer.saveAs',{index:0,destination:path.join(directory,'a.png'),overwrite:true}),/same|nested|相同/);assert.equal(hash(path.join(directory,'a.png')),sourceHashes.get('a.png'),'save-as cannot overwrite its own source');
    await assert.rejects(()=>call('media.viewer.saveAs',{index:200,destination:saved}),/无效|Invalid/);
    await until(async()=>(await call('media.viewer.window.state')).maximized,'viewer starts maximized');assert.equal((await call('media.viewer.window.state')).fullscreen,false);assert.equal(state.language,'zh');
    await call('media.viewer.seek',{index:2});await call('media.viewer.next');assert.equal((await call('media.viewer.state')).index,0);await call('media.viewer.previous');assert.equal((await call('media.viewer.state')).index,2);await call('media.viewer.seek',{index:1});
    for(const asset of ['js/file-viewer-window.js','js/image-strip.js','css/file-viewer.css']){
      const loaded=await page.evaluate(`fetch(${JSON.stringify(asset)}).then(response=>response.text())`);
      assert.equal(createHash('sha256').update(loaded).digest('hex'),hash(path.resolve('src',asset)),'formal executable contains current '+asset);
    }
    for(let at=0;at<3;at++){
      while((await call('media.viewer.state')).index>0)await call('media.viewer.previous');
      for(let n=0;n<at;n++)await call('media.viewer.next');
      for(let turn=0;turn<4;turn++){
        if(turn)await call('media.viewer.rotate');
        await call('media.viewer.zoomIn');await call('media.viewer.fit');
        await until(()=>page.evaluate('[...document.querySelectorAll(".image-page img")].every(image=>image.naturalWidth>0)'),'large native image decode');
        const bounds=await page.evaluate(`(async()=>{const state=await RHFilesAPI.invoke('media.viewer.state'),image=document.querySelector('.image-page[data-index="'+state.index+'"] img'),box=image.getBoundingClientRect(),frame=document.getElementById('viewport').getBoundingClientRect();return {angle:state.angle,zoom:state.zoom,natural:[image.naturalWidth,image.naturalHeight],box:{left:box.left,top:box.top,right:box.right,bottom:box.bottom},frame:{left:frame.left,top:frame.top,right:frame.right,bottom:frame.bottom}}})()`);
        assert.equal(bounds.angle,turn*90);assert.equal(bounds.zoom,1);
        const {box,frame}=bounds;assert.ok(box.left>=frame.left-1&&box.top>=frame.top-1&&box.right<=frame.right+1&&box.bottom<=frame.bottom+1,'large image fits without cropping: '+JSON.stringify(bounds));
        await page.evaluate('Promise.all([...document.querySelectorAll(".image-page img")].map(image=>image.decode())).then(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))');
        const screenshot=(await page.send('Page.captureScreenshot',{format:'png'})).data;
        fs.writeFileSync(path.join(app.artifactDir,`file-viewer-fit-${at}-${turn}.png`),Buffer.from(screenshot,'base64'));
        const pixels=await page.evaluate(`(async()=>{const state=await RHFilesAPI.invoke('media.viewer.state'),image=document.querySelector('.image-page[data-index="'+state.index+'"] img'),frame=document.getElementById('viewport').getBoundingClientRect(),quarter=state.angle%180!==0,fit=Math.min(image.clientWidth/image.naturalWidth,image.clientHeight/image.naturalHeight),width=(quarter?image.naturalHeight:image.naturalWidth)*fit,height=(quarter?image.naturalWidth:image.naturalHeight)*fit;const shot=new Image();shot.src='data:image/png;base64,'+${JSON.stringify(screenshot)};await shot.decode();const canvas=document.createElement('canvas');canvas.width=shot.naturalWidth;canvas.height=shot.naturalHeight;const ctx=canvas.getContext('2d');ctx.drawImage(shot,0,0);const scale=shot.naturalWidth/innerWidth;return [-1,1].flatMap(dx=>[-1,1].map(dy=>Array.from(ctx.getImageData(Math.round((frame.x+frame.width/2+dx*(width/2-3))*scale),Math.round((frame.y+frame.height/2+dy*(height/2-3))*scale),1,1).data)));})()`);
        fs.writeFileSync(path.join(app.artifactDir,`file-viewer-fit-${at}-${turn}.json`),JSON.stringify({bounds,pixels},null,2));
        assert.ok(pixels.every(([r,g,b])=>r>150&&g<90&&b<90),'all four real image corner markers remain visible at '+turn*90+' degrees: '+JSON.stringify(pixels));
        if(at===1&&turn===0)fs.writeFileSync(path.join(app.artifactDir,'file-viewer-large-portrait-fit.png'),Buffer.from(screenshot,'base64'));
      }
    }
    await call('media.viewer.previous');assert.equal((await call('media.viewer.state')).index,1);
    await call('media.viewer.mode.set',{mode:'continuous'});await until(async()=>(await main('media.preferences.get')).imageBrowseMode==='continuous','viewer preference saved in main settings');
    const box=await page.evaluate('(()=>{const r=document.getElementById("viewport").getBoundingClientRect();return {x:r.x+700,y:r.y+r.height/2};})()');
    await page.send('Input.dispatchMouseEvent',{type:'mousePressed',...box,button:'left',buttons:1,clickCount:1});await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:box.x-75,y:box.y,button:'left',buttons:1});await page.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:box.x-75,y:box.y,button:'left',buttons:0,clickCount:1});
    state=await call('media.viewer.state');assert.ok(state.position>1&&state.position<2);await sleep(500);assert.equal((await call('media.viewer.state')).position,state.position);assert.ok(await page.evaluate('document.querySelectorAll(".image-page").length<=32'));
    const gaps=await page.evaluate(`(()=>{const images=[...document.querySelectorAll('.image-page img')].sort((a,b)=>Number(a.parentElement.dataset.slot??a.parentElement.dataset.index)-Number(b.parentElement.dataset.slot??b.parentElement.dataset.index)).map(image=>{const r=image.getBoundingClientRect(),width=Math.min(r.width,r.height*image.naturalWidth/image.naturalHeight);return {left:r.left+(r.width-width)/2,right:r.left+(r.width+width)/2};});return images.slice(1).map((image,i)=>image.left-images[i].right);})()`);assert.ok(gaps.length&&gaps.every(gap=>Math.abs(gap)<1),'actual image edges meet without black intervals');
    await call('media.viewer.auto.speed.set',{speed:120});await call('media.viewer.auto.start');await sleep(250);assert.ok((await call('media.viewer.state')).position>state.position);await call('media.viewer.auto.pause');const paused=(await call('media.viewer.state')).position;await sleep(200);assert.equal((await call('media.viewer.state')).position,paused);
    await call('media.viewer.zoomIn');assert.ok((await call('media.viewer.state')).zoom>1);await call('media.viewer.fit');await call('media.viewer.rotate');assert.equal((await call('media.viewer.state')).angle,90);await call('media.viewer.next');assert.equal((await call('media.viewer.state')).path,path.join(directory,'c.png'));
    const stripBeforeFocus=await call('media.viewer.state');await call('media.viewer.focus.enter',{index:stripBeforeFocus.index});await until(()=>page.evaluate('document.getElementById("image-focus-image").naturalWidth>0'),'native focused picture');await call('media.viewer.focus.zoom',{scale:2});await call('media.viewer.focus.pan',{x:80,y:50});assert.equal((await call('media.viewer.focus.state')).x,80);await call('media.viewer.focus.exit');assert.equal((await call('media.viewer.state')).position,stripBeforeFocus.position);assert.equal((await call('media.viewer.state')).mode,stripBeforeFocus.mode);
    fs.writeFileSync(path.join(app.artifactDir,'file-viewer-images.png'),Buffer.from((await page.send('Page.captureScreenshot',{format:'png'})).data,'base64'));
    await main('media.viewer.open',{path:path.join(directory,'sample.mkv')});await until(async()=>(await call('media.viewer.state')).kind==='video','filesystem video mode');
    const ready=()=>until(async()=>{const s=await call('media.viewer.state');return s.video?.renderedFrames>3&&s.video.positionMs>500&&s;},'native filesystem video frames',45000);
    state=await ready();assert.equal(state.video.engine,'libVLC');assert.equal(state.video.videoWidth,320);assert.equal(state.video.videoHeight,180);assert.ok(state.video.decodedAudioBlocks>0);assert.ok(!state.video.presentationError);assert.equal(state.video.startup.surfaceMode,'queued');assert.ok(Number.isInteger(state.video.startup.surfaceQueueMs));
    const oldScope={generation:state.generation,selection:state.selection,expectedInput:state.video.inputId};
    const key=async(value,code,vk)=>{await page.send('Input.dispatchKeyEvent',{type:'keyDown',key:value,code,windowsVirtualKeyCode:vk});await page.send('Input.dispatchKeyEvent',{type:'keyUp',key:value,code,windowsVirtualKeyCode:vk});};
    const decoder=()=>page.evaluate(`__TAURI__.core.invoke('file_viewer_request',{action:'video.state',args:${JSON.stringify(oldScope)}})`);
    await call('media.viewer.video.control',{command:'pause'});await call('media.viewer.video.control',{command:'seek',value:20000});await until(async()=>Math.abs((await decoder()).positionMs-20000)<1800,'paused keyboard fixture position',30000);
    await page.evaluate("(()=>{const n=document.getElementById('volume');n.value='25';n.dispatchEvent(new Event('input',{bubbles:true}));})()");await until(async()=>(await decoder()).volume===25,'slider changes actual decoder before mouseup');
    await page.evaluate("document.getElementById('viewport').focus()");await key('ArrowUp','ArrowUp',38);await until(async()=>(await decoder()).volume===30,'ArrowUp raises actual decoder volume');await key('ArrowDown','ArrowDown',40);await until(async()=>(await decoder()).volume===25,'ArrowDown lowers actual decoder volume');
    await main('media.preferences.set',{videoSeekSeconds:7});await page.evaluate("document.getElementById('viewport').focus()");await key('ArrowRight','ArrowRight',39);await until(async()=>Math.abs((await decoder()).positionMs-27000)<1800,'configured arrow forward seek',30000);await key('ArrowLeft','ArrowLeft',37);await until(async()=>Math.abs((await decoder()).positionMs-20000)<1800,'configured arrow backward seek',30000);assert.equal((await call('media.viewer.state')).index,state.index,'seeking does not change files');
    await page.evaluate("document.getElementById('volume').focus()");
    await key('f','KeyF',70);
    await until(async()=>(await call('media.viewer.window.state')).fullscreen,'native F fullscreen');
    assert(await page.evaluate("(()=>{const r=document.getElementById('viewport').getBoundingClientRect();return r.x===0&&r.y===0&&r.width===innerWidth&&r.height===innerHeight})()"));
    // The controls are intentionally held open while the cursor is over the toolbar.
    const videoCenter=await page.evaluate('({x:Math.floor(innerWidth/2),y:Math.floor(innerHeight/2)})');
    await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',...videoCenter});
    await until(async()=>(await call('media.viewer.state')).controlsVisible===false,'fullscreen controls auto-hide',6000);
    await key('Escape','Escape',27);
    await until(async()=>!(await call('media.viewer.window.state')).fullscreen,'Escape exits native fullscreen');

    await call('media.viewer.video.control',{command:'pause'});await until(async()=>(await call('media.viewer.state')).video?.state===4,'native pause');await call('media.viewer.video.control',{command:'seek',value:20000});await until(async()=>Math.abs((await call('media.viewer.state')).video.positionMs-20000)<1800,'native paused seek',30000);await call('media.viewer.video.control',{command:'volume',value:0});await call('media.viewer.video.control',{command:'rate',value:1.5});await call('media.viewer.video.control',{command:'resume'});await until(async()=>(await call('media.viewer.state')).video?.positionMs>21000,'native resume');
    await call('media.viewer.fullscreen');assert.equal(await page.evaluate('window.__TAURI__.window.getCurrentWindow().isFullscreen()'),true);await call('media.viewer.fullscreen');
    await page.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:500,y:300,deltaX:0,deltaY:100});await until(async()=>(await call('media.viewer.state')).path.endsWith('sample.mp4'),'wheel down switches to next video');await ready();await assert.rejects(()=>page.evaluate(`window.__TAURI__.core.invoke('file_viewer_request',{action:'video.control',args:${JSON.stringify({...oldScope,command:'pause'})}})`),/改变|切换/);
    await sleep(220);await page.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:500,y:300,deltaX:0,deltaY:-100});await until(async()=>(await call('media.viewer.state')).path.endsWith('sample.mkv'),'wheel up switches to previous video');await ready();
    {
      const frame=await app.readFileVideoFrame(),bytes=fs.readFileSync(frame.path);let lit=0,colored=0;for(let i=54;i<bytes.length;i+=4){const [b,g,r]=bytes.subarray(i,i+3);if(Math.max(b,g,r)>40)lit++;if(Math.max(b,g,r)-Math.min(b,g,r)>35)colored++;}assert.ok(lit>frame.width*frame.height*.1&&colored>frame.width*frame.height*.02,'actual native video pixels are visible');fs.copyFileSync(frame.path,path.join(app.artifactDir,'file-viewer-native-video.bmp'));
    }
    server=await launchApp({desktopId:'file-viewer-service-owned'});const serverCall=(command,args={})=>server.evaluate(`call(${JSON.stringify(command)},${JSON.stringify(args)})`);
    const service=await serverCall('lan_service_start',{config:{port:0,shares:[{name:'Media',path:directory}]}});const group=await serverCall('device_groups',{command:'create',args:{name:'Media viewer QA',deviceName:'Viewer QA server'}});await serverCall('device_groups',{command:'configure',args:{id:group,enabled:true,permissions:{write:false,delete:false}}});const peer=(await serverCall('device_groups',{command:'state',args:{}})).deviceId;
    const request=await app.evaluate("call('device_groups',{command:'request',args:{deviceName:'Viewer QA client'}})"),approval=await serverCall('device_groups',{command:'approve',args:{id:group,uri:request.uri,canInvite:false}});await app.evaluate(`call('device_groups',{command:'join',args:{uri:${JSON.stringify(approval.uri)},confirmed:true}})`);
    const connected=await app.evaluate(`call('device_groups',{command:'connect',args:${JSON.stringify({id:group,peer,endpoint:'https://127.0.0.1:'+service.port})}})`);assert.equal(connected.outcome,'connected');
    const remote='rhfiles-device://'+group+'/'+peer+'/Media/';
    await app.evaluate(`call('device_fs',{action:'list',args:{path:${JSON.stringify(remote)}}})`);
    await main('navigation.open',{path:remote});await main('media.viewer.open',{path:remote+'b.png'});await until(async()=>(await call('media.viewer.state')).path===remote+'b.png','remote group image selected');await until(()=>page.evaluate('[...document.querySelectorAll(".image-page img")].every(i=>i.naturalWidth>0)'),'streaming group images');
    assert.ok(await page.evaluate('[...document.querySelectorAll(".image-page img")].every(i=>i.src.startsWith("http://127.0.0.1:"))'));
    const remoteSaved=path.join(saves,'远端图片.png');await call('media.viewer.saveAs',{index:1,destination:remoteSaved});assert.equal(hash(remoteSaved),sourceHashes.get('b.png'),'save-as streams the chosen RHFiles device picture to an atomic local copy');
    await main('media.viewer.open',{path:remote+'sample.mp4'});state=await ready();assert.equal(state.path,remote+'sample.mp4');assert.equal(state.video.engine,'libVLC');
    for(const [name,digest]of sourceHashes)assert.equal(hash(path.join(directory,name)),digest);
    const closed=spawnSync(process.execPath,['scripts/rhfiles-api.mjs','--port',String(app.port),'--window','window-file-viewer','--wait','run','media.viewer.close','{}'],{encoding:'utf8',windowsHide:true,timeout:45000});fs.writeFileSync(path.join(app.artifactDir,'file-viewer-close.txt'),closed.stdout+'\n'+closed.stderr);assert.equal(closed.status,0,closed.stdout+'\n'+closed.stderr);assert.match(closed.stdout,/closed|succeeded/);
    fs.writeFileSync(path.join(app.artifactDir,'file-viewer-summary.json'),JSON.stringify({pass:true,checks:'formal bundled source hashes, large landscape/portrait/panoramic local images fit at all four rotations, fit preserves rotation, current directory queue, free continuous trusted pointer, mode persistence, bounded pages, zoom, native MKV/MP4 video/audio frames, pause/seek/resume/rate/volume/fullscreen, stale controls refused, actual native pixels, RHFiles group images and streaming video, source hashes unchanged, CLI close receipt survives its window'},null,2));
    console.log('PASS filesystem media viewer integration: '+app.artifactDir);
  }finally{page?.close();if(server){await server.evaluate("call('lan_service_stop',{})").catch(()=>{});await server.close();}if(app)await app.close();assert.equal(path.dirname(directory),os.tmpdir());assert.ok(path.basename(directory).startsWith('rhfiles-file-viewer-'));fs.rmSync(directory,{recursive:true,force:true});}
});
