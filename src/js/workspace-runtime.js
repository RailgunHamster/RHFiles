/* Transport for the native egui workspace. Windows, Mac and Android use exactly
 * this file. The shell is still the owner of platform commands, IME, modal web
 * surfaces and accessibility. No filenames in global storage or debug traces. */
(function (root) {
  'use strict';
  const KEY = 'rhfiles.workspace.mode';
  const SCHEMA = 1;
  const mode = () => { try { return localStorage.getItem(KEY) === 'web' ? 'web' : 'native'; } catch { return 'native'; } };
  const visible = node => !!(node && !node.hidden && node.getClientRects().length);
  const trim = value => String(value ?? '').replace(/\s+/g, ' ').trim();
  // Android WebView and desktop browsers expose rounded integer innerWidth.
  // At DPR 3, 1916 physical pixels become 639 CSS pixels. A 1917 px buffer
  // then gets bilinearly resampled across every glyph by the compositor.
  function surfaceSize(width,height,scale,viewport,screenKey){
    const near=(a,b)=>Number.isFinite(a)&&a>0&&Math.abs(a-b)<=Math.max(1,scale*.5);
    const physical=(logical,visual)=>{
      const rounded=Math.round(logical*scale),exact=Math.round(visual*scale);
      return viewport?.scale===1&&near(exact,rounded)?exact:rounded;
    };
    let w=physical(width,viewport?.width),h=physical(height,viewport?.height);
    const key=/^screen-([0-9]{2,5})x([0-9]{2,5})$/.exec(screenKey||'');
    if(key){
      const x=Number(key[width<=height?1:2]),y=Number(key[width<=height?2:1]);
      // Never stretch an app window or a keyboard-resized view to the display.
      if(near(x,w)&&near(y,h)){w=x;h=y;}
    }
    return {width:w/scale,height:h/scale,scale};
  }
  function icon(name,folder) {
    if(folder) return 'folder';
    const ext=String(name||'').split('.').pop().toLowerCase();
    for (const [group,members] of [
      ['image','png jpg gif svg bmp ico webp jpeg heic avif tif tiff'],
      ['video','mp4 webm mkv mpeg mov avi m4v ts wmv flv'],
      ['archive','zip 7z rar tar tgz bz2 gz zst xz'],
      ['audio','mp3 m4a wav flac ogg opus aac'],
      ['code','html htm sh ps1 rs js ts jsx css cpp cs py java kt xml yml yaml toml json'],
      ['txt','txt log csv ini'],['md','md markdown'],['pdf','pdf'],['apk','apk apks']
    ]) if(members.split(' ').includes(ext))return group;
    return 'file';
  }
  // Reuse the application's own SVG glyphs. The native texture cache only receives
  // opaque IDs and small PNGs. Never load a document or a path from the listing.
  const glyphs=new Map();
  function glyph(source,fallback,ink) {
    const node=typeof source==='string'?null:source?.localName==='svg'?source:source?.querySelector('svg');
    const svg=node?.outerHTML??source;
    if(typeof svg!=='string'||!svg||svg.length>32768||!/^<svg\b/.test(svg)||/<(?:script|foreignObject|image|use|style|animate)\b|\bon\w+\s*=|(?:href|src)\s*=/i.test(svg))return fallback;
    const style=node?.ownerDocument.defaultView.getComputedStyle(node);
    const color=ink||style?.color||'#687895';
    if(!/^(?:#[0-9a-f]{3,8}|rgba?\([\d., %]+\))$/i.test(color))return fallback;
    // Computed stroke and fill are lost when serialized outside the WebView.
    const shape=svg.replace(/^<svg\b[^>]*>/,head=>{
      if(!style)return head;
      const attrs=['fill','stroke','stroke-width','stroke-linecap','stroke-linejoin']
        .filter(k=>!head.includes(' '+k+'='))
        .map(k=>[k,style.getPropertyValue(k)])
        .filter(([,v])=>/^[a-z0-9., ()#%]+$/i.test(v)&&!v.includes('url'))
        .map(([k,v])=>' '+k+'="'+(ink&&v===style.color?ink:v)+'"').join('');
      return head.slice(0,-1)+attrs+'>';
    }).replaceAll(/currentColor/gi,color);
    let h=2166136261;
    for(let i=0;i<shape.length;i++)h=Math.imul(h^shape.charCodeAt(i),16777619);
    const key='glyph:'+(h>>>0).toString(36)+':'+fallback;
    if(!glyphs.has(key)){
      if(glyphs.size>=512)glyphs.delete(glyphs.keys().next().value);
      glyphs.set(key,{shape});
    }
    return key;
  }
  function glyphImage(key){
    const entry=glyphs.get(key);
    if(!entry)return '';
    if(entry.raster)return entry.raster;
    entry.raster=(async()=>{
      const shape=entry.shape.replace(/^<svg\b[^>]*>/,head=>{
        const attrs=head.replace(/\s(?:width|height|xmlns)\s*=\s*("[^"]*"|'[^']*')/gi,'');
        return attrs.replace('<svg','<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"');
      });
      const img=new Image();
      img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(shape);
      await img.decode();
      const canvas=document.createElement('canvas');canvas.width=canvas.height=64;
      canvas.getContext('2d').drawImage(img,0,0,64,64);
      return canvas.toDataURL('image/png');
    })().catch(()=>'');
    return entry.raster;
  }
  function palette(element,phone) {
    const style=element.ownerDocument.defaultView.getComputedStyle(element);
    const names=phone ? {background:'page',card:'bg',input:'bg',soft:'surface',border:'line',divider:'line',text:'text',muted:'muted',selected:'selected',accent:'accent'} :
      {background:'bg',card:'bg-card',input:'bg-input',sidebar:'bg-sidebar',soft:'bg-soft',border:'border',divider:'divider',text:'text',sub:'text-2',muted:'text-3',dim:'text-4',selected:'select-bg',accent:'accent',hover:'hover'};
    const result={};
    for(const [key,name] of Object.entries(names)){
      const value=style.getPropertyValue('--'+name).trim();
      if(/^#[0-9a-f]{6}$/i.test(value))result[key]=value;
    }
    return result;
  }
  function create(adapter) {
    const invoke=(cmd,args)=>root.__TAURI_INTERNALS__.invoke(cmd,args);
    const session=Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
    const guard=adapter.guardKey;
    let recovered=false;
    try{recovered=!!guard&&!!localStorage.getItem(guard);}catch{}
    let enabled=mode()==='native'&&!recovered, stopped=false, shown=false, blocked=false, inspection=false;
    let surface=null, sequence=0, revision=0, backend='', reason='', last=null, pending=null, running=false,panels=[];
    let dirty=true, needsHide=false, tick=false, requested=0, pendingPages=false, pageEpoch=0;
    let events=[], images=[], pages=[], scrolls=[], hits=[], frames=0, lastDuration=0, tabDragUs;
    const waiting=new Set(),queue=[];
    let jobs=0;
    const input=document.createElement('div');
    input.id='rh-workspace-input';
    input.tabIndex=-1;
    input.hidden=true;
    input.setAttribute('role','presentation');
    input.style.cssText='position:fixed;inset:0;z-index:2147483646;touch-action:none;user-select:none;outline:none;overscroll-behavior:contain';
    document.body.appendChild(input);
    const listen=(node,name,handler,options)=>RHFilesUI.listen(node,name,handler,options,'workspace.'+name);
    const state=()=>({mode:enabled?'native':'web',active:shown,backend,reason,revision,frames,scrolls,sequence,panels,surface,tabDragUs,
      layout:last?.model.panes.map(p=>({layout:p.layout,count:p.count,selected:p.selected,home:p.home})),frameMs:lastDuration});
    function observe(node) {
      const observer=new MutationObserver(changes=>{
        if(changes.some(m=>m.target!==input && !input.contains(m.target)))invalidate();
      });
      observer.observe(node,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['style','class','hidden','disabled','aria-selected','aria-pressed','data-theme','src','open','value','data-active']});
      return ()=>observer.disconnect();
    }
    function markStartup(pending){
      if(!guard)return;
      try{if(pending)localStorage.setItem(guard,session);else if(localStorage.getItem(guard)===session)localStorage.removeItem(guard);}catch{}
    }
    // WebView may deliver an IPC reply in the next display callback. Waiting
    // for a further RAF after every reply halves scroll throughput. Let input
    // and inertia reuse that callback, keeping only one frame in flight.
    let lastMotion=0,videoDirty=false,frameTimeout=0;
    let capturedMouse=null,dragTimer=0,previousHoles;
    let fileDrag=null,spaceHeld=false,peek=null,mouseStart=null,movedMouse=false,wheelDistance=0;
    // Keep the initiating frame. Neither a later selection nor a different
    // page of the virtual list may supply paths for this gesture.
    let shell=null;
    function transfer(candidate){
      if(shell!==candidate||!candidate.drag||!shown||blocked)return false;
      const [pointer,pane,count,row]=candidate.drag;
      if(pointer!==capturedMouse)return false;
      shell=null;
      if(!candidate.origin.externalDrag(candidate.press,pane,count,row))return false;
      capturedMouse=null;spaceHeld=false;resetDrag();
      if(input.hasPointerCapture?.(pointer))input.releasePointerCapture(pointer);
      adapter.pointer?.({type:'pointercancel',pointerId:pointer,pointerType:'mouse'},send);
      send({kind:'cancel',pointer,time:performance.now()});
      return true;
    }
    function watchBoundary(candidate){
      // Fall back to the actual Windows cursor when WebView2 coalesces the
      // last move or stops delivering events outside the client rectangle.
      candidate.timer=setTimeout(async()=>{
        if(candidate!==shell)return;
        let outside=false;
        try{outside=await candidate.origin.outside();}catch{return;}
        if(candidate!==shell)return;
        if(outside)transfer(candidate);
        else watchBoundary(candidate);
      },32);
    }
    function resetDrag(){
      if(shell)clearTimeout(shell.timer);
      shell=null;
      fileDrag=null;peek=null;mouseStart=null;movedMouse=false;wheelDistance=0;
    }
    // The native hit test owns the drag. Fetch names only on expansion or a
    // page turn. No preview element participates in drop hit testing.
    function showDragPage(turn=0){
      if(!fileDrag||!spaceHeld||!last?.dragPage)return;
      const [pointer,pane,total]=fileDrag;
      const cols=total>5&&innerWidth>=460?2:1;
      const size=cols*Math.min(10,Math.max(1,Math.floor((innerHeight-108)/29)));
      const end=Math.floor((total-1)/size)*size;
      const start=Math.max(0,Math.min(end,(peek?.start||0)+turn*size));
      if(peek&&peek.start===start&&peek.size===size&&peek.total===total)return;
      const items=total===1?[]:last.dragPage(pane,start,size);
      if(total>1&&!items.length)return;
      peek={start,size,total};
      send({kind:'dragList',pointer,time:performance.now(),list:{start,total,items}});
    }
    function dragKey(e){
      const space=e.code==='Space'||e.key===' ';
      const active=fileDrag&&capturedMouse===fileDrag[0];
      if(space&&spaceHeld){
        if(e.type==='keyup'){
          spaceHeld=false;peek=null;wheelDistance=0;
          if(active)send({kind:'dragList',pointer:capturedMouse,time:e.timeStamp});
        }
        return true;
      }
      // A move can still be in flight when Space is pressed.
      if(space&&e.type==='keydown'&&!e.repeat&&capturedMouse!==null&&
          (active||movedMouse&&last?.dragPage)){
        spaceHeld=true;showDragPage();return true;
      }
      if(!active)return false;
      if(e.key==='Control'||e.key==='Meta'){
        send({kind:'dragModifier',pointer:capturedMouse,ctrl:e.ctrlKey||e.metaKey,time:e.timeStamp});
        return false;
      }
      if(e.type!=='keydown')return false;
      if(e.key==='Escape'){
        send({kind:'cancel',pointer:capturedMouse,time:e.timeStamp});
        resetDrag();return true;
      }
      const turns={Home:-Infinity,End:Infinity,PageUp:-1,PageDown:1,ArrowUp:-1,ArrowDown:1,ArrowLeft:-1,ArrowRight:1};
      if(Object.hasOwn(turns,e.key)){
        if(spaceHeld)showDragPage(turns[e.key]);
        return true;
      }
      return ['Delete','Backspace','Enter','F2'].includes(e.key);
    }
    // A fresh video frame only updates a texture. Rebuilding the presentation,
    // file rows and document layout for every decoded frame causes input lag.
    function videoFrame(key){
      if(!shown||stopped||blocked||document.hidden||last?.video?.key!==key)return;
      videoDirty=true;
      schedule();
    }
    // On Android an ordinary task switch is not a lost surface. Keep the
    // last frame until the next render. Actual surface loss, pagehide and
    // mode changes still take the explicit teardown path.
    const paused=()=>adapter.retainOnPause&&enabled&&shown&&!stopped&&document.hidden;
    function schedule(){
      if(running||stopped||paused())return;
      const motion=shown&&!blocked&&!document.hidden&&(events.length||tick);
      // Don't pay a second vsync after a native frame completes mid-drag.
      // Keep at most one native submission in flight and one latest sample.
      const remaining=8-(performance.now()-lastMotion);
      const dragging=motion&&capturedMouse!==null&&events.at(-1)?.kind==='move';
      if(dragging&&remaining>0){
        if(!dragTimer)dragTimer=setTimeout(()=>{dragTimer=0;if(events.length)schedule()},Math.ceil(remaining));
        return;
      }
      if(listReady&&shown&&!blocked&&!document.hidden||motion && (remaining<=0||events.at(-1)?.kind==='up'||events.at(-1)?.kind==='cancel')){
        if(requested===-1)return;
        if(requested)cancelAnimationFrame(requested);
        requested=-1;
        queueMicrotask(()=>flush(performance.now()));
      }else if(!requested){
        const frame=requested=requestAnimationFrame(flush);
        // After an Android intent, the WebView underneath the native texture
        // can miss a vsync until the next touch. Rescue only this pending
        // frame. Input, a normal rAF or a stopped view always wins the race.
        if(adapter.frameTimeoutMs)frameTimeout=setTimeout(()=>{
          if(requested!==frame)return;
          cancelAnimationFrame(frame);
          void flush(performance.now());
        },adapter.frameTimeoutMs);
      }
    }
    function invalidate(){dirty=true;if(enabled||shown)schedule();}
    // A directory reply already contains the new rows. Submit after the
    // synchronous DOM commit, without waiting for the obscured WebView's rAF.
    let listReady=false;
    function presentList(){listReady=true;invalidate();}
    function send(event){
      if(!enabled||stopped)return;
      const prev=events.at(-1);
      if(event.kind==='move'&&prev?.kind==='move'&&event.pointer===prev.pointer)events[events.length-1]=event;
      else if(event.kind==='wheel'&&prev?.kind==='wheel'&&Math.abs(event.y-prev.y)<8&&Math.abs(event.x-prev.x)<8)prev.delta+=event.delta;
      else events.push(event);
      if(events.length>512)events=[{kind:'blur',time:performance.now()}];
      schedule();
    }
    async function hide(release=false){
      capturedMouse=null;spaceHeld=false;resetDrag();
      root.RHWorkspaceDocuments?.stopAnimation();
      videoDirty=false;
      input.hidden=true;
      if(!shown&&!needsHide&&!release)return;
      shown=false;needsHide=false;events=[];tick=false;pendingPages=false;
      adapter.suspend?.(scrolls);
      try{await invoke('workspace_hide',{session,release});}catch(e){reason=String(e);}
    }
    function stop(e){
      markStartup(false);
      stopped=true;
      reason=String(e?.message||e||'Native workspace unavailable');
      void hide(true);
      adapter.report?.(reason);
    }
    function setMode(next){
      if(next!=='native'&&next!=='web')throw Error('Expected native or web');
      try{if(guard)localStorage.removeItem(guard);localStorage.setItem(KEY,next)}catch{}
      recovered=false;
      stopped=false;enabled=next==='native';reason='';last=null;pages=[];dirty=true;events=[];
      if(!enabled)input.hidden=true;
      schedule();return state();
    }
    function pageFor(snapshot,i,start,end) {
      const pane=snapshot.model.panes[i];
      const rows=snapshot.rows(i,start,end);
      if(!Array.isArray(rows)||rows.length>end-start)throw Error('Invalid visible row page');
      const page={pane:i,epoch:pane.epoch,start,items:rows};pages[i]=page;return page;
    }
    function missing(view){
      const index=Number(view.id.split(':')[1]),page=pages[index],p=last?.model.panes[index];
      return p&&view.id.startsWith('files:')&&view.end>view.start&&
        (!page||page.epoch!==p.epoch||page.start>view.start||page.start+page.items.length<view.end);
    }
    function pump(){
      while(jobs<3&&queue.length&&images.length<6){
        const item=queue.shift();
        if(item.epoch!==pageEpoch||!last||!enabled||item.key.startsWith('photo:')&&!last.bitmaps?.has(item.key)){waiting.delete(item.key);continue}
        jobs++;
        Promise.resolve().then(()=>item.snapshot.image?.(item.key)).catch(()=>'').then(data=>{
          if(item.epoch===pageEpoch&&enabled&&shown&&(!item.key.startsWith('photo:')||last?.bitmaps?.has(item.key))){
            if(data==null&&item.key.startsWith('photo:')){invalidate();return;}
            // Negative acknowledgements also reach the native miss cache. A failed
            // image must not schedule an unbounded stream of new frames.
            images.push({key:item.key,data:typeof data==='string'&&data.length<3840000?data:''});
            schedule();
          }
        }).finally(()=>{jobs--;waiting.delete(item.key);pump()});
      }
    }
    async function flush(now) {
      if(dragTimer){clearTimeout(dragTimer);dragTimer=0;}
      if(frameTimeout){clearTimeout(frameTimeout);frameTimeout=0;}
      requested=0;if(running||stopped)return;running=true;lastMotion=performance.now();
      let snapshot,inspectRequest;
      try {
        if(paused())return;
        const blockedReason=!enabled?(recovered?'startup-recovery':'web'):document.hidden?'hidden':adapter.blocked();
        if(blockedReason||!innerWidth||!innerHeight){
          blocked=true;reason=blockedReason||'zero-size';
          dirty=false;events=[];
          if(shown||needsHide)await hide(!enabled||document.hidden);
          pending?.resolve([]);pending=null;
          return;
        }
        if(shown&&!blocked&&last&&!last.model.presentation&&!last.model.overlay&&adapter.deferFolder?.()){
          // No old row may receive input during the bounded hold. The adapter
          // invalidates when the listing arrives or its loading timer expires.
          dirty=false;events=[];tick=false;pendingPages=false;images=[];
          pending?.resolve([]);pending=null;
          return;
        }
        if(blocked){blocked=false;dirty=true;pages=[];last=null}
        // Deliver queued input against the frame the user actually saw. The
        // adapter rejects stale targets. Refresh on the following frame.
        // A second right press explicitly dismisses the Windows WebView menu
        // on pointerdown. Resolve that press on the newly exposed list. Other
        // inputs (including a left dismissal) still belong to the old layer.
        const retarget=last?.model.overlay?.kind==='web-menu'&&events.some(e=>e.kind==='down'&&e.button===2);
        const needsModel=!last||(dirty&&(!events.length||retarget));
        if(needsModel){dirty=false;listReady=false;}
        if(needsModel){
          snapshot=adapter.snapshot(scrolls);
          if(!snapshot.bitmaps)root.RHWorkspaceDocuments?.stopAnimation();
          const epochs=snapshot.model.panes.map(x=>x.epoch).join('/');
          if(epochs!==last?.epochs){pageEpoch++;images=[];queue.splice(0).forEach(i=>waiting.delete(i.key))}
          if(snapshot.bitmaps){
            images=images.filter(v=>!v.key.startsWith('photo:')||snapshot.bitmaps.has(v.key));
            for(let i=queue.length-1;i>=0;i--){
              const item=queue[i];
              if(item.key.startsWith('photo:')&&!snapshot.bitmaps.has(item.key)){
                waiting.delete(item.key);queue.splice(i,1);
              }else item.snapshot=snapshot;
            }
          }
          snapshot.epochs=epochs;
          last=snapshot;
        }else snapshot=last;
        const batch=[];
        if(needsModel||pendingPages){
          for(let i=0;i<snapshot.model.panes.length;i++){
            const p=snapshot.model.panes[i];if(!p||p.home||!p.count||p.columns?.length)continue;
            const old=pages[i],v=scrolls.find(v=>v.id==='files:'+i);
            const current=old?.epoch===p.epoch;
            if(!needsModel&&v&&!missing(v))continue;
            const first=current&&v?Math.max(0,Math.min(v.start-48,p.count-1)):0;
            const lastIndex=Math.min(p.count,first+4096,Math.max(first+160,current&&v?v.end+64:0));
            batch.push(pageFor(snapshot,i,first,lastIndex));
          }
          pendingPages=false;
        }
        const inputEvents=events.splice(0);
        adapter.motion?.advance(scrolls,inputEvents);
        if(tick){inputEvents.push({kind:'tick',time:now});tick=false}
        const animation=needsModel?snapshot.animation:null;
        const bitmaps=animation?[animation.frame]:[];let bytes=animation?.frame.data.length||0;
        if(needsModel||videoDirty){
          videoDirty=false;
          const video=snapshot.video?.read();
          if(video){bitmaps.push(video);bytes+=video.data.length;}
        }
        const byteBudget=snapshot.model.phone?4800000:9400000;
        // Bound first-frame uploads separately so animation and regular misses
        // still have room in the frame. Larger photos retain the tiled path.
        const submitted=[];
        if(needsModel&&snapshot.initial?.length){
          for(const item of snapshot.initial.sort((a,b)=>b.area-a.area)){
            if(submitted.length>=(snapshot.model.presentation?3:12)||bytes+item.data.length>1400000)break;
            bitmaps.push({key:item.key,data:item.data});bytes+=item.data.length;
            submitted.push(item.record);
          }
        }
        while(images.length&&bitmaps.length<16&&bytes+images[0].data.length<byteBudget){
          const entry=images.shift();bytes+=entry.data.length;bitmaps.push(entry);
        }
        inspectRequest=pending;pending=null;
        surface=surfaceSize(innerWidth,innerHeight,devicePixelRatio||1,root.visualViewport,adapter.screenKey?.());
        const frame={schema:SCHEMA,session,sequence:++sequence,...surface,
          model:needsModel?snapshot.model:undefined,selections:needsModel?snapshot.selections:undefined,
          events:inputEvents,pages:batch,images:bitmaps,inspect:inspection||!!inspectRequest};
        const begin=performance.now();
        needsHide=true;
        if(!shown)markStartup(true);
        const result=await invoke('workspace_frame',{frame});
        if(!shown)markStartup(false);
        for(const record of submitted)record.submitted=true;
        if(snapshot.prefetch?.size)for(const entry of bitmaps){
          if(entry.data)snapshot.prefetch.get(entry.key)?.();
        }
        animation?.ack();
        lastDuration=Math.round((performance.now()-begin)*10)/10;
        tabDragUs=result.tabDragUs;
        if(paused()){inspectRequest?.resolve([]);return;}
        if(!enabled||stopped||document.hidden||adapter.blocked()){
          inspectRequest?.resolve([]);blocked=true;
          await hide(!enabled||stopped||document.hidden);return
        }
        const presentation=snapshot.model.presentation;
        if(presentation&&!result.panels?.includes(presentation.kind))throw Error('The installed workspace host does not support document layers');
        // The native surface is click-through. Keep the existing accessible
        // control tree in charge of focus, IME, gesture capture and commands.
        const regions=snapshot.regions;
        const overlay=!!presentation?.overlay;
        const hidden=!!presentation&&!overlay;
        if(input.hidden!==hidden)input.hidden=hidden;
        // The browser routes only the covered part to the original controls.
        // Split siblings and the file list retain native gestures and selection.
        const holes=regions?.map(({x,y,w,h})=>[x+'px '+y+'px',(x+w)+'px '+y+'px',(x+w)+'px '+(y+h)+'px',x+'px '+(y+h)+'px',x+'px '+y+'px','0 0'].join(',')).join(',');
        if(previousHoles!==holes){
          input.style.clipPath=holes?'polygon(evenodd,0 0,100% 0,100% 100%,0 100%,0 0,'+holes+')':'';
          previousHoles=holes;
        }
        shown=true;
        if(snapshot.animated)dirty=true;
        reason='';frames=result.frame;backend=result.backend;revision=result.revision;scrolls=result.scrolls||[];
        panels=result.panels||[];
        if(result.hits)hits=result.hits;
        inspectRequest?.resolve(hits);
        if(input.style.cursor!==result.cursor)input.style.cursor=result.cursor;
        fileDrag=capturedMouse!==null&&result.fileDrag?.[0]===capturedMouse?result.fileDrag:null;
        if(shell&&fileDrag&&!shell.drag&&frame.sequence>shell.sequence){
          shell.drag=fileDrag;
          if(shell.outside)transfer(shell);
          else watchBoundary(shell);
        }
        if(!fileDrag)peek=null;
        else if(spaceHeld)showDragPage();
        pendingPages=scrolls.some(missing);
        const requestedImages=result.images||[];
        const warm=needsModel&&snapshot.prefetch?.size?snapshot.prefetch.keys():[];
        for(const key of [...requestedImages,...warm]){
          if(waiting.has(key)||queue.length>96||images.some(i=>i.key===key))continue;
          waiting.add(key);queue.push({key,snapshot,epoch:pageEpoch});
        }
        pump();
        tick=result.wantsTick;
        for(const action of result.actions||[]){
          try {
            if(snapshot.current(action)) {
              const result=snapshot.activate(action);
              if(result&&typeof result.then==='function')result.catch(e=>adapter.report?.(String(e))).finally(invalidate);
              invalidate();
            }else invalidate();
          }catch(error){adapter.report?.(String(error));invalidate();}
        }
        if(!presentation||overlay)adapter.present?.(scrolls);
        if(adapter.motion?.acknowledge(scrolls,inputEvents))tick=true;
      }catch(e){inspectRequest?.reject(e);pending?.reject(e);pending=null;stop(e);}
      finally{
        running=false;
        if(!stopped&&(dirty||videoDirty&&!blocked||images.length&&!blocked||events.length||tick||pendingPages||pending))schedule();
      }
    }
    function inspect(){
      if(!enabled||stopped)return Promise.resolve([]);
      if(pending)return pending.promise;
      const task={};task.promise=new Promise((resolve,reject)=>Object.assign(task,{resolve,reject}));pending=task;schedule();return task.promise;
    }
    function pointer(e){
      if(!shown)return;
      if(e.cancelable)e.preventDefault();
      e.stopPropagation();
      if(e.type==='pointerdown'){
        try{input.setPointerCapture(e.pointerId)}catch{}
        if(e.pointerType==='mouse'&&e.button===0){
          resetDrag();capturedMouse=e.pointerId;mouseStart=[e.clientX,e.clientY];
          if(e.isTrusted&&e.isPrimary&&last?.externalDrag)
            shell={press:e,origin:last,sequence,outside:false,drag:null};
        }
        input.focus({preventScroll:true});
      }
      if(shell&&e.type==='pointermove'&&e.pointerId===capturedMouse&&e.isTrusted){
        shell.outside=!!(e.buttons&1)&&(e.clientX<0||e.clientY<0||e.clientX>=innerWidth||e.clientY>=innerHeight);
        if(shell.outside&&shell.drag&&transfer(shell))return;
      }
      if(e.type==='pointermove'&&mouseStart&&e.pointerId===capturedMouse&&
         Math.hypot(e.clientX-mouseStart[0],e.clientY-mouseStart[1])>5)movedMouse=true;
      if((e.type==='pointerup'||e.type==='pointercancel')&&capturedMouse===e.pointerId){
        capturedMouse=null;resetDrag();
      }
      if(adapter.pointer?.(e,send))return;
      send({kind:e.type.slice(7),pointer:e.pointerId,button:e.button,x:e.clientX,y:e.clientY,time:e.timeStamp,
        touch:e.pointerType==='touch'||e.pointerType==='pen',ctrl:e.ctrlKey||e.metaKey,shift:e.shiftKey,alt:e.altKey});
    }
    for(const key of ['pointerdown','pointermove','pointerup','pointercancel','pointerleave'])listen(input,key,pointer,{passive:false});
    // WebView2 can retarget an out-of-client release to the document even
    // after setPointerCapture. Only continue the same primary mouse gesture.
    // Normal events on the input layer are already handled above.
    for(const type of ['pointermove','pointerup','pointercancel'])listen(root,type,e=>{
      if(!shown||capturedMouse!==e.pointerId||e.target===input||e.pointerType!=='mouse')return;
      if(type==='pointerup'&&e.button!==0)return;
      if(type==='pointermove'&&!(e.buttons&1)){
        capturedMouse=null;resetDrag();
        send({kind:'cancel',pointer:e.pointerId,time:e.timeStamp});
        return;
      }
      if(type!=='pointercancel'&&e.clientX>=0&&e.clientY>=0&&e.clientX<innerWidth&&e.clientY<innerHeight)return;
      pointer(e);
    },{capture:true,passive:false});
    listen(input,'lostpointercapture',e=>{
      if(capturedMouse!==e.pointerId)return;
      capturedMouse=null;resetDrag();
      adapter.pointer?.({type:'pointercancel',pointerId:e.pointerId,pointerType:'mouse'},send);
      send({kind:'cancel',pointer:e.pointerId,time:e.timeStamp});
    });
    for(const key of ['click','contextmenu','dblclick','auxclick'])listen(input,key,e=>{e.preventDefault();e.stopPropagation()});
    listen(input,'wheel',e=>{
      if(!shown)return;
      const multiplier=e.deltaMode===1?30:e.deltaMode===2?innerHeight:1;
      if(spaceHeld&&fileDrag){
        e.preventDefault();e.stopImmediatePropagation();
        wheelDistance+=e.deltaY*multiplier;
        if(Math.abs(wheelDistance)>=30){showDragPage(Math.sign(wheelDistance));wheelDistance=0}
        return;
      }
      if(e.ctrlKey)return;
      e.preventDefault();e.stopPropagation();
      send({kind:'wheel',x:e.clientX,y:e.clientY,time:e.timeStamp,delta:e.deltaY*multiplier});
    },{passive:false});
    listen(root,'keydown',e=>{
      if(e.ctrlKey&&e.shiftKey&&e.key==='F12'){e.preventDefault();e.stopImmediatePropagation();setMode(enabled?'web':'native');return}
      if(e.target?.closest?.('input.rename-input,.tab-rename-input'))return;
      if(!shown||input.hidden||e.defaultPrevented||e.isComposing||adapter.blocked())return;
      if(!dragKey(e)&&adapter.key?.(e,send)!==true)return;
      e.preventDefault();e.stopImmediatePropagation();
    },true);
    listen(root,'keyup',e=>{
      if(e.target?.closest?.('input.rename-input,.tab-rename-input'))return;
      if(dragKey(e)){e.preventDefault();e.stopImmediatePropagation()}
    },true);
    listen(root,'resize',invalidate);
    listen(root,'storage',e=>{if(e.key==='rhfiles.workspace.generation')invalidate();});
    listen(root,'blur',()=>{
      if(capturedMouse!==null)adapter.pointer?.({type:'pointercancel',pointerId:capturedMouse,pointerType:'mouse'},send);
      capturedMouse=null;spaceHeld=false;resetDrag();
      if(shown)send({kind:'blur',time:performance.now()});
    });
    listen(root,'pagehide',()=>{markStartup(false);stopped=true;void hide(true)});
    listen(root,'pageshow',e=>{if(e.persisted){stopped=false;invalidate()}});
    listen(document,'visibilitychange',()=>{
      // Hidden WebViews may suspend rAF before another flush can run.
      if(document.hidden)root.RHWorkspaceDocuments?.stopAnimation();
      if(paused()){
        capturedMouse=null;spaceHeld=false;resetDrag();
        adapter.suspend?.(scrolls);
        events=[{kind:'blur',time:performance.now()}];tick=false;
        pending?.resolve([]);pending=null;
      }
      invalidate();
    });
    listen(root,'rhfiles-workspace-lost',()=>{void hide(true).finally(()=>{stopped=false;blocked=true;invalidate()});});
    const publicAPI={invalidate,presentList,videoFrame,observe,inspect,state,setMode,send,input,
      active:()=>shown,enabled:()=>enabled&&!stopped,
      scroll:(id,delta)=>send({kind:'scroll',id,delta,time:performance.now()}),
      suspend:()=>{blocked=true;return hide(false)}};
    root.RHWorkspace=publicAPI;
    adapter.install?.(publicAPI);
    if(root.__TAURI_INTERNALS__?.invoke)schedule();else{stopped=true;reason='no-native-bridge';}
    return publicAPI;
  }
  function register(api) {
    const registry=root.RHFilesAPI;
    if(!registry?.register)return;
    const empty={type:'object',properties:{},additionalProperties:false};
    registry.register('workspace.state',api.state,{params:empty,risk:'read',description:'Current renderer, generation, viewports and fallback reason'});
    registry.register('workspace.controls',api.inspect,{params:empty,risk:'read',description:'Visible native action IDs and logical hit bounds'});
    registry.register('workspace.mode.set',p=>api.setMode(p.mode),{params:{...empty,properties:{mode:{type:'string',enum:['native','web']}},required:['mode']},risk:'ui',description:'Change file workspace renderer on this device'});
  }
  root.RHWorkspaceRuntime={create,surfaceSize,visible,icon,trim,palette,mode,register,glyph,glyphImage};
})(window);
