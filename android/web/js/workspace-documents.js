/* Shared Cordis document adapter. The DOM supplies the accessible control
 * tree, geometry and platform image codecs. egui paints text, controls and
 * clipped texture quads on the same native surface as the file list.
 * No document screenshots, filesystem handles or URLs in the draw protocol. */
(function(root){
  'use strict';
  const {glyph,glyphImage}=root.RHWorkspaceRuntime;
  const box=(x,y,w,h)=>({x,y,w:Math.max(0,w),h:Math.max(0,h)});
  const cut=(a,b)=>box(Math.max(a.x,b.x),Math.max(a.y,b.y),Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x),Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));
  const positive=b=>b.w>.01&&b.h>.01;
  const color=(value,opacity=1)=>{
    const match=value?.match(/^rgba?\(([^)]+)\)/);
    if(!match)return '';
    const [r,g,b,a=1]=match[1].split(/[\s,\/]+/).map(Number);
    if(!(a*opacity>0))return '';
    return '#'+[r,g,b,255*a*opacity].map(c=>Math.round(Math.max(0,Math.min(255,c))).toString(16).padStart(2,'0')).join('');
  };
  const visible=el=>el&&!el.hidden&&el.getClientRects().length>0;
  const measure=document.createElement('canvas');
  const sources=new WeakMap();
  const session=crypto.getRandomValues(new Uint32Array(2)).join('-');
  let serial=0;
  function identity(image) {
    const src=image.currentSrc||image.src;
    let record=sources.get(image);
    if(!record||record.url!==src||record.w!==image.naturalWidth||record.h!==image.naturalHeight){
      record={url:src,id:session+'-'+(++serial),w:image.naturalWidth,h:image.naturalHeight};
      sources.set(image,record);
    }
    return record;
  }
  // Only materialize a requested tile, never the full original. One texel
  // of overlap on each side avoids bilinear seams on fractional DPI displays.
  async function pixels(image,record,width,height,left,top,w,h) {
    const valid=()=>image.isConnected&&record===identity(image);
    if(!valid())return null;
    const canvas=document.createElement('canvas');
    canvas.width=w;canvas.height=h;
    try{
      const ctx=canvas.getContext('2d',{alpha:true});
      ctx.imageSmoothingQuality='high';
      const sx=record.w/width,sy=record.h/height;
      ctx.drawImage(image,left*sx,top*sy,w*sx,h*sy,0,0,w,h);
      const view=ctx.getImageData(0,0,w,h).data;
      const data=new Uint8Array(view.buffer,view.byteOffset,view.byteLength);
      if(typeof data.toBase64==='function')return 'rgba8:'+w+'x'+h+','+data.toBase64();
      // Avoid a multi-megabyte string on older Android engines.
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if(!valid())return null;
      if(!blob)throw Error('Cannot encode image tile');
      return await new Promise((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(valid()?reader.result:null);
        reader.onerror=()=>reject(reader.error);
        reader.readAsDataURL(blob);
      });
    } finally {canvas.width=canvas.height=0;}
  }
  function oriented(b,turn,u,v,w,h){
    switch(turn){
      case 1:return box(b.x+(1-v-h)*b.w,b.y+u*b.h,h*b.w,w*b.h);
      case 2:return box(b.x+(1-u-w)*b.w,b.y+(1-v-h)*b.h,w*b.w,h*b.h);
      case 3:return box(b.x+v*b.w,b.y+(1-u-w)*b.h,h*b.w,w*b.h);
      default:return box(b.x+u*b.w,b.y+v*b.h,w*b.w,h*b.h);
    }
  }
  function imageBox(b,w,h,fit) {
    if(fit==='fill')return b;
    const scale=fit==='cover'?Math.max(b.w/w,b.h/h):Math.min(b.w/w,b.h/h,fit==='scale-down'?1:Infinity);
    return box(b.x+(b.w-w*scale)/2,b.y+(b.h-h*scale)/2,w*scale,h*scale);
  }
  function photo(draw,bitmaps,image,b,clip,style,opacity,ratio) {
    if(!image.complete||!image.naturalWidth||!image.naturalHeight||!positive(b))return false;
    const record=identity(image),{w,h}=record;
    const matrix=style.transform!=='none'?new DOMMatrixReadOnly(style.transform):null;
    const turn=matrix?(Math.round(Math.atan2(matrix.b,matrix.a)*2/Math.PI)+4)%4:0;
    const area=imageBox(b,turn%2?h:w,turn%2?w:h,style.objectFit);
    clip=cut(cut(clip,b),area);if(!positive(clip))return true;
    const alpha=Math.round(255*Math.min(1,opacity));
    // Use discrete levels so a pan, pinch or animated page turn usually needs
    // geometry alone. Keep full resolution available when zoomed in.
    const desired=Math.min(1,Math.max((turn%2?area.h:area.w)*ratio/w,(turn%2?area.w:area.h)*ratio/h));
    const level=Math.max(0,Math.ceil(-Math.log2(desired)-.34));
    const width=Math.max(1,Math.ceil(w/2**level)),height=Math.max(1,Math.ceil(h/2**level));
    const source=oriented(box(0,0,width,height),(4-turn)%4,(clip.x-area.x)/area.w,(clip.y-area.y)/area.h,clip.w/area.w,clip.h/area.h);
    const size=640;
    const add=(key,dest,uv,...params)=>{
      if(!positive(cut(clip,dest)))return;
      if(!bitmaps.has(key))bitmaps.set(key,()=>pixels(image,record,...params));
      draw.push({Photo:[dest,key,turn,uv,alpha]});
    };
    draw.push({Clip:clip});
    for(let y=Math.max(0,Math.floor(source.y/size)*size);y<Math.min(source.y+source.h,height);y+=size){
      for(let x=Math.max(0,Math.floor(source.x/size)*size);x<Math.min(source.x+source.w,width);x+=size){
        const cw=Math.min(width-x,size),ch=Math.min(height-y,size);
        const left=x?1:0,top=y?1:0,tw=cw+left+Number(x+cw<width),th=ch+top+Number(y+ch<height);
        const dest=oriented(area,turn,x/width,y/height,cw/width,ch/height);
        add('photo:'+record.id+':'+level+':'+x+':'+y,dest,box(left/tw,top/th,cw/tw,ch/th),width,height,x-left,y-top,tw,th);
      }
    }
    draw.push('EndClip');
    return true;
  }

  function snapshot(view,phone=false){
    const draw=[],bitmaps=new Map(),screen=box(0,0,innerWidth,innerHeight);
    const budget=phone?4400000:9600000;
    const ratio=Math.min(devicePixelRatio||1,Math.sqrt(budget/(screen.w*screen.h)));
    const fill=(b,r,bg,edge='')=>{if(positive(b)&&(bg||edge))draw.push({Box:[b,Math.max(0,Math.min(512,r||0)),bg,edge]})};
    const text=(b,label,size,ink,strong=false,align=0)=>{
      if(ink&&label&&positive(b))draw.push({Text:[b,Math.max(1,Math.min(256,size)),ink,String(label).slice(0,8192),align,strong]});
    };
    const regions=view.layers?.map(l=>l.region);
    if(!regions)fill(screen,0,view.background||'#090b0e');
    let animated=false;
    function rootLayer(node,offset,region,bg){
      const win=node.ownerDocument.defaultView;
      const rect=el=>{
        const r=el.getBoundingClientRect();
        return box(r.x+offset.x,r.y+offset.y,r.width,r.height);
      };
      function drawRun(node,clip,size,ink,bold){
        const range=node.ownerDocument.createRange(),content=node.data;
        range.selectNodeContents(node);
        const drawPart=(t,label)=>{
          const w=Math.max(0,Math.min(clip.x+clip.w,t.x+t.w+Math.min(10,size*.65))-t.x);
          if(positive(cut(t,clip)))text({...t,w},label.replace(/\s+/g,' ').trim(),size,ink,bold,-1);
        };
        const bounds=rect(range);
        if(!positive(cut(bounds,clip)))return;
        if(bounds.h<size*1.55||range.getClientRects().length<=1){
          drawPart(bounds,content);return;
        }
        // Reuse the layout engine's actual line breaks. Never flatten a
        // multiline confirmation into a single truncated row.
        let start=0;
        for(let line=0;line<96&&start<content.length;line++){
          range.setStart(node,start);
          range.setEnd(node,start+1);
          const first=rect(range);
          let low=start+1,high=content.length;
          while(low<high){
            const end=Math.ceil((low+high)/2);
            range.setEnd(node,end);
            if(rect(range).h>Math.max(first.h,size)+size*.55)high=end-1;
            else low=end;
          }
          range.setEnd(node,low);
          drawPart(rect(range),content.slice(start,low));
          start=low;
        }
      }
      function visit(el,clip,opacity,depth){
        if(el.hidden||depth>36||draw.length>=14500||el.id==='rh-workspace-input'||['SCRIPT','STYLE','NOSCRIPT','LINK','TEMPLATE','OPTION'].includes(el.tagName))return;
        const b=rect(el);
        const style=win.getComputedStyle(el);
        if(style.display==='none'||style.visibility==='hidden'||!(opacity*=Number(style.opacity)))return;
        const clipped=cut(b,clip),hasArea=positive(clipped),bound=/(hidden|clip|auto|scroll)/.test(style.overflow);
        if(!hasArea&&(bound||el.tagName==='IMG'||!el.childElementCount||el.matches('.task-card,.setting-row,.application-row')))return;
        const ink=color(style.color,opacity);
        const sz=parseFloat(style.fontSize)||14;
        const bold=Number(style.fontWeight)>=550;
        if(hasArea){
          const r=parseFloat(style.borderTopLeftRadius)||0;
          const edge=parseFloat(style.borderTopWidth)>0?color(style.borderTopColor,opacity):'';
          let bg=color(style.backgroundColor,opacity);
          if(!bg&&style.backgroundImage.includes('gradient')&&el.childElementCount)bg=el.classList.contains('preview-image-stage')?'soft':'#111720de';
          if(!el.matches('input[type=range],progress'))fill(b,r,bg,edge);
        }
        if(el.tagName==='IMG'){
          if(!photo(draw,bitmaps,el,b,clip,style,opacity,ratio)&&el.complete&&el.alt)text(clipped,el.alt,sz,ink);
          return;
        }
        if(el.localName==='svg'){
          const glyphKey=glyph(el,'image',style.color);
          if(glyphKey.startsWith('glyph:'))draw.push({Image:[b,glyphKey,'image']});
          return;
        }
        if(!hasArea&&depth>20)return;
        if(el.matches('input[type=range],progress')){
          const progress=el.tagName==='PROGRESS';
          const min=Number(el.min)||0,max=Number(el.max)||(progress?1:100);
          const f=Math.min(1,Math.max(0,(Number(el.value)-min)/(max-min||1)));
          const thumb=progress?0:Math.min(8,b.h/2);
          const bar=box(b.x+thumb,b.y+b.h/2-2,b.w-thumb*2,4);
          const accent=color(style.accentColor,opacity)||'#82b4ff';
          fill(bar,2,'#79869c80');fill({...bar,w:bar.w*f},2,accent);
          if(thumb)fill(box(bar.x+f*bar.w-thumb,bar.y+2-thumb,thumb*2,thumb*2),thumb,accent);
          return;
        }
        if(el.matches('input[type=checkbox],input[type=radio]')){
          const r=el.type==='radio'?b.h/2:3,accent=color(style.accentColor,opacity)||'#3479d7';
          fill(b,r,el.checked?accent:'',el.checked?accent:ink);
          if(el.checked)text(b,'✓',Math.min(b.w,b.h), '#ffffff',true);
          return;
        }
        if(el.matches('select,input,textarea')){
          const password=el.type==='password';
          const selected=el.selectedOptions?.[0]?.textContent;
          const raw=password?'•'.repeat(Math.min(64,el.value.length)):el.value;
          const value=selected||raw||el.placeholder,focus=el===el.ownerDocument.activeElement;
          const inset=Math.max(3,parseFloat(style.paddingLeft)||0);
          const inner=box(b.x+inset,b.y,b.w-inset*2-(el.tagName==='SELECT'?17:0),b.h);
          if(focus)fill(b,6,'','#4383db');
          if(!positive(inner))return;
          draw.push({Clip:inner});
          const x=inner.x-el.scrollLeft;
          if(focus&&el.selectionStart!=null){
            const ctx=measure.getContext('2d');
            ctx.font=style.font||sz+'px '+style.fontFamily;
            const pos=i=>x+ctx.measureText(raw.slice(0,Math.min(8192,i))).width;
            const from=pos(el.selectionStart),to=pos(el.selectionEnd);
            fill(box(from,b.y+(b.h-sz*1.25)/2,Math.max(1.3,to-from),sz*1.25),0,from===to?ink:'#4383db65');
          }
          text(box(x,inner.y,Math.max(inner.w,el.scrollWidth),inner.h),value,sz,raw||selected?ink:'#838b9b',bold,-1);
          draw.push('EndClip');
          if(el.tagName==='SELECT')text(box(b.x+b.w-20,b.y,17,b.h),'▾',sz,ink);
          return;
        }
        const trim=bound&&depth<12&&hasArea;
        if(trim){draw.push({Clip:clipped});clip=clipped;}
        const childrenRoot=el.localName==='details'&&!el.open?[el.querySelector('summary')].filter(Boolean):el.childNodes;
        if(el.localName==='summary')text(box(b.x,b.y,sz,b.h),el.parentElement.open?'▾':'▸',sz,ink);
        let children=Array.from(childrenRoot).filter(n=>n.nodeType===1||n.nodeType===3&&n.data.trim());
        if(children.length>1){
          const z=n=>n.nodeType===3?0:parseInt(win.getComputedStyle(n).zIndex,10)||0;
          children=children.map(child=>[z(child),child]).sort(([a],[b])=>a-b).map(([,child])=>child);
        }
        for(const child of children){
          if(child.nodeType===1){
            if(child.matches('dialog[open]')&&node===node.ownerDocument.body)continue;
            visit(child,clip,opacity,depth+1);continue;
          }
          drawRun(child,clip,sz,ink,bold);
        }
        if(el.id==='image-selection'||el.matches(':focus-visible')&&el.matches('button,select,input')){
          fill(b,6,'','#7ab2ff');
        }
        if(trim)draw.push('EndClip');
      }
      const clip=cut(screen,region||box(offset.x,offset.y,win.innerWidth,win.innerHeight));
      if(region)fill(clip,0,bg||'#090b0e');
      if(!positive(clip))return;
      draw.push({Clip:clip});
      visit(node,clip,1,0);
      if(node.id==='media-waterfall-overlay'){
        const sheet=node.ownerDocument.getElementById('sheet');
        if(visible(sheet))visit(sheet,clip,1,0);
        for(const menu of node.ownerDocument.querySelectorAll('.context-menu'))if(visible(menu)&&!node.contains(menu))visit(menu,clip,1,0);
      }
      // Gallery menus and confirmation dialogs are siblings of the sheet.
      for(const dialog of node.ownerDocument.querySelectorAll('dialog[open]')){
        if(node===dialog||node.contains(dialog)&&node!==node.ownerDocument.body)continue;
        fill(clip,0,'#00000070');
        visit(dialog,clip,1,0);
      }
      draw.push('EndClip');
      animated||=node.getAnimations?.({subtree:true}).some(a=>a.playState==='running'&&a.effect?.getTiming().iterations!==Infinity)??false;
    }
    for(const layer of view.layers||[view])rootLayer(layer.node,layer.offset||{x:0,y:0},layer.region,layer.background);
    const model={phone,dark:view.dark!==false,active:0,panes:[{epoch:'document-'+view.kind,count:0,layout:'document'}],presentation:{kind:view.kind,draw}};
    return {model,animated,bitmaps,regions,rows:()=>[],current:()=>false,activate:()=>{},
      image:key=>key.startsWith('glyph:')?glyphImage(key):bitmaps.get(key)?.()};
  }
  function overlay(base,view){
    const layer=snapshot(view,base.model.phone);
    const image=base.image;
    base.model.presentation={...layer.model.presentation,overlay:true};
    return {...base,regions:layer.regions,animated:layer.animated,bitmaps:layer.bitmaps,
      image:key=>layer.bitmaps.has(key)?layer.image(key):image(key)};
  }
  function forget(image){sources.delete(image);}
  function observe(doc,invalidate,active){
    const update=event=>{
      if(event.type==='load'&&event.target?.tagName==='IMG'){
        let map;
        try{map=event.target.ownerDocument.defaultView?.parent?.RHWorkspaceDocuments;}catch{}
        // A retry may replace pixels at the same URL and dimensions.
        (map?.forget||forget)(event.target);
      }
      if(active())invalidate();
    };
    for(const type of ['load','error','scroll','input','change','pointerover','pointerout','focusin','focusout','selectionchange','toggle','transitionrun','transitionend','animationend']){
      root.RHFilesUI.listen(doc,type,update,{capture:true,passive:true},'workspace.document.'+type);
    }
  }
  function mountViewer(enabled){
    if(!root.__TAURI_INTERNALS__?.invoke||root.RHWorkspace)return;
    const adapter={
      blocked:()=>enabled()?'':'video',
      snapshot:()=>snapshot({kind:'image-viewer',node:document.body}),
      install(api){api.observe(document.body);observe(document,api.invalidate,enabled);root.RHWorkspaceRuntime.register(api);},
      report(reason){console.warn('[image-viewer]',reason);}
    };
    root.RHWorkspaceRuntime.create(adapter);
  }
  root.RHWorkspaceDocuments={snapshot,overlay,forget,mountViewer,observe,visible,oriented,imageBox,photo};
})(window);
