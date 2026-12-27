/* Only trusted same-origin app frames use this host. Books run in another origin
 * and process and never receive this bridge. Frames survive mode/size changes. */
const workbench=(()=>{
  const id=new URLSearchParams(location.search).get('pane');
  const parentHost=()=>window.parent!==window?window.parent.RHFilesWorkbench:null;
  let frames=[],active=0,mode='single',preference='auto',clipboard=null,revision=0,lock=null,hinge=null,insets={},capabilities;
  let host,divider,touch,touchEnabled,fullscreenFrame=null;
  let screen='default',orientation='portrait',screenMemory,screenSettings=null;
  const child=()=>!!parentHost();
  const primary=()=>!child()||id==='first';
  const send=(frame,name,detail)=>frame.contentWindow?.dispatchEvent(new frame.contentWindow.CustomEvent(name,{detail}));
  const broadcast=(name,detail)=>frames.forEach(frame=>{if(frame.dataset.ready==='true')send(frame,name,detail)});
  const indexOf=source=>frames.findIndex(frame=>frame.contentWindow===source);
  const peer=source=>{const index=indexOf(source);return index<0?null:frames[1-index]?.contentWindow?.rhfilesPane};
  const trusted=source=>{if(indexOf(source)<0)throw Error('无效窗格');};
  function setActive(index){active=index;try{localStorage.setItem('rhfiles.panes.active',String(index))}catch{}frames.forEach((frame,i)=>frame.classList.toggle('active-pane',i===active));}
  function getClipboard(){return clipboard?{...clipboard,paths:[...clipboard.paths],revision}:null;}
  function changedClipboard(value){clipboard=value?{mode:value.mode,paths:[...new Set(value.paths)]}:null;revision++;try{localStorage.setItem('rhfiles.panes.clipboard',JSON.stringify(clipboard))}catch{}broadcast('rhfiles-clipboard',getClipboard());}
  function detailFor(frame){
    const bounds=frame.getBoundingClientRect();let localHinge=null;
    if(hinge){const b=hinge.bounds,x1=b.left*innerWidth-bounds.left,x2=b.right*innerWidth-bounds.left,y1=b.top*innerHeight-bounds.top,y2=b.bottom*innerHeight-bounds.top;
      if(x2>0&&x1<bounds.width&&y2>0&&y1<bounds.height)localHinge={...hinge,bounds:{left:Math.max(0,x1)/bounds.width,right:Math.min(bounds.width,x2)/bounds.width,top:Math.max(0,y1)/bounds.height,bottom:Math.min(bounds.height,y2)/bounds.height}};
    }
    return {hinge:localHinge};
  }
  const layouts=[['auto','自动布局','layoutAuto'],['columns','左右分屏','layoutColumns'],['rows','上下分屏','layoutRows'],['single','单窗格','layoutSingle']];
  function saveScreens(){const next=screenMemory.serialize();if(next!==screenSettings)try{localStorage.setItem('rhfiles.panes.screens',next);screenSettings=next;}catch{}}
  function windowLayout(value){
    const next=paneLayout.validScreen(value?.screenKey)?value.screenKey:screen;
    const direction=paneLayout.validOrientation(value?.orientation)?value.orientation:orientation;
    if((next!==screen||direction!==orientation)&&document.getElementById('sheet-panel')?.classList.contains('pane-layout-sheet'))ui.closeSheet();
    screen=next;orientation=direction;preference=screenMemory.select(screen,orientation);saveScreens();
    hinge=value?.hinge||null;insets=value?.insets||{};
    if(host)layout();
  }
  function chooseLayout(value){
    if(!layouts.some(entry=>entry[0]===value))throw new RHFilesAutomationCore.ActionError('INVALID_PARAMS','Unknown pane layout');
    preference=value;screenMemory.set(screen,value,orientation);saveScreens();try{localStorage.setItem('rhfiles.panes',value)}catch{}layout();
  }
  function openLayout(keyboard=false){
    const openedScreen=screen,openedOrientation=orientation;
    if(!ui.openSheet('分屏布局',layouts.map(([value,label,icon])=>({label,icon,onSelect:()=>{
      if(openedScreen!==screen||openedOrientation!==orientation)return;
      chooseLayout(value);
    }})),`当前为${orientation==='landscape'?'横屏':'竖屏'}。内屏、外屏的横竖屏分别记住布局，折叠、展开或旋转时自动恢复；不会丢失已打开的位置。`))return;
    const panel=document.getElementById('sheet-panel');panel.classList.add('pane-layout-sheet');panel.classList.toggle('keyboard-navigation',keyboard);
    panel.querySelectorAll('.sheet-item').forEach((button,index)=>{
      button.dataset.layout=layouts[index][0];const selected=layouts[index][0]===preference;
      button.setAttribute('aria-pressed',String(selected));
      if(selected){const check=document.createElement('span');check.className='layout-check';check.innerHTML=ui.icon('check');button.append(check);}
    });
    ui.onClosed(()=>panel.classList.remove('pane-layout-sheet','keyboard-navigation'));
  }
  function setFullscreen(frame,enabled){
    const next=enabled&&frame?frame:null;
    if(!enabled&&frame&&fullscreenFrame&&fullscreenFrame!==frame)return;
    if(fullscreenFrame===next)return;
    fullscreenFrame=next;
    if(fullscreenFrame){const idx=frames.indexOf(fullscreenFrame);if(idx>=0)setActive(idx);}
    api.systemFullscreen(!!fullscreenFrame).catch(()=>{});
    if(host)layout();
  }
  function layout(){
    const left=(insets.left||0)*innerWidth,right=(insets.right||0)*innerWidth,top=(insets.top||0)*innerHeight,bottom=(insets.bottom||0)*innerHeight;
    Object.assign(host.style,{left:left+'px',right:right+'px',top:top+'px',bottom:bottom+'px'});
    const resolved=paneLayout.resolve(innerWidth-left-right,innerHeight-top-bottom,preference);mode=resolved.mode;host.dataset.mode=mode;
    const expanded=!!fullscreenFrame;
    host.classList.toggle('pane-fullscreen',expanded);
    frames.forEach((frame,index)=>{
      frame.classList.toggle('fullscreen-pane',expanded&&frame===fullscreenFrame);
      frame.hidden=expanded?frame!==fullscreenFrame:(mode==='single'&&index!==active);
    });
    divider.hidden=expanded||mode==='single';
    // Reuse the normal action sheet and keep it within Android's safe viewport.
    document.body.style.setProperty('--app-left',left+'px');
    document.body.style.setProperty('--app-top',top+'px');
    document.body.style.setProperty('--app-height',(innerHeight-top-bottom)+'px');
    document.body.style.setProperty('--app-right',right+'px');
    if(!expanded&&mode!=='single'&&frames.length===1)addFrame('second');
    // A separating physical hinge becomes the divider, not covered content.
    host.style.removeProperty('--first-size');host.style.setProperty('--divider-size','8px');
    if(!expanded&&hinge?.separating&&((mode==='columns'&&hinge.orientation==='vertical')||(mode==='rows'&&hinge.orientation==='horizontal'))){
      const vertical=mode==='columns',viewport=vertical?innerWidth:innerHeight,offset=vertical?left:top,length=viewport-offset-(vertical?right:bottom),b=hinge.bounds,start=(vertical?b.left:b.top)*viewport-offset,end=(vertical?b.right:b.bottom)*viewport-offset;
      if(start>= (vertical?480:420)&&length-end>=(vertical?480:420)){host.style.setProperty('--first-size',start+'px');host.style.setProperty('--divider-size',Math.max(8,end-start)+'px');}
    }
    frames.forEach(frame=>frame.contentDocument?.body?.classList.toggle('concurrent-panes',!expanded&&mode!=='single'));touch?.reset();
    const wantTouch=!expanded&&mode!=='single';
    if(capabilities.paneTouch&&touchEnabled!==wantTouch){touchEnabled=wantTouch;api.native('panes.touch',{enabled:touchEnabled}).catch(()=>{});}
    broadcast('rhfiles-panes-changed',{mode});requestAnimationFrame(()=>frames.forEach(frame=>{if(!frame.hidden&&frame.dataset.ready==='true')send(frame,'rhfiles-window-layout',detailFor(frame))}));
  }
  function addFrame(pane){
    const frame=document.createElement('iframe');frame.className='file-pane';frame.title=pane==='first'?'第一窗格':'第二窗格';frame.src='index.html?pane='+pane;frames.push(frame);host.append(frame);
    frame.onload=()=>{frame.dataset.ready='true';touch.attach(frame);RHFilesUI.listen(frame.contentWindow,'pointerdown',()=>setActive(frames.indexOf(frame)),true,"android.web.js.workbench.addFrame.612a4fa683f6");RHFilesUI.listen(frame.contentWindow,'focusin',()=>setActive(frames.indexOf(frame)),undefined,"android.web.js.workbench.addFrame.77b3f2c350ef");send(frame,'rhfiles-clipboard',getClipboard());send(frame,'rhfiles-pane-task',lock?.label||null);layout();};
    return frame;
  }
  async function boot(){
    if(child()||!api.dualPaneAvailable())return false;
    capabilities=await api.native('capabilities');
    if(capabilities.restoreNavigation)try{const pending=JSON.parse(localStorage.getItem('rhfiles.panes.clipboard')||'null');if(['copy','cut'].includes(pending?.mode)&&Array.isArray(pending.paths)&&pending.paths.length<=1000&&pending.paths.every(path=>typeof path==='string'))clipboard=pending;active=localStorage.getItem('rhfiles.panes.active')==='1'?1:0;}catch{}
    document.body.classList.add('workbench-host');
    document.documentElement.dataset.theme=localStorage.getItem('rhfiles.theme')==='dark'?'dark':'light';
    window.addEventListener('storage',event=>{if(event.key==='rhfiles.theme')document.documentElement.dataset.theme=event.newValue==='dark'?'dark':'light';});
    let legacy='auto';try{legacy=localStorage.getItem('rhfiles.panes')||'auto';screenSettings=localStorage.getItem('rhfiles.panes.screens');}catch{}
    screenMemory=paneLayout.screenMemory(screenSettings,legacy);
    // Read the native full-display identity BEFORE migrating the global choice.
    // WebView resize/IME/insets are layout changes, not different screens.
    let windowEvents=0;
    window.addEventListener('rhfiles-window-layout',event=>{windowEvents++;windowLayout(event.detail);});
    const beforeWindowRead=windowEvents;
    const initialWindow=await api.native('window.layout').catch(()=>({}));
    if(beforeWindowRead===windowEvents)windowLayout(initialWindow);
    host=document.createElement('main');host.id='workbench';document.body.append(host);
    touch=paneTouch.bind({frames:()=>frames,native:!!capabilities.paneTouch,enabled:()=>!fullscreenFrame&&mode!=='single'&&!ui.isSheetOpen(),onInteract:frame=>setActive(frames.indexOf(frame)),onScroll:()=>broadcast('rhfiles-pan-scroll')});
    divider=document.createElement('div');divider.className='pane-divider';host.append(divider);
    const toggle=document.createElement('button');toggle.type='button';toggle.className='pane-layout-toggle';toggle.setAttribute('aria-label','分屏布局');toggle.setAttribute('aria-haspopup','dialog');toggle.title='分屏布局';divider.append(toggle);
    RHFilesUI.assign(toggle,"click",event=>openLayout(event.detail===0),"android.web.js.workbench.boot.e1c1dc1b0c50");ui.bindScrim();
    RHFilesUI.listen(document,'pointerdown',()=>document.getElementById('sheet-panel').classList.remove('keyboard-navigation'),true,"android.web.js.workbench.boot.7fda541cbd6d");
    RHFilesUI.listen(document,'keydown',event=>{
      if(!ui.isSheetOpen())return;
      if(event.key==='Escape'){event.preventDefault();ui.closeSheet();}
      if(event.key==='Tab'){
        const panel=document.getElementById('sheet-panel'),buttons=[...panel.querySelectorAll('button:not(:disabled)')];panel.classList.add('keyboard-navigation');
        const index=buttons.indexOf(document.activeElement);
        if(buttons.length&&(index<0||event.shiftKey&&index===0||!event.shiftKey&&index===buttons.length-1)){event.preventDefault();buttons[event.shiftKey?buttons.length-1:0].focus();}
      }
    },undefined,"android.web.js.workbench.boot.ea5a60ea371d");
    window.RHFilesWorkbench={
      touch(sample){if(!window.RHWorkspace?.active())touch.relay(sample);},
      call(source,kind,command,args){trusted(source);return kind==='native'?api.native(command,args):kind==='asset'?api.assetUrl(command):api.raw(command,args);},
      capabilities(source){trusted(source);return {...capabilities,nativeBack:true};},
      select(source){trusted(source);setActive(indexOf(source));},
      openLayout(source){trusted(source);setActive(indexOf(source));openLayout(!!source.document.activeElement?.matches(':focus-visible'));},
      dual(source){trusted(source);return mode!=='single'&&frames.length===2;},
      other(source){trusted(source);return mode!=='single'?peer(source)?.snapshot():null;},
      clipboard(source,value,expected){trusted(source);if(expected!==undefined&&expected!==revision)return false;changedClipboard(value);return true;},
      currentClipboard(source){trusted(source);return getClipboard();},
      acquire(source,label){trusted(source);if(lock)return false;lock={source,label};broadcast('rhfiles-pane-task',label);return true;},
      release(source){trusted(source);if(lock?.source===source){lock=null;broadcast('rhfiles-pane-task',null);broadcast('rhfiles-files-changed');}},
      refreshOther(source){trusted(source);const other=peer(source);other?.refresh();},
      notifyJobs(source){trusted(source);broadcast('rhfiles-jobs-changed',null);},
      windowLayout(source){trusted(source);return detailFor(frames[indexOf(source)]);},
      fullscreen(source,enabled){trusted(source);setFullscreen(frames[indexOf(source)],!!enabled);},
    };
    addFrame('first');if(active===1)addFrame('second');layout();setActive(active);
    androidAutomation.host({frames:()=>frames,active:()=>active,layout:()=>({mode,preference,screen,orientation}),setLayout:chooseLayout});
    window.rhfilesHandleBack=()=>{if(ui.isSheetOpen()){ui.closeSheet();return true;}if(window.RHMobileWorkspace?.back())return true;return frames[active]?.contentWindow?.rhfilesHandleBack?.()??true;};
    window.RHMobileWorkspace?.host({frames:()=>frames,screenKey:()=>screen,active:()=>active,mode:()=>mode,setActive,openLayout});
    window.addEventListener('resize',layout);
    window.addEventListener('rhfiles-incoming',()=>broadcast('rhfiles-incoming'));
    window.addEventListener('rhfiles-storage-changed',()=>broadcast('rhfiles-storage-changed'));
      window.addEventListener('rhfiles-locations-changed',()=>broadcast('rhfiles-locations-changed'));
    window.addEventListener('rhfiles-sync-changed',()=>broadcast('rhfiles-sync-changed'));
    return true;
  }
  return {boot,child,primary,id,parentHost};
})();
