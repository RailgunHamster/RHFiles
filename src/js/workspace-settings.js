/* Presentation adapter for settings. Bind only to live controls on the open
 * page. Credentials and connection forms stay entirely inside their editors. */
const desktopWorkspaceSettings = (() => {
  'use strict';
  const {trim,visible}=RHWorkspaceRuntime;
  const dialog=()=>document.getElementById('settings-dialog');
  const page=()=>dialog()?.querySelector('.settings-page.active');
  const icons={general:'settings',appearance:'theme',files:'folderLine',preview:'preview',search:'search',
    integration:'branch',updates:'download',lan:'devices',shortcuts:'list',data:'storage',plugins:'grid',sync:'cloud'};
  const implemented=new Set(['general','plugins','preview','data','search']);
  let popup=null,editing=null,restoreOffset=null;
  function open() {
    if(!visible(dialog())){popup=null;editing=null;restoreOffset=null;return false;}
    const body=page();
    if(!body||!implemented.has(body.dataset.settingsPage))return false;
    // A horizontal or independently scrolling navigation rail needs the live
    // scroller. Use the same GPU projection as the network settings in that case.
    const nav=dialog().querySelector('.settings-nav');
    if(!nav||innerWidth<=760||nav.scrollHeight>nav.clientHeight+1)return false;
    if(editing&&document.activeElement===editing)return false;
    if(body.querySelector('input[type=password],iframe,video,canvas,textarea,.shortcut-editor'))return false;
    return true;
  }
  function dismiss(){
    if(popup){popup=null;return;}
    editing=null;closeSettings();
  }
  function snapshot(bind) {
    const parent=dialog(),body=page(),section=body.dataset.settingsPage;
    const items=[],add=(aux,title,m={})=>items.push({aux,title:trim(title),...m});
    for(const el of parent.querySelectorAll('.settings-nav-item')){
      const key=el.dataset.settingsSection;
      add('section',el.textContent,{id:bind('settings-section:'+key,el),icon:RHWorkspaceRuntime.glyph(el,icons[key]||'settings',getComputedStyle(el).color),selected:section===key});
    }
    if(popup&&(!body.contains(popup.element)||popup.element.disabled))popup=null;
    if(popup){
      const {element,x,y,label}=popup;
      const choices=element.tagName==='SELECT'?[...element.options].map(o=>({title:trim(o.text),value:o.value,disabled:o.disabled})):
        Array.from({length:Math.floor((Number(element.max)-Number(element.min))/Number(element.step||1))+1},(_,i)=>{
          const value=String(Number(element.min)+i*Number(element.step||1));
          return {title:value+(element.id.includes('volume')?'%':''),value};
        });
      return {kind:'menu',title:label,items:choices.map((c,i)=>({id:bind('choice:'+i,{element,value:c.value}),title:c.title,disabled:!!c.disabled,selected:element.value===c.value})),x,y};
    }
    const header=body.querySelector('.settings-page-header');
    add('heading',header.querySelector('h2')?.textContent);
    add('help',header.querySelector('p')?.textContent);
    if(section==='plugins'){
      const root=body.querySelector('#plugin-status');
      if(!root.querySelector('.plugin-group'))add('help',root.textContent);
      for(const node of root.querySelectorAll('h3,h4,li[data-plugin],p')){
        if(node.tagName!=='LI'){add(node.tagName==='P'?'help':'heading',node.textContent);continue;}
        const toggle=node.querySelector('button');
        const title=[node.dataset.plugin,...[...node.querySelectorAll('small')].map(x=>trim(x.textContent))].join('   ·   ');
        if(toggle)add('button',title,{sub:trim(toggle.textContent),id:bind('plugin-toggle:'+node.dataset.plugin,toggle),disabled:toggle.disabled});
        else add('status',title);
      }
    }else{
      const controls=new Set();
      for(const el of body.querySelectorAll('.settings-card-title,.settings-card-description,.settings-feature-note,.settings-row,button,[role=status]')){
        if(!visible(el)||controls.has(el))continue;
        if(el.classList.contains('settings-card-title')){add('heading',el.textContent);continue;}
        const row=el.classList.contains('settings-row');
        const fields=row?[...el.querySelectorAll('input,select,button')].filter(visible):el.matches('button')?[el]:[];
        if(!fields.length){
          const text=trim(el.textContent);
          if(text)add('help',text);
          continue;
        }
        const label=trim(el.querySelector('label')?.textContent);
        for(const control of fields){
          controls.add(control);
          const isButton=control.tagName==='BUTTON';
          const aux=control.type==='checkbox'?'toggle':control.tagName==='SELECT'||control.type==='range'?'select':isButton?'button':'edit';
          const sub=control.tagName==='SELECT'?control.selectedOptions[0]?.text:control.type==='range'?
            String(control.value)+(control.id.includes('volume')?'%':''):isButton?control.textContent:'';
          const key=control.id||section+'-'+items.length;
          add(aux,label||control.title||control.getAttribute('aria-label')||'',{
            sub:trim(sub),id:bind('setting:'+key,control),selected:!!control.checked,disabled:!!control.disabled});
        }
      }
    }
    for(const el of parent.querySelectorAll('.settings-dialog-actions button')){
      if(visible(el))add('footer',el.textContent,{id:bind('settings-footer:'+items.length,el),selected:el.classList.contains('primary')});
    }
    // Share the actual frame and tab hit boxes with projected sections. In
    // particular, do not approximate the height with a percentage of the screen.
    const itemRects=['.settings-dialog-box','#settings-content','.settings-close','.settings-footer-primary']
      .map(selector=>parent.querySelector(selector)).concat([...parent.querySelectorAll('.settings-nav-item')])
      .map(el=>{const {x,y,width:w,height:h}=el.getBoundingClientRect();return {x,y,w,h};});
    return {kind:'settings',title:trim(parent.querySelector('#settings-dialog-title').textContent),subtitle:trim(parent.querySelector('.settings-subtitle')?.textContent),items,itemRects};
  }
  async function activate(a,entry){
    if(a.kind!=='click')return;
    if(a.id==='dismiss')return dismiss();
    if(a.id.startsWith('choice:')){
      const {element,value}=entry||{};
      if(!popup||popup.element!==element||!page()?.contains(element)||element.disabled)return;
      popup=null;
      if(element.value!==value){
        element.value=value;
        for(const event of ['input','change'])element.dispatchEvent(new Event(event,{bubbles:true}));
      }
      return;
    }
    if(!entry||!dialog().contains(entry)||!visible(entry)||entry.disabled)return;
    if(entry.matches('select,input[type=range]')){
      if(entry.type==='range'&&!(Number(entry.step)>0&&(Number(entry.max)-Number(entry.min))/Number(entry.step)<=100)){
        return edit(entry);
      }
      popup={element:entry,x:a.x-150,y:a.y+8,label:trim(entry.closest('.settings-row')?.querySelector('label')?.textContent)};
      restoreOffset=window.RHWorkspace.state().scrolls.find(s=>s.id==='overlay')?.offset||0;
      return;
    }
    if(entry.matches('input:not([type=checkbox])'))return edit(entry);
    entry.click();
  }
  async function edit(el){
    editing=el;
    await RHWorkspace.suspend();
    el.scrollIntoView({block:'center'});el.focus();
  }
  function present(){
    if(!popup&&restoreOffset!==null){
      const offset=restoreOffset;restoreOffset=null;
      if(offset&&open())RHWorkspace.scroll('overlay',offset);
    }
  }
  // Sections projected from HTML draw a synthetic thumb. Keep a single
  // scroll owner for input, geometry, hit tests and the native scene.
  function installScroll(api){
    const el=document.getElementById('settings-content');
    if(!el)return;
    const active=()=>api.active()&&!open()&&visible(el);
    const nav=document.getElementById('settings-nav');
    // In a narrow window the rail becomes a horizontal tab strip. A normal
    // mouse wheel would otherwise leave the last settings tabs unreachable.
    if(nav)RHFilesUI.listen(nav,'wheel',e=>{
      if(e.defaultPrevented||e.ctrlKey||e.shiftKey||e.deltaX||!e.deltaY||
         nav.scrollWidth<=nav.clientWidth+1||!active())return;
      e.preventDefault();e.stopPropagation();
      nav.scrollLeft+=e.deltaY*(e.deltaMode===1?30:e.deltaMode===2?nav.clientWidth:1);
      api.invalidate();
    },{passive:false},'workspace.settings.nav-wheel');
    const on=(name,fn)=>RHFilesUI.listen(el,name,fn,{capture:true,passive:false},'workspace.settings.'+name);
    const move=value=>{el.scrollTop=value;api.invalidate();};
    let drag=null,wheel=null;
    on('wheel',e=>{
      if(e.defaultPrevented||e.ctrlKey||e.shiftKey||!e.deltaY||!active())return;
      const unit=e.deltaMode===1?30:e.deltaMode===2?el.clientHeight:1;
      // Give nested text areas, logs and lists first refusal.
      for(let n=e.target;n&&n!==el;n=n.parentElement){
        if(n.scrollHeight>n.clientHeight&&/(auto|scroll)/.test(getComputedStyle(n).overflowY)&&
          (e.deltaY<0?n.scrollTop>0:n.scrollTop+n.clientHeight<n.scrollHeight-1))return;
      }
      e.preventDefault();e.stopPropagation();
      // WebView2 rounds scrollTop to device pixels. Keep subpixel trackpad
      // motion within this page, but never carry it across a tab or a drag.
      const owner=page(),top=el.scrollTop,max=el.scrollHeight-el.clientHeight;
      const carry=wheel?.owner===owner&&wheel.top===top?wheel.rest:0;
      const requested=Math.max(0,Math.min(max,top+carry+unit*e.deltaY));
      move(requested);
      wheel={owner,top:el.scrollTop,rest:requested-el.scrollTop};
    });
    on('pointerdown',e=>{
      if(e.button!==0||e.pointerType!=='mouse'||drag||!active())return;
      const b=el.getBoundingClientRect(),max=el.scrollHeight-el.clientHeight;
      if(max<=1||e.clientX<b.right-12)return;
      const track=el.clientHeight-6,h=Math.max(18,track*el.clientHeight/el.scrollHeight);
      const travel=track-h;
      if(travel<=0)return;
      const y=e.clientY-b.top-3,top=travel*el.scrollTop/max;
      e.preventDefault();e.stopPropagation();el.setPointerCapture(e.pointerId);
      const grip=y>=top&&y<=top+h?y-top:h/2;
      wheel=null;
      drag={id:e.pointerId,origin:b.top+3+grip,scale:max/travel};
      move((e.clientY-drag.origin)*drag.scale);
    });
    on('pointermove',e=>{
      if(drag?.id!==e.pointerId)return;
      if(!active()||!e.buttons){drag=null;return;}
      e.preventDefault();e.stopPropagation();
      move((e.clientY-drag.origin)*drag.scale);
    });
    for(const event of ['pointerup','pointercancel','lostpointercapture'])on(event,e=>{
      if(drag?.id===e.pointerId)drag=null;
    });
  }
  return {open,snapshot,activate,present,installScroll};
})();
