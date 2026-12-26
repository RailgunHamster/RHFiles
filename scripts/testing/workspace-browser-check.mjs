// Cross-platform exercise for the same controller and Rust plug-ins as the
// desktop app. The test page cannot see the real clipboard or filesystem.
import {browserFixture} from '../../android/web/tests/browser-fixture.mjs';
import {runProtocol,desktopDriver} from './workspace-protocol.mjs';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const web=fileURLToPath(new URL('../../src',import.meta.url)).replace(/[\\/]$/,'');
const fixture=await browserFixture(web);
const renderer=runProtocol();
const errors=[];
let page;
try{
  page=await fixture.browser.newPage({viewport:{width:1320,height:835},locale:'zh-CN'});
  page.on('pageerror',e=>errors.push(e.stack?.split('\n').slice(0,3).join(' ')||e.message));
  page.on('console',e=>{if(e.text().includes('[workspace]'))errors.push(e.text());});
  await renderer.bind(page);
  await page.addInitScript(()=>{
    const home='C:\\Workspace';
    const names=['A-示例目录',...Array.from({length:329},(_,n)=>'Row '+String(n).padStart(3,'0')+(n%3?'.txt':'.md'))];
    const entries=names.map((name,n)=>({name,path:home+'\\'+name,is_dir:n===0,isDir:n===0,kind:n?name.split('.').at(-1):'folder',extension:n?name.split('.').at(-1):'',size:n*1197,modifiedMs:1700000000000+n*1000}));
    window.__TAURI_INTERNALS__={invoke:async(cmd,p={})=>{
      if(cmd.startsWith('workspace_'))return window.workspaceTestInvoke(cmd,p);
      switch(cmd){
      case 'get_known_folders':return {home,desktop:home,downloads:home,documents:home,pictures:home};
      case 'get_env':return home;
      case 'get_window_label':return 'main';
      case 'recycle_bin_list':return {total:321,items:Array.from({length:321},(_,n)=>({
        id:'bin'+n,name:'Recycled '+String(n).padStart(3,'0')+'.txt',size:n+1234,isDirectory:false,
        deletedAt:1700000000000+n*1000,originalFolder:home,originalPath:home+'\\Recycled '+n+'.txt'
      }))};
      case 'get_instance_profile':return {desktopIdentified:true};
      case 'list_dir_batch':return window.__TAURI_INTERNALS__.invoke(cmd,p);
      case 'list_dir':return {entries:p.path.replaceAll('/','\\')===home?entries:p.path.endsWith('示例目录')?entries.slice(1,310).map(f=>({...f,path:p.path+'\\'+f.name})):[],path:p.path,parent:'C:\\'};
      case 'list_user_themes':return {directory:'',themes:[],errors:[]};
      case 'recover_interrupted_operations':return [];
      case 'get_file_info':return {name:'Workspace',is_dir:true,path:p.path};
      case 'parent_path':return home;
      case 'list_i18n_files':return ['zh-CN.json','en.json'];
      case 'get_drives':return [{label:'Windows',letter:'C:',path:'C:\\',total_bytes:512000000000,free_bytes:382000000000}];
      case 'network_location':return {profiles:[]};
      case 'network_discover':case 'get_network_shares':case 'plugin_catalog':case 'load_pinned':case 'db_load_recent':case 'list_mtp_devices':case 'get_tags':return [];
      case 'component_status':return {plugins:[],status:'idle',available:[]};
      case 'load_window_state':return null;
      case 'log_error':if(/startup|workspace|navigation/.test(p.source))console.warn('[workspace]',p.message);return;
      case 'get_app_version':return '0.1.0-test';
      case 'device_groups':return {groups:[],devices:[],enabled:false};
      default:return null;
      }
    }};
  });
  await page.goto(fixture.url);
  await page.waitForFunction(()=>window.RHWorkspace,{},{timeout:12000});
  await page.waitForFunction(()=>RHWorkspace.active()&&RHWorkspace.state().frames>0,null,{timeout:14000});
  await renderer.capture('fixture-desktop');
  const geometry=await page.evaluate(async()=>{
    const hits=await RHWorkspace.inspect();
    const diff=[];
    for(const [id,selector] of [['toolbar:new','#btn-new'],['toolbar:sort','#btn-sort'],['search','#search-area input,#filter-input'],['side-mode:0','#sidebar-mode-nav'],['side-mode:1','#sidebar-mode-tree']]){
      const hit=hits.find(h=>h.id===id)?.rect;
      const node=document.querySelector(selector)?.getBoundingClientRect();
      if(!hit||!node||Math.abs(node.y+node.height/2-hit.y-hit.h/2)>3||
        (id!=='search'&&Math.abs(node.x+node.width/2-hit.x-hit.w/2)>5))diff.push([id,hit,node?.toJSON()]);
    }
    return diff;
  });
  assert.deepEqual(geometry,[],'Desktop controls moved relative to source '+JSON.stringify(geometry));
  const result=await page.evaluate('('+desktopDriver()+')("C:\\\\Workspace")');
  console.log(JSON.stringify(result));assert.equal(result.pass,true);
  const stale=await page.evaluate(()=>{
    const tab=getTab(),before=tab.sel;
    const shot=desktopWorkspaceBrowser.read(0,id=>id);
    if(!shot.sameSelection())throw Error('fresh selection failed');
    tab.sel=new Set([before.has(27)?28:27]);
    try{return shot.sameSelection();}finally{tab.sel=before;}
  });
  assert.equal(stale,false,'a stale toolbar cannot act on a changed selection');
  const settle=async flag=>page.waitForFunction(flag,null,{timeout:14000});
  async function click(id,mod={}){
    const b=await page.evaluate(async id=>(await RHWorkspace.inspect()).find(h=>h.id===id)?.rect,id);
    assert.ok(b,'missing control '+id);
    if(mod.shift)await page.keyboard.down('Shift');
    await page.mouse.click(b.x+b.w*.35,b.y+b.h*.5);
    if(mod.shift)await page.keyboard.up('Shift');
  }
  await click('file:0:2');
  await settle(()=>getTab().sel.size===1&&getTab().sel.has(2));
  if(process.env.RHFILES_WORKSPACE_COMPARE==='1'){
    await page.waitForTimeout(340);
    await renderer.capture('fixture-preview');
  }
  await click('file:0:6',{shift:true});
  await settle(()=>getTab().sel.size===5);
  const expected=await page.evaluate(()=>getSelectedPaths(false).map(e=>e.path));
  for(const [key,op] of [['Control+c','copy'],['Control+x','cut']]){
    await page.keyboard.press(key);
    await settle(()=>G.clipboard?.paths?.size===5);
    await page.waitForFunction(op=>G.clipboard.op===op,op);
    assert.deepEqual(await page.evaluate(()=>[...G.clipboard.paths]),expected);
    await settle(()=>RHWorkspace.active());
  }
  await page.keyboard.press('Delete');
  await settle(()=>!RHWorkspace.active()&&document.activeElement?.closest('.app-confirm-overlay'));
  assert.match(await page.locator('.app-confirm-overlay').innerText(),/\b5\b/);
  await page.keyboard.press('Escape');
  await settle(()=>RHWorkspace.active());
  await click('file:0:4');
  await settle(()=>getTab().sel.size===1&&getTab().sel.has(4));
  await page.keyboard.press('F2');
  await settle(()=>!RHWorkspace.active()&&(document.activeElement?.tagName==='INPUT'||document.activeElement?.isContentEditable));
  assert.equal(await page.evaluate(()=>document.activeElement.value),'Row 003.md');
  await page.keyboard.press('Escape');
  await settle(()=>RHWorkspace.active());
  await page.evaluate(()=>{G.clipboard=null;RHWorkspace.invalidate();});
  console.log('PASS multi-file clipboard, delete prompt and rename');
  // Press while moving, releasing on the same button after a 10 px move.
  const gear=await page.evaluate(async()=>(await RHWorkspace.inspect()).find(h=>h.id==='toolbar:settings').rect);
  await page.mouse.move(gear.x+5,gear.y+gear.h/2);
  await page.mouse.down();
  await page.mouse.move(gear.x+15,gear.y+gear.h/2);
  await page.mouse.up();
  await settle(()=>document.getElementById('settings-dialog').getClientRects().length>0);
  await page.evaluate(()=>switchSettingsSection('general',false));
  await settle(async()=> (await RHWorkspace.inspect()).some(h=>h.id==='settings-section:plugins'));
  await renderer.capture('fixture-preferences');
  await click('settings-section:plugins');
  await settle(()=>document.querySelector('.settings-page.active')?.dataset.settingsPage==='plugins');
  await page.keyboard.press('Escape');
  await settle(async()=> (await RHWorkspace.inspect()).some(h=>h.id==='file:0:2'));
  await click('layout:columns');
  const colId=async n=>page.evaluate(async n=>(await RHWorkspace.inspect()).filter(h=>/^column:0:\d+:0$/.test(h.id))[n]?.id,n);
  await settle(async()=> (await RHWorkspace.inspect()).some(h=>h.id.startsWith('column:0:')));
  await click(await colId(0));
  await settle(async()=> (await RHWorkspace.inspect()).filter(h=>/^column:0:\d+:0$/.test(h.id)).length===2);
  await click(await colId(1));
  await settle(()=>activeColumnSelection(getTab())?.state.sel.has(0));
  assert.equal(await page.evaluate(async()=>{
    const pane=desktopWorkspaceBrowser.read(0,id=>id);
    const col=document.querySelectorAll('#file-list .column-col')[1],data=col._workspaceState.entries;
    const item=col.children[2];let dispatched=false;
    const mark=event=>{dispatched=true;event.preventDefault();event.stopImmediatePropagation();};
    item.addEventListener('click',mark,true);
    col._workspaceState.entries=data.slice().reverse();
    try{await pane.action({kind:'click',id:'column:0:'+pane.model.columns[1].id+':1'});}
    finally{col._workspaceState.entries=data;item.removeEventListener('click',mark,true);}
    return dispatched;
  }),false,'a replaced column cannot dispatch a click to the old row index');
  await page.evaluate(()=>{
    const lists=RHWorkspace.state().scrolls.filter(v=>v.id.startsWith('miller:'));
    RHWorkspace.scroll(lists[1].id,lists[1].max);
  });
  await settle(async()=> (await RHWorkspace.inspect()).some(h=>/^column:0:\d+:308$/.test(h.id)));
  await page.evaluate(()=>{
    const lists=RHWorkspace.state().scrolls.filter(v=>v.id.startsWith('miller:'));
    RHWorkspace.scroll(lists[1].id,0);
  });
  await settle(async()=> (await RHWorkspace.inspect()).some(h=>/^column:0:\d+:0$/.test(h.id))&&
    RHWorkspace.state().scrolls.filter(v=>v.id.startsWith('miller:'))[1]?.offset===0);
  await renderer.capture('fixture-columns');
  await click('layout:details');
  await settle(async()=> (await RHWorkspace.inspect()).some(h=>h.id==='file:0:2'));
  await page.evaluate(()=>toggleGrouping('extension'));
  await settle(async()=> (await RHWorkspace.inspect()).some(h=>h.id==='file:0:2'));
  const grouped=await page.evaluate(()=>{
    const groups=groupEntries(getTab().entries);
    return sortGroupKeys([...groups.keys()]).flatMap(k=>groups.get(k));
  });
  assert.notEqual(grouped[3],3);
  await click('file:0:1');await click('file:0:3',{shift:true});
  await settle(()=>getTab().sel.size===3);
  assert.deepEqual(await page.evaluate(()=>[...getTab().sel]),grouped.slice(1,4));
  await renderer.capture('fixture-grouped');
  await page.evaluate(async()=>{toggleGrouping('extension');await openRecycleBin(false,false);});
  await settle(async()=>RHWorkspace.active()&&RHWorkspace.state().layout[0].layout==='recycle'&&(await RHWorkspace.inspect()).some(h=>h.id==='trash:0:empty'));
  await click('file:0:1');await click('file:0:3',{shift:true});
  await settle(()=>recycleSelectedIds(getTab()).length===3);
  await page.evaluate(()=>RHWorkspace.inspect());
  await renderer.capture('fixture-recycle');
  await click('trash-check:0:2');
  await settle(()=>recycleSelectedIds(getTab()).length===2);
  await click('trash-check:0:2');
  await settle(()=>recycleSelectedIds(getTab()).length===3);
  await click('sort:0:name');
  await settle(()=>recycleModel(getTab()).sort==='name');
  assert.equal(await page.evaluate(()=>recycleSelectedIds(getTab()).length),3);
  await click('trash:0:all');
  await settle(()=>getTab().sel.size===321);
  console.log('PASS grouped selection, settings, recycle commands / sort / 321 selected');
  assert.deepEqual(errors,[]);
}catch(e){
  console.error(e.message,JSON.stringify(errors.slice(0,6)));
  if(page){
    console.error(await page.evaluate(()=>({tab:typeof getTab==='function'?getTab()?.entries?.length:null,ready:typeof G!=='undefined'&&G.startupReady,mode:window.RHWorkspace?.state(),text:document.querySelector('#file-list')?.innerText?.slice(0,75)})));
  }
  process.exitCode=1;
}finally{
  await fixture.close();
  await renderer.close();
}
