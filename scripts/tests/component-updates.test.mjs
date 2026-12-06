import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

test('plugin updates use the selected source, defer busy files and reload only the requesting pane',async()=>{
  const revision='f'.repeat(64);
  const pinned='https://tauri.localhost/__rhfiles_cordis/bundled/index.html?pane=second';
  const commands=new Map(), requests=[], navigation=[];
  const sandbox=vm.createContext({URL,document:{baseURI:pinned},location:{href:pinned,replace:url=>navigation.push(url)},setTimeout:fn=>fn()});
  vm.runInContext(readFileSync(new URL('../../src/js/component-updates.js',import.meta.url),'utf8'),sandbox);
  let ready=false, saved=false;
  const api={register:(id,fn)=>commands.set(id,fn),invoke:(id,params)=>commands.get(id)(params)};
  const source='https://github.com/RailgunHamster/RHFiles',proxy='http://127.0.0.1:7890';
  const native=async(method,params)=>{
    if(method==='component_status')return {revision};
    assert.equal(method,'component_update');
    requests.push({...params});
    return {available:true,changed:['pdf'],downloadBytes:1024,revision,applied:params.expectedRevision===revision};
  };
  Object.assign(sandbox,{api,native,options:()=>({source,proxy}),ready:()=>ready,save:()=>{saved=true;}});
  vm.runInContext("componentUpdates.register(api,native,options,()=>'zh',ready,save)",sandbox);
  assert.equal((await api.invoke('plugins.update.check')).revision,revision);
  assert.equal((await api.invoke('plugins.update.apply',{revision})).deferred,true);
  assert.equal(requests.length,1);
  assert.equal((await api.invoke('plugins.update.activate')).busy,true);
  ready=true;
  assert.equal((await api.invoke('plugins.update.apply',{revision})).applied,true);
  assert.deepEqual(requests,[{source,proxy,expectedRevision:null},{source,proxy,expectedRevision:revision}]);
  assert.equal(saved,false);
  assert.equal((await api.invoke('plugins.update.activate')).reloading,true);
  assert.equal(saved,true);
  assert.deepEqual(navigation,['https://tauri.localhost/index.html?pane=second']);
});

test('boot confirmation is idempotent and restart-required updates wait for idle file tasks',async()=>{
  const revision='a'.repeat(64);
  const pinned='https://tauri.localhost/__rhfiles_cordis/bundled/index.html';
  const commands=new Map(), calls=[];
  const sandbox=vm.createContext({URL,document:{baseURI:pinned},location:{href:pinned,replace:()=>{}},setTimeout:fn=>fn()});
  vm.runInContext(readFileSync(new URL('../../src/js/component-updates.js',import.meta.url),'utf8'),sandbox);
  let ready=false, saved=false;
  const api={register:(id,fn)=>commands.set(id,fn),invoke:(id,params)=>commands.get(id)(params)};
  const native=async(method,params)=>{
    calls.push({method,params});
    if(method==='component_boot_ok')return true;
    if(method==='component_status')return {revision:'bundled',pendingRestart:false,rolledBack:false};
    if(method==='component_update'){
      return {available:true,changed:['native-x64-desktop-core'],downloadBytes:2048,revision,applied:params.expectedRevision===revision,requiresRestart:true};
    }
    if(method==='component_restart')return null;
    throw new Error('Unexpected native call: '+method);
  };
  Object.assign(sandbox,{api,native,options:()=>({source:'https://github.com/RailgunHamster/RHFiles',proxy:''}),ready:()=>ready,save:()=>{saved=true;}});
  vm.runInContext("componentUpdates.register(api,native,options,()=>'zh',ready,save)",sandbox);
  assert.equal((await vm.runInContext("componentUpdates.confirmBoot()",sandbox)).confirmed,true);
  assert.equal((await vm.runInContext("componentUpdates.confirmBoot()",sandbox)).confirmed,false);

  ready=true;
  const applied=await api.invoke('plugins.update.apply',{revision});
  assert.equal(applied.applied,true);
  assert.equal(applied.requiresRestart,true);

  ready=false;
  const busyRestart=await api.invoke('plugins.update.restart');
  assert.equal(busyRestart.restarting,false);
  assert.equal(busyRestart.busy,true);
  assert.equal(saved,false);

  ready=true;
  const okRestart=await api.invoke('plugins.update.restart');
  assert.equal(okRestart.restarting,true);
  assert.equal(saved,true);
  assert.equal(calls.filter(c=>c.method==='component_boot_ok').length,1);
  assert.equal(calls.filter(c=>c.method==='component_restart').length,1);
});
