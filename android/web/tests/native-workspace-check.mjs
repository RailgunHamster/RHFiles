import {browserFixture} from './browser-fixture.mjs';
import {runProtocol} from '../../../scripts/testing/workspace-protocol.mjs';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const web=fileURLToPath(new URL('../',import.meta.url)).replace(/[\\/]$/,'');
const fixture=await browserFixture(web);
const runtime=runProtocol();
let page;
const checks=[];
const errors=[];
try{
  page=await fixture.browser.newPage({viewport:{width:412,height:875},isMobile:true,hasTouch:true,deviceScaleFactor:2});
  page.on('pageerror',e=>errors.push(String(e)));
  page.on('console',m=>{if(m.text().includes('[workspace]'))errors.push(m.text())});
  await runtime.bind(page);
  await page.addInitScript(()=>{
    localStorage.setItem('rhfiles.panes','single');
    const root='/storage/emulated/0';
    const file=(name,dir=false)=>({name,path:root+'/'+name,kind:dir?'folder':'document',isDir:dir,size:46,modifiedMs:1700000000000});
    const entries=[file('Download',true),file('示例',true),...Array.from({length:1000},(_,n)=>file('测试-'+n+'.txt'))];
    window.__TAURI_INTERNALS__={invoke:async(cmd,args={})=>{
      if(cmd==='workspace_frame'){
        const text=args.frame.pages.flatMap(p=>p.items).find(row=>row.name==='测试-0.txt');
        if(text)window.fixtureTextIcon=[text.icon,text.thumb];
      }
      if(cmd.startsWith('workspace_'))return window.workspaceTestInvoke(cmd,args);
      switch(cmd){
        case 'get_permission_status':return {manageExternalStorage:true,sharedStorageReadable:true,sharedStorageWritable:true};
        case 'get_storage_roots':return [{label:'内部存储',path:root,totalBytes:128*2**30,freeBytes:64*2**30}];
        case 'app_info':return {version:'0.1.0-test',platform:'android'};
        case 'index_status':return {entryCount:entries.length,lastFinishedMs:1700000000000,indexing:false};
        case 'list_dir':return {path:args.path,parent:args.path===root?null:root,entries:args.path===root?entries:[]};
        case 'read_thumbnail':return null;
        case 'get_logs':return {entries:[]};
        case 'plugin_catalog':return [];
        default:return null;
      }
    }};
    window.RHFilesNative={postMessage(value){
      const {command,id}=JSON.parse(value);
      const result=({capabilities:{dualPane:true,version:1,nativeBack:true},permission:true,'groups.state':{groups:[],defaultDeviceName:'Test'},'window.layout':{},'fileServer.requested':false})[command]??null;
      queueMicrotask(()=>this.onmessage({data:JSON.stringify({id,result})}));
    }};
  });
  await page.goto(fixture.url);
  const state=()=>page.evaluate(()=>window.RHWorkspace?.state());
  const until=async(test,label)=>{
    for(let i=0;i<90;i++){
      if(await test()){checks.push(label);return;}
      await page.waitForTimeout(55);
    }
    throw Error('Timeout: '+label);
  };
  const hit=id=>page.evaluate(async id=>(await RHWorkspace.inspect()).find(h=>h.id===id)?.rect,id);
  const tap=async id=>{
    const rect=await hit(id);
    if(!rect)throw Error('Missing target '+id);
    await page.touchscreen.tap(rect.x+rect.w*.4,rect.y+rect.h*.5);
    await page.waitForTimeout(140);
  };
  const capture=async name=>{
    const res=await runtime.capture('fixture-'+name);
    assert.ok(res.width>500&&res.height>500&&Math.max(res.width,res.height)>1000);checks.push(res.backend);
  };
  await until(async()=>(await state())?.active,'first native frame');
  const surfaces=await page.evaluate(()=>{
    const dims=(...args)=>{
      const {width,height,scale}=RHWorkspaceRuntime.surfaceSize(...args);
      return [Math.round(width*scale),Math.round(height*scale)];
    };
    return [
      dims(639,720,3,null,'screen-1916x2160'),
      dims(720,639,3,null,'screen-1916x2160'),
      dims(639,415,3,{width:638.6667,height:415,scale:1},'screen-1916x2160'),
      dims(322,720,3,{width:161,height:360,scale:2},'screen-1916x2160'),
      dims(1115,728,1.25,{width:1115.2,height:728,scale:1}),
    ];
  });
  assert.deepEqual(surfaces,[[1916,2160],[2160,1916],[1916,1245],[966,2160],[1394,910]]);
  checks.push('physical surface dimensions');
  await capture('phone');
  async function checkNavigation(label){
    const diffs=await page.evaluate(async()=>{
      const actual=await window.RHWorkspace.inspect(), differences=[];
      const frames=Array.from(document.querySelectorAll('#workbench iframe')).filter(el=>el.getBoundingClientRect().width);
      for(const [i,frame] of frames.entries()){
        const origin=frame.getBoundingClientRect();
        for(const id of ['btn-menu','btn-search','btn-overflow','btn-home','btn-up','sel-close']){
          const box=frame.contentDocument.getElementById(id).getBoundingClientRect();
          const hit=actual.find(h=>h.id==='phone:'+i+':'+id)?.rect;
          if(!box.width&&!hit)continue;
          if(!box.width||!hit){differences.push([id,'visibility']);continue;}
          const dx=Math.abs(origin.x+box.x+box.width/2-hit.x-hit.w/2);
          const dy=Math.abs(origin.y+box.y+box.height/2-hit.y-hit.h/2);
          if(dx>2||dy>2||hit.w<40||hit.h<40)differences.push([id,dx,dy,hit]);
        }
      }
      if(!frames.length)differences.push(['missing frame']);
      return differences;
    });
    assert.deepEqual(diffs,[],label+' '+JSON.stringify(diffs));checks.push(label);
  }
  async function safeArea(insets){
    await page.evaluate(insets=>window.dispatchEvent(new CustomEvent('rhfiles-window-layout',{detail:{insets}})),insets);
    await page.waitForTimeout(230);
  }
  await checkNavigation('home navigation');
  await safeArea({top:36/875,bottom:24/875,left:8/412,right:6/412});
  await checkNavigation('cutout and system bars');
  assert.ok((await hit('phone:0:btn-menu')).y>=35);
  await capture('insets');
  await safeArea({});
  await page.setViewportSize({width:885,height:408});
  await page.waitForTimeout(350);
  await checkNavigation('landscape navigation beside rail');
  assert.ok(await hit('phone:0:nav-home'));
  await capture('landscape');
  await page.setViewportSize({width:412,height:875});
  await page.waitForTimeout(320);
  await checkNavigation('rotate back to portrait');
  await tap('phone:0:btn-menu');
  await until(async()=>!!await hit('phone:0:nav-settings'),'tap drawer');
  await capture('drawer');
  await page.evaluate(()=>window.rhfilesHandleBack());
  await until(async()=>!(await state()).panels.includes('drawer'),'back closes drawer');
  if(process.env.RHFILES_WORKSPACE_COMPARE==='1'){
    // Drawer state belongs to each renderer, unlike routes and selection.
    const frame=page.frameLocator('#workbench iframe').first();
    await frame.locator('#btn-menu').evaluate(btn=>btn.click());
    await page.waitForTimeout(300);
    await runtime.reference('fixture-drawer');
    await frame.locator('#drawer-close').evaluate(btn=>btn.click());
    await until(async()=>!!await hit('phone:0:tile-settings'),'return from reference drawer');
  }
  await tap('phone:0:tile-settings');
  await until(async()=>!!await hit('phone:0:config-btn-workspace'),'display settings');
  await capture('phone-settings');
  await checkNavigation('settings navigation');
  const cdp=await page.context().newCDPSession(page);
  const settingsSwipe=async(start,end)=>{
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:start,y:92}]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:end,y:92}]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await page.waitForTimeout(160);
    assert.ok(!(await state()).panels.includes('drawer'));
  };
  await settingsSwipe(350,46);
  await until(async()=>!!await hit('phone:0:section-plugins'),'swipe to last settings section');
  await settingsSwipe(46,350);
  await until(async()=>!!await hit('phone:0:section-display'),'return without opening drawer');
  await tap('phone:0:section-index');
  await until(async()=>!!await hit('phone:0:config-btn-reindex'),'index settings');
  await page.evaluate(()=>window.rhfilesHandleBack());
  await until(async()=>!!await hit('phone:0:tile-storage-0'),'return from settings');
  await tap('phone:0:tile-storage-0');
  await until(async()=>(await state()).layout[0].count===1002,'open storage');
  assert.deepEqual(await page.evaluate(()=>window.fixtureTextIcon),['txt',''],'generic icons must not cover the TXT label');
  await capture('folder');
  await checkNavigation('path navigation');
  await tap('rowmenu:0:2');
  await until(async()=>!!(await hit('choice:0')),'item menu');
  await capture('choices');
  await page.evaluate(()=>window.rhfilesHandleBack());
  await until(async()=>!(await hit('choice:0')),'dismiss menu');
  const point=await hit('file:0:2');
  const {x,y}={x:point.x+point.w*.3,y:point.y+point.h*.45};
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
  await page.waitForTimeout(660);
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await until(async()=>(await state()).layout[0].selected===1,'long press');
  await checkNavigation('selection navigation');
  await tap('file:0:3');
  await until(async()=>(await state()).layout[0].selected===2,'multiple selection');
  await tap('phone:0:sel-close');
  await until(async()=>(await state()).layout[0].selected===0,'clear selection');
  const offset=async()=>(await state()).scrolls.find(v=>v.id==='files:0').offset;
  const reset=async()=>{
    await page.evaluate(()=>RHWorkspace.scroll('files:0',0));
    await until(async()=>await offset()===0,'reset list');
  };
  async function swipe(duration,hold=0){
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:140,y:610}]});
    for(let i=1;i<=6;i++){
      await page.waitForTimeout(duration/6);
      await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:140,y:610-i*46}]});
    }
    if(hold)await page.waitForTimeout(hold);
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await page.waitForTimeout(390);
    return await offset();
  }
  const held=await swipe(140,190);
  assert.ok(Math.abs(held-276)<5,'hold stops at the release point '+held);
  await reset();
  const slow=await swipe(610);
  assert.ok(slow>=272&&slow<480,'slow release '+slow);
  await reset();
  const fast=await swipe(85);
  assert.ok(fast>slow+90&&fast<1800,'fast release '+fast+' vs slow '+slow);
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:140,y:610}]});
  await page.waitForTimeout(85);
  const stopped=await offset();
  await page.waitForTimeout(155);
  assert.equal(await offset(),stopped,'touch stops motion immediately');
  await cdp.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});
  checks.push('held '+held+' slow '+slow+' fast '+fast+' touch stops fling');
  await reset();
  const view=await state();
  const files=view.scrolls.find(s=>s.id==='files:0');
  assert.ok(files.thumb&&files.end<50&&files.max>20000);
  const sx=files.thumb.x+files.thumb.w*.5,sy=files.thumb.y+8;
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:sx,y:sy}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:sx,y:files.rect.y+files.rect.h-2}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await until(async()=>!!(await hit('file:0:1001')),'drag to end');
  await tap('phone:0:btn-home');
  await until(async()=>!!(await hit('phone:0:tile-downloads')),'navigate home');
  await tap('phone:0:tile-downloads');
  await until(async()=>(await state()).layout[0].count===0&&!(await state()).layout[0].home,'empty downloads');
  assert.equal((await state()).scrolls.find(s=>s.id==='files:0').thumb,null);
  await page.evaluate(()=>window.rhfilesHandleBack());
  await until(async()=>(await state()).layout[0].home,'single back from Downloads');
  await page.evaluate(()=>window.RHFilesWorkbench.openLayout(document.querySelector('#workbench iframe').contentWindow));
  await until(async()=>!!await hit('choice:2'),'split menu');
  await tap('choice:2');
  await until(async()=>(await state()).layout.length===2,'two panes');
  await tap('phone:0:tile-storage-0');await tap('phone:1:tile-storage-0');
  await until(async()=>(await state()).layout.every(p=>p.count===1002),'two storage panes');
  await capture('two');
  await checkNavigation('split navigation');
  const views=(await state()).scrolls.filter(v=>v.id.startsWith('files:'));
  const touches=views.map(({rect},id)=>({id,x:rect.x+rect.w*.5,y:rect.y+rect.h*.75}));
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:touches});
  for(let i=1;i<7;i++)await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:touches.map(t=>({...t,y:t.y-18*i}))});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await until(async()=>(await state()).scrolls.filter(v=>v.id.startsWith('files:')&&v.offset>0).length===2,'independent concurrent scrolling');
  await page.evaluate(()=>localStorage.setItem('rhfiles.workspace.first-frame','interrupted-session'));
  await page.reload();
  await until(async()=>(await state())?.reason==='startup-recovery','interrupted start enters compatibility mode');
  assert.equal((await state()).active,false);
  await page.evaluate(()=>window.RHWorkspace.setMode('native'));
  await until(async()=>(await state())?.active,'explicit recovery');
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({pass:true,checks}));
}catch(error){
  console.error(error.message,JSON.stringify(errors.slice(0,4)));
  if(page)console.error(JSON.stringify(await page.evaluate(async()=>({state:window.RHWorkspace?.state(),hits:(await window.RHWorkspace?.inspect())?.slice(0,34).map(h=>h.id),surface:document.querySelector('iframe')?.contentDocument?.body?.innerText?.slice(0,100)}))));
  process.exitCode=1;
}finally{
  await fixture.close();
  await runtime.close();
}
