// A published update swaps the generation selected by new documents. Existing
// views and their tasks continue on the generation named in document.baseURI.
const componentUpdates = (() => {
  const words = {
    zh: {title:'功能插件', check:'检查插件更新', checking:'正在检查插件…', apply:'更新插件', downloading:'正在下载并校验插件…', current:'插件已是最新', applied:'插件已更新，重新打开功能窗口后生效。', available:'可更新', bundled:'随应用安装', generation:'插件版本', failed:'插件更新失败', restartLabel:'重启以启用新版核心', restartPending:'新版核心插件已就绪，重启应用后生效。', restartBusy:'有文件任务正在进行，结束后可重启启用新版核心。', rolledBack:'检测到上次插件启动异常，已自动回滚到稳定版本。'},
    en: {title:'Feature plugins', check:'Check plugin updates', checking:'Checking plugins…', apply:'Update plugins', downloading:'Downloading and verifying plugins…', current:'Plugins are up to date', applied:'Plugins updated. Reopen the feature window to use them.', available:'Available', bundled:'Included with the app', generation:'Plugin generation', failed:'Plugin update failed', restartLabel:'Restart to activate new core', restartPending:'Core plugin update is ready. Restart the app to activate.', restartBusy:'Finish active file tasks before restarting.', rolledBack:'Rolled back automatically after a plugin startup failure.'},
  };
  const activation = {
    zh: {label:'在此窗口启用新版',busy:'有文件任务正在进行，结束后可在此窗口启用新版。'},
    en: {label:'Use new plugins in this window',busy:'Finish active file tasks before reloading this window.'},
  };
  let actions, language, root, offer, running, message, activeRevision, lastCheck=0, lastSource='', pendingRestart=false, bootConfirmed=false, rawInvoke=null;
  let liveRevision='',currentSequence=0;
  // The hourly tick is anchored to startup, while the first request starts
  // later. Leave room for startup and timer jitter. A slow response or a
  // deferred install must never move the next check an extra hour away.
  const automaticCheckCooldown=55*60*1000;
  let install=null, retry=null, settings, restartRequested=false, restartCore;
  function liveUi(change){
    return !change.requiresRestart&&!!change.changed?.length&&change.changed.every(id=>/^native-(?:x64|x86|arm64|arm)-(?:ui-(?:desktop|mobile|panels|files)|desktop-(?:search|protocols|preferences|files|system|devices|media|vcs|permissions|cloud)|archive-engine|nearby-transfer)$/.test(id));
  }
  function activationHint(change){
    const zh=language()==='zh';
    if(change.requiresRestart)return zh?'需重启应用':'App restart required';
    if(liveUi(change))return zh?'直接生效':'Applies live';
    return zh?'刷新窗口生效':'Reload window to apply';
  }
  function updateFailure(error){
    const detail=String(error?.message||error);
    const isolated=detail.match(/\[plugin_quarantined\]\s*(\d+)|Plugin revision was quarantined after startup failures/i);
    if(!isolated)return (words[language()]||words.en).failed+' · '+detail;
    const seq=isolated[1];
    return language()==='zh'
      ? '启动保护已隔离'+(seq?'第 '+seq+' 代插件':'该版本')+'，请等待新版或检查应用更新。'
      : 'Startup protection blocked '+(seq?'plugin generation '+seq:'this revision')+'. Wait for a newer revision or check for app updates.';
  }
  // Keep the public apply and activate actions independent. Only an install
  // requested from Settings (or by the opt-in scheduler) owns this handoff.
  function editing(){
    const docs=[document],host=workbench();
    if(host){
      docs.push(host.document);
      for(const pane of host.document.querySelectorAll?.('iframe.file-pane')||[]){
        if(!pane.contentDocument)return true;
        docs.push(pane.contentDocument);
      }
    }
    return docs.some(doc=>doc.activeElement?.matches?.('textarea,input:not([type=checkbox],[type=radio],[type=button],[type=range]),[contenteditable=true]')||
      doc.querySelector?.('input.rename-input,.tab-rename-input,dialog[open]'));
  }
  function beginInstall(revision,automatic,staged=false){
    if(install||running||restartRequested||(!revision&&!staged))return;
    install={revision,automatic,source:lastSource,downloaded:staged,restart:staged};
    return advance(install);
  }
  async function advance(job){
    if(install!==job)return;
    const later=()=>{
      message=language()==='zh'?(job.restart?'插件已下载，等待空闲后自动重启。':'任务或编辑结束后将自动继续更新。'):
        (job.restart?'Plugins downloaded. Waiting to restart when idle.':'Update will resume after editing and file tasks finish.');
      retry=setTimeout(()=>advance(job),job.restart?5000:2500);
      retry?.unref?.();
    };
    retry=null;
    try{
      const config=await settings();
      if(config.source!==job.source||job.automatic&&config.autoInstall===false)return;
      if(running||editing()||config.shellBusy)return later();
      if(!job.downloaded){
        if(offer?.revision!==job.revision||!offer.available)return;
        const result=await actions.invoke('plugins.update.apply',{revision:job.revision});
        if(result.deferred)return later();
        if(!result.applied||result.revision!==job.revision)return;
        job.downloaded=true;
        job.restart=!!result.requiresRestart;
      }
      if(job.restart){
        if(!job.automatic||!config.autoRestart)return;
        const result=await restartCore(job);
        if(result.busy)return later();
        return;
      }
      if(pendingRestart||activeRevision!==job.revision||!needsReload())return;
      if(editing())return later();
      const result=await actions.invoke('plugins.update.activate');
      if(result.busy)return later();
    }catch(error){
      if(job.restart&&/\[update_(busy|deferred|other_instances)\]/.test(String(error)))return later();
      message=updateFailure(error);
    }finally{
      if(!retry)install=null;
      paint();
    }
  }
  // Android mounts a file pane inside the window which owns input and drawing.
  // A reload inside just the iframe would leave gestures on the old generation.
  function workbench(){
    try{
      const frame=globalThis.frameElement,host=globalThis.parent;
      if(frame?.matches('iframe.file-pane')&&host?.RHFilesWorkbench&&
        host.document.getElementById('workbench')?.contains(frame))return host;
    }catch{/* Foreign documents never control navigation. */}
    return null;
  }
  const revisionOf=doc=>new URL(doc.baseURI).pathname.match(/^\/__rhfiles_cordis\/(bundled|[0-9a-f]{64})\//)?.[1];
  function acceptDocument(state){
    if(!Array.isArray(state.compatibleDocuments)||state.pendingRestart)return;
    const host=workbench(),same=doc=>state.compatibleDocuments.includes(revisionOf(doc));
    if(same(document)&&(!host||same(host.document)))liveRevision=state.revision;
  }
  function needsReload(){
    const host=workbench(),pane=revisionOf(document);
    return !!(activeRevision && activeRevision!==liveRevision && pane &&
      (pane!==activeRevision || (host&&revisionOf(host.document)!==activeRevision)));
  }
  function reloadWindow(){
    const destination=workbench()?.location||location;
    const url=new URL(destination.href);
    url.pathname=url.pathname.replace(/^\/__rhfiles_cordis\/(?:bundled|[0-9a-f]{64})\//,'/');
    url.searchParams.set('rhfiles-revision',activeRevision);
    setTimeout(()=>destination.replace(url.href),0);
  }
  async function finishLegacyActivation(){
    // Old APKs unpin only the child on "activate". A normally created pane
    // always has a pinned path. Repair just that explicit, single-pane handoff.
    const host=workbench();
    if(!host||new URL(location.href).pathname!=='/index.html'||host.RHFilesWorkbench.dual(globalThis))return false;
    const revision=revisionOf(document);
    if(!revision||revision==='bundled'||revision===revisionOf(host.document)||
       new URL(host.location.href).searchParams.get('rhfiles-revision')===revision)return false;
    const state=await rawInvoke('component_status',{});
    if(state.pendingRestart||state.revision!==revision)return false;
    return !!(await actions.invoke('plugins.update.activate')).reloading;
  }

  function paint() {
    if (!root?.isConnected) return;
    const w=words[language()]||words.en;
    const controls=root.ownerDocument.createElement('div');
    controls.className='settings-actions button-row';
    const title=document.createElement('h3');title.textContent=w.title;
    const status=document.createElement('p');status.setAttribute('role','status');
    // An unpinned settings window can still report the active host generation.
    // Never label a window awaiting activation with the newer revision.
    const verified=activeRevision&&!needsReload()&&!pendingRestart;
    status.textContent=message===w.current&&needsReload()?w.applied:
      message===w.current&&verified&&currentSequence?w.current+' · '+w.generation+' '+currentSequence:message||'';
    const button=(label,fn,site)=>{
      const b=document.createElement('button');b.type='button';b.className='dialog-btn';b.textContent=label;b.disabled=!!(running||install);
      RHFilesUI.listen(b,'click',()=>fn().catch(()=>{}),undefined,site);
      controls.append(b);
    };
    button(w.check,async()=>{
      const config=await settings();
      return check(true,config.autoRestart===true,config.source);
    },'plugins.update.check');
    if(offer?.available)button(w.apply,async()=>beginInstall(offer?.revision,false),'plugins.update.apply');
    if(pendingRestart)button(w.restartLabel,()=>actions.invoke('plugins.update.restart'),'plugins.update.restart');
    else if(!install&&needsReload())button((activation[language()]||activation.en).label,()=>actions.invoke('plugins.update.activate'),'plugins.update.activate');
    root.replaceChildren(title,status,controls);
  }
  function register(api,raw,options,getLanguage,canUpdate,saveWindow,restartApp) {
    actions=api;rawInvoke=raw;language=getLanguage;settings=options;
    const schema=(properties={},required=[])=>({type:'object',properties,required,additionalProperties:false});
    api.register('plugins.update.status',()=>raw('component_status',{}),{params:schema(),risk:'read'});
    async function request(expectedRevision=null){
      if(running)throw new Error('Plugin update already in progress');
      const w=words[language()]||words.en;
      running=true;message=expectedRevision?w.downloading:w.checking;paint();
      try{
        if(expectedRevision && !await canUpdate(!!install?.automatic)){
          message=(language()==='zh'?'文件任务完成后可更新插件。':'Plugin updates can resume when file tasks finish.');
          return {available:true,applied:false,deferred:true,revision:expectedRevision};
        }
        const {source,proxy}=await options();
        if(!expectedRevision){lastSource=source;lastCheck=Date.now();}
        const result=await raw('component_update',{source,proxy:proxy||null,expectedRevision});
        offer=result.applied?null:result;
        if(result.applied){
          if(!result.requiresRestart)currentSequence=result.sequence||0;
          if(result.requiresRestart){pendingRestart=true;}
          else{
            pendingRestart=false;
            const live=liveUi(result);
            if(live&&!needsReload())liveRevision=result.revision;
            activeRevision=result.revision;
            // New factories are already published by the verified native host.
            // Wake idle windows without unmounting documents or in-flight tasks.
            const workspace=globalThis.RHWorkspace||globalThis.parent?.RHWorkspace;
            workspace?.invalidate();
            try{localStorage.setItem('rhfiles.workspace.generation',activeRevision);}catch{}
          }
        }
        // A second check for a staged native package returns requiresRestart
        // without an offer. Keep both the status and the restart action visible.
        if(result.requiresRestart&&!result.available)pendingRestart=true;
        if(result.available&&!result.applied){
          const size=Intl.NumberFormat(language(),{style:'unit',unit:'kilobyte',maximumFractionDigits:1}).format(result.downloadBytes/1000);
          message=w.available+' · '+activationHint(result)+' · '+size+' · '+result.changed.join(', ');
        }else if(pendingRestart)message=w.restartPending;
        else if(result.applied)message=w.applied;
        else if(result.unpublished)message=language()==='zh'?'当前更新源尚未为此底包发布插件':'No plugin release for this build on this source';
        else message=w.current;
        if(result.applied&&!result.requiresRestart&&liveRevision===result.revision){
          message=language()==='zh'?'插件已生效，进行中的任务继续使用原版本。':'Plugins updated. Running tasks keep their original version.';
        }
        return result;
      }catch(error){offer=null;message=updateFailure(error);throw error;}
      finally{running=false;paint();}
    }
    api.register('plugins.update.check',()=>request(),{params:schema(),risk:'read'});
    api.register('plugins.update.apply',p=>request(p.revision),{params:schema({revision:{type:'string',minLength:64,maxLength:64}},['revision']),risk:'write'});
    api.register('plugins.update.activate',async()=>{
      const state=await raw('component_status',{});
      activeRevision=state.revision;
      pendingRestart=!!state.pendingRestart;
      if(pendingRestart||install&&activeRevision!==install.revision)return {reloading:false};
      if(!needsReload())return {reloading:false};
      if(!await canUpdate()){
        message=(activation[language()]||activation.en).busy;
        paint();
        return {reloading:false,busy:true};
      }
      if(install&&editing())return {reloading:false,busy:true};
      if(saveWindow)await saveWindow();
      reloadWindow();
      return {reloading:true,revision:activeRevision};
    },{params:schema(),risk:'ui'});
    restartCore=async job=>{
      const w=words[language()]||words.en;
      if(restartRequested)return {restarting:true};
      const allowed=config=>config.autoRestart===true&&config.autoInstall===true&&config.source===job.source;
      if(job){
        if(!allowed(await options()))return {restarting:false};
        const state=await raw('component_status',{});
        if(!state.pendingRestart||state.rolledBack)return {restarting:false};
      }
      if(!await canUpdate(!!job)){
        message=w.restartBusy;
        paint();
        return {restarting:false,busy:true};
      }
      if(saveWindow)await saveWindow();
      if(job){
        if(!await canUpdate(true))return {restarting:false,busy:true};
        const config=await options();
        if(!allowed(config))return {restarting:false};
        if(config.shellBusy||editing())return {restarting:false,busy:true};
      }
      if(restartRequested)return {restarting:true};
      restartRequested=true;
      try{
        if(restartApp)await restartApp();
        else await raw('component_restart',{automatic:!!job});
      }catch(error){restartRequested=false;throw error;}
      return {restarting:true};
    };
    api.register('plugins.update.restart',()=>restartCore(null),{params:schema(),risk:'write'});
  }
  async function confirmBoot(){
    if(!rawInvoke||bootConfirmed)return {confirmed:false};
    bootConfirmed=true;
    try{
      if(await finishLegacyActivation())return {confirmed:false,reloading:true};
      const ok=await rawInvoke('component_boot_ok',{});
      return {confirmed:!!ok};
    }catch{return {confirmed:false};}
  }
  async function mount(node){
    root=node;if(!root||!actions)return;
    paint();
    try{
      const state=await actions.invoke('plugins.update.status'),w=words[language()]||words.en;
      acceptDocument(state);
      activeRevision=state.revision;currentSequence=state.sequence||0;
      pendingRestart=!!state.pendingRestart;
      if(!message){
        message=pendingRestart?w.restartPending:state.rolledBack?w.rolledBack:state.diagnostic||(state.sequence?w.generation+' '+state.sequence:w.bundled);
      }
    }catch(error){if(!message)message=String(error?.message||error);}
    paint();
  }
  async function check(manual,autoApply,source,cooldown=automaticCheckCooldown){
    if(!actions||running||install||restartRequested)return;
    const elapsed=Date.now()-lastCheck;
    if(!manual&&source===lastSource&&elapsed>=0&&elapsed<cooldown){
      if(autoApply&&offer?.available)await beginInstall(offer.revision,true);
      else if(autoApply&&(pendingRestart||offer?.requiresRestart))await beginInstall(null,true,true);
      return;
    }
    lastSource=source;lastCheck=Date.now();
    try{
      const result=await actions.invoke('plugins.update.check');
      // Opting in while an earlier check is in flight must use its result.
      if(autoApply||(!manual&&(await settings()).autoRestart===true)){
        if(result.available)await beginInstall(result.revision,true);
        else if(result.requiresRestart)await beginInstall(null,true,true);
      }
    }catch{/* The plugin panel retains the error; shell update checks run independently. */}
  }
  return {register,mount,check,confirmBoot};
})();
