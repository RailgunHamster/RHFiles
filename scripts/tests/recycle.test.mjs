import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {context,load,plain,deferred} from '../testing/source.mjs';

function model(){const c=context({Intl});load(c,'recycle.js',['recycleVisibleItems','recycleClickSelection']);return c;}
test('result pages slice both groups without mutating the source or expanding every conflict',()=>{
  const c=context({Intl});load(c,'recycle.js',['recycleReportPage']);
  const page=(report,index)=>plain(c.recycleReportPage(report,index));
  const rows=(n,prefix)=>Object.freeze(Array.from({length:n},(_,i)=>Object.freeze({name:prefix+i})));
  const report=Object.freeze({skipped:rows(25,'s'),failed:rows(20,'f')});
  assert.deepEqual(page(null,4),{index:0,pages:1,rows:[]});
  assert.equal(page({skipped:rows(40,'s')},7).pages,1);
  const first=page(report,-8),last=page(report,42);
  assert.equal(first.rows.length,40);
  assert.deepEqual(first.rows.slice(24,27).map(x=>x.name),['s24','f0','f1']);
  assert.equal(last.pages,2);assert.equal(last.index,1);assert.equal(last.rows.length,5);
  assert.deepEqual([...first.rows,...last.rows],[...report.skipped,...report.failed]);
});
const item=(id,name,extra={})=>({id,name,originalPath:'C:\\测试\\'+name,originalFolder:'C:\\测试',itemType:'Text',...extra});
test('Recycle Bin searches Unicode names, paths and multiple terms without changing the snapshot',()=>{
  const c=model(),items=[item('a','ＡＢＣ10.txt'),item('b','中文.txt'),item('c','other',{originalPath:'D:\\中文\\other'})];
  assert.deepEqual(plain(c.recycleVisibleItems(items,'abc10','name',false)).map(x=>x.id),['a']);
  assert.deepEqual(plain(c.recycleVisibleItems(items,'中文 other','name',false)).map(x=>x.id),['c']);
  assert.deepEqual(items.map(x=>x.id),['a','b','c']);
});
test('Recycle Bin sorts actual numbers and dates, with unknown values last in either direction',()=>{
  const c=model(),items=[item('a','file10',{size:2,deletedAt:100}),item('b','file2',{size:20,deletedAt:200}),item('c','file1',{size:null,deletedAt:null})];
  for(const field of ['size','deletedAt']){
    assert.deepEqual(plain(c.recycleVisibleItems(items,'',field,true)).map(x=>x.id),['b','a','c']);
    assert.deepEqual(plain(c.recycleVisibleItems(items,'',field,false)).map(x=>x.id),['a','b','c']);
  }
  assert.deepEqual(plain(c.recycleVisibleItems(items,'','name',false)).map(x=>x.id),['c','b','a']);
});
test('Duplicate original names remain independent and deterministic',()=>{
  const c=model(),items=[item('b','same'),item('a','same')];
  assert.deepEqual(plain(c.recycleVisibleItems(items)).map(x=>x.id),['a','b']);
  assert.deepEqual([...c.recycleClickSelection(items,new Set(),'a',null).selected],['a']);
});
test('Shift range, Ctrl toggle and reversed sort use stable recycle identities',()=>{
  const c=model(),items=['a','b','c','d'].map(id=>item(id,id));
  assert.deepEqual([...c.recycleClickSelection(items,new Set(['d']),'c','a',true).selected],['a','b','c']);
  assert.deepEqual([...c.recycleClickSelection(items,new Set(['d']),'b','a',true,true).selected],['d','a','b']);
  assert.deepEqual([...c.recycleClickSelection(items,new Set(['a','c']),'a','c',false,true).selected],['c']);
  assert.deepEqual([...c.recycleClickSelection([...items].reverse(),new Set(['a']),'c','a',true).selected],['c','b','a']);
  assert.deepEqual([...c.recycleClickSelection(items,new Set(['a']),'missing','a').selected],['a']);
});
function operations(confirmations=[true,true],overrides={}){
  const calls=[],dialogs=[];const pane={id:1,path:'recycle://',entries:[],sel:new Set(),lastIdx:-1};
  const c=context({Intl,_lang:'zh',G:{dualOn:false,tabs:[pane],rpTabs:[]},getTab:()=>pane,fmtSize:String,document:{getElementById:()=>null},showNotice:()=>{},
    call:async(name,args)=>{calls.push({name,args});if(name==='recycle_bin_prepare_delete')return {planId:'one-use',count:args.ids.length,names:['owned.txt']};return {completed:[],skipped:[],failed:[]};},
    showConfirmDialog:async config=>{dialogs.push(config);return confirmations.shift();},...overrides});
  load(c,'recycle.js',['RECYCLE_ROOT','RECYCLE_COPY','recycleBusy','isRecyclePath','parseRecycleDevice','makeRemoteRecyclePath','recycleLocationLabel','recycleRequireLocation','recyclePane','recycleModel','recycleSelectedIds','recycleViewItems','recycleVisibleItems','recycleEntry','recycleRebuild','recycleText','recycleDelete','recycleRestore','recycleSetSelection','recycleSetQuery','recycleSetSort']);
  c.recyclePaint=()=>{};c.recyclePaintAll=()=>{};c.recycleViewState=()=>({});
  c.recycleRunOperation=async(ids,restore,keepBoth,plan)=>{calls.push({name:'run',args:{ids:[...ids],restore,keepBoth,plan}});};
  c.state=c.recycleModel(pane);c.pane=pane;
  c.state.items=[item('0123456789abcdef','owned.txt'),item('abcdef0123456789','other.txt')];
  c.recycleRebuild(pane,['0123456789abcdef']);
  return {c,calls,dialogs};
}
function globalEmpty(confirmations=[false],snapshot={items:[item('fresh-id','fresh.txt')],total:1,truncated:false}){
  const {c,calls,dialogs}=operations(confirmations,{call:async(name,args)=>{
    calls.push({name,args});
    if(name==='recycle_bin_list')return snapshot;
    if(name==='recycle_bin_prepare_delete')return {planId:'global-plan',count:args.ids.length,names:['fresh.txt']};
  }});
  load(c,'recycle.js',['recycleEmpty']);return {c,calls,dialogs};
}
test('global Empty reads a fresh snapshot without navigating or using cached selection/filter',async()=>{
  const {c,calls,dialogs}=globalEmpty([true,true]);c.pane.path='D:\\work';c.state.query='owned';
  const entries=c.pane.entries;await c.recycleEmpty();
  assert.equal(c.pane.path,'D:\\work');assert.equal(c.pane.entries,entries);assert.equal(dialogs.length,2);
  assert.deepEqual(calls.map(call=>call.name),['recycle_bin_list','recycle_bin_prepare_delete','run','recycle_bin_discard_plan']);
  assert.deepEqual(plain(calls.find(call=>call.name==='run').args.ids),['fresh-id']);
});
test('global Empty refuses partial or failed reads and silently avoids destructive calls for an empty bin',async()=>{
  const partial=globalEmpty([],{items:[],total:10,truncated:true});await assert.rejects(partial.c.recycleEmpty(),/部分/);
  assert.deepEqual(partial.calls.map(call=>call.name),['recycle_bin_list']);assert.equal(vm.runInContext('recycleBusy',partial.c),false);
  const empty=globalEmpty([],{items:[],total:0,truncated:false});await empty.c.recycleEmpty();assert.equal(empty.dialogs.length,0);assert.deepEqual(empty.calls.map(call=>call.name),['recycle_bin_list']);
});
test('a pending global read reserves the same busy guard as in-view deletion',async()=>{
  const read=deferred(),{c}=operations([false],{call:async(name,args)=>name==='recycle_bin_list'?read.promise:{planId:'held',count:args.ids?.length||0,names:[]}});
  load(c,'recycle.js',['recycleEmpty']);const first=c.recycleEmpty();
  await assert.rejects(c.recycleEmpty(),/运行/);await assert.rejects(c.recycleDelete(),/运行/);
  c.pane.path='D:\\another-folder';const entries=c.pane.entries;
  read.resolve({items:[item('new-id','new.txt')],total:1,truncated:false});await first;
  assert.equal(c.pane.path,'D:\\another-folder');assert.equal(c.pane.entries,entries);assert.equal(vm.runInContext('recycleBusy',c),false);
});
test('right-clicking the sidebar Recycle Bin routes to its own menu even on a nested icon',()=>{
  const calls=[],c=context({recycleShowSidebarMenu:(...args)=>calls.push(args)});load(c,'ops.js',['showApplicationContextMenu']);let stopped=0,prevented=0;
  c.showApplicationContextMenu({clientX:22,clientY:33,target:{closest:selector=>selector==='#sidebar-recycle'?{}:null},preventDefault:()=>prevented++,stopPropagation:()=>stopped++});
  assert.deepEqual(calls,[[22,33]]);assert.equal(prevented,1);assert.equal(stopped,1);
});
test('sidebar menu calls the global confirmed empty API and is disabled while busy',async()=>{
  const {c}=operations(),calls=[];c.t=key=>key;c.showMenuAt=(_x,_y,items)=>{c.items=items;};c.RHFilesAPI={invoke:async(...args)=>calls.push(args)};
  load(c,'recycle.js',['recycleShowSidebarMenu']);c.recycleShowSidebarMenu(0,0);
  const empty=c.items.find(item=>item.label==='清空回收站');assert(empty);assert.equal(empty.disabled,false);await empty.action();assert.deepEqual(calls,[['recycle.empty']]);
  vm.runInContext('recycleBusy=true',c);c.recycleShowSidebarMenu(0,0);assert.equal(c.items.find(item=>item.label==='清空回收站').disabled,true);
});
test('Permanent deletion reserves a snapshot and needs both confirmations',async()=>{
  const {c,calls,dialogs}=operations();await c.recycleDelete();
  assert.equal(dialogs.length,2);assert.match(dialogs[0].detail,/owned.txt/);
  assert.deepEqual(calls.map(x=>x.name),['recycle_bin_prepare_delete','run','recycle_bin_discard_plan']);
  assert.deepEqual(plain(calls[1].args.ids),['0123456789abcdef']);assert.equal(calls[1].args.restore,false);assert.equal(vm.runInContext('recycleBusy',c),false);
});
for(const answers of [[false],[true,false]])test('Cancelling confirmation discards the one-use plan: '+answers,async()=>{
  const {c,calls}=operations([...answers]);await c.recycleDelete();
  assert.deepEqual(calls.map(x=>x.name),['recycle_bin_prepare_delete','recycle_bin_discard_plan']);assert.equal(vm.runInContext('recycleBusy',c),false);
});
test('Empty bin is unavailable for incomplete listings and never clears only filtered results',async()=>{
  const {c,calls}=operations();c.state.truncated=true;await assert.rejects(c.recycleDelete(true),/部分/);assert.equal(calls.length,0);
  c.state.truncated=false;c.state.query='owned';await c.recycleDelete(true);
  assert.equal(calls[0].args.ids.length,2);
});
test('Double click cannot create a second pending confirmation',async()=>{
  const pending=deferred();let count=0;
  const {c}=operations([false],{call:async name=>{if(name==='recycle_bin_prepare_delete'){count++;return pending.promise;}}});
  const first=c.recycleDelete();await assert.rejects(c.recycleDelete(),/运行/);assert.equal(count,1);
  pending.resolve({planId:'owned',count:1,names:[]});await first;assert.equal(vm.runInContext('recycleBusy',c),false);
});
test('Backend errors propagate to automation and release the busy state',async()=>{
  const {c}=operations([true,true],{call:async()=>{throw Error('access denied');}});
  await assert.rejects(c.recycleDelete(),/access denied/);assert.equal(vm.runInContext('recycleBusy',c),false);assert.match(c.state.report.error,/access denied/);
});
test('Restore keeps stable IDs and explicitly opts into keep-both',async()=>{
  const {c,calls}=operations();await c.recycleRestore(true);
  assert.equal(calls[0].args.keepBoth,true);assert.equal(calls[0].args.restore,true);
  assert.deepEqual(plain(calls[0].args.ids),['0123456789abcdef']);
});
test('Filter clears hidden selection and semantic selection rejects stale identities',()=>{
  const {c}=operations();c.recycleSetQuery('other');assert.equal(c.pane.sel.size,0);
  assert.throws(()=>c.recycleSetSelection(['missing']),/listing/);
  assert.throws(()=>c.recycleSetSort('path',false),/Unknown/);
});

test('Each pane keeps independent filters, sort order and stable-ID selection',()=>{
  const {c}=operations(),right={id:2,path:'recycle://',entries:[],sel:new Set(),lastIdx:-1};
  c.G.rp=right;c.G.rpTabs=[right];c.G.dualOn=true;
  c.recycleModel(right).items=[...c.state.items];c.recycleRebuild(right);
  c.recycleSetQuery('other',right);c.recycleSetSelection(['abcdef0123456789'],'replace',right);c.recycleSetSort('name',true,right);
  assert.equal(c.state.query,'');assert.equal(c.state.sort,'deletedAt');
  assert.deepEqual([...c.recycleSelectedIds(c.pane)],['0123456789abcdef']);
  assert.deepEqual([...c.recycleSelectedIds(right)],['abcdef0123456789']);assert.equal(right.entries.length,1);
  c.recycleSetQuery('',right);assert.equal(right.entries.length,2);assert.equal(c.pane.entries.length,2);
});

test('Leaving the virtual location disables stale restore-all and empty-bin APIs',async()=>{
  const {c,calls}=operations();c.pane.path='D:\\live';
  await assert.rejects(c.recycleDelete(true),/Open recycle/);await assert.rejects(c.recycleRestore(false,true),/Open recycle/);
  assert.throws(()=>c.recycleSetQuery('anything'),/Open recycle/);assert.equal(calls.length,0);
});

test('A late Recycle Bin response cannot overwrite an ordinary folder',async()=>{
  const pending=deferred(),{c}=operations([],{call:()=>pending.promise});load(c,'recycle.js',['recycleRefresh']);
  const refresh=c.recycleRefresh();c.pane.path='D:\\live';const live=[{path:'D:\\live\\keep.txt',name:'keep.txt'}];c.pane.entries=live;
  pending.resolve({items:[item('stale','stale')],total:1});await refresh;
  assert.equal(c.pane.entries,live);assert.equal(c.pane.path,'D:\\live');assert.equal(c.state.loading,false);
});

test('Only the most recent refresh can commit its snapshot',async()=>{
  const first=deferred(),second=deferred(),pending=[first,second];
  const {c}=operations([],{call:()=>pending.shift().promise});load(c,'recycle.js',['recycleRefresh']);
  const old=c.recycleRefresh(),current=c.recycleRefresh();
  second.resolve({items:[item('new','new')],total:1});await current;
  first.resolve({items:[item('stale','stale')],total:1});await old;
  assert.deepEqual(c.pane.entries.map(e=>e.name),['new']);assert.equal(c.state.loading,false);
});

test('Virtual location aliases normalize without becoming Windows relative paths',()=>{
  const c=context();load(c,'common.js',['normalizeWindowsPathInput']);
  for(const path of ['recycle:','recycle:/','recycle://','RECYCLE://','shell:RecycleBinFolder'])assert.equal(c.normalizeWindowsPathInput(path),'recycle://');
  assert.equal(c.normalizeWindowsPathInput('recycle://0123456789abcdef'),'recycle://0123456789abcdef');
});

test('Virtual IDs never reach filesystem, shell or transfer calls, even when nested',async()=>{
  const forwarded=[],c=context({invoke:async(...args)=>{forwarded.push(args);return true;},normalizeInvokeArgs:args=>args});load(c,'common.js',['call']);
  for(const [command,args]of [['open_file',{path:'recycle://id'}],['copy_files',{paths:['C:\\ok','recycle://id'],destination:'D:\\target'}],['file_operation',{nested:{destination:'recycle://'}}]])await assert.rejects(c.call(command,args),/Restore/);
  assert.equal(forwarded.length,0);await c.call('db_add_bookmark',{path:'recycle://'});assert.equal(forwarded.length,1);
  await c.call('write_text_file',{path:'C:\\note.txt',content:'recycle:// is a virtual location'});assert.equal(forwarded.length,2,'Text contents are not mistaken for paths');
});

test('Remote device Recycle Bin enforces write and delete permissions and routes via deviceBrowser.fs',async()=>{
  const group='a'.repeat(64),peer='b'.repeat(64);
  const remotePath=`recycle://device/${group}/${peer}`;
  const fsCalls=[];
  const {c}=operations([true,true],{
    deviceBrowser:{
      name:()=>'WorkPC',
      fs:async(action,path,extra)=>{
        fsCalls.push({action,path,extra});
        if(action==='recycle_list')return {items:[item('0123456789abcdef','remote.txt',{originalPath:'/Files/remote.txt',originalFolder:'/Files'})],total:1,truncated:false};
        if(action==='capabilities')return {permissions:{write:true,delete:false}};
        if(action==='recycle_prepare_delete')return {planId:'remote-plan',count:1,names:['remote.txt']};
        return {completed:[],skipped:[],failed:[]};
      },
    },
  });
  load(c,'recycle.js',['recycleRefresh']);
  c.pane.path=remotePath;
  assert.equal(c.recycleLocationLabel(remotePath),'WorkPC · 回收站');
  await c.recycleRefresh(c.pane);
  assert.deepEqual(fsCalls.map(x=>x.action),['recycle_list','capabilities']);
  assert.equal(c.state.permissions.write,true);
  assert.equal(c.state.permissions.delete,false);
  // Without delete permission, recycleDelete stops before calling prepare_delete.
  c.recycleSetSelection(['0123456789abcdef'],'replace',c.pane);
  await c.recycleDelete(false,c.pane);
  assert.equal(fsCalls.some(x=>x.action==='recycle_prepare_delete'),false);
});

test('Remote device root appends virtual Recycle Bin entry unless disabled by capabilities or inside subfolder',async()=>{
  const group='a'.repeat(64),peer='b'.repeat(64);
  const {createRequire}=await import('node:module');
  const P=createRequire(import.meta.url)('../../src/js/device-paths.js');
  const rootPath=P.make(group,peer,'/');
  const subPath=P.make(group,peer,'/D/Projects');
  const drives=[{name:'D',path:P.make(group,peer,'/D'),is_dir:true},{name:'C',path:P.make(group,peer,'/C'),is_dir:true}];
  const c=context({
    _lang:'zh',
    RHFilesDevicePaths:P,
    isDevicePath:p=>P.is(p),
    listPathEntries:async()=>drives,
    deviceBrowser:{fs:async(_action,_p)=>({recycleBinAccess:true})},
  });
  load(c,'recycle.js',['RECYCLE_COPY','recycleText','isRecyclePath','makeRemoteRecyclePath','isRecycleEntry','makeRemoteRecycleEntry','appendDeviceRootRecycleEntry','listPathEntriesWithDeviceRecycle']);

  const withBin=c.appendDeviceRootRecycleEntry(rootPath,drives,{recycleBinAccess:true});
  assert.equal(withBin.length,3);
  const bin=withBin[2];
  assert.equal(bin.name,'回收站');
  assert.equal(bin.path,`recycle://device/${group}/${peer}`);
  assert.equal(bin.is_dir,true);
  assert.equal(bin.is_recycle_entry,true);

  assert.equal(c.appendDeviceRootRecycleEntry(rootPath,drives,{recycleBinAccess:false}).length,2);
  assert.equal(c.appendDeviceRootRecycleEntry(subPath,drives,{recycleBinAccess:true}).length,2);
  assert.equal(c.appendDeviceRootRecycleEntry('C:\\Users',drives,{recycleBinAccess:true}).length,2);
  assert.equal(c.appendDeviceRootRecycleEntry(rootPath,withBin,{recycleBinAccess:true}).length,3);

  const loaded=await c.listPathEntriesWithDeviceRecycle(rootPath,'');
  assert.equal(loaded.length,3);
  assert.equal(loaded[2].path,`recycle://device/${group}/${peer}`);
  const subLoaded=await c.listPathEntriesWithDeviceRecycle(subPath,'');
  assert.equal(subLoaded.length,2);
});

test('Virtual Recycle Bin entry pins after folders, uses Recycle Bin icon, and blocks mutations',()=>{
  const group='a'.repeat(64),peer='b'.repeat(64);
  const bin={name:'回收站',path:`recycle://device/${group}/${peer}`,is_dir:true,is_recycle_entry:true,extension:''};
  const folderA={name:'C',path:`rhfiles-device://${group}/${peer}/C`,is_dir:true,extension:''};
  const folderB={name:'D',path:`rhfiles-device://${group}/${peer}/D`,is_dir:true,extension:''};

  const sortCtx=context({Intl,isRecyclePath:p=>/^recycle:\/\//i.test(String(p||''))});
  load(sortCtx,'filelist.js',['naturalCompare','sortableDateValue','sortEntriesList']);
  assert.deepEqual(plain(sortCtx.sortEntriesList([bin,folderB,folderA],'name',true).map(e=>e.name)),['C','D','回收站']);
  assert.deepEqual(plain(sortCtx.sortEntriesList([bin,folderB,folderA],'name',false).map(e=>e.name)),['D','C','回收站']);

  let iconBackendCalls=0;
  const iconCtx=context({
    G:{settings:{iconMode:'system'}},
    IS_MAC:false,
    isRecyclePath:p=>/^recycle:\/\//i.test(String(p||'')),
    recycleText:()=>'回收站',
    getSystemIcon:()=>{iconBackendCalls++;return Promise.resolve(null);},
    window:{__TAURI_INTERNALS__:{}},
    t:k=>k,
  });
  load(iconCtx,'icons.js',['_isRecycleEntry','_iconRecycleBin','getIconMode','fileIcon','bigFileIcon','fileTypeLabel']);
  const smallSvg=iconCtx.fileIcon(bin);
  const bigSvg=iconCtx.bigFileIcon(bin,64);
  assert.match(smallSvg,/<svg/);
  assert.match(bigSvg,/large-file-icon/);
  assert.equal(iconCtx.fileTypeLabel(bin),'回收站');
  assert.equal(iconBackendCalls,0);

  const notices=[],commands=[];let shownMenu=null;
  const opsCtx=context({
    recycleBusy:false,
    RHFilesAPI:{invoke:(id,args)=>commands.push([id,args])},
    _lang:'zh',
    G:{dualOn:false,lastActivePane:'left',rp:{path:'home://'},tabs:[]},
    getTab:()=>({path:`rhfiles-device://${group}/${peer}/`}),
    resolveRightPane:v=>!!v,
    isRecyclePath:p=>/^recycle:\/\//i.test(String(p||'')),
    recycleText:key=>key,
    showNotice:msg=>notices.push(msg),
    removeContextMenu:()=>{},
    getSelectedPaths:()=>[bin],
    showMenuAt:(_x,_y,items)=>{shownMenu=items;},
    t:k=>k,
    rpNavigateTo:()=>{},
    navigateTo:()=>{},
    addTab:()=>{},
  });
  load(opsCtx,'recycle.js',['parseRecycleDevice']);
  load(opsCtx,'ops.js',['archiveSelectionIsReadOnly','showContextMenu']);
  assert.equal(opsCtx.archiveSelectionIsReadOnly([bin]),true);
  assert.equal(notices.length,1);
  opsCtx.showContextMenu(10,20,false);
  assert.deepEqual(plain(shownMenu.map(i=>i.label)),['ctx.open','ctx.newTab','-','empty']);
  assert.equal(shownMenu[3].disabled,false);
  assert.equal(commands.length,0);
  shownMenu[3].action();
  assert.deepEqual(plain(commands),[['recycle.emptyRemote',{path:bin.path}]]);
});
