import {runProtocol} from './workspace-protocol.mjs';
import path from 'node:path';import assert from 'node:assert/strict';import {browserFixture} from '../../android/web/tests/browser-fixture.mjs';
const fixture=await browserFixture(path.resolve('src')),context=await fixture.browser.newContext({viewport:{width:940,height:660}}),page=await context.newPage(),errors=[];
const renderer=process.argv.includes('--native')?runProtocol():null;
if(renderer){
 await renderer.bind(page);
 await page.addInitScript(()=>{
  window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
   if(!cmd.startsWith('workspace_'))return window.__TAURI__.core.invoke(cmd,args);
   const result=await window.workspaceTestInvoke(cmd,args);
   if(args?.frame?.model?.presentation)window.nativeDraw=args.frame.model.presentation.draw;
   return result;
  }};
 });
}
async function capture(label,match){
 if(!renderer)return;
 await page.waitForFunction(value=>window.RHWorkspace?.state().panels.includes('save-dialog')&&window.nativeDraw?.some(d=>d.Text?.[3]?.includes(value)),match,{timeout:7000});
 assert.ok(await page.evaluate(()=>document.getElementById('rh-workspace-input').hidden));
 await renderer.capture('fixture-save-'+label);
}
const remote='rhfiles-device://'+'1'.repeat(64)+'/'+'2'.repeat(64)+'/';
page.on('pageerror',e=>errors.push(e.message));await context.addInitScript(()=>{
 localStorage.setItem('rhfiles-lang',localStorage.getItem('qa-language')||'zh');localStorage.setItem('rhfiles-theme',localStorage.getItem('qa-theme')||'light');localStorage.setItem('rhfiles-tabs',JSON.stringify({tabs:[{path:'D:\\QA'}],rightTabs:[{path:'D:\\Other'}]}));
 const group='1'.repeat(64),peer='2'.repeat(64),remote='rhfiles-device://'+group+'/'+peer+'/';const q=window.__saveQA={calls:[],remote,revision:'r1',picked:null,cancelled:false,entries:[{name:'相册',path:'D:\\QA\\相册',is_dir:true},{name:'喜欢的图片.png',path:'D:\\QA\\喜欢的图片.png',size:2048,modified_ts:1794268800000},{name:'other.json',path:'D:\\QA\\other.json'},{name:'.private.png',path:'D:\\QA\\.private.png',is_hidden:true}]};
 window.__TAURI__={core:{invoke:async(command,{action,args={}}={})=>{
  if(command==='list_user_themes')return {themes:[],errors:[]};if(command==='set_window_effect')return;if(command==='automation_receipt_transport')return null;
  if(command!=='save_dialog_request')throw Error('Unexpected '+command);q.calls.push({action,args});
  if(action==='state')return {id:'owned',name:'photo.png',directory:localStorage.getItem('qa-directory')||'D:\\QA',owner:'window-file-viewer',title:'image'};if(args.id!=='owned')throw Error('Stale dialog');
  if(action==='places')return {known:{desktop:'D:\\Desktop',downloads:'D:\\Downloads'},drives:[{path:'D:\\',letter:'D:',label:'Data'}],favorites:[['D:\\Favorite','我的收藏']],recent:['D:\\Recent'],groups:{deviceAliases:{},groups:[{id:group,name:'RH',enabled:true,members:[{id:peer,name:'WINSERVER',server:true}]}]}};
  if(action==='list'){if(args.path==='D:\\denied')throw Error('[permission_denied] Access denied');if(args.path==='D:\\slow')await new Promise(r=>setTimeout(r,300));const path=args.path;return {path,parent:path.startsWith(remote)?remote:'D:\\',readonly:path===remote||path===remote+'ReadOnly',entries:path==='D:\\QA'?q.entries:path==='D:\\Many'?Array.from({length:10000},(_,i)=>({path:'D:\\Many\\'+i+'.png',name:String(i).padStart(5,'0')+'.png',size:i})):path===remote?[{path:remote+'ReadOnly',name:'ReadOnly',is_dir:true},{path:remote+'Writable',name:'Writable',is_dir:true}]:[]};}
  if(action==='mkdir'){if(args.name==='已存在')throw Error('[conflict] 已存在');const path=args.directory+'\\'+args.name;q.entries.push({path,name:args.name,is_dir:true});return {created:true,path};}
  if(action==='cancel'){q.cancelled=true;return {cancelled:true};}
  if(action==='confirm'){const name=args.appendExtension&&!args.name.includes('.')?args.name+'.png':args.name;if(name==='喜欢的图片.png'&&args.replaceRevision!==q.revision)return {conflict:true,path:args.directory+'\\'+name,name,revision:q.revision,size:2048};q.picked={path:args.directory+'\\'+name,overwrite:!!args.replaceRevision};return {picked:true,target:q.picked};}
  throw Error('Unknown '+action);
 }}};
});const call=(action,args={})=>page.evaluate(({action,args})=>RHFilesAPI.invoke('save.dialog.'+action,args),{action,args});let count=0;const check=(v,label)=>{assert.ok(v,label);console.log('ok '+(++count)+' - '+label);};
try{
 await page.goto(fixture.url+'/save-dialog.html');await page.waitForFunction(()=>RHFilesAPI.snapshot().state.application?.ready);await page.getByRole('button',{name:'我的收藏',exact:true}).waitFor();
 await capture('light','photo.png');
 check(await page.locator('.file-row').count()===2,'file format and hidden filters keep folders and matching visible images');
 check(await page.getByRole('button',{name:'WINSERVER',exact:true}).count()===1&&await page.getByRole('button',{name:'Data (D:)',exact:true}).count()===1,'devices, drives, favorites and current tabs are real navigation choices');
 await page.locator('#filename').fill('喜欢的图片.png');await page.locator('#save').click();await page.locator('#replace-panel').waitFor({state:'visible'});check((await call('state')).conflict.revision==='r1'&&await page.evaluate(()=>!__saveQA.picked),'existing target requires explicit replacement before selection is returned');
 await capture('conflict','喜欢的图片.png');
 await page.evaluate(()=>__saveQA.revision='r2');await page.locator('#replace-confirm').click();check((await call('state')).conflict.revision==='r2'&&await page.locator('#replace-changed').isVisible()&&await page.evaluate(()=>!__saveQA.picked),'a changed target is shown again rather than silently replacing a newer file');
 await page.screenshot({path:'test-artifacts/save-dialog-replace.png'});await page.keyboard.press('Escape');check(!(await call('state')).conflict,'Escape dismisses replacement before closing the picker');
 await page.locator('#filetype').selectOption('all');check(await page.locator('.file-row').count()===3,'all-files filter includes other suffixes');await page.locator('#hidden-files').check();check(await page.locator('.file-row').count()===4,'hidden entries are explicitly available');
 await page.locator('#filter').fill('喜欢');check(await page.locator('.file-row').count()===1,'filtering retains the exact Unicode filename');await page.locator('#filter').fill('');
 await page.locator('#new-folder').click();await page.locator('#folder-name').fill('新建 相册');await page.locator('#folder-create').click();await page.locator('.file-row').filter({hasText:'新建 相册'}).waitFor();check((await call('state')).selected==='D:\\QA\\新建 相册','new folder stays in the current directory and becomes selected');
 await page.getByRole('button',{name:'我的收藏',exact:true}).click();check((await call('state')).path==='D:\\Favorite','favorite labels navigate without changing actual paths');await page.locator('#back').click();check((await call('state')).path==='D:\\QA','back restores the previous folder');
 await call('navigate',{path:'D:\\Many'});check((await call('state')).entryCount===10000&&await page.locator('.file-row').count()<45,'ten thousand files keep a bounded mounted viewport');await page.locator('#entries').focus();await page.keyboard.press('End');check((await call('state')).selected==='D:\\Many\\9999.png'&&await page.locator('.file-row').count()<45,'End reaches and selects the last virtualized file');
 await call('filter.set',{query:'00001'});check(await page.locator('.file-row').count()===1,'filtering a long scrolled folder restores a visible result');
 const slow=call('navigate',{path:'D:\\slow'});await call('navigate',{path:'D:\\Favorite'});await slow;check((await call('state')).path==='D:\\Favorite','a late folder response never replaces a newer navigation');
 await assert.rejects(()=>call('navigate',{path:'D:\\denied'}),/denied/);check((await call('state')).path==='D:\\Favorite'&&(await call('state')).error.includes('denied'),'permission failures retain the previous destination and show the error');
 await page.locator('#address').fill('rh://WINSERVER/ReadOnly');await page.locator('#address').press('Enter');await page.waitForFunction(()=>document.getElementById('readonly').hidden===false);check(await page.locator('#save').isDisabled()&&await page.locator('#new-folder').isDisabled(),'read-only group shares disable save and folder creation');
 await page.locator('#up').click();await page.locator('.file-row[data-directory=true]').filter({hasText:'Writable'}).dblclick();check(!(await call('state')).readonly,'a writable share can be selected from the device root');
 await call('navigate',{path:'D:\\QA'});await page.locator('#filename').fill('新图片');await page.locator('#filetype').selectOption('original');await page.locator('#save').click();check(await page.evaluate(()=>__saveQA.picked.path==='D:\\QA\\新图片.png'&&!__saveQA.picked.overwrite),'saving a new basename appends the original extension without requesting overwrite');
 await page.screenshot({path:'test-artifacts/save-dialog-light.png'});await page.locator('#cancel').click();check(await page.evaluate(()=>__saveQA.cancelled),'cancel uses the same public API as automation');
 await page.evaluate(()=>{localStorage.setItem('qa-directory','rh://WINSERVER/Writable');localStorage.setItem('qa-language','en');localStorage.setItem('qa-theme','dark');});await page.reload();await page.waitForFunction(()=>RHFilesAPI.snapshot().state.application?.ready);check((await call('state')).path===remote+'Writable'&&await page.locator('#heading').textContent()==='Save as'&&await page.locator('html').getAttribute('data-theme')==='dark','friendly initial addresses wait for device names and preserve language/theme');await page.locator('#address').press('Enter');await page.waitForFunction(()=>!document.getElementById('problem').textContent);check((await call('state')).path===remote+'Writable'&&await page.locator('#address').inputValue()==='rh://WINSERVER/Writable','the displayed remote address can be submitted again without losing its scheme');await page.screenshot({path:'test-artifacts/save-dialog-dark.png'});
 await capture('dark','Save as');
 check(!errors.length,'no unhandled picker errors: '+errors.join(';'));console.log('PASS '+count+' save picker browser checks');
}finally{await context.close();await renderer?.close();await fixture.close();}
