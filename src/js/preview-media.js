// Each preview surface owns its decoder. Playback stays with the
// platform media element. The workspace consumes the newest frame on demand.
(function(root){
  'use strict';
  let serial=0;
  const zh=()=>String(_lang||'').startsWith('zh');
  const label=(cn,en)=>zh()?cn:en;
  const clock=t=>{
    if(!Number.isFinite(t))return '--:--';
    t=Math.floor(t);
    return (t>=3600?Math.floor(t/3600)+':':'')+String(Math.floor(t/60)%60).padStart(2,'0')+':'+String(t%60).padStart(2,'0');
  };
  function createPlayer(waterfall){
    let current=null;
    const full=()=>waterfall?!!current?.options.isFullscreen?.():document.body.classList.contains('preview-fullscreen-active');
    const setFull=value=>waterfall?current?.options.fullscreen?.(value):togglePreviewFullscreen(value);
    function dispose(){
      const item=current;
      current=null;
      if(!item)return;
      const {media,canvas}=item;
      if(item.ticket!=null)media.cancelVideoFrameCallback?.(item.ticket);
      if(item.timer)clearInterval(item.timer);
      media.pause();
      media.removeAttribute('src');
      media.load();
      item.data=null;
      canvas.width=canvas.height=0;
    }
    function state(){
      if(!current)return {opened:false};
      const {media,video,frames,blocked}=current;
      return {opened:true,kind:video?'video':'audio',playing:!media.paused,ended:media.ended,
        seconds:media.currentTime,duration:Number.isFinite(media.duration)?media.duration:null,
        muted:media.muted,volume:previewVolumeFromGain(media.volume),rate:media.playbackRate,
        fullscreen:full(),frames,compatibility:blocked,error:media.error?.code||null};
    }
    async function control(command,value){
      const item=current;
      if(!item)throw Error(label('没有正在预览的媒体','No current media preview'));
      const {media:m,file}=item;
      function number(low,high){
        if(!Number.isFinite(value)||value<low||value>high)throw Error(label('参数超出范围','Value out of range'));
        return value;
      }
      switch(command){
        case 'toggle':
        case 'play':
        case 'pause':{
          const request=item.playRequest={};
          if(command==='pause'||(command==='toggle'&&!m.paused))m.pause();
          else{
            try{await m.play();}
            catch(error){
              // A later pause on this decoder may interrupt the pending play.
              if(error.name!=='AbortError'||item!==current||request===item.playRequest)throw error;
            }
          }
          break;
        }
        case 'seek':m.currentTime=number(0,Number.isFinite(m.duration)?m.duration:0);break;
        case 'volume':m.volume=previewVolumeGain(number(0,100));m.muted=false;break;
        case 'mute':m.muted=value==null?!m.muted:!!value;break;
        case 'rate':m.playbackRate=number(.25,4);break;
        case 'fullscreen':await setFull(value==null?!full():!!value);break;
        case 'pip':
          if(document.pictureInPictureElement===m)await document.exitPictureInPicture();
          else await m.requestPictureInPicture();
          break;
        case 'open':
          m.pause();
          await root.RHFilesAPI.invoke('media.viewer.open',{path:file.path,pane:item.right?'right':'left'});
          break;
        default:throw Error('Unknown preview command');
      }
      if(current!==item)throw Error(label('预览文件已切换','The preview has changed'));
      item.paint();
      return state();
    }
    function mount(file,video,src,options={}){
      dispose();
      const content=options.host||document.getElementById('preview-content');
      const card=document.createElement('section');
      card.className='preview-player';
      const media=document.createElement(video?'video':'audio');
      const item=current={video,file,media,options,right:G.lastActivePane==='right',frames:0,blocked:false,
        key:'photo:video:'+crypto.getRandomValues(new Uint32Array(2)).join('-')+'-'+(++serial),
        dirty:true,canvas:document.createElement('canvas')};
      const live=()=>current===item&&media.isConnected;
      const on=(el,type,fn,id)=>RHFilesUI.listen(el,type,e=>{if(live())return fn(e);},undefined,(waterfall?'media.waterfall.video.':'preview.media.')+id);
      const run=(action,value)=>control(action,value).catch(e=>{if(live())status.textContent=String(e.message||e);});
      const tag=(name,parent,text)=>{
        const el=document.createElement(name);
        if(text)el.textContent=text;
        parent.appendChild(el);
        return el;
      };
      const button=(parent,command,text,fn)=>{
        const el=tag('button',parent,text);
        el.type='button';el.className='dialog-btn';
        on(el,'click',fn||(()=>run(command)),command);
        return el;
      };
      const range=(parent,command,title,max,step)=>{
        const el=tag('input',parent);
        el.type='range';el.min='0';el.max=String(max);el.step=String(step);
        el.setAttribute('aria-label',title);
        on(el,'input',()=>run(command,Number(el.value)),command);
        return el;
      };
      // Enter/Space on a player button belong to that button. Keep the file
      // list's shortcuts intact when focus is back on the list.
      on(card,'keydown',e=>{
        if(e.key==='Escape'&&full()){
          e.preventDefault();e.stopPropagation();void run('fullscreen',0);
        }else if(!e.altKey&&!e.ctrlKey&&!e.metaKey&&
          [' ','Enter','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End'].includes(e.key)){
          e.stopPropagation();
        }
      },'keyboard');
      media.preload='metadata';
      if(video){
        media.dataset.previewStream='';
        media.playsInline=true;
        media.crossOrigin='anonymous';
        on(media,'click',()=>run(media.paused?'play':'pause'),'picture');
        // The inspector delegates double click to #preview-content.
        if(waterfall){
          media.autoplay=true;
          media.loop=media.muted=!!options.hover;
          if(!options.hover){
            media.className='mw-lb-video';
            media.volume=previewVolumeGain(previewVolumePercent());
            on(media,'dblclick',()=>run('fullscreen'),'expand');
          }
        }
      }
      card.appendChild(media);
      if(!waterfall)tag('strong',card,file.name);
      if(!video)tag('span',card,fmtSize(file.size));
      const time=tag('span',card);
      const seek=range(card,'seek',label('播放进度','Seek'),0,.01);
      const row=tag('div',card);
      const play=button(row,'toggle','',()=>run(media.paused?'play':'pause'));
      const rate=button(row,'rate','',()=>{
        const values=[.5,.75,1,1.25,1.5,1.75,2];
        return run('rate',values.find(v=>v>media.playbackRate)||values[0]);
      });
      rate.title=label('播放速度','Playback speed');
      if(video&&document.pictureInPictureEnabled)button(row,'pip',label('画中画','PiP'));
      if(video)button(row,'fullscreen',label('切换全屏','Fullscreen'));
      const sound=tag('div',card);
      const mute=button(sound,'mute','');
      const volume=range(sound,'volume',label('音量','Volume'),100,1);
      const percent=tag('span',sound);
      const status=tag('span',card);
      status.setAttribute('role','status');
      if(video&&!waterfall)button(card,'open',label('在播放器中打开','Open in player'));
      function put(el,value){if(el.textContent!==value)el.textContent=value;}
      const paint=item.paint=()=>{
        if(!live()||options.hover)return;
        const hasDuration=Number.isFinite(media.duration)&&media.duration>0;
        seek.disabled=!hasDuration;
        const duration=hasDuration?String(media.duration):'0';
        if(seek.max!==duration)seek.max=duration;
        seek.value=String(media.currentTime||0);
        volume.value=String(previewVolumeFromGain(media.volume));
        put(play,media.ended?label('重播','Replay'):media.paused?label('播放','Play'):label('暂停','Pause'));
        put(time,clock(media.currentTime)+' / '+clock(media.duration));
        put(rate,media.playbackRate+'×');
        put(mute,media.muted?label('取消静音','Unmute'):label('静音','Mute'));
        put(percent,volume.value+'%');
        if(media.error&&!waterfall)put(status,label('此媒体无法在侧栏播放','This media cannot play in the preview pane'));
        root.RHWorkspace?.invalidate();
      };
      for(const type of ['playing','play','pause','loadedmetadata','durationchange','timeupdate','ended','volumechange','ratechange','seeked','loadeddata','error']){
        on(media,type,()=>{
          if(type==='playing')put(status,'');
          if(type==='error'&&video&&media.crossOrigin&&!item.retried){
            // A platform source may play but not grant canvas access. Preserve
            // browser playback for that item only, with no further retries.
            item.retried=item.blocked=true;
            media.removeAttribute('crossorigin');
            media.src=src;
          }else if(type==='error')options.onError?.();
          if(waterfall&&!options.hover&&type==='volumechange'){
            const value=previewVolumeFromGain(media.volume);
            if(value!==previewVolumePercent())setPreviewVolume(value);
          }
          if(options.hover&&['loadedmetadata','loadeddata','error','playing'].includes(type))root.RHWorkspace?.invalidate();
          if(['loadeddata','seeked','ended'].includes(type))item.dirty=true;
          paint();
        },type);
      }
      content.replaceChildren(options.hover?media:card);
      media.src=src;
      if(video){
        const update=()=>{
          if(!live())return;
          if(!document.hidden&&!item.blocked){
            item.dirty=true;
            root.RHWorkspace?.videoFrame(item.key);
          }
          if(media.requestVideoFrameCallback)item.ticket=media.requestVideoFrameCallback(update);
        };
        if(media.requestVideoFrameCallback)item.ticket=media.requestVideoFrameCallback(update);
        else item.timer=setInterval(()=>{if(!media.paused)update();},50);
      }
      paint();
      return media;
    }
    function stream(media,b,ratio){
      const item=current;
      if(!item||item.media!==media||item.blocked||media.readyState<2||!media.videoWidth||!media.videoHeight)return null;
      const {key,canvas}=item,w=media.videoWidth,h=media.videoHeight;
      const scale=Math.min(1,ratio*b.w/w,ratio*b.h/h,832/Math.max(w,h),Math.sqrt(345600/(w*h)));
      const width=Math.max(1,Math.round(w*scale)),height=Math.max(1,Math.round(h*scale));
      return {key,cached:()=>item===current?item.data:null,read(){
        if(item!==current||!media.isConnected||media.readyState<2||document.hidden)return;
        if(!item.dirty&&canvas.width===width&&canvas.height===height&&item.data)return;
        try{
          if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
          const ctx=canvas.getContext('2d',{willReadFrequently:true,alpha:false});
          ctx.drawImage(media,0,0,width,height);
          if(typeof Uint8Array.prototype.toBase64==='function'){
            const rgba=ctx.getImageData(0,0,width,height).data;
            item.data='rgba8:'+width+'x'+height+','+new Uint8Array(rgba.buffer,rgba.byteOffset,rgba.byteLength).toBase64();
          }else item.data=canvas.toDataURL('image/jpeg',.92);
          item.dirty=false;
          item.frames++;
          return {key,data:item.data};
        }catch{
          item.blocked=true;
          root.RHWorkspace?.invalidate();
        }
      }};
    }
    return {mount,state,control,dispose,stream,active:node=>!!current&&(!current.blocked||!!current.media.error)&&node.contains(current.media)};
  }
  const inspector=createPlayer(false),waterfall=createPlayer(true);
  root.RHPreviewMedia={...inspector,waterfall,
    stream:(media,b,ratio)=>waterfall.stream(media,b,ratio)||inspector.stream(media,b,ratio)};
})(window);