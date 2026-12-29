// Real debug RHFiles + WebView2, with an isolated profile and a private CDP port.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {nativeQaChannel} from './native-qa-channel.mjs';
import {ownedFrameReader,ownedWindowDriver,ownedCanvasReader} from './owned-native-frame.mjs';
import {root} from './source.mjs';
import {listenBrowserLoopback} from './browser-loopback.mjs';
import {isLoadedMainTarget} from './app-startup-target.mjs';

export const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export async function until(check,label,timeout=15000) {
  const end=Date.now()+timeout;let last;
  while(Date.now()<end){try{const value=await check();if(value)return value;}catch(e){last=e;}await sleep(100);}
  throw Error(`Timed out: ${label}${last?' — '+last.message:''}`);
}
export async function launchApp({emulateFocus=false,desktopId='e2e-isolated',profileDirectory=null,args=[],traceOutput=false,nativeDiagnostics=false,documentTimeoutMs=60000}={}) {
  if(process.platform!=='win32')throw Error('Real RHFiles E2E requires Windows and WebView2');
  if(nativeDiagnostics&&process.env.RHFILES_NATIVE_PLAYER_QA!=='1')throw Error('Owned native diagnostics require the explicit QA opt-in');
  const nativeNonce=nativeDiagnostics?randomBytes(16).toString('hex'):null;
  const executable=process.env.RHFILES_TEST_EXECUTABLE
    ? path.resolve(process.env.RHFILES_TEST_EXECUTABLE)
    : path.join(root,'target/debug/rhfiles.exe');
  if(!fs.existsSync(executable))throw Error('Build first: cargo build -p rhfiles-tauri --locked');
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'rhfiles-e2e-'));
  const profileRoot=profileDirectory||path.join(directory,'profile');
  const artifactDir=path.join(root,'test-artifacts',path.basename(directory));fs.mkdirSync(artifactDir,{recursive:true});
  // Production builds deliberately ignore debug-only profile overrides. Give
  // a selected release binary private Windows environment roots before launch,
  // so even startup/single-instance handling cannot touch the user's profile.
  const releaseEnvironment=process.env.RHFILES_TEST_EXECUTABLE
    ? {APPDATA:path.join(profileRoot,'roaming'),LOCALAPPDATA:path.join(profileRoot,'local')}
    : {};
  const server=net.createServer();await listenBrowserLoopback(server);
  const port=server.address().port;await new Promise(resolve=>server.close(resolve));
  const child=spawn(executable,args,{cwd:directory,windowsHide:true,env:{...process.env,...releaseEnvironment,
    RHFILES_QA_READBACK_NONCE:nativeNonce||'',
    RHFILES_TEST_PROFILE_ROOT:profileRoot,RHFILES_TEST_DESKTOP_ID:desktopId,RHFILES_CDP_PORT:String(port),RHFILES_AUTORUN_TESTS:'0'}});
  let output='';const outputEvents=[];
  const append=(stream,data)=>{const text=String(data);output+=text;if(traceOutput&&outputEvents.length<4096)outputEvents.push({at:performance.now(),stream,text});};
  const nativeChannel=nativeDiagnostics?nativeQaChannel(child.stdin,nativeNonce):null;
  child.stdout.on('data',data=>{append('stdout',data);nativeChannel?.feed(data);});child.stderr.on('data',data=>append('stderr',data));
  if(nativeChannel)child.stdin.on('error',error=>nativeChannel.close(error));
  let spawnError;child.on('error',e=>spawnError=e);
  let socket,frameReader,fileVideoFrameReader,presentationReader,mainCanvasReader,singleCanvasReader,libraryCanvasReader,windowDriver;const expandedGridReaders=new Map();let next=0;const pending=new Map(),events=[];let closing=false,resolveClosed;
  const closed=new Promise(resolve=>resolveClosed=resolve);
  const flush=()=>{fs.writeFileSync(path.join(artifactDir,'app.log'),output);fs.writeFileSync(path.join(artifactDir,'page-events.json'),JSON.stringify(events,null,2));};
  const stopFrameReader=()=>{windowDriver?.close();for(const reader of [frameReader,fileVideoFrameReader,presentationReader,mainCanvasReader,singleCanvasReader,libraryCanvasReader,...expandedGridReaders.values()]){const errors=reader?.close();if(errors?.length)append('stderr',JSON.stringify({ownedFrameCleanupErrors:errors})+'\n');}};
  // close is emitted only after stdout/stderr have drained. The synchronous
  // taskkill return alone can leave the last hardware-init messages unread.
  child.once('close',()=>{nativeChannel?.close();stopFrameReader();if(closing)flush();resolveClosed();});
  const close=()=>{
    if(closing)return closed;closing=true;
    nativeChannel?.close();
    stopFrameReader();
    socket?.close();for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('Session closed'));}pending.clear();
    // Only the PID this fixture spawned and its private WebView children.
    if(child.pid && child.exitCode===null)spawnSync('taskkill',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});
    flush();return closed;
  };
  try {
    const target=await until(async()=>{
      if(spawnError)throw spawnError;if(child.exitCode!==null)throw Error('Test app exited before startup');
      const response=await fetch(`http://127.0.0.1:${port}/json/list`,{signal:AbortSignal.timeout(1000)});
      return (await response.json()).find(isLoadedMainTarget);
    },'isolated main document loads (not the initial blank inspector target)',documentTimeoutMs);
    fs.writeFileSync(path.join(artifactDir,'startup-target.json'),JSON.stringify({type:target.type,title:target.title,url:target.url},null,2));
    socket=new WebSocket(target.webSocketDebuggerUrl);
    await Promise.race([once(socket,'open'),sleep(5000).then(()=>{throw Error('CDP connection timeout');})]);
    socket.addEventListener('message',event=>{
      const message=JSON.parse(event.data);if(message.method)events.push(message);
      const p=pending.get(message.id);if(!p)return;pending.delete(message.id);clearTimeout(p.timer);
      if(message.error)p.reject(Error(JSON.stringify(message.error)));else p.resolve(message.result);
    });
    const send=(method,params={})=>new Promise((resolve,reject)=>{
      const id=++next;const timer=setTimeout(()=>{pending.delete(id);reject(Error(`CDP timeout: ${method}`));},30000);
      pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));
    });
    const evaluate=async expression=>{
      const response=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
      if(response.exceptionDetails)throw Error(response.exceptionDetails.exception?.description||response.exceptionDetails.exception?.value||response.exceptionDetails.text);
      return response.result?.value;
    };
    await send('Page.enable');
    await send('Runtime.enable');
    // Test only this private WebView. Other native windows/CI desktop helpers
    // must not steal its page focus and dismiss an in-progress context menu.
    // Native drag interception needs real OS focus; do not emulate it for drag
    // suites. Menu/PDF suites explicitly opt in to isolated page-focus testing.
    if(emulateFocus)await send('Emulation.setFocusEmulationEnabled',{enabled:true});
    try{await until(()=>evaluate('typeof getTab === "function" && typeof call === "function" && typeof G !== "undefined" && G.startupReady===true'),'frontend ready',30000);}
    catch(error){
      const startup=await evaluate('({url:location.href,documentState:document.readyState,title:document.title,hasBridge:!!window.__TAURI__,hasApp:typeof G!=="undefined",ready:typeof G!=="undefined"&&G.startupReady===true})').catch(e=>({probeError:String(e)}));
      fs.writeFileSync(path.join(artifactDir,'startup-failure.json'),JSON.stringify(startup,null,2));throw error;
    }
    const profile=await evaluate("call('get_instance_profile')");
    // Abort before any test mutations if a release binary ignored test isolation.
    for(const directory of [profile.dataDirectory,profile.webviewDirectory]){
      const relative=path.relative(profileRoot,directory||'');
      if(path.isAbsolute(relative)||relative==='..'||relative.startsWith('..'+path.sep))throw Error('Unsafe profile: '+JSON.stringify(profile));
    }
    // The WebView2 suite uses DOM hit targets. Select that surface explicitly
    // after verifying isolation. Native input has its own workspace suite.
    if(process.env.RHFILES_TEST_WORKSPACE==='web'){
      await evaluate("RHWorkspace.setMode('web')");
      await until(()=>evaluate("!RHWorkspace.enabled() && !RHWorkspace.active() && RHWorkspace.input.hidden"),'isolated WebView workspace');
    }
    await evaluate('G.settings.autoUpdateEnabled=false;G.settings.adaptiveLayout=false;G.settings.previewEnabled=false;true');
    const screenshot=async name=>{
      const result=await send('Page.captureScreenshot',{format:'png'});
      fs.writeFileSync(path.join(artifactDir,name+'.png'),Buffer.from(result.data,'base64'));
    };
    const point=selector=>evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)throw Error('Element missing');el.scrollIntoView({block:'nearest',inline:'nearest'});const r=el.getBoundingClientRect();if(!r.width||!r.height)throw Error('Element hidden');return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    const hover=async selector=>{
      // Menus clamp to the viewport on the next frame and animate into place.
      // A single move can consequently land on a DIFFERENT row after layout.
      // Follow the actual target until hit-testing and CSS hover both agree.
      let previous=null;
      return until(async()=>{
        const p=await point(selector);
        await send('Input.dispatchMouseEvent',{type:'mouseMoved',...p});
        await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
        const hit=await evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)return false;const r=el.getBoundingClientRect(),hit=document.elementFromPoint(${p.x},${p.y});return el.matches(':hover')&&el.contains(hit)&&Math.abs(r.x+r.width/2-${p.x})<1&&Math.abs(r.y+r.height/2-${p.y})<1;})()`);
        const stable=hit&&previous&&Math.abs(previous.x-p.x)<1&&Math.abs(previous.y-p.y)<1;
        previous=hit?p:null;
        return stable?p:null;
      },'stable hovered pointer target '+selector);
    };
    const click=async selector=>{
      const p=await hover(selector);await send('Input.dispatchMouseEvent',{type:'mousePressed',...p,button:'left',buttons:1,clickCount:1});
      await send('Input.dispatchMouseEvent',{type:'mouseReleased',...p,button:'left',clickCount:1});
    };
    const drag=async(source,target,drop)=>{
      // Local file drags are real OLE Shell drags now. CDP's HTML interception
      // cannot see them and its synthetic button doesn't set GetAsyncKeyState.
      // Keep the actual native implementation enabled and drive only our own
      // foreground sibling window through bounded Windows input instead.
      if(await evaluate("typeof nativeFileDrag!=='undefined'&&!IS_MAC")){
        if(!windowDriver)windowDriver=ownedWindowDriver(observerOptions());
        await windowDriver.exposeMain();await send('Page.bringToFront');
        const from=await point(source),to=await point(target),dpr=await evaluate('devicePixelRatio');
        await evaluate('window.__nativeDragProbe=[];for(const type of ["pointerdown","mousedown","dragstart","pointercancel","mouseup"])document.addEventListener(type,event=>{if(window.__nativeDragProbe.length<20)window.__nativeDragProbe.push({type,trusted:event.isTrusted,target:event.target.className,x:event.clientX,y:event.clientY,buttons:event.buttons});},{capture:true,passive:true});true');
        const pointer=(phase,p)=>windowDriver.mainPointer({phase,x:Math.round(p.x*dpr),y:Math.round(p.y*dpr)});let held=false;
        try{
          await pointer('move',from);await pointer('down',from);held=true;
          for(let i=1;i<=12;i++){await pointer('move',{x:from.x+(to.x-from.x)*i/12,y:from.y+(to.y-from.y)*i/12});await sleep(40);}
          await until(()=>evaluate('!!G._nativeFileDrag'),'actual native Shell drag',5000);
          const destinationTab=await evaluate(`Number(document.querySelector(${JSON.stringify(target)})?.dataset.tabId)`);
          if(!Number.isSafeInteger(destinationTab))throw Error('Native drag target must be an existing numbered tab');
          await until(()=>evaluate('G.activeTab==='+JSON.stringify(destinationTab)),'native drag spring-loads destination tab',5000);
          const end=await point(drop);await pointer('move',end);await sleep(100);await pointer('up',end);held=false;return;
        }catch(error){console.log(JSON.stringify({nativeDragFailure:await evaluate('({nativeActive:!!G._nativeFileDrag,path:getTab().path,selection:[...getTab().sel],dpr:devicePixelRatio,events:window.__nativeDragProbe})').catch(()=>null)}));throw error;
        }finally{if(held)await pointer('up',to);}
      }
      const from=await point(source),to=await point(target);events.length=0;
      await send('Input.setInterceptDrags',{enabled:true});
      await send('Input.dispatchMouseEvent',{type:'mouseMoved',...from});
      await send('Input.dispatchMouseEvent',{type:'mousePressed',...from,button:'left',buttons:1,clickCount:1});
      try {
        for(let i=1;i<=12 && !events.some(e=>e.method==='Input.dragIntercepted');i++){
          await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:from.x+(to.x-from.x)*i/12,y:from.y+(to.y-from.y)*i/12,button:'left',buttons:1});await sleep(40);
        }
        const intercepted=await until(()=>events.find(e=>e.method==='Input.dragIntercepted'),'real drag start',3000);
        const data=intercepted.params.data;
        await send('Input.dispatchDragEvent',{type:'dragEnter',...to,data});
        // Hover exceeds the product's 480 ms tab-switch delay; keep drag alive.
        for(let i=0;i<8;i++){await send('Input.dispatchDragEvent',{type:'dragOver',...to,data});await sleep(100);}
        const end=await point(drop);await send('Input.dispatchDragEvent',{type:'dragOver',...end,data});
        await send('Input.dispatchDragEvent',{type:'drop',...end,data});
      } finally {
        await send('Input.dispatchMouseEvent',{type:'mouseReleased',...to,button:'left',clickCount:1});
        await send('Input.setInterceptDrags',{enabled:false});
      }
    };
    if(nativeChannel){const capabilities=await nativeChannel.request('ping');if(capabilities?.protocol!==1||capabilities.scope!=='self-windows')throw Error('Owned native readback handshake mismatch');}
    const observerOptions=()=>({workspace:root,tool:process.env.RHFILES_OWNED_FRAME_TOOL||path.join(root,'test-artifacts/owned-native-frame/owned-native-frame.exe'),pid:child.pid,executable,directory});
    const readNativeFrame=args=>{
      if(closing)return Promise.reject(Error('Owned application is closing'));
      if(!frameReader)frameReader=ownedFrameReader({...observerOptions(),getState:()=>evaluate('window.__TAURI__.core.invoke("rhvideo_request",{action:"player.state",args:{}})')});
      return frameReader.read(args);
    };
    const readFileVideoFrame=args=>{
      if(closing)return Promise.reject(Error('Owned application is closing'));
      if(!fileVideoFrameReader)fileVideoFrameReader=ownedFrameReader({...observerOptions(),getState:()=>evaluate('(async()=>{const s=await call("file_viewer_request",{action:"state",args:{}});return call("file_viewer_request",{action:"video.state",args:{generation:s.generation,selection:s.selection}});})()')});
      return fileVideoFrameReader.read(args);
    };
    // No arbitrary HWND or canvas selector. A Grid input can reuse the strict
    // unique library-surface observer only while actually expanded by the UI.
    const readExpandedGridFrame=async(args={})=>{
      if(closing||process.env.RHFILES_NATIVE_PLAYER_QA!=='1')throw Error('Expanded Grid pixels require a live explicit native QA fixture');
      if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!['index','expectedInput'].includes(k))||!Number.isSafeInteger(args.index)||args.index<0||args.index>8||args.expectedInput!==undefined&&(!Number.isSafeInteger(args.expectedInput)||args.expectedInput<=0))throw Error('Only a bounded Grid index and input identity are accepted');
      const index=args.index;
      if(!expandedGridReaders.has(index))expandedGridReaders.set(index,ownedFrameReader({...observerOptions(),getState:async()=>{
        const state=await evaluate('window.__TAURI__.core.invoke("rhvideo_request",{action:"grid.state",args:{}})');
        if(state.host?.kind!=='library'||state.expanded!==index||!state.cells?.[index])throw Error('The observed Grid cell is not the expanded library input');
        return {...state.cells[index],host:state.host,generation:state.generation};
      }}));
      return expandedGridReaders.get(index).read(args.expectedInput===undefined?{}:{expectedInput:args.expectedInput});
    };
    const ownedWindow=()=>{if(closing)throw Error('Owned application is closing');return windowDriver??=ownedWindowDriver(observerOptions());};
    const readPresentationFrame=args=>{
      if(closing)return Promise.reject(Error('Owned application is closing'));
      if(!presentationReader)presentationReader=ownedFrameReader({...observerOptions(),scope:'presentation',getState:()=>evaluate('window.__TAURI__.core.invoke("rhvideo_request",{action:"presentation.state",args:{}})')});
      return presentationReader.read(args);
    };
    const nativeWindows={windows:()=>ownedWindow().windows(),inputReady:()=>ownedWindow().inputReady(),pingLibrary:()=>ownedWindow().pingLibrary(),libraryKey:args=>ownedWindow().libraryKey(args),activateMain:()=>ownedWindow().activateMain(),sizeMainClient:args=>{if(process.env.RHFILES_NATIVE_PLAYER_QA!=='1')throw Error('Owned client sizing requires the explicit QA opt-in');return ownedWindow().sizeMainClient(args);},closePlayerWhenCreated:()=>{if(process.env.RHFILES_NATIVE_PLAYER_QA!=='1')throw Error('Owned player close requires the explicit QA opt-in');return ownedWindow().closePlayerWhenCreated();},
      fileViewerEscape:(...args)=>{
        if(process.env.RHFILES_NATIVE_PLAYER_QA!=='1')throw Error('Owned viewer keyboard input requires the explicit QA opt-in');
        return ownedWindow().fileViewerEscape(...args);
      },
      fileViewerFirstShow:(...args)=>ownedWindow().fileViewerFirstShow(...args),
    };
    const readStartupCanvas=scope=>{if(closing||process.env.RHFILES_NATIVE_PLAYER_QA!=='1')return Promise.reject(Error('Owned startup canvas requires the explicit QA opt-in and a live fixture'));if(scope==='main')return(mainCanvasReader??=ownedCanvasReader({...observerOptions(),scope})).read();if(scope==='library-player')return(libraryCanvasReader??=ownedCanvasReader({...observerOptions(),scope})).read();return(singleCanvasReader??=ownedCanvasReader({...observerOptions(),scope})).read();};
    return {pid:child.pid,directory,artifactDir,profile,profileRoot,port,close,closed,evaluate,send,events,outputEvents,screenshot,hover,click,drag,readNativeFrame,readFileVideoFrame,readExpandedGridFrame,readPresentationFrame,readMainFrame:()=>readStartupCanvas('main'),readSingleInputFrame:()=>readStartupCanvas('single-input-player'),readLibraryPlayerFrame:()=>readStartupCanvas('library-player'),nativeWindows,diagnostic:nativeChannel?nativeChannel.request:null};
  } catch(e){close();throw e;}
}
