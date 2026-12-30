/* Native downloads, no APK bytes/credentials in the WebView. Only user clicks install. */
const androidUpdates=(()=>{
  let app,status,pollTimer,hourTimer,wantInstall=false,installing=false,form,lastAuto=0;
  let generation=0,readSequence=0,appliedRead=0;
  let historyEntries=[],historyPage=1;
  const historyState=()=>releaseHistoryPages.split(historyEntries,historyPage);
  function versionCard(item,opened=false){
    const details=ui.el('details');details.open=opened;details.append(ui.el('summary','',item.title));let loaded=false;
    const hydrate=()=>{if(details.open&&!loaded){loaded=true;details.append(ui.el('pre','update-notes',item.text));}};
    RHFilesUI.listen(details,'toggle',hydrate,undefined,'updates.history.expand');hydrate();return details;
  }
  function renderHistoryOlder(){
    const node=$('update-history-older');if(!node)return;const focused=document.activeElement?.id;node.replaceChildren();
    const state=historyState();historyPage=state.page;
    const heading=ui.el('div','release-log-heading');heading.append(ui.el('h3','','历史记录'));node.append(heading);
    if(!state.totalOlder){node.append(ui.el('p','muted','暂无更早的更新记录。'));return;}
    const pager=ui.el('nav','release-log-pagination');pager.setAttribute('aria-label','历史记录翻页');
    const previous=button('update-history-previous','上一页',()=>setHistoryPage(historyPage-1)),next=button('update-history-next','下一页',()=>setHistoryPage(historyPage+1));
    previous.disabled=state.page===1;next.disabled=state.page===state.pages;
    const count=ui.el('output','',state.page+'/'+state.pages);count.setAttribute('aria-live','polite');
    pager.append(previous,count,next);heading.append(pager);
    for(const item of state.older)node.append(versionCard(item));
    if(focused==='update-history-previous'||focused==='update-history-next'){
      const wanted=$(focused);(wanted&&!wanted.disabled?wanted:focused==='update-history-next'?previous:next)?.focus();
    }
  }
  function setHistoryPage(page){historyPage=releaseHistoryPages.split(historyEntries,page).page;renderHistoryOlder();return historyState();}
  function renderHistory(){
    const node=$('app-changelog');if(!node)return;node.replaceChildren();
    const recent=ui.el('section','release-log-section');recent.id='update-history-recent';recent.append(ui.el('h3','','最新更新'));
    const state=historyState();historyPage=state.page;
    for(const [i,item]of state.recent.entries())recent.append(versionCard(item,i===0));
    if(!state.total)recent.append(ui.el('p','muted','暂无更新记录。'));
    const older=ui.el('section','release-log-section');older.id='update-history-older';node.append(recent,older);renderHistoryOlder();
  }
  function mutate(){generation++;clearTimeout(pollTimer);}
  const $=id=>document.getElementById(id);
  const active=s=>['checking','downloading','verifying'].includes(s);
  const labels={idle:'尚未检查更新',checking:'正在检查更新…',latest:'当前已是最新版本',available:'发现新版本',downloading:'正在下载 APK…',verifying:'正在校验 APK…',ready:'APK 已下载并校验，可以安装',failed:'更新失败',canceled:'更新已取消'};
  function button(id,label,handler,primary=false){const b=ui.el('button',primary?'primary':'',label);b.id=id;b.type='button';RHFilesUI.assign(b,"click",()=>Promise.resolve().then(handler).catch(app.error),"android.web.js.updates.button.cdbfd49f3fbf");return b;}
  async function load(){const current=generation,sequence=++readSequence,next=await api.native('update.status');if(current!==generation||sequence<appliedRead)return status;appliedRead=sequence;status=next;paint();schedule();return status;}
  function schedule(){
    clearTimeout(pollTimer);
    if(active(status?.state))pollTimer=setTimeout(()=>load().catch(app.error),700);
  }
  // Local to this client. Older APKs reject unknown native update settings.
  const componentPreference='rhfiles.android.autoApplyPlugins';
  function autoApplyPlugins(){
    try{return localStorage.getItem(componentPreference)==='1';}catch{return false;}
  }
  async function saveSettings(){
    const {autoApplyPlugins:enabled,...config}=values();
    status=await api.native('update.save',config);
    if(!!enabled!==autoApplyPlugins())localStorage.setItem(componentPreference,enabled?'1':'0');
    if(enabled&&status.config.autoCheck&&workbench.primary()&&typeof componentUpdates!=='undefined')
      void componentUpdates.check(false,true,status.config[status.config.source]);
  }
  async function check(manual,reason){
    const config=status?.config;
    if((manual||config?.autoCheck)&&typeof componentUpdates!=='undefined'){
      // A manual check is read-only. The updater pins the offered revision,
      // verifies it natively and defers installation while file tasks run.
      const apply=!manual&&autoApplyPlugins()&&workbench.primary();
      void componentUpdates.check(manual,apply,config?.[config.source]);
    }
    mutate();const current=generation,next=await api.native('update.check',{manual,reason});if(current!==generation)return;status=next;paint();schedule();
  }
  function values(){return Object.fromEntries([...form.elements].filter(e=>e.name).map(e=>[e.name,e.type==='checkbox'?e.checked:e.value]));}
  function showSource(){if(!form)return;const source=form.elements.source.value;$('update-github-field').hidden=source!=='github';$('update-cnb-field').hidden=source!=='cnb';$('update-proxy-field').hidden=!form.elements.proxyEnabled.checked;}
  async function build(){
    const node=$('app-updates');node.hidden=false;node.replaceChildren(ui.el('h2','','应用更新'));
    const note=ui.el('p','muted','优先通过插件更新功能。插件可单独安装，部分更新需重新加载或重启。底包升级需要手动下载 APK 并在系统中确认安装。');node.append(note);
    form=ui.el('form','update-form');
    function field(name,label,type,options){
      const row=ui.el('label','',label),input=document.createElement(options?'select':'input');input.name=name;
      if(options)for(const [value,text] of options){const option=ui.el('option','',text);option.value=value;input.append(option);}else input.type=type || 'text';
      input.autocomplete='off';input.spellcheck=false;row.append(input);return row;
    }
    form.append(field('autoCheck','自动检查（启动、进入设置、每小时）','checkbox'),field('source','更新源',null,[['cnb','CNB（默认）'],['github','GitHub']]));
    form.append(field('autoApplyPlugins','自动检查时安装已验证的兼容插件（不下载 APK）','checkbox'));
    const cnb=field('cnb','CNB 仓库地址');cnb.id='update-cnb-field';form.append(cnb);
    const github=field('github','GitHub 仓库地址');github.id='update-github-field';form.append(github);
    form.append(field('proxyEnabled','使用 HTTP 网络代理（CNB / GitHub 更新）','checkbox'));
    const proxy=field('proxy','代理地址，例如 http://192.168.0.10:7890');proxy.id='update-proxy-field';form.append(proxy);
    form.append(ui.el('p','muted','手机上的 127.0.0.1 指手机本身；使用电脑代理请填电脑的局域网 IP。公开更新无需填写发布令牌。'));
    const save=ui.el('button','','保存更新设置');save.id='update-save';save.type='submit';form.append(save);
    RHFilesUI.listen(form,'change',showSource,undefined,"android.web.js.updates.build.93ed1f3ca9a6");
    RHFilesUI.assign(form,"submit",async e=>{e.preventDefault();save.disabled=true;mutate();try{await saveSettings();wantInstall=false;form=null;ui.toast('更新设置已保存');await onSettings();}catch(error){app.error(error);}finally{save.disabled=false;}},"android.web.js.updates.build.8d3ac035151b");
    const card=ui.el('section','update-summary');
    const components=ui.el('section','plugin-group');
    const appVersion=ui.el('section','plugin-group');
    const info=ui.el('p','kv');info.id='update-state';info.setAttribute('role','status');const progress=document.createElement('progress');progress.id='update-progress';progress.hidden=true;
    const pending=ui.el('section');pending.id='update-pending-notes';pending.append(ui.el('h3','','待更新版本日志'));
    const notes=ui.el('pre','update-notes');notes.id='update-notes';pending.append(notes);
    const actions=ui.el('div','button-row');actions.id='update-actions';actions.append(
      button('update-check','立即检查',()=>check(true,'manual')),
      button('update-copy-diagnostics','复制更新诊断',async()=>{await ui.copyText('RHFiles Android '+(status.currentVersion||'')+' code '+status.currentCode+'\n更新源：'+status.config.source+'\n目录：'+status.config[status.config.source]+'\n待安装：'+(status.release?status.release.version+' ('+status.release.versionCode+')':'未选择')+'\n安装文件：'+(status.installArtifact||status.release?.fileName||'未准备')+'\n状态：'+status.state+'\n'+(status.message?.trim()||'系统没有提供具体原因'));ui.toast('更新诊断已复制（不含密码）');}),
      button('update-download','下载并安装',async()=>{mutate();wantInstall=true;try{status=await api.native('update.download');paint();schedule();}catch(e){wantInstall=false;throw e;}},true),
      button('update-install','继续安装',install,true),
      button('update-cancel','取消',async()=>{mutate();wantInstall=false;status=await api.native('update.cancel');paint();schedule();}));
    appVersion.append(ui.el('h3','','主程序'),info,progress,actions);
    card.append(appVersion,components);
    node.append(card,pending,form);
    componentUpdates.mount(components);
    const history=ui.el('section','installed-changelog');history.id='app-changelog';node.append(history);
    try{
      const response=await fetch('CHANGELOG.txt');if(!response.ok)throw Error('HTTP '+response.status);
      historyEntries=releaseNotes.sections(await response.text());renderHistory();
    }catch{history.append(ui.el('p','muted','本地更新记录读取失败，请重新打开设置。'));}
    for(const e of form.elements)if(e.name){const value=status.config[e.name] ?? ({source:'cnb',cnb:'https://cnb.cool/railgunhamster/RHFiles'})[e.name];if(e.type==='checkbox')e.checked=!!value;else e.value=value ?? '';}
    form.elements.autoApplyPlugins.checked=autoApplyPlugins();
    showSource();paint();
  }
  async function install(){
    if(installing)return;installing=true;wantInstall=false;
    try{const result=await api.native('update.install');ui.toast(result==='permission'?'请允许 RHFiles 安装应用；返回后继续系统安装确认':'请在系统安装窗口确认更新');}
    catch(error){try{await load()}catch{}throw error;}
    finally{installing=false;}
  }
  function paint(){
    if(!status)return;
    const chip=$('app-update-chip');if(chip){chip.hidden=!['available','downloading','verifying','ready'].includes(status.state);chip.dataset.state=status.state;chip.setAttribute('aria-label',status.state==='available'?'发现 RHFiles '+status.release?.version+'，查看更新':status.state==='ready'?'更新已下载，继续安装':labels[status.state]);chip.title=chip.getAttribute('aria-label');}paintHome();
    if($('update-state')&&form){
      const r=status.release,progress=$('update-progress'),running=active(status.state);
      $('update-state').textContent=labels[status.state]+(r?' · '+r.version:'')+(status.state==='downloading'?'\n'+fmt.size(status.bytes)+' / '+fmt.size(r.size)+' · '+fmt.size(status.bytes/Math.max(1,(Date.now()-status.started)/1000))+'/s（平均）':'')+(status.message?'\n'+status.message:status.state==='failed'?'\n系统未提供具体原因，请复制更新诊断。':'');
      $('update-state').classList.toggle('danger',status.state==='failed');
      $('update-pending-notes').hidden=!r?.notes;
      $('update-notes').textContent=releaseNotes.sections(r?.notes)[0]?.text||'';
      progress.hidden=!['downloading','verifying'].includes(status.state);progress.max=r?.size || 1;progress.value=status.bytes || 0;
      $('update-check').disabled=running;
      $('update-download').hidden=!r || !['available','failed','canceled'].includes(status.state);
      $('update-install').hidden=status.state!=='ready';$('update-cancel').hidden=!running&&status.state!=='ready';
      for(const e of form.elements)e.disabled=running;
    }
    if(status.state==='ready' && wantInstall && !document.hidden)install().catch(app.error);
    if(['failed','canceled','latest'].includes(status.state))wantInstall=false;
  }
  function paintHome(){
    const home=$('home');if(!home)return;
    let card=$('home-update-card');
    if(!status||!['available','downloading','verifying','ready'].includes(status.state)){card?.remove();return;}
    if(!card){
      card=button('home-update-card','',()=>app.go({screen:'tool',tool:'settings',section:'updates'}));card.className='home-update-card';
      const mark=ui.el('span','update-mark');mark.innerHTML=ui.icon('download');const copy=ui.el('span','update-copy');copy.append(ui.el('strong'),ui.el('small'));const arrow=ui.el('span','update-arrow');arrow.innerHTML=ui.icon('next');card.append(mark,copy,arrow);home.prepend(card);
    }
    card.querySelector('strong').textContent=status.state==='available'?'发现新版本 '+status.release?.version:labels[status.state];
    card.querySelector('small').textContent=status.state==='available'?'查看更新内容':status.state==='ready'?'已完成校验，轻点继续安装':'后台处理，不影响浏览文件';
  }
  async function onSettings(){
    await load();if(!form)await build();
    await check(false,'settings');
  }
  function init(context){
    app=context;if(!api.updatesAvailable())return;
    const chip=button('app-update-chip','',()=>app.go({screen:'tool',tool:'settings',section:'updates'}));chip.className='icon-btn update-indicator';chip.innerHTML=ui.icon('download');chip.hidden=true;document.querySelector('.topbar').insertBefore(chip,$('btn-overflow'));
    load().then(()=>{lastAuto=Date.now();if(workbench.primary())return check(false,'startup');}).catch(app.error);
    if(workbench.primary())hourTimer=setInterval(()=>{if(!document.hidden){lastAuto=Date.now();check(false,'hour').catch(app.error);}},3600000);
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)load().then(()=>{if(workbench.primary()&&Date.now()-lastAuto>=3600000){lastAuto=Date.now();return check(false,'hour');}}).catch(app.error);});
  }
  return {init,onSettings,paintHome,historyState,setHistoryPage,autoApplyPlugins};
})();
