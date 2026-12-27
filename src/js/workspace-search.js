// Keep the platform input method and accessibility tree. The search field,
// popover and error actions are painted by the same native scene as the files.
const desktopWorkspaceSearch=(()=>{
  'use strict';
  const $=id=>document.getElementById(id);
  const {visible}=RHWorkspaceRuntime;
  const focused=()=>document.activeElement===$('filter-input');
  const helpOpen=()=>visible($('search-help-popover'));
  const active=()=>focused()||helpOpen();
  let layout=null;
  function reset(){
    layout?.box.classList.remove('workspace-search');
    layout=null;
  }
  function close(){
    reset();
    for(const item of document.querySelectorAll('.workspace-search-failure'))item.classList.remove('workspace-search-failure');
  }
  function align(){
    if(!active()){reset();return false;}
    const box=$('filter-input').closest('.search-box');
    const key=[innerWidth,innerHeight,devicePixelRatio,G.dualOn,$('tab-bar').offsetHeight,G.tabs.length].join('/');
    if(key!==layout?.key){
      reset();
      const target=layout={key,box};
      RHWorkspace.inspect().then(hits=>{
        if(target!==layout||!active())return;
        const rect=hits.find(h=>h.id==='search')?.rect;
        const end=hits.find(h=>h.id==='search:scope')?.rect.x;
        if(!rect||end==null){reset();return;}
        const inset=rect.w<210?2:25;
        const values={left:rect.x+inset,top:rect.y,width:Math.max(1,end-rect.x-inset-3),
          height:rect.h,right:Math.max(6,innerWidth-rect.x-rect.w)};
        for(const [name,value] of Object.entries(values))box.style.setProperty('--query-'+name,value+'px');
        box.classList.add('workspace-search');
        target.ready=true;
        RHWorkspace.invalidate();
      }).catch(()=>{if(layout===target)reset();});
    }
    return layout?.ready;
  }
  function layers(add,scrolls){
    let kind='';
    for(const i of G.dualOn?[0,1]:[0]){
      const panel=$(i?'right-file-list':'file-list').querySelector('.navigation-error');
      const rect=panel&&scrolls.find(view=>view.id==='files:'+i)?.rect;
      if(!rect)continue;
      if(panel._searchBounds!==JSON.stringify(rect)||!panel.classList.contains('workspace-search-failure')){
        panel._searchBounds=JSON.stringify(rect);
        for(const [name,value] of Object.entries({left:rect.x,top:rect.y,width:rect.w,height:rect.h})){
          panel.style.setProperty('--failure-'+name,value+'px');
        }
        panel.classList.add('workspace-search-failure');
      }
      add(panel,'card');
      kind=panel.matches('.search-error-state')?'search-failure':'navigation-failure';
    }
    if(align()){
      if(focused()){add($('filter-input'),'input');kind||='search-editor';}
      if(helpOpen()){add($('search-help-popover'),'card');kind='search-help';}
    }
    const hud=document.querySelector('.type-search-hud');
    if(visible(hud)){add(hud,'card',true);kind='type-search';}
    return kind;
  }
  function activate(a){
    if(a.id==='search'){
      const input=$('filter-input');
      input.focus({preventScroll:true});
      input.select();
      return;
    }
    const key=a.id.split(':')[1];
    const btn=$('btn-search-'+key);
    if(!btn||btn.disabled)return;
    btn.click();
    if(key!=='help')$('filter-input').focus({preventScroll:true});
  }
  return {active,focused,helpOpen,close,layers,activate};
})();
