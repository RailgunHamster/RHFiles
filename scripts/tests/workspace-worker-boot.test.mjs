import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const js=file=>readFileSync(new URL('../../src/js/'+file,import.meta.url),'utf8');
const source=js('common.js');
const route=source.slice(source.indexOf('function desktopWorkerRequest('),source.indexOf('function parentFolderPath('));

test('desktop boot confirmation precedes the two Windows network probes',async()=>{
  const main=js('main.js'),calls=[];
  let finish;
  const boot=new Promise(resolve=>{finish=resolve;});
  const ctx={G:{},window:{},document:{documentElement:{dataset:{}}},clearTimeout(){},_startupWatchdogTimer:0,IS_MAC:false,
    reportStartupIssue:assert.fail,componentUpdates:{confirmBoot:()=>boot},
    scheduleOptionalDiscovery:()=>calls.push('SMB'),detectWSLDistros:()=>calls.push('WSL')};
  vm.runInNewContext(main.slice(main.indexOf('function completeStartup()'),main.indexOf('document.addEventListener("DOMContentLoaded"'))+'\ncompleteStartup();',ctx);
  assert.equal(ctx.G.startupReady,true);
  assert.deepEqual(calls,[]);
  finish({confirmed:true});
  await boot;
  assert.deepEqual(calls,['SMB','WSL']);
});

test('only a ready Windows plugin view acknowledges completed helper work, including errors',async()=>{
  const calls=[],ioError=Error('offline');
  const ctx={G:{startupReady:true},navigator:{platform:'Win32'},
    document:{baseURI:'https://tauri.localhost/__rhfiles_cordis/'+'a'.repeat(64)+'/index.html'},
    normalizeInvokeArgs:x=>x,logInvokeFailure(){},invoke:async cmd=>{
      calls.push(cmd);
      if(cmd==='component_boot_ok')throw Error('acknowledgement failed');
      if(cmd==='list_shares')throw ioError;
      return 7;
    }};
  const call=vm.runInNewContext(route+'\ncall',ctx);
  assert.equal(await call('browse_network',{}),7);
  assert.deepEqual(calls.splice(0),['browse_network','component_boot_ok']);
  assert.equal(await call('list_dir',{path:'\\\\wsl$\\'}),7);
  assert.deepEqual(calls.splice(0),['list_dir','component_boot_ok']);
  await assert.rejects(call('list_shares',{server:'host'}),e=>e===ioError);
  assert.deepEqual(calls.splice(0),['list_shares','component_boot_ok']);
  await call('list_dir',{path:'D:\\local'});
  ctx.G.startupReady=false;
  await call('browse_network',{});
  ctx.G.startupReady=true;
  ctx.navigator.platform='MacIntel';
  await call('browse_network',{});
  ctx.navigator.platform='Win32';
  ctx.document.baseURI='https://tauri.localhost/__rhfiles_cordis/bundled/index.html';
  await call('browse_network',{});
  assert.deepEqual(calls,['list_dir','browse_network','browse_network','browse_network']);
});
