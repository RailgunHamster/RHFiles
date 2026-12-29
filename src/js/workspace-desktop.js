/* Desktop integration for the shared native workspace. Actions are resolved
 * against the exact pane generation that produced their hit targets. */
(function (root) {
  'use strict';
  const $ = id => document.getElementById(id);
  const { trim, visible, palette } = RHWorkspaceRuntime;
  const browser = desktopWorkspaceBrowser;
  const navigation = desktopWorkspaceNavigation;
  const query = desktopWorkspaceSearch;
  const preferences = desktopWorkspaceSettings;
  const codes = {
    new:'new', cut:'cut', copy:'copy', paste:'paste', rename:'rename', delete:'trash',
    sort:'sort', hidden:'eye', group:'group', 'open-verso':'branch', 'disk-usage':'chart',
    'media-waterfall':'image', preview:'preview', dual:'dual', theme:'theme', refresh:'refresh',
    settings:'settings', nearby:'devices'
  };
  const editing = node => node?.matches('input:not([type="button"],[type="checkbox"],[type="radio"]),textarea,[contenteditable=true]');
  const shown = selector => Array.from(document.querySelectorAll(selector)).some(visible);
  let currentPanes=[], submenu=null, imageToken=0, previousImage='', menuOpen=false;
  const nativeMenu = () => Array.from(document.querySelectorAll('.context-menu')).filter(visible).pop();
  const liveWebControls = /^Win/.test(navigator.platform);
  const htmlPreview = () => liveWebControls && G.previewOn && G.inspectorTab==='preview' &&
    shown('#preview-content .preview-html-frame');
  function webRect(node,clip){
    const b=node.getBoundingClientRect();
    const x=Math.max(0,b.left,clip?.x??0), y=Math.max(0,b.top,clip?.y??0);
    const w=Math.min(innerWidth,b.right,clip?clip.x+clip.w:Infinity)-x;
    const h=Math.min(innerHeight,b.bottom,clip?clip.y+clip.h:Infinity)-y;
    return w>0&&h>0?{x,y,w,h}:null;
  }
  // Even-odd input clipping would block the intersection on narrow windows.
  // Every open menu lies on top of its ancestors, so carve it out of them.
  function menuInputRegions(panels){
    const areas=[];
    for(const p of panels){
      for(let i=areas.length-1;i>=0;i--){
        const b=areas[i],left=Math.max(b.x,p.x),right=Math.min(b.x+b.w,p.x+p.w);
        const top=Math.max(b.y,p.y),bottom=Math.min(b.y+b.h,p.y+p.h);
        if(left>=right||top>=bottom)continue;
        areas.splice(i,1,...[
          {...b,h:top-b.y},{...b,y:bottom,h:b.y+b.h-bottom},
          {x:b.x,y:top,w:left-b.x,h:bottom-top},{x:right,y:top,w:b.x+b.w-right,h:bottom-top}
        ].filter(r=>r.w>0&&r.h>0));
      }
      areas.push(p);
    }
    return areas;
  }
  function previewLayer(){
    if(!G.previewOn)return '';
    if(G.inspectorTab==='disk')return 'disk-usage';
    if(G.inspectorTab!=='preview')return '';
    const content=$('preview-content');
    if(content?.querySelector('.pdf-preview-host'))return 'pdf-preview';
    if(content&&root.RHPreviewMedia?.active(content))return 'media-preview';
    if(!content||shown('#preview-content :is(iframe,video,audio,canvas,object)'))return '';
    if(content.querySelector('.preview-code-shell,.docx-preview'))return 'text-preview';
    return shown('#preview-content .preview-image-stage img')?'image-preview':'';
  }
  function settingsSheet(){
    const node=$('settings-dialog');
    if(!visible(node)||preferences.open())return null;
    const page=node.querySelector('.settings-page.active');
    if(!page||shown('#settings-dialog :is(video,iframe,canvas,object)'))return null;
    return {kind:'settings-'+page.dataset.settingsPage,node,dark:document.documentElement.dataset.theme==='dark'};
  }
  function dialogStack(){
    const nodes=Array.from(document.querySelectorAll('.overlay:not(#settings-dialog,#media-waterfall-overlay),.modal-overlay'))
      .filter(node=>visible(node)&&!node.parentElement?.closest('.overlay,.modal-overlay'));
    if(!nodes.length||nodes.some(node=>Array.from(node.querySelectorAll('video,iframe,object,canvas')).some(visible)))return [];
    return nodes.sort((a,b)=>(parseInt(getComputedStyle(a).zIndex)||0)-(parseInt(getComputedStyle(b).zIndex)||0));
  }
  const nameEditor=()=>Array.from(document.querySelectorAll('.file-row .rename-input,.column-item .rename-input,.tab-rename-input')).find(visible);
  // The DOM list and the GPU list can have different scroll offsets. Keep
  // the live IME control on the native row, including virtualized directories.
  const editPositions=new WeakMap();
  function alignEditor(input,scrolls){
    const row=input.closest('.file-row[data-index]');
    if(!row)return true;
    const i=input.closest('#right-file-list')?1:0,pane=currentPanes[i];
    const view=scrolls.find(v=>v.id==='files:'+i);
    if(!view||!pane)return true;
    const target='file:'+i+':'+pane.viewIndex(Number(row.dataset.index));
    const key=JSON.stringify([target,view.offset,view.rect,view.columns,view.stride,innerWidth,innerHeight]);
    let data=editPositions.get(input);
    if(!data){
      const b=input.getBoundingClientRect(),r=row.getBoundingClientRect();
      data={indent:Math.max(0,b.x-r.x),w:b.width,h:b.height,style:input.style.cssText};
      editPositions.set(input,data);
    }
    if(data.key===key)return data.ready;
    data.key=key;
    data.ready=false;
    RHWorkspace.inspect().then(hits=>{
      if(!input.isConnected||editPositions.get(input)!==data||data.key!==key)return;
      if(!pane.current()||!RHWorkspace.active()){data.key=null;return;}
      const rect=hits.find(h=>h.id===target)?.rect;
      if(rect){
        const tiled=view.columns>1;
        const indent=tiled?3:Math.min(data.indent,rect.w*.4);
        const width=Math.max(1,Math.min(tiled?rect.w:data.w,rect.w-indent-3));
        const top=rect.y+(tiled?rect.h-data.h-3:(rect.h-data.h)/2);
        Object.assign(input.style,{position:'fixed',zIndex:'60',margin:'0',left:(rect.x+indent)+'px',
          top:top+'px',width:width+'px',height:data.h+'px'});
      }
      data.ready=true;
      RHWorkspace.invalidate();
    }).catch(()=>{data.ready=true;RHWorkspace.invalidate();});
    return false;
  }
  const addressInput=()=>document.activeElement?.closest('#path-input,#right-path-input');
  let addressLayout=null;
  function clearAddressLayout(){
    addressLayout?.bar.classList.remove('workspace-address');
    addressLayout=null;
  }
  function addressEditor(){
    const input=addressInput();
    if(!input||!input._addressOrigin){
      if(addressLayout)clearAddressLayout();
      return null;
    }
    const right=input.id==='right-path-input',pane=right?G.dualOn&&G.rp:getTab();
    const origin=input._addressOrigin;
    if(!pane||pane.id!==origin.tab||pane.path!==origin.path||browser.active()!==Number(right)){
      exitEditMode(right);clearAddressLayout();return null;
    }
    const bar=input.closest('.address-bar');
    const key=[innerWidth,innerHeight,devicePixelRatio,G.dualOn,G.previewOn,$('sidebar').offsetWidth,$('pane-container').offsetWidth].join('/');
    if(addressLayout?.origin!==origin||addressLayout.key!==key){
      clearAddressLayout();
      const layout=addressLayout={bar,origin,key};
      RHWorkspace.inspect().then(hits=>{
        if(addressLayout!==layout||input!==addressInput()||input._addressOrigin!==origin)return;
        const rect=hits.find(h=>h.id==='address:'+Number(right))?.rect;
        if(!rect||rect.w<=0){exitEditMode(right);return;}
        for(const [name,value] of Object.entries({left:rect.x,top:rect.y,width:rect.w,height:rect.h})){
          bar.style.setProperty('--address-'+name,value+'px');
        }
        bar.classList.add('workspace-address');
        layout.ready=true;
        RHWorkspace.invalidate();
      }).catch(()=>{if(addressLayout===layout)exitEditMode(right);});
    }
    return addressLayout.ready?{input,list:addressSuggestEl(right)}:null;
  }
  function documentView(){
    if(!root.RHWorkspaceDocuments)return null;
    const waterfall=$('media-waterfall-overlay');
    if(visible(waterfall)){
      const video=shown('#media-waterfall-overlay video:not([hidden])');
      if(video&&!root.RHPreviewMedia?.waterfall.active(waterfall))return null;
      // Only draw the visible viewer. The tiles below it can number in the thousands.
      const lightbox=$('mw-lightbox');
      return {kind:video?'video-waterfall':'image-waterfall',node:visible(lightbox)?lightbox:waterfall,background:'background'};
    }
    if(document.body.classList.contains('preview-fullscreen-active')&&previewLayer()){
      return {kind:previewLayer()+'-fullscreen',node:$('preview-pane'),background:'background',dark:document.documentElement.dataset.theme==='dark'};
    }
    return null;
  }
  function blocked() {
    if(documentView())return '';
    if (!G.startupReady || !getTab() || (G.dualOn && !getRightTab())) return 'startup';
    if(dialogStack().length||nameEditor()||addressInput()||query.focused())return '';
    const inSettings=!!document.activeElement?.closest('#settings-dialog')&&visible($('settings-dialog'));
    if (!inSettings&&!document.activeElement?.matches('.workspace-recycle-filter')&&editing(document.activeElement)&&!document.activeElement.closest('.preview-player,.pdf-preview-host')&&visible(document.activeElement)) return 'editor';
    if (!inSettings&&!document.activeElement?.closest('#preview-pane,#operation-center,.workspace-recycle-filter') && document.activeElement?.matches('button:focus-visible,a:focus-visible,input:focus-visible,[role=button]:focus-visible') && visible(document.activeElement)) return 'keyboard-focus';
    if (shown('.overlay:not(#settings-dialog),dialog[open],[aria-modal=true]:not(.settings-dialog-box),#media-waterfall-overlay,.modal-overlay,.quick-preview,#address-suggest,#right-address-suggest')) return 'dialog';
    if (visible($('settings-dialog'))) return preferences.open()||settingsSheet()?'':'settings-editor';
    if (shown('.file-transfer-panel')) return 'transfers';
    if (G.previewOn && !htmlPreview() && !previewLayer() && (G.inspectorTab !== 'preview' || document.body.classList.contains('preview-fullscreen-active') ||
      shown('#preview-content :is(iframe,video,audio,canvas,object,.json-preview,.html-preview,.pdf-preview)'))) return 'document';
    if (shown('.rename-input,.inline-rename,.renaming,.tab-rename-input')) return 'rename';
    const menu=nativeMenu();
    if (menu && !menu.querySelector('.ctx-item'))return 'popover';
    return '';
  }
  function context(bind) {
    const menu=nativeMenu();
    if(!menu){submenu=null;menuOpen=false;return null;}
    menuOpen=true;
    if(liveWebControls){
      const items=[],itemRects=[],menuRects=[];
      for(const panel of [menu,...menu.querySelectorAll('.ctx-submenu')]){
        const clip=webRect(panel);
        if(!clip)continue;
        menuRects.push(clip);
        for(const el of panel.querySelectorAll(':scope > .ctx-item')){
          const rect=webRect(el,clip);
          if(!rect)continue;
          itemRects.push(rect);
          items.push({id:bind('menu:'+items.length,el),disabled:el.matches('.disabled')});
        }
      }
      return {kind:'web-menu',items,itemRects,menuRects};
    }
    if(!menu.contains(submenu))submenu=null;
    const node=submenu||menu, items=[], rect=menu.getBoundingClientRect();
    if(submenu)items.push({id:'menu-parent',title:trim(submenu.parentNode.querySelector('.ctx-label')?.textContent),icon:'back'});
    for(const el of node.children){
      if(el.matches('.ctx-sep')){items.push({group:true});continue;}
      if(!el.matches('.ctx-item')||el.hidden)continue;
      const title=trim(el.querySelector('.ctx-label')?.textContent||el.childNodes[0]?.textContent||el.textContent);
      if(!title)continue;
      const aux=el.querySelector(':scope > .ctx-submenu')?'submenu':'';
      const shortcut=trim(el.querySelector(':scope > .ctx-shortcut')?.textContent);
      const icon=RHWorkspaceRuntime.glyph(el,el.querySelector('[data-icon]')?.dataset.icon||'');
      items.push({id:bind('menu:'+items.length,el),title:title+(shortcut?'     '+shortcut:''),icon,aux,disabled:el.matches('.disabled'),selected:el.matches('.active')});
    }
    return {kind:'menu',items,x:rect.left,y:rect.top};
  }
  function preview(bind) {
    if(!G.previewOn)return null;
    if(G.inspectorTab==='disk')return {title:t('diskUsage.tab'),kind:'preview',items:[]};
    const content=$('preview-content'), title=trim($('preview-file-name').textContent);
    const img=content.querySelector('img');
    const src=img?.src||'';
    if(previousImage!==src){previousImage=src;imageToken++;}
    const image=src.startsWith('data:image/')&&src.length<3840000?'preview:'+imageToken:'';
    const items=[];
    // The native layer sends visible text runs. Do not duplicate full
    // document contents in the generic preview rows or the subtitle.
    const raw=previewLayer()?'':content.innerText||'';
    if(!image && raw.length>80) {
      for(const text of raw.slice(0,24000).split(/\r?\n/).slice(0,500))items.push({title:text,disabled:true});
    }
    for(const el of $('preview-meta-grid').querySelectorAll('.preview-meta-row')){
      if(visible(el))items.push({title:trim(el.querySelector('.preview-meta-key')?.textContent),
        sub:trim(el.querySelector('.preview-meta-val')?.textContent),disabled:true,aux:'meta'});
    }
    for(const el of $('preview-quick-actions').querySelectorAll('button')){
      if(visible(el))items.push({title:trim(el.textContent||el.title),aux:'quick',icon:RHWorkspaceRuntime.glyph(el,''),id:bind('quick:'+items.length,el),disabled:el.disabled});
    }
    return {title,kind:'preview',subtitle:trim(raw),image,items};
  }
  function command(el,bind){
    const name=el.id.replace(/^btn-/,'');
    const layout=el.dataset.layout;
    const selected=el.matches('.active,.active-toggle,.selected,[aria-pressed=true]');
    const faded=el.matches('.cmd-context-action')&&document.body.dataset.hasSelection!=='true';
    // Do not bake a CSS transition's previous color into a cached SVG.
    // The native button background and glyph must use the same state.
    const color=faded?'--text-4':layout?(selected?'--accent':'--text-3'):null;
    const ink=color?getComputedStyle(el).getPropertyValue(color).trim():undefined;
    return {id:bind(layout?'layout:'+layout:'toolbar:'+name,el),title:trim(el.textContent)||trim(el.title),
      icon:RHWorkspaceRuntime.glyph(el,layout||codes[name]||'more',ink),color:faded?'dim':'',
      group:el.matches('.cmd-context-action')&&!faded,disabled:!!el.disabled||el.matches('.disabled,[aria-disabled=true]'),
      selected};
  }
  function snapshot(){
    const map=new Map();
    const bind=(id,el)=>{map.set(id,el);return id;};
    const panes=[browser.read(0,bind,currentPanes[0]?.tab)];
    if(G.dualOn)panes.push(browser.read(1,bind,currentPanes[1]?.tab));
    currentPanes=panes;
    const commands=selector=>Array.from($('command-bar').querySelectorAll(selector)).filter(visible).map(el=>command(el,bind));
    const active=browser.active();
    const labels={preview:t('preview.title')};
    for(const [i,pane] of panes.entries())if(pane.tab._searchResult)labels['results-'+i]='1';
    const pill=$('cmd-selection-pill');
    if(visible(pill))labels.selection=trim(pill.textContent);
    const chip=$('search-engine-chip');
    if(visible(chip))labels.searchEngine=trim(chip.textContent);
    for(const key of ['scope','mode','help']){
      const button=$('btn-search-'+key);
      if(!visible(button))continue;
      labels['search-'+key]=key==='mode'?trim(button.textContent):RHWorkspaceRuntime.glyph(button,key==='scope'?'folderLine':'help');
      if(button.matches('.active,[aria-pressed=true]'))labels['active-'+key]='1';
    }
    for(const key of ['name','modified','created','type','size'])labels[key]=t('col.'+key);
    if(panes.some(p=>p.model.layout==='recycle')){
      for(const [field,key] of Object.entries({name:'name',originalFolder:'folder',deletedAt:'date',size:'size'}))labels['trash-'+field]=recycleText(key);
    }
    const sidebar=$('sidebar');
    const search=$('filter-input');
    const notice=Array.from(document.querySelectorAll('.toast,.status-message,.notification,#status-selection')).filter(visible).map(n=>trim(n.textContent)).join('    ');
    const settings=preferences.open();
    const model={
      panes:panes.map(p=>p.model),labels,active,phone:false,language:_lang,
      dark:document.body.classList.contains('dark')||document.documentElement.dataset.theme==='dark',
      palette:palette(document.body,false),rows:G.settings?.dualPaneOrientation==='horizontal',
      ratio:1-Number(localStorage.getItem('rhfiles-dual-split')||.5),
      sidebarWidth:visible(sidebar)?sidebar.getBoundingClientRect().width:-1,previewWidth:$('preview-pane').getBoundingClientRect().width,
      sidebar:browser.sidebar(bind,labels),toolbar:commands('button.cmd'),tools:commands('button.tb'),
      favorite:$(active?'btn-right-favorite':'btn-favorite-current')?.classList.contains('active')||false,
      search:search.value,searchHint:search.placeholder,notice,overlay:settings?preferences.snapshot(bind):context(bind),preview:preview(bind)
    };
    const imageData=previousImage;
    const paneFor=a=>/^(?:tab|tabclose|newtab|tablist|address|nav|favorite|file|selection|blank|sort|crumb|crumb-menu):/.test(a.id)?Number(a.id.split(':')[1]):a.pane;
    async function activate(a){
      if(a.id!=='search:help'&&query.helpOpen())hideSearchHelp();
      if(settings)return preferences.activate(a,map.get(a.id));
      if(a.id==='dismiss'){submenu=null;removeContextMenu();return;}
      if(a.id==='menu-parent'){submenu=submenu?.parentNode.closest('.ctx-submenu')||null;return;}
      if(a.id==='toolbar-more')return showMenuAt(a.x,a.y,model.toolbar.map(t=>({label:t.title,disabled:t.disabled,action:()=>map.get(t.id).click()})));
      if(a.id==='preview:expand')return togglePreviewFullscreen();
      if(a.id==='preview:close')return togglePreviewPane();
      if(a.id==='preview:open')return $('preview-open')?.click();
      if(a.id==='search'||a.id.startsWith('search:'))return query.activate(a);
      if(a.id.startsWith('resize:')){
        if(a.kind!=='drag')return;
        if(a.id==='resize:sidebar'){
          sidebar.style.width=Math.max(144,Math.min(innerWidth*.44,a.x))+'px';
          sidebar.style.flexBasis=sidebar.style.width;
        }else if(a.id==='resize:preview'){
          const w=Math.max(200,Math.min(innerWidth-a.x,500));
          $('preview-pane').style.width=w+'px';localStorage.setItem('rhfiles-preview-width',String(w));
        }else{
          const r=$('pane-container').getBoundingClientRect();
          const value=model.rows?(r.bottom-a.y)/r.height:(r.right-a.x)/r.width;
          localStorage.setItem('rhfiles-dual-split',String(Math.min(.75,Math.max(.25,value))));
          restoreDualPaneSplit();
        }
        return;
      }
      if(a.id.startsWith('side:grip:')){
        if(a.kind!=='drop')return;
        const from=map.get(a.id)?.closest('[data-sidebar-group]');
        const to=map.get(a.target)?.closest('[data-sidebar-group]');
        if(from&&to&&from!==to&&from.isConnected&&to.isConnected){
          const after=!!(from.compareDocumentPosition(to)&Node.DOCUMENT_POSITION_FOLLOWING);
          moveSidebarGroup(from.dataset.sidebarGroup,to.dataset.sidebarGroup,after);
          RHWorkspace.invalidate();
        }
        return;
      }
      if(map.has(a.id)){
        const element=map.get(a.id);
        if(!element.isConnected||element.disabled)return;
        if(a.id.startsWith('crumb-menu:')){
          if(a.kind!=='context'&&a.kind!=='middle')return navigation.menu(paneFor(a)===1,Number(a.id.split(':')[2]));
          return;
        }
        if(a.id.startsWith('menu:')){
          const child=element.querySelector(':scope > .ctx-submenu');
          if(child&&!liveWebControls){submenu=child;return;}
          if(liveWebControls){if(element.isConnected)element.click();return;}
        }
        return browser.displayChoice(element,a);
      }
      return panes[paneFor(a)]?.action(a);
    }
    return {model,activate,selections:panes.map(p=>p.chosen),
      externalDrag:liveWebControls?(event,pane,count,row)=>{
        const paths=panes[pane]?.externalPaths(row,count);
        if(!paths?.length||typeof nativeFileDrag==='undefined')return false;
        return nativeFileDrag.start(event,{
          kind:'rhfiles-file-drag',sourceWindow:currentFileDragWindowId(),
          sourcePane:pane?'right':'left',paths
        },true);
      }:null,
      outside:()=>invoke('native_drag_outside',{}),
      dragPage:(pane,start,length)=>panes[pane]?.dragPage(start,length)||[],
      rows:(i,from,to)=>panes[i].rows(from,to),
      current(a){
        if(blocked()||settings!==preferences.open()||dialogStack().length||settingsSheet())return false;
        if(settings)return true;
        if(/^(toolbar|quick|preview|menu|trash):/.test(a.id) || a.kind==='drop'){
          if(browser.active()!==active||!panes[active]?.sameSelection())return false;
          if(a.kind==='drop'&&a.id.startsWith('file:')&&!panes[a.pane]?.sameSelection())return false;
        }
        if(a.kind==='drop'&&a.target?.startsWith('file:')&&!panes[Number(a.target.split(':')[1])]?.current())return false;
        if(/^(?:tab|tabclose|tablist|newtab):/.test(a.id))return !!panes[paneFor(a)]&&!nativeMenu();
        return panes[a.pane]?.model.epoch===a.epoch&&panes[a.pane].current()&&panes[paneFor(a)]?.current();
      },
      image(key){if(key.startsWith('glyph:'))return RHWorkspaceRuntime.glyphImage(key);if(key.startsWith('preview:'))return imageData;const token=key.split(':')[1];return panes.find(p=>p.model.epoch===token)?.image(key);}};
  }
  function present(scrolls){
    preferences.present();
    for(const view of scrolls)if(view.id.startsWith('miller:'))currentPanes[Number(view.id.split(':')[1])]?.columnScroll(view);
    for(const view of scrolls)if(view.id.startsWith('files:'))currentPanes[Number(view.id.split(':')[1])]?.save(view);
  }
  function suspend(scrolls){
    navigation.reset();
    query.close();
    clearAddressLayout();
    browser.endFilter();
    const input=nameEditor(),position=editPositions.get(input);
    if(position){
      editPositions.delete(input);
      input.style.cssText=position.style;
    }
    mousePointer=null;
    for(const view of scrolls){
      const node=$(({'files:0':'file-list','files:1':'right-file-list','sidebar':'sidebar','home:0':'home-page'})[view.id]);
      if(node)node.scrollTop=view.offset;
    }
  }
  let mousePointer=null;
  function pointer(e){
    if(liveWebControls&&e.type==='pointerdown'&&e.button===2&&nativeMenu()){
      // The next frame must resolve against the list, not the previous
      // dismiss layer, even when pressing another row without moving first.
      removeContextMenu();
      RHWorkspace.invalidate();
    }
    navigation.pointer(e);
    if(e.pointerType==='mouse'&&e.type==='pointerdown'&&e.button===0)mousePointer=e.pointerId;
    if((e.type==='pointerup'||e.type==='pointercancel')&&mousePointer===e.pointerId)mousePointer=null;
    return false;
  }
  function key(e,send){
    if(liveWebControls&&nativeMenu())return false; // shared menu controller owns the keys
    if(query.helpOpen()&&e.key==='Escape'){hideSearchHelp();return true;}
    if(query.focused())return false;
    if(settingsSheet()||dialogStack().length||nameEditor()||addressInput()||browser.filterInput()||e.target?.closest?.('#preview-pane'))return false;
    if(e.key==='Escape'&&mousePointer!==null){
      send({kind:'cancel',pointer:mousePointer,time:e.timeStamp});
      mousePointer=null;
      return true;
    }
    // Let keyboard navigation reach the visible HTML controls. While a control
    // owns keyboard focus the native layer remains suspended.
    if(e.key==='Tab'&&!e.ctrlKey&&!e.metaKey&&!e.altKey){void RHWorkspace.suspend();return false;}
    if(preferences.open()){
      if(e.key==='Escape'){send({kind:'key',key:e.key,time:e.timeStamp});return true;}
      return false;
    }
    if(!menuOpen&&G.layout==='columns')return false;
    if(e.altKey||e.metaKey&&e.key!=='ArrowDown')return false;
    if(menuOpen?e.key!=='Escape':!['ArrowDown','ArrowUp','ArrowRight','ArrowLeft','PageUp','PageDown','Home','End'].includes(e.key))return false;
    send({kind:'key',key:e.key,ctrl:e.ctrlKey||e.metaKey,shift:e.shiftKey,time:e.timeStamp});
    return true;
  }
  root.mountDesktopWorkspace=()=>{
    if(root.RHWorkspace||!root.__TAURI_INTERNALS__?.invoke)return;
    const adapter={blocked,snapshot(scrolls){
      const doc=documentView();
      const modals=dialogStack();
      const editor=nameEditor(),filter=browser.filterInput(),address=addressEditor();
      if(doc&&!modals.length)return root.RHWorkspaceDocuments.snapshot(doc);
      const sheet=settingsSheet();
      const base=snapshot(scrolls);
      navigation.layout(base.model);
      const menu=base.model.overlay?.kind==='web-menu'?nativeMenu():null;
      const html=htmlPreview()&&!modals.length&&!sheet&&!editor&&!doc&&!preferences.open();
      if(menu&&!modals.length&&!editor){
        // Only route pointer input to the open menus. A click anywhere else
        // dismisses them, including over a live, sandboxed preview.
        base.regions=menuInputRegions(base.model.overlay.menuRects);
        const pane=html&&webRect($('preview-pane'));
        if(pane)base.model.webRegions=[pane];
        return base;
      }
      if(base.model.overlay&&!modals.length&&!editor)return base;
      if(modals.length||editor)base.model.overlay=null;
      const layers=[];
      const add=(node,background,passive=false)=>{
        const {x,y,width:w,height:h}=node.getBoundingClientRect();
        if(w&&h)layers.push({node,region:{x,y,w,h},background,passive});
      };
      const kind=base.model.preview&&previewLayer();
      if(kind)add($('preview-pane'),'card');
      if(html){
        const rect=webRect($('preview-pane'));
        if(rect){
          base.model.webRegions=[rect];
          // Let the overlay builder union this input area with any search
          // popover or editor; the iframe stays in its original WebView.
          base.regions=[rect];
        }
      }
      const searchLayer=query.layers(add,scrolls);
      if(filter)add(filter,'card');
      if(address){
        add(address.input,'card');
        if(visible(address.list))add(address.list,'card');
      }
      const tasks=$('operation-center');
      if(visible(tasks))add(tasks);
      const headerLayer=navigation.layer(add);
      if(doc)add(doc.node,doc.background);
      if(sheet||modals.length&&visible($('settings-dialog')))add($('settings-dialog'));
      if(editor&&alignEditor(editor,scrolls))add(editor,'card');
      for(const modal of modals)add(modal,modal.classList.contains('recycle-details')?'#08162b52':'#00000000');
      const panel=modals.length?'file-dialog':headerLayer?headerLayer:address?'address-editor':filter?'recycle-filter':editor?'rename-editor':sheet?.kind||searchLayer||(visible(tasks)?'operation-center':kind);
      if(layers.length){
        if(html&&base.regions)layers.unshift({node:$('preview-pane'),region:base.regions[0],background:'card'});
        return root.RHWorkspaceDocuments.overlay(base,{kind:panel,layers});
      }
      return base;
    },present,suspend,pointer,key,install(api){
      navigation.install();
      preferences.installScroll(api);
      root.RHWorkspaceDocuments?.observe(document,api.invalidate,()=>navigation.active()||documentView()||G.previewOn||visible($('settings-dialog'))||visible($('operation-center'))||nameEditor()||addressInput()||query.active()||browser.filterInput()||dialogStack().length);
      api.observe(document.body);
      for(const type of ['focusin','focusout'])RHFilesUI.listen(document,type,api.invalidate,true,'workspace.desktop.'+type);
      RHWorkspaceRuntime.register(api);
    },report:reason=>{console.warn('[workspace]',reason);reportStartupIssue('workspace',reason)}};
    RHWorkspaceRuntime.create(adapter);
  };
})(window);
