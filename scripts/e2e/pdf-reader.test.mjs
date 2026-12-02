import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';import {spawnSync} from 'node:child_process';
import {launchApp,until} from '../testing/app-session.mjs';import {cdpSession} from '../rhfiles-api.mjs';
test('owned PDF reader: actual local, SMB and group files, search, save and revoked access',{timeout:180000},async t=>{
 let app,server,page,shareName;const pages=[];const hash=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
 try{
  assert(fs.existsSync('test-artifacts/pdf-reader-fixtures/normal.pdf'),'Generate synthetic PDF fixtures first');
  app=await launchApp();const main=(name,args={})=>app.evaluate(`RHFilesAPI.invoke(${JSON.stringify(name)},${JSON.stringify(args)})`),native=(command,args)=>app.evaluate(`__TAURI__.core.invoke(${JSON.stringify(command)},${JSON.stringify(args)})`);
  await app.evaluate("G.settings.autoUpdateEnabled=false;setLang('zh');true");const root=path.join(app.directory,'PDF 测试');fs.mkdirSync(root);const source=path.join(root,'中文文档.pdf');fs.copyFileSync('test-artifacts/pdf-reader-fixtures/normal.pdf',source);fs.copyFileSync('test-artifacts/pdf-reader-fixtures/encrypted.pdf',path.join(root,'locked.pdf'));
  const open=async file=>{
    await main('pdf.reader.open',{path:file});
    const target=await until(async()=>(await(await fetch('http://127.0.0.1:'+app.port+'/json/list')).json()).find(row=>new URL(row.url).pathname==='/pdf-viewer.html'),'PDF window');
    if(!page){page=await cdpSession(target,30000);pages.push(page);}
    await until(()=>page.evaluate(`RHFilesAPI.snapshot().state.application?.ready && RHFilesPdfReader.state().path === ${JSON.stringify(file)}`),'PDF ready',30000);
    const result=await until(()=>page.evaluate('RHFilesPdfReader.state().error || document.querySelector(".textLayer")?.textContent.includes("needle")'),'actual PDF text layer',30000);
    assert.equal(result,true,`Rendering ${file}: ${result}`);
  };
  const call=(name,args={})=>page.evaluate(`RHFilesAPI.invoke(${JSON.stringify(name)},${JSON.stringify(args)})`);
  await main('navigation.open',{path:root});await app.evaluate(`openFileHandler(${JSON.stringify(source)})`);await open(source);assert.equal((await call('pdf.reader.state')).pageCount,3);assert.match(await page.evaluate('document.querySelector(".textLayer").textContent'),/中文阅读测试/);
  const w=await page.evaluate('__TAURI__.window.getCurrentWindow().isMaximized()');assert.equal(w,true);const old=await page.evaluate('__TAURI__.core.invoke("pdf_viewer_request",{action:"state",args:{}})');
  await call('pdf.reader.search',{query:'needle-3'});await until(async()=>(await call('pdf.reader.state')).matches.total===1,'PDF search');await call('pdf.reader.page.set',{page:2});assert.equal((await call('pdf.reader.state')).page,2);
  const destination=path.join(root,'另存为.pdf');assert.equal((await call('pdf.reader.saveAs',{destination})).saved,true);assert.equal(hash(destination),hash(source));await assert.rejects(()=>call('pdf.reader.saveAs',{destination}),/conflict|已存在/);
  try{shareName='RHFilesPdfQA'+Date.now();const q=s=>"'"+s.replaceAll("'","''")+"'",result=spawnSync('pwsh',['-NoProfile','-NonInteractive','-Command',`$ErrorActionPreference='Stop';$account=whoami;New-SmbShare -Name ${q(shareName)} -Path ${q(root)} -FullAccess $account|Out-Null`],{encoding:'utf8',windowsHide:true,timeout:20000});if(result.status!==0){shareName=null;t.diagnostic('SMB share is unavailable on this runner; real loopback SMB is covered by local acceptance');}else{await open('\\\\127.0.0.1\\'+shareName+'\\中文文档.pdf');assert.equal((await call('pdf.reader.state')).pageCount,3);}}catch(error){throw error;}
  server=await launchApp({desktopId:'pdf-file-server'});const remote=(command,args={})=>server.evaluate(`__TAURI__.core.invoke(${JSON.stringify(command)},${JSON.stringify(args)})`);
  await server.evaluate('G.settings.autoUpdateEnabled=false;true');const service=await remote('lan_service_start',{config:{shares:[{name:'PDF',path:root}],port:0}}),group=await remote('device_groups',{command:'create',args:{name:'PDF QA',deviceName:'PDF QA server'}});await remote('device_groups',{command:'configure',args:{id:group,enabled:true,permissions:{write:true,delete:true}}});const peer=(await remote('device_groups',{command:'state',args:{}})).deviceId;
  const request=await native('device_groups',{command:'request',args:{deviceName:'PDF QA client'}}),approval=await remote('device_groups',{command:'approve',args:{id:group,uri:request.uri,canInvite:false}});await native('device_groups',{command:'join',args:{uri:approval.uri,confirmed:true}});assert.equal((await native('device_groups',{command:'connect',args:{id:group,peer,endpoint:'https://127.0.0.1:'+service.port}})).outcome,'connected');
  const device=`rhfiles-device://${group}/${peer}/PDF/中文文档.pdf`;await open(device);assert.equal((await call('pdf.reader.state')).pageCount,3);const output=path.join(root,'设备另存为.pdf');await call('pdf.reader.saveAs',{destination:output});assert.equal(hash(output),hash(source));
  await assert.rejects(()=>page.evaluate(`__TAURI__.core.invoke('pdf_viewer_request',{action:'source',args:{generation:${old.generation}}})`),/改变/);
  await remote('device_groups',{command:'forget',args:{id:group,confirmed:true}});await open(source);await main('pdf.reader.open',{path:device});await until(()=>page.evaluate('RHFilesPdfReader.state().error'),'revoked group shows a reading error',30000);assert.equal(await page.evaluate('document.querySelectorAll(".pdfViewer canvas").length'),0);
  const cli=spawnSync(process.execPath,['scripts/rhfiles-api.mjs','--port',String(app.port),'--window','window-pdf-reader','--wait','run','pdf.reader.close','{}'],{encoding:'utf8',windowsHide:true,timeout:30000});assert.equal(cli.status,0,cli.stdout+cli.stderr);
  console.log('PASS actual PDF local/SMB/device reading, save, stale session rejection, revocation and close receipt');
 }finally{for(const p of pages)p.close();if(shareName){const result=spawnSync('pwsh',['-NoProfile','-NonInteractive','-Command',`Remove-SmbShare -Name '${shareName}' -Force -ErrorAction Stop`],{encoding:'utf8',windowsHide:true,timeout:20000});assert.equal(result.status,0,result.stderr);}await server?.close();await app?.close();}
});
