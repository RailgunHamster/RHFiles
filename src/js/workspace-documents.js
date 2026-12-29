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
    const srgb=value?.match(/^color\(srgb\s+([^)]+)\)/);
    if(srgb){
      const [r,g,b,a=1]=srgb[1].split(/[\s,/]+/).map(Number);
      if([r,g,b,a].every(Number.isFinite))value='rgba('+[r*255,g*255,b*255,a].join(',')+')';
    }
    const match=value?.match(/^rgba?\(([^)]+)\)/);
    if(!match)return '';
    const [r,g,b,a=1]=match[1].split(/[\s,\/]+/).map(Number);
    if(!(a*opacity>0))return '';
    return '#'+[r,g,b,255*a*opacity].map(c=>Math.round(Math.max(0,Math.min(255,c))).toString(16).padStart(2,'0')).join('');
  };
  const visible=el=>el&&!el.hidden&&el.getClientRects().length>0;
  const measure=document.createElement('canvas');
  const editLines=new WeakMap(),composing=new WeakMap();
  // The WebView owns editing, including hit testing, UTF-16 offsets and IME.
  // A separately shaped native string drifts from those offsets. Rasterize
  // only the active single-line editor with its own font and selection.
  function editLine(el,b,style,ratio,ink){
    const value=el.value;
    if(el.tagName!=='INPUT'||el.selectionStart==null||el.type==='password'||style.webkitTextSecurity&&style.webkitTextSecurity!=='none'||
       !value||value.length>8192||!positive(b))return;
    const d=Math.min(ratio,2048/b.w,256/b.h),w=Math.ceil(b.w*d),h=Math.ceil(b.h*d);
    const start=el.selectionStart,end=el.selectionEnd;
    // Android WebView's input.clientLeft already includes padding. Use the
    // border box on both platforms so a 14px inset is never applied twice.
    const left=(parseFloat(style.borderLeftWidth)||0)+(parseFloat(style.paddingLeft)||0);
    const right=b.w-(parseFloat(style.borderRightWidth)||0)-(parseFloat(style.paddingRight)||0);
    const font=style.font||[style.fontStyle,style.fontWeight,style.fontSize,style.fontFamily].join(' ');
    const composition=composing.get(el);
    const signature=JSON.stringify([value,start,end,el.scrollLeft,style.textAlign,style.direction,style.letterSpacing,
      w,h,left,right,ink,font,composition]);
    const old=editLines.get(el);
    if(old?.signature===signature)return old;
    const canvas=el.ownerDocument.createElement('canvas');
    canvas.width=w;canvas.height=h;
    const ctx=canvas.getContext('2d');
    if(!ctx||right<=left)return;
    ctx.scale(w/b.w,h/b.h);
    ctx.font=font;
    if(style.letterSpacing!=='normal')ctx.letterSpacing=style.letterSpacing;
    const rtl=style.direction==='rtl';
    ctx.direction=style.direction;ctx.textBaseline='middle';ctx.textAlign='left';
    const run=ctx.measureText(value),size=parseFloat(style.fontSize);
    const align=style.textAlign;
    const gap=Math.max(0,right-left-run.width);
    const offset=align==='center'?gap/2:align==='right'||align==='end'&&!rtl||align==='start'&&rtl?gap:0;
    const x=left+offset-el.scrollLeft,y=b.h/2;
    const pos=i=>{
      const advance=ctx.measureText(value.slice(0,i)).width;
      return x+(rtl?run.width-advance:advance);
    };
    ctx.beginPath();ctx.rect(left,0,right-left,b.h);ctx.clip();
    if(start!==end){
      ctx.fillStyle='#4383db65';
      const rects=run.getSelectionRects?.(start,end);
      if(rects?.length){
        for(const r of rects)ctx.fillRect(x+r.x,y-size*.625,r.width,size*1.25);
      }else ctx.fillRect(pos(start),y-size*.625,pos(end)-pos(start),size*1.25);
    }
    ctx.fillStyle=ink;
    ctx.fillText(value,x,y);
    if(composition){
      const a=pos(composition.start),z=pos(composition.start+composition.length);
      ctx.fillRect(a,y+size*.55,z-a,1);
    }
    if(start===end){
      const pixels=Math.max(1,Math.round(d*.75)),width=pixels/d;
      const cx=Math.max(left,Math.min(right-width,Math.round(pos(start)*d-pixels/2)/d));
      ctx.fillStyle=style.colorScheme==='dark'||ink.toLowerCase().startsWith('#fff')?'#73adff':'#2777e4';
      ctx.fillRect(cx,y-size*.62,width,size*1.24);
    }
    const data=canvas.toDataURL('image/png');
    if(!data.startsWith('data:image/png;')||data.length>1100000)return;
    const entry={signature,key:'photo:editor:'+session+'-'+(++serial),data};
    editLines.set(el,entry);
    return entry;
  }
  const sources=new WeakMap();
  const session=crypto.getRandomValues(new Uint32Array(2)).join('-');
  let serial=0;
  function identity(image) {
    const canvas=image.tagName==='CANVAS',src=canvas?image.dataset.rhPage:image.currentSrc||image.src;
    const w=canvas?image.width:image.naturalWidth,h=canvas?image.height:image.naturalHeight;
    let record=sources.get(image);
    if(record&&record.url===src&&image.dataset.localPage&&record.w===0&&w){
      record.w=w;record.h=h;
    }
    if(!record||record.url!==src||record.w!==w||record.h!==h){
      record={url:src,id:session+'-'+(++serial),w,h};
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
  // drawImage(img) always yields the poster frame for an animated image.
  // Decode one visible animation per window. Keep the last presented frame
  // until its successor and the corresponding texture can be sent together.
  let playing;
  function stopAnimation(){
    const item=playing;
    playing=null;
    if(!item)return;
    clearTimeout(item.timer);
    item.abort.abort();
    item.decoder?.close();
  }
  function animationType(image){
    if(!root.ImageDecoder||image.tagName!=='IMG')return '';
    const src=image.currentSrc||image.src;
    if(!/^(?:blob:|data:image\/|asset:|tauri:|https?:\/\/(?:127\.0\.0\.1|localhost|asset\.localhost|tauri\.localhost)(?:[/:]|$))/i.test(src))return '';
    const inline=/^data:image\/([^;,]+)/i.exec(src);
    if(inline&&!/^(gif|apng|webp)$/i.test(inline[1]))return '';
    // A remote thumbnail can be a static PNG even if the source is a GIF.
    if(inline?.[1].toLowerCase()==='webp'){
      const prefix=/^data:image\/webp;base64,([A-Za-z0-9+/]{32})/i.exec(src)?.[1];
      if(!prefix)return '';
      const header=atob(prefix);
      if(header.slice(12,16)!=='VP8X'||!(header.charCodeAt(20)&2))return '';
    }
    const type=inline?.[1]||
      /\.(gif|apng|webp)(?:$|[?#])/i.exec(image.alt||'')?.[1]||
      (src.length<8192&&/\.(gif|apng|webp)(?:$|[?#])/i.exec(src)?.[1]);
    return type?'image/'+type.toLowerCase().replace('apng','png'):'';
  }
  async function readAnimation(item){
    const {image,type,record,abort}=item;
    const valid=()=>playing===item&&!document.hidden&&image.isConnected&&sources.get(image)===record;
    const discard=()=>{
      if(!valid())return;
      // Remember this result for this load only. A retry or a new URL
      // receives a fresh record and may be animated.
      record.still=true;
      stopAnimation();
      root.RHWorkspace?.invalidate();
    };
    try{
      if(!await ImageDecoder.isTypeSupported(type)||!valid())return;
      const limit=16*1024*1024;
      if(record.url.startsWith('data:')&&record.url.length>limit*1.4)return;
      const response=await fetch(record.url,{credentials:'omit',cache:'force-cache',signal:abort.signal});
      if(!response.ok||!response.body||Number(response.headers.get('content-length'))>limit){
        abort.abort();return;
      }
      const reader=response.body.getReader(),chunks=[];
      let bytes=0;
      while(valid()){
        const {value,done}=await reader.read();
        if(done)break;
        bytes+=value.byteLength;
        if(bytes>limit){await reader.cancel();return;}
        chunks.push(value);
        if(type==='image/webp'&&bytes>=21&&bytes-value.length<21){
          const header=new Uint8Array(await new Blob(chunks).slice(0,21).arrayBuffer());
          if(String.fromCharCode(...header.slice(12,16))!=='VP8X'||!(header[20]&2)){
            await reader.cancel();return;
          }
        }
      }
      if(!valid())return;
      const data=await new Blob(chunks).arrayBuffer();
      chunks.length=0;
      if(!valid())return;
      const decoder=item.decoder=new ImageDecoder({type,data,preferAnimation:true});
      await decoder.tracks.ready;
      const track=decoder.tracks.selectedTrack;
      if(!valid()||!track?.animated||track.frameCount<2){decoder.close();return;}
      const scale=Math.min(1,720/Math.max(record.w,record.h));
      const canvas=document.createElement('canvas');
      canvas.width=Math.max(1,Math.round(record.w*scale));canvas.height=Math.max(1,Math.round(record.h*scale));
      const ctx=canvas.getContext('2d',{willReadFrequently:true});
      let index=0,passes=0;
      const tick=async()=>{
        if(!valid())return;
        try{
          const result=await decoder.decode({frameIndex:index});
          const frame=result.image;
          try{
            if(!valid())return;
            ctx.clearRect(0,0,canvas.width,canvas.height);
            ctx.drawImage(frame,0,0,canvas.width,canvas.height);
            const data=ctx.getImageData(0,0,canvas.width,canvas.height).data;
            const bytes=new Uint8Array(data.buffer,data.byteOffset,data.byteLength);
            const payload=typeof bytes.toBase64==='function'?
              'rgba8:'+canvas.width+'x'+canvas.height+','+bytes.toBase64():canvas.toDataURL('image/png');
            const delay=Math.max(50,(frame.duration||100000)/1000);
            const key='photo:'+record.id+':animation:'+index;
            item.frame={key,data:payload};
            if(++index>=track.frameCount){index=0;passes++;}
            item.ack=()=>{
              if(!valid())return;
              if(passes>track.repetitionCount){decoder.close();return;}
              item.timer=setTimeout(tick,delay);
            };
            root.RHWorkspace?.invalidate();
          }finally{frame.close();}
        }catch{discard();}
      };
      await tick();
    }catch{discard();}
    finally{
      // Nonanimated data or a failed read must not monopolize playback.
      if(!item.frame)discard();
    }
  }
  function chooseAnimation(candidate){
    if(playing?.record===candidate?.record)return;
    stopAnimation();
    if(!candidate)return;
    playing={...candidate,abort:new AbortController()};
    // Don't read another copy for pictures that only pass through the viewport.
    const item=playing;
    item.timer=setTimeout(()=>void readAnimation(item),120);
  }
  function presentAnimation(){
    const item=playing;
    if(!item?.frame||!item.ack)return;
    const frame=item.frame;
    return {frame,ack(){
      if(playing!==item||frame!==item.frame||!item.ack)return;
      const ack=item.ack;item.ack=null;ack();
    }};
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
  // An offscreen <img>.decode() warms the WebView, not the native texture.
  // Send one complete, bounded backing image before a page enters the clip.
  // The normal tile pass still supplies original pixels at rest and on zoom.
  function preparePage(image,initial,bitmaps,draw){
    const record=identity(image),opaque=image.dataset.localPage==='opaque';
    const thumb=image.rhPageThumb;
    if(opaque&&!record.backing&&!record.next&&thumb?.length<100000&&/^data:image\/(jpeg|png);base64,/.test(thumb))
      record.next={key:'photo:'+record.id+':thumb',data:thumb};
    if(image.complete&&record.w&&record.h&&!record.preparing){
      record.preparing=true;
      const valid=()=>image.isConnected&&image.complete&&sources.get(image)===record&&image.currentSrc===record.url;
      const prepare=()=>{
        if(!valid())return;
        const canvas=document.createElement('canvas');
        try{
          // The small translucent poster travels in one upload. A parked
          // WebView must never have to complete a PNG encoder callback first.
          const scale=Math.min(1,(opaque?1024:464)/Math.max(record.w,record.h));
          canvas.width=Math.max(1,Math.round(record.w*scale));
          canvas.height=Math.max(1,Math.round(record.h*scale));
          const ctx=canvas.getContext('2d',{alpha:!opaque});
          ctx.imageSmoothingQuality='high';
          ctx.drawImage(image,0,0,canvas.width,canvas.height);
          // On Android an occluded WebView can park both idle callbacks and
          // toBlob completion until the first touch. Bound the synchronous
          // JPEG path to one megapixel; tiles handle the original resolution.
          if(opaque){
            let data=canvas.toDataURL('image/jpeg',.90);
            if(data.length>1100000)data=canvas.toDataURL('image/jpeg',.72);
            if(valid()&&data.startsWith('data:image/jpeg;')&&data.length<=1100000){
              record.next={key:'photo:'+record.id+':fit',data};
              root.RHWorkspace?.invalidate();
            }else image.rhPageFailed=true;
            return;
          }
          const w=canvas.width,h=canvas.height;
          const data=typeof Uint8Array.prototype.toBase64==='function'
            ?'rgba8:'+w+'x'+h+','+new Uint8Array(ctx.getImageData(0,0,w,h).data.buffer).toBase64()
            :canvas.toDataURL('image/png');
          if(valid()&&data.length>16&&data.length<=1250000){
            record.next={key:'photo:'+record.id+':fit',data};
            root.RHWorkspace?.invalidate();
          }else image.rhPageFailed=true;
        }catch{image.rhPageFailed=true;}
        finally{canvas.width=canvas.height=0;}
      };
      setTimeout(prepare,0);
    }
    const next=record.next,backing=record.backing;
    if(backing){
      bitmaps.set(backing.key,()=>backing.data);
      // The APK's 48 MiB LRU protects only keys referenced in the scene.
      // Zero opacity retains the two neighbors without drawing a pixel.
      if(image.parentElement.dataset.relative!=='0'){
        record.tiles=null;
        draw.push({Photo:[box(0,0,1,1),backing.key,0,box(0,0,1,1),0]});
      }
    }
    if(!next)return;
    bitmaps.set(next.key,()=>next.data);
    initial.push({key:next.key,data:next.data,area:image.parentElement.dataset.relative==='0'?2:1,
      record:{set submitted(ok){
        if(!ok||!image.isConnected||sources.get(image)!==record)return;
        record.backing=next;
        if(record.next===next)record.next=null;
        image.rhPageReady=true;
        const status=image.parentElement.querySelector('.gallery-load-state');
        if(status&&!status.classList.contains('danger')&&!status.hidden)status.hidden=true;
        root.RHWorkspace?.invalidate();
      }}});
  }
  function photo(draw,bitmaps,image,b,clip,style,opacity,ratio,initial,prefetch) {
    if(!positive(b))return false;
    const page=image.tagName==='CANVAS';
    if(!page&&initial&&image.rhThumbSize&&(!image.complete||!image.naturalWidth)){
      const record=identity(image),backing=record.backing||record.next;
      if(backing){
        const area=imageBox(b,...image.rhThumbSize,style.objectFit);
        draw.push({Clip:clip},{Photo:[area,backing.key,0,box(0,0,1,1),Math.round(255*opacity)]},'EndClip');
        return true;
      }
    }
    if(page?(!image.dataset.rhPage||!image.width||!image.height):(!image.complete||!image.naturalWidth||!image.naturalHeight))return false;
    const record=identity(image),{w,h}=record;
    const matrix=style.transform!=='none'?new DOMMatrixReadOnly(style.transform):null;
    const turn=matrix?(Math.round(Math.atan2(matrix.b,matrix.a)*2/Math.PI)+4)%4:0;
    const area=page?b:imageBox(b,turn%2?h:w,turn%2?w:h,style.objectFit);
    clip=cut(cut(clip,b),area);if(!positive(clip))return true;
    const alpha=Math.round(255*Math.min(1,opacity));
    if(record===playing?.record&&playing.frame){
      const {key,data}=playing.frame;
      bitmaps.set(key,()=>data);
      draw.push({Clip:clip},{Photo:[area,key,turn,box(0,0,1,1),alpha]},'EndClip');
      return true;
    }
    let poster=null;
    if(initial&&(record.backing||record.next)){
      const backing=record.backing||record.next;
      const moving=image.parentElement.dataset.relative!=='0'||Math.abs(image.parentElement.getBoundingClientRect().x-
        image.closest('.media-viewport').getBoundingClientRect().x)>.5;
      const opaque=image.dataset.localPage==='opaque';
      if(opaque||moving)draw.push({Clip:clip},{Photo:[area,backing.key,turn,box(0,0,1,1),alpha]},'EndClip');
      if(moving){record.tiles=null;return true;}
      if(!opaque)poster=backing;
    }
    // Android's remote reader already returns an oriented, resized static bitmap.
    // Submit small ones with their first visible geometry. The native texture can
    // then be sampled directly without waiting for a canvas round trip per tile.
    if(initial&&image.dataset.remoteRaster==='1'&&w<=1920&&h<=1920&&record.url.length<=1200000&&
        /^data:image\/(?:png|jpeg);base64,/.test(record.url)){
      const key='photo:'+record.id+':raster';
      bitmaps.set(key,()=>record.url);
      if(!record.submitted)initial.push({key,data:record.url,record,area:clip.w*clip.h});
      draw.push({Clip:clip},{Photo:[area,key,turn,box(0,0,1,1),alpha]},'EndClip');
      return true;
    }
    // Use discrete levels so a pan, pinch or animated page turn usually needs
    // geometry alone. Keep full resolution available when zoomed in.
    const desired=Math.min(1,Math.max((turn%2?area.h:area.w)*ratio/w,(turn%2?area.w:area.h)*ratio/h));
    const level=Math.max(0,Math.ceil(-Math.log2(desired)-.34));
    const width=Math.max(1,Math.ceil(w/2**level)),height=Math.max(1,Math.ceil(h/2**level));
    const source=oriented(box(0,0,width,height),(4-turn)%4,(clip.x-area.x)/area.w,(clip.y-area.y)/area.h,clip.w/area.w,clip.h/area.h);
    const size=640,tiles=[];
    const add=(key,dest,uv,...params)=>{
      if(!positive(cut(clip,dest)))return;
      if(!bitmaps.has(key))bitmaps.set(key,()=>pixels(image,record,...params));
      tiles.push({Photo:[dest,key,turn,uv,alpha]});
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
    if(poster){
      // Never blend a transparent image twice. Keep the complete poster
      // visible until every tile of exactly this viewport is on the host.
      const keys=tiles.map(t=>t.Photo[1]),token=keys.join('|');
      if(record.tiles?.token!==token)record.tiles={token,missing:new Set(keys)};
      const batch=record.tiles,waiting=batch.missing.size>0;
      if(waiting){
        for(const tile of tiles)tile.Photo[4]=0;
        for(const key of batch.missing)prefetch.set(key,()=>{
          if(record.tiles===batch&&batch.missing.delete(key)&&!batch.missing.size)
            root.RHWorkspace?.invalidate();
        });
      }
      draw.push({Photo:[area,poster.key,turn,box(0,0,1,1),waiting?alpha:0]});
    }
    draw.push(...tiles,'EndClip');
    return true;
  }

  function snapshot(view,phone=false){
    const draw=[],bitmaps=new Map(),screen=box(0,0,innerWidth,innerHeight);
    let initial=phone?[]:null;
    const prefetch=new Map();
    const budget=phone?4400000:9600000;
    const ratio=Math.min(devicePixelRatio||1,Math.sqrt(budget/(screen.w*screen.h)));
    const fill=(b,r,bg,edge='')=>{if(positive(b)&&(bg||edge))draw.push({Box:[b,Math.max(0,Math.min(512,r||0)),bg,edge]})};
    const text=(b,label,size,ink,strong=false,align=0)=>{
      if(ink&&label&&positive(b))draw.push({Text:[b,Math.max(1,Math.min(256,size)),ink,String(label).slice(0,8192),align,strong]});
    };
    // Even-odd clip paths would re-enable the native input surface in
    // overlaps. Keep the hit-test holes disjoint while painting in z order.
    const regions=[];
    for(const {region:r,passive} of view.layers||[]){
      if(passive)continue;
      for(let i=regions.length-1;i>=0;i--){
        const b=regions[i],o=cut(b,r);
        if(!positive(o))continue;
        regions.splice(i,1,...[
          box(b.x,b.y,b.w,o.y-b.y),
          box(b.x,o.y+o.h,b.w,b.y+b.h-o.y-o.h),
          box(b.x,o.y,o.x-b.x,o.h),
          box(o.x+o.w,o.y,b.x+b.w-o.x-o.w,o.h)
        ].filter(positive));
      }
      regions.push(r);
    }
    if(!view.layers?.length)fill(screen,0,view.background||'#090b0e');
    let animated=false,candidate=null,video=null;
    function rootLayer(node,offset,region,bg){
      const win=node.ownerDocument.defaultView;
      if(phone&&view.kind==='image-gallery'){
        for(const image of node.querySelectorAll('.gallery-track > .gallery-page > img[data-local-page]'))
          preparePage(image,initial,bitmaps,draw);
      }
      const rect=el=>{
        const r=el.getBoundingClientRect();
        return box(r.x+offset.x,r.y+offset.y,r.width,r.height);
      };
      function drawRun(node,clip,size,ink,bold,style){
        const range=node.ownerDocument.createRange(),content=node.data;
        range.selectNodeContents(node);
        const bounds=rect(range);
        if(!positive(cut(bounds,clip)))return;
        const preserve=/^pre|break-spaces/.test(style.whiteSpace);
        const drawPart=(t,label)=>{
          if(!positive(cut(t,clip)))return;
          const slack=Math.min(48,Math.max(size*.75,t.w*.22));
          const w=Math.max(0,Math.min(clip.x+clip.w,t.x+t.w+slack)-t.x);
          const value=preserve?label.replace(/\r?\n$/,'').replace(/\t/g,'    '):label.replace(/\s+/g,' ').trim();
          if(value)text({...t,w},value,size,ink,bold,-1);
        };
        if(bounds.h<size*1.55||range.getClientRects().length<=1){
          drawPart(bounds,content);return;
        }
        // Jump directly to the first visible visual line. A preformatted
        // source can be thousands of lines long in a single DOM text node.
        let start=0;
        if(bounds.y<clip.y-size){
          let low=0,high=content.length;
          while(low<high){
            const mid=Math.floor((low+high)/2);
            range.setEnd(node,mid+1);
            const t=rect(range);
            if(t.y+t.h<=clip.y)low=mid+1;
            else high=mid;
          }
          start=low;
        }
        for(let line=0;line<512&&start<content.length&&draw.length<14500;line++){
          if(content[start]==='\n'||content[start]==='\r'){start++;continue;}
          range.setStart(node,start);
          range.setEnd(node,start+1);
          const first=rect(range);
          if(first.y>=clip.y+clip.h)break;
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
        if(el.classList.contains('page')&&el.parentElement?.classList.contains('pdfViewer')&&!positive(cut(b,clip)))return;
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
          if(el.classList.contains('operation-task-state')){
            const state=el.parentElement.parentElement.classList;
            if(state.contains('running'))fill(box(b.x+4,b.y+4,10,10),5,'',ink);
            else text(b,state.contains('complete')?'✓':state.contains('cancelled')?'×':'!',15,ink,true);
            return;
          }
          if(el.classList.contains('progress-bar')&&el.closest('.operation-task')){
            const percent=el.classList.contains('indeterminate')?32:parseFloat(el.style.width);
            const track=rect(el.parentElement);
            fill({...b,w:track.w*Math.min(100,Math.max(0,percent||0))/100},r,'accent');
            return;
          }
          if(!bg&&style.backgroundImage.includes('gradient')&&el.childElementCount)bg=el.classList.contains('preview-image-stage')?'soft':'#111720de';
          if(!el.matches('input[type=range],progress'))fill(b,r,bg,edge);
        }
        if(el.classList.contains('textLayer')&&el.closest('.pdfViewer')){
          // Glyphs are already part of the page texture. Keep the selectable
          // DOM under the surface and draw just the find and selection ranges.
          const highlight=(range,ink)=>{
            for(const r of range.getClientRects()){
              if(draw.length>14500)break;
              const area=cut(clipped,box(r.x+offset.x,r.y+offset.y,r.width,r.height));
              if(positive(area))fill(area,1,ink);
            }
          };
          for(const match of el.querySelectorAll('.highlight'))highlight(match,match.classList.contains('selected')?'#ff9e136a':'#ffdd2260');
          const selection=win.getSelection();
          if(selection?.rangeCount&&!selection.isCollapsed&&selection.containsNode(el,true))highlight(selection.getRangeAt(0),'#3d80f358');
          return;
        }
        if(el.tagName==='VIDEO'&&el.hasAttribute('data-preview-stream')){
          const stream=root.RHPreviewMedia?.stream(el,b,ratio);
          if(!stream)return;
          const area=imageBox(b,el.videoWidth,el.videoHeight,'contain');
          video=stream;
          bitmaps.set(stream.key,()=>stream.cached());
          draw.push({Clip:clipped},{Photo:[area,stream.key,0,box(0,0,1,1),Math.round(255*opacity)]},'EndClip');
          return;
        }
        if(el.tagName==='CANVAS'&&el.closest('.pdfViewer .canvasWrapper')){
          photo(draw,bitmaps,el,b,clip,style,opacity,ratio);
          return;
        }
        if(el.tagName==='IMG'){
          const score=clipped.w*clipped.h;
          if(el.complete&&el.naturalWidth&&el.naturalHeight&&el.naturalWidth*el.naturalHeight<=4194304&&score>(candidate?.score||0)){
            const type=animationType(el);
            if(type){
              const record=identity(el);
              if(!record.still)candidate={image:el,type,record,score};
            }
          }
          if(!photo(draw,bitmaps,el,b,clip,style,opacity,ratio,phone?initial:null,prefetch)&&el.complete&&el.alt)text(clipped,el.alt,sz,ink);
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
          if(el.checked)draw.push({Icon:[b,'check','#ffffff']});
          return;
        }
        if(el.matches('select,input,textarea')){
          // QR join credentials remain in the editor for the copy command.
          // Never place the corresponding raw URI in scene text.
          const password=el.type==='password'||el.matches('.device-groups textarea');
          const selected=el.selectedOptions?.[0]?.textContent;
          const raw=password?'•'.repeat(Math.min(64,el.value.length)):el.value;
          const value=selected||raw||el.placeholder,focus=el===el.ownerDocument.activeElement;
          const inset=Math.max(3,parseFloat(style.paddingLeft)||0);
          const inner=box(b.x+inset,b.y,b.w-inset*2-(el.tagName==='SELECT'?17:0),b.h);
          if(focus)fill(b,6,'','#4383db');
          if(!positive(inner))return;
          if(focus&&!password&&ink){
            const line=editLine(el,b,style,ratio,ink);
            if(line){
              bitmaps.set(line.key,()=>line.data);
              if(!line.submitted)(initial??=[]).push({key:line.key,data:line.data,record:line,area:Infinity});
              draw.push({Clip:clipped},{Photo:[b,line.key,0,box(0,0,1,1),255]},'EndClip');
              return;
            }
          }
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
          if(el.tagName==='SELECT')draw.push({Icon:[box(b.x+b.w-18,b.y+b.h/2-6,12,12),'down',ink]});
          return;
        }
        const trim=bound&&depth<12&&hasArea;
        if(trim){draw.push({Clip:clipped});clip=clipped;}
        if(hasArea&&el.matches('.text-preview-source,.text-preview-markdown,.preview-text,.json-tree-view,.docx-preview')){
          const selection=win.getSelection();
          if(selection?.rangeCount&&!selection.isCollapsed&&selection.containsNode(el,true)){
            for(const run of selection.getRangeAt(0).getClientRects()){
              if(draw.length>=14500)break;
              const area=cut(clipped,box(run.x+offset.x,run.y+offset.y,run.width,run.height));
              if(positive(area))fill(area,1,'#3d80f358');
            }
          }
        }
        const childrenRoot=el.localName==='details'&&!el.open?[el.querySelector('summary')].filter(Boolean):el.childNodes;
        if(el.localName==='summary')draw.push({Icon:[box(b.x,b.y+(b.h-sz)/2,sz,sz),el.parentElement.open?'down':'forward',ink]});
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
          drawRun(child,clip,sz,ink,bold,style);
        }
        if(el.id==='image-selection'||el.matches(':focus-visible')&&el.matches('button,select,input')){
          fill(b,6,'','#7ab2ff');
        }
        if(trim&&el.matches('.preview-content,.preview-text,.text-preview-content,.json-tree-view,.docx-preview,#settings-content,.operation-task-list,.recycle-details-body')&&
           el.clientHeight>24&&el.scrollHeight>el.clientHeight+1){
          const track=el.clientHeight-6,thumb=Math.max(18,track*el.clientHeight/el.scrollHeight);
          const fraction=Math.max(0,Math.min(1,el.scrollTop/(el.scrollHeight-el.clientHeight)));
          fill(box(b.x+b.w-5,b.y+3+(track-thumb)*fraction,3,thumb),1.5,color(style.color,.28*opacity));
        }
        if(trim)draw.push('EndClip');
      }
      const clip=cut(screen,region||box(offset.x,offset.y,win.innerWidth,win.innerHeight));
      if(region&&node.id!=='operation-center'&&node.id!=='settings-dialog')fill(clip,0,bg||'#090b0e');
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
    chooseAnimation(candidate);
    return {model,animated,bitmaps,prefetch,regions,initial,video,animation:presentAnimation(),rows:()=>[],current:()=>false,activate:()=>{},
      image:key=>key.startsWith('glyph:')?glyphImage(key):bitmaps.get(key)?.()};
  }
  function overlay(base,view){
    const layer=snapshot(view,base.model.phone);
    const image=base.image;
    base.model.presentation={...layer.model.presentation,overlay:true};
    return {...base,video:layer.video,animation:layer.animation,initial:layer.initial,prefetch:layer.prefetch,regions:layer.regions,animated:layer.animated,bitmaps:layer.bitmaps,
      image:key=>layer.bitmaps.has(key)?layer.image(key):image(key)};
  }
  function forget(image){sources.delete(image);}
  function observe(doc,invalidate,active){
    const update=event=>{
      const el=event.target;
      if(el?.tagName==='INPUT'){
        if(event.type==='compositionstart')composing.set(el,{start:el.selectionStart||0,length:0});
        if(event.type==='compositionupdate'&&composing.has(el))composing.get(el).length=event.data?.length||0;
        if(event.type==='compositionend'||event.type==='focusout')composing.delete(el);
        if(event.type==='focusout')editLines.delete(el);
      }
      if(event.type==='load'&&event.target?.tagName==='IMG'){
        let map;
        try{map=event.target.ownerDocument.defaultView?.parent?.RHWorkspaceDocuments;}catch{}
        // A retry may replace pixels at the same URL and dimensions.
        if(!event.target.dataset.localPage)(map?.forget||forget)(event.target);
      }
      if(active())invalidate();
    };
    for(const type of ['load','error','scroll','input','change','pointerover','pointerout','pointerdown','pointerup','pointercancel','lostpointercapture','focusin','focusout','selectionchange','compositionstart','compositionupdate','compositionend','rhfiles-page-drawn','toggle','transitionrun','transitionend','animationend']){
      root.RHFilesUI.listen(doc,type,update,{capture:true,passive:true},'workspace.document.'+type);
    }
  }
  function mountWindow(kind,enabled=()=>true){
    if(!root.__TAURI_INTERNALS__?.invoke||root.RHWorkspace)return;
    const adapter={
      blocked:()=>enabled()?'':'video',
      snapshot(){
        const name=typeof kind==='function'?kind():kind;
        const viewer=name==='image-viewer'||name==='video-viewer';
        const dark=viewer||document.documentElement.dataset.theme==='dark';
        const background=viewer?'#090b0e':dark?'#1c2026':'#f8fafd';
        return snapshot({kind:name,node:document.body,dark,background});
      },
      install(api){api.observe(document.body);observe(document,api.invalidate,enabled);root.RHWorkspaceRuntime.register(api);},
      report(reason){console.warn('['+(typeof kind==='function'?kind():kind)+']',reason);}
    };
    root.RHWorkspaceRuntime.create(adapter);
  }
  const mountViewer=(enabled,video=()=>false)=>mountWindow(()=>video()?'video-viewer':'image-viewer',enabled);
  root.RHWorkspaceDocuments={snapshot,overlay,forget,stopAnimation,mountViewer,mountWindow,observe,visible,oriented,imageBox,photo};
})(window);
