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
    entries.splice(4,3,{...file('测试-1-bad.png'),kind:'image'},{...file('测试-1-sample.zip'),kind:'archive'},{...file('测试-1-good.png'),kind:'image'});
    entries[7]=file('测试-1-test.pdf');
    // A one-page vector fixture for the real PDF worker, with no live files.
    const stream='0 0.5 0.5 rg 10 10 180 180 re f\n';
    const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
      '<< /Type /Page /Parent 2 0 R /Resources << >> /MediaBox [0 0 200 200] /Contents 4 0 R >>',
      '<< /Length '+stream.length+' >>\nstream\n'+stream+'endstream'];
    let pdf='%PDF-1.4\n',xref='xref\n0 5\n0000000000 65535 f \n';
    for(const [i,obj] of objects.entries()){
      xref+=String(pdf.length).padStart(10,'0')+' 00000 n \n';
      pdf+=(i+1)+' 0 obj\n'+obj+'\nendobj\n';
    }
    pdf+=xref+'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n'+pdf.length+'\n%%EOF\n';
    const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+XfJytAAAAABJRU5ErkJggg==';
    window.__TAURI_INTERNALS__={convertFileSrc:()=> 'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="2048" height="1280"><rect width="100%" height="100%" fill="teal"/><circle cx="500" cy="450" r="250" fill="coral"/></svg>'),invoke:async(cmd,args={})=>{
      if(cmd==='workspace_frame'){
        if(args.frame.model)window.fixtureTasks=args.frame.model.tools||[];
        if(args.frame.model?.notice)(window.fixtureNotices??=[]).push(args.frame.model.notice);
        const text=args.frame.pages.flatMap(p=>p.items).find(row=>row.name==='测试-0.txt');
        if(text)window.fixtureTextIcon=[text.icon,text.thumb];
        const rows=window.fixtureIcons??={};
        for(const item of args.frame.pages.flatMap(p=>p.items)){
          if(['Download','测试-1-sample.zip','测试-1-bad.png','测试-1-good.png','测试-1-test.pdf'].includes(item.name)&&rows[item.name]?.thumb!==item.thumb)rows[item.name]=item;
        }
        if(args.frame.model?.presentation)window.fixtureGallery=args.frame.model.presentation.draw;
        for(const op of args.frame.model?.presentation?.draw||[]){
          const key=op.Photo?.[1];
          if(!key?.endsWith(':raster'))continue;
          const tickets=window.fixtureRasters??={};
          tickets[key]??=args.frame.images.some(image=>image.key===key&&image.data.startsWith('data:image/png;base64,'));
        }
        for(const image of args.frame.images){
          if(image.key.startsWith('photo:')&&image.data)(window.fixtureUploads??=new Set()).add(image.key);
          for(const item of Object.values(rows))if(item.thumb===image.key)item.result=image.data;
        }
      }
      if(cmd.startsWith('workspace_'))return window.workspaceTestInvoke(cmd,args);
      switch(cmd){
        case 'get_permission_status':return {manageExternalStorage:true,sharedStorageReadable:true,sharedStorageWritable:true};
        case 'nearby_status':return {running:false,peers:[],transfers:[]};
        case 'get_storage_roots':return [{label:'内部存储',path:root,totalBytes:128*2**30,freeBytes:64*2**30}];
        case 'app_info':return {version:'0.1.0-test',platform:'android'};
        case 'index_start':window.fixtureIndexStarted=true;return null;
        case 'index_status':return {entryCount:entries.length+(window.fixtureIndexStarted?1:0),lastFinishedMs:Date.now(),indexing:false};
        case 'list_dir':return {path:args.path,parent:args.path===root?null:root,entries:args.path===root?entries:[]};
        case 'read_thumbnail':return args.path.endsWith('/测试-1-good.png')?png:null;
        case 'get_logs':return {entries:[]};
        case 'plugin_catalog':return [];
        case 'component_status':return {plugins:[{id:'workspace-bridge',scope:'components',state:'active',origin:'update'}]};
        default:return null;
      }
    }};
    window.RHFilesNative={postMessage(value){
      const {command,id,args}=JSON.parse(value);
      if(command==='shares'&&window.incoming){
        const result=window.incoming;
        queueMicrotask(()=>this.onmessage({data:JSON.stringify({id,result})}));
        return;
      }
      if(command==='view.image'){
        (window.imageReads??=[]).push(args.id);
        const send=()=>this.onmessage({data:JSON.stringify({id,result:{dataUrl:png,name:'收到的照片-'+args.id+'.png'}})});
        if(args.id===101)window.resolveSlowImage=send;else queueMicrotask(send);
        return;
      }
      if(command==='shares.clear'&&args.id!=null){
        (window.cleared??=[]).push(args.id);
        if(window.incoming?.id===args.id)window.incoming=null;
      }
      if(command.startsWith('pdf.')){
        const result=command==='pdf.open'?{length:pdf.length,id:'fixture'}:command==='pdf.read'?
          {offset:args.offset,data:btoa(pdf.slice(args.offset,args.offset+args.length))}:null;
        if(command==='pdf.close'&&args.id==='fixture')window.fixturePdfCloses=(window.fixturePdfCloses||0)+1;
        queueMicrotask(()=>this.onmessage({data:JSON.stringify({id,result})}));
        return;
      }
      const result=({'media.image':{dataUrl:png},'delete.policy':{recycle:false,message:'操作后无法恢复，请核对路径和文件名。'},capabilities:{dualPane:true,version:2,nativeBack:true,configBackup:true,configSync:true,storageAnalysis:true,nearby:true},'sync.status':{state:'idle',config:{}},permission:true,'groups.state':{groups:[],defaultDeviceName:'Test'},'window.layout':{},'fileServer.requested':false,
        apps:[{name:'示例应用',package:'test.invalid.demo',version:'1.0',apkBytes:1024},{name:'音乐',package:'test.invalid.music',version:'2.0',apkBytes:2048}],'app.icon':'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAALklEQVR4AYXBMQEAIAzEwPCyUIAqdGCtA1pg7Za7sdd9NGcWXRBBBBFEEEEE8QFTBARd95yHpQAAAABJRU5ErkJggg==',
        'lan.start':'fixture-session','lan.state':{devices:[],warnings:[],running:false},
        connections:[{name:'Demo NAS',type:'smb',id:'demo',path:'remote://demo/',needsPassword:true}],
        'fileServer.state':{running:false,shares:[]},'ftp.status':{running:true,root:'/storage/emulated/0/Download',urls:['ftp://example.invalid/'],username:'demo',password:'private-fixture-password',readOnly:true},
        'analysis.latest':{id:'scan',state:'canceled',percent:67,processed:3,total:5,updated:3000,started:1000},
        'trash.list':[{id:'one',name:'fixture.jpg',kind:'image',original:'/Download/fixture.jpg',size:512,at:1700000000000}],
        shares:[],'connection.retired':[],roots:[{label:'内部存储',path:root,totalBytes:128*2**30,freeBytes:64*2**30}],jobs:window.fixtureJobs||[]})[command]??null;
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
  const filePane=page.frameLocator('#workbench iframe').first();
  await filePane.locator('.index-update').evaluate(button=>button.click());
  await until(async()=>await filePane.locator('.index-update').isDisabled(),'index started');
  await tap('phone:0:btn-menu');
  await until(async()=>!!await hit('phone:0:nav-settings'),'tap drawer');
  await until(async()=>!await filePane.locator('.index-update').isDisabled(),'index completed while drawer open');
  assert.ok(await hit('phone:0:nav-settings'));
  assert.match(await filePane.locator('.index-caption').textContent(),/1,?003 个已索引项目/);
  assert.deepEqual(await page.evaluate(()=>window.fixtureNotices||[]),[]);
  assert.ok(!await filePane.locator('#toast').isVisible());
  checks.push('index completion leaves drawer unobstructed');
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
  const cdp=await page.context().newCDPSession(page);
  const child=page.frameLocator('#workbench iframe').first();
  // Exercise an actual touch stream with a slight diagonal, then use
  // timestamped samples for cases that depend on the release speed.
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:104,y:413}]});
  for(const [x,y] of [[108,415],[132,427],[168,445],[179,457]])
    await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await page.waitForTimeout(420);
  assert.ok(await hit('phone:0:nav-settings'));
  await page.evaluate(()=>window.rhfilesHandleBack());
  await until(async()=>!(await state()).panels.includes('drawer'),'diagonal swipe and back');
  async function homeGesture(points,end='pointerup') {
    await page.evaluate(({points,end})=>{
      const surface=document.getElementById('rh-workspace-input');
      const start=performance.now()-points.at(-1)[2];
      for(const [i,[x,y,t]] of points.entries()){
        const type=i===0?'pointerdown':i===points.length-1?end:'pointermove';
        const event=new PointerEvent(type,{pointerType:'touch',pointerId:81,clientX:x,clientY:y,bubbles:true,cancelable:true});
        Object.defineProperty(event,'timeStamp',{value:start+t});
        surface.dispatchEvent(event);
      }
    },{points,end});
    await page.waitForTimeout(420);
    return (await state()).panels.includes('drawer');
  }
  assert.ok(await homeGesture([[120,400,0],[172,400,36],[198,400,52]]),'last horizontal movement');
  assert.ok(!await homeGesture([[190,400,0],[175,400,25],[152,400,42]]),'quick close');
  assert.ok(await homeGesture([[120,400,0],[144,402,36]]),'short flick without intermediate updates');
  assert.ok(!await homeGesture([[200,401,0],[149,402,400],[136,402,550]]),'slow close');
  assert.ok(!await homeGesture([[120,400,0],[198,400,90],[128,400,180],[128,400,220]]),'intentional return');
  assert.ok(!await homeGesture([[120,400,0],[124,355,80],[128,301,150]]),'vertical');
  assert.ok(!await homeGesture([[65,400,0],[285,400,175],[299,400,220]],'pointercancel'),'interrupted swipe');
  assert.ok(!await homeGesture([[120,400,0],[135,401,20],[135,401,90]]),'short movement');
  assert.ok(await homeGesture([[120,400,0],[182,400,170],[178,400,175]]),'minor reversal on release');
  assert.ok(!await homeGesture([[196,400,0],[152,400,61]]),'close after interrupted swipe');
  assert.ok(await homeGesture([[86,400,0],[125,400,320],[150,400,550]]),'one fifth slow drag');
  checks.push('drawer direction, final input and speed');
  await page.evaluate(()=>window.rhfilesHandleBack());
  await until(async()=>!(await state()).panels.includes('drawer'),'back closes after swipe');
  await tap('phone:0:tile-settings');
  await until(async()=>(await state()).panels.includes('mobile-settings')&&await child.locator('#btn-workspace').isVisible(),'settings form');
  assert.equal((await state()).mode,'native');
  const settingsSwipe=async(start,end)=>{
    const nav=await child.locator('.settings-nav').boundingBox();
    const y=nav.y+nav.height/2;
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:start,y}]});
    for(let n=1;n<=8;n++)await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:start+(end-start)*n/8,y}]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    // Wait for the compositor's actual fling to settle before reversing.
    await child.locator('.settings-nav').evaluate(el=>new Promise((resolve,reject)=>{
      let at=el.scrollLeft,still=0;
      const start=performance.now();
      function tick(){
        still=el.scrollLeft===at?still+1:0;
        at=el.scrollLeft;
        if(performance.now()-start>250&&still>4)return resolve();
        if(performance.now()-start>3000)return reject(Error('settings scroll did not settle'));
        requestAnimationFrame(tick);
      }
      tick();
    }));
    assert.ok(!await child.locator('#drawer').isVisible());
    return child.locator('.settings-nav').evaluate(el=>el.scrollLeft);
  };
  await capture('settings-initial');
  const shifted=await settingsSwipe(350,46);
  assert.ok(shifted>200);
  const reversed=await settingsSwipe(46,350);
  // The strip has 361px of travel. One 304px drag without inertia is
  // shorter than that, particularly on a loaded emulator.
  assert.ok(shifted-reversed>200,'right drag must travel back across the tabs');
  if(reversed>=10)await settingsSwipe(46,350);
  assert.ok(await child.locator('.settings-nav').evaluate(el=>el.scrollLeft<10));
  checks.push('swipe settings strip both ways');
  let previous;
  const sections=await child.locator('.settings-nav button:visible').evaluateAll(nodes=>nodes.map(el=>el.dataset.settingsSection));
  assert.ok(['display','index','storage','updates','sync','backup','about','plugins'].every(id=>sections.includes(id)));
  for(const key of [...sections,'display']){
    const tab=child.locator('[data-settings-section="'+key+'"]');
    await tab.tap();
    await until(async()=>await child.locator('[data-settings-panel="'+key+'"]').isVisible(),'settings '+key);
    if(key==='plugins')await until(async()=>await child.locator('#plugin-status li[data-plugin="workspace-bridge"]').isVisible(),'plugin status rows');
    const metrics=await tab.evaluate(el=>{
      const t=getComputedStyle(el),n=el.parentElement.getBoundingClientRect(),r=el.getBoundingClientRect();
      const content=document.querySelector('[data-settings-panel]:not([hidden])');
      return [t.fontFamily,t.fontSize,t.fontWeight,t.lineHeight,n.height,n.y,r.height,getComputedStyle(content).fontSize];
    });
    if(previous)assert.deepEqual(metrics,previous,'settings metrics '+key);
    assert.equal(metrics[1],'13px');assert.equal(metrics.at(-1),'15px');
    previous=metrics;
    await page.waitForTimeout(100);
    await capture('settings-'+key);
    assert.ok((await state()).active&&(await state()).panels.includes('mobile-settings'));
    assert.equal((await state()).mode,'native');
  }
  checks.push('stable tab and content typography across '+sections.length+' settings sections');
  await child.locator('[data-settings-section="index"]').tap();
  await until(async()=>await child.locator('#btn-reindex').isVisible(),'index settings');
  await page.evaluate(()=>window.rhfilesHandleBack());
  await until(async()=>!!await hit('phone:0:tile-storage-0'),'return from settings');
  await child.locator('#app').evaluate(el=>el.ownerDocument.defaultView.RHFilesAPI.invoke('navigation.tool',{tool:'apps'}));
  await until(async()=>(await state()).panels.includes('mobile-apps')&&await child.locator('.application-icon img').count()===2,'application grid draws both icons');
  const query=child.locator('#tool-extra input[type=search]');
  await query.fill('示例');
  await until(async()=>await child.locator('.application-row').count()===1&&await query.inputValue()==='示例'&&await page.evaluate(()=>
    fixtureGallery.some(d=>d.Photo&&!d.Photo[1].startsWith('photo:editor:'))&&
    fixtureGallery.some(d=>d.Photo?.[1].startsWith('photo:editor:')&&fixtureUploads.has(d.Photo[1]))&&
    !fixtureGallery.some(d=>d.Text?.[3]?.includes('音乐'))),'app search shows both the live query and matching icon');
  await capture('apps');
  await query.fill('');await query.blur();
  await page.evaluate(()=>window.rhfilesHandleBack());
  await until(async()=>!!await hit('phone:0:tile-storage-0'),'return from applications');
  for(const [tool,expected] of [['trash','fixture.jpg'],['remote','Demo NAS'],['providers','系统存储与网盘'],['usage','空间分析'],['server','文件服务未启动'],['nearby','开启附近互传']]){
    await child.locator('#app').evaluate((el,tool)=>el.ownerDocument.defaultView.RHFilesAPI.invoke('navigation.tool',{tool}),tool);
    const drawn=label=>page.evaluate(({tool,label})=>RHWorkspace.state().panels.includes('mobile-'+tool)&&
      fixtureGallery.some(d=>d.Text?.[3]?.includes(label)),{tool,label});
    await until(()=>drawn(expected),'native '+tool+' surface');
    if(tool==='server'){
      await child.locator('#ftp-status input').scrollIntoViewIfNeeded();
      await until(()=>drawn('复制 FTP 密码'),'FTP access panel and copy action');
      assert.ok(await page.evaluate(()=>!JSON.stringify(fixtureGallery).includes('private-fixture-password')),'FTP password is excluded from native draw commands');
    }
    if(tool==='usage')await until(()=>drawn('仅包含'),'partial storage analysis status');
    if(tool==='trash'){
      await child.locator('.trash-file').first().tap();
      await until(()=>drawn('已选 1 项'),'selected item in native trash');
      await capture('trash-selected');
      await page.evaluate(()=>window.rhfilesHandleBack());
      await until(()=>drawn('选择需要恢复的文件'),'back first clears selection');
    }
    if(tool==='remote'){
      await until(()=>drawn('待补填'),'imported credential reminder');
      await until(()=>drawn('未发现主机'),'empty discovery result');
      await child.locator('.network-more').first().tap();
      await until(()=>drawn('编辑连接'),'connection menu actions on native surface');
      await capture('remote-menu');
      await page.evaluate(()=>window.rhfilesHandleBack());
      await until(async()=>!await child.locator('#sheet').isVisible(),'dismiss connection actions');
    }
    await capture(tool);
    await page.evaluate(()=>window.rhfilesHandleBack());
    await until(async()=>!!await hit('phone:0:tile-storage-0'),'return from '+tool);
  }
  await tap('phone:0:tile-storage-0');
  await until(async()=>(await state()).layout[0].count===1002,'open storage');
  assert.deepEqual(await page.evaluate(()=>window.fixtureTextIcon),['txt',''],'generic icons must not cover the TXT label');
  await until(()=>page.evaluate(()=>['Download','测试-1-bad.png','测试-1-good.png'].every(k=>typeof window.fixtureIcons[k]?.result==='string')),'thumbnail completion');
  const icons=await page.evaluate(()=>window.fixtureIcons);
  assert.equal(icons['测试-1-sample.zip'].thumb,'');
  assert.equal(icons['测试-1-sample.zip'].icon,'archive');
  assert.equal(icons.Download.result,'','a folder without a cover keeps its first icon');
  assert.equal(icons['测试-1-bad.png'].result,'','decode failure never uploads a replacement glyph');
  assert.match(icons['测试-1-good.png'].result,/^data:image\/png/);
  checks.push('stable native icons, successful thumbnails only');
  await capture('folder');
  await checkNavigation('path navigation');
  const nativeForm=label=>page.evaluate(label=>RHWorkspace.state().panels.includes('mobile-form')&&fixtureGallery.some(d=>d.Text?.[3]===label),label);
  await child.locator('body').evaluate(el=>{const w=el.ownerDocument.defaultView;w.promptResult=ui.prompt('重命名','示例.png','保存');});
  const filename=child.locator('#sheet-panel .sheet-form input');
  await filename.fill('新图片.png');
  const editKey=()=>page.evaluate(()=>{
    const key=window.fixtureGallery.find(d=>d.Photo?.[1].startsWith('photo:editor:'))?.Photo[1];
    return RHWorkspace.state().panels.includes('mobile-form')&&window.fixtureUploads?.has(key)?key:null;
  });
  await until(editKey,'native rename editor receives one line texture');
  assert.equal(await filename.inputValue(),'新图片.png');
  const endKey=await editKey();
  await filename.evaluate(e=>e.setSelectionRange(1,1));
  await until(async()=>{const key=await editKey();return key&&key!==endKey;},'moving the caret replaces the complete edit line');
  assert.equal(await filename.evaluate(e=>e.selectionStart),1);
  await capture('rename-entry');
  await child.locator('#sheet-panel .sheet-form button').filter({hasText:'取消'}).tap();
  assert.equal(await child.locator('body').evaluate(el=>el.ownerDocument.defaultView.promptResult),null);
  await until(async()=>!(await state()).panels.includes('mobile-form'),'dismissing editor returns to native folder');
  await child.locator('body').evaluate(el=>{
    return androidFeatures.form('连接',[{name:'password',type:'password',label:'密码',value:'test-secret-form'}],()=>{}).then(()=>true);
  });
  await until(()=>nativeForm('连接'),'native credentials form');
  assert.ok(await page.evaluate(()=>!JSON.stringify(fixtureGallery).includes('test-secret-form')&&fixtureGallery.some(d=>d.Text?.[3]?.includes('•••'))));
  await child.locator('body').evaluate(()=>ui.closeSheet());
  await until(async()=>!(await state()).panels.includes('mobile-form'),'dismissing credentials restores folder');
  await child.locator('#task-bar').evaluate(el=>{el.hidden=false;el.querySelector('#task-label').textContent='正在重命名';});
  await until(()=>page.evaluate(()=>RHWorkspace.state().panels.includes('mobile-operation')&&fixtureGallery.some(d=>d.Text?.[3]==='正在重命名')),'short operation draws over the native folder');
  await child.locator('#task-bar').evaluate(el=>{el.hidden=true;el.querySelector('#task-label').textContent='';});
  await until(async()=>!(await state()).panels.includes('mobile-operation'),'short operation restores the list');
  const galleryState=()=>child.locator('body').evaluate(()=>RHFilesAPI.invoke('gallery.state'));
  const galleryLoaded=()=>page.evaluate(()=>{
    const photos=window.fixtureGallery?.filter(p=>p.Photo?.[4]>0);
    return RHWorkspace.state().panels.includes('image-gallery')&&photos?.length&&photos.every(p=>window.fixtureUploads?.has(p.Photo[1]));
  });
  const galleryTap=label=>child.locator('#sheet-panel [aria-label="'+label+'"]').first().tap({timeout:3500});
  await child.locator('body').evaluate(()=>{
    const images=[1,2,3].map(i=>({kind:'image',name:'local'+i+'.jpg',path:'/storage/emulated/0/local'+i+'.jpg',size:100+i}));
    return androidFeatures.media(images[1],images);
  });
  await until(()=>page.evaluate(()=>[...(window.fixtureUploads||[])].filter(k=>k.endsWith(':fit')).length>=3),'both offscreen local neighbors reach native before the swipe');
  const warm=await page.evaluate(()=>[...fixtureUploads].filter(k=>k.endsWith(':fit')));
  await until(()=>page.evaluate(()=>new Set(fixtureGallery.filter(d=>d.Photo?.[4]===0&&d.Photo[1].endsWith(':fit')).map(d=>d.Photo[1])).size===2),
    'the two warm pages survive native texture cache pressure');
  const fitButton=child.locator('.viewer-toolbar button[aria-label="适应"]');
  await fitButton.dispatchEvent('pointerdown',{pointerType:'touch',pointerId:88});
  assert.ok(await fitButton.evaluate(el=>el.classList.contains('gallery-touch')));
  await fitButton.dispatchEvent('pointercancel',{pointerType:'touch',pointerId:88});
  assert.ok(!await fitButton.evaluate(el=>el.classList.contains('gallery-touch')));
  await galleryTap('放大');
  await until(async()=> (await galleryState()).zoom>1,'zoom touch delivered');
  await page.waitForTimeout(180);
  assert.ok(await child.locator('.viewer-toolbar button[aria-label="放大"]').evaluate(el=>
    !el.classList.contains('gallery-touch')&&getComputedStyle(el).backgroundColor==='rgba(0, 0, 0, 0)'));
  await galleryTap('适应');
  await until(async()=> (await galleryState()).zoom===1,'fit restores zoom without retaining a pressed button');
  assert.ok(await child.locator('.gallery-mode-switch [aria-pressed=true]').count());
  await galleryTap('下一张');
  await until(()=>page.evaluate(keys=>fixtureGallery.some(d=>d.Text?.[3]==='local3.jpg')&&fixtureGallery.some(d=>d.Photo?.[4]>0&&keys.includes(d.Photo[1])),warm),'settled local page retains a preuploaded full backing');
  await child.locator('body').evaluate(()=>ui.closeSheet());
  await until(async()=>!(await state()).panels.includes('image-gallery'),'local photo restores folder');
  // A covered WebView may not run canvas encoder callbacks at all. A local
  // transparent page still needs a resident poster, then a full tile set.
  await page.evaluate(()=>{
    window.originalEncode=HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob=()=>{};
  });
  try{
    await child.locator('body').evaluate(()=>{
      const images=[1,2,3].map(i=>({kind:'image',name:'alpha'+i+'.png',path:'/storage/emulated/0/alpha'+i+'.png',size:100+i}));
      return androidFeatures.media(images[1],images);
    });
    const ready=()=>child.locator('.gallery-track .gallery-page img').evaluateAll(nodes=>
      nodes.length===3&&nodes.every(i=>i.rhPageReady));
    const sharp=name=>page.evaluate(name=>{
      const images=fixtureGallery.filter(d=>d.Photo?.[4]>0);
      return fixtureGallery.some(d=>d.Text?.[3]===name)&&images.length>1&&
        images.every(d=>fixtureUploads.has(d.Photo[1])&&!d.Photo[1].endsWith(':fit'))&&
        fixtureGallery.filter(d=>d.Photo?.[4]===0&&d.Photo[1].endsWith(':fit')).length===3;
    },name);
    await until(ready,'transparent local neighbors upload without toBlob callbacks');
    await until(()=>sharp('alpha2.png'),'transparent poster is replaced by a complete set of tiles');
    await galleryTap('下一张');
    await until(()=>sharp('alpha3.png'),'next alpha page settles without blending the poster twice');
    await galleryTap('上一张');
    await until(()=>sharp('alpha2.png'),'reverse alpha swipe restores full resolution');
    await child.locator('body').evaluate(()=>ui.closeSheet());
    await until(async()=>!(await state()).panels.includes('image-gallery'),'transparent gallery closes');
  }finally{
    await page.evaluate(()=>{HTMLCanvasElement.prototype.toBlob=window.originalEncode;delete window.originalEncode;});
  }
  await child.locator('body').evaluate(()=>{
    const image={kind:'image',name:'sample.png',path:'remote://demo/sample.png',size:70};
    return androidFeatures.media(image,[image]);
  });
  await until(galleryLoaded,'native remote photo');
  assert.deepEqual(await page.evaluate(()=>Object.values(window.fixtureRasters||{})),[true]);
  checks.push('small remote bitmap accompanies its first native draw');
  await child.locator('body').evaluate(()=>ui.closeSheet());
  await until(async()=>!(await state()).panels.includes('image-gallery'),'remote photo restores folder');
  // External read-only grants use the same production native gallery as
  // ordinary and remote entries. Delay the first provider across a new intent.
  const deliver=(id,view=true)=>page.evaluate(({id,view})=>{
    window.incoming={id,view,paths:view?[]:['content://fixture/ordinary-share']};
    window.dispatchEvent(new Event('rhfiles-incoming'));
  },{id,view});

  await deliver(101);
  await until(()=>page.evaluate(()=>typeof window.resolveSlowImage==='function'),'temporary preview starts reading');
  // On resume a WebView can keep the native texture visible yet stop
  // delivering the next rAF until the user touches it. No input or inspect()
  // should be necessary to replace the loading screen.
  await until(()=>page.evaluate(()=>RHWorkspace.state().panels.includes('image-gallery')&&fixtureGallery.some(d=>d.Text?.[3]==='正在读取图片…')),'initial external loading frame');
  await page.evaluate(()=>{
    const original=window.requestAnimationFrame;
    window.missedFrames=0;
    window.requestAnimationFrame=function(callback){
      if(callback.name!=='flush')return original.call(window,callback);
      window.missedFrames++;
      const id=original.call(window,callback);
      cancelAnimationFrame(id);
      return id;
    };
    window.restoreFrames=()=>{window.requestAnimationFrame=original;};
  });
  try{
    await deliver(102);
    await until(async()=>(await galleryState()).name==='收到的照片-102.png'&&await galleryLoaded(),'incoming image is uploaded to native gallery');
    assert.ok(await page.evaluate(()=>window.missedFrames>0),'missing animation frame exercised');
  }finally{
    // The failure reporter itself inspects a native frame.
    await page.evaluate(()=>{window.restoreFrames();window.RHWorkspace.invalidate();});
  }
  await page.evaluate(()=>window.resolveSlowImage());
  await until(()=>page.evaluate(()=>window.cleared?.includes(101)&&window.incoming?.id===102),'old image release cannot erase new intent');
  assert.equal((await galleryState()).path,'received:102');
  assert.equal(await child.locator('#sheet-panel [aria-label="分享图片"],#sheet-panel [aria-label="图片更多选项"]').count(),0);
  assert.equal(await child.locator('body').evaluate(async()=>{
    try{await RHFilesAPI.invoke('gallery.delete');return false;}catch(e){return String(e.message||e).includes('仅供查看');}
  }),true,'read-only grant cannot delete through automation');
  await child.locator('body').evaluate(()=>RHFilesAPI.invoke('gallery.mode.set',{mode:'continuous'}));
  await until(async()=>(await galleryState()).mode==='continuous'&&await galleryLoaded(),'continuous view keeps the temporary picture');
  await child.locator('body').evaluate(()=>RHFilesAPI.invoke('gallery.mode.set',{mode:'paged'}));
  await until(async()=>(await galleryState()).mode==='paged'&&await galleryLoaded(),'return to paged view preserves the image');
  assert.deepEqual(await page.evaluate(()=>window.imageReads),[101,102]);
  await capture('android-incoming-image');
  await deliver(103,false);
  await until(async()=>await child.locator('#sheet-panel .sheet-title').textContent({timeout:1500}).then(x=>x?.includes('分享文件')).catch(()=>false),'ACTION_SEND restores the copy prompt');
  await until(()=>page.evaluate(()=>window.cleared?.includes(102)&&window.incoming?.id===103),'viewer dismissal releases only its own image');
  await child.locator('body').evaluate(()=>ui.closeSheet());
  await until(()=>page.evaluate(()=>window.cleared?.includes(103)&&!window.incoming),'share cancellation clears the pending delivery');
  const pictureId=await page.evaluate(()=> 'file:0:'+window.fixtureIcons['测试-1-good.png'].index);
  await child.locator('body').evaluate(el=>el.ownerDocument.defaultView.androidTextPreview.open({name:'fixture.json',path:'rhfiles-device://fixture/docs/fixture.json'},{
    readTextPreview:async()=>({encoding:'UTF-8',text:JSON.stringify({probe:'VisibleHead',items:Array.from({length:625},(_,i)=>'Sample-'+i)},null,2)}),
    cancelTextPreview:async()=>{}
  }));
  const hasText=label=>page.evaluate(label=>RHWorkspace.state().panels.includes('text-preview')&&fixtureGallery.some(p=>p.Text?.[3]?.includes(label)),label);
  await until(()=>hasText('VisibleHead'),'formatted remote JSON source');
  await child.locator('[data-preview-action=tree]').tap();
  await until(async()=>await hasText('probe')&&await child.locator('.json-tree-view').count(),'show JSON tree');
  await capture('android-json-tree');
  await child.locator('[data-preview-action=source]').tap();
  await until(()=>hasText('1 / 2'),'JSON source page indicator');
  await child.locator('[data-preview-action=nextPart]').tap();
  await until(()=>hasText('2 / 2'),'source next segment');
  await child.locator('pre.text-preview-source').evaluate(el=>{
    for(let p=el;p&&p.id!=='sheet';p=p.parentElement)p.scrollTop=p.scrollHeight;
  });
  await until(()=>hasText('Sample-624'),'source near bottom after 625 lines');
  assert.ok(await page.evaluate(()=>{
    const text=fixtureGallery.filter(p=>p.Text).map(p=>p.Text[3]);
    return text.indexOf('上一段')>text.findIndex(t=>t.includes('Sample-624'));
  }),'sticky paging bar paints above source lines');
  await capture('android-text-bottom');
  await child.locator('[data-preview-action=close]').tap();
  await until(async()=>!!await hit(pictureId),'text preview restores folder');
  const pdfId='file:0:'+icons['测试-1-test.pdf'].index;
  await tap(pdfId);
  await until(()=>page.evaluate(()=>RHWorkspace.state().panels.includes('pdf-reader')&&fixtureGallery.some(d=>d.Photo&&fixtureUploads?.has(d.Photo[1]))),'PDF worker page from native list');
  await capture('android-pdf');
  await child.locator('.pdf-header button').first().tap();
  await until(async()=>await page.evaluate(()=>window.fixturePdfCloses===1)&&!!await hit(pictureId),'close PDF releases session and restores folder');
  await tap(pictureId);
  await until(galleryLoaded,'paged gallery textures');
  await capture('android-image');
  await galleryTap('图片更多选项');
  await until(()=>page.evaluate(()=>fixtureGallery.some(p=>p.Text?.[3]==='删除')),'gallery menu is drawn above the image');
  await capture('android-image-menu');
  await child.locator('[data-media-action="delete"]').tap({timeout:3000});
  await until(()=>page.evaluate(()=>fixtureGallery.some(p=>p.Text?.[3]==='永久删除')),'permanent delete confirmation');
  const message=await page.evaluate(()=>fixtureGallery.filter(p=>p.Text).map(p=>p.Text[3]));
  assert(message.includes('操作后无法恢复，请核对路径和文件名。'),'the safety message must not be flattened into the filename');
  await capture('android-confirm');
  const cancelDelete=child.locator('[data-media-action="cancel-delete"]');
  assert.equal(await cancelDelete.evaluate(el=>getComputedStyle(el).userSelect),'none');
  await cancelDelete.tap({timeout:3000});
  await until(galleryLoaded,'cancel delete preserves current gallery');
  await child.locator('body').evaluate(el=>el.ownerDocument.defaultView.RHFilesAPI.invoke('gallery.mode.set',{mode:'continuous'}));
  await until(galleryLoaded,'continuous gallery textures');
  await capture('android-strip');
  await galleryTap('旋转');
  await until(()=>page.evaluate(()=>fixtureGallery.some(p=>p.Photo?.[2]===1)),'rotated strip textures');
  await child.locator('body').evaluate(el=>el.ownerDocument.defaultView.RHFilesAPI.invoke('gallery.mode.set',{mode:'paged'}));
  await page.evaluate(()=>window.rhfilesHandleBack());
  await until(async()=>!!await hit(pictureId),'return from gallery to selection and hit regions');
  const phoneAction=(name,args={})=>child.locator('body').evaluate((el,p)=>el.ownerDocument.defaultView.RHFilesAPI.invoke(p.name,p.args),{name,args});
  await phoneAction('waterfall.open',{path:'/storage/emulated/0'});
  await until(()=>page.evaluate(()=>RHWorkspace.state().panels.includes('image-waterfall')&&fixtureGallery.some(p=>p.Photo&&fixtureUploads?.has(p.Photo[1]))),'waterfall uses native photos');
  await capture('android-waterfall');
  await phoneAction('waterfall.close');
  await until(async()=>!!await hit(pictureId),'return from waterfall');
  const jobs=async list=>page.evaluate(entries=>{
    window.fixtureJobs=entries;
    for(const frame of document.querySelectorAll('#workbench iframe'))
      frame.contentWindow.dispatchEvent(new frame.contentWindow.Event('rhfiles-jobs-changed'));
  },list);
  const taskId='phone:0:native-task-chip';
  const copy={id:'q1',op:'copy',state:'running',args:{destination:'/storage/emulated/0/Download'},done:2,files:5,bytes:400,total:1000,current:'示例.txt',started:1};
  const trash={id:'q2',op:'trash',state:'queued',args:{},done:0,files:12,total:0,bytes:0,current:'',started:2};
  const runningTasks=async()=>page.evaluate(()=>window.fixtureTasks||[]);
  await jobs([trash,copy]);
  await until(async()=>!!await hit(taskId),'native queue card while browsing files');
  const [task]=await runningTasks();
  assert.match(task.title,/复制.*Download/);
  assert.equal(task.aux,'排队 +1');
  assert.match(task.sub,/40%/);
  assert.equal(task.progress,.4);
  assert.ok((await state()).active);
  await capture('queue-copy');
  await tap(taskId);
  await until(async()=>await child.locator('#tool-extra .task-card').count()===2,'open tasks by tapping the native card');
  const details=child.locator('#tool-extra .task-card');
  assert.match(await details.first().innerText(),/复制.*进行中[\s\S]*40%/);
  assert.match(await details.last().innerText(),/移入回收站.*排队/);
  await until(async()=>(await state()).panels.includes('mobile-tasks'),'task list remains native');
  await capture('queue-details');
  await details.first().evaluate(el=>{el.ownerDocument.defaultView.firstTaskButton=el.querySelector('button')});
  await jobs([trash,{...copy,done:3,bytes:600}]);
  await until(async()=>await page.evaluate(()=>fixtureGallery.some(d=>d.Text&&d.Text[3].includes('60%'))),'task progress drawn at 60%');
  assert.ok(await details.first().evaluate(el=>el.ownerDocument.defaultView.firstTaskButton===el.querySelector('button')),'refresh must retain buttons');
  await details.first().locator('button').last().tap();
  await until(async()=>await page.evaluate(()=>fixtureGallery.some(d=>d.Text&&d.Text[3].includes('取消任务'))),'task cancel confirmation painted');
  await capture('task-confirm');
  await child.locator('#sheet-panel button.sheet-item').filter({hasText:/^取消$/}).tap();
  await until(async()=>!await child.locator('#sheet').isVisible(),'dismiss task confirmation');
  await page.evaluate(()=>window.rhfilesHandleBack());
  await until(async()=>!!await hit(taskId),'return to folder while copying');
  await jobs([{...trash,state:'paused',done:3},{...copy,state:'completed',done:5,bytes:1000}]);
  await until(async()=> (await runningTasks())[0]?.progress===.25,'queue advances to item-based delete progress');
  assert.match((await runningTasks())[0].title,/暂停.*回收站/);
  await tap('phone:0:btn-home');
  await until(async()=>!!await hit('phone:0:tile-storage-0')&&!!await hit(taskId),'task card follows navigation home');
  await jobs([{...trash,state:'running',done:6}]);
  await until(async()=> (await runningTasks())[0]?.progress===.5,'deletion progress on home');
  await capture('queue-trash');
  await jobs([{...trash,state:'completed',done:12}]);
  await until(async()=>!(await hit(taskId)),'no task card after completion');
  await tap('phone:0:tile-storage-0');
  await until(async()=>!!await hit('file:0:2'),'return to file list after tasks');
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
  await tap('file:0:3');
  await until(galleryLoaded,'gallery in a split pane');
  await until(async()=>!!await hit('file:1:2'),'sibling pane retains file targets');
  await capture('android-split-image');
  await child.locator('body').evaluate(el=>el.ownerDocument.defaultView.RHMobileWorkspace.closeSheet());
  await until(async()=>!(await state()).panels.includes('image-gallery'),'close split gallery');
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
  if(page)console.error(JSON.stringify(await page.evaluate(async()=>({state:window.RHWorkspace?.state(),hits:(await window.RHWorkspace?.inspect())?.slice(0,34).map(h=>h.id),sheet:document.querySelector('iframe')?.contentDocument?.getElementById('sheet-panel')?.outerHTML.slice(0,390),draw:window.fixtureGallery?.length,keys:window.fixtureUploads?.size}))));
  process.exitCode=1;
}finally{
  await fixture.close();
  await runtime.close();
}
