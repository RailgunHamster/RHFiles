// Touch-sized UI/business regression suite. IPC is mocked; this is not an APK test.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {serveDirectoryFixture} from '../../../scripts/testing/android-directory-fixture.mjs';
const require = createRequire(import.meta.url);
let pw;
for (const name of [process.env.PLAYWRIGHT_MODULE,'playwright','playwright-core','C:/Users/Administrator/AppData/Roaming/npm/node_modules/@playwright/mcp/node_modules/playwright'].filter(Boolean)) {
  try { pw=require(name); break; } catch {}
}
if (!pw) throw new Error('Playwright is required; skipping is not a pass.');
const web=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const output=path.join(web,'tests','__screenshots__');fs.mkdirSync(output,{recursive:true});
let executablePath=process.env.CHROMIUM_PATH;
const cache=path.join(process.env.LOCALAPPDATA || '', 'ms-playwright');
if(!executablePath&&fs.existsSync(cache))executablePath=fs.readdirSync(cache).filter(n=>n.startsWith('chromium-')).sort().reverse().map(n=>path.join(cache,n,'chrome-win64','chrome.exe')).find(p=>fs.existsSync(p));
const bundledHistory=Array.from({length:25},(_,i)=>'0.1.'+(25-i)).map(v=>'# RHFiles Android '+v+'\n\n1. 中文更新记录 '+v+'\n2. Offline history\n').join('\n');
const server=http.createServer((req,res)=>{
  if(serveDirectoryFixture(new URL(req.url,'http://localhost').pathname,web,res))return;
  const target=path.resolve(web,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname));
  if(target!==web&&!target.startsWith(web+path.sep))return res.writeHead(403).end();
  if(req.url==='/favicon.ico')return res.writeHead(204).end();
  // Stable installed-version history, independent of a concurrent APK build
  // regenerating ignored CHANGELOG.txt or the number of published releases.
  if(req.url==='/CHANGELOG.txt')return res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'}).end(bundledHistory);
  const file=target===web?path.join(web,'index.html'):target;
  fs.readFile(file,(err,data)=>err?res.writeHead(404).end():res.writeHead(200,{'Content-Type':({'.html':'text/html','.js':'text/javascript','.css':'text/css'})[path.extname(file)]+'; charset=utf-8'}).end(data));
});
// Some Windows hosts allocate low dynamic ports that Chromium intentionally
// refuses (e.g. PPTP 1723). Choose a high, bounded fixture port, not a browser
// security override or a change to the host's networking configuration.
for(let attempt=0;;attempt++){
  try{await new Promise((resolve,reject)=>{const error=e=>{server.off('listening',ready);reject(e);};const ready=()=>{server.off('error',error);resolve();};server.once('error',error);server.once('listening',ready);server.listen(20000+Math.floor(Math.random()*30000),'127.0.0.1');});break;}
  catch(error){if(error.code!=='EADDRINUSE'||attempt>=15)throw error;}
}
const browser=await pw.chromium.launch({headless:true,executablePath});
let checks=0;
function check(value,label){assert.ok(value,label);console.log('ok '+(++checks)+' - '+label);}
function fixture({denied=false,partial=false,nativeV2=false,nativeV3=false,nativeUpdates=false,nativePlayback=false,restoreNavigation=false,nearby=false}){
  const root='/storage/emulated/0';
  const file=(name,kind='document',size=10)=>({name,path:root+'/'+name,kind,isDir:kind==='folder',size,modifiedMs:1712345678000});
  const m=window.__model={calls:[],denied,partial,index:true,fs:{
    [root]:[file('DCIM','folder'),file('Download','folder'),file('Music','folder'),file('备份','folder'),file('notes.txt'),file('photo.jpg','image',2048),file('movie.mp4','video',5000),file('empty.txt','document',0),file('中文 文件.txt'),file('<img onerror=alert(1)>.txt'),file('.secret')],
    [root+'/Download']:[{...file('report.pdf'),path:root+'/Download/report.pdf'},{...file('Nested','folder'),path:root+'/Download/Nested'}],
    [root+'/Download/Nested']:[],
    [root+'/DCIM']:Array.from({length:1000},(_,i)=>({...file('photo'+i+'.jpg','image',i*100),path:root+'/DCIM/photo'+i+'.jpg'})),
    [root+'/Music']:[],[root+'/备份']:[]
  }};
  const pixel='data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  window.__TAURI_INTERNALS__={convertFileSrc:()=>pixel,invoke:async(cmd,args={})=>{
    m.calls.push({cmd,args});
    if(m.delay?.cmd===cmd&&(!m.delay.path||m.delay.path===args.path))await new Promise(resolve=>{m.release=resolve;});
    if(m.reject===cmd)throw 'fixture failure';
    switch(cmd){
      case 'debug_note':return;
      case 'get_permission_status':return {manageExternalStorage:!m.denied&&!m.partial,sharedStorageReadable:!m.denied,sharedStorageWritable:!m.denied&&!m.partial};
      case 'get_storage_roots':return [{path:root,label:'Internal storage',removable:false,totalBytes:128*1024**3,freeBytes:80*1024**3},{path:'/storage/ABCD-1234',label:'SD card',removable:true}];
      case 'index_status':return {entryCount:m.index?1010:0,lastFinishedMs:m.index?1712345678000:null,indexing:false,scannedDirs:10};
      case 'index_start':m.index=true;return {};
      case 'index_clear':m.index=false;return {};
      case 'list_dir':if(!m.fs[args.path])throw 'folder not found';return {path:args.path,parent:args.path.slice(0,args.path.lastIndexOf('/')),entries:structuredClone(m.fs[args.path]),dirCount:4,fileCount:6};
      case 'browse_library':case 'browse_library_folders':{const entries=Object.values(m.fs).flat().filter(e=>!e.isDir&&(args.category==='recent'||e.kind===args.category)).slice(0,args.limit);return {entries,total:entries.length,totalBytes:1234,truncated:false};}
      case 'search_files':return Object.values(m.fs).flat().filter(e=>e.name.toLowerCase().includes(args.query.toLowerCase()));
      case 'app_info':return {version:'0.1.0-test',platform:'android'};
      case 'component_status':return {revision:'b'.repeat(64),sequence:6,plugins:[]};
      case 'component_update':return {available:false,applied:false,changed:[]};
      case 'component_boot_ok':return true;
      case 'get_logs':return {entries:[{atMs:1712345678000,level:'info',scope:'test',message:'fixture ready'}]};
      case 'clear_logs':return;
      case 'scan_storage_sizes':return {totalBytes:1024,files:2,categories:[{name:'Images',bytes:1024,files:2}]};
      case 'read_thumbnail':return {dataUrl:pixel};
      case 'nearby_status':return {running:false,peers:[],transfers:[],interrupted:[]};
      case 'read_text_preview':return {text:'hello 中文',bytes:12,truncated:false};
      case 'copy_entries':case 'move_entries':{
        const moved=[],failures=[];
        for(const source of args.sources){
          if(m.failPath===source){failures.push({path:source,message:'权限不足'});continue;}
          const parent=source.slice(0,source.lastIndexOf('/')),entry=m.fs[parent].find(e=>e.path===source);
          if(!entry){failures.push({path:source,message:'missing'});continue;}
          const target=args.destination+'/'+entry.name;
          m.fs[args.destination].push({...entry,path:target});moved.push(target);
          if(cmd==='move_entries')m.fs[parent]=m.fs[parent].filter(e=>e.path!==source);
        }
        return {moved,failures,bytes:10,elapsedMs:100};
      }
      case 'rename_entry':{const parent=args.path.slice(0,args.path.lastIndexOf('/')),e=m.fs[parent].find(e=>e.path===args.path);e.name=args.newName;e.path=parent+'/'+args.newName;return e.path;}
      case 'create_directory':case 'create_file':{
        const p=args.parent+'/'+args.name;m.fs[args.parent].push({...file(args.name,cmd==='create_directory'?'folder':'document'),path:p});
        if(cmd==='create_directory')m.fs[p]=[];return p;
      }
      case 'delete_entries':for(const p of args.paths){const parent=p.slice(0,p.lastIndexOf('/'));m.fs[parent]=m.fs[parent].filter(e=>e.path!==p);}return {deleted:args.paths,failures:[]};
      default:throw 'Unstubbed command '+cmd;
    }
  }};
  const fileServer=(command,args)=>{
    if(command==='fileServer.validateShare'){
      if(!m.fs[args.path]||!args.path.startsWith('/storage/'))throw Error('共享目录无法读取');
      return {name:args.name,path:args.path};
    }
    if(command==='fileServer.start'){m.server=true;m.activeShares=structuredClone(args.roots);}
    if(command==='fileServer.stop'){m.server=false;m.activeShares=[];}
    return {running:!!m.server,shares:m.activeShares||[],endpoints:m.server?['https://192.0.2.1:39128']:[]};
  };
  if(!nativeV2&&!nativeV3)window.RHFilesNative={postMessage(message){const r=JSON.parse(message);Promise.resolve().then(()=>r.command.startsWith('fileServer.')?r.command==='fileServer.requested'?false:fileServer(r.command,r.args):r.command==='capabilities'?{version:1}:r.command==='permission'?!m.denied&&!m.partial:r.command==='theme'?true:Promise.reject(Error('Unstubbed native command '+r.command))).then(result=>this.onmessage({data:JSON.stringify({id:r.id,result})}),error=>this.onmessage({data:JSON.stringify({id:r.id,error:error.message})}));}};
  if(nativeV2 || nativeV3){
    m.nativeCalls=[];m.jobs=[];m.connections=[];m.text='hello 中文\r\n';m.revision='revision-1';m.shares=[];
    m.updates={state:'idle',message:'',bytes:0,currentCode:1003,release:null,config:{source:'cnb',cnb:'https://cnb.cool/railgunhamster/RHFiles',github:'https://github.com/RailgunHamster/RHFiles',autoCheck:false,proxyEnabled:false,proxy:''}};m.updateRequests=0;
    m.fs['content://test/tree/root/document/root']=[{name:'云端.bin',path:'content://test/tree/root/document/file',isDir:false,kind:'document',size:12}];
    window.RHFilesNative={postMessage(message){const r=JSON.parse(message);m.nativeCalls.push(r);Promise.resolve().then(async()=>{
      const a=r.args;
      switch(r.command){
        case 'fileServer.state':case 'fileServer.start':case 'fileServer.stop':case 'fileServer.validateShare':return fileServer(r.command,a);
        case 'fileServer.requested':return false;
        case 'capabilities':return {version:nativeV3?3:2,nativeBack:nativeV3,appUpdates:nativeUpdates,nativePlayback,restoreNavigation,nearby};case 'theme':return true;case 'permission':return !m.denied;
        case 'media.play':return true;
        case 'image.wallpaper':if(m.wallpaperFail)throw Error('当前系统没有可用的壁纸设置界面');return true;
        case 'groups.state':return {groups:[],deviceId:'0'.repeat(64),defaultDeviceName:'QA'};
        case 'update.status':return m.updates;
        case 'update.save':m.updates={...m.updates,config:a,state:'idle',release:null};return m.updates;
        case 'update.check':if(!a.manual&&!m.updates.config.autoCheck)return m.updates;m.updateRequests++;m.updates.state=m.updateFail?'failed':'available';m.updates.message=m.updateFail?'CNB 更新失败：HTTP 403，请检查公开仓库和网络':'';m.updates.release=m.updateFail?null:{version:'0.1.4',versionCode:1004,notes:'第一行\n第二行 <img onerror=alert(1)>\n\n此前版本改进 / Previous improvements (0.1.3):\n旧版不应在外层展示',size:2000};return m.updates;
        case 'update.download':m.updates.state='downloading';m.updates.started=Date.now();m.updates.bytes=800;return m.updates;
        case 'update.cancel':m.updates.state='canceled';return m.updates;
        case 'update.install':if(m.installFail){m.updates.state='failed';m.updates.message='安装更新失败：APK 0.1.20 (1020)，清单 0.1.21 (1021)';throw Error(m.updates.message)}return m.installPermission?'permission':'installer';
        case 'roots':return [{path:root,label:'内部存储',removable:false,totalBytes:128*1024**3,freeBytes:80*1024**3},{path:'content://test/tree/root/document/root',label:'云端',removable:true,provider:true}];
        case 'list':return {path:a.path,entries:m.fs[a.path]||[]};
        case 'media.library':return {entries:Object.values(m.fs).flat().filter(e=>e.kind===a.category),total:1,truncated:false};
        case 'connections':return m.connections;
        case 'connection.retired':return [];
        case 'lan.start':return 'scan-1';
        case 'lan.state':return {running:false,devices:[],warnings:[]};
        case 'lan.stop':return true;
        case 'connection.save':m.connections.push({id:'server-1',path:'remote://server-1/',name:a.name,type:a.type});return 'server-1';
        case 'connection.delete':m.connections=m.connections.filter(c=>c.id!==a.id);return true;
        case 'tree.pick':return m.pickCancel?null:['content://test/tree/root/document/root'];
        case 'document.pick':return m.pickCancel?null:['content://test/tree/root/document/file'];
        case 'tree.forget':return true;
        case 'open':case 'share':case 'app.action':case 'usage.settings':return true;
        case 'shares':return m.shares;case 'shares.clear':m.shares=[];return true;
        case 'ftp.status':return m.ftp || {running:false,urls:[]};
        case 'ftp.start':m.ftp={running:true,root:a.root,readOnly:a.readOnly,username:'rhfiles',password:'test-ftp',urls:['ftp://192.0.2.1:2121/']};return m.ftp;
        case 'ftp.stop':m.ftp={running:false,urls:[]};return m.ftp;
        case 'apps':return [{name:'示例应用',package:'com.example.app',version:'2.0',system:false,apkBytes:12345,split:true},{name:'系统组件',package:'com.example.system',version:'1',system:true,apkBytes:100}];
        case 'text.read':return {text:m.text,revision:m.revision};
        case 'text.save':if(a.revision!==m.revision)throw new Error('文件已被其他程序修改');m.text=a.text;return true;
        case 'archive.list':return [{name:'目录/中文.txt',size:20,isDir:false},{name:'<img onerror=alert(1)>.txt',size:1,isDir:false}];
        case 'trash.list':return [{id:'trash-1',name:'已删除.txt',original:root+'/已删除.txt',path:root+'/.rhfiles-trash/trash-1',at:1712345678000}];
        case 'job.start':{const id='job-'+(m.jobs.length+1);m.jobs.push({id,op:a.op,args:a.args,state:'running',bytes:25,total:100,files:2,done:0,current:'中文.txt',completed:[],outputs:[],failures:[],started:Date.now()});return id;}
        case 'jobs':return m.jobs;
        case 'job.status':return m.jobs.find(j=>j.id===a.id);
        case 'job.control':{const j=m.jobs.find(j=>j.id===a.id);j.state=a.action==='pause'?'paused':a.action==='resume'?'running':'canceled';return true;}
        default:throw new Error('Unstubbed native command '+r.command);
      }
    }).then(result=>this.onmessage({data:JSON.stringify({id:r.id,result})}),error=>this.onmessage({data:JSON.stringify({id:r.id,error:error.message})}));}};
  }
}
async function pageFor(options={}){
  const context=await browser.newContext({viewport:options.viewport||{width:360,height:800},isMobile:true,hasTouch:true,locale:'zh-CN'});
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(fixture,options);await page.goto('http://127.0.0.1:'+server.address().port);
  return {context,page,errors};
}
const tile=(p,id)=>p.locator('[data-tile="'+id+'"]');
const row=(p,name)=>p.locator('#filelist [data-path]').filter({has:p.locator('.name').filter({hasText:new RegExp('^'+name.replace(/[.*+?^{}()|[\]\\$]/g,'\\$&')+'$')})});
async function home(p){await p.click('#btn-menu');await p.click('#nav-home');await p.waitForSelector('#home:not([hidden])');}
async function storage(p){await home(p);await tile(p,'storage-0').click();await p.waitForSelector('#filelist .name');}
async function more(p,name){await row(p,name).locator('.entry-more').click();await p.waitForSelector('#sheet:not([hidden])');}
async function choose(p,label){await p.getByRole('button',{name:label,exact:true}).click();}
async function press(p,name){await row(p,name).scrollIntoViewIfNeeded();const b=await row(p,name).boundingBox();await p.mouse.move(b.x+80,b.y+25);await p.mouse.down();await p.waitForTimeout(530);await p.mouse.up();await p.waitForSelector('#selection-bar:not([hidden])');}
async function capture(p,name){await p.screenshot({path:path.join(output,name+'.png')});}
try{
  if(!process.argv.includes('--updates-only')&&!process.argv.includes('--gestures-only')){
  const {context,page:p,errors}=await pageFor();await tile(p,'storage-0').waitFor();
  check(await p.locator('.home-tile').count()===14&&await tile(p,'apk').locator('strong').innerText()==='安装包','Home exposes working destinations including a separate APK category');
  check(await p.locator('.home-grid').evaluate(e=>getComputedStyle(e).gridTemplateColumns.split(' ').length)===3,'Phone home has three columns');
  check((await tile(p,'storage-0').innerText()).includes('48 GB / 128 GB'),'Capacity uses actual root metadata');
  check(!await p.locator('#btn-reindex').isVisible(),'Index maintenance is outside navigation');
  check(await p.locator('.tile-icon').first().evaluate(e=>getComputedStyle(e).borderTopWidth==='1px'&&getComputedStyle(e).borderTopStyle==='solid'),'Home icon backgrounds have visible outlines');
  await capture(p,'plus-home');
  await tile(p,'downloads').click();await row(p,'report.pdf').waitFor();
  check(await p.locator('#title').innerText()==='下载'&&await p.locator('#crumbs .crumb').count()===1,'Home Downloads uses its own named navigation root');
  await p.evaluate(()=>rhfilesHandleBack());await p.waitForSelector('#home:not([hidden])');check(true,'One Back from Home Downloads returns directly Home');
  await tile(p,'downloads').click();await row(p,'Nested').click();await p.waitForFunction(()=>document.getElementById('title').textContent==='Nested');
  await p.evaluate(()=>rhfilesHandleBack());await row(p,'report.pdf').waitFor();check(await p.locator('#title').innerText()==='下载','Downloads child Back returns to the shortcut root');
  await row(p,'Nested').click();await p.locator('#crumbs .crumb').first().click();await row(p,'report.pdf').waitFor();
  await p.click('#btn-search');await p.click('#btn-search-close');await row(p,'report.pdf').waitFor();
  await p.click('#btn-up');await p.waitForSelector('#home:not([hidden])');check(true,'Breadcrumb and search preserve Downloads boundary, and Up returns Home');
  await tile(p,'storage-0').click();await row(p,'Download').click();await row(p,'report.pdf').waitFor();
  check(await p.locator('#crumbs .crumb').count()===2,'The same Download path opened through storage keeps physical breadcrumbs');
  await p.evaluate(()=>rhfilesHandleBack());await row(p,'Download').waitFor();check(await p.locator('#title').innerText()==='内部存储','Storage Download Back returns to storage, not Home');
  check(await p.locator('#title').innerText()==='内部存储','Friendly storage title');
  check(!(await p.locator('#crumbs').innerText()).includes('emulated'),'Named breadcrumb root');
  check(await p.locator('#filelist .name').count()===10,'Hidden filtering preserves zero-byte/Unicode files');
  check(await p.locator('#filelist .check:visible').count()===0,'Checkboxes appear only during selection');
  check(await p.locator('#filelist img[onerror]').count()===0,'File names cannot inject HTML');
  await capture(p,'plus-folder');
  await row(p,'notes.txt').click();await p.waitForSelector('#sheet-panel pre');
  check((await p.locator('#sheet-panel pre').innerText()).includes('hello'),'Text tap previews directly');
  await p.goBack();await p.waitForFunction(()=>document.getElementById('sheet').hidden);
  check(await p.locator('#filelist').isVisible(),'Back closes preview before navigating');
  await press(p,'notes.txt');await p.waitForSelector('#selection-bar:not([hidden])');await row(p,'中文 文件.txt').click();
  check(await p.locator('#sel-count').innerText()==='已选择 2 项','Long press and subsequent tap multiselect');
  check(await p.locator('[data-action="rename"]').isDisabled(),'Multi-rename is not misleadingly enabled');
  await capture(p,'plus-selection');await p.click('[data-action="copy"]');
  check(await p.locator('#paste-bar').isVisible(),'Copy immediately shows persistent destination bar');
  await row(p,'备份').click();
  check((await p.locator('#paste-destination').innerText()).includes('备份'),'Paste destination follows navigation');
  check(await p.locator('#browse-actions').isVisible()&&await p.locator('#btn-new').isEnabled()&&await p.evaluate(()=>{
    const paste=document.getElementById('paste-bar').getBoundingClientRect(),btn=document.getElementById('btn-new').getBoundingClientRect();
    const hit=document.elementFromPoint(btn.left+btn.width/2,btn.top+btn.height/2);
    return paste.bottom<=btn.top+1&&!!hit&&!!hit.closest('#btn-new');
  }),'New folder button stays visible and unobstructed while copy is pending');
  await capture(p,'plus-paste');await p.click('#btn-paste');await p.waitForFunction(()=>document.getElementById('task-bar').hidden);
  check(await p.locator('#filelist .name').count()===2,'All selected files copied to destination');
  check(await p.locator('#paste-bar').isHidden(),'Completed paste clears pending operation');
  await storage(p);await more(p,'notes.txt');await choose(p,'移动');await row(p,'备份').click();
  await p.goBack();await p.waitForFunction(()=>document.getElementById('title').textContent==='内部存储');
  check(await p.locator('#paste-bar').isVisible(),'Back preserves pending operation');await p.click('#btn-cancel-paste');
  check(await p.locator('.pending-cut').count()===0,'Cancel restores cut visuals');
  for(const operation of ['复制','移动']){
    await more(p,'notes.txt');await choose(p,operation);await p.goBack();await tile(p,'storage-0').waitFor();
    check(await p.locator('#paste-bar').isVisible()&&await p.locator('#browse-actions').isHidden(),operation+': returning Home preserves pending paste');
    check(await p.evaluate(()=>rhfilesHandleBack())===true,operation+': Home Back consumes cancellation rather than exiting');
    await p.waitForFunction(()=>document.getElementById('paste-bar').hidden);
    check(await p.evaluate(()=>rhfilesHandleBack())===false,operation+': only a later Back can leave Home');
    await storage(p);
  }
  await press(p,'notes.txt');await row(p,'中文 文件.txt').click();await p.click('[data-action="cut"]');
  await p.evaluate(()=>window.__model.failPath='/storage/emulated/0/中文 文件.txt');await row(p,'备份').click();await p.click('#btn-paste');await p.waitForSelector('#sheet:not([hidden])');
  check((await p.locator('#paste-label').innerText()).includes('1 项'),'Partial move retains failed sources for retry');
  check((await p.locator('#sheet-panel').innerText()).includes('权限不足'),'Per-file errors visible');await choose(p,'关闭');await p.click('#btn-cancel-paste');await storage(p);
  check(await row(p,'中文 文件.txt').count()===1,'Failed move leaves source');
  check(await row(p,'notes.txt').count()===0,'Successful move removes source');
  await more(p,'中文 文件.txt');await choose(p,'删除');await p.goBack();await p.waitForFunction(()=>document.getElementById('sheet').hidden);
  check(await p.evaluate(()=>!window.__model.calls.some(c=>c.cmd==='delete_entries')),'Back dismissing confirmation never deletes');
  await more(p,'中文 文件.txt');await choose(p,'重命名');await p.locator('.sheet-form input').fill('改名.txt');await p.locator('.sheet-form button[type=submit]').click();await row(p,'改名.txt').waitFor();
  check(true,'Rename refreshes directory');
  await more(p,'改名.txt');await choose(p,'删除');await choose(p,'永久删除');await p.waitForFunction(()=>document.getElementById('task-bar').hidden);
  check(await row(p,'改名.txt').count()===0,'Confirmed deletion removes selected entry');
  await p.click('#btn-new');await choose(p,'文件夹');await p.locator('.sheet-form input').fill('新目录');await p.locator('.sheet-form button[type=submit]').click();await row(p,'新目录').waitFor();
  check(true,'New folder is a direct browser action');
  await more(p,'photo.jpg');await choose(p,'复制');await row(p,'新目录').click();await p.waitForFunction(()=>document.getElementById('title').textContent==='新目录');
  await p.click('#btn-new');await choose(p,'文件夹');await p.locator('.sheet-form input').fill('复制目标');await p.locator('.sheet-form button[type=submit]').click();await row(p,'复制目标').waitFor();
  check(await p.locator('#paste-bar').isVisible(),'Creating a folder via bottom bar during copy preserves pending clipboard');
  await row(p,'复制目标').click();await p.click('#btn-paste');await p.waitForFunction(()=>document.getElementById('task-bar').hidden);
  await row(p,'photo.jpg').waitFor();check(await p.locator('#paste-bar').isHidden(),'Pending copy can be pasted into a newly created folder');
  await storage(p);
  await more(p,'Download');await choose(p,'添加到收藏');await home(p);await tile(p,'favorites').click();await row(p,'Download').waitFor();
  check(true,'Favorites are reachable from Home');await p.reload();await tile(p,'favorites').click();await row(p,'Download').waitFor();check(true,'Favorites survive reload');
  await row(p,'Download').click();await p.waitForSelector('#filelist .name');await p.click('#btn-search');await p.locator('#search-input').fill('report');await p.waitForSelector('#filelist .name');
  check(await p.locator('#search-scope').innerText()==='当前文件夹','Folder search defaults local');
  check(await p.evaluate(()=>!window.__model.calls.some(c=>c.cmd==='search_files')),'Local search needs no global index');
  await p.click('#search-scope');await p.waitForFunction(()=>window.__model.calls.some(c=>c.cmd==='search_files'));check(true,'Global search is explicit');
  await p.click('#btn-search-close');await p.waitForFunction(()=>document.getElementById('title').textContent==='Download');check(true,'Closing search restores source');
  await storage(p);await p.click('#btn-sort');await choose(p,'大小（大到小）');await press(p,'movie.mp4');
  check((await p.locator('.selected .name').innerText())==='movie.mp4','Selection follows paths after sorting');await p.click('#sel-close');
  await row(p,'DCIM').click();await p.waitForSelector('#filelist .name');await p.click('#btn-view');await choose(p,'网格');await p.waitForSelector('.cell');
  const cells=await p.locator('.cell').evaluateAll(ns=>ns.slice(0,4).map(n=>({x:n.offsetLeft,y:n.offsetTop,w:n.offsetWidth,h:n.offsetHeight})));
  check(cells[0].y===cells[1].y&&cells[1].x>=cells[0].x+cells[0].w,'Grid cells are side-by-side');
  check(cells[3].y>=cells[0].y+cells[0].h,'Grid row height matches virtualization');
  check(await p.locator('.cell').count()<80,'1000-entry directory is virtualized');
  await p.locator('#filelist').evaluate(e=>{e.scrollTop=12000;});await p.waitForTimeout(120);check(await p.locator('.cell').count()<80,'Scrolling stays bounded');
  await p.evaluate(()=>{window.__retainedRow=document.querySelector('.cell:nth-child(10)');document.getElementById('filelist').scrollTop+=4;});await p.waitForTimeout(80);
  check(await p.evaluate(()=>window.__retainedRow.isConnected),'Scrolling retains existing rows and decoded thumbnails');
  await p.click('#btn-overflow');await choose(p,'设置');await p.waitForSelector('#tool-settings:not([hidden])');await p.goBack();await p.waitForSelector('.cell');
  check(await p.locator('#filelist').evaluate(e=>e.scrollTop>10000),'Returning from Settings to a large directory restores scroll position');
  await p.locator('#filelist').evaluate(e=>{e.scrollTop=0;});await p.waitForTimeout(80);await capture(p,'plus-grid');
  await home(p);await tile(p,'image').click();await p.waitForSelector('#filelist .name');check(await p.evaluate(()=>window.__model.calls.some(c=>c.cmd==='browse_library_folders'&&c.args.category==='image')),'Image category invokes folder-grouped library');
  check(await row(p,'DCIM').count()===1 && await row(p,'photo.jpg').count()===0,'Image category starts with actual parent folders, not a flat file list');
  await p.evaluate(()=>{window.__model.delay={cmd:'list_dir',path:'/storage/emulated/0/DCIM'};});
  await row(p,'DCIM').click();await p.waitForFunction(()=>!!window.__model.release);
  check(await p.evaluate(()=>{
    const list=document.getElementById('filelist');
    return list.inert&&!list.hidden&&list.textContent.includes('DCIM')&&document.getElementById('placeholder').hidden;
  }),'Category navigation keeps the old album inert and populated during directory I/O');
  await p.evaluate(()=>{window.__model.delay=null;window.__model.release();});
  await p.locator('#filelist [data-kind="image"]').first().waitFor();check(await p.locator('#title').innerText()==='图片 · DCIM','Album opens the same media type within one folder');
  check(await p.locator('#filelist').evaluate(el=>!el.inert&&!el.hidden),'Album unlocks after rows become available');
  await p.evaluate(()=>rhfilesHandleBack());await row(p,'DCIM').waitFor();
  await home(p);await p.evaluate(()=>window.__model.index=false);await tile(p,'audio').click();await p.getByRole('button',{name:'建立索引',exact:true}).waitFor();check(true,'No index has actionable empty state');
  await home(p);await tile(p,'settings').click();await p.waitForSelector('#tool-settings:not([hidden])');check((await p.locator('#permissions').innerText()).includes('已获得'),'Settings reports permissions');
  await p.click('[data-settings-section="about"]');await p.click('#project-license summary');
  await p.waitForFunction(()=>document.getElementById('project-license-text').textContent.includes('END OF TERMS AND CONDITIONS'));
  check((await p.locator('#project-notice-text').innerText()).includes('RailgunHamster')&&(await p.locator('#project-notice-text').innerText()).includes('RHFiles'),'About displays bundled original-project attribution');
  check((await p.locator('#project-license-text').innerText()).includes('Version 2.0, January 2004'),'The full standard Apache-2.0 license is readable offline');
  await p.locator('[data-settings-panel="about"] details').filter({has:p.locator('#btn-refresh-logs')}).locator('summary').click();await p.click('#btn-refresh-logs');await p.waitForFunction(()=>document.getElementById('log-view').textContent.includes('fixture ready'));check(true,'Diagnostics work inside the About settings category');
  await p.click('[data-settings-section="display"]');await p.click('#btn-theme');await p.waitForFunction(()=>document.documentElement.dataset.theme==='dark');check(true,'Theme can change');
  await home(p);await capture(p,'plus-dark');await tile(p,'server').click();
  await p.locator('#server-shares').getByText('尚未添加共享目录。').waitFor();
  check(await p.locator('#btn-server-toggle').isDisabled(),'No implicit whole-phone share on first launch');
  await p.click('#btn-server-roots');await choose(p,'浏览文件夹');
  await choose(p,'内部存储');await choose(p,'Download');await choose(p,'使用此文件夹');await choose(p,'保存');
  await p.locator('#server-shares strong').getByText('Download').waitFor();
  await p.click('#btn-server-roots');await choose(p,'浏览文件夹');
  await choose(p,'内部存储');await choose(p,'Music');await choose(p,'使用此文件夹');await choose(p,'保存');
  await p.locator('#server-shares strong').getByText('Music').waitFor();
  check(await p.locator('.server-share-row').count()===2,'Folder picker saves multiple named shares');
  await p.click('#btn-server-toggle');await choose(p,'取消');check(await p.evaluate(()=>!window.__model.server),'LAN server requires confirmation');
  await p.click('#btn-server-toggle');await choose(p,'启动');await p.waitForFunction(()=>document.getElementById('server-status').textContent.includes('192.0.2.1'));check(true,'Server address visible');
  await p.getByRole('button',{name:'移除共享目录 Music'}).click();
  await p.locator('#server-status').getByText('下方保存的目录会在下次启动时应用。',{exact:false}).waitFor();
  check(await p.evaluate(()=>window.__model.activeShares.length===2),'Active sharing is unchanged until the next start');
  await p.click('#btn-server-toggle');await p.waitForFunction(()=>!window.__model.server);check(true,'Server can stop');
  await home(p);await tile(p,'usage').click();await p.click('#btn-scan');await p.waitForFunction(()=>document.getElementById('scan-result').textContent.includes('1.0 KB'));check(true,'Dedicated storage analysis works');
  check(errors.length===0,'No uncaught errors: '+errors.join(';'));await context.close();
  {
    const {context,page:p,errors}=await pageFor();await tile(p,'storage-0').waitFor();await storage(p);
    await p.evaluate(()=>{window.__model.delay={cmd:'list_dir',path:'/storage/emulated/0/Download'};});
    await row(p,'Download').click();await p.waitForFunction(()=>!!window.__model.release);
    check(await p.evaluate(()=>{
      const list=document.getElementById('filelist');
      return list.inert&&!list.hidden&&list.textContent.includes('notes.txt')&&document.getElementById('placeholder').hidden;
    }),'Pending local folder holds the previous list without allowing stale input');
    await p.locator('#folder-loading').waitFor({state:'visible',timeout:3000});
    check(await p.locator('#filelist').evaluate(el=>!el.hidden&&el.inert&&el.textContent.includes('notes.txt')),'Slow listing shows progress without replacing the old rows');
    await home(p);await p.evaluate(()=>{window.__model.delay=null;window.__model.release();});await p.waitForTimeout(80);
    check(await p.locator('#home').isVisible()&&await p.locator('#filelist').isHidden()&&!await p.locator('#folder-loading').count()&&await p.locator('#filelist').evaluate(el=>!el.inert),'Late directory response cannot replace Home');
    await storage(p);await more(p,'notes.txt');await choose(p,'复制');await row(p,'备份').click();
    await p.evaluate(()=>window.__model.reject='copy_entries');await p.click('#btn-paste');await p.waitForFunction(()=>document.getElementById('task-bar').hidden);
    check(await p.locator('#paste-bar').isVisible(),'Rejected transfer preserves clipboard for retry');
    check((await p.locator('#toast').innerText()).includes('fixture failure'),'Rejected transfer surfaces backend reason');
    await p.evaluate(()=>{window.__model.reject=null;window.__model.delay={cmd:'copy_entries'};});await p.click('#btn-paste');await p.waitForFunction(()=>!!window.__model.release);
    await home(p);check(await p.locator('#task-bar').isVisible(),'Active task remains visible while browsing elsewhere');
    await p.evaluate(()=>{window.__model.delay=null;window.__model.release();});await p.waitForFunction(()=>document.getElementById('task-bar').hidden);
    check(await p.locator('#home').isVisible(),'Task completion does not yank navigation back to destination');
    await p.click('#btn-search');await p.evaluate(()=>window.__model.delay={cmd:'search_files'});await p.locator('#search-input').fill('notes');
    await p.waitForFunction(()=>window.__model.calls.some(c=>c.cmd==='search_files'));
    await p.evaluate(()=>{window.__oldSearch=window.__model.release;window.__model.delay=null;});await p.locator('#search-input').fill('photo');await p.waitForSelector('#filelist .name');
    await p.evaluate(()=>window.__oldSearch());await p.waitForTimeout(100);
    check((await p.locator('#filelist .name').allTextContents()).every(n=>n.includes('photo')),'Older search response cannot replace newer results');
    check(errors.length===0,'Race and failure paths have no uncaught errors');await context.close();
  }
  {
    const {context,page:p,errors}=await pageFor();await tile(p,'storage-0').waitFor();
    await p.evaluate(()=>{window.__nativeCalls=[];window.RHFilesNative={postMessage(message){const request=JSON.parse(message);window.__nativeCalls.push(request);queueMicrotask(()=>this.onmessage({data:JSON.stringify({id:request.id,result:true})}));}};});
    // Use a format without an internal reader to exercise Android open-with.
    await p.evaluate(()=>{const entries=window.__model.fs['/storage/emulated/0/Download'];entries.push({...entries[0],name:'sample.bin',path:'/storage/emulated/0/Download/sample.bin'});});
    await storage(p);await row(p,'Download').click();await row(p,'sample.bin').click();
    check(await p.evaluate(()=>window.__nativeCalls.some(c=>c.command==='open'&&c.args.path.endsWith('/sample.bin'))),'Unknown binary format delegates to Android open-with');
    await more(p,'report.pdf');await choose(p,'分享');
    check(await p.evaluate(()=>window.__nativeCalls.some(c=>c.command==='share'&&c.args.path.endsWith('/report.pdf'))),'Share delegates to native Android chooser bridge');
    await home(p);await tile(p,'settings').click();await p.click('#btn-theme');
    check(await p.evaluate(()=>window.__nativeCalls.some(c=>c.command==='theme'&&c.args.dark===true)),'Theme changes update native system-bar appearance');
    check(errors.length===0,'Native-bridge frontend paths have no errors (bridge mocked)');await context.close();
  }
  for(const options of [{denied:true},{partial:true},{viewport:{width:320,height:640}},{viewport:{width:800,height:1000}}]){
    const {context,page:p,errors}=await pageFor(options);
    if(options.denied){
      await p.waitForSelector('.blocked');check(await p.locator('#filelist').isHidden(),'Permission gate replaces fake empty folder');
      await p.evaluate(()=>window.__model.denied=false);await choose(p,'重新检查');await tile(p,'storage-0').waitFor();check(true,'Permission retry recovers Home');
    }else{
      await tile(p,'storage-0').waitFor();
      if(options.partial)check(await p.locator('#banner').isVisible(),'Partial permission warning persists');
      else{
        check(await p.evaluate(()=>document.documentElement.scrollWidth===innerWidth),'No horizontal Home overflow at '+options.viewport.width);
        await tile(p,'storage-0').click();await p.waitForSelector('#filelist .name');await press(p,'notes.txt');
        check(await p.locator('#selection-bar').isVisible()&&await p.locator('#selection-bar').evaluate(e=>e.scrollWidth<=e.clientWidth),'Visible selection toolbar fits '+options.viewport.width);await capture(p,'plus-'+options.viewport.width);
      }
    }
    check(errors.length===0,'Responsive/permission scenario has no errors');await context.close();
  }
  {
    const {context,page:p,errors}=await pageFor({nativeV2:true});await tile(p,'remote').waitFor();
    check(await p.locator('.home-tile').count()===19,'Native v2 exposes only wired feature pages including APK packages');await capture(p,'features-home');
    await tile(p,'image').click();await p.waitForSelector('#filelist .name');check(await p.evaluate(()=>window.__model.nativeCalls.some(c=>c.command==='media.library')),'Media categories use the live Android media query');
    await home(p);await tile(p,'providers').click();await choose(p,'授权文件夹 / 外置存储');await row(p,'云端.bin').waitFor();
    check((await p.locator('#crumbs').innerText()).includes('授权文件夹') || (await p.locator('#crumbs').innerText()).includes('云端'),'Provider URI is not split into fake filesystem breadcrumbs');
    await row(p,'云端.bin').click();check(await p.evaluate(()=>window.__model.nativeCalls.some(c=>c.command==='open'&&c.args.path.startsWith('content:'))),'Content URI opens through Android without a guessed path');
    await home(p);await tile(p,'remote').click();await choose(p,'添加网络位置');
    await p.locator('[name=type]').selectOption('smb');await p.locator('[name=name]').fill('家庭服务器');await p.locator('[name=host]').fill('server-home');await p.locator('[name=share]').fill('Public');await p.locator('[name=password]').fill('fixture-secret');await choose(p,'保存连接');
    await p.getByRole('button',{name:'家庭服务器',exact:true}).waitFor();
    check(!await p.evaluate(()=>JSON.stringify(localStorage).includes('fixture-secret')),'Network password never enters frontend persistence');await capture(p,'features-network');
    await home(p);await tile(p,'server').click();await choose(p,'启动 FTP 服务');
    check(await p.locator('[name=readOnly]').isChecked(),'FTP service defaults read-only');
    await p.locator('[name=trustedNetwork]').check();await choose(p,'启动 FTP');await p.waitForFunction(()=>document.getElementById('ftp-status').textContent.includes('ftp://192.0.2.1:2121/'));
    check(await p.evaluate(()=>window.__model.nativeCalls.some(c=>c.command==='ftp.start'&&c.args.trustedNetwork===true&&c.args.readOnly===true)),'FTP service requires explicit trusted-network consent');
    await choose(p,'停止 FTP 服务');check(await p.evaluate(()=>!window.__model.ftp.running),'FTP stop is wired to native service');
    await home(p);await tile(p,'apps').click();await p.getByRole('button',{name:/示例应用/}).waitFor();
    check(!(await p.locator('#tool-extra').innerText()).includes('系统组件'),'Application manager defaults to user apps');
    await p.getByRole('button',{name:/示例应用/}).click();await choose(p,'卸载（系统确认）');check(await p.evaluate(()=>window.__model.nativeCalls.some(c=>c.command==='app.action'&&c.args.action==='uninstall'&&c.args.package==='com.example.app')),'Uninstall delegates exact package to system confirmation');
    await storage(p);await more(p,'notes.txt');await choose(p,'编辑文本');await p.getByRole('textbox',{name:'文件文本'}).fill('修改后的文本');await choose(p,'保存');
    check(await p.evaluate(()=>window.__model.text==='修改后的文本'),'Text editor sends full UTF-8 content and revision');
    await more(p,'notes.txt');await choose(p,'编辑文本');await p.getByRole('textbox',{name:'文件文本'}).fill('未保存');await p.evaluate(()=>window.__model.revision='external-change');await choose(p,'保存');
    check((await p.locator('.editor').innerText()).includes('未保存：文件已被其他程序修改'),'External text modification is reported, not overwritten');
    await p.goBack();await p.getByRole('button',{name:'放弃修改',exact:true}).waitFor();check(true,'Back prompts before discarding dirty editor');await choose(p,'放弃修改');
    await row(p,'photo.jpg').click();await p.waitForSelector('.viewer');await choose(p,'放大');
    check((await p.locator('.full-media').getAttribute('style')).includes('scale(1.4)'),'Fullscreen image supports bounded zoom');await choose(p,'旋转');check((await p.locator('.full-media').getAttribute('style')).includes('rotate(90deg)'),'Image rotation is distinct from file mutation');await capture(p,'features-viewer');await choose(p,'返回文件列表');
    check(await p.locator('.viewer').count()===0,'Viewer closes and releases its container');
    await more(p,'notes.txt');await choose(p,'压缩为 ZIP');await p.locator('[name=name]').fill('备份.zip');await choose(p,'开始压缩');
    check(await p.evaluate(()=>window.__model.nativeCalls.some(c=>c.command==='job.start'&&c.args.op==='zip'&&c.args.args.level===6)),'ZIP form starts real background job with configured level');
    await home(p);await tile(p,'tasks').click();await choose(p,'暂停');await p.getByRole('button',{name:'继续',exact:true}).waitFor();check(true,'Task pause updates native task state');await choose(p,'继续');await p.getByRole('button',{name:'暂停',exact:true}).waitFor();
    check((await p.locator('#tool-extra').innerText()).includes('/s（平均）'),'Task details expose bytes and clearly labelled average speed');await capture(p,'features-tasks');
    await choose(p,'取消');await choose(p,'取消任务');await p.waitForFunction(()=>document.getElementById('tool-extra').textContent.includes('已取消'));check(await p.getByRole('button',{name:/重试未完成项|重新提交/}).count()===0,'Terminal tasks are shown without replay controls');
    await home(p);await tile(p,'trash').click();await p.getByRole('button',{name:'已删除.txt 的更多操作',exact:true}).click();await choose(p,'恢复原位置');
    check(await p.evaluate(()=>window.__model.nativeCalls.some(c=>c.command==='job.start'&&c.args.op==='restore'&&c.args.args.ids[0]==='trash-1')),'Trash restore uses stored identity, not an arbitrary target path');
    await home(p);await tile(p,'providers').click();await choose(p,'从系统网盘导入文件');await p.waitForSelector('#paste-bar:not([hidden])');
    check((await p.locator('#paste-label').innerText()).includes('待复制 1 项'),'System picker returns a pending import, never silently copies');
    check(errors.length===0,'New native-feature UI flows have no uncaught errors: '+errors.join(';'));await context.close();
  }
  {
    const {context,page:p,errors}=await pageFor({nativeV3:true});await tile(p,'storage-0').waitFor();
    check(await p.evaluate(()=>api.nativeBackAvailable() && history.length===2),'Native Back mode does not add WebView history sentinels');
    check(await p.evaluate(()=>rhfilesHandleBack())===false,'Only Home permits native exit');
    await p.evaluate(()=>{window.__homeTile=document.querySelector('[data-tile="storage-0"]');window.dispatchEvent(new Event('rhfiles-storage-changed'));});
    await p.waitForTimeout(150);
    check(await p.evaluate(()=>window.__homeTile===document.querySelector('[data-tile="storage-0"]')),'Unchanged Home refresh preserves touch targets instead of canceling drawer gestures');
    await p.click('.home-note button');
    check(await p.evaluate(()=>window.__homeTile===document.querySelector('[data-tile="storage-0"]')),'Index-state changes update Home captions without replacing gesture targets');
    const touch=await context.newCDPSession(p);
    async function swipe(x1,y1,x2,y2){
      await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:x1,y:y1}]});
      for(let i=1;i<=8;i++)await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x1+(x2-x1)*i/8,y:y1+(y2-y1)*i/8}]});
      await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    }
    await swipe(45,270,260,275);check(await p.locator('#drawer').isVisible(),'Right swipe opens Home drawer');
    check(await p.evaluate(()=>rhfilesHandleBack())===true,'Back consumes the drawer close');await p.locator('#drawer').waitFor({state:'hidden'});check(true,'Back closes drawer without exiting Home');
    await swipe(45,270,260,275);await swipe(250,270,50,275);await p.locator('#drawer').waitFor({state:'hidden'});check(true,'Left swipe closes drawer');
    await swipe(70,600,75,350);check(!await p.locator('#drawer').isVisible(),'Vertical Home scrolling never opens drawer');
    async function shortSlowSwipe(x1,x2){await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:x1,y:270}]});for(let i=1;i<=8;i++){await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x1+(x2-x1)*i/8,y:270}]});await p.waitForTimeout(50);}await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await p.waitForTimeout(230);}
    await shortSlowSwipe(30,100);check(await p.locator('#drawer').isVisible(),'Slow drag past one fifth snaps drawer fully open');
    await shortSlowSwipe(240,170);check(!await p.locator('#drawer').isVisible(),'Slow drag past one fifth snaps drawer fully closed');
    await tile(p,'storage-0').click();await row(p,'notes.txt').waitFor();
    await p.evaluate(()=>{
      window.__redraws=0;window.__hides=0;window.__permissionsBefore=window.__model.calls.filter(c=>c.cmd==='get_permission_status').length;
      new MutationObserver(records=>{for(const r of records){if(r.type==='childList')window.__redraws++;if(r.type==='attributes'&&r.oldValue===null)window.__hides++;}})
        .observe(document.getElementById('filelist'),{childList:true,attributes:true,attributeFilter:['hidden'],attributeOldValue:true});
    });
    for(let i=0;i<5;i++){await p.evaluate(()=>window.dispatchEvent(new Event('rhfiles-storage-changed')));await p.waitForTimeout(100);}
    check(await p.evaluate(()=>window.__hides===0&&window.__redraws===0),'Unchanged storage notifications keep the existing list DOM');
    await p.evaluate(()=>{window.dispatchEvent(new Event('rhfiles-locations-changed'));});
    await p.waitForTimeout(250);
    check(await p.evaluate(()=>window.__hides===0&&window.__redraws===0),'Peer updates on resume keep the internal storage rows mounted');
    check(await p.evaluate(()=>window.__model.calls.filter(c=>c.cmd==='get_permission_status').length===window.__permissionsBefore),'Storage notification never re-enters the write-based permission probe');
    await press(p,'notes.txt');
    await p.evaluate(()=>{window.__model.fs['/storage/emulated/0'].push({name:'added.txt',path:'/storage/emulated/0/added.txt',kind:'document',isDir:false,size:17});window.dispatchEvent(new Event('rhfiles-storage-changed'));});
    await row(p,'added.txt').waitFor();check((await p.locator('.selected .name').innerText())==='notes.txt','Changed listing preserves selected paths');
    check(await p.evaluate(()=>window.__hides===0),'Changed listing refresh never displays a blank loading screen');
    await p.evaluate(async()=>{window.__model.denied=true;await androidFeatures.onResume();});
    check(await p.locator('#banner').isVisible() && await p.locator('#filelist').isVisible(),'Real resume updates permission warning without hiding the listing');
    await p.evaluate(async()=>{window.__model.denied=false;await androidFeatures.onResume();});
    check(!await p.locator('#banner').isVisible(),'Restored permission clears the warning');
    await p.click('#sel-close');await row(p,'DCIM').click();await p.waitForSelector('#filelist .name');
    check(await p.evaluate(()=>rhfilesHandleBack())===true,'Folder Back is consumed by the app');await row(p,'DCIM').waitFor();
    check(await p.locator('#title').innerText()==='内部存储','Folder Back follows the actual parent');
    await p.evaluate(()=>rhfilesHandleBack());await tile(p,'settings').waitFor();
    await tile(p,'settings').click();await p.waitForSelector('#tool-settings:not([hidden])');
    await p.evaluate(()=>rhfilesHandleBack());await tile(p,'storage-0').waitFor();
    check(await p.evaluate(()=>rhfilesHandleBack())===false,'Settings returns to Home before another Back can exit');
    check(errors.length===0,'Gesture/back/refresh regressions have no uncaught errors');await context.close();
  }
  }
  {
    const {context,page:p,errors}=await pageFor({nativeV3:true,nativeUpdates:true});
    await tile(p,'settings').click();await p.click('[data-settings-section="updates"]');await p.locator('#update-check').waitFor();
    check(await p.evaluate(()=>{
      const card=document.querySelector('#app-updates .update-summary');
      return card?.contains(document.getElementById('update-check'))&&
        !!card.querySelector('section + section button')&&card.getBoundingClientRect().top<document.querySelector('.update-form').getBoundingClientRect().top;
    }),'APK and plugin controls share one card before update configuration');
    await p.locator('.update-summary [role=status]').filter({hasText:'插件版本 6'}).waitFor();
    await p.screenshot({path:path.join(output,'android-updates-combined.png'),fullPage:true});
    check(await p.evaluate(()=>__model.updateRequests===0),'Disabled auto-check makes no network request at startup or opening Settings');
    check(await p.locator('[name=source]').inputValue()==='cnb'&&await p.locator('#update-cnb-field').isVisible()&&!await p.locator('#update-github-field').isVisible(),'CNB is the default provider and only its repository field is visible');
    check(await p.locator('#update-family-fields').count()===0&&await p.locator('[name=source] option').count()===2,'Home-server update selector and address fields are removed');
    await p.selectOption('[name=source]','github');check(await p.locator('#update-github-field').isVisible()&&!await p.locator('#update-cnb-field').isVisible(),'GitHub remains independently selectable');
    await p.selectOption('[name=source]','cnb');await p.click('#update-save');await p.waitForFunction(()=>__model.updates.config.source==='cnb');
    check(await p.evaluate(()=>__model.updates.config.cnb==='https://cnb.cool/railgunhamster/RHFiles'),'CNB repository is included when saving update settings');
    await p.click('#update-check');await p.locator('#update-download:not([hidden])').waitFor();
    check(await p.evaluate(()=>__model.updateRequests===1),'Manual check works even with automatic checking disabled');
    check(await p.evaluate(()=>{const a=document.getElementById('update-actions'),n=document.getElementById('update-pending-notes');return !!(a.compareDocumentPosition(n)&Node.DOCUMENT_POSITION_FOLLOWING)&&a.getBoundingClientRect().bottom<=n.getBoundingClientRect().top;}),'Update actions stay visually and structurally above pending notes when an update exists');
    check((await p.locator('#update-notes').innerText()).includes('\n2. 第二行 <img') && await p.locator('#update-notes img').count()===0,'Update notes number entries, preserve line breaks and never inject HTML');
    check(!(await p.locator('#update-notes').innerText()).includes('旧版不应'),'Pending update notes do not expand accumulated historical releases');
    check(await p.locator('#update-history-recent details').count()===1,'Only the single latest installed version is featured');
    check(await p.locator('#update-history-older details').count()===10,'The older log contains only its first ten-record page');
    await p.locator('#update-history-recent details').first().locator('summary').click();
    const checksBeforePaging=await p.evaluate(()=>__model.updateRequests);
    await p.click('#update-history-next');
    check(await p.locator('#update-history-older details').count()===10&&await p.locator('.release-log-pagination output').innerText()==='2/3','The second history page contains ten earlier versions');
    await p.click('#update-history-next');
    check(await p.locator('#update-history-older details').count()===4&&await p.locator('.release-log-pagination output').innerText()==='3/3','The last history page shows only its remaining four versions');
    check(await p.locator('#update-history-next').isDisabled(),'The final history page cannot advance');
    check(await p.evaluate(before=>!document.querySelector('#update-history-recent details').open&&__model.updateRequests===before,checksBeforePaging),'Paging preserves recent expansion and makes no update request');
    await p.evaluate(()=>RHFilesAPI.invoke('updates.history.page.set',{page:1}));
    check((await p.evaluate(()=>RHFilesAPI.invoke('updates.history.state'))).page===1,'History pagination has the same command API as its UI');
    await p.click('#update-download');check(await p.locator('#update-progress').isVisible(),'Downloading exposes byte progress');
    check(await p.evaluate(()=>!!(document.getElementById('update-actions').compareDocumentPosition(document.getElementById('update-pending-notes'))&Node.DOCUMENT_POSITION_FOLLOWING)),'Downloading never moves actions below release notes');
    check(await p.locator('#update-state').innerText().then(t=>t.includes('/s')),'APK download shows speed');
    await p.click('#update-cancel');await p.locator('#update-download:not([hidden])').waitFor();
    check(await p.locator('#update-state').innerText().then(t=>t.includes('已取消')),'Cancel download is visible and retryable');
    check(await p.locator('[name=family],[name=connectionId],[name=smbPassword]').count()===0,'Removed update fields cannot revive an SMB update connection');
    await p.evaluate(()=>__model.updateFail=true);await p.click('#update-check');
    await p.waitForFunction(()=>document.getElementById('update-state').textContent.includes('HTTP 403'));
    check(await p.locator('#update-state.danger').isVisible(),'Update failure cause is readable beside update controls');
    await p.evaluate(()=>{__model.updateFail=false;__model.installPermission=true;});await p.click('#update-check');await p.click('#update-download');
    await p.evaluate(()=>{__model.updates.state='ready';__model.updates.bytes=2000;});
    try{await p.waitForFunction(()=>__model.nativeCalls.filter(c=>c.command==='update.install').length>=1);}catch(error){console.error(await p.evaluate(()=>({state:__model.updates,calls:__model.nativeCalls.slice(-10),toast:document.getElementById('toast').textContent,ui:document.getElementById('update-state').textContent})));throw error;}
    await p.waitForTimeout(900);
    check(await p.evaluate(()=>__model.nativeCalls.filter(c=>c.command==='update.install').length===1),'Completed user-requested download opens installation once, not every poll');
    check(!await p.locator('#update-check').isDisabled(),'Ready APK does not lock manual update checking');
    check(await p.locator('#update-cancel').isVisible(),'Ready APK can be canceled after returning from an installer');
    await p.click('#update-cancel');await p.locator('#update-download:not([hidden])').waitFor();check(await p.locator('#update-state').innerText().then(t=>t.includes('已取消')),'Canceling ready state restores an explicit retry path');
    await p.evaluate(()=>__model.installFail=true);await p.click('#update-download');await p.evaluate(()=>__model.updates.state='ready');await p.waitForFunction(()=>document.getElementById('update-state').textContent.includes('1020'));
    check(await p.locator('#update-state.danger').isVisible(),'Native install failure refreshes persisted status instead of leaving Ready without a reason');await p.waitForTimeout(900);check(await p.evaluate(()=>__model.nativeCalls.filter(c=>c.command==='update.install').length===2),'Failed installation does not loop automatic retries');
    await p.screenshot({path:path.join(output,'android-updates.png'),fullPage:true});
    check(errors.length===0,'Android update UI has no uncaught errors');await context.close();
  }
  {
    const {context,page:p,errors}=await pageFor({nativeV3:true,nativePlayback:true});
    await tile(p,'storage-0').click();await row(p,'movie.mp4').click();
    await p.waitForFunction(()=>__model.nativeCalls.some(c=>c.command==='media.play'));
    check(await p.evaluate(()=>__model.nativeCalls.find(c=>c.command==='media.play').args.path.endsWith('/movie.mp4')),'Video taps use the native Media3 player when available');
    check(await p.locator('#sheet video').count()===0,'Native playback never stretches a WebView fallback play icon');
    await row(p,'photo.jpg').click();await p.locator('.image-viewer').waitFor();
    check(await p.locator('.image-viewer .media-icon-btn').evaluateAll(buttons=>buttons.length>0&&buttons.every(b=>b.querySelector('svg')&&b.getAttribute('aria-label'))),'Image viewer provides accessible icon controls');
    await p.getByRole('button',{name:'放大',exact:true}).click();
    check((await p.locator('.full-media').getAttribute('style')).includes('scale(1.4)'),'Photo zoom is independent of its toolbar');
    await p.getByRole('button',{name:'适应',exact:true}).click();
    check((await p.locator('.full-media').getAttribute('style')).includes('scale(1)'),'Fit resets image zoom');
    await p.setViewportSize({width:275,height:610});
    check(await p.locator('.viewer-toolbar .media-icon-btn').evaluateAll(nodes=>{const r=nodes.map(n=>n.getBoundingClientRect());return r.length===6&&r.every(n=>Math.abs(n.y-r[0].y)<2 && n.right<=innerWidth);}), 'Photo controls stay in one row at 275 CSS pixels');
    await capture(p,'immersive-image-viewer');check(errors.length===0,'Native playback routing has no frontend exceptions');await context.close();
  }
  {
    const {context,page:p,errors}=await pageFor();await tile(p,'storage-0').waitFor();await storage(p);await row(p,'Download').click();await row(p,'report.pdf').waitFor();
    await p.click('#btn-menu');await p.click('#nav-history');await p.locator('.visit-history-open').first().waitFor();
    let entries=(await p.evaluate(()=>RHFilesAPI.invoke('history.list'))).entries;const download=entries.find(e=>e.path.endsWith('/Download'));
    check(entries.length===2&&entries[0].id===download.id,'History lists successful folder visits newest first');
    await p.reload();await p.waitForFunction(()=>typeof RHFilesAPI!=='undefined'&&!!window.rhfilesPane?.snapshot().ready);
    check((await p.evaluate(()=>RHFilesAPI.invoke('history.list'))).entries.length===2,'Browsing history persists across an app page restart');
    await p.evaluate(id=>RHFilesAPI.invoke('history.open',{id}),download.id);await row(p,'report.pdf').waitFor();
    check((await p.evaluate(()=>RHFilesAPI.invoke('history.list'))).entries.length===2,'Opening a history record reuses navigation and deduplicates the visit');
    await p.evaluate(()=>RHFilesAPI.invoke('navigation.open',{path:'/storage/emulated/0/Download',label:'测试下载位置'}));
    check((await p.evaluate(()=>RHFilesAPI.invoke('history.list'))).entries[0].label==='测试下载位置','History preserves the visible name of a named storage or shortcut');
    await p.evaluate(()=>RHFilesAPI.invoke('navigation.open',{path:'/storage/emulated/0/missing-qa-folder'}).catch(()=>null));
    check((await p.evaluate(()=>RHFilesAPI.invoke('history.list'))).entries.length===2,'Failed navigation is never added as a visit');
    await p.evaluate(()=>RHFilesAPI.invoke('navigation.tool',{tool:'history'}));
    await p.evaluate(id=>RHFilesAPI.invoke('history.remove',{id}),download.id);
    check(await p.locator('.visit-history-row').count()===1,'Removing a history entry updates the same UI as its command API');
    await p.getByRole('button',{name:'清空记录',exact:true}).click();await choose(p,'取消');
    check(await p.locator('.visit-history-row').count()===1,'Canceling Clear History preserves records');
    await p.getByRole('button',{name:'清空记录',exact:true}).click();await p.locator('#sheet').getByRole('button',{name:'清空记录',exact:true}).click();
    check(await p.locator('.visit-history-row').count()===0&&await p.evaluate(()=>!!__model.fs['/storage/emulated/0/Download'].find(e=>e.name==='report.pdf')),'Clearing visits never deletes files or folders');
    check(errors.length===0,'History navigation and confirmation have no frontend errors');await context.close();
  }
  for(const width of [400,1280]){
    const {context,page:p,errors}=await pageFor({viewport:{width,height:900}});await tile(p,'storage-0').waitFor();
    await tile(p,'storage-0').click();await row(p,'DCIM').click();await row(p,'photo0.jpg').click();await p.locator('.image-viewer').waitFor();
    const cdp=await context.newCDPSession(p),x=width/2,y=450,distance=width===400?32:48;
    async function drag(dx,dy=0,{cancel=false}={}){
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y,id:1}]});
      for(let i=1;i<=4;i++){await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+dx*i/4,y:y+dy*i/4,id:1}]});await p.waitForTimeout(35);}
      if(dx&&dy===0&&Math.abs(dx)>8)check(await p.locator('.gallery-track').evaluate(e=>Math.abs(new DOMMatrixReadOnly(getComputedStyle(e).transform).m41)>1),'The image track follows the finger before release at '+width+'px');
      await p.waitForTimeout(140);await cdp.send('Input.dispatchTouchEvent',{type:cancel?'touchCancel':'touchEnd',touchPoints:[]});await p.waitForTimeout(300);
    }
    await drag(-distance);check((await p.locator('.viewer-info').innerText()).startsWith('2 /'),'A short slow swipe advances on '+width+'px without a large screen-relative drag');
    await drag(distance);check((await p.locator('.viewer-info').innerText()).startsWith('1 /'),'The same short reverse swipe returns at '+width+'px');
    await drag(distance);
    const wrapped=await p.evaluate(()=>RHFilesAPI.invoke('gallery.state'));
    check(wrapped.count>1&&wrapped.index===wrapped.count-1,'Swiping back from the first image wraps to the last at '+width+'px');
    await drag(-distance);check((await p.locator('.viewer-info').innerText()).startsWith('1 /'),'Swiping forward from the last image wraps to the first at '+width+'px');
    await drag(-8);check((await p.locator('.viewer-info').innerText()).startsWith('1 /'),'Small tap jitter does not turn pages at '+width+'px');
    await drag(0,90);check((await p.locator('.viewer-info').innerText()).startsWith('1 /'),'Vertical movement does not turn pages at '+width+'px');
    await drag(-distance,0,{cancel:true});check((await p.locator('.viewer-info').innerText()).startsWith('1 /'),'A system-canceled gesture never turns a page at '+width+'px');
    if(await p.locator('.image-viewer').evaluate(e=>e.classList.contains('chrome-hidden'))){await p.mouse.click(x,y);await p.waitForTimeout(270);}
    await p.getByRole('button',{name:'放大',exact:true}).click();await drag(-90,10);
    check((await p.locator('.viewer-info').innerText()).startsWith('1 /'),'Dragging a zoomed image pans without changing files at '+width+'px');
    check(await p.locator('.gallery-page').count()<=3&&errors.length===0,'Phone/tablet gesture changes preserve bounded pages without frontend errors');await context.close();
  }
  {
    const {context,page:p,errors}=await pageFor({viewport:{width:1280,height:900}});await tile(p,'storage-0').waitFor();
    check(await p.locator('body.wide-layout').count()===1&&await p.locator('#drawer').isVisible(),'Tablet uses persistent navigation');
    check(await p.locator('#app').evaluate(e=>e.getBoundingClientRect().left>=232),'Tablet content does not overlap navigation');
    await tile(p,'settings').click();await p.click('[data-settings-section="storage"]');check(await p.locator('#btn-permission').isVisible()&&!await p.locator('#btn-theme').isVisible(),'Settings categories expose only their own controls');await capture(p,'tablet-settings');
    await p.evaluate(()=>window.dispatchEvent(new CustomEvent('rhfiles-window-layout',{detail:{hinge:{separating:true,orientation:'vertical',bounds:{left:.48,right:.52,top:0,bottom:1}}}})));
    check(await p.locator('#app').evaluate(e=>e.getBoundingClientRect().left>=innerWidth*.52),'Unfolded display keeps interactive content clear of a vertical hinge');await capture(p,'folded-settings');
    await p.evaluate(()=>window.dispatchEvent(new CustomEvent('rhfiles-window-layout',{detail:{}})));await p.setViewportSize({width:360,height:800});
    await p.waitForFunction(()=>!document.body.classList.contains('wide-layout'));
    check(await p.locator('body.wide-layout').count()===0&&await p.locator('#btn-menu').isVisible(),'Folding or split-screen returns to compact navigation without resetting route');
    check(await p.locator('[data-settings-panel="storage"]').isVisible(),'Adaptive resize retains active settings category');
    check(errors.length===0,'Adaptive geometry has no frontend errors');await context.close();
  }
  {
    const {context,page:p,errors}=await pageFor({nativeV3:true,restoreNavigation:true});await tile(p,'downloads').click();await row(p,'report.pdf').waitFor();
    await more(p,'report.pdf');await choose(p,'复制');await p.reload();await row(p,'report.pdf').waitFor();
    check(await p.locator('#title').innerText()==='下载'&&await p.locator('#paste-bar').isVisible(),'Android recreation restores shortcut boundary and pending clipboard without replaying an operation');
    await p.click('#btn-cancel-paste');await p.evaluate(()=>rhfilesHandleBack());await tile(p,'settings').click();await p.click('[data-settings-section="storage"]');await p.reload();
    await p.waitForFunction(()=>document.getElementById('title').textContent==='设置'&&!document.querySelector('[data-settings-panel=storage]').hidden);
    check(true,'Android recreation restores active Settings category');check(errors.length===0,'Restored navigation has no uncaught errors');await context.close();
  }
  if(!process.argv.includes('--updates-only')){
    const {context,page:p,errors}=await pageFor({nativeV3:true,nativeUpdates:true});
    await tile(p,'storage-0').click();await row(p,'notes.txt').waitFor();
    await more(p,'notes.txt');const viaMore=await p.locator('#sheet .sheet-item').allTextContents();await p.evaluate(()=>rhfilesHandleBack());
    await row(p,'notes.txt').scrollIntoViewIfNeeded();await p.waitForTimeout(180);
    const bounds=await row(p,'notes.txt').boundingBox();await p.mouse.move(bounds.x+80,bounds.y+25);await p.mouse.down();await p.waitForTimeout(530);await p.mouse.up();
    check(await p.locator('#sheet').isHidden()&&(await p.locator('#sel-count').innerText())==='已选择 1 项','Long press enters selection directly without an action popup');
    await p.locator('[data-action=more]').click();const selectedActions=[...await p.locator('#sheet .sheet-item').allTextContents(),...await p.locator('#selection-bar button').allTextContents()].map(s=>s.trim());
    check(viaMore.filter(s=>!['选择','取消选择'].includes(s.trim())).every(s=>selectedActions.includes(s.trim())),'Selected-file toolbar plus More retain every applicable overflow operation');
    await p.evaluate(()=>rhfilesHandleBack());await p.locator('#sel-close').click();
    for(const name of ['photo.jpg','Download']){
      await more(p,name);const expected=(await p.locator('#sheet .sheet-item').allTextContents()).map(s=>s.trim()).filter(s=>!['选择','取消选择'].includes(s));await p.evaluate(()=>rhfilesHandleBack());await press(p,name);
      check(await p.locator('#sheet').isHidden(),'Long-press '+name+' selects without opening a menu');
      await p.locator('[data-action=more]').click();const available=[...await p.locator('#sheet .sheet-item').allTextContents(),...await p.locator('#selection-bar button').allTextContents()].map(s=>s.trim());check(expected.every(s=>available.includes(s)),'Selection keeps all applicable '+name+' operations');await p.evaluate(()=>rhfilesHandleBack());await p.locator('#sel-close').click();
    }
    await more(p,'photo.jpg');await choose(p,'设为壁纸');check(await p.evaluate(()=>__model.nativeCalls.some(c=>c.command==='image.wallpaper'&&c.args.path==='/storage/emulated/0/photo.jpg')),'Image overflow hands the original path to the native wallpaper confirmation');
    await p.evaluate(()=>__model.wallpaperFail=true);await press(p,'photo.jpg');await p.locator('[data-action=more]').click();await choose(p,'设为壁纸');check((await p.locator('#toast').innerText()).includes('没有可用的壁纸设置界面'),'Wallpaper failures are visible from the selected-file More menu');await p.locator('#sel-close').click();
    await press(p,'notes.txt');await press(p,'notes.txt');check((await p.locator('#sel-count').innerText())==='已选择 1 项'&&await p.locator('#sheet').isHidden(),'Long-pressing an already-selected file keeps it selected');
    await row(p,'photo.jpg').click();await p.locator('[data-action=more]').click();await choose(p,'添加到收藏');check(await p.evaluate(()=>{const f=JSON.parse(localStorage.getItem('rhfiles.favorites'));return f.some(x=>x.name==='notes.txt')&&f.some(x=>x.name==='photo.jpg')}),'Multi-selection can add every selected file to favorites');
    await p.locator('[data-action=more]').click();await p.evaluate(()=>localStorage.setItem('rhfiles.favorites',JSON.stringify(JSON.parse(localStorage.getItem('rhfiles.favorites')).filter(f=>f.name!=='photo.jpg'))));await choose(p,'取消收藏');check(await p.evaluate(()=>JSON.parse(localStorage.getItem('rhfiles.favorites')).every(f=>!['notes.txt','photo.jpg'].includes(f.name))),'Batch removal keeps its explicit intent if another pane changes favorites while the menu is open');await p.locator('#sel-close').click();
    const touch=await context.newCDPSession(p);
    async function drag(target,dx,{cancel=false,dy=0}={}){
      if(!await target.getAttribute('data-swipe-open'))await target.scrollIntoViewIfNeeded();await p.waitForTimeout(180);const b=await target.boundingBox(),x=b.x+Math.min(dx>0?90:240,b.width-45),y=b.y+(b.height>100?70:25);
      await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
      for(let i=1;i<=8;i++){await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+dx*i/8,y:y+dy*i/8}]});await p.waitForTimeout(18);}
      await touch.send('Input.dispatchTouchEvent',{type:cancel?'touchCancel':'touchEnd',touchPoints:[]});await p.waitForTimeout(220);
    }
    await drag(row(p,'notes.txt'),-145);
    check(await row(p,'notes.txt').getAttribute('data-swipe-open')==='true'&&await row(p,'notes.txt').locator('.entry-delete').isVisible(),'Real touchscreen left swipe reveals Delete without opening the file');
    check(await p.evaluate(()=>__model.jobs.length===0)&&await p.locator('#sheet').isHidden(),'Even a full left swipe never deletes or bypasses confirmation');
    await row(p,'notes.txt').locator('.entry-delete').click();const swipeConfirmation=await p.locator('#sheet-panel').innerText();await choose(p,'取消');
    check(await p.evaluate(()=>__model.jobs.length===0),'Canceling swipe Delete never starts a file task');
    await more(p,'notes.txt');await choose(p,'删除');check(await p.locator('#sheet-panel').innerText()===swipeConfirmation,'Swipe Delete and overflow Delete use identical confirmation');await choose(p,'取消');
    await drag(row(p,'notes.txt'),-100,{cancel:true});check(await row(p,'notes.txt').locator('.entry-delete').isHidden(),'Canceled touch closes the reveal without deleting');
    await drag(row(p,'notes.txt'),-145);check(await row(p,'notes.txt').getAttribute('data-swipe-open')==='true','Second left swipe reveals the action again');await drag(row(p,'notes.txt'),100);check(await row(p,'notes.txt').locator('.entry-delete').isHidden()&&await p.locator('#drawer').isHidden(),'Right swipe closes a revealed action instead of opening the drawer');
    await p.click('#btn-view');await choose(p,'网格');await drag(row(p,'notes.txt'),-100);
    check(await row(p,'notes.txt').locator('.entry-delete').isVisible(),'Grid files support the same swipe reveal');
    await row(p,'notes.txt').locator('.entry-delete').click();await choose(p,'移入回收站');await p.waitForFunction(()=>__model.jobs.length===1);
    check(await p.evaluate(()=>__model.jobs[0].op==='trash'&&__model.jobs[0].args.sources[0]==='/storage/emulated/0/notes.txt'),'Confirmed swipe Delete delegates to the existing native trash task');
    await p.evaluate(()=>{const j=__model.jobs[0];j.state='completed';j.completed=j.args.sources;j.outputs=[];__model.fs['/storage/emulated/0']=__model.fs['/storage/emulated/0'].filter(e=>!j.completed.includes(e.path));});await row(p,'notes.txt').waitFor({state:'detached'});
    await more(p,'photo.jpg');await choose(p,'添加到收藏');await more(p,'photo.jpg');await choose(p,'修改收藏名称');await p.locator('#sheet input').fill('旅行收藏.txt');await choose(p,'保存');
    check(await p.evaluate(()=>{const f=JSON.parse(localStorage.getItem('rhfiles.favorites'))[0];return f.name==='photo.jpg'&&f.label==='旅行收藏.txt'&&f.path==='/storage/emulated/0/photo.jpg'&&!__model.calls.some(c=>c.cmd==='rename_entry')}),'Favorite label changes never call filesystem Rename or alter original identity');
    await home(p);await tile(p,'favorites').click();await row(p,'旅行收藏.txt').waitFor();check(await row(p,'旅行收藏.txt').getAttribute('data-kind')==='image','Alias extension never changes the real file type');
    await p.click('#btn-menu');await p.waitForTimeout(240);check(await p.locator('.favorite-more').evaluate(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return e.classList.contains('icon-btn')&&s.borderTopWidth==='0px'&&s.backgroundColor==='rgba(0, 0, 0, 0)'&&s.boxShadow==='none'&&r.width===44&&r.height===44;}),'Quick Access overflow uses an unframed shared icon button with a 44px touch target');await p.screenshot({path:path.join(output,'quick-access-overflow.png')});await p.getByRole('button',{name:'旅行收藏.txt 的收藏操作',exact:true}).click();await choose(p,'修改收藏名称');await p.locator('#sheet input').fill('另一名称');await choose(p,'保存');await row(p,'另一名称').waitFor();check(true,'Drawer also supports favorite label editing');
    await p.reload();await tile(p,'favorites').click();await row(p,'另一名称').waitFor();check(true,'Favorite labels survive restart');
    await home(p);await tile(p,'settings').click();const tabs=p.locator('.settings-nav');await tabs.evaluate(e=>e.scrollLeft=e.scrollWidth);await p.waitForTimeout(150);const before=await tabs.evaluate(e=>e.scrollLeft);const b=await tabs.boundingBox();
    await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:b.x+40,y:b.y+20}]});for(let i=1;i<=10;i++)await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:b.x+40+i*20,y:b.y+20}]});await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await p.waitForTimeout(260);
    check(before>0&&await tabs.evaluate(e=>e.scrollLeft)<before&&await p.locator('#drawer').isHidden(),'Real rightward settings-tab pan scrolls tabs and never opens the drawer');
    await p.click('[data-settings-section=updates]');await p.locator('#app-changelog details').first().waitFor();
    const latest=require('../js/changelog.js').sections(bundledHistory)[0];
    const history=await p.locator('#app-changelog').innerText();check(history.includes(latest.title)&&history.includes(latest.text.split('\n').find(line=>/^1\./.test(line)))&&await p.locator('#update-history-recent details').count()===1&&await p.locator('#update-history-older details').count()===10&&await p.evaluate(()=>__model.updateRequests===0),'Offline release notes feature only the latest record and paginate all previous versions');
    await p.evaluate(()=>{__model.updates.state='latest';__model.updates.release=null;return androidUpdates.onSettings()});check(await p.locator('#app-changelog').innerText()===history,'Latest/installed state never erases release history');
    await p.evaluate(()=>{__model.updates.state='failed';__model.updates.message='offline';return androidUpdates.onSettings()});check(await p.locator('#app-changelog').innerText()===history,'Failed update checks never erase release history');
    check(errors.length===0,'New gesture, favorite and history regressions have no frontend errors');await capture(p,'018-permanent-history');await context.close();
  }
  if(!process.argv.includes('--updates-only')){
    const {context,page:p,errors}=await pageFor({nativeV3:true,nativeUpdates:true,nearby:true});await tile(p,'storage-0').waitFor();
    const symbols=await Promise.all(['storage-0','remote','server','nearby'].map(id=>tile(p,id).locator('svg').getAttribute('data-symbol')));
    check(new Set(symbols).size===4&&symbols[0]==='storage','Storage, network, computer access and Nearby have distinct purpose-drawn symbols');
    check(await tile(p,'storage-1').locator('svg').getAttribute('data-symbol')==='cloud','A cloud document-provider root uses a cloud, not an SD-card glyph');
    check(await p.locator('.home-tile .tile-icon svg').evaluateAll(nodes=>nodes.every(n=>getComputedStyle(n).color!==getComputedStyle(document.body).getPropertyValue('--muted').trim()&&getComputedStyle(n).getPropertyValue('--symbol-color').trim()!=='')),'Every Home destination uses the shared colored-symbol palette');
    await capture(p,'018-home-light');
    await p.evaluate(()=>{__model.updates.state='available';__model.updates.release={version:'0.1.99',notes:'第一项。第二项。',size:1024};return androidUpdates.onSettings()});
    check(await p.locator('.topbar #app-update-chip').isVisible()&&await p.locator('#app-update-chip').locator('svg').count()===1&&!await p.locator('#app>.native-task-chip#app-update-chip').count(),'Available update is a toolbar icon, not a bottom text strip');
    check(await p.locator('#home-update-card').isVisible()&&await p.locator('#home').evaluate(e=>e.firstElementChild.id==='home-update-card'),'Home shows an actionable update card above the category grid');check(await p.locator('#home-update-card small').innerText()==='查看更新内容','Update card keeps its caption concise');await capture(p,'018-home-update');
    await p.locator('#home-update-card').click();await p.locator('#update-state').waitFor();check(await p.locator('[data-settings-panel=updates]').isVisible(),'Update card opens the real update settings');
    const surfaces=[];
    for(const id of ['remote','server','usage','apps','tasks','providers','trash','nearby','settings']){
      await home(p);await tile(p,id).click();if(id==='settings')await p.click('[data-settings-section=display]');const panel=p.locator(id==='settings'?'[data-settings-panel=display]':id==='server'?'#tool-server':id==='usage'?'#tool-usage':'#tool-extra');await panel.waitFor();
      surfaces.push(await panel.evaluate(e=>{const s=getComputedStyle(e);return [s.backgroundColor,s.borderTopColor,s.borderTopLeftRadius].join('|')}));
      check(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'No horizontal overflow in styled '+id+' page');
      if(id==='server')check(await p.locator('.service-action').count()===2&&await p.locator('#btn-server-toggle svg[data-symbol=play]').count()===1&&!await p.locator('#btn-server-toggle').evaluate(e=>e.classList.contains('primary')),'File and FTP service actions share a soft outlined icon-button component');
      if(['remote','server','nearby','settings'].includes(id))await capture(p,'018-'+id+'-light');
    }
    check(new Set(surfaces).size===1,'All feature interiors share the same card surface, outline and corner tokens');
    await p.click('#btn-theme');await home(p);check(await p.evaluate(()=>document.documentElement.dataset.theme==='dark'),'The common visual system retains dark mode');await capture(p,'018-home-dark');
    await p.setViewportSize({width:1100,height:900});await p.waitForSelector('body.wide-layout');await p.locator('#drawer').waitFor();
    await p.evaluate(()=>{const raw=JSON.stringify([{name:'photo.jpg',label:'旅行收藏',path:'/storage/emulated/0/photo.jpg',isDir:false}]);localStorage.setItem('rhfiles.favorites',raw);window.dispatchEvent(new StorageEvent('storage',{key:'rhfiles.favorites',newValue:raw}));});
    await capture(p,'022-tablet-favorite');
    check(await p.locator('.favorite-location>button:first-child').evaluate(e=>e.getBoundingClientRect().width>100)&&await p.locator('.favorite-more').evaluate(e=>Math.abs(e.getBoundingClientRect().width-44)<.5),'Persistent tablet drawer keeps favorite text visible next to the fixed-size menu');
    await context.close();
    const narrow=await pageFor({nativeV3:true,nativeUpdates:true,viewport:{width:275,height:760}});await tile(narrow.page,'storage-0').waitFor();await narrow.page.evaluate(()=>{__model.updates.state='available';__model.updates.release={version:'0.1.99',size:1024};return androidUpdates.onSettings()});
    check(await narrow.page.locator('.topbar').evaluate(e=>e.scrollWidth<=e.clientWidth)&&await narrow.page.evaluate(()=>document.documentElement.scrollWidth===innerWidth),'Toolbar update indicator and card fit a 275px pane');
    check(errors.length===0&&narrow.errors.length===0,'Visual-system and update-reminder scenarios have no frontend exceptions');await narrow.context.close();
  }
  console.log('PASS: '+checks+' assertions. IPC mocked. Screenshots: '+output);
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
