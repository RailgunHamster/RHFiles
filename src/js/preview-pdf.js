// The reader owns only this inspector slot. Late worker results must never
// blank the next preview or take focus from the file list.
(function(root){
  'use strict';
  let current,styles;
  function loadStyle(){
    if(styles)return styles;
    const link=document.createElement('link');
    link.rel='stylesheet';
    link.href='css/preview-pdf.css';
    styles=new Promise((resolve,reject)=>{
      RHFilesUI.listen(link,'load',resolve,{once:true},'preview.pdf.style.loaded');
      RHFilesUI.listen(link,'error',()=>{
        link.remove();styles=null;reject(Error('PDF layout unavailable'));
      },{once:true},'preview.pdf.style.error');
      document.head.append(link);
    });
    return styles;
  }
  function dispose(){
    const old=current;
    current=null;
    if(!old)return;
    cancelAnimationFrame(old.pending);
    RHFilesPdfReader.destroy();
    old.host.remove();
  }
  function mount(file,isCurrent){
    dispose();
    const content=document.getElementById('preview-content');
    const host=document.createElement('div');
    host.className='pdf-preview-host';
    content.replaceChildren(host);
    const item=current={host};
    const live=()=>item===current&&host.isConnected&&isCurrent();
    item.pending=requestAnimationFrame(async()=>{
      try{
        if(!live())return;
        await loadStyle();
        if(!live())return;
        await RHFilesPdfReader.open(host,{
          docked:true,path:file.path,name:file.name,language:_lang,
          source(){
            if(!live())throw Error('PDF selection changed');
            const url=convertFileSrc(file.path);
            return {url,...(Number.isSafeInteger(file.size)&&file.size>0?{length:file.size}:{})};
          },
          fullscreen(enabled){if(live())togglePreviewFullscreen(enabled);},
          onFullscreen(sync){item.sync=sync;sync(document.body.classList.contains('preview-fullscreen-active'));},
          openWindow:()=>live()&&RHFilesAPI.invoke('pdf.reader.open',{path:file.path}),
          systemOpen:()=>live()&&call('open_file',{path:file.path}),
          close(){if(live())setInspectorMode('closed',false);return {opened:false};}
        });
      }catch(error){
        if(live())host.textContent=String(error.message||error);
      }
    });
  }
  root.RHPreviewPdf={mount,dispose,fullscreen:enabled=>current?.sync?.(enabled),
    register:api=>RHFilesPdfReader.register(api,true)};
})(window);