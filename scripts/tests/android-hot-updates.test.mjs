import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const script=name=>readFileSync(new URL('../../android/web/js/'+name+'.js',import.meta.url),'utf8');
const revision='e'.repeat(64);
const key='rhfiles.android.autoApplyPlugins';

async function fixture({optIn,autoCheck=true,primary=true,busy=false,available=true,fail=false,manual=false,blocked=false}={}){
  const calls=[],plugins=[],store=new Map();
  if(optIn)store.set(key,'1');
  const source='https://cnb.cool/railgunhamster/RHFiles';
  const status={state:'idle',config:{source:'cnb',cnb:source,autoCheck}};
  const commands=new Map();
  const actions={register:(id,run)=>commands.set(id,run),invoke:(id,args)=>commands.get(id)(args)};
  const c=vm.createContext({URL,clearTimeout,setTimeout,document:{getElementById:()=>null,baseURI:'https://tauri.localhost/index.html'},
    workbench:{primary:()=>primary},
    localStorage:{getItem:k=>{if(blocked)throw Error('unavailable');return store.get(k);},setItem:(k,v)=>store.set(k,v)},
    api:{native:async(method,args)=>{calls.push([method,args]);return status;}},
    actions,options:()=>({source}),canUpdate:()=>!busy,
    raw:async(method,args)=>{
      plugins.push([method,args]);
      if(fail)throw Error('verification failed');
      return {available,revision,downloadBytes:1024,changed:['browser'],applied:!!args.expectedRevision,requiresRestart:true};
    }});
  vm.runInContext(script('component-updates'),c);
  vm.runInContext("componentUpdates.register(actions,raw,options,()=>'zh',canUpdate)",c);
  vm.runInContext(script('updates').replace('return {init,onSettings,',
    'return {check,load,save:elements=>{form={elements};return saveSettings();},init,onSettings,'),c);
  const client=vm.runInContext('androidUpdates',c);
  await client.load();
  await client.check(manual,manual?'manual':'startup');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls.map(([m])=>m),['update.status','update.check']);
  assert.ok(plugins.every(([m,a])=>m==='component_update'&&a.source===source));
  return {client,calls,plugins,store};
}

test('automatic plugin install uses exactly the checked revision, with no APK or restart',async()=>{
  const {plugins}=await fixture({optIn:true});
  assert.equal(plugins.length,2);
  assert.ok(!plugins[0][1].expectedRevision);
  assert.equal(plugins[1][1].expectedRevision,revision);
});
for(const [label,settings,count] of [
  ['check only by default',{},1],['automatic checks off',{autoCheck:false},0],
  ['manual check',{manual:true},1],['secondary pane',{primary:false},1],
  ['active file task',{busy:true},1],['no matching plugin',{available:false},1],
  ['failed verification',{fail:true},1],['no local storage',{blocked:true},1]
]){
  test('no automatic install with '+label,async()=>{
    const {plugins}=await fixture({optIn:label!=='check only by default',...settings});
    assert.equal(plugins.length,count);
    assert.ok(plugins.every(([,a])=>!a.expectedRevision));
  });
}
test('plugin preference persists locally and never changes the native settings schema',async()=>{
  const {client,calls,store}=await fixture();
  for(const enabled of [true,false]){
    await client.save([{name:'autoCheck',type:'checkbox',checked:true},{name:'autoApplyPlugins',type:'checkbox',checked:enabled}]);
    const [method,args]=calls.at(-1);
    assert.equal(method,'update.save');
    assert.deepEqual({...args},{autoCheck:true});
    assert.equal(store.get(key),enabled?'1':'0');
  }
});
