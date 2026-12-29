// Run in an otherwise idle Windows test session. The separate WinForms
// receiver accepts only these fixtures and verifies actual OS file objects.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawn} from 'node:child_process';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {launchApp,sleep,until} from './app-session.mjs';

if(process.env.RHFILES_EXTERNAL_DRAG_QA!=='1'||!process.env.RHFILES_TEST_EXECUTABLE)throw Error('Opt-in isolated release test required');
const sink=resolve(process.env.RHFILES_DROP_RECEIVER);
const paths=['A 资料','B 文件.txt','C.txt'];
const profileDirectory=fs.mkdtempSync(join(tmpdir(),'rhfiles-external-'));
process.env.WEBVIEW2_USER_DATA_FOLDER=join(profileDirectory,'wv');
fs.mkdirSync(process.env.WEBVIEW2_USER_DATA_FOLDER);
const app=await launchApp({profileDirectory,documentTimeoutMs:120000});
const ev=app.evaluate;
try{
  const fixture=join(app.directory,'external-source'),output=join(app.directory,'external-copy');
  fs.mkdirSync(fixture);
  fs.mkdirSync(join(fixture,paths[0]));
  const names=paths.map((p,i)=>i?p:join(p,'child.txt'));
  names.forEach((name,i)=>fs.writeFileSync(join(fixture,name),'marker '+i));
  await until(()=>ev('G.startupReady&&RHWorkspace.active()'),'native workspace');
  await ev('G.settings.autoUpdateEnabled=false;setInspectorMode("closed",false);navigateTo('+JSON.stringify(fixture)+',false)');
  await until(()=>ev('getTab()._loaded&&getTab().entries.length===3&&RHWorkspace.state().layout[0].count===3'),'fixtures');
  const mode=process.argv[2]||'mixed';
  assert(['file','folder','mixed','unselected','reject'].includes(mode));
  const wanted=mode==='file'?[1]:mode==='folder'?[0]:mode==='unselected'?[2]:[0,1];
  const selected=mode==='unselected'?[0,1]:wanted;
  const target=wanted[0];
  assert.deepEqual(await ev('getTab().entries.map(e=>e.name)'),paths);
  await ev('RHFilesAPI.invoke("selection.set",{paths:'+JSON.stringify(selected.map(i=>join(fixture,paths[i])))+'})');
  await until(()=>ev('getTab().sel.size==='+selected.length),'selection');
  await ev(`(()=>{window.__osTransfer=[]; const trace=__osTransfer;
    for(const type of ['pointerdown','pointerup','pointercancel','lostpointercapture','pointermove']){
      window.addEventListener(type,e=>{
        if(type==='pointermove'&&(!e.buttons||e.clientX<innerWidth||trace.some(row=>row[0]===type)))return;
        trace.push([type,e.clientX,e.clientY,e.buttons,e.isTrusted]);
      },true);
    }
    window.__TAURI__.event.listen('native-file-drag',e=>trace.push(['shell',e.payload.active,e.payload.payload?.paths?.length]));
    return true;
  })()`);
  const child=spawn(sink,[String(app.pid),resolve(process.env.RHFILES_TEST_EXECUTABLE),fixture,output,mode],{windowsHide:false,stdio:['pipe','pipe','inherit']});
  let log='';
  child.stdout.on('data',s=>{log+=s;process.stdout.write(s)});
  const exit=new Promise((r,j)=>{child.once('exit',r);child.once('error',j)});
  try{
    await until(()=>{if(child.exitCode!==null)throw Error(log);return log.includes('READY')},'owned receiver',16000);
    await sleep(3100);
    const rect=await until(async()=>(await ev('RHWorkspace.inspect()')).find(h=>h.id==='file:0:'+target)?.rect,'actual row');
    const dpr=await ev('devicePixelRatio');
    console.log('Mode',mode,'DPI',dpr,'selection',await ev('[...getTab().sel]'));
    child.stdin.end(Math.round((rect.x+48)*dpr)+' '+Math.round((rect.y+rect.h/2)*dpr)+'\n');
    const code=await exit;
    const trace=await ev('__osTransfer');
    console.log('Transport',JSON.stringify(trace));
    assert.equal(code,0,log);
    await until(()=>ev('RHWorkspace.active()&&!G._nativeFileDrag&&!G._activeFileDragPayload'),'native cleanup');
    assert(trace.some(row=>row[0]==='pointerdown'&&row[4]===true));
    assert.deepEqual(trace.filter(row=>row[0]==='shell'),[['shell',true,wanted.length],['shell',false,null]]);
    const expected=mode==='reject'?[]:wanted;
    assert.deepEqual(fs.readdirSync(output).sort(),expected.map(i=>paths[i]).sort());
    for(const i of [0,1,2]){
      const value=fs.readFileSync(join(fixture,names[i]),'utf8');
      assert.equal(value,'marker '+i);
      if(expected.includes(i))assert.equal(fs.readFileSync(join(output,names[i]),'utf8'),value);
    }
    console.log('PASS',mode,'exact received files, nested contents, untouched originals, clean drag session');
  }finally{if(!child.stdin.writableEnded)child.stdin.end();}
}finally{await app.close();}
