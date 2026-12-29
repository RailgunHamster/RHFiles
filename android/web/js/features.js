/* Android capability pages. Every visible operation reaches a real native command. */
const androidFeatures = (() => {
  let app, jobTimer, toolGeneration = 0, mediaController, lastShare = '', lastJobs = [], resumePromise,appIconObserver;
  const appIconLoader=mobileList.thumbnailLoader(entry=>api.native('app.icon',{package:entry.path,maxEdge:64}));
  const refreshedJobs = new Set(), trackedJobs = new Map();
  let backCancelPending=false, jobsSeeded=false, pollPromise=null, pollAgain=false;
  const $ = id => document.getElementById(id);
  const textFile = name => /\.(txt|md|csv|log|json|xml|ini|cfg|toml|ya?ml|js|ts|rs|py|java|kt|c|h|cpp|css|html|sh)$/i.test(name);
  const active = j => ['queued','scanning','running','paused'].includes(j.state);
  const names = {copy:'复制',move:'移动',delete:'永久删除','batch-rename':'批量重命名','trash-delete':'清理回收站',trash:'移入回收站',restore:'恢复',zip:'压缩',extract:'解压',backup:'备份应用','cache-open':'缓存安装包'};
  const states = {queued:'排队',scanning:'计算大小',running:'进行中',paused:'已暂停',completed:'完成',failed:'失败',canceled:'已取消',interrupted:'上次运行中断'};
  const destinations = [
    ['remote','网络位置','network','SMB / FTP / WebDAV'], ['providers','外置存储与网盘','external','系统授权与文件提供者'],
    ['apps','应用管理','apps','启动、卸载与备份'], ['tasks','文件任务','tasks','队列、进度与记录'], ['trash','回收站','trash','恢复本机文件'],
  ];
  const button = (label, fn, cls = '') => {
    const symbol=({'添加网络位置':'network','授权文件夹 / 外置存储':'external','从系统网盘导入文件':'download','重新发现':'refresh','停止发现':'close','授权应用占用统计':'chart'})[label];
    const node=app.button(label,symbol||'other',fn,cls||'setting-row');if(!symbol)node.querySelector('svg')?.remove();return node;
  };
  const notice = (node, message) => node.append(ui.el('p','muted',message));
  const panel = () => $('sheet-panel');
  async function form(title, fields, submit, caption = '保存') {
    if(!ui.openSheet(title, [app.action('取消','close',()=>{})]))return null;
    const root=ui.el('form','feature-form');
    for(const f of fields) {
      const label=ui.el('label','',f.label), input=document.createElement(f.options?'select':'input');
      input.name=f.name;
      if(f.options) for(const [value,text] of f.options) {const option=ui.el('option','',text);option.value=value;input.append(option);}
      else input.type=f.type || 'text';
      if(f.value!==undefined)input.value=f.value;else if(!f.options)input.value='';
      input.required=!!f.required;input.autocomplete='off';input.spellcheck=false;
      if(f.type==='checkbox') input.checked=!!f.value;
      label.append(input);root.append(label);
    }
    const error=ui.el('p','danger');error.setAttribute('role','alert');
    const send=ui.el('button','primary',caption);send.type='submit';root.append(error,send);
    RHFilesUI.listen(root,'submit',async e=>{
      e.preventDefault();send.disabled=true;error.textContent='';
      const values=Object.fromEntries([...root.elements].filter(e=>e.name).map(e=>[e.name,e.type==='checkbox'?e.checked:e.value]));
      try {await submit(values);if(root.isConnected)ui.closeSheet();}catch(err){error.textContent=err.message || String(err);}finally{send.disabled=false;}
    },undefined,"android.web.js.features.form.79df2d74496f");panel().append(root);return root;
  }
  function scheduleJobPoll() {
    clearTimeout(jobTimer);
    if (!api.featuresAvailable() || document.hidden) return;
    const fast = trackedJobs.size > 0 || lastJobs.some(active);
    jobTimer = setTimeout(() => { pollJobs().catch(() => {}); }, fast ? 400 : 1500);
  }
  function paintTaskChip(running) {
    const chip = $('native-task-chip');
    if (!chip) return;
    if (!running.length) {
      if (!chip.hidden) {
        chip.hidden = true;
        chip.replaceChildren();
        chip.removeAttribute?.('aria-label');
      }
      return;
    }
    if (chip.hidden) chip.hidden = false;
    const activeJob = running.find(j => ['running', 'scanning'].includes(j.state))
      || running.slice().sort((a, b) => (a.started || 0) - (b.started || 0))[0];
    const opName = (activeJob.op === 'delete' && activeJob.args?.permanent === false)
      ? '移入回收站'
      : (names[activeJob.op] || activeJob.op);
    const dest = activeJob.args?.destination;
    const destText = dest ? (app.pathLabel ? app.pathLabel(dest) : fmt.displayPath(dest)) : '';
    const statePrefix = activeJob.state === 'paused' ? '已暂停 · '
      : activeJob.state === 'queued' ? '排队中 · '
      : activeJob.state === 'scanning' ? '准备中 · '
      : '正在';
    const titleText = destText ? `${statePrefix}${opName} → ${destText}` : `${statePrefix}${opName}`;
    const head = ui.el('span', 'native-task-head');
    if (activeJob.state !== 'paused') head.append(ui.el('span', 'spinner'));
    head.append(ui.el('span', 'native-task-title', titleText));
    if (running.length > 1) head.append(ui.el('span', 'native-task-queue', '排队 +' + (running.length - 1)));
    let metaText = states[activeJob.state] || '';
    const measured = activeJob.state === 'running' || activeJob.state === 'paused';
    const byItem = activeJob.op === 'batch-rename' || !activeJob.total;
    if (measured && byItem && activeJob.files > 0) {
      const pct = Math.min(100, Math.floor((activeJob.done || 0) * 100 / activeJob.files));
      metaText = `${activeJob.done || 0}/${activeJob.files} 项 (${pct}%)`;
    } else if (measured && activeJob.total > 0) {
      const pct = Math.min(100, Math.floor((activeJob.bytes || 0) * 100 / activeJob.total));
      metaText = `${fmt.size(activeJob.bytes || 0)} / ${fmt.size(activeJob.total)} (${pct}%)` + (activeJob.files > 0 ? ` · ${activeJob.done || 0}/${activeJob.files} 项` : '');
    } else if ((activeJob.bytes || 0) > 0) {
      metaText = fmt.size(activeJob.bytes);
    }
    const progress = document.createElement('progress');
    progress.className = 'native-task-progress';
    if (measured && byItem && activeJob.files > 0) {
      progress.max = activeJob.files;
      progress.value = activeJob.done || 0;
    } else if (measured && activeJob.total > 0) {
      progress.max = Math.max(activeJob.total, activeJob.bytes || 0, 1);
      progress.value = activeJob.bytes || 0;
    }
    chip.replaceChildren(head, ui.el('span', 'native-task-meta', metaText), progress);
    chip.setAttribute('aria-label', titleText + '，' + metaText + (running.length > 1 ? '，共 ' + running.length + ' 个任务' : ''));
  }
  async function enqueue(op, args, options = {}) {
    const id = await api.native('job.start', { op, args });
    const count = Array.isArray(args?.sources) ? args.sources.length : Array.isArray(args?.changes) ? args.changes.length : Array.isArray(args?.ids) ? args.ids.length : 1;
    trackedJobs.set(id, { op, label: options.label || names[op] || op, count });
    if(!lastJobs.some(job=>job.id===id))lastJobs.push({id,op,args,state:'queued',files:count,started:Date.now()});
    paintTaskChip(lastJobs.filter(active));
    const queuedAhead = lastJobs.filter(j => active(j) && j.id !== id).length;
    const defaultToast = queuedAhead > 0
      ? `已加入文件任务队列（前方 ${queuedAhead} 个任务）`
      : '已加入文件任务' + (options.label ? '：' + options.label : '');
    // The native progress card already acknowledges the enqueue. A second
    // toast at the same screen position would cover the card and its controls.
    if(options.toast || !window.rhfilesWorkspacePane?.nativeActive?.())ui.toast(options.toast || defaultToast);
    app.paneHost?.()?.notifyJobs?.(window);
    await pollJobs();
    return id;
  }
  async function pollJobs() {
    if (!api.featuresAvailable()) return;
    if (pollPromise) { pollAgain = true; return pollPromise; }
    pollPromise = (async () => {
      do {
        pollAgain = false;
        let jobs = await api.native('jobs');
        if (!Array.isArray(jobs)) jobs = [];
        const byId = new Map(jobs.map(j => [j.id, j]));
        for (const id of [...trackedJobs.keys()]) {
          if (!byId.has(id)) {
            try {
              const single = await api.native('job.status', { id });
              if (single && single.id) { byId.set(single.id, single); jobs = [single, ...jobs]; }
              else trackedJobs.delete(id);
            } catch { trackedJobs.delete(id); }
          }
        }
        lastJobs = jobs;
        const firstPoll = !jobsSeeded;
        jobsSeeded = true;
        const running = lastJobs.filter(active);
        for (const j of running) {
          if (!trackedJobs.has(j.id)) trackedJobs.set(j.id, { op: j.op, label: names[j.op] || j.op, count: j.files || 0 });
        }
        paintTaskChip(running);
        if (app.state.route.tool === 'tasks') paintJobs($('tool-extra'));
        if (firstPoll) {
          for (const j of lastJobs) {
            if (!active(j) && !trackedJobs.has(j.id)) refreshedJobs.add(j.id);
          }
        }
        const finished = lastJobs.filter(j => !active(j) && !refreshedJobs.has(j.id));
        const changedFiles = [];
        for (const j of finished) {
          refreshedJobs.add(j.id);
          const tracked = trackedJobs.get(j.id);
          trackedJobs.delete(j.id);
          const mutated = j.op !== 'cache-open' && (j.state === 'completed' || (j.done || 0) > 0 || (j.outputs?.length || 0) > 0 || (j.completed?.length || 0) > 0);
          if (mutated) changedFiles.push(j);
          if (tracked && j.op !== 'cache-open') {
            const opName = (j.op === 'delete' && j.args?.permanent === false) ? '移入回收站' : (names[j.op] || j.op);
            if (j.state === 'completed' && !running.length) {
              const doneCount = j.outputs?.length || j.completed?.length || j.done || 0;
              ui.toast('已完成' + opName + (doneCount ? ' ' + doneCount + ' 项' : ''));
            } else if (j.state === 'failed') {
              const failCount = j.failures?.length || 0;
              const reason = j.failures?.[0]?.message || j.message || '';
              ui.toast(opName + '未完全完成' + (failCount ? '（失败 ' + failCount + ' 项）' : '') + (reason ? '：' + fmt.displayPathText(reason) : '') + '，可在「文件任务」查看', 4500);
            } else if (j.state === 'canceled') {
              ui.toast('已取消' + opName + '任务');
            }
          }
        }
        if (changedFiles.length) {
          if (['folder', 'library', 'search', 'favorites'].includes(app.state.route.screen) && !app.state.task) {
            await app.refresh().catch(() => {});
          }
          app.paneHost?.()?.refreshOther?.(window);
          try {
            const status = await api.indexStatus();
            if (!status.indexing && changedFiles.some(j => j.finished > (status.lastFinishedMs || 0))) {
              await api.indexStart({ roots: app.state.roots.filter(r => !api.isVirtual(r.path)).map(r => r.path) });
            }
          } catch {}
        }
      } while (pollAgain);
    })();
    try { await pollPromise; } finally { pollPromise = null; scheduleJobPoll(); }
  }
  function trackTransfer(job){
    if(!job||!['copy','move'].includes(job.op))return;
    const index=lastJobs.findIndex(item=>item.id===job.id);
    if(index<0)lastJobs.push(job);else lastJobs[index]=job;
  }
  function cancelTransfersOnBack(busy=false){
    const transfers=lastJobs.filter(job=>active(job)&&['copy','move'].includes(job.op));
    if(!busy&&!transfers.length&&!backCancelPending)return false;
    if(backCancelPending)return true;
    if(!api.featuresAvailable()){ui.toast('文件操作仍在处理中，请稍候');return true;}
    backCancelPending=true;
    (async()=>{
      const jobs=await api.native('jobs'),selected=jobs.filter(job=>active(job)&&['copy','move'].includes(job.op));
      lastJobs=jobs;
      if(app.state.route.screen!=='home')return;
      if(!selected.length){if(busy)ui.toast('文件操作仍在处理中，请在任务中心查看');return;}
      if(!await ui.confirm('取消复制／移动任务？','正在进行 '+selected.length+' 个任务。已完成的文件会保留；未完成的移动来源不会主动删除。','取消任务'))return;
      // A task can complete during confirmation. Never cancel a new task that
      // was started later, or unrelated delete/extract/index operations.
      const ids=new Set(selected.map(job=>job.id)),current=await api.native('jobs'),failures=[];
      for(const job of current.filter(job=>ids.has(job.id)&&active(job))){try{await api.native('job.control',{id:job.id,action:'cancel'});}catch(e){failures.push(e.message||String(e));}}
      lastJobs=await api.native('jobs');await pollJobs();if(failures.length)throw Error(failures.join('\n'));
    })().catch(app.error).finally(()=>{backCancelPending=false;});
    return true;
  }
  function paintJobs(node) {
    const scroll=node.parentElement.scrollTop;
    // The native history is newest first, but the worker runs oldest first.
    // Never let the history limit push a pending job off the page.
    const pending=lastJobs.filter(active).sort((a,b)=>a.started-b.started);
    const jobs=[...pending,...lastJobs.filter(j=>!active(j)).slice(0,Math.max(0,100-pending.length))];
    // Keep focus, open details and in-flight touches on the same controls.
    // Only rebuild when identities, order, outcomes or available actions change.
    const stamp=JSON.stringify(jobs.map(j=>[j.id,j.started,j.op,j.state,j.args?.permanent,j.message,j.failures,j.outputs]));
    const reuse=node.jobRows?.stamp===stamp&&node.firstElementChild===node.jobRows.title;
    if(!reuse){
      const title=ui.el('h2','','文件任务');
      node.replaceChildren(title);
      node.jobRows={title,stamp,rows:[]};
      notice(node,'关闭页面不会中断正在运行的任务。失败和中断只保留结果与原因，不重试旧请求；再次操作请重新选择当前文件。');
      if(!jobs.length)notice(node,'暂无任务');
    }
    for(const [i,j] of jobs.entries()) {
      const cached=reuse&&node.jobRows.rows[i];
      const seconds=Math.max(1,((j.finished || Date.now())-j.started)/1000);
      const progress=cached?.progress||document.createElement('progress');
      const measured=!['queued','scanning'].includes(j.state);
      const byItem=j.op==='batch-rename'||!j.total;
      const amount=(byItem?j.done:j.bytes)||0, total=(byItem?j.files:j.total)||0;
      const items=(j.done||0)+'/'+(j.files||0)+' 项';
      let progressLabel=states[j.state];
      if(measured && total>0) {
        if(progress.max!==Math.max(total,amount))progress.max=Math.max(total,amount);
        if(!progress.hasAttribute?.('value')||progress.value!==amount)progress.value=amount;
        const pct=' ('+Math.floor(amount*100/progress.max)+'%)';
        progressLabel=byItem?items+pct:fmt.size(amount)+' / '+fmt.size(total)+pct+(j.files?' · '+items:'');
      } else if(measured && j.bytes)progressLabel=fmt.size(j.bytes);
      if(j.state==='running' && j.bytes>0)progressLabel+=' · '+fmt.size(Math.round(j.bytes/seconds))+'/s（平均）';
      if(!active(j) && !total){
        if(progress.max!==1)progress.max=1;
        const value=j.state==='completed'?1:0;
        if(!progress.hasAttribute?.('value')||progress.value!==value)progress.value=value;
      }else if(!measured||!total){if(progress.hasAttribute?.('value'))progress.removeAttribute('value');}
      const path=fmt.displayPathText(j.current);
      if(cached){
        if(cached.current.textContent!==path)cached.current.textContent=path;
        if(cached.label.textContent!==progressLabel)cached.label.textContent=progressLabel;
        continue;
      }
      const card=ui.el('article','task-card'),current=ui.el('p','muted',path),label=ui.el('p','',progressLabel);
      card.append(ui.el('strong','',(j.op==='delete'&&j.args?.permanent===false?'移入目标电脑回收站':names[j.op]||j.op)+' · '+states[j.state]));
      node.jobRows.rows.push({current,label,progress});
      card.append(current,label,progress);
      if(j.message)notice(card,fmt.displayPathText(j.message));
      for(const failure of j.failures || [])notice(card,fmt.displayPath(failure.path)+'\n'+fmt.displayPathText(failure.message));
      const guidance=fileTaskGuidance.forTask(j);
      if(guidance){const help=ui.el('details');help.append(ui.el('summary','',guidance.title+' · 怎么处理'));const steps=ui.el('ol');for(const text of guidance.steps)steps.append(ui.el('li','',text));help.append(steps);card.append(help);}
      const actions=ui.el('div','button-row');
      if(j.op==='cache-open'&&j.state==='completed')actions.append(button('安装',()=>api.native('cache.install',{jobId:j.id})));
      if(active(j)) {
        actions.append(button(j.state==='paused'?'继续':'暂停',async()=>{await api.native('job.control',{id:j.id,action:j.state==='paused'?'resume':'pause'});await pollJobs();}),
          button('取消',async()=>{if(await ui.confirm('取消任务？','已完成的文件会保留；未完成的移动来源不会主动删除。','取消任务')){await api.native('job.control',{id:j.id,action:'cancel'});await pollJobs();}}));
      }
      if(j.outputs?.length&&j.op!=='cache-open') {
        const details=ui.el('details');details.append(ui.el('summary','','输出位置'),ui.el('pre','',j.outputs.map(fmt.displayPath).join('\n')));card.append(details);
      }
      card.append(actions);node.append(card);
    }
    if(!reuse)node.parentElement.scrollTop=scroll;
  }
  async function renderTool(tool) {
    delete $('tool-extra').jobRows;
    appIconObserver?.disconnect();appIconObserver=null;
    const generation=++toolGeneration,node=$('tool-extra');node.replaceChildren(ui.el('p','','正在读取…'));
    const valid=()=>generation===toolGeneration && app.state.route.tool===tool;
    if(tool==='tasks'){await pollJobs();return;}
    if(tool==='nearby'){androidNearby.render(node);return;}
    if(tool==='history'){androidHistory.render(node,app);return;}
    if(tool==='remote') {
      const connections=await api.native('connections');if(!valid())return;
      node.replaceChildren(button('添加网络位置',()=>addRemote(),'primary'));notice(node,'SMB 只填主机名即可浏览该主机的共享文件夹；共享名可留空。添加为常用项后可从首页收藏夹或侧栏进入。密码由 Android Keystore 加密保存。');
      for(const c of connections) {
        const row=ui.el('article','network-location');
        const open=button(c.name,()=>c.path?app.go({screen:'folder',path:c.path,label:c.name}):undefined);open.className='network-open';open.setAttribute('aria-label',c.name);
        const connectionType=c.type==='rhfiles'?'RHFiles · 设备组':c.type==='sftp'?'SFTP · 已同步（此端暂不支持）':c.type.toUpperCase();
        const symbol=ui.el('span');symbol.innerHTML=ui.icon('network');const name=ui.el('span','network-name',c.name),type=ui.el('small',c.needsPassword?'credential-badge':'',c.needsPassword?'待补填密码':connectionType);open.replaceChildren(symbol,name,type);row.append(open);
        const actions=[];
        if(c.path){
          if(c.type==='rhfiles'){
            actions.push(app.action('打开回收站','trash',()=>app.go({screen:'tool',tool:'trash',remoteId:c.id,remoteName:c.name})));
            if(typeof app.promptDeviceWindowsPath==='function')actions.push(app.action('跳转电脑路径','computer',()=>app.promptDeviceWindowsPath(c.path)));
          }
          actions.push(app.action('编辑连接','rename',async()=>{const value=await api.native('connection.get',{id:c.id});if(valid())addRemote(value);}));
          const saved=app.state.favorites.some(entry=>entry.path===c.path);
          actions.push(app.action(saved?'取消常用':'添加为常用项','star',()=>{app.favorite({name:c.name,path:c.path,isDir:true});return renderTool(tool);}));
        }
        actions.push(app.action('移除连接','trash',async()=>{if(await ui.confirm('移除此连接？','移除登录配置和对应快捷访问，不会删除服务器文件。','移除')){await api.native('connection.delete',{id:c.id});app.removeFavoritePrefix(c.path||'remote://'+c.id+'/');await app.refreshLocations();await renderTool(tool);}},true));
        const more=button('更多',()=>ui.openSheet(c.name,actions));more.className='network-more';more.setAttribute('aria-label',c.name+' 的更多操作');more.innerHTML=ui.icon('more');row.append(more);node.append(row);
      }
      const discovery=ui.el('section','task-card');node.append(discovery);networkDiscovery(discovery,valid,connections);
      return;
    }
    if(tool==='providers') {
      const roots=await api.storageRoots();if(!valid())return;
      node.replaceChildren(ui.el('h2','','系统存储与网盘'));
      notice(node,'在系统选择器中选择 SD 卡、USB 或网盘。网盘需要安装已登录的系统文件提供者；部分网盘只允许选择文件，不能授权整个目录。');
      node.append(button('授权文件夹 / 外置存储',async()=>{const paths=await api.native('tree.pick');app.state.roots=await api.storageRoots();if(paths?.length)await app.go({screen:'folder',path:paths[0],label:'授权文件夹'});}),
        button('从系统网盘导入文件',async()=>{const paths=await api.native('document.pick');if(paths?.length){app.setClipboard('copy',paths);await app.go({screen:'folder',path:app.internalRoot?app.internalRoot():app.state.root,label:'内部存储'});}}));
      for(const root of roots.filter(r=>r.provider&&!r.network)) {
        node.append(button(root.label,()=>app.go({screen:'folder',path:root.path,label:root.label})),button('撤销授权：'+root.label,async()=>{
          if(await ui.confirm('撤销此存储授权？','不会删除其中的文件。','撤销')){await api.native('tree.forget',{path:root.path});app.state.roots=await api.storageRoots();await renderTool(tool);}
        }));
      }return;
    }
    if(tool==='apps') {
      const apps=await api.native('apps');if(!valid())return;
      node.replaceChildren(ui.el('h2','','应用管理'));
      notice(node,'默认显示用户应用。未授权用量访问时只显示安装包大小，不把它冒充完整占用。分包应用备份为包含所有 APK 的 ZIP，不是可直接安装的单个 APK。');
      node.append(button('授权应用占用统计',()=>api.native('usage.settings')));
      const query=document.createElement('input');query.type='search';query.placeholder='搜索应用名或包名';query.setAttribute('aria-label','搜索应用');node.append(query);
      let system=false;const toggle=button('显示系统应用：关',()=>{system=!system;toggle.querySelector('span').textContent='显示系统应用：'+(system?'开':'关');paint();});node.append(toggle);
      const list=ui.el('div');node.append(list);
      function paint(){
        appIconObserver?.disconnect();
        const loadIcon=node=>{const entry=node.iconEntry;appIconLoader.request(entry,data=>{const image=new Image();image.alt='';image.src=data;node.replaceChildren(image);},()=>node.isConnected);};
        appIconObserver=typeof IntersectionObserver==='function'?new IntersectionObserver(items=>{for(const item of items)if(item.isIntersecting){appIconObserver.unobserve(item.target);loadIcon(item.target);}},{rootMargin:'160px'}):null;
        list.replaceChildren();for(const a of apps.filter(a=>(system||!a.system)&&(a.name+' '+a.package).toLocaleLowerCase().includes(query.value.toLocaleLowerCase())).sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'))) {
          const size=Number.isFinite(a.appBytes)?'占用 '+fmt.size(a.appBytes+a.dataBytes)+' · 缓存 '+fmt.size(a.cacheBytes):'安装包 '+fmt.size(a.apkBytes);
          const row=button(a.name+' · '+a.version+'\n'+size,()=>ui.openSheet(a.name,[
            app.action('启动','open',()=>api.native('app.action',{package:a.package,action:'launch'})),
            app.action('应用信息 / 权限','settings',()=>api.native('app.action',{package:a.package,action:'settings'})),
            app.action('备份 '+(a.split?'全部分包 APK':'APK'),'archive',async()=>{
              const destination=await ui.prompt('备份到本地文件夹',app.state.root+'/Download','开始备份');
              if(destination)await enqueue('backup',{package:a.package,destination});
            }),
            app.action('卸载（系统确认）','trash',()=>api.native('app.action',{package:a.package,action:'uninstall'}),true),
          ],a.package));row.classList.add('application-row');row.dataset.package=a.package;
          const icon=ui.el('span','application-icon');icon.innerHTML=ui.icon('grid');icon.iconEntry={path:a.package,modifiedMs:a.updatedMs||0,size:a.apkBytes};
          const copy=ui.el('span','application-copy');copy.append(ui.el('strong','',a.name+' · '+a.version),ui.el('small','',size));row.replaceChildren(icon,copy);list.append(row);
          if(appIconObserver)appIconObserver.observe(icon);else loadIcon(icon);
        }
      }RHFilesUI.listen(query,'input',paint,undefined,"android.web.js.features.renderTool.207c2c7e9eb1");paint();return;
    }
    if(tool==='trash') {
      await androidTrash.enter(node,app,valid);return;
    }
  }
  function addRemote(existing={},common=false,onSaved=null) {
    if(existing.type==='rhfiles')return app.go({screen:'tool',tool:'settings',section:'storage'});
    if(existing.type==='sftp'){ui.toast('此端暂不支持 SFTP 连接。同步信息已完整保留，可在 PC 端编辑。');return;}
    const fields=[
      {name:'name',label:'名称',required:true},
      {name:'type',label:'协议',options:[['smb','SMB2 / SMB3'],['ftps','FTPS（显式 TLS）'],['ftp','FTP（明文）'],['webdav','WebDAV / HTTPS']]},
      {name:'host',label:'主机名 / IP（SMB、FTP）'}, {name:'port',label:'端口（留空使用协议默认值）',type:'number'},
      {name:'share',label:'SMB 共享名称（可选；留空列出全部共享）'}, {name:'domain',label:'SMB 域（可选）'},
      {name:'url',label:'WebDAV 地址（完整 HTTPS URL）'}, {name:'username',label:'用户名'}, {name:'password',label:'密码',type:'password'},
      {name:'insecure',label:'我允许此连接使用明文 FTP / HTTP，仅在可信网络使用',type:'checkbox'},
    ];
    if(existing.hasPassword){fields.find(f=>f.name==='password').label='密码（留空保留；更换服务器或账号需重填）';fields.push({name:'clearPassword',label:'清除已保存的密码（匿名访问还需清空用户名）',type:'checkbox'});}
    if(existing.needsPassword)fields.push({name:'allowEmptyPassword',label:'此账号确实不需要密码，使用空密码连接',type:'checkbox'});
    const pending=form(existing.needsPassword?'补填网络位置密码':existing.id?'编辑网络位置':'添加网络位置',fields.map(f=>({...f,...(existing[f.name]!==undefined?{value:existing[f.name]}:{})})),async values=>{
      if(existing.needsPassword&&!values.password&&values.username.trim()&&!values.allowEmptyPassword)throw Error('密码不会随配置同步。请补填密码，或确认此账号使用空密码。');
      if(!values.port)delete values.port;else values.port=Number(values.port);if(existing.id)values.id=existing.id;
      const id=await api.native('connection.save',values),path='remote://'+id+'/';
      if(common&&!app.state.favorites.some(entry=>entry.path===path))app.favorite({name:values.name,path,isDir:true});
      if(existing.id&&existing.name!==values.name){const saved=app.state.favorites.find(entry=>entry.path===path);if(saved){saved.name=values.name;localStorage.setItem('rhfiles.favorites',JSON.stringify(app.state.favorites));}}
      await app.refreshLocations();
      if(app.state.route.tool==='remote')await renderTool('remote');
      onSaved?.();
    },'保存连接');
    pending.then(root=>{if(!root)return;const type=root.elements.type;
      function update(){
        const web=type.value==='webdav';
        for(const name of ['host','port','share','domain','url','insecure','username','password']){
          const shown=name==='url'?web:name==='host'||name==='port'?!web:name==='insecure'?['ftp','webdav'].includes(type.value):name==='share'||name==='domain'?type.value==='smb':true;
          root.elements[name].closest('label').hidden=!shown;
        }
        root.elements.host.required=!web;root.elements.url.required=web;
      }
      RHFilesUI.assign(type,'change',update,'android.web.js.features.addRemote.fc87159338e5');update();
      if(existing.needsPassword){root.prepend(ui.el('p','credential-notice','此连接来自配置同步，密码未同步。请在本机补填一次，密码只加密保存在本机。'));root.elements.password.focus();}
    });return pending;
  }
  async function beforeRemoteNavigate(path,valid=()=>true){
    if(!path?.startsWith('remote://'))return true;
    const id=mobileList.remoteId(path);if(!id)throw Error('网络路径无效');
    const value=await api.native('connection.get',{id});
    if(!valid())return false;
    if(value.type==='sftp'){ui.toast('此 Android 版本暂不支持 SFTP 连接；同步信息已保留，可在 PC 端使用。');return false;}
    if(!value.needsPassword)return true;
    return new Promise((resolve,reject)=>{
      let saved=false;
      addRemote(value,false,()=>{saved=true;}).then(root=>{if(!root)return resolve(false);ui.onClosed(()=>resolve(saved));}).catch(reject);
    });
  }
  let discoverySerial=0;
  async function networkDiscovery(node,valid,connections){
    const serial=++discoverySerial,status=ui.el('p','muted','正在发现同一局域网中的 SMB 主机…'),results=ui.el('div'),warnings=ui.el('p','muted');
    const actions=ui.el('div','button-row');let id,stopped=false,lastDevices='';
    const stop=button('停止发现',()=>{stopped=true;if(id)api.native('lan.stop',{id}).catch(()=>{});status.textContent='已停止发现';stop.disabled=true;});
    const retry=button('重新发现',()=>networkDiscovery(node,valid,connections));actions.append(stop,retry);
    node.replaceChildren(ui.el('h2','','局域网发现'),status,actions,results,warnings);
    notice(node,'通过 mDNS / WS-Discovery 自动发现，不尝试登录、不扫描公网、不自动保存设备。发现结果仅供参考，不代表服务器可信。发现不到时仍可手动添加；服务器需要开启网络发现，且 Wi-Fi 不能启用设备隔离。');
    try{
      id=await api.native('lan.start');
      const poll=async()=>{
        if(stopped||!valid()||serial!==discoverySerial){await api.native('lan.stop',{id}).catch(()=>{});return;}
        const state=await api.native('lan.state',{id});
        if(!valid()||serial!==discoverySerial||stopped){await api.native('lan.stop',{id}).catch(()=>{});return;}
        if(!Array.isArray(state?.devices))throw Error('没有收到有效的发现结果，可重新发现或手动添加。');
        const signature=JSON.stringify(state.devices);if(signature!==lastDevices){lastDevices=signature;results.replaceChildren();for(const device of state.devices){
          const card=ui.el('article','task-card');card.append(ui.el('strong','',device.name),ui.el('p','muted',device.host+':'+device.port+' · '+device.source));
          const saved=connections.find(c=>c.type==='smb'&&c.host?.toLowerCase()===device.host.toLowerCase()&&c.port===device.port);
          card.append(saved?button('打开已保存位置：'+saved.name,()=>app.go({screen:'folder',path:saved.path,label:saved.name})):button('添加为常用项',()=>addRemote({name:device.name||device.host,type:'smb',host:device.host,port:device.port,share:''},true)));results.append(card);
        }}
        warnings.textContent=(state.warnings||[]).join('\n');status.textContent=state.running?'正在发现… 已找到 '+state.devices.length+' 台主机':state.devices.length?'发现完成，共 '+state.devices.length+' 台主机':'未发现主机。可重新发现，或手动填写主机名 / IP。';
        if(state.running)setTimeout(()=>poll().catch(failed),700);else stop.disabled=true;
      };
      function failed(error){if(valid()&&serial===discoverySerial){status.textContent='局域网发现失败：'+(error.message||String(error));stop.disabled=true;}if(id)api.native('lan.stop',{id}).catch(()=>{});}
      await poll();
    }catch(error){if(valid()&&serial===discoverySerial){status.textContent='局域网发现失败：'+(error.message||String(error));stop.disabled=true;}}
  }
  async function archive(entry) {
    ui.openSheet(entry.name,[app.action('关闭','close',()=>{}),app.action('解压到新文件夹','archive',()=>extract(entry))],'正在读取压缩包目录…');
    const identity=panel().firstChild;
    const fsBtn=button('全屏',()=>ui.setPreviewFullscreen(!ui.isPreviewFullscreen()));
    fsBtn.dataset.previewAction='fullscreen';
    const paintFs=on=>{fsBtn.textContent=on?'退出全屏':'全屏';fsBtn.setAttribute('aria-pressed',String(!!on));};
    ui.onPreviewFullscreen(paintFs);paintFs(false);
    const fsRow=ui.el('div','button-row');fsRow.style.padding='0 20px';fsRow.append(fsBtn);panel().insertBefore(fsRow,panel().querySelector('.sheet-note'));
    try {const entries=await api.native('archive.list',{path:entry.path});if(panel().firstChild!==identity)return;
      panel().querySelector('.sheet-note').textContent=entries.length+' 项；内容只读';
      const list=ui.el('div','archive-entries');for(const e of entries)list.append(ui.el('p','',e.name+(e.isDir?'/':' · '+fmt.size(e.size))));panel().append(list);
    }catch(e){if(panel().firstChild===identity)panel().querySelector('.sheet-note').textContent='无法浏览：'+e.message;}
  }
  function extract(entry) {
    return form('解压到新文件夹',[
      {name:'destination',label:'目标父目录',value:fmt.parentOf(entry.path),required:true},
      {name:'name',label:'新文件夹名称',value:entry.name.replace(/\.(tar\.)?(zip|gz|xz|tar|tgz|txz)$/i,''),required:true},
    ],v=>enqueue('extract',{path:entry.path,...v}),'开始解压');
  }
  function compress(paths) {
    return form('压缩为 ZIP',[
      {name:'destination',label:'目标文件夹',value:app.state.route.screen==='folder'?app.state.route.path:app.state.root,required:true},
      {name:'name',label:'压缩包名称',value:(paths.length===1?fmt.baseName(paths[0]):'文件')+'.zip',required:true},
      {name:'level',label:'压缩级别',value:'6',options:[['0','仅打包（最快）'],['1','快速压缩'],['6','标准压缩'],['9','最大压缩']]},
    ],v=>enqueue('zip',{sources:paths,...v,level:Number(v.level)}),'开始压缩');
  }
  async function edit(entry,draft,revision) {
    const data=revision?{text:draft,revision}:await api.native('text.read',{path:entry.path});
    ui.openSheet('编辑 '+entry.name,[]);panel().classList.add('editor');
    const status=ui.el('p','muted','UTF-8 · 最大 1 MB · 保存前检查外部修改');
    const area=ui.el('textarea','text-editor');area.value=data.text;area.spellcheck=false;area.setAttribute('aria-label','文件文本');
    let saved=revision?null:data.text, saving=false;
    const close=button('关闭',()=>ui.closeSheet());
    const save=button('保存',async()=>{if(saving)return;saving=true;save.disabled=true;try{
      await api.native('text.save',{path:entry.path,text:area.value,revision:data.revision});saved=area.value;
      ui.setCloseGuard(null);ui.closeSheet();ui.toast('文件已保存');await app.refresh();
    }catch(e){status.textContent='未保存：'+e.message;}finally{saving=false;save.disabled=false;}});
    const fsBtn=button('全屏',()=>ui.setPreviewFullscreen(!ui.isPreviewFullscreen()));
    fsBtn.dataset.previewAction='fullscreen';
    const paintFs=on=>{fsBtn.textContent=on?'退出全屏':'全屏';fsBtn.setAttribute('aria-pressed',String(!!on));};
    ui.onPreviewFullscreen(paintFs);paintFs(false);
    const toolbar=ui.el('div','button-row');toolbar.append(close,save,fsBtn);panel().append(toolbar,status,area);
    ui.setCloseGuard(()=>{
      if(saving)return false;
      if(area.value===saved)return true;
      const value=area.value;ui.setCloseGuard(null);
      queueMicrotask(async()=>{if(!await ui.confirm('放弃未保存的修改？','文本尚未写入文件。','放弃修改'))await edit(entry,value,data.revision);});return false;
    });
  }
  function media(entry,entries) {
    if(entry.kind==='image')return androidGallery.open(entry,entries,app);
    if(api.playbackAvailable() && ['video','audio'].includes(entry.kind))return api.playMedia(entry,entries);
    ui.openSheet(entry.name,[]);panel().classList.add('viewer');
    const controller=new AbortController();mediaController=controller;
    let zoom=1,rotation=0,x=0,y=0,index=entries.findIndex(e=>e.path===entry.path),current=entry;
    const images=entry.kind==='image'?entries.filter(e=>e.kind==='image'&&!e.isDir):[entry];index=Math.max(0,images.findIndex(e=>e.path===entry.path));
    const imageViewer=entry.kind==='image';if(imageViewer)panel().classList.add('image-viewer');
    const toolbar=ui.el('div','viewer-toolbar'),viewport=ui.el('div','media-viewport'),info=ui.el('div','viewer-info');
    const element=document.createElement(entry.kind==='image'?'img':entry.kind);element.className='full-media';
    if(entry.kind!=='image'){element.controls=true;element.preload='metadata';}else element.alt=entry.name;
    viewport.append(element);panel().append(toolbar,viewport,info);
    function iconButton(label,icon,fn){const b=app.button('',icon,fn,'media-icon-btn');b.setAttribute('aria-label',label);b.title=label;b.querySelector('span')?.remove();return b;}
    if(imageViewer){
      panel().querySelector('.sheet-title')?.remove();
      const header=ui.el('header','viewer-topbar'),title=ui.el('div','viewer-filename',entry.name);title.id='viewer-filename';
      header.append(iconButton('返回文件列表','back',()=>ui.closeSheet()),title,iconButton('分享图片','share',()=>api.shareFile(current.path)));
      panel().prepend(header);
    }
    const transform=()=>{element.style.transform=`translate(${x}px,${y}px) scale(${zoom}) rotate(${rotation}deg)`;};
    const load=()=>{current=images[index];element.src=api.assetUrl(current.path);zoom=1;x=0;y=0;rotation=0;transform();info.textContent=imageViewer?(index+1)+' / '+images.length:current.name;if(imageViewer)$('viewer-filename').textContent=current.name;};
    const next=delta=>{index=(index+delta+images.length)%images.length;load();};
    if(!imageViewer){
      const fsBtn=button('全屏',()=>ui.setPreviewFullscreen(!ui.isPreviewFullscreen()));
      const paintFs=on=>{fsBtn.textContent=on?'退出全屏':'全屏';fsBtn.setAttribute('aria-pressed',String(!!on));};
      ui.onPreviewFullscreen(paintFs);paintFs(false);
      toolbar.append(button('关闭',()=>ui.closeSheet()),fsBtn);
    }
    if(entry.kind==='image') {
      toolbar.append(iconButton('上一张','previous',()=>next(-1)),iconButton('缩小','zoomOut',()=>{zoom=Math.max(.25,zoom/1.4);transform();}),iconButton('适应','fit',()=>{zoom=1;x=0;y=0;transform();}),
        iconButton('旋转','rotate',()=>{rotation=(rotation+90)%360;transform();}),iconButton('放大','zoomIn',()=>{zoom=Math.min(8,zoom*1.4);transform();}),iconButton('下一张','next',()=>next(1)));
      panel().append(toolbar);
      const points=new Map();let origin,distance=0,moved=false,tapTimer;
      RHFilesUI.listen(viewport,'pointerdown',e=>{moved=false;points.set(e.pointerId,[e.clientX,e.clientY]);viewport.setPointerCapture(e.pointerId);origin=[e.clientX,e.clientY,x,y];if(points.size===2){const [a,b]=[...points.values()];distance=Math.hypot(a[0]-b[0],a[1]-b[1]);}},undefined,"android.web.js.features.media.c3786814889e");
      RHFilesUI.listen(viewport,'pointermove',e=>{if(!points.has(e.pointerId))return;if(origin&&Math.hypot(e.clientX-origin[0],e.clientY-origin[1])>8)moved=true;points.set(e.pointerId,[e.clientX,e.clientY]);if(points.size===2){moved=true;const [a,b]=[...points.values()],d=Math.hypot(a[0]-b[0],a[1]-b[1]);if(distance>0)zoom=Math.max(.25,Math.min(8,zoom*d/distance));distance=d;transform();}else if(zoom>1&&origin){x=origin[2]+e.clientX-origin[0];y=origin[3]+e.clientY-origin[1];transform();}},undefined,"android.web.js.features.media.1cd6d22ede11");
      const release=e=>{if(points.size===1&&zoom===1&&origin&&Math.abs(e.clientX-origin[0])>70&&Math.abs(e.clientY-origin[1])<70)next(e.clientX>origin[0]?-1:1);points.delete(e.pointerId);origin=null;distance=0;};
      RHFilesUI.listen(viewport,'pointerup',release,undefined,"android.web.js.features.media.6d581fa355c0");RHFilesUI.listen(viewport,'pointercancel',()=>{points.clear();origin=null;distance=0;},undefined,"android.web.js.features.media.c03e4ba4678a");
      RHFilesUI.listen(viewport,'click',()=>{if(moved)return;clearTimeout(tapTimer);tapTimer=setTimeout(()=>panel().classList.toggle('chrome-hidden'),230);},undefined,"android.web.js.features.media.f057c1e4f451");
      RHFilesUI.listen(viewport,'dblclick',()=>{clearTimeout(tapTimer);zoom=zoom===1?2:1;x=0;y=0;transform();},undefined,"android.web.js.features.media.ecc9bd5c139a");
      controller.signal.addEventListener('abort',()=>clearTimeout(tapTimer));
      RHFilesUI.listen(viewport,'wheel',e=>{e.preventDefault();zoom=Math.max(.25,Math.min(8,zoom*(e.deltaY>0?.9:1.1)));transform();},{passive:false},"android.web.js.features.media.eb6ce9fd7939");
      RHFilesUI.listen(document,'keydown',e=>{if(e.key==='ArrowRight')next(1);if(e.key==='ArrowLeft')next(-1);},{signal:controller.signal},"android.web.js.features.media.ea5a60ea371d");
    } else {
      toolbar.append(button('后退 10 秒',()=>{element.currentTime=Math.max(0,element.currentTime-10);}),button('前进 10 秒',()=>{element.currentTime=Math.min(element.duration || Infinity,element.currentTime+10);}),button('循环：关',()=>{element.loop=!element.loop;ui.toast('循环播放：'+(element.loop?'开':'关'));}));
      const rate=document.createElement('select');rate.setAttribute('aria-label','播放速度');for(const value of [.5,1,1.25,1.5,2]){const o=ui.el('option','',value+'×');o.value=value;rate.append(o);}rate.value='1';RHFilesUI.assign(rate,"change",()=>{element.playbackRate=Number(rate.value);},"android.web.js.features.media.fbceb811c5a7");toolbar.append(rate);
    }
    element.addEventListener('error',()=>{info.textContent='设备不支持此格式或无法读取。可返回文件菜单选择“打开方式”。';});
    ui.onClosed(()=>{controller.abort();if(entry.kind!=='image'){element.pause();element.removeAttribute('src');element.load();}else element.removeAttribute('src');mediaController=null;});load();
  }
  function isDownloadableRemote(path) {
    if (!path || !String(path).startsWith('remote://')) return false;
    const rest = String(path).slice('remote://'.length);
    const slash = rest.indexOf('/');
    return slash > 0 && rest.slice(slash + 1).replace(/\/+$/, '').length > 0;
  }
  function remoteDownloadActions(paths) {
    const list = (Array.isArray(paths) ? paths : [paths]).filter(isDownloadableRemote);
    if (!list.length) return [];
    const dir = app?.defaultDownloadDir?.();
    const shortName = dir?.shortName || 'Download';
    return [
      app.action('下载到默认文件夹（' + shortName + '）', 'download', () => downloadToDefault(list)),
      app.action('下载到本机', 'download', () => download(list)),
    ];
  }
  function entryActions(entry) {
    const options=[];
    if(!entry.isDir&&entry.kind==='image')options.push(app.action('设为壁纸','image',async()=>{
      ui.toast(entry.path.startsWith('remote://')?'正在读取网络图片…':'正在准备壁纸…');
      await api.native('image.wallpaper',{path:entry.path});
    }));
    if(api.nearbyAvailable()&&!api.isVirtual(entry.path))options.push(app.action('发送到附近设备','nearby',()=>androidNearby.open([entry.path])));
    if(!api.isVirtual(entry.path)) {
      options.push(app.action('压缩为 ZIP','archive',()=>compress([entry.path])));
      if(!entry.isDir&&/\.(zip|tar|gz|xz|tgz|txz)$/i.test(entry.name))options.push(app.action('解压到新文件夹','archive',()=>extract(entry)));
      if(!entry.isDir&&textFile(entry.name))options.push(app.action('编辑文本','rename',()=>edit(entry)));
    }
    return options;
  }
  function selectionActions(paths) {
    const options=[];
    if(api.nearbyAvailable()&&paths.every(path=>!api.isVirtual(path)))options.push(app.action('发送到附近设备','nearby',()=>androidNearby.open(paths)));
    if(paths.every(p=>!api.isVirtual(p))) options.push(app.action('压缩为 ZIP','archive',()=>compress(paths)));
    if(paths.every(p=>!p.startsWith('remote://')&&!app.state.entries.find(e=>e.path===p)?.isDir))options.push(app.action('系统分享','share',()=>api.native('share',{paths})));
    return options;
  }
  async function download(target) {
    const paths = [...new Set((Array.isArray(target) ? target : [target?.path]).filter(Boolean))];
    if (!paths.length) return;
    app.setClipboard('copy', paths);
    const root = app.internalRoot ? app.internalRoot() : app.state.root;
    await app.go({ screen: 'folder', path: root, label: '内部存储' });
    ui.toast('已进入内部存储，请打开目标文件夹后点击粘贴');
  }
  async function downloadToDefault(target) {
    const paths = [...new Set((Array.isArray(target) ? target : [target?.path]).filter(Boolean))];
    if (!paths.length) return;
    const dir = app.defaultDownloadDir();
    if (!dir?.path || dir.path.startsWith('remote://')) {
      ui.toast('默认下载文件夹无效，请在设置中重新选择', 4000);
      return;
    }
    if (!api.isVirtual(dir.path)) {
      let exists = false;
      try { exists = !!(await api.entryExists({ path: dir.path })); } catch {}
      if (!exists) {
        if (!dir.custom) {
          try { await api.createDirectory({ parent: app.internalRoot(), name: 'Download' }); }
          catch (err) {
            const stillThere = await api.entryExists({ path: dir.path }).catch(() => false);
            if (!stillThere) throw Error('无法创建默认下载文件夹 ' + dir.label + '：' + (err?.message || err));
          }
        } else {
          throw Error('默认下载文件夹不存在或不可访问（' + dir.label + '），请在设置中重新选择');
        }
      }
    }
    await enqueue('copy', { sources: paths, destination: dir.path }, { label: '下载到 ' + dir.label });
    app.state.selected.clear();
    app.paintSelection?.();
  }
  let incomingRequest=0;
  async function receiveShares() {
    if(!workbench.primary()||!api.featuresAvailable())return;
    const request=++incomingRequest;
    const delivery=await api.native('shares',{includeView:true});
    if(request!==incomingRequest||!delivery)return;
    // Older installed intent modules return the original array.
    const paths=Array.isArray(delivery)?delivery:delivery.paths;
    const id=delivery.id;
    if(!delivery.view&&!paths?.length)return;
    const key=id!=null?'delivery:'+id:JSON.stringify(paths);
    if(key===lastShare)return;
    lastShare=key;
    const release=async()=>{
      try{await api.native('shares.clear',id==null?{}:{id});}
      finally{if(lastShare===key)lastShare='';}
    };
    if(delivery.view){
      if(!androidGallery.openReceived(id,app,()=>release().catch(app.error))){
        lastShare='';
        ui.toast('请先完成当前操作，再打开图片');
      }
      return;
    }
    try{
      const accepted=await ui.confirm('接收 '+paths.length+' 个分享文件？','选择目标文件夹后点击粘贴；不会删除来源。','选择目标',{danger:false,icon:'folder'});
      if(accepted&&lastShare===key){
        app.setClipboard('copy',paths);
        await app.go({screen:'folder',path:app.internalRoot?app.internalRoot():app.state.root,label:'内部存储'});
      }
    }finally{await release();}
  }
  async function onResume({checkPermissions=true} = {}) {
    if (resumePromise) return resumePromise;
    resumePromise=(async()=>{
      app.state.roots=await api.storageRoots();
      // The legacy permission probe writes/removes a shared-storage test file.
      // Running it in response to MediaStore changes feeds its own observer forever.
      if(checkPermissions){
        const before=app.state.permissions;
        app.state.permissions=await api.permissionStatus();
        if(before?.manageExternalStorage&&!app.state.permissions.manageExternalStorage)app.thumbnails.clear();
      }
      await receiveShares();
      if(['home','library','folder'].includes(app.state.route.screen)&&!ui.isSheetOpen()) await app.refresh();
      await pollJobs();
    })();
    try {await resumePromise;} finally {resumePromise=null;}
  }
  async function refreshFtp() {
    if(!api.featuresAvailable())return;
    const status=await api.native('ftp.status');$('ftp-access').hidden=false;
    const details=status.running?[
      status.root?'共享位置：'+fmt.displayPath(status.root):'',
      status.urls?.join('\n')||'未检测到局域网地址，请连接 Wi-Fi',
      status.username?'用户名：'+status.username:'',
      status.readOnly?'只读':'允许上传新文件'
    ]:['FTP 服务未启动'];
    $('ftp-status').replaceChildren(...details.filter(Boolean).map(line=>ui.el('div','',line)));
    if(status.running&&status.password){
      // Never put the cleartext password in the display list or diagnostics.
      const secret=ui.el('input');
      secret.type='password';secret.readOnly=true;secret.autocomplete='off';
      secret.setAttribute('aria-label','FTP 密码');secret.value=status.password;
      const copy=button('复制 FTP 密码',async()=>{await ui.copyText(status.password);ui.toast('已复制 FTP 密码');});
      $('ftp-status').append(secret,copy);
    }
    ui.serviceAction($('btn-ftp-toggle'),status.running?'停止 FTP 服务':'启动 FTP 服务',status.running);
  }
  async function toggleFtp() {
    const status=await api.native('ftp.status');
    if(status.running){await api.native('ftp.stop');await refreshFtp();return;}
    return form('启动 FTP 服务',[
      {name:'root',label:'共享本地文件夹',value:app.state.root,required:true},
      {name:'port',label:'端口',type:'number',value:2121,required:true},
      {name:'readOnly',label:'只读访问（关闭后允许上传新文件）',type:'checkbox',value:true},
      {name:'trustedNetwork',label:'我确认只在可信局域网使用，FTP 不加密',type:'checkbox',required:true},
    ],async values=>{await api.native('ftp.start',{...values,port:Number(values.port)});await refreshFtp();},'启动 FTP');
  }
  function init(context) {
    app=context;
    window.addEventListener('rhfiles-task',event=>trackTransfer(event.detail));
    window.addEventListener('rhfiles-task-started',event=>trackTransfer({...event.detail,state:'queued'}));
    androidNearby.init(context);
    const chip=ui.el('button','native-task-chip');chip.id='native-task-chip';chip.hidden=true;RHFilesUI.assign(chip,"click",()=>app.go({screen:'tool',tool:'tasks'}),"android.web.js.features.init.586523348202");
    const pasteBar=$('paste-bar');if(pasteBar&&pasteBar.parentNode===$('app'))$('app').insertBefore(chip,pasteBar);else $('app').append(chip);
    if(api.featuresAvailable()){pollJobs().catch(app.error);}
    window.addEventListener('rhfiles-jobs-changed',()=>{if(!document.hidden&&api.featuresAvailable())pollJobs().catch(()=>{});});
    document.addEventListener('visibilitychange',()=>{if(document.hidden)clearTimeout(jobTimer);else if(api.featuresAvailable())pollJobs().catch(()=>{});});
    window.addEventListener('rhfiles-incoming',()=>receiveShares().catch(app.error));
    window.addEventListener('rhfiles-storage-changed',()=>{if(!document.hidden&&api.featuresAvailable())onResume({checkPermissions:false}).catch(app.error);});
    RHFilesUI.listen($('btn-ftp-toggle'),'click',()=>toggleFtp().catch(app.error),undefined,"android.web.js.features.init.56ed6d2140c2");
  }
  return {init,enqueue,pollJobs,form,beforeRemoteNavigate,cancelTransfersOnBack,get destinations(){return [...destinations,...(api.nearbyAvailable()?[['nearby','附近互传','nearby','Windows / Android 同网互传']]:[])]},renderTool,entryActions,selectionActions,isDownloadableRemote,remoteDownloadActions,archive,media,download,downloadToDefault,receiveShares,onResume,refreshFtp};
})();
