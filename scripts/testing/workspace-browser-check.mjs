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
      if(cmd==='workspace_frame'){
        if(p.frame.model?.panes?.[0]&&window.trackDeviceNames)window.fixtureDevicePane=p.frame.model.panes[0];
        if(p.frame.model)window.fixtureImageLayer=p.frame.model.presentation;
        if(p.frame.model?.panes?.[0]?.home)window.fixtureHome=p.frame.model;
        for(const bitmap of p.frame.images)if(bitmap.key.startsWith('photo:editor:')&&bitmap.data.startsWith('data:image/png;base64,'))
          window.fixtureEditKey=bitmap.key;
        for(const im of p.frame.images)if(im.key.startsWith('photo:')&&im.data)(window.fixtureImages??=new Set()).add(im.key);
      }
      if(cmd.startsWith('workspace_'))return window.workspaceTestInvoke(cmd,p);
      switch(cmd){
      case 'scan_media_tree':return {items:Array.from({length:8},(_,i)=>({name:'tile'+i+'.png',kind:'image',path:home+'\\tile'+i+'.png',width:640,height:360,folder:home,folderName:'Workspace',modifiedTs:10+i,size:222}))};
      case 'get_media_waterfall_thumb':return {thumbPath:p.path};
      case 'get_known_folders':return {home,desktop:home,downloads:home,documents:home,pictures:home};
      case 'copy_with_progress':case 'move_with_progress':
        (window.fixtureDrops??=[]).push({cmd,src:p.src,dest:p.dest});return null;
      case 'get_env':return home;
      case 'get_window_label':return 'main';
      case 'recycle_bin_list':return {total:321,items:Array.from({length:321},(_,n)=>({
        id:'bin'+n,name:'Recycled '+String(n).padStart(3,'0')+'.txt',size:n+1234,isDirectory:false,
        deletedAt:1700000000000+n*1000,originalFolder:home,originalPath:home+'\\Recycled '+n+'.txt'
      }))};
      case 'read_file_preview':return window.testSource&&p.path.endsWith('fixture.json')?{preview_type:'text',text_content:window.testSource}:null;
      case 'get_instance_profile':return {desktopIdentified:true};
      case 'list_dir_batch':return window.__TAURI_INTERNALS__.invoke(cmd,p);
      case 'list_dir':return {entries:p.path.replaceAll('/','\\')===home?entries:p.path.endsWith('示例目录')?entries.slice(1,311).filter(f=>f.name!=='Row 009.md').map(f=>({...f,path:p.path+'\\'+f.name})):[],path:p.path,parent:'C:\\'};
      case 'list_user_themes':return {directory:'',themes:[],errors:[]};
      case 'recover_interrupted_operations':return [];
      case 'get_file_info':return {name:'Workspace',is_dir:true,path:p.path};
      case 'parent_path':return home;
      case 'list_i18n_files':return ['zh-CN.json','en.json'];
      case 'get_drives':return [{label:'Windows',letter:'C:',path:'C:\\',total_bytes:512000000000,free_bytes:382000000000}];
      case 'network_location':
        if(p.action==='list'){
          window.fixtureLocationReads=(window.fixtureLocationReads||0)+1;
          if(window.fixtureLocationReads>12)throw Error('Recursive network locations refresh');
        }
        return {profiles:[]};
      case 'network_discover':case 'get_network_shares':case 'plugin_catalog':case 'load_pinned':case 'db_load_recent':case 'list_mtp_devices':case 'get_tags':return [];
      case 'component_status':return {plugins:[],status:'idle',available:[],sequence:6,revision:'b'.repeat(64)};
      case 'check_updates':return {managed:true,currentVersion:'0.1.181'};
      case 'component_update':return {available:false,applied:false,changed:[]};
      case 'get_release_history':return {source:'remote',currentVersion:'0.1.181',releases:Array.from({length:14},(_,i)=>({
        version:'0.1.'+(181-i), publishedAt:'2026-09-03T14:05:00Z',
        notesMarkdown:'# RHFiles\n\n1. 调整 **设置** 中更新与网络的显示，测试更长的说明文字是否换行对齐，并且保证混合一些 Windows 与 macOS 的内容后还能正常阅读。\n2. 增加 `Cordis` 插件状态。\n- 更新历史记录显示。'
      }))};
      case 'load_window_state':return null;
      case 'log_error':if(/startup|workspace|navigation/.test(p.source))console.warn('[workspace]',p.message);return;
      case 'get_app_version':return '0.1.0-test';
      case 'device_groups':return window.fixtureDeviceState||{groups:[],devices:[],enabled:false};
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
  const settle=async flag=>page.waitForFunction(flag,null,{timeout:14000}).catch(e=>{throw Error(String(flag)+' · '+e.message)});
  await (await import('./workspace-address-check.mjs')).checkAddress(page,renderer,settle);
  await (await import('./workspace-tabs-check.mjs')).checkTabs(page,renderer,settle);
  async function click(id,mod={}){
    const b=await page.evaluate(async id=>(await RHWorkspace.inspect()).find(h=>h.id===id)?.rect,id);
    assert.ok(b,'missing control '+id);
    if(mod.shift)await page.keyboard.down('Shift');
    await page.mouse.click(b.x+b.w*.35,b.y+b.h*.5);
    if(mod.shift)await page.keyboard.up('Shift');
  }
  const box=async id=>page.evaluate(async id=>(await RHWorkspace.inspect()).find(h=>h.id===id)?.rect,id);
  await (await import('./workspace-navigation-check.mjs')).checkNavigation({page,renderer,box,click,settle});
  await (await import('./workspace-search-check.mjs')).checkSearch({page,renderer,click,box,settle});
  const coords=async (row,name)=>{
    const r=await box('file:0:'+row),header=await box('sort:0:name');
    assert.ok(r&&header,'details row '+row+' and header visible');
    return {x:name?header.x+45:header.x+header.w+30,y:r.y+r.h/2};
  };
  const beginDrag=async(a,b)=>{
    await page.mouse.move(a.x,a.y);await page.mouse.down();
    await page.mouse.move(b.x,b.y,{steps:5});
    await page.evaluate(()=>RHWorkspace.inspect());
  };
  const bandEnd=await coords(6,false);
  await beginDrag(await coords(2,false),{x:bandEnd.x+154,y:bandEnd.y});
  await renderer.capture('fixture-desktop-band');
  await page.mouse.up();
  await settle(()=>getTab().sel.size===5);
  assert.deepEqual(await page.evaluate(()=>[...getTab().sel]),[2,3,4,5,6]);
  await renderer.capture('fixture-desktop-selected');
  await beginDrag(await coords(3,true),await coords(0,true));
  await renderer.capture('fixture-desktop-drag');
  await page.keyboard.press('Escape');await page.mouse.up();
  await page.evaluate(()=>RHWorkspace.inspect());
  assert.deepEqual(await page.evaluate(()=>[...getTab().sel]),[2,3,4,5,6]);
  await beginDrag(await coords(4,false),await coords(8,false));
  await page.keyboard.press('Escape');await page.mouse.up();
  await page.evaluate(()=>RHWorkspace.inspect());
  assert.deepEqual(await page.evaluate(()=>[...getTab().sel]),[2,3,4,5,6]);
  console.log('PASS desktop details marquee, drag preview and cancellation');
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
  await settle(()=>RHWorkspace.active()&&RHWorkspace.state().panels.includes('file-dialog')&&document.activeElement?.closest('.app-confirm-overlay'));
  await renderer.capture('fixture-file-confirm');
  assert.match(await page.locator('.app-confirm-overlay').innerText(),/\b5\b/);
  await page.keyboard.press('Escape');
  await settle(()=>RHWorkspace.active());
  await click('file:0:4');
  await settle(()=>getTab().sel.size===1&&getTab().sel.has(4));
  await page.keyboard.press('F2');
  await settle(()=>RHWorkspace.active()&&RHWorkspace.state().panels.includes('rename-editor')&&document.activeElement?.tagName==='INPUT');
  await renderer.capture('fixture-rename');
  assert.equal(await page.evaluate(()=>document.activeElement.value),'Row 003.md');
  {
  const field=page.locator('input.rename-input');
  const hit=await field.evaluate(el=>{
    const rect=el.getBoundingClientRect();
    const probe={x:rect.left+18,y:rect.top+rect.height/2};
    window.renameDrags=[];
    window.addEventListener('dragstart',e=>window.renameDrags.push([e.target.tagName,[...e.dataTransfer.types]]),{capture:true,once:true});
    return {...probe,w:rect.width,hit:el.ownerDocument.elementFromPoint(probe.x,probe.y)?.className};
  });
  const editorState=()=>page.evaluate(()=>{const e=document.activeElement;return {active:e.className,value:e.value,from:e.selectionStart,to:e.selectionEnd,sel:[...getTab().sel],drag:window.renameDrags};});
  console.log('F2 click target',hit);
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  const keyboardEdit=await editorState();
  console.log('F2 Shift',keyboardEdit);
  await field.evaluate(el=>el.setSelectionRange(0,7));
  await page.mouse.move(hit.x,hit.y);
  await page.mouse.down();
  await page.mouse.move(hit.x+19,hit.y,{steps:10});
  await page.mouse.up();
  const mouseEdit=await editorState();
  console.log('F2 mouse',mouseEdit);
  assert.deepEqual([keyboardEdit.from,keyboardEdit.to,keyboardEdit.sel],[0,2,[4]]);
  assert.ok(mouseEdit.from>0&&mouseEdit.to>mouseEdit.from&&mouseEdit.to<7&&mouseEdit.active==='rename-input');
  assert.deepEqual(mouseEdit.sel,[4]);
  assert.deepEqual(mouseEdit.drag,[]);
  await page.keyboard.press('Shift+ArrowRight');
  const extended=await editorState();
  assert.deepEqual([extended.from,extended.to,extended.sel],[mouseEdit.from,mouseEdit.to+1,[4]]);
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Delete');
  assert.equal(await field.inputValue(),'Row 003.md'.slice(0,mouseEdit.from)+'Row 003.md'.slice(mouseEdit.to));
  await page.keyboard.press('Control+z');
  assert.equal(await field.inputValue(),'Row 003.md');
  await field.evaluate(el=>el.setSelectionRange(0,7));
  }
  await page.evaluate(()=>{window.previousEditKey=window.fixtureEditKey;});
  await page.keyboard.insertText('临时重命名');
  await settle(()=>document.activeElement?.value==='临时重命名.md'&&window.fixtureEditKey&&window.fixtureEditKey!==window.previousEditKey&&
    fixtureImageLayer.draw.some(p=>p.Photo?.[1]===window.fixtureEditKey));
  await page.keyboard.press('Escape');
  await settle(()=>RHWorkspace.active()&&!RHWorkspace.state().panels.includes('rename-editor'));
  assert.equal(await page.evaluate(()=>getTab().entries[4].name),'Row 003.md');
  assert.equal(await page.evaluate(()=>document.querySelector('#file-list [data-index="4"]').draggable),true);
  await page.evaluate(()=>{G.clipboard=null;RHWorkspace.invalidate();});
  console.log('PASS multi-file clipboard, delete prompt and rename');
  await beginDrag(await coords(2,false),await coords(6,false));
  await settle(()=>RHWorkspace.active());
  await page.mouse.up();
  await settle(()=>getTab().sel.size===5);
  const transfers=()=>page.evaluate(()=>window.fixtureDrops||[]);
  assert.equal((await transfers()).length,0,'Escape must not issue file operations');
  await beginDrag(await coords(4,true),await coords(0,true));
  await page.mouse.up();
  await settle(()=>window.fixtureDrops?.length===5);
  await page.locator('#operation-center-clear').click({timeout:5000});
  const moves=await transfers();
  assert.deepEqual(moves.map(item=>item.src),expected);
  assert.ok(moves.every(item=>item.cmd==='move_with_progress'&&item.dest.endsWith('示例目录')));
  await settle(async()=>RHWorkspace.active()&&(await RHWorkspace.inspect()).some(h=>h.id==='file:0:1'));
  await page.keyboard.down('Control');
  await beginDrag(await coords(7,true),await coords(0,true));
  await page.mouse.up();
  await page.keyboard.up('Control');
  await settle(()=>window.fixtureDrops?.length===6);
  await page.locator('#operation-center-clear').click({timeout:5000});
  const copy=(await transfers())[5];
  assert.equal(copy.cmd,'copy_with_progress');
  assert.match(copy.src,/Row 006\.md$/);
  await settle(async()=>RHWorkspace.active()&&(await RHWorkspace.inspect()).some(h=>h.id==='file:0:1'));
  console.log('PASS drag moves selected files together and Ctrl copies just the unselected source');
  await beginDrag(await coords(2,false),await coords(6,false));
  await page.evaluate(()=>{
    const view=RHWorkspace.state().scrolls.find(s=>s.id==='files:0');
    RHWorkspace.scroll(view.id,view.stride*2);
  });
  await settle(()=>RHWorkspace.state().scrolls.find(s=>s.id==='files:0').offset>30);
  await page.mouse.up();
  await settle(()=>getTab().sel.size===7);
  assert.deepEqual(await page.evaluate(()=>[...getTab().sel]),[2,3,4,5,6,7,8]);
  await page.evaluate(()=>RHWorkspace.scroll('files:0',4200));
  await settle(async()=>(await RHWorkspace.inspect()).some(h=>h.id==='file:0:149'));
  await click('file:0:149');
  await settle(()=>getTab().sel.size===1&&getTab().sel.has(149));
  const renameRow=await box('file:0:149');
  await page.keyboard.press('F2');
  await settle(()=>RHWorkspace.active()&&RHWorkspace.state().panels.includes('rename-editor'));
  await renderer.capture('fixture-rename-scrolled');
  const fieldRect=await page.locator('.file-row input.rename-input').boundingBox();
  assert.ok(fieldRect&&Math.abs(fieldRect.y+fieldRect.height/2-renameRow.y-renameRow.h/2)<renameRow.h/2,
    'scrolled rename field misses the highlighted file '+JSON.stringify({renameRow,fieldRect}));
  assert.equal(await page.evaluate(()=>{
    const input=document.activeElement,b=input.getBoundingClientRect();
    return document.elementFromPoint(b.x+6,b.y+b.height/2)===input;
  }),true,'rename input must receive native clicks after scrolling');
  await page.keyboard.press('Escape');
  await settle(()=>!RHWorkspace.state().panels.includes('rename-editor'));
  assert.ok(await page.evaluate(()=>getTab().sel.has(149)));
  console.log('PASS scrolled inline rename and escape');
  await page.evaluate(()=>RHWorkspace.scroll('files:0',0));
  await settle(()=>RHWorkspace.state().scrolls.find(s=>s.id==='files:0').offset===0);
  await page.evaluate(()=>toggleDualPane(true));
  await settle(async()=>RHWorkspace.active()&&(await RHWorkspace.inspect()).some(h=>h.id==='file:1:1'));
  await page.evaluate(()=>rpNavigateTo(getTab().entries[0].path));
  await settle(async()=>RHWorkspace.active()&&G.rp.path.endsWith('示例目录')&&(await RHWorkspace.inspect()).some(h=>h.id==='file:1:1'));
  const dest=await box('file:1:1');
  await beginDrag(await coords(9,true),{x:dest.x+40,y:dest.y+dest.h/2});
  await renderer.capture('fixture-desktop-cross');
  await page.mouse.up();
  await page.locator('#conflict-dialog [data-action=cancel]').click({timeout:5000});
  await settle(()=>RHWorkspace.active()||document.getElementById('operation-center-clear')?.getClientRects().length>0);
  if(await page.locator('#operation-center-clear').isVisible())await page.locator('#operation-center-clear').click({timeout:5000});
  await settle(()=>RHWorkspace.active());
  assert.equal((await transfers()).length,6,'cancelled drop must not reach the file engine');
  await beginDrag(await coords(10,true),{x:dest.x+40,y:dest.y+dest.h/2});
  await page.mouse.up();
  await settle(()=>window.fixtureDrops?.length===7);
  await page.locator('#operation-center-clear').click({timeout:5000});
  const cross=(await transfers())[6];
  assert.equal(cross.cmd,'move_with_progress');
  assert.ok(cross.dest.endsWith('示例目录'));
  assert.match(cross.src,/Row 009\.md$/);
  await settle(()=>RHWorkspace.active()&&G.rp.entries.length>10);
  await page.evaluate(()=>toggleDualPane(false));
  await settle(()=>RHWorkspace.active()&&RHWorkspace.state().layout.length===1);
  console.log('PASS scrolled marquee and move from left to right');
  // Press while moving, releasing on the same button after a 10 px move.
  const gear=await page.evaluate(async()=>(await RHWorkspace.inspect()).find(h=>h.id==='toolbar:settings').rect);
  await page.mouse.move(gear.x+5,gear.y+gear.h/2);
  await page.mouse.down();
  await page.mouse.move(gear.x+15,gear.y+gear.h/2);
  await page.mouse.up();
  await settle(()=>document.getElementById('settings-dialog').getClientRects().length>0);
  await page.evaluate(()=>switchSettingsSection('general',false));
  await settle(async()=> (await RHWorkspace.inspect()).some(h=>h.id==='settings-section:plugins'));
  const checkSettingsFrame=async()=>{
    const mismatch=await page.evaluate(async()=>{
      const hits=await RHWorkspace.inspect();
      const failed=[];
      for(const [id,selector] of [['shield','.settings-dialog-box'],['settings-section:updates','#settings-nav-updates'],
                                  ['settings-section:general','#settings-nav-general'],['overlay','#settings-content']]){
        const actual=(id==='overlay'?RHWorkspace.state().scrolls:hits).find(h=>h.id===id)?.rect;
        const {x,y,width:w,height:h}=document.querySelector(selector).getBoundingClientRect();
        if(!actual||Object.entries({x,y,w,h}).some(([k,v])=>Math.abs(actual[k]-v)>0.5))failed.push([id,actual,{x,y,w,h}]);
      }
      return failed;
    });
    assert.deepEqual(mismatch,[],'native and projected settings use the same frame and navigation');
  };
  await checkSettingsFrame();
  await renderer.capture('fixture-preferences');
  await click('settings-section:plugins');
  await settle(()=>document.querySelector('.settings-page.active')?.dataset.settingsPage==='plugins');
  const prefScroll=()=>page.evaluate(()=>RHWorkspace.state().scrolls.find(s=>s.id==='overlay'));
  const region=await prefScroll();
  assert.ok(region?.max>0);
  await page.mouse.move(region.rect.x+50,region.rect.y+50);
  await page.mouse.wheel(0,320);
  await settle(()=>RHWorkspace.state().scrolls.some(s=>s.id==='overlay'&&s.offset>0));
  await click('settings-section:general');
  await settle(()=>document.querySelector('.settings-page.active')?.dataset.settingsPage==='general'&&
    RHWorkspace.state().scrolls.some(s=>s.id==='overlay'&&s.offset===0));
  await checkSettingsFrame();
  const {thumb,rect:viewport}=await prefScroll();
  await page.mouse.move(thumb.x+thumb.w/2,thumb.y+thumb.h/2);
  await page.mouse.down();
  await page.mouse.move(thumb.x+thumb.w/2,viewport.y+viewport.h-1,{steps:5});
  await page.mouse.up();
  await settle(()=>RHWorkspace.state().scrolls.some(s=>s.id==='overlay'&&s.max>0&&s.offset>=s.max-1));
  await click('settings-section:appearance');
  for(const section of ['appearance','files','integration','updates','lan','shortcuts','sync']){
    if(section!=='appearance')await page.locator('#settings-nav-'+section).click({timeout:4500});
    await page.waitForFunction(k=>RHWorkspace.state().panels.includes('settings-'+k),section,{timeout:9000});
    const area=page.locator('#settings-content'),b=await area.boundingBox();
    if(section==='updates'){
      const card=area.locator('.settings-updates-card');
      assert.equal(await card.locator('#settings-check-update').count(),1);
      assert.equal(await card.locator('#component-updates button').count(),1);
      assert.match(await card.locator('#component-updates [role=status]').textContent(),/插件版本 6/);
      assert.ok(await card.evaluate(el=>{
        const page=el.parentElement,viewport=page.parentElement.getBoundingClientRect();
        const rows=[...el.querySelectorAll('.update-settings-row h3')].map(h=>h.getBoundingClientRect());
        return el===page.querySelector('.settings-card')&&el.getBoundingClientRect().bottom<=viewport.bottom&&
          rows.length===2&&Math.abs(rows[0].x-rows[1].x)<1;
      }));
      await renderer.capture('fixture-updates-combined');
    }
    const max=await area.evaluate(el=>el.scrollHeight-el.clientHeight);
    if(max>1){
      assert.equal(await area.evaluate(el=>getComputedStyle(el).scrollbarWidth),'none',
        'the invisible WebView scrollbar must not capture thumb drags');
      await page.mouse.move(b.x+b.width/2,b.y+115);
      await page.mouse.wheel(0,340);
      await settle(()=>document.getElementById('settings-content').scrollTop>0);
      const moved=await area.evaluate(el=>el.scrollTop);
      assert.ok(Math.abs(moved-Math.min(340,max))<=1,section+' single wheel '+moved);
      await page.mouse.wheel(0,-440);
      await settle(()=>document.getElementById('settings-content').scrollTop===0);
      const x=b.x+b.width-4;
      await page.mouse.move(x,b.y+12);
      await page.mouse.down();
      await page.mouse.move(x,b.y+b.height-5,{steps:6});
      await page.mouse.up();
      await settle(()=>{const el=document.getElementById('settings-content');return el.scrollHeight-el.clientHeight-el.scrollTop<=1;});
      const target=await area.evaluate(el=>{
        const b=el.getBoundingClientRect(),x=b.x+b.width/2,y=b.bottom-48;
        const node=document.elementFromPoint(x,y);
        if(!el.contains(node))throw Error('missed scrolled content');
        window.settingsHit=false;
        document.addEventListener('click',e=>{window.settingsHit=e.target===node;e.preventDefault();e.stopImmediatePropagation();},{once:true,capture:true});
        return {x,y};
      });
      await page.mouse.click(target.x,target.y);
      assert.equal(await page.evaluate(()=>window.settingsHit),true,section+' scrolled hit');
      await area.evaluate(el=>el.scrollTop=0);
      console.log('PASS settings wheel, scrollbar and scrolled hit',section,max);
    }
    await renderer.capture('fixture-settings-'+section);
    if(section==='updates'){
      const distance=await area.evaluate(el=>{
        el.scrollTop=0;
        for(let i=0;i<40;i++)el.dispatchEvent(new WheelEvent('wheel',{deltaY:0.25,bubbles:true,cancelable:true}));
        return el.scrollTop;
      });
      assert.ok(Math.abs(distance-10)<=1,'high resolution wheel movement accumulates: '+distance);
      const recent=page.locator('#settings-release-recent');
      await recent.evaluate(el=>el.scrollIntoView({block:'start'}));
      await settle(()=>fixtureImageLayer.draw.some(d=>d.Text?.[3]==='v0.1.181'));
      const rows=await page.evaluate(()=>[...document.querySelectorAll('.settings-release-item summary')].map(row=>{
        const v=row.querySelector('.settings-release-version').getBoundingClientRect();
        const d=row.querySelector('.settings-release-date').getBoundingClientRect();
        return [v.x,d.right,Math.abs(v.y+v.height/2-d.y-d.height/2)];
      }));
      assert.equal(rows.length,11);
      assert.ok(rows.every(([x,r,delta])=>Math.abs(x-rows[0][0])<1&&Math.abs(r-rows[0][1])<1&&delta<1));
      assert.deepEqual(await recent.locator('.release-marker').allTextContents(),['1.','2.','•']);
      assert.equal(await recent.locator('br').count(),0);
      await renderer.capture('fixture-settings-history');
      await page.locator('#settings-release-older summary').first().click();
      await settle(()=>document.querySelector('#settings-release-older details')?.dataset.loaded==='true');
      await page.locator('#settings-history-next').click();
      await settle(()=>document.querySelector('#settings-history-next')?.disabled);
      assert.equal(await page.locator('#settings-release-older details').count(),3);
      assert.equal(await recent.locator('details').evaluate(el=>el.open),true);
      console.log('PASS settings frame, scroll reset, aligned release history and paging');
    }
  }
  const field=page.locator('#config-sync-password');
  await field.fill('qa-field-only');
  await settle(()=>fixtureImageLayer.draw.some(d=>d.Text?.[3]==='•'.repeat(13)));
  assert.ok(await page.evaluate(()=>!JSON.stringify(fixtureImageLayer).includes('qa-field-only')&&
    document.activeElement?.id==='config-sync-password'));
  await field.fill('');
  await page.locator('#settings-nav-general').click({timeout:4500});
  await settle(async()=> (await RHWorkspace.inspect()).some(h=>h.id==='settings-section:plugins'));
  const fullSize=page.viewportSize();
  await page.setViewportSize({width:740,height:538});
  await settle(()=>RHWorkspace.state().panels.includes('settings-general'));
  const rail=page.locator('#settings-nav');
  await rail.hover();
  await page.mouse.wheel(0,1600);
  await settle(()=>document.getElementById('settings-nav').scrollLeft>0);
  assert.equal(await page.locator('#settings-content').evaluate(el=>el.scrollTop),0);
  await page.locator('#settings-nav-updates').click();
  await settle(()=>RHWorkspace.state().panels.includes('settings-updates'));
  await page.evaluate(()=>switchSettingsSection('general',false));
  await settle(()=>document.getElementById('settings-nav').scrollLeft<12);
  await page.setViewportSize(fullSize);
  await settle(async()=> (await RHWorkspace.inspect()).some(h=>h.id==='settings-section:plugins'));
  await checkSettingsFrame();
  console.log('PASS settings editors and return to general');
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
  await beginDrag(await coords(0,false),await coords(4,false));
  await page.mouse.up();
  await settle(()=>getTab().sel.size===5);
  assert.deepEqual(await page.evaluate(()=>[...getTab().sel]),grouped.slice(0,5));
  await renderer.capture('fixture-grouped');
  await page.evaluate(async()=>{toggleGrouping('extension');await openRecycleBin(false,false);});
  await settle(async()=>RHWorkspace.active()&&RHWorkspace.state().layout[0].layout==='recycle'&&(await RHWorkspace.inspect()).some(h=>h.id==='trash:0:empty'));
  await click('file:0:1');await click('file:0:3',{shift:true});
  await settle(()=>recycleSelectedIds(getTab()).length===3);
  await page.evaluate(()=>RHWorkspace.inspect());
  await renderer.capture('fixture-recycle');
  const {verifyRecycleResults}=await import('./workspace-recycle-check.mjs');
  await verifyRecycleResults({page,renderer,settle,click});
  await click('trash-check:0:2');
  await settle(()=>recycleSelectedIds(getTab()).length===2);
  await click('trash-check:0:2');
  await settle(()=>recycleSelectedIds(getTab()).length===3);
  await click('sort:0:name');
  await settle(()=>recycleModel(getTab()).sort==='name');
  assert.equal(await page.evaluate(()=>recycleSelectedIds(getTab()).length),3);
  await click('trash:0:all');
  await settle(()=>getTab().sel.size===321);
  await click('trash:0:search');
  await settle(()=>document.activeElement?.matches('.workspace-recycle-filter')&&RHWorkspace.active()&&RHWorkspace.state().panels.includes('recycle-filter'));
  await page.keyboard.type('Recycled 02');
  // Token matching includes 002/102/202/302 as well as 020..029.
  await settle(()=>getTab().entries.length===14&&getTab().entries.every(e=>e.name.includes('02'))&&RHWorkspace.active());
  await page.evaluate(()=>RHWorkspace.inspect());
  await renderer.capture('fixture-recycle-find');
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText('中文 相册');
  await settle(()=>RHWorkspace.active()&&getTab().entries.length===0&&recycleModel(getTab()).query==='中文 相册');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
  await settle(()=>RHWorkspace.active()&&getTab().entries.length===321);
  await page.keyboard.press('Escape');
  await settle(()=>RHWorkspace.active()&&!document.querySelector('.workspace-recycle-filter')&&isRecyclePath(getTab().path));
  console.log('PASS native recycle live filter, Chinese text and exit');
  console.log('PASS grouped selection, settings, recycle commands / sort / 321 selected');
  await page.evaluate(async()=>{
    await navigateTo('C:\\Workspace');
    G.lastActivePane='left';
    const tab=getTab();
    Object.assign(tab.entries[2],{path:'C:\\Workspace\\photo.png',name:'photo.png',extension:'png',kind:'image'});
    tab.sel=new Set([2]);
    const data='data:image/svg+xml,'+encodeURIComponent('<svg width="4800" height="2700" xmlns="http://www.w3.org/2000/svg"><rect width="4800" height="2700" fill="teal"/><circle cx="80" cy="80" r="42" fill="coral"/></svg>');
    window.__TAURI_INTERNALS__.convertFileSrc=()=>data;
    setInspectorMode('preview',false);
  });
  const complete=()=>{
    const photos=window.fixtureImageLayer?.draw?.filter(p=>p.Photo);
    return photos?.length&&photos.every(p=>window.fixtureImages?.has(p.Photo[1]));
  };
  await settle(complete);
  assert.ok((await page.evaluate(()=>RHWorkspace.state())).panels.includes('image-preview'));
  await renderer.capture('fixture-docked');
  // Feed the actual in-pane controller a generated video track. No network,
  // codec binary or machine-dependent path is needed by this fixture.
  await page.evaluate(async()=>{
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
    canvas.width=480;canvas.height=270;
    ctx.fillStyle='#078579';ctx.fillRect(0,0,480,270);
    const track=canvas.captureStream(0);
    const push=()=>track.getVideoTracks()[0].requestFrame();
    const file={name:'Preview.webm',path:'C:/Workspace/Preview.webm'};
    window.qaPreviewFile={...getTab().entries[2]};
    Object.assign(getTab().entries[2],{...file,kind:'video',extension:'webm'});
    setPreviewHeader(getTab().entries[2]);
    RHPreviewMedia.mount(file,true,'about:blank');
    const video=document.querySelector('#preview-content video');
    video.muted=true;
    video.srcObject=track;
    window.qaStream={video,track,ctx,push};
    const start=video.play();push();await start;
  });
  await settle(()=>RHPreviewMedia.state().frames>0&&RHWorkspace.state().panels.includes('media-preview'));
  const prior=await page.evaluate(()=>{
    const first=RHPreviewMedia.state().frames;
    const {ctx,push}=qaStream;
    ctx.fillStyle='#faab45';ctx.fillRect(0,0,240,270);push();
    return first;
  });
  await page.waitForFunction(count=>RHPreviewMedia.state().frames>count,prior);
  await page.evaluate(()=>RHWorkspace.inspect());
  await renderer.capture('fixture-media-preview');
  const videos=await page.evaluate(()=>Array.from(window.fixtureImages).filter(k=>k.startsWith('photo:video:')));
  assert.equal(videos.length,1,'video refresh does not create new thumbnail keys');
  const volume=page.locator('.preview-player input[type=range]').last();
  await volume.focus();
  await page.keyboard.press('ArrowLeft');
  await settle(()=>RHWorkspace.active()&&RHPreviewMedia.state().volume===99);
  await page.locator('.preview-player button').first().focus();
  await page.keyboard.press('Space');
  await settle(()=>qaStream.video.paused&&getTab().sel.has(2));
  await page.locator('.preview-player video').dblclick();
  await settle(()=>RHWorkspace.state().panels.includes('media-preview-fullscreen'));
  assert.equal(await page.evaluate(()=>RHPreviewMedia.state().fullscreen),true);
  await page.keyboard.press('Escape');
  await settle(()=>RHWorkspace.state().panels.includes('media-preview'));
  await page.evaluate(()=>{
    for(const t of qaStream.track.getTracks())t.stop();
    qaStream.video.srcObject=null;
    Object.assign(getTab().entries[2],qaPreviewFile);
    setPreviewHeader(getTab().entries[2]);
  });
  console.log('PASS docked media and texture replacement');
  await page.evaluate(()=>{
    setInspectorMode('disk',false);
    renderDiskUsage({name:'C:/Workspace',size:'1 GB',children:[
      {name:'C:/Workspace/Folder',size:'750 MB',children:[]},
      {name:'C:/Workspace/photo.png',size:'250 MB',is_dir:false}
    ]});
  });
  await settle(()=>RHWorkspace.state().panels.includes('disk-usage')&&
    window.fixtureImageLayer.draw.some(d=>d.Text?.[3]==='750 MB'));
  const beforeDiskKeys=await page.evaluate(()=>Array.from(getTab().sel));
  const rows=page.locator('#disk-usage-results .disk-usage-row');
  await rows.first().click();
  await page.keyboard.press('ArrowDown');
  await settle(()=>document.querySelectorAll('#disk-usage-results .disk-usage-row')[1]?.ariaSelected==='true');
  assert.deepEqual(await page.evaluate(()=>Array.from(getTab().sel)),beforeDiskKeys);
  await renderer.capture('fixture-disk-usage');
  await page.evaluate(()=>setInspectorMode('preview',false));
  await settle(()=>RHWorkspace.state().panels.includes('image-preview'));
  await settle(complete);
  console.log('PASS native photo / disk usage / photo switch, sizing and keyboard focus');
  await page.evaluate(()=>{
    showProgress('Synthetic copy',{taskId:'qa-copy',currentName:'sample.png'});
    updateProgress({percentage:46,totalBytes:200,bytesTransferred:92},'qa-copy');
  });
  await settle(()=>RHWorkspace.state().panels.includes('operation-center')&&
    fixtureImageLayer.draw.some(d=>d.Text?.[3]==='46%')&&fixtureImageLayer.draw.some(d=>d.Photo));
  await renderer.capture('fixture-desktop-tasks');
  assert.ok(await page.evaluate(()=>{
    const track=document.querySelector('.progress-bar-container').getBoundingClientRect();
    return fixtureImageLayer.draw.some(p=>p.Box?.[2]==='accent'&&Math.abs(p.Box[0].w-track.width*.46)<1);
  }),'native progress width must reflect 46% even mid-transition');
  const cancel=await page.locator('.operation-task-cancel').elementHandle();
  await page.evaluate(()=>updateProgress({percentage:74,totalBytes:200,bytesTransferred:148},'qa-copy'));
  await settle(()=>fixtureImageLayer.draw.some(p=>p.Text?.[3]==='74%'));
  assert.ok(await cancel.evaluate(el=>el.isConnected&&el===document.querySelector('.operation-task-cancel')));
  await page.locator('#operation-center-toggle').click({timeout:4000});
  await settle(()=>!document.querySelector('.operation-task')?.getClientRects().length);
  await page.locator('#operation-center-toggle').click({timeout:4000});
  await settle(()=>document.querySelector('.operation-task')?.getClientRects().length);
  await page.evaluate(()=>failOperationTask('qa-copy','Simulated error'));
  await settle(()=>fixtureImageLayer.draw.some(d=>d.Text?.[3].includes('Simulated error')));
  const dismiss=page.locator('.operation-task-dismiss');
  await dismiss.hover({timeout:4000});
  await page.mouse.down();
  await page.evaluate(()=>renderOperationCenter());
  await page.mouse.up();
  await settle(()=>!document.querySelector('.operation-task')&&RHWorkspace.state().panels.includes('image-preview'));
  console.log('PASS task overlay expand/collapse, progress and dismiss over photo preview');
  for(const mode of ['cover','width','actual','contain']){
    await page.locator('[data-image-mode="'+mode+'"]').click({timeout:3000});
    await page.evaluate(()=>RHWorkspace.inspect());
    await settle(complete);
    assert.equal(await page.evaluate(()=>G.settings.imagePreviewMode),mode);
    if(mode==='actual')await renderer.capture('fixture-actual');
  }
  await page.locator('#preview-fullscreen').click({timeout:3000});
  await settle(()=>RHWorkspace.state().panels.includes('image-preview-fullscreen'));
  await settle(complete);await renderer.capture('fixture-fullscreen');
  await page.keyboard.press('Escape');
  await settle(()=>RHWorkspace.state().panels.includes('image-preview'));
  assert.deepEqual(await page.evaluate(()=>[...getTab().sel]),[2],'Escape preserves the selected photo');
  await page.evaluate(()=>closeInspector());
  await settle(()=>RHWorkspace.active()&&!RHWorkspace.state().panels.includes('image-preview'));
  console.log('PASS docked native preview, cover, width, actual, contain, fullscreen, Escape');
  await page.evaluate(()=>RHFilesAPI.invoke('media.waterfall.open',{path:'C:\\Workspace',mediaType:'image'}));
  await settle(()=>RHWorkspace.state().panels.includes('image-waterfall'));
  await settle(complete);await renderer.capture('fixture-desktop-waterfall');
  await page.evaluate(()=>RHFilesAPI.invoke('media.waterfall.close',{}));
  await settle(()=>RHWorkspace.active()&&!RHWorkspace.state().panels.includes('image-waterfall'));
  console.log('PASS native waterfall');
  await page.evaluate(()=>{
    const tab=getTab();
    window.testSource=JSON.stringify({proof:'native value',items:Array.from({length:600},(_,i)=>'Row '+i)},null,2);
    Object.assign(tab.entries[3],{path:'C:\\Workspace\\fixture.json',name:'fixture.json',extension:'json',kind:'file',is_dir:false});
    tab.sel=new Set([3]);G.lastActivePane='left';setInspectorMode('preview',false);
  });
  await settle(()=>RHWorkspace.state().panels.includes('text-preview')&&fixtureImageLayer?.draw.some(p=>p.Text?.[3]?.includes('native value')));
  await renderer.capture('fixture-docked-json');
  await page.locator('[data-json-mode=tree]').click({timeout:3000});
  await settle(()=>jsonPreviewState().mode==='tree'&&fixtureImageLayer?.draw.some(p=>p.Text?.[3]?.includes('proof')));
  await renderer.capture('fixture-docked-tree');
  await page.locator('[data-json-mode=source]').click({timeout:3000});
  await page.locator('#preview-fullscreen').click({timeout:3000});
  await settle(()=>RHWorkspace.state().panels.includes('text-preview-fullscreen'));
  await page.evaluate(()=>{
    const el=document.querySelector('#preview-pane pre');
    for(let p=el;p&&p.id!=='preview-pane';p=p.parentElement)p.scrollTop=p.scrollHeight;
  });
  await settle(()=>fixtureImageLayer?.draw.some(p=>p.Text?.[3]?.includes('Row 599')));
  await renderer.capture('fixture-fullscreen-json-bottom');
  await page.keyboard.press('Escape');
  await settle(()=>RHWorkspace.state().panels.includes('text-preview'));
  await page.evaluate(()=>closeInspector());
  await settle(()=>RHWorkspace.active()&&!RHWorkspace.state().panels.includes('text-preview'));
  console.log('PASS native JSON, tree and fullscreen source after row 500');
  await page.evaluate(()=>{window.fixtureLocationReads=0;return navigateTo('home://')});
  await settle(()=>window.fixtureHome?.panes[0].cards.some(c=>c.title==='C:'&&c.progress>0));
  const capacity=await page.evaluate(()=>{
    const local=fixtureHome.panes[0].cards.find(c=>c.title==='C:');
    const sidebar=fixtureHome.sidebar.find(c=>c.title.includes('Windows')&&c.progress>0);
    const card=entry=>_createHomeShareCard({name:'QA',groupName:'Test'},entry);
    const uri=RHFilesDevicePaths.make('1'.repeat(64),'2'.repeat(64),'/');
    const share=card({name:'D',path:uri+'D',is_dir:true,total_bytes:2**40,free_bytes:0});
    const folder=card({name:'C',path:uri+'C',is_dir:true,is_volume_root:false,total_bytes:2**40,free_bytes:0});
    return {values:local.aux.split('\n').filter((_,i)=>i%2),label:local.sub,
      sub:sidebar?.sub,shared:[...share.querySelectorAll('.home-drive-stat > :last-child')].map(el=>el.textContent),
      noTotal:!folder.querySelector('.home-drive-bar'),empty:driveCapacity({total_bytes:1024,free_bytes:1024}).percent,
      weight:getComputedStyle(document.querySelector('#home-drives .home-drive-letter')).fontWeight};
  });
  assert.deepEqual(capacity.values,['121.1 GB','355.8 GB','476.8 GB']);
  assert.equal(capacity.label,'Windows');
  assert.match(capacity.sub,/355\.8 GB.*476\.8 GB/);
  assert.deepEqual(capacity.shared,['1.0 TB','0 B','1.0 TB']);
  assert.equal(capacity.noTotal,true);
  assert.equal(capacity.empty,0);
  assert.equal(capacity.weight,'400');
  await renderer.capture('fixture-home-drives');
  assert.equal(await page.evaluate(()=>window.fixtureLocationReads),1);
  console.log('PASS desktop home drive values, shared folders, regular captions and sidebar');
  await page.evaluate(()=>{
    const tab=getTab(),g='1'.repeat(64),peer='2'.repeat(64),uri=RHFilesDevicePaths.make(g,peer,'/');
    const share=(name,volume_name,total,free,is_volume_root=true)=>({name,path:uri+name,is_dir:true,
      volume_name,is_volume_root,total_bytes:total*2**30,free_bytes:free*2**30,remote:true,size:0,extension:''});
    G.layout='details';
    Object.assign(tab,{path:uri,sel:new Set(),lastIdx:-1,_loaded:true,
      entries:[share('D','Data (D:)',3720,390),share('C','System (C:)',3810,250),
        share('A','',1000,500,false),makeRemoteRecycleEntry(g,peer)]});
    window.trackDeviceNames=true;
    renderBreadcrumb(uri);
    renderFiles(tab,'file-list',null,null,false);
    RHWorkspace.invalidate();
  });
  await settle(()=>window.fixtureDevicePane?.crumbs?.[0]?.title==='RHFiles 设备');
  const restored=await page.evaluate(async()=>{
    const input=document.getElementById('path-input');
    enterEditMode(false);
    input.value='rh://edited/D';
    input.setSelectionRange(3,7);
    window.fixtureDeviceState={groups:[{id:'1'.repeat(64),name:'RH',
      members:[{id:'2'.repeat(64),name:'Winserver',server:{}}]}]};
    await deviceBrowser.refresh();
    const value=[deviceBrowser.copyAddress(getTab().path),input.value,input.selectionStart,input.selectionEnd,input===document.activeElement];
    exitEditMode(false);
    return value;
  });
  assert.deepEqual(restored,['rh://Winserver/','rh://edited/D',3,7,true]);
  await settle(()=>fixtureDevicePane?.crumbs?.[0]?.title==='Winserver'&&fixtureDevicePane.tabs.some(t=>t.title==='Winserver'));
  console.log('PASS device name on restored GPU tab and breadcrumb, readable copy, active address selection');
  await settle(async()=>(await RHWorkspace.inspect()).some(h=>h.id==='file:0:3'));
  assert.deepEqual(await page.evaluate(()=>getTab().entries.map(entry=>sharedDrive(entry)?.name||null)),['Data (D:)','System (C:)',null,null]);
  await renderer.capture('fixture-remote-drives');
  const remoteBin=await box('file:0:3');
  await page.mouse.click(remoteBin.x+24,remoteBin.y+remoteBin.h/2,{button:'right'});
  await settle(async()=>(await RHWorkspace.inspect()).some(h=>h.id==='menu:2'));
  assert.match(await page.locator('.context-menu').innerText(),/清空回收站/);
  await renderer.capture('fixture-remote-bin');
  await page.evaluate(()=>{
    window.binCalls=[];
    deviceBrowser.fs=async(action,uri,args)=>{
      binCalls.push([action,uri,args]);
      if(action==='capabilities')return {permissions:{delete:true}};
      if(action==='recycle_list')return {items:[{id:'a'.repeat(16)}],total:1};
      if(action==='recycle_prepare_delete')return {count:1,names:['test.txt'],planId:'test-plan'};
      if(action==='recycle_discard_plan')return {};
      throw Error('Unexpected device operation '+action);
    };
    window.binDialogs=[];
    showConfirmDialog=async options=>binDialogs.push(options)===1;
  });
  await click('menu:2');
  await settle(()=>window.binCalls.some(([op])=>op==='recycle_discard_plan'));
  const bin=await page.evaluate(()=>({got:binCalls.map(c=>c[0]),scoped:binCalls.every(c=>c[1]===getTab().path),dialogs:binDialogs.length}));
  assert.deepEqual(bin,{got:['capabilities','recycle_list','recycle_prepare_delete','recycle_discard_plan'],scoped:true,dialogs:2});
  const blocked=await page.evaluate(async()=>{
    const uri=getTab().entries[3].path;
    const ops=[];
    deviceBrowser.fs=async(action,path)=>{ops.push(action);return {permissions:{delete:false}};};
    for(const path of [uri,'recycle://device/invalid','recycle://']){
      try{await recycleEmptyRemote(path);return false;}catch{}
    }
    return ops;
  });
  assert.deepEqual(blocked,['capabilities'],'no permission or malformed device path must not open any recycle bin');
  console.log('PASS desktop shared drives and remote-only recycle menu with final confirmation cancelled');
  assert.deepEqual(errors,[]);
}catch(e){
  console.error(e.message,JSON.stringify(errors.slice(0,6)));
  if(page){
    console.error(await page.evaluate(()=>({drops:window.fixtureDrops?.length,tab:typeof getTab==='function'?getTab()?.entries?.length:null,ready:typeof G!=='undefined'&&G.startupReady,mode:window.RHWorkspace?.state(),text:document.querySelector('#file-list')?.innerText?.slice(0,75)})));
  }
  process.exitCode=1;
}finally{
  await fixture.close();
  await renderer.close();
}
