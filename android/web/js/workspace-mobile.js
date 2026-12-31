/* The top-level Android activity owns one surface. Each live pane keeps its
 * independent route, selection, provider session, clipboard and scroll state. */
(function(root){
  'use strict';
  const {visible,trim,icon,palette,glyph}=RHWorkspaceRuntime;
  const $=id=>document.getElementById(id);
  const text=node=>trim(node?.textContent);
  const parent=()=>root.parent!==root?root.parent:root;
  const api=()=>parent().RHWorkspace;
  const invalidate=()=>api()?.invalidate();
  const getIcon=node=>node?.querySelector('[data-icon]')?.dataset.icon||node?.dataset.icon||'';
  function back(){
    const current=root.RHWorkspace?.state();
    if(!current?.active)return false;
    const permanent=Array.from(document.querySelectorAll('#workbench iframe')).filter(f=>visible(f)&&f.contentDocument?.body?.classList.contains('wide-layout')).length||
      Number(document.body.classList.contains('wide-layout'));
    if(current.panels.filter(p=>p==='drawer').length<=permanent)return false;
    root.RHWorkspace.send({kind:'key',key:'Escape',time:performance.now()});
    return true;
  }
  function modal(doc){
    const sheet=doc.getElementById('sheet');
    if(!sheet||sheet.hidden)return null;
    const panel=doc.getElementById('sheet-panel');
    if(!panel.querySelector('button.sheet-item')||Array.from(panel.children).some(n=>!n.matches('.sheet-title,.sheet-item,.sheet-note')))return {web:true};
    return {doc,panel};
  }
  function menu(sheet,bind){
    if(!sheet||sheet.web)return null;
    const {doc,panel}=sheet;
    const items=Array.from(panel.querySelectorAll('.sheet-item')).map((btn,i)=>({
      title:text(btn),id:bind('choice:'+i,btn),icon:doc.defaultView.RHWorkspaceRuntime.glyph(btn,getIcon(btn)||'more'),color:btn.matches('.danger')?'danger':'',
      selected:btn.getAttribute('aria-pressed')==='true',disabled:btn.disabled
    }));
    const note=text(panel.querySelector('.sheet-note'));
    if(note)items.push({title:note,disabled:true,group:true});
    bind('dismiss',()=>doc.defaultView.RHMobileWorkspace.closeSheet());
    return {title:text(panel.querySelector('.sheet-title')),kind:'sheet',items};
  }
  function pane(app){
    const {state}=app;
    let entries=[],saved=null,scene=0,route=null,display=null,restore,swiped=-1;
    const instance=crypto.getRandomValues(new Uint32Array(1))[0];
    const currentRoute=()=>state.route;
    // A file-list model is only needed for directory-shaped tools.
    const formKey=()=>state.route.screen==='tool'&&['tasks','settings','apps','trash','remote','providers','usage','server','nearby'].includes(state.route.tool)&&visible($('tool-page'))?state.route.tool:'';
    const toolKey=()=>state.route.screen==='tool'&&state.route.tool==='history'?'history':'';
    function list(value,requested,position){
      entries=value;scene++;swiped=-1;
      const same=display===state.view && route===currentRoute();
      display=state.view;route=currentRoute();
      if(position&&position.path){
        const at=value.findIndex(v=>v.path===position.path);
        if(at>=0)restore={reveal:at};
      }else if(same&&saved!=null)restore={resetScroll:saved};
      else restore={resetScroll:typeof requested==='number'?requested:0};
      if(!same&&api()?.presentList)api().presentList();
      else invalidate();
    }
    function blocked(){
      if(!app.ready()||!state.permissions)return 'storage';
      if(!toolKey()&&!['home','folder','favorites','library'].includes(state.route.screen))return state.route.tool||state.route.screen;
      if(state.navigationError)return 'navigation';
      if(state.task||visible($('task-bar'))||visible($('progress-panel')))return 'transfers';
      if(document.activeElement?.matches('input,textarea,[contenteditable=true]')&&visible(document.activeElement))return 'editor';
      if(!state.busy&&state.route.screen!=='home'&&!toolKey()&&$('filelist').hidden)return 'placeholder';
      if(visible($('drawer'))&&!document.body.classList.contains('wide-layout'))return 'drawer';
      return '';
    }
    function snapshot(i,bounds,bind,labels){
      const activeRoute=state.route,home=activeRoute.screen==='home';
      const listing=route===activeRoute&&!home?entries:[];
      const selected=[],commands=[],transfer=[],drawer=[],crumbs=[],cards=[];
      const stamp=scene;
      const key=toolKey();
      const epoch='m-'+instance+'-'+i+'-'+stamp+'-'+activeRoute.screen+'-'+key+'-'+state.view;
      const current=()=>scene===stamp&&state.route===activeRoute&&key===toolKey();
      const attach=(label,el)=>bind('phone:'+i+':'+label,el);
      // The native surface covers the DOM task button. Forward its display
      // fields and click target, never the backend job or its source paths.
      const chip=$('native-task-chip');
      let task=null;
      if(visible(chip)){
        const bar=chip.querySelector('progress');
        task={id:attach('native-task-chip',chip),title:text(chip.querySelector('.native-task-title')),
          sub:text(chip.querySelector('.native-task-meta')),aux:text(chip.querySelector('.native-task-queue')),
          progress:bar?.hasAttribute('value')?bar.position:null};
      }
      for(const key of ['sel-close','sel-all','btn-search','btn-up','btn-overflow','btn-home','drawer-more'])attach(key,$(key));
      attach('paste',$('btn-paste'));attach('cancel-paste',$('btn-cancel-paste'));
      attach('path',()=>app.promptDeviceWindowsPath());
      const command=(id,btn)=>({id:attach(id,btn),title:text(btn),icon:glyph(btn,getIcon(btn)||'more'),color:btn.classList.contains('danger')?'danger':'',disabled:!!btn.disabled});
      let tool=null;
      if(key){
        const items=[];
        tool={kind:key,items};
        for(const node of $('tool-extra').querySelectorAll('.history-heading button,.visit-history-row,p')){
          if(!visible(node))continue;
          if(node.matches('button'))items.push(command('history-clear',node));
          else if(node.matches('p'))items.push({title:text(node),disabled:true});
          else{
            const btn=node.querySelector('.visit-history-open');
            items.push({id:attach('history-'+items.length,btn),title:text(node.querySelector('strong')),icon:getIcon(btn)||'folder',
              sub:[text(node.querySelector('time')),text(node.querySelector('small'))].join('   '),
              aux:attach('remove-history-'+items.length,node.querySelector('.icon-btn'))});
          }
        }
      }
      for(const bar of ['browse-actions','selection-bar','pane-transfer-actions']){
        if(!visible($(bar)))continue;
        for(const el of $(bar).querySelectorAll('button')){
          if(!visible(el))continue;
          (bar==='pane-transfer-actions'?transfer:commands).push(command(el.id||el.dataset.action,el));
        }
      }
      if(visible($('pathbar')))for(const node of $('crumbs').querySelectorAll('button')){
        crumbs.push({id:attach('crumb-'+crumbs.length,node),title:text(node)});
      }
      const item=(name,node,icon,more)=>({id:attach(name,node),title:text(node.querySelector('span')||node)||text(node),
        icon:glyph(node,icon),sub:text(node.querySelector('small')),disabled:!!node.disabled,aux:more?attach(name+'-more',more):''});
      drawer.push(item('nav-home',$('nav-home'),'home'),item('nav-rhvideo',$('nav-rhvideo'),'video'));
      drawer.push({title:'存储位置',group:true,aux:attach('discover',$('drawer-refresh-devices'))});
      for(const [n,el] of Array.from($('roots').querySelectorAll('button')).entries()){
        const location=state.roots[n];drawer.push(item('root-'+n,el,location?.network?'devices':n?'drive':'storage'));
      }
      drawer.push({title:'快捷访问',group:true});
      for(const el of $('nav-favorites').querySelectorAll('.favorite-location')){
        drawer.push(item('fav-'+drawer.length,el.querySelector('button'),'starFill',el.querySelector('.favorite-more')));
      }
      const empty=$('nav-favorites').querySelector('p');
      if(empty)drawer.push({title:text(empty),disabled:true});
      for(const name of ['settings','history','scan'])drawer.push(item('nav-'+name,$('nav-'+name),name==='history'?'recent':name));
      if(home){
        for(const el of $('home').querySelectorAll('button')){
          if(!visible(el))continue;
          const id=el.dataset.tile||'event-'+cards.length;
          const meter=el.querySelector('.bento-meter-fill');
          const index=el.classList.contains('index-update');
          const aux=index?'index':el.classList.contains('bento-span-3')?'hero':el.classList.contains('bento-span-2')?'wide':el.classList.contains('bento-category')?'category':'';
          const title=index?text($('home').querySelector('.index-caption')):text(el.querySelector('strong'))||text(el);
          cards.push({id:attach('tile-'+id,el),title,aux,disabled:el.disabled,
            sub:index?text($('home').querySelector('.index-description')):text(el.querySelector('small')),
            progress:meter?parseFloat(meter.style.width)/100:null,color:el.querySelector('.tile-icon')?.style.getPropertyValue('--tile-color')||'accent',
            selected:el.classList.contains('bento-connect'),
            icon:glyph(el.querySelector('.tile-icon')||el,id.startsWith('storage-')?'storage':({downloads:'download',favorites:'starFill',usage:'chart',document:'document',recent:'recent',server:'server',remote:'network',providers:'cloud',apps:'grid',rhvideo:'video'})[id]||(index?'refresh':id))});
        }
      }
      if(state.selected.size)listing.forEach((entry,j)=>{if(state.selected.has(entry.path))selected.push(j);});
      const copy=visible($('paste-bar'));
      // The host positions split frames around the hinge and Android insets.
      // Measure padding inside this document only, including WebView safe-area.
      const content=$('app'),style=getComputedStyle(content),box=content.getBoundingClientRect();
      const header=visible($('selection-head'))?$('selection-head'):document.querySelector('.topbar');
      const top=header.getBoundingClientRect().top;
      const left=box.left+parseFloat(style.paddingLeft),right=box.right-parseFloat(style.paddingRight);
      const viewport={x:bounds.x+left,y:bounds.y+top,w:Math.max(0,right-left),
        h:Math.max(0,box.bottom-parseFloat(style.paddingBottom)-top)};
      const rail=document.body.classList.contains('wide-layout')?$('drawer').getBoundingClientRect().width:0;
      if(rail)labels['rail-'+i]='1';
      labels['brand-'+i]=glyph(document.querySelector('.drawer-brand > span'),'folder');
      for(const id of ['btn-menu','btn-search','btn-overflow','btn-up','btn-home','sel-close']){
        const el=$(id);
        if(visible(el))labels['phone-'+i+'-'+id]=glyph(el,getIcon(el)||'more');
      }
      const model={epoch,home,tool,layout:state.view,viewport,title:text($('title')),path:text($('title')),crumbs,cards,drawer,commands,transfer,
        selected:selected.length,count:listing.length,busy:!!state.busy,empty:text($('filelist').querySelector('.placeholder'))||'没有文件',
        status:visible($('list-status'))?text($('list-status')):'',paste:copy?text($('paste-label')):'',
        pasteTarget:copy?text($('paste-destination')):'',pasteDisabled:$('btn-paste').disabled,
        address:visible($('device-path-bar')),swiped:swiped>=0?swiped:null,...(!home?restore:null)};
      restore=null;
      function media(entry){
        if(entry.libraryAlbum)return entry.cover;
        if(['image','video'].includes(entry.kind)&&!entry.isDir)return entry;
        if(entry.isDir&&!entry.isRecycleEntry&&activeRoute.screen==='folder'&&!app.entryVolumeSpace(entry))return entry;
        return null;
      }
      // Native type icons are final unless a real image becomes available.
      // Keep the request map local to this listing. Never expose file paths
      // to the renderer or substitute a second placeholder for a cache miss.
      const thumbTargets=new Map();
      const coverEpoch=Math.floor(Date.now()/60000);
      function thumbnail(entry,index){
        let target=media(entry);
        if(!target)return '';
        if(target.isDir)target={...target,coverShowHidden:state.hidden,coverEpoch};
        const id=app.thumbnails.textureKey(target)||'m:'+epoch+':'+index+':'+coverEpoch;
        thumbTargets.set(id,target);
        return id;
      }
      function row(entry,index,initial){
        const volume=app.entryVolumeSpace(entry);
        const name=activeRoute.screen==='favorites'?app.favoriteLabel(entry):volume?.title||entry.name;
        if(volume){
          const size=volume.total==null?'':fmt.size(volume.free),kind=size?fmt.size(volume.total):'';
          return {index,name,icon:'drive',folder:true,size,kind,detail:size?'可用 '+size+' / 共 '+kind:volume.summary,
            badge:size?String(100*volume.used/volume.total):'',selected:state.selected.has(entry.path),
            cut:state.clipboard?.mode==='cut'&&state.clipboard.paths.includes(entry.path)};
        }
        const detail=(entry.libraryAlbum?entry.count+' 项 · '+app.pathLabel(entry.path):entry.isRecycleEntry?'远程回收站':
          (entry.isDir?'文件夹':fmt.size(entry.size))+(entry.modifiedMs?' · '+fmt.date(entry.modifiedMs).split(' ')[0]:''));
        const type=entry.isRecycleEntry?'trash':icon(entry.name,entry.isDir);
        const kind=type==='file'&&['image','video','audio','archive','code','apk'].includes(entry.kind)?entry.kind:type;
        const color=({audio:'#268d88',archive:'#ad8255',storage:'#7b8795',trash:'#7b8795'})[kind]||'file';
        const thumb=thumbnail(entry,index);
        if(thumb&&initial&&initial.length<12&&index<12){
          const item=app.thumbnails.stage(thumbTargets.get(thumb),thumb);
          if(item)initial.push(item);
        }
        return {index,name:String(name||''),folder:kind==='folder',icon:kind,color,detail,
          thumb,selected:state.selected.has(entry.path),hidden:!!entry.hidden,
          cut:state.clipboard?.mode==='cut'&&state.clipboard.paths.includes(entry.path)};
      }
      function image(key){
        const target=thumbTargets.get(key);
        if(!target||!current())return '';
        return app.thumbnails.load(target,current,key).catch(()=>'');
      }
      function action(a){
        if(!current())return;
        const [name,,id]=a.id.split(':'),index=Number(id),entry=listing[index];
        if(name==='delete'&&entry&&index===swiped){swiped=-1;return app.remove([entry.path]);}
        if(swiped>=0){swiped=-1;return;}
        if(name==='blank'&&state.selected.size)return app.clearSelection();
        if(!entry)return;
        if(name==='rowmenu'||a.kind==='context')return app.entryMenu(entry);
        if(name!=='file')return;
        if(a.kind==='swipe'){
          if(!state.selected.size&&!entry.libraryAlbum&&!entry.isRecycleEntry)swiped=index;
          return;
        }
        if(a.kind==='hold')return app.startSelection(entry);
        if(state.selected.size)return app.toggleSelection(entry.path);
        if(a.kind==='click'||a.kind==='open')return app.activate(entry);
      }
      const targets=[...state.selected];
      const sameSelection=()=>targets.length===state.selected.size&&targets.every(path=>state.selected.has(path));
      return {model,rail,selected,task,action,image,ownsImage:id=>thumbTargets.has(id),current,sameSelection,rows:(start,end,initial)=>listing.slice(start,end).map((v,n)=>row(v,start+n,initial)),save(offset){if(current())saved=offset;}};
    }
    function ready(){
      app.renderDrawer();
      const toggle=$('btn-workspace');
      if(toggle&&!toggle.dataset.bound){
        toggle.dataset.bound='yes';
        const update=()=>{
          const renderer=api();
          const label=renderer?.enabled()?'原生':renderer?.state().reason==='startup-recovery'?'兼容（上次启动中断）':'兼容';
          const title='文件界面：'+label;
          if(toggle.textContent!==title)toggle.textContent=title;
        };
        RHFilesUI.listen(toggle,'click',()=>{const renderer=api();if(renderer)renderer.setMode(renderer.enabled()?'web':'native');update();},undefined,'workspace.mobile.toggle');
        new MutationObserver(update).observe($('tool-settings'),{attributes:true,attributeFilter:['hidden']});
        update();
      }
      if(root!==parent()){
        api()?.observe(document.body);
        root.RHWorkspaceDocuments?.observe(document,invalidate,()=>formKey()||visible($('sheet'))||visible($('task-bar'))||visible($('media-waterfall-overlay')));
      }
      invalidate();
    }
    root.rhfilesWorkspacePane={snapshot,formKey,blocked,list,ready,holdingFolder:app.holdingFolder,deferFolder:app.deferFolder,nativeActive:()=>!!api()?.active(),offset(){return api()?.active()&&route===state.route?saved:null;},restoreScroll(){if(saved!=null&&route===state.route)$('filelist').scrollTop=saved;}};
    if(!workbench.child())host({frames:()=>[],mode:()=> 'single',active:()=>0,setActive:()=>{}});
  }
  // Estimate velocity from the last part of the actual gesture, before the
  // frame transport coalesces moves. Integrate by elapsed time, never by frame
  // count. Only file lists participate. The host owns direct dragging.
  function fileMotion(){
    const fingers=new Map(),flights=new Map();
    const clear=()=>{fingers.clear();flights.clear();};
    // Android OverScroller distance law in logical px/ms. A power ease-out
    // with this duration starts exactly at the release velocity and reaches
    // rest without a cutoff. Use slightly less friction than stock Android.
    const power=Math.log(.78)/Math.log(.9);
    const drag=.011*9.80665*39.37*160*.84;
    function trajectory(v){
      if(!Number.isFinite(v)||Math.abs(v)<.16)return {speed:0,distance:0,duration:1};
      const speed=Math.max(-8,Math.min(8,v));
      const range=drag*Math.pow(350*Math.abs(speed)/drag,power/(power-1));
      const duration=Math.min(1800,power*range/Math.abs(speed));
      return {speed,duration,distance:speed*duration/power};
    }
    const remaining=(f,time)=>f.start==null?1:Math.max(0,1-Math.max(0,time-f.start)/f.duration);
    function sample(f,y,t){
      const a=f.samples,last=a.at(-1);
      if(t<=last.t)return;
      if(Math.abs(last.y-y)>.5)f.changed=t;
      a.push({y,t});
      while(a.length>2&&a[1].t<t-100)a.shift();
    }
    function velocity(f,t){
      const a=f.samples;
      // A stationary UP can arrive one or more display frames after the
      // final move. Keep the last moving sample, but reject a deliberate hold.
      if(t-f.changed>=75)return 0;
      let n=a.length;
      while(n>2&&a[n-1].t>f.changed)n--;
      const duration=a[n-1].t-a[0].t;
      if(duration<8||duration>175)return 0;
      // Fit the slope across the sample window so a tiny last delta or
      // batched pointermove doesn't erase a fast flick.
      let x=0,y=0,xx=0,xy=0;
      for(let i=0;i<n;i++){
        const dt=a[i].t-a[0].t;
        x+=dt;y+=a[i].y;xx+=dt*dt;xy+=dt*a[i].y;
      }
      const v=(x*y-n*xy)/(n*xx-x*x);
      const same=v*f.carry>0;
      const rapid=t-f.down<=270&&Math.abs(v)>=.8;
      return same&&rapid?v+Math.sign(v)*Math.min(Math.abs(v)*.65,Math.abs(f.carry)*.7):v;
    }

    function pointer(e,panes){
      if(e.pointerType!=='touch')return;
      const id=e.pointerId,t=e.timeStamp,x=e.clientX,y=e.clientY;
      if(e.type==='pointerdown'){
        fingers.delete(id);
        const {scrolls,panels}=api().state();
        if(panels.includes('overlay')||panels.includes('drawer'))return clear();
        const view=scrolls.find(v=>v.id.startsWith('files:')&&v.max>0&&
          x>=v.rect.x&&x<v.rect.x+v.rect.w&&y>=v.rect.y&&y<v.rect.y+v.rect.h);
        if(!view)return;
        const previous=flights.get(view.id);
        const carry=previous?.pane.current()?previous.speed*remaining(previous,t)**(power-1):0;
        flights.delete(view.id);
        const b=view.thumb;
        if(b&&x>=b.x-22&&y>=b.y-5&&y<=b.y+b.h+5)return;
        const pane=panes[Number(view.id.slice(6))];
        if(!pane?.current())return;
        fingers.set(id,{id:view.id,pane,initial:view.offset,x,y,down:t,carry,samples:[{y,t}],changed:t});
        return;
      }
      const f=fingers.get(id);
      if(!f||e.type==='pointerleave')return;
      if(e.type==='pointercancel'){fingers.delete(id);return;}
      if(e.type==='pointermove'){
        for(const point of e.getCoalescedEvents?.()||[])sample(f,point.clientY,point.timeStamp);
      }
      sample(f,y,t);
      if(e.type!=='pointerup')return;
      fingers.delete(id);
      if(!f.pane.current())return;
      if(Math.abs(f.carry)>.16&&Math.hypot(x-f.x,y-f.y)<9)return 'brake';
      if(Math.abs(y-f.y)<10||Math.abs(x-f.x)>=Math.abs(y-f.y))return;
      flights.set(f.id,{pane:f.pane,initial:f.initial,...trajectory(velocity(f,t)),pointer:id,released:t,start:null});
    }
    function acknowledge(scrolls,events){
      for(const [id,f] of flights){
        if(f.start!==null)continue;
        if(!events.some(e=>e.kind==='up'&&e.pointer===f.pointer&&e.time===f.released))continue;
        const v=scrolls.find(s=>s.id===id);
        if(!v||Math.abs(v.offset-f.initial)<3||!f.pane.current()){flights.delete(id);continue;}
        f.start=performance.now();
        f.origin=v.offset;
      }
      return flights.size>0;
    }
    function advance(scrolls,events){
      if(events.some(e=>['blur','wheel','scroll','key'].includes(e.kind)))return clear();
      const time=performance.now();
      for(const [id,f] of flights){
        if(f.start===null){if(time-f.released>500)flights.delete(id);continue;}
        const v=scrolls.find(s=>s.id===id);
        if(!f.pane.current()||!v||v.rect.w<=0){flights.delete(id);continue;}
        const left=remaining(f,time);
        const delta=Math.min(v.max,Math.max(0,f.origin+f.distance*(1-left**power)));
        // A scroll command replaces the shell's short fallback fling. Both
        // animations must never run at the same time on the same pane.
        events.push({kind:'scroll',id,delta,time});
        if(delta<=0||delta>=v.max||left===0||!f.speed)flights.delete(id);
      }
    }
    return {pointer,acknowledge,advance,clear};
  }
  // Android 0.1.79/80: the host settles from the last move rather than
  // pointerup. Preserve the final sample even on a one-frame flick. Only
  // claim horizontal home/drawer gestures, never a file or scrollbar drag.
  function drawerMotion(){
    const fingers=new Map();
    function pointer(e,panes,send){
      if(e.pointerType!=='touch'||e.type==='pointerleave')return false;
      const id=e.pointerId,x=e.clientX,y=e.clientY,time=e.timeStamp;
      if(e.type==='pointerdown'){
        fingers.delete(id);
        const {panels,scrolls}=api().state();
        if(panels.includes('overlay'))return false;
        for(const [i,p] of panes.entries()){
          const v=p.model.viewport;
          if(p.rail||x<v.x||x>=v.x+v.w||y<v.y||y>=v.y+v.h)continue;
          const drawer=scrolls.find(s=>s.id==='drawer:'+i);
          if(!drawer&&!p.model.home)break;
          const thumb=(drawer||scrolls.find(s=>s.id==='home:'+i))?.thumb;
          if(thumb&&x>=thumb.x-22&&x<thumb.x+thumb.w&&y>=thumb.y-5&&y<=thumb.y+thumb.h+5)break;
          fingers.set(id,{p,x,y,lastX:x,lastTime:time,velocity:0,closing:!!drawer,
            width:Math.min(v.w*.84,320),hostWidth:Math.min(v.w*.84,335)});
          break;
        }
        return false;
      }
      const f=fingers.get(id);
      if(!f)return false;
      const up=e.type==='pointerup';
      if(up||e.type==='pointercancel')fingers.delete(id);
      if(!f.p.current())return false;
      if(e.type==='pointercancel'){
        // The host rounds its last offset on cancellation. Restore the
        // initial position before handing it the system cancel event.
        if(f.horizontal)send({kind:'move',pointer:id,touch:true,x:f.x,y:f.y,time});
        return false;
      }
      const dx=x-f.x,dy=y-f.y;
      if(!f.horizontal){
        if(Math.hypot(dx,dy)<=9)return !up;
        if(Math.abs(dx)<=Math.abs(dy)*1.2||(f.closing?dx>0:dx<0)){
          fingers.delete(id);
          return false;
        }
        f.horizontal=true;
      }
      const dt=time-f.lastTime;
      if(dt>0&&Math.abs(x-f.lastX)>=3){
        f.velocity=(x-f.lastX)/dt;f.lastX=x;f.lastTime=time;
      }
      const direction=f.closing?-1:1;
      let distance=Math.max(0,direction*dx/f.width);
      if(up){
        const open=ui.drawerRelease(f.closing,dx,f.width,time-f.lastTime<100?f.velocity:0);
        // Map the decision across the legacy host's 20% settle threshold.
        distance=open!==f.closing?Math.max(distance,.21):Math.min(distance,.16);
      }
      const point={pointer:id,touch:true,x:f.x+direction*(up?Math.max(10,f.hostWidth*distance):f.hostWidth*distance),y:f.y,time};
      send({...point,kind:'move'});
      if(up)send({...point,kind:'up'});
      return true;
    }
    return {pointer,clear:()=>fingers.clear()};
  }
  function host(controller){
    const motion=fileMotion(),drawer=drawerMotion();
    if(!root.__TAURI_INTERNALS__?.invoke||root.RHWorkspace)return;
    let panes=[],providers=[];
    const sources=()=>{
      const frames=controller.frames();
      if(!frames.length)return [{win:root,el:$('app'),index:0}];
      return frames.map((el,index)=>({win:el.contentWindow,el,index})).filter(s=>visible(s.el));
    };
    function documentView(){
      if(!root.RHWorkspaceDocuments)return null;
      const frames=sources(),layers=[];
      const panes=frames.some(f=>f.win===root)?frames:[{win:root,el:null},...frames];
      for(const {el,win} of panes){
        const sheet=win.document.getElementById('sheet');
        const waterfall=win.document.getElementById('media-waterfall-overlay');
        const gallery=visible(sheet)&&sheet.querySelector('#sheet-panel.image-viewer');
        const pdf=visible(sheet)&&sheet.querySelector('#sheet-panel.pdf-viewer-sheet .pdf-reader');
        const text=visible(sheet)&&sheet.querySelector('#sheet-panel.text-preview')&&!sheet.querySelector('iframe');
        const form=win.rhfilesWorkspacePane?.formKey();
        if(!gallery&&!pdf&&!text&&!visible(waterfall)&&!form){
          // Use the native list as the backdrop. The sheet retains the actual
          // input for the IME, selection handles and platform autofill.
          if(!win.rhfilesWorkspacePane||!frames.length)continue;
          const offset=el&&win!==root?el.getBoundingClientRect():{x:0,y:0};
          if(visible(sheet)&&sheet.querySelector('.sheet-form,.feature-form')&&!sheet.querySelector('iframe,video,canvas,textarea')){
            layers.push({node:sheet,kind:'mobile-form',offset,background:'#10182070',
              region:{x:offset.x,y:offset.y,w:win.innerWidth,h:win.innerHeight}});
          }else if(!visible(sheet)){
            const task=win.document.getElementById('task-bar');
            if(visible(task)){
              const r=task.getBoundingClientRect();
              layers.push({node:task,kind:'mobile-operation',offset,background:'#00000000',
                region:{x:offset.x+r.x,y:offset.y+r.y,w:r.width,h:r.height}});
            }
          }
          continue;
        }
        if(!gallery&&!pdf&&visible(sheet)&&sheet.querySelector('video,canvas,iframe'))continue;
        const fullPage=form&&!gallery&&!pdf&&!text&&!visible(waterfall);
        const node=gallery||pdf||text?sheet:fullPage?win.document.body:waterfall;
        const kind=text?'text-preview':pdf?'pdf-reader':gallery?'image-gallery':fullPage?'mobile-'+form:'image-waterfall';
        const dark=fullPage||text?win.document.documentElement.dataset.theme==='dark':true;
        const background=dark?'#1c2026':'#ffffff';
        const offset=el&&win!==root?el.getBoundingClientRect():{x:0,y:0};
        if(win===root||frames.length===1)return {node,offset,kind,dark,background};
        layers.push({node,kind,offset,background:fullPage?background:undefined,region:{x:offset.x,y:offset.y,w:offset.width,h:offset.height}});
      }
      return layers.length?{layers,kind:layers[0].kind}:null;
    }
    function blocked(){
      const view=documentView();
      if(view&&!view.layers)return '';
      const frames=sources();
      if(!frames.length)return 'layout';
      for(const {win} of frames){
        if(view?.layers.some(l=>l.node.ownerDocument===win.document))continue;
        const provider=win?.rhfilesWorkspacePane;
        if(!provider)return 'boot';
        const reason=provider.blocked();
        if(reason)return reason;
      }
      for(const doc of new Set([document,...frames.map(f=>f.win.document)]))if(!view?.layers.some(l=>l.node.ownerDocument===doc)&&modal(doc)?.web)return 'document';
      return '';
    }
    function snapshot(){
      const docView=documentView();
      if(docView&&!docView.layers){motion.clear();drawer.clear();return root.RHWorkspaceDocuments.snapshot(docView,true);}
      const labels={},map=new Map(),bind=(id,el)=>{map.set(id,el);return id;};
      const frames=sources();
      const active=Math.max(0,frames.findIndex(f=>f.index===controller.active()));
      const previous=providers;
      providers=frames.map(f=>f.win.rhfilesWorkspacePane);
      panes=frames.map(({el},i)=>{
        const {x,y}=el===$('app')?{x:0,y:0}:el.getBoundingClientRect();
        // Keep the visible page and its thumbnail keys whilst awaiting I/O.
        // Never dispatch a hit to the retained listing, including split panes.
        if(providers[i]===previous[i]&&panes[i]&&providers[i].holdingFolder?.())
          return {...panes[i],current:()=>false};
        return providers[i].snapshot(i,{x,y},bind,labels);
      });
      const batch=panes;
      const doc=frames[active].win.document;
      const covered=d=>docView?.layers?.some(l=>l.node.ownerDocument===d);
      const sheet=[document,doc,frames[1-active]?.win.document].filter(d=>d&&!covered(d)).map(modal).find(Boolean);
      const model={phone:true,labels,sidebarWidth:Math.max(...batch.map(p=>p.rail||0)),language:'zh-CN',active,rows:controller.mode()==='rows',
        dark:doc.documentElement.dataset.theme==='dark',palette:palette(doc.body,true),
        panes:panes.map(p=>p.model),tools:panes.map(p=>p.task).filter(Boolean),
        overlay:menu(sheet,bind),notice:text(doc.getElementById('folder-loading')||doc.querySelector('#toast:not([hidden])'))};
      const initial=[];
      return {model,initial,selections:batch.map(p=>p.selected),rows:(i,from,to)=>batch[i].rows(from,to,initial),
        image(key){
          if(key.startsWith('glyph:')){
            for(const win of new Set([root,...frames.map(f=>f.win)])){
              const data=win.RHWorkspaceRuntime.glyphImage(key);
              if(data)return data;
            }
            return '';
          }
          return batch.find(p=>p.ownsImage(key))?.image(key);},
        current(a){
          const now=sources();
          if(now.length!==frames.length||now.some((f,i)=>f.el!==frames[i].el||f.win.rhfilesWorkspacePane!==providers[i]))return false;
          return batch[a.pane]?.current()&&batch[a.pane].model.epoch===a.epoch&&visible(frames[a.pane].el)
          &&(!map.has(a.id)||batch[a.pane].sameSelection());},
        activate(a){
          if(a.id==='split-menu')return controller.openLayout?.(false);
          if(!sheet)controller.setActive(frames[a.pane].index);
          if(map.has(a.id)){
            const el=map.get(a.id);
            if(typeof el==='function')return el();
            if(el?.isConnected&&!el.disabled)return el.click();
            return;
          }
          return batch[a.pane].action(a);
        }};
    }
    const present=scrolls=>{
      for(const v of scrolls)if(v.id.startsWith('files:'))panes[Number(v.id.split(':')[1])]?.save(v.offset);
    };
    function pointer(e,send){
      if(drawer.pointer(e,panes,send))return true;
      if(motion.pointer(e,panes)==='brake'){
        send({kind:'cancel',pointer:e.pointerId,time:e.timeStamp});
        return true;
      }
      return false;
    }
    RHWorkspaceRuntime.create({pointer,motion,frameTimeoutMs:120,retainOnPause:true,
      deferFolder(){
        const frames=sources();
        return frames.length===1&&frames[0].win.rhfilesWorkspacePane?.deferFolder();
      },screenKey:controller.screenKey,guardKey:'rhfiles.workspace.first-frame',blocked,snapshot(){
      const view=documentView(),base=snapshot();
      return view?.layers?root.RHWorkspaceDocuments.overlay(base,view):base;
    },present,suspend(){
      motion.clear();drawer.clear();
      providers.forEach(p=>p.restoreScroll());
    },report(reason){console.warn('[workspace]',reason);},install(api){
      api.observe(document.body);RHWorkspaceRuntime.register(api);
      root.RHWorkspaceDocuments?.observe(document,api.invalidate,documentView);
      RHFilesUI.listen(root,'resize',()=>{motion.clear();drawer.clear();},undefined,'workspace.mobile.motion');
      RHFilesUI.listen(root,'rhfiles-window-layout',api.invalidate,undefined,'workspace.mobile.layout');
    }});
  }
  root.RHMobileWorkspace={pane,host,back,closeSheet:()=>ui.closeSheet()};
})(window);
