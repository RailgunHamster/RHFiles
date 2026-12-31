/* Desktop provider adapter. Only the rows in the visible window cross IPC.
 * All paths, provider credentials and capability checks stay with the file engine.
 */
const desktopWorkspaceBrowser = (() => {
  'use strict';
  const {visible,trim,icon} = RHWorkspaceRuntime;
  const $ = id => document.getElementById(id);
  const epochs = new WeakMap(), focus = new WeakMap(), positions = new WeakMap();
  const orders=new WeakMap();
  const strips=new WeakMap(),columnViews=new WeakMap();
  let nextEpoch=0;
  const idOf = object => {if(!epochs.has(object))epochs.set(object,++nextEpoch);return epochs.get(object)};
  const paneAt = i => i ? G.rp : getTab();
  const tabAt = i => i ? getRightTab() : getTab();
  const active = () => Number(!!G.dualOn && G.lastActivePane==='right');
  function focusPane(i){
    G.lastActivePane=i?'right':'left';updatePaneFocusUI();
    focusFilePane(i?'right-file-list':'file-list');
  }
  // The recycle list replaces its hidden rows on every filter change. Keep
  // the real IME control outside that subtree and align it with the GPU hit.
  let filter=null;
  function endFilter(){
    if(!filter)return;
    const {input,controller}=filter;
    filter=null;
    controller.abort();
    input.remove();
    RHWorkspace.invalidate();
  }
  function filterInput(){
    if(!filter)return null;
    if(!filter.live()||!filter.input.isConnected){endFilter();return null;}
    return filter.input;
  }
  async function startFilter(i,tab,state,element){
    endFilter();
    const path=state.path;
    const live=()=>active()===i&&tabAt(i)===tab&&paneAt(i)===state&&state.path===path;
    const locate=async()=>{
      const hits=await RHWorkspace.inspect();
      return hits.find(hit=>hit.id==='trash:'+i+':search')?.rect;
    };
    const rect=await locate();
    if(!rect||!live()||!RHWorkspace.active()||!element.isConnected)return;
    const input=element.cloneNode(false);
    input.value=recycleModel(state).query;
    input.className='workspace-recycle-filter';
    input.removeAttribute('data-recycle-control');
    input.maxLength=8192;
    const align=rect=>Object.assign(input.style,{top:rect.y+'px',left:rect.x+'px',width:rect.w+'px',height:rect.h+'px'});
    align(rect);
    const controller=new AbortController();
    const on=(node,type,fn)=>RHFilesUI.listen(node,type,fn,{signal:controller.signal},'recycle.filter.'+type);
    filter={input,controller,live};
    const update=()=>{
      if(filterInput()!==input||input.value===recycleModel(state).query)return;
      state._workspaceReveal=0;
      recycleSetQuery(input.value,state);
      RHWorkspace.invalidate();
    };
    on(input,'input',e=>{if(!e.isComposing)update();});
    on(input,'compositionend',update);
    on(input,'blur',()=>{if(filter?.input===input)endFilter();});
    on(input,'keydown',e=>{
      e.stopPropagation();
      if(e.isComposing||!['Escape','Enter'].includes(e.key))return;
      e.preventDefault();endFilter();if(live())focusPane(i);
    });
    on(window,'resize',()=>locate().then(next=>{
      if(filterInput()!==input)return;
      if(!next){endFilter();return;}
      align(next);RHWorkspace.invalidate();
    }).catch(()=>{if(filter?.input===input)endFilter();}));
    document.body.append(input);
    input.focus({preventScroll:true});
    input.select();
    RHWorkspace.invalidate();
  }
  function displayChoice(node,action){
    if(!node?.isConnected)return;
    if(action.kind==='context'||action.kind==='middle'){
      node.dispatchEvent(new MouseEvent(action.kind==='context'?'contextmenu':'auxclick',{bubbles:true,cancelable:true,
        button:action.kind==='context'?2:1,clientX:action.x,clientY:action.y,ctrlKey:action.ctrl,shiftKey:action.shift}));
    }else if(action.ctrl||action.shift){
      node.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,ctrlKey:action.ctrl,shiftKey:action.shift}));
    }else node.click();
  }
  function epoch(state,i){
    return [i,tabAt(i)?.id,idOf(state),idOf(state.entries||state),state.entries?.length||0,state.sortF||'',state.sortAsc!==false?1:0,G.layout,G.groupBy||'none',_lang].join('-');
  }
  function displayOrder(state,entries,token){
    const cached=orders.get(state);
    if(cached?.token===token)return cached;
    if(!G.groupBy||G.groupBy==='none'||G.layout!=='details'||!entries.length||isRecyclePath(state.path)){
      return {groups:[],original:i=>i,view:i=>i};
    }
    const grouped=groupEntries(entries);
    const original=new Uint32Array(entries.length),view=new Uint32Array(entries.length),groups=[];
    let n=0;
    for(const key of sortGroupKeys([...grouped.keys()])){
      const indices=grouped.get(key);
      groups.push({start:n,title:translateGroupKey(key)+'    '+t('group.items',{count:indices.length})});
      for(const index of indices){view[index]=n;original[n++]=index;}
    }
    const order={token,groups,original:i=>original[i]??-1,view:i=>view[i]??-1};
    orders.set(state,order);
    return order;
  }
  function entryAt(i,j){
    const pane=paneAt(i);
    return pane?.entries?.[displayOrder(pane,pane.entries,epoch(pane,i)).original(j)];
  }
  function sidebar(bind,labels){
    const handles=new Set();
    const out=[];
    const side=$('sidebar');
    for(const node of side.querySelectorAll('.sidebar-mode-btn,.sidebar-heading,.tree-row,.sidebar-item,.drive-item,.sidebar-empty,#device-group-refresh-status,#device-group-locations > .settings-card-description,.favorite-empty,#tag-list>div:only-child,#recent-list>div:only-child:not(.sidebar-item),.tag-pill')){
      if(!visible(node))continue;
      const group=node.matches('.sidebar-heading');
      const section=node.closest('.sidebar-section')?.id;
      const input=node.querySelector('.drive-title-text')||node.querySelector('.sidebar-label,.drive-name,.tree-name,.sidebar-text,.item-name,.recent-name,span:not(.tree-arrow):not(.tree-icon):not(.icon):not(:empty)');
      const title=trim(group?node.querySelector('span')?.textContent||node.childNodes[0]?.textContent:input?.textContent||node.textContent);
      if(!title)continue;
      const type=({ 'device-group-section':'devices','rhvideo-sidebar-section':'video',
        'favorites-sidebar-section':'starFill','recent-sidebar-section':'recent','recycle-sidebar-section':'trash',
        'network-locations-section':'network','cloud-section':'cloud','drives-sidebar-section':'drive',
        'sidebar-tree-section':'folder','tags-sidebar-section':'star','wsl-section':'computer','usb-devices-section':'drive'})[section]||
        ({Desktop:'desktop',Downloads:'download',Documents:'document',Pictures:'image',Music:'music',Videos:'video'})[node.dataset.nav]||
        (node.matches('.sidebar-mode-btn')?'list':'folderLine');
      const button=group?node.querySelector('button'):node.querySelector('.tree-arrow');
      const k=out.length;
      const mode=node.matches('.sidebar-mode-btn');
      const note=node.matches('.sidebar-empty,#device-group-refresh-status,#device-group-locations>.settings-card-description,.favorite-empty,#tag-list>div,#recent-list>div:only-child:not(.sidebar-item)');
      const id=bind((mode?'side-mode:':note?'side-note:':node.matches('.sidebar-child-action')?'side-child:':'side:')+k,node);
      const handle=node.closest('.sidebar-sortable-section')?.querySelector(':scope > .sidebar-group-grip');
      if(handle&&!handles.has(handle)){
        handles.add(handle);
        labels['grip-'+id]=bind('side:grip:'+k,handle);
      }
      const aux=visible(button)?bind('side-aux:'+k,button):'';
      let depth=0;
      for(let el=node.parentElement;el&&el!==side;el=el.parentElement)if(el.matches('.sidebar-device-tools,.tree-children'))depth++;
      const meter=node.querySelector('.drive-meter-fill');
      out.push({id,title,group,icon:group||note||mode?'':RHWorkspaceRuntime.glyph(node,type),aux,indent:depth,sub:trim(node.querySelector('.drive-info,.drive-space,.drive-free,.drive-usage,.drive-detail')?.textContent),
        progress:meter?parseFloat(meter.style.width)/100:null,
        color:type==='starFill'?'gold':'',disabled:node.disabled===true||note,
        selected:node.matches('.selected,.active,.tree-current')});
    }
    return out;
  }
  function home(bind){
    const out=[];
    const icons=['desktop','download','document','image','music','video'];
    for(const section of document.querySelectorAll('#home-page .home-section')){
      if(!visible(section))continue;
      const heading=section.querySelector('.home-heading');
      const title=trim(heading?.querySelector(':scope > span')?.textContent||heading?.firstChild?.textContent);
      if(title)out.push({title,group:true});
      let n=0;
      for(const node of section.querySelectorAll('.home-grid > *, .home-list > *, .home-tab, .home-recent-tab')){
        if(!visible(node))continue;
        if(node.matches('.home-empty,.sidebar-empty')||node.closest('.home-recent-tabs'))continue;
        const first=node.querySelector('.home-card-name,.home-drive-name,.home-drive-letter,.home-recent-name,.home-item-name,.recent-name,.name,strong');
        const title=trim(first?.textContent||node.textContent);
        const meter=node.querySelector('.home-drive-bar-fill');
        // The desktop home slot uses aux for the three label/value pairs,
        // keeping the volume name independent of the capacity readout.
        const stats=Array.from(node.querySelectorAll('.home-drive-stat > span'),el=>trim(el.textContent));
        const icon=node.closest('#home-quick-access')?icons[n++]:node.closest('#home-devices')?'devices':node.closest('#home-drives')?'drive':node.closest('#home-network-locations')?'network':'recent';
        out.push({id:bind('home:'+out.length,node),title,icon:icon||'folder',sub:trim(node.querySelector('.home-drive-info,.home-drive-label,.home-drive-space,small,.home-recent-path')?.textContent),
          aux:stats.join('\n'),progress:meter?parseFloat(meter.style.width)/100:null,selected:node.matches('.active,.selected')});
      }
    }
    return out;
  }
  function read(i,bind,previousTab){
    const state=paneAt(i),right=!!i,tab=tabAt(i);
    const entries=state.entries||[];
    const sel=state.sel||new Set();
    const token=epoch(state,i);
    const order=displayOrder(state,entries,token);
    const path=String(state.path||'');
    const trash=isRecyclePath(path)?recycleModel(state):null;
    const tabs=(i?G.rpTabs:G.tabs).map(t=>({id:'tab:'+i+':'+t.id,aux:t.pinned?'':'tabclose:'+i+':'+t.id,
      title:tabName(t.path),icon:t.pinned?'pin':'',selected:t.id===tab.id}));
    const crumbs=[...$(i?'right-breadcrumb':'breadcrumb').querySelectorAll('.bc-item')].map((el,n)=>({
      id:bind('crumb:'+i+':'+n,el),title:trim(el.textContent),
      aux:el.nextElementSibling?.matches('.bc-sep[data-path]')?bind('crumb-menu:'+i+':'+n,el.nextElementSibling):''
    }));
    const list=$(i?'right-file-list':'file-list');
    const status=$(i?'right-status-count':'status-count').textContent;
    const chosen=Array.from(sel).filter(j=>j>=0&&j<entries.length).map(order.view);
    // A toolbar command must still refer to the files that were painted.
    const targets=Array.from(sel,j=>[j,entries[j]?.path]);
    const dragPage=chosen.length>1?fileDragPages(entries,sel,icon):()=>[];
    const nestedSelection=activeColumnSelection(state);
    const nestedTargets=nestedSelection?Array.from(nestedSelection.state.sel,j=>[j,nestedSelection.state.entries[j]?.path]):[];
    function sameSelection(){
      const matches=(live,items)=>live?.sel?.size===items.length&&items.every(([j,path])=>live.sel.has(j)&&live.entries[j]?.path===path);
      const nested=activeColumnSelection(state);
      return matches(state,targets)&&nested?.state===nestedSelection?.state&&(!nested||matches(nested.state,nestedTargets));
    }
    const saved=focus.get(state);
    const cursor=saved?.entries===entries&&saved?.selection===sel?saved.index:state.lastIdx;
    const model={tabs,title:tabName(path),path:tabName(path),home:path==='home://',epoch:token,
      status:trim(status),crumbs,layout:G.layout||'details',count:entries.length,selected:chosen.length,
      dragItems:dragPage(0,10),
      sort:state.sortF||G.sortField||'name',desc:state.sortAsc===false,
      rowHeight:parseFloat(getComputedStyle(list).getPropertyValue('--row-height'))||30,
      groups:order.groups,focus:cursor>=0?order.view(cursor):null,anchor:state.lastIdx>=0?order.view(state.lastIdx):null,
      busy:state._loaded===false,empty:trim(list.querySelector('.file-list-empty,.nav-error,.error,.loading')?.textContent)||t('nav.folderEmpty'),
      cards:path==='home://'?home(bind):[]};
    const results=state._searchResult;
    // Keep IDs and the selection model tied to share paths, never to volume labels.
    const driveView=!results&&!trash&&model.layout==='details'&&!model.groups.length&&
      /^rhfiles-device:\/\/[^/]+\/[^/]+\/?$/i.test(path)&&entries.some(sharedDrive);
    if(driveView)model.layout='drives';
    const failed=list.querySelector('.navigation-error');
    if(results){
      model.home=false;
      model.cards=[];
      model.busy=false;
      model.empty=t(results.error?'search.failedTitle':'search.noResults');
      if(model.layout==='details')model.rowHeight=Math.max(model.rowHeight,44);
    }
    if(failed){
      model.home=false;
      model.count=0;
      model.busy=false;
      model.selected=0;
      model.layout='details';
      model.groups=[];
      model.focus=null;
      model.anchor=null;
      chosen.length=0;
    }
    if(trash&&!failed){
      model.layout='recycle';
      model.rowHeight=43;
      model.sort=trash.sort;model.desc=trash.descending;
      model.empty=trim(list.querySelector('.recycle-empty-state h2')?.textContent)||recycleText('emptyTitle');
      model.commands=[];
      const icons={restore:'back',refresh:'refresh',empty:'trash',remove:'trash',search:'search','back-device':'devices',system:'computer'};
      for(const el of list.querySelectorAll('.recycle-browser [data-recycle-control]')){
        const key=el.dataset.recycleControl;
        if(!visible(el)||!['restore','keep','restore-all','empty','remove','all','search','sort','direction','system','refresh','back-device'].includes(key))continue;
        const label=key==='all'?recycleText('all'):key==='search'?el.value||el.placeholder:key==='sort'?el.selectedOptions[0]?.text:el.textContent;
        model.commands.push({id:'trash:'+i+':'+key,title:trim(label),icon:RHWorkspaceRuntime.glyph(el,icons[key]||''),selected:!!el.checked,
          color:key==='empty'||key==='remove'?'danger':'',disabled:!!el.disabled});
      }
      const notices=recycleNotices(trash);
      if(notices.length){
        const error=trash.error||trash.report?.error||trash.report?.failed?.length;
        model.commands.push({id:'trash:'+i+':notice',title:trim(notices.join(' · ')).slice(0,480),
          sub:recycleText('details')+' ›',color:error?'danger':'accent'});
      }
    }
    const previous=positions.get(tab);
    const columns=new Map();
    let strip;
    if(model.layout==='columns'&&!model.home){
      const nodes=[...list.querySelectorAll('.column-col')];
      const last=nodes.at(-1);
      const capacity=Math.min(6,Math.max(1,Math.floor(list.clientWidth/220)));
      strip=strips.get(list);
      if(!strip||strip.last!==last){
        strip={last,first:Math.max(0,nodes.length-capacity)};
        strips.set(list,strip);
      }
      strip.first=Math.min(strip.first,Math.max(0,nodes.length-capacity));
      model.earlier=strip.first>0;model.later=strip.first+capacity<nodes.length;
      model.columns=nodes.slice(strip.first,strip.first+capacity).map(node=>{
        const id=String(idOf(node)),data=node._workspaceState?.entries||[];
        const old=columnViews.get(node);
        const nested=activeColumnSelection(state);
        const focus=nested?.column===node?nested.state.lastIdx:node===nodes[0]?state.lastIdx:-1;
        const reveal=focus>=0&&focus!==old?.focus?focus:null;
        const start=Math.max(0,Math.min(old?.start||0,Math.max(0,data.length-1))-48);
        const end=Math.min(data.length,Math.max(start+160,(old?.end||0)+64),start+4096);
        const rows=Array.from({length:end-start},(_,n)=>{
          const index=start+n,file=data[index],folder=!!file.is_dir;
          const selected=nested?nested.column===node&&nested.state.sel.has(index):node===nodes[0]&&sel.has(index);
          return driveRow(file,index,selected)||{index,name:file.name,folder,icon:file.is_recycle_entry?'trash':icon(file.name,folder),selected};
        });
        columns.set(id,{node,start,end,focus,data,paths:data.slice(start,end).map(f=>f.path)});
        return {id,count:data.length,rows,offset:old?.offset||0,reveal,
          title:trim(node.querySelector('.column-heading')?.textContent),error:trim(node.querySelector('.column-error')?.textContent)};
      });
    }
    function columnScroll(view){
      const column=columns.get(view.id.split(':')[2]);
      if(!column)return;
      columnViews.set(column.node,{start:view.start,end:view.end,offset:view.offset,focus:column.focus});
      if(view.start<column.start||view.end>column.end)RHWorkspace.invalidate();
    }
    if(previous?.path===path && previous.layout===model.layout &&
       (previous.epoch!==token || previousTab!==tab))model.resetScroll=previous.offset;
    const reveal=state._workspaceReveal;
    if(Number.isInteger(reveal)){model.reveal=Math.max(0,order.view(reveal));delete state._workspaceReveal;}
    const current=()=>state===paneAt(i)&&tab===tabAt(i)&&path===String(state.path||'')&&token===epoch(state,i);
    const mode=getIconMode();
    const graphics=new Map(),systemRows=new Map();
    function driveRow(file,index,selected){
      const drive=sharedDrive(file);
      if(!drive)return null;
      const space=drive.space;
      return {index,name:drive.name,icon:'drive',folder:true,selected,
        detail:space?.summary||(_lang.startsWith('zh')?'容量未知':'Capacity unavailable'),badge:space?String(space.percent):'',
        size:space?fmtSize(file.free_bytes):'',kind:space?fmtSize(file.total_bytes):'',
        cut:G.clipboard?.op==='cut'&&!!G.clipboard.paths?.has(file.path)};
    }
    function row(file,index){
      const drive=driveRow(file,index,sel.has(order.original(index)));
      if(drive)return drive;
      const folder=!!file.is_dir;
      const kind=file.is_recycle_entry?'trash':icon(file.name,folder);
      const media=folder||kind==='image'||kind==='video';
      let thumb=media&&['cards','thumbnails'].includes(model.layout)&&!state.archivePath&&
        !file.is_recycle_entry?'f:'+token+':'+index:'';
      if(!thumb&&!trash&&!file.is_recycle_entry){
        const system=mode==='system'||(mode==='mixed'&&(IS_MAC&&folder&&/\.app$/i.test(file.name)||!folder&&!_preferBuiltinOverSystem(file)));
        if(system&&!state.archivePath&&!file.is_recycle_entry){
          const key=systemIconCacheKey(file,16);
          if(!systemRows.has(key))systemRows.set(key,index);
          thumb='system:'+token+':'+systemRows.get(key)+':'+mode;
        }else{
          const svg=mode==='fluent'?_fluentIcon(file,false):_builtinIcon(file,false);
          if(!graphics.has(svg))graphics.set(svg,RHWorkspaceRuntime.glyph(svg,kind));
          const id=graphics.get(svg);if(id.startsWith('glyph:'))thumb=id;
        }
      }
      const size=String(file.size_display||(folder?'':fmtSize(file.size||0)));
      const modified=trash?(file.modified_ts?new Date(file.modified_ts).toLocaleString(_lang==='zh'?'zh-CN':_lang,{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'—'):formatFileDate(file.modified_ts,file.modified)||'';
      return {index,name:String(file.name),kind:String(fileTypeLabel(file)||''),folder,icon:kind,thumb,size,
        created:String(formatFileDate(file.created_ts,file.created)||''),modified:String(modified),
        detail:results&&file.path?displayPath(parentFolderPath(file.path)):trash?String(file.original_path||'').replace(/[\\/][^\\/]*$/,''):folder?String(modified):[size,modified].filter(Boolean).join(' · '),selected:sel.has(order.original(index)),
        hidden:!!(file.is_hidden||file.hidden),cut:G.clipboard?.op==='cut'&&!!G.clipboard.paths?.has(file.path),
        badge:String(file.git_status||'')};
    }
    async function image(key){
      const index=Number(key.split(':')[2]),file=entries[order.original(index)];
      if(!current()||!file)return '';
      if(key.startsWith('system:')){
        const data=await getSystemIcon(file,16);
        if(data)return data;
        const glyph=RHWorkspaceRuntime.glyph(_builtinIcon(file,false),'file');
        return RHWorkspaceRuntime.glyphImage(glyph);
      }
      const cacheKey=thumbnailCacheKey(file);
      if(_thumbCache.has(cacheKey))return _thumbCache.get(cacheKey);
      const result=await readListThumbnail({file,path:file.path,containers:[list]});
      if(result&&current()){
        _thumbCache.set(cacheKey,result);
        while(_thumbCache.size>256)_thumbCache.delete(_thumbCache.keys().next().value);
      }
      return result;
    }
    function select(indices,anchor,index){
      if(!current())return;
      if(typeof resetTypeSearch==='function')resetTypeSearch();
      focusPane(i);
      delete state._columnSelection;
      state.sel=new Set(indices.filter(j=>j>=0&&j<entries.length).map(order.original));state.lastIdx=order.original(anchor??-1);state._keyboardRange=null;
      focus.set(state,{selection:state.sel,entries,index:order.original(index??-1)});
      if(trash){recyclePaint(state);return;}
      list.querySelectorAll('[data-index]').forEach(el=>el.classList.toggle('selected',state.sel.has(Number(el.dataset.index))));
      updateStatus(state,i?'right-status-count':'status-count',i?null:'status-selection');
      void updatePreviewForSelection();
      if(typeof fileChoiceRefreshSelection==='function')fileChoiceRefreshSelection();
    }
    async function action(a){
      const [what,,key]=a.id.split(':');
      // A background rescan can replace entries while a click is in flight.
      // Tab IDs are stable across that replacement. Row positions are not.
      if(what==='tab'){
        const id=Number(key);
        if(!(right?G.rpTabs:G.tabs).some(t=>t.id===id))return;
        if(a.kind==='middle')return closeTab(id,right);
        if(a.kind==='context')return showTabContextMenu(a.x,a.y,id,right);
        if(a.kind==='detach')return detachWorkspaceTab(id,right,a.x,a.y);
        if(a.kind==='drop'){
          const [dest,which,target]=a.target.split(':');
          if(dest==='tab'&&Number(which)===i&&id!==Number(target)){
            const all=right?G.rpTabs:G.tabs;
            const after=all.findIndex(v=>v.id===id)<all.findIndex(v=>v.id===Number(target));
            if(reorderTabsByDrop(all,id,Number(target),after)){right?renderRightTabs():renderTabs();saveTabState();}
          }
          return;
        }
        return right?switchRightTab(id):switchTab(id);
      }
      if(what==='tabclose')return closeTab(Number(key),right);
      if(what==='newtab')return addTab(undefined,right);
      if(what==='tablist'){
        const items=tabs.map(tab=>({label:tab.title,action:()=>{
          const id=Number(tab.id.split(':')[2]);
          if((right?G.rpTabs:G.tabs).some(t=>t.id===id))return right?switchRightTab(id):switchTab(id);
        }}));
        items.push({label:t('nav.newTab'),action:()=>addTab(undefined,right)});
        return showMenuAt(a.x,a.y,items);
      }
      if(!current())return;
      if(failed&&['file','selection','blank','sort','column'].includes(what))return;
      focusPane(i);
      if(what==='column-nav'&&strip){
        strip.first=Math.max(0,strip.first+(key==='back'?-1:1));return;
      }
      if(what==='column'){
        const view=columns.get(key),col=view?.node;
        if(!col||!list.contains(col)||view.data!==col._workspaceState?.entries)return;
        const index=Number(a.id.split(':')[3]);
        const node=col.children[index+1];
        const path=view.paths[index-view.start];
        if(!node||!path||node.dataset.path!==path||view.data[index]?.path!==path||Number(node.dataset.columnIndex)!==index)return;
        if(a.kind==='open')return node.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true}));
        return displayChoice(node,a);
      }
      if(trash){
        if(what==='trash-check'){
          if(a.kind!=='click'||recycleBusy||trash.loading||!sameSelection())return;
          const index=Number(key);
          if(!entries[index])return;
          const next=new Set(chosen);if(!next.delete(index))next.add(index);
          select([...next],index,index);
          return;
        }
        if(what==='trash'){
          if(key==='notice'){
            if(a.kind==='click'&&recycleNotices(trash).length)return openRecycleResults(state);
            return;
          }
          const element=recycleControl(recycleRoot(state),key);
          if(!element||element.disabled||a.kind!=='click')return;
          if(key==='search')return startFilter(i,tab,state,element);
          if(key==='sort')return showMenuAt(a.x,a.y,[...element.options].map(o=>({label:o.text,action:()=>recycleSetSort(o.value,trash.descending,state)})));
          element.click();return;
        }
        if(what==='sort')return recycleSetSort(key,trash.sort===key?!trash.descending:key==='size'||key==='deletedAt',state);
        if(['file','selection','blank'].includes(what)){
          if(recycleBusy||trash.loading||a.kind==='drop'||a.kind==='drag')return;
          if(what==='blank')select([],null,null);
          else if(a.indices)select(a.indices,a.anchor,a.focus);
          if(a.kind==='context')return recycleShowMenu(a.x,a.y,state);
          if(a.kind==='open'&&what==='file'&&entries[Number(key)])return recycleInspect(entries[Number(key)],state);
          return;
        }
      }
      if(what==='address')return enterEditMode(right);
      if(what==='favorite')return toggleCurrentFolderFavorite(right,new MouseEvent('click'));
      if(what==='nav')return ({
        back:goBack,forward:goForward,up:goUp,home:()=>right?rpNavigateTo('home://'):navigateTo('home://')
      })[key]?.();
      if(what==='sort'){
        if(!right)return sortBy(key);
        return paneSortBy('right',key);
      }
      if(what==='blank'){
        if(a.kind!=='drop')select([],null,null);
        if(a.kind==='context')showBlankListContextMenu(a.x,a.y,right);
        return;
      }
      if(what==='file'||what==='selection'){
        const index=order.original(Number(key));
        if(what==='file'&&!entries[index])return;
        if(a.indices)select(a.indices,a.anchor,a.focus);
        if(a.kind==='context')return showContextMenu(a.x,a.y,right);
        if(a.kind==='open')return activateEntry(entries[index],right,index);
        if(a.kind==='middle'&&entries[index]?.is_dir)return addTab(entries[index].path,right);
        if(a.kind==='drop'){
          const [kind,side,to]=a.target.split(':');
          const dest=paneAt(Number(side));
          if(!dest||!['file','blank','tab'].includes(kind))return;
          const dir=kind==='file'?entryAt(Number(side),Number(to)):null;
          if(kind==='file'&&!dir)return;
          const destPath=kind==='tab'?(Number(side)?getRightTab(Number(to)):getTab(Number(to)))?.path:dir?.is_dir?dir.path:dest.path;
          if(!destPath||destPath==='home://'||isRecyclePath(destPath)||windowsPathKey(destPath)===windowsPathKey(state.path))return;
          const sources=state.sel.has(index)?[...state.sel].map(j=>entries[j]?.path):[entries[index].path];
          const destKey=windowsPathKey(destPath);
          if(!sources.length||sources.some(path=>{
            if(!path)return true;
            const source=windowsPathKey(path);
            return source===destKey||destKey.startsWith(source+'/')||destKey.startsWith(source+'\\');
          }))return;
          return handleRhfilesFileDrop({paths:sources},destPath,destPath===dest.path?dest.entries:[],!!Number(side),a.ctrl?'copy':'move');
        }
      }
    }
    function externalPaths(row,count){
      if(trash||state.archivePath||!current()||!sameSelection())return null;
      const index=order.original(row);
      const source=entries[index];
      if(!source)return null;
      const indices=sel.has(index)?Array.from(sel):[index];
      if(indices.length!==count||indices.some(i=>!entries[i]?.path||entries[i].is_recycle_entry||entries[i].archive_entry))return null;
      return indices.map(i=>entries[i].path);
    }
    return {model,current,sameSelection,entries,tab,state,chosen,action,image,columnScroll,dragPage,externalPaths,viewIndex:order.view,rows:(start,end)=>Array.from({length:end-start},(_,j)=>row(entries[order.original(start+j)],start+j)),
      save(scroll){positions.set(tab,{path,epoch:token,offset:scroll.offset,layout:model.layout});}};
  }
  return {read,sidebar,active,displayChoice,filterInput,endFilter};
})();
