import path from 'node:path';import fs from 'node:fs';import assert from 'node:assert/strict';
import {browserFixture} from './browser-fixture.mjs';
const fixture=await browserFixture(path.resolve('android/web')),context=await fixture.browser.newContext({viewport:{width:412,height:892},hasTouch:true,reducedMotion:'reduce'}),page=await context.newPage();
const errors=[],external=[];page.on('pageerror',error=>errors.push(error.message));page.on('request',request=>{if(/^https?:/.test(request.url())&&!request.url().startsWith(fixture.url))external.push(request.url());});
let checks=0;const check=(value,label)=>{assert.ok(value,label);console.log('ok '+(++checks)+' - '+label);};
await context.addInitScript(()=>{
  const local='/storage/emulated/0',remote='remote://aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/',pixel='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="150" height="700"><rect width="150" height="700" fill="teal"/></svg>');
  const entry=(name,kind,parent)=>({name,kind,path:parent+'/'+name,isDir:false,size:1024,modifiedMs:1});
  const m=window.__previewQA={calls:[],remote,local,job:null,jobReads:0,texts:{'settings.json':'{"名字":"测试","items":[1,2]}','wide.json':JSON.stringify({items:Array.from({length:70},(_,index)=>index),html:'<img src="https://example.invalid/tree">'}),'invalid.json':'{"broken":','notes.md':'# 中文标题\n\n**粗体**\n\n| A | B |\n|---|---|\n|一|二|\n\n<script>window.__pwn=true</script>\n<img src="https://example.invalid/probe" onerror="window.__pwn=true">','huge.log':'中文日志\n'.repeat(100000),'delayed.json':'{"late":true}'}};
  m.entries=['a.jpg','b.jpg','c.jpg','d.jpg','e.jpg','f.jpg'].map(name=>entry(name,'image',local));m.remoteEntries=Object.keys(m.texts).map(name=>entry(name,'document',remote.slice(0,-1))).concat(entry('sample.apk','apk',remote.slice(0,-1)));
  window.__TAURI_INTERNALS__={convertFileSrc:()=>pixel,invoke:async(command,args={})=>{switch(command){case 'get_permission_status':return {manageExternalStorage:true,sharedStorageReadable:true};case 'index_status':return {entryCount:1,indexing:false};case 'index_start':return;case 'app_info':return {version:'preview-qa'};case 'debug_note':return;case 'get_logs':return {entries:[]};case 'list_dir':return {path:args.path,entries:m.entries};default:throw Error('Unmocked Rust '+command)}}};
  window.RHFilesNative={postMessage(raw){const {id,command,args={}}=JSON.parse(raw);m.calls.push({command,args});Promise.resolve().then(async()=>{switch(command){
    case 'groups.state':return {groups:[],deviceId:'0'.repeat(64),defaultDeviceName:'Preview QA'};case 'capabilities':return {version:3,nativeBack:true};case 'theme':case 'permission':return true;case 'roots':return [{path:local,label:'内部存储'},{path:remote,label:'QA 网络',network:true,provider:true,protocol:'rhfiles'}];case 'shares':case 'connection.retired':return [];case 'fileServer.requested':return false;
    case 'connection.get':return {id:args.id,type:'rhfiles',name:'QA 网络',needsPassword:false};case 'list':return {path:args.path,entries:m.remoteEntries};case 'media.image':{
      if(m.queue&&args.maxEdge===1920){
        const ticket={path:args.path};m.queue.push(ticket);
        await new Promise((resolve,reject)=>{ticket.finish=resolve;ticket.fail=()=>reject(Error('QA unavailable'));});
        return {dataUrl:pixel.replace('150','450'),width:450,height:700};
      }
      return {dataUrl:pixel,width:150,height:700};
    }
    case 'text.preview':{const name=args.path.split('/').pop();if(name==='delayed.json')await new Promise(resolve=>setTimeout(resolve,500));const text=m.texts[name];if(text===undefined)throw Error('二进制文件');const bytes=new TextEncoder().encode(text),max=args.maxBytes||256*1024;return {text:new TextDecoder().decode(bytes.slice(0,max)),truncated:bytes.length>max,encoding:'UTF-8',bytesRead:Math.min(bytes.length,max),maxBytes:max};}
    case 'text.preview.cancel':return true;
    case 'create':{if(args.name==='拒绝创建')throw Error('服务器拒绝写入 HTTP 403');if(m.remoteEntries.some(e=>e.name===args.name))throw Error('目标已存在；未覆盖');const value={name:args.name,path:args.parent.replace(/\/$/,'')+'/'+encodeURIComponent(args.name),isDir:args.directory,kind:args.directory?'folder':'document',size:0,modifiedMs:1};m.remoteEntries.push(value);return value.path;}
    case 'job.start':m.jobReads=0;m.job={id:'cache-qa',op:args.op,args:args.args,state:'running',bytes:0,total:1024,done:0,files:1,current:'sample.apk',started:Date.now(),outputs:[],completed:[],failures:[]};return m.job.id;
    case 'job.status':{m.jobReads++;m.job.bytes=Math.min(1024,m.jobReads*400);if(m.jobReads>=3){m.job.state='completed';m.job.outputs=['/private/app-cache/sample.apk'];m.job.completed=[m.job.args.path];m.job.done=1;}return m.job;}
    case 'jobs':return m.job?[m.job]:[];case 'cache.install':return true;
    default:throw Error('Unmocked native '+command);
  }}).then(result=>RHFilesNative.onmessage({data:JSON.stringify({id,result})}),error=>RHFilesNative.onmessage({data:JSON.stringify({id,error:error.message})}));}};
});
const call=(name,args={})=>page.evaluate(({name,args})=>RHFilesAPI.invoke(name,args),{name,args});
const remote='remote://aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/';
try{
  await page.goto(fixture.url);await page.locator('[data-tile=storage-0]').waitFor();await call('navigation.open',{path:remote});
  await call('files.copy',{paths:[remote+'settings.json']});await page.locator('#btn-overflow').click();await page.locator('#sheet-panel').getByRole('button',{name:'新建',exact:true}).click();await page.getByRole('button',{name:'文件夹',exact:true}).click();await page.locator('#sheet-panel input[type=text]').fill('新建 中文');await page.getByRole('button',{name:'创建',exact:true}).click();await page.locator('#filelist .name').getByText('新建 中文',{exact:true}).waitFor();
  check(await page.locator('#paste-bar').isVisible()&&await page.evaluate(()=>__previewQA.calls.some(row=>row.command==='create'&&row.args.directory&&row.args.parent===__previewQA.remote)),'the remote new-folder menu works while a copy is pending and preserves its clipboard');
  await assert.rejects(()=>call('files.createDirectory',{name:'新建 中文'}),/已存在/);await assert.rejects(()=>call('files.createDirectory',{name:'拒绝创建'}),/403/);const created=await call('files.createDirectory',{name:'第二个目录'});check(created.parent===remote&&created.path.includes('%'),'new-folder API preserves Unicode paths, reports duplicate/permission errors and unlocks after failure');await page.locator('#btn-cancel-paste').click();
  await page.locator('#filelist .name').getByText('settings.json',{exact:true}).click();await page.waitForFunction(()=>document.querySelector('.text-preview-source')?.textContent.includes('\n  "名字"'));
  check((await call('preview.text.state')).mode==='formatted','remote JSON is formatted through the viewing path');
  check(await page.evaluate(()=>!__previewQA.calls.some(row=>row.command==='job.start'||row.command==='read_text_preview')),'text viewing starts no download and uses the native storage adapter');
  await page.locator('[data-preview-action=tree]').click();
  await page.locator('summary.json-tree-row').filter({hasText:'"items"'}).click();
  check((await call('preview.text.state')).mode==='tree'&&await page.getByText('[1]:',{exact:true}).count()===1,'remote JSON tree opens nested array entries');
  await page.locator('[data-preview-action=source]').click();check(await page.locator('.text-preview-source').textContent()==='{"名字":"测试","items":[1,2]}','original JSON remains available');
  await page.locator('[data-preview-action=close]').click();await page.locator('#filelist .name').getByText('wide.json',{exact:true}).click();
  await call('preview.text.control',{command:'tree'});await page.locator('summary.json-tree-row').filter({hasText:'"items"'}).click();
  check(await page.getByText('[64]:',{exact:true}).count()===0,'only the first child page is mounted');
  await page.locator('.json-tree-pager button').last().click();
  check(await page.getByText('[64]:',{exact:true}).count()===1&&await page.locator('.json-tree-view img').count()===0,'later tree entries are reachable and JSON strings remain text');
  await page.locator('[data-preview-action=close]').click();await page.locator('#filelist .name').getByText('invalid.json',{exact:true}).click();
  await call('preview.text.control',{command:'tree'});
  check((await call('preview.text.state')).treeError==='invalid','malformed JSON shows a tree error with source available');
  await page.locator('[data-preview-action=close]').click();await page.locator('#filelist .name').getByText('notes.md',{exact:true}).click();await page.locator('.text-preview-markdown h1').waitFor();
  check(await page.locator('.text-preview-markdown table').count()===1,'Markdown headings, emphasis and GFM tables render');
  check(await page.locator('.text-preview-markdown script,.text-preview-markdown img,.text-preview-markdown iframe').count()===0&&await page.evaluate(()=>!window.__pwn)&&!external.length,'Markdown cannot execute HTML or fetch external images');
  fs.mkdirSync('test-artifacts/android-preview-049-browser',{recursive:true});await page.screenshot({path:'test-artifacts/android-preview-049-browser/markdown.png'});
  await page.locator('[data-preview-action=close]').click();await page.locator('#filelist .name').getByText('huge.log',{exact:true}).click();await page.waitForFunction(()=>!!document.querySelector('.text-preview-source'));
  check((await call('preview.text.state')).truncated,'large remote text is bounded and identifies truncation');await page.locator('[data-preview-action=more]').click();await page.waitForFunction(()=>document.querySelector('[data-preview-action=more]').hidden);
  check(await page.evaluate(()=>__previewQA.calls.filter(row=>row.command==='text.preview').at(-1).args.maxBytes===1048576),'explicit read-more remains capped at one MB');
  await call('preview.text.control',{command:'nextPart'});await page.evaluate(()=>{ui.copyText=async text=>__previewQA.clipboard=text;});await call('preview.text.control',{command:'copy'});
  check(await page.evaluate(()=>__previewQA.clipboard===document.querySelector('.text-preview-source').textContent&&__previewQA.clipboard.length<=32769&&document.querySelector('[data-preview-action=copy]').textContent==='复制本段'),'large preview copies only the visible bounded part, within Android clipboard limits');
  await page.locator('[data-preview-action=close]').click();
  const slow=call('preview.text.open',{path:remote+'delayed.json',name:'delayed.json'});await page.locator('[data-preview-action=close]').click();await slow;
  check(!(await call('preview.text.state')).open&&await page.evaluate(()=>__previewQA.calls.some(row=>row.command==='text.preview.cancel')),'closing a pending preview cancels its request and ignores late data');
  await page.locator('#filelist .name').getByText('sample.apk',{exact:true}).click();await page.waitForFunction(()=>__previewQA.calls.some(row=>row.command==='cache.install'));
  check(await page.evaluate(()=>__previewQA.calls.find(row=>row.command==='job.start').args.op==='cache-open'),'APK uses a background cache task and then the system installer');await page.evaluate(()=>ui.closeSheet());
  await page.evaluate(()=>{
    const qa=__previewQA;qa.queue=[];
    qa.remoteEntries=Array.from({length:60},(_,i)=>{
      const name='image-'+String(i).padStart(2,'0')+'.jpg';
      return {name,kind:'image',path:qa.remote+name,isDir:false,size:1024,modifiedMs:2};
    });
  });
  await call('navigation.refresh');
  const imageRow=page.locator('#filelist [data-path]').filter({hasText:'image-02.jpg'}).first();
  await imageRow.locator('img').waitFor();
  for(const mode of ['continuous','paged']){
    await call('gallery.mode.set',{mode});
    await page.evaluate(()=>__previewQA.queue=[]);
    await imageRow.locator('.name').click();
    await page.waitForFunction(()=>__previewQA.queue.length>0);
    check(await page.evaluate(()=>__previewQA.queue.length===1&&__previewQA.queue[0].path.endsWith('image-02.jpg')),mode+' opens the selected remote frame before its neighbors');
    await page.waitForFunction(()=>[...document.querySelectorAll('.gallery-page img')].some(e=>e.alt==='image-02.jpg'&&e.naturalWidth===150&&getComputedStyle(e).visibility==='visible'));
    check(true,mode+' shows the cached thumbnail during a slow full read');
    await call('gallery.seek',{index:24});await call('gallery.seek',{index:45});
    await page.evaluate(()=>__previewQA.queue[0].finish());
    await page.waitForFunction(()=>__previewQA.queue.length>1);
    check(await page.evaluate(()=>__previewQA.queue.length===2&&__previewQA.queue[1].path.endsWith('image-45.jpg')),mode+' skips stale work after fast seeks');
    await page.evaluate(()=>__previewQA.queue[1].finish());
    await page.waitForFunction(()=>[...document.querySelectorAll('.gallery-page img')].some(e=>e.alt==='image-45.jpg'&&e.naturalWidth===450&&getComputedStyle(e).visibility==='visible'));
    check((await call('gallery.state')).index===45,mode+' ignores the old response and displays the requested photo');
    await page.waitForFunction(()=>__previewQA.queue.length>2);
    await page.evaluate(()=>{ui.closeSheet();__previewQA.queue[2].finish();});
    await page.waitForTimeout(50);
    check(await page.evaluate(()=>__previewQA.queue.length===3),mode+' closing the gallery cancels queued reads');
  }
  await page.evaluate(()=>__previewQA.queue=[]);await imageRow.locator('.name').click();
  await page.waitForFunction(()=>__previewQA.queue[0]?.fail);
  await page.evaluate(()=>__previewQA.queue[0].fail());
  await page.locator('.gallery-load-state.danger').filter({hasText:'QA unavailable'}).waitFor();
  check(true,'a cached thumbnail never hides the remote error');
  await page.evaluate(()=>{ui.closeSheet();__previewQA.queue[1]?.finish();__previewQA.queue=null;});
  await call('navigation.open',{path:'/storage/emulated/0'});await page.locator('#filelist .name').getByText('b.jpg',{exact:true}).click();
  check((await call('gallery.state')).mode==='paged','existing paged mode stays the default');await page.getByRole('button',{name:'连续浏览',exact:true}).click();await page.locator('.continuous-viewer').waitFor();
  const viewport=page.locator('.media-viewport');
  async function drag(dx,dy=0,cancel=false){await viewport.dispatchEvent('pointerdown',{pointerId:7,pointerType:'touch',clientX:300,clientY:350,button:0});await viewport.dispatchEvent('pointermove',{pointerId:7,pointerType:'touch',clientX:300+dx,clientY:350+dy,button:0});await page.waitForTimeout(140);await viewport.dispatchEvent(cancel?'pointercancel':'pointerup',{pointerId:7,pointerType:'touch',clientX:300+dx,clientY:350+dy,button:0});}
  const before=await call('gallery.state');await drag(-75);const after=await call('gallery.state');await page.waitForTimeout(400);
  check(after.position>before.position&&after.position<before.position+1&&Math.abs(after.position-(await call('gallery.state')).position)<.001,'short continuous drags stop between pictures without snapping back');
  const gap=await page.evaluate(()=>{const bounds=relative=>{const image=document.querySelector('.gallery-page[data-relative="'+relative+'"] img'),r=image.getBoundingClientRect(),width=Math.min(r.width,r.height*image.naturalWidth/image.naturalHeight);return {left:r.left+(r.width-width)/2,right:r.left+(r.width+width)/2};};return bounds(1).left-bounds(0).right;});check(Math.abs(gap)<1,'actual fitted image pixels meet with no black letterbox interval');
  check(await page.locator('.gallery-page').count()<=32,'continuous rendering keeps a bounded visible neighborhood');
  await call('gallery.seek',{index:5});await call('gallery.control',{command:'next'});check((await call('gallery.state')).index===0,'continuous last-to-first navigation loops');check((await call('gallery.state')).loopBoundary.notice==='已回到第一张','continuous wrapping announces the first image');await call('gallery.control',{command:'previous'});assert.equal((await call('gallery.state')).index,5);check((await call('gallery.state')).loopBoundary.notice==='已回到最后一张','reverse wrapping announces the last image');
  await drag(-80,0,true);check((await call('gallery.state')).loopBoundary.visible&&await page.locator('.image-loop-seam').textContent()==='末张 · 首张','a subtle seam follows the final-to-first image joint');await page.screenshot({path:'test-artifacts/android-preview-049-browser/loop-seam.png'});await call('gallery.seek',{index:5});
  await page.locator('.gallery-progress input').evaluate(e=>{e.value='2';e.dispatchEvent(new Event('input',{bubbles:true}));});check((await call('gallery.state')).index===5&&(await call('gallery.state')).previewIndex===2,'image progress previews without changing the loaded image');await page.locator('.gallery-progress input').dispatchEvent('change');assert.equal((await call('gallery.state')).index,2);
  await call('gallery.mode.set',{mode:'paged'});await call('gallery.seek',{index:5});await call('gallery.control',{command:'next'});await page.waitForTimeout(40);check((await call('gallery.state')).index===0,'paged navigation also wraps');check((await call('gallery.state')).loopBoundary.notice==='已回到第一张','paged wrapping has the same first-image cue');await call('gallery.control',{command:'previous'});await page.waitForTimeout(40);assert.equal((await call('gallery.state')).index,5);await call('gallery.mode.set',{mode:'continuous'});await call('gallery.seek',{index:2});
  await call('gallery.auto.speed.set',{speed:120});const autoBefore=(await call('gallery.state')).position;await call('gallery.auto.start');await page.waitForTimeout(250);check((await call('gallery.state')).position>autoBefore,'continuous pictures auto-scroll using the chosen speed');
  await call('gallery.auto.pause');const autoPaused=await call('gallery.state');await page.waitForTimeout(150);check(!autoPaused.autoScroll.running&&(await call('gallery.state')).position===autoPaused.position,'auto scroll pauses without snapping the image');
  check(await page.getByRole('button',{name:'连续浏览',exact:true}).getAttribute('aria-pressed')==='true'&&await page.getByRole('button',{name:'逐张翻页',exact:true}).getAttribute('aria-pressed')==='false','both browsing modes are visible as a segmented switch');
  await page.locator('#viewer-filename').click();await page.keyboard.press('Space');check((await call('gallery.state')).autoScroll.running,'Space starts continuous auto scroll with a hardware keyboard');await page.keyboard.down('Space');await page.keyboard.down('Space');check(!(await call('gallery.state')).autoScroll.running,'held Space pauses once instead of repeatedly toggling');await page.keyboard.up('Space');
  await page.getByRole('button',{name:'自动滚动',exact:true}).click();await page.locator('.gallery-auto-controls input[type=number]').fill('6000');await page.locator('.gallery-auto-controls input[type=number]').press('Tab');check((await call('gallery.state')).autoScroll.speed===6000,'Android precise speed input reaches the increased 6000 px/s maximum');await call('gallery.auto.pause');await assert.rejects(()=>call('gallery.auto.speed.set',{speed:6001}));await call('gallery.auto.speed.set',{speed:120});
  await call('gallery.control',{command:'zoomIn'});const zoomed=await call('gallery.state');await drag(-80);check((await call('gallery.state')).position===zoomed.position,'zoomed continuous images pan without changing pages');await call('gallery.control',{command:'fit'});
  const pos=(await call('gallery.state')).position;await drag(0,100);check((await call('gallery.state')).position===pos,'vertical motion does not move the horizontal canvas');
  await drag(-40,0,true);const cancelled=(await call('gallery.state')).position;await page.waitForTimeout(800);check((await call('gallery.state')).position===cancelled,'canceling stops all inertia at the current continuous position');
  await page.screenshot({path:'test-artifacts/android-preview-049-browser/continuous.png'});
  await page.getByRole('button',{name:'逐张翻页',exact:true}).click();check((await call('gallery.state')).mode==='paged','viewer can switch back while retaining the current file');
  await call('gallery.mode.set',{mode:'continuous'});await page.getByRole('button',{name:'返回文件列表',exact:true}).click();check(!(await call('gallery.state')).open,'closing clears the gallery session');
  await call('settings.open',{section:'display'});check(await page.locator('[data-gallery-setting=continuous]').getAttribute('aria-pressed')==='true','settings reflect the persisted gallery mode');
  check(await page.evaluate(()=>settingsData.snapshot(localStorage)['rhfiles.imageBrowseMode']==='continuous'),'full configuration backup includes image mode');await page.locator('[data-gallery-setting=paged]').click();check(await page.evaluate(()=>localStorage.getItem('rhfiles.imageBrowseMode'))==='paged','settings can restore paged mode');
  await page.evaluate(()=>{__previewQA.entries=Array.from({length:10000},(_,i)=>({name:'file-'+String(i).padStart(5,'0')+'.jpg',path:__previewQA.local+'/file-'+i+'.jpg',isDir:false,kind:'image',size:1024,modifiedMs:1}));});
  await call('navigation.open',{path:'/storage/emulated/0'});await page.locator('.file-fast-scroll-thumb').waitFor({state:'visible'});
  const thumb=page.locator('.file-fast-scroll-thumb'),handle=await thumb.boundingBox(),rail=await page.locator('.file-fast-scroll').boundingBox(),cdp=await context.newCDPSession(page);
  check(handle.width>=44&&handle.height>=56,'fast scroll provides a large finger-sized handle');
  const x=handle.x+handle.width/2,y=handle.y+handle.height/2;
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y+(rail.height-handle.height)*.6}]});
  await page.waitForTimeout(100);check((await call('files.scroll.state')).ratio>.55,'real touch dragging quickly reaches the middle of ten thousand files');
  await page.screenshot({path:'test-artifacts/android-fast-scroll-browser.png'});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await page.waitForTimeout(100);
  check(await page.locator('#filelist [data-path]').count()<100&&(await call('selection.get')).length===0,'fast scroll keeps virtualization and does not select files');
  await call('files.scroll.to',{ratio:1});check((await call('files.scroll.state')).ratio>.99,'scroll API reaches the final files');
  await page.evaluate(()=>{__previewQA.entries=__previewQA.entries.slice(0,1);});await call('navigation.refresh');await page.waitForTimeout(100);
  check(!(await call('files.scroll.state')).visible,'a single non-scrollable page hides the handle');
  check(errors.length===0,'no unhandled browser errors: '+errors.join(';'));console.log('PASS '+checks+' preview / continuous gallery / fast scroll checks (native I/O mocked)');
}catch(error){console.error(JSON.stringify({errors,state:await page.evaluate(()=>({gallery:androidGallery.state(),preview:androidTextPreview.state(),sheet:document.getElementById("sheet-panel").textContent,route:rhfilesPane.snapshot(),calls:__previewQA.calls.filter(row=>!["jobs","job.status"].includes(row.command)).slice(-15),job:__previewQA.job}))}));throw error;}finally{await context.close();await fixture.close();}
