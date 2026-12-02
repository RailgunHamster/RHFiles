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
