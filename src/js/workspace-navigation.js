// Native hit regions can differ from the DOM after tab wrapping or in a
// split. Cache only the header geometry for the current workspace layout.
const desktopWorkspaceNavigation=(()=>{
  let geometry='',regions=null,point=null,hover=null,timer=0;
  const inRect=(p,b)=>p.x>=b.x&&p.y>=b.y&&p.x<b.x+b.w&&p.y<b.y+b.h;
  const tabNode=(right,id)=>document.querySelector('#'+(right?'right-':'')+'tab-bar .tab[data-tab-id="'+id+'"]');
  function clear(){
    point=null;
    if(timer)clearTimeout(timer);
    timer=0;
    if(hover)hideTabPreview();
    hover=null;
  }
  function reset(){
    clear();
    regions=null;
    geometry='';
    if(_bcMenu)hideDropdown();
  }
  function layout(model){
    const stamp=JSON.stringify([innerWidth,innerHeight,devicePixelRatio,model.rows,model.ratio,
      model.panes.map(p=>p.tabs?.map(t=>[t.id,t.title,t.icon,t.selected]))]);
    if(stamp!==geometry){reset();geometry=stamp;}
    if(_bcMenu&&!_bcMenu.current())hideDropdown();
    if(hover&&!hover.node.isConnected)clear();
  }
  function inspect(){
    return regions??=RHWorkspace.inspect().then(hits=>hits.filter(h=>/^(?:tab|address|crumb-menu):/.test(h.id)));
  }
  async function preview(right,id,rect){
    const node=tabNode(right,id);
    if(!node)return;
    if(!window.RHWorkspace?.active())return showTabPreview(node);
    if(!rect){
      const current=inspect();
      rect=(await current).find(h=>h.id==='tab:'+Number(right)+':'+id)?.rect;
      if(current!==regions||!rect||!node.isConnected)return;
    }
    hover={node,rect};
    return showTabPreview(node,{top:rect.y,bottom:rect.y+rect.h,left:rect.x});
  }
  function pointer(e){
    if(e.type!=='pointermove'||e.pointerType!=='mouse'||e.buttons||_bcMenu){clear();return;}
    if(hover&&inRect({x:e.clientX,y:e.clientY},hover.rect))return;
    clear();
    const position=point={x:e.clientX,y:e.clientY};
    const pending=inspect();
    pending.then(hits=>{
      if(position!==point||pending!==regions)return;
      const hit=hits.find(h=>h.id.startsWith('tab:')&&inRect(position,h.rect));
      if(!hit)return;
      const [,pane,id]=hit.id.split(':').map(Number);
      const node=tabNode(pane===1,id);
      if(!node)return;
      hover={node,rect:hit.rect};
      timer=setTimeout(()=>{
        timer=0;
        if(position===point&&node.isConnected&&window.RHWorkspace?.active()&&!_bcMenu)
          void preview(pane===1,id,hit.rect).catch(clear);
      },300);
    }).catch(clear);
  }
  function menu(right,index){
    const prefix=right?'right-':'';
    const crumb=document.getElementById(prefix+'breadcrumb').querySelectorAll('.bc-item')[index];
    const sep=crumb?.nextElementSibling;
    if(!sep?.matches('.bc-sep[data-path]'))return;
    clear();
    // A directory can change while the tab strip stays exactly the same.
    // Read fresh anchor bounds before displaying the asynchronously read list.
    const placement=window.RHWorkspace?.active()?RHWorkspace.inspect().then(hits=>{
      const i=Number(right);
      const trigger=hits.find(h=>h.id==='crumb-menu:'+i+':'+index)?.rect;
      const bar=hits.find(h=>h.id==='address:'+i)?.rect;
      if(trigger&&bar&&window.RHWorkspace?.active())return {bar,trigger};
    }):null;
    return showBcDropdown(sep.dataset.path,sep,prefix+'bc-dropdown',right,placement);
  }
  function layer(add){
    if(_bcMenu?.dropdown.classList.contains('show')){
      add(_bcMenu.dropdown,'card');
      return 'breadcrumb-menu';
    }
    if(hover&&_previewEl?.classList.contains('visible')){
      add(_previewEl,'card',true);
      return 'tab-preview';
    }
    return '';
  }
  // Carry the split through this window's Cordis reload only. Do not infer
  // visibility from saved right tabs: a closed pane retains its tabs too.
  const splitKey='rhfiles.cordis.split';
  function saveForUpdate(){
    saveTabState();
    try{
      sessionStorage.removeItem(splitKey);
      if(G.dualOn)sessionStorage.setItem(splitKey,JSON.stringify({
        window:G.windowLabel,left:G.activeTab,right:G.activeRpTab,focus:G.lastActivePane
      }));
    }catch{ /* Disabled session storage must not block the update. */ }
  }
  function restoreSplit(){
    let saved;
    try{
      const data=sessionStorage.getItem(splitKey);
      if(!data)return;
      sessionStorage.removeItem(splitKey);
      if(!new URL(location.href).searchParams.has('rhfiles-revision'))return;
      saved=JSON.parse(data);
    }catch{return;}
    if(!G.rpInitialized||!saved||saved.window!==G.windowLabel||
       saved.left!==G.activeTab||saved.right!==G.activeRpTab)return;
    G.lastActivePane=saved.focus==='right'?'right':'left';
    if(!G.dualOn)toggleDualPane(true);
    else updatePaneFocusUI();
  }
  function install(){
    restoreSplit();
    for(const event of ['blur','resize'])RHFilesUI.listen(window,event,reset,undefined,'workspace.navigation.'+event);
    for(const event of ['wheel','keydown','pointerdown','dragstart'])RHFilesUI.listen(document,event,clear,{capture:true},'workspace.navigation.'+event);
  }
  return {pointer,layout,layer,clear,reset,preview,menu,install,saveForUpdate,
    active:()=>!!(_bcMenu||hover)};
})();
