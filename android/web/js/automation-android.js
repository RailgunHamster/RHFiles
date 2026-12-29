/* Android pane registration is given private app functions, not DOM selectors.
 * Host/pane/native activities are separate scopes; no API is injected into books. */
const androidAutomation=(()=>{
  const ErrorType=RHFilesAutomationCore.ActionError,apiSchema=(properties={},required=[])=>({type:'object',properties,required,additionalProperties:false});
  const string={type:'string',minLength:1,maxLength:8192},bool={type:'boolean'},integer={type:'integer',minimum:0},paths={type:'array',items:string,maxItems:1000};
  const shareName={type:'string',minLength:1,maxLength:64};
  const share=apiSchema({name:shareName,path:string},['name','path']);
  const receiptReaders=new WeakSet();
  function provideReceipts(actions){if(!receiptReaders.has(actions)){actions.provideRunLookup(query=>api.native('automation.receipt',query));receiptReaders.add(actions);}}
  function registerModules(actions){
    if(typeof componentUpdates!=='undefined')componentUpdates.register(actions,api.raw,async()=>{
      const {config}=await api.native('update.status');
      return {source:config[config.source],proxy:config.proxyEnabled?config.proxy:null,
        autoInstall:config.autoCheck&&androidUpdates.autoApplyPlugins()&&workbench.primary()};
    },()=>'zh',async()=>{
      const jobs=await api.native('jobs');
      return Array.isArray(jobs)&&!jobs.some(job=>['queued','scanning','running','paused'].includes(job.state));
    },undefined,()=>api.native('runtime.restart'));
    actions.register('plugins.list',async()=>[...await api.raw('plugin_catalog',{}),...(await api.raw('component_status',{})).plugins,...actions.windowPlugins()],{risk:'read',params:apiSchema()});
    actions.register('modules.list',async()=>({abi:1,native:await api.raw('module_catalog',{}),
      android:await api.native('runtime.modules'),ui:actions.moduleCatalog()}),{risk:'read',params:apiSchema()});
  }
  function install(app){
    const actions=window.RHFilesAPI,state=app.state;
    provideReceipts(actions);
    actions.register('pdf.reader.open',p=>androidPdfReader.open(p),{params:apiSchema({path:string,name:string},['path','name']),risk:'ui'});
    const register=(name,params,handler,risk='ui',description=name)=>actions.register(name,handler,{params,risk,description});
    registerModules(actions);
    register('updates.history.state',apiSchema(),()=>androidUpdates.historyState(),'read');
    register('history.list',apiSchema(),()=>({entries:androidHistory.list(),limit:androidHistoryModel.limit}),'read','Read device-local visited locations, including network and device-group folders');
    register('preview.text.state',apiSchema(),()=>androidTextPreview.state(),'read');
    register('preview.text.control',apiSchema({command:{type:'string',enum:['source','reading','preview','formatted','tree','fullscreen','more','copy','close','previousPart','nextPart']}},['command']),p=>androidTextPreview.control(p.command));
    register('preview.text.read',apiSchema({path:string,maxBytes:{type:'integer',minimum:1,maximum:1048576}},['path']),p=>api.readTextPreview(p),'read','Bounded, content-probed local/network/device-group text read; creates no download task');
    register('preview.text.open',apiSchema({path:string,name:string},['path','name']),p=>androidTextPreview.open(p));
    register('gallery.state',apiSchema(),()=>androidGallery.state(),'read');
    register('gallery.more',apiSchema(),()=>androidGallery.more());
    register('gallery.delete',apiSchema({expectedPath:string}),p=>androidGallery.remove(p.expectedPath),'write','Confirm deletion of the current image; on success continue with the next image');
    register('gallery.seek',apiSchema({index:{type:'integer',minimum:0,maximum:49999}},['index']),p=>androidGallery.seek(p.index));
    register('files.scroll.state',apiSchema(),()=>androidFileScroll.state(),'read');
    register('files.scroll.to',apiSchema({ratio:{type:'number',minimum:0,maximum:1}},['ratio']),p=>androidFileScroll.to(p.ratio));
    register('gallery.mode.set',apiSchema({mode:{type:'string',enum:['paged','continuous']}},['mode']),p=>androidGallery.setMode(p.mode),'settings');
    register('gallery.auto.start',apiSchema(),()=>androidGallery.auto('start'));
    register('gallery.auto.pause',apiSchema(),()=>androidGallery.auto('pause'));
    register('gallery.auto.toggle',apiSchema(),()=>androidGallery.auto('toggle'));
    register('gallery.auto.speed.set',apiSchema({speed:{type:'number',minimum:10,maximum:6000}},['speed']),p=>androidGallery.auto('speed',p.speed));
    register('gallery.control',apiSchema({command:{type:'string',enum:['next','previous','zoomIn','zoomOut','fit','rotate','fullscreen']}},['command']),p=>androidGallery.control(p.command));
    register('waterfall.state',apiSchema(),()=>androidWaterfall.state(),'read');
    register('waterfall.open',apiSchema({path:string,label:{type:'string'}},[]),p=>app.openWaterfall(p.path,p.label));
    register('waterfall.close',apiSchema(),()=>({closed:androidWaterfall.close()}));
    register('files.cacheApk',apiSchema({path:string},['path']),async p=>({jobId:await api.native('job.start',{op:'cache-open',args:p})}),'write','Start a background cache job; inspect tasks.list and install the completed job explicitly');
    register('files.installCachedApk',apiSchema({jobId:string},['jobId']),p=>api.native('cache.install',p),'external','Open the Android system installer for one completed, validated APK cache job');
    register('history.open',apiSchema({id:{type:'string',minLength:1,maxLength:32768}},['id']),p=>androidHistory.open(p.id,app));
    register('history.remove',apiSchema({id:{type:'string',minLength:1,maxLength:32768}},['id']),p=>{androidHistory.remove(p.id);return {removed:true};});
    register('history.clear',apiSchema(),()=>androidHistory.clear());
    register('updates.history.page.set',apiSchema({page:{type:'integer',minimum:1,maximum:100000}},['page']),p=>androidUpdates.setHistoryPage(p.page));
    deviceGroupView.register(actions,(command,args)=>api.native('groups.'+command,args),true);
    register('devices.discover',apiSchema(),()=>app.refreshGroupDevices(),'external','Explicitly refresh trusted group service records and visible storage locations; bounded to 30 seconds / 32 members, never changes permissions');
    register('devices.jumpWindowsPath',apiSchema({path:string,root:string},['path']),p=>app.jumpToDeviceWindowsPath(p.path,p.root),'ui','Navigate to a Windows drive path such as C:\\Users\\... on a connected RHFiles PC that shares the corresponding drive');
    register('fileServer.state',apiSchema(),()=>api.serverStatus(),'read','Read the explicitly started phone group HTTPS/WebDAV service');
    register('transfer.settings',apiSchema(),()=>api.native('transfer.settings'),'read','Read local bounded download policy');
    register('transfer.configure',apiSchema({parallelism:{type:'integer',minimum:1,maximum:4},rateMiB:{type:'number',minimum:0,maximum:1000}},['parallelism','rateMiB']),p=>api.native('transfer.configure',p),'settings','Set parallel streams and per-file MiB/s limit for new transfers');
    register('download.folder.get',apiSchema(),()=>app.defaultDownloadDir(),'read','Read the configured default download folder on this device');
    register('download.folder.set',apiSchema({path:{anyOf:[string,{type:'null'}]}}),p=>app.setDefaultDownloadDir(p.path ?? null),'settings','Set or reset the default download folder for network downloads');
    register('fileServer.start',apiSchema({roots:{type:'array',minItems:1,maxItems:8,items:share},port:{type:'integer',minimum:1024,maximum:65535}}),p=>app.startServer(p),'external','Confirm selected local roots and start the device-group file service');
    register('fileServer.stop',apiSchema(),()=>app.stopServer(),'external','Stop phone sharing and invalidate all active service sessions');
    register('fileServer.roots',apiSchema({path:string,edit:bool}),p=>app.chooseServerRoots(p),'ui','Choose a shared folder or edit a saved share');
    register('fileServer.shares',apiSchema(),()=>app.serverRoots(),'read','List the phone directories selected for the next service start');
    register('fileServer.autoStart.state',apiSchema(),()=>app.serverAutoStart(),'read','Read the device-local autostart preference');
    register('fileServer.autoStart.set',apiSchema({enabled:bool},['enabled']),p=>app.setServerAutoStart(p.enabled),'settings','Set whether to start saved shares the next time RHFiles opens');
    register('fileServer.share.save',apiSchema({name:shareName,path:string,previousPath:string},['name','path']),p=>app.saveServerShare(p),'settings','Validate and save a directory for the next service start');
    register('fileServer.share.remove',apiSchema({path:string},['path']),p=>app.removeServerShare(p.path),'settings','Remove one saved share without changing files or the active service');
    const reject=(code,message)=>{throw new ErrorType(code,message);};
    const entry=path=>{const value=state.entries.find(e=>e.path===path);if(!value)reject('ENTRY_NOT_FOUND','Path is outside the current listing');return value;};
    const snapshot=()=>({platform:'android',pane:workbench.id||'main',ready:app.ready(),route:{...state.route},busy:state.busy,root:state.root,selected:[...state.selected],entries:state.entries.length,error:state.navigationError??null,stale:!!state.staleError,refreshError:state.staleError??null});
    const available=()=>{if(!app.ready())reject('NOT_READY','File pane is starting');if(state.busy)reject('BUSY','File pane is loading a location');};
    const fresh=()=>{available();if(state.staleError)reject('STALE_LISTING','Refresh the listing successfully before modifying files');};
    actions.provideState('application',snapshot);
    register('qr.inspect',apiSchema({uri:string},['uri']),p=>api.native('qr.inspect',p),'read','Decode QR content metadata without opening URLs or joining a group');
    register('qr.scan',apiSchema(),async()=>{await api.native('qr.scan');await app.refreshLocations();return {closed:true};},'external','Open the standalone offline QR reader; group actions require local confirmation, other QR contents are copy-only');
    register('groups.scan',apiSchema(),()=>api.native('groups.scan'),'external','Scan a device-group invitation or join request; old independent pairing codes are rejected');
    register('connections.discover.start',apiSchema(),()=>api.native('lan.start',{protocol:'rhfiles'}),'external','Discover RHFiles computers using mDNS for eight seconds; results do not establish trust');
    register('connections.discover.state',apiSchema({id:string},['id']),p=>api.native('lan.state',p),'read');
    register('connections.discover.stop',apiSchema({id:string},['id']),p=>api.native('lan.stop',p));
    register('navigation.state',apiSchema(),snapshot,'read');
    register('navigation.open',apiSchema({path:string,label:{type:'string'}},['path']),async p=>{available();await app.go({screen:'folder',path:p.path,...(p.label?{label:p.label}:{})});if(state.navigationError)reject('NAVIGATION_FAILED',state.navigationError);return snapshot();});
    register('navigation.home',apiSchema(),async()=>{await app.go({screen:'home'});return snapshot();});
    register('navigation.back',apiSchema(),()=>({handled:app.back()}));
    register('navigation.refresh',apiSchema(),async()=>{await app.refresh();return snapshot();});
    register('navigation.category',apiSchema({category:{type:'string',enum:['image','video','audio','document','archive','apk','recent']},folder:string},['category']),async p=>{await app.go({screen:'library',category:p.category,...(p.folder?{folder:p.folder}:{})});return snapshot();});
    register('navigation.tool',apiSchema({tool:{type:'string',enum:['remote','providers','apps','tasks','trash','history','nearby','server','usage','settings']}},['tool']),async p=>{await app.go({screen:'tool',tool:p.tool});return snapshot();});
    register('files.list',apiSchema({offset:integer,limit:{type:'integer',minimum:1,maximum:2000}}),p=>{available();const offset=p.offset??0;return {route:{...state.route},total:state.entries.length,offset,entries:state.entries.slice(offset,offset+(p.limit??500)).map(e=>({name:e.name,path:e.path,kind:e.kind??null,isDirectory:!!e.isDir,size:e.size??0,modifiedMs:e.modifiedMs??null}))};},'read');
    register('files.createDirectory',apiSchema({name:{type:'string',minLength:1,maxLength:255}},['name']),p=>{fresh();return app.createEntry(p.name,true);},'write','Create one folder inside the current local, provider or network directory; server permissions and no-overwrite rules apply');
    register('files.createFile',apiSchema({name:{type:'string',minLength:1,maxLength:255}},['name']),p=>{fresh();return app.createEntry(p.name,false);},'write');
    register('selection.set',apiSchema({paths,mode:{type:'string',enum:['replace','add','remove']}},['paths']),p=>{available();p.paths.forEach(entry);const next=p.mode==='replace'||!p.mode?new Set():new Set(state.selected);for(const path of p.paths){if(entry(path).libraryAlbum)reject('INVALID_SELECTION','Category group headers are not file selections');p.mode==='remove'?next.delete(path):next.add(path);}state.selected=next;app.paintSelection();return snapshot();});
    register('selection.clear',apiSchema(),()=>{state.selected.clear();app.paintSelection();return snapshot();});
    register('selection.get',apiSchema(),()=>[...state.selected],'read');
    register('view.sort',apiSchema({sort:{type:'string',enum:fmt.sortChoices.map(([key])=>key)}},['sort']),p=>app.setSort(p.sort));
    register('tasks.list',apiSchema(),()=>api.native('jobs'),'read','Read file task results without retrying or dismissing old operations');
    register('tasks.advice',apiSchema({id:string},['id']),async p=>fileTaskGuidance.forTask(await api.native('job.status',p)),'read','Explain a failed task without retrying it or changing permissions');
    register('files.open',apiSchema({path:string},['path']),async p=>{available();await app.activate(entry(p.path));return {accepted:true};},'external');
    register('files.copy',apiSchema({paths},[]),p=>{const chosen=p.paths??[...state.selected];chosen.forEach(entry);if(!chosen.length)reject('INVALID_SELECTION','No files selected');app.setClipboard('copy',chosen);return {count:chosen.length};});
    register('files.cut',apiSchema({paths},[]),p=>{const chosen=p.paths??[...state.selected];chosen.forEach(entry);if(!chosen.length)reject('INVALID_SELECTION','No files selected');app.setClipboard('cut',chosen);return {count:chosen.length};});
    register('files.downloadToDefault',apiSchema({paths},[]),async p=>{fresh();const chosen=p.paths??[...state.selected];chosen.forEach(entry);if(!chosen.length||!chosen.every(androidFeatures.isDownloadableRemote))reject('INVALID_SELECTION','Select remote files or folders to download');await androidFeatures.downloadToDefault(chosen);return {count:chosen.length,destination:app.defaultDownloadDir().path};},'write');
    register('files.downloadToDevice',apiSchema({paths},[]),async p=>{available();const chosen=p.paths??[...state.selected];chosen.forEach(entry);if(!chosen.length||!chosen.every(androidFeatures.isDownloadableRemote))reject('INVALID_SELECTION','Select remote files or folders to download');await androidFeatures.download(chosen);return snapshot();},'ui');
    register('files.paste',apiSchema(),()=>{fresh();return app.paste();},'write');
    register('files.delete',apiSchema({paths}),p=>{fresh();const chosen=p.paths??[...state.selected];chosen.forEach(entry);if(!chosen.length)reject('INVALID_SELECTION','No files selected');return app.remove(chosen);},'destructive','Open the normal deletion confirmation. No confirmation bypass.');
    register('files.rename',apiSchema({path:string},['path']),p=>{fresh();return app.rename(entry(p.path));},'write','Open the existing rename form; fill it through ui.set');
    const renameRules=apiSchema({paths,find:string,replace:{type:'string',maxLength:8192},regex:bool,caseSensitive:bool},['find','replace']);
    const renamePlan=p=>{fresh();return app.batchRenamePlan(p.paths??[...state.selected])(p);};
    register('files.batchRename.preview',renameRules,renamePlan,'read','Preview replacements on files and folders in the current listing.');
    register('files.batchRename.start',renameRules,p=>app.startBatchRename(renamePlan(p)),'write','Queue the validated renames and return the file task ID.');
    register('search.run',apiSchema({query:string,global:bool},['query']),async p=>{const path=app.currentDirectory()||state.root;await app.go({screen:'search',path,global:!!p.global});document.getElementById('search-input').value=p.query;await app.search(p.query);return snapshot();});
    register('settings.open',apiSchema({section:{type:'string'}}),async p=>{await app.go({screen:'tool',tool:'settings',...(p.section?{section:p.section}:{})});return snapshot();});
    if(!api.automationAvailable())return;
    register('automation.status',apiSchema(),()=>api.native('automation.status'),'read');
    // Native activity controls use their registered callbacks too. The native
    // bridge validates enablement, scope, current activity and confirmation.
    register('native.ui.list',apiSchema(),()=>api.native('automation.ui.list'),'read');
    register('native.ui.invoke',apiSchema({controlId:string,confirmationToken:string,acknowledge:bool,long:bool},['controlId']),p=>api.native('automation.ui.invoke',p));
    register('native.ui.set',apiSchema({controlId:string,value:{type:'string'},checked:bool,number:{type:'number'}},['controlId']),p=>api.native('automation.ui.set',p));
    register('native.ui.scroll',apiSchema({controlId:string,top:integer,left:integer},['controlId']),p=>api.native('automation.ui.scroll',p));
    register('native.back',apiSchema(),()=>api.native('automation.back'));
    register('native.media.control',apiSchema({command:{type:'string',enum:['play','pause','toggle','next','previous','back','close','favorite','mark','rewind','forward','seek','seekQueue','playlist.options','rate','volume','rotate','repeat','fit','fill','controls.show','controls.hide','options','speed.options','shortcuts','delete','external','fullscreen','track.select','track.auto','subtitles']},value:{type:'number'},options:{type:'object',properties:{fullLength:bool,portraitOnly:bool,loop:bool,segment:{type:'number',minimum:1,maximum:300},rate:{type:'number',minimum:.25,maximum:4}},additionalProperties:false},enabled:bool,trackGroup:integer,trackIndex:integer,trackType:{type:'string',enum:['video','audio','text']},expectedPath:string,expectedInputId:integer},['command']),p=>api.native('automation.media.control',p));
    register('native.media.state',apiSchema(),()=>api.native('automation.media.state'),'read');
    register('native.grid.state',apiSchema(),()=>api.native('automation.grid.state'),'read');
    register('native.grid.control',apiSchema({target:{type:'integer',minimum:-1,maximum:8},command:{type:'string',enum:['target','controls','pause','resume','play','seek','seekRatio','volume','mute','rate','rotate','expand','page','seekGroup','track.select','track.auto','subtitles','favorite','mark']},value:{type:'number'},enabled:bool,trackGroup:integer,trackIndex:integer,trackType:{type:'string',enum:['video','audio','text']},expectedOffset:integer,expectedLease:string,expectedInput:{type:'integer',minimum:1},inputTarget:{type:'integer',minimum:0,maximum:8},expectedInputs:{type:'array',minItems:1,maxItems:9,items:{type:'integer',minimum:1}}},['command']),p=>api.native('automation.grid.control',p));
  }
  function host({frames,active,layout,setLayout}){
    const actions=window.RHFilesAPI;
    registerModules(actions);
    provideReceipts(actions);
    actions.forPane=(pane='active')=>{if(pane==='host')return actions;const index=pane==='active'?active():pane==='left'||pane==='first'?0:pane==='right'||pane==='second'?1:-1;if(index<0)throw new ErrorType('INVALID_PARAMS','Unknown pane');const api=frames()[index]?.contentWindow?.RHFilesAPI;if(!api)throw new ErrorType('PANE_UNAVAILABLE','This pane is not open/ready');return api;};
    actions.provideState('panes',()=>({active:active(),...layout(),count:frames().length}));
    actions.register('panes.layout',p=>{setLayout(p.mode);return layout();},{params:apiSchema({mode:{type:'string',enum:['auto','single','columns','rows']}},['mode']),description:'Set the same per-display/orientation layout as the divider menu'});
  }
  return {install,host};
})();
