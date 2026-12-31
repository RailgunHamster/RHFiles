import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

test('settings explain how updates activate and never offer an isolated revision',async()=>{
  const script=readFileSync(new URL('../../src/js/component-updates.js',import.meta.url),'utf8');
  let status, response;
  const installed='b'.repeat(64),incoming='a'.repeat(64);
  const actions=new Map(),buttons=new Set();
  const doc={baseURI:'https://tauri.localhost/__rhfiles_cordis/'+installed+'/index.html',
    createElement:()=>({setAttribute(){},append(){}})};
  const root={ownerDocument:doc,isConnected:true,replaceChildren(_,s,controls){status=s.textContent;}};
  const api={register:(k,f)=>actions.set(k,f),invoke:(k,p)=>actions.get(k)(p)};
  const controller=vm.runInNewContext(script+';componentUpdates',{document:doc,URL,
    RHFilesUI:{listen:(_b,_event,_fn,_options,k)=>buttons.add(k)}});
  controller.register(api,async(method,p)=>{
    if(method==='component_status')return {revision:installed,sequence:7};
    assert.equal(method,'component_update');
    assert.equal(p.expectedRevision,null);
    if(typeof response==='string')throw Error(response);
    return {revision:incoming,available:true,downloadBytes:4022,...response};
  },()=>({source:'test'}),()=>'zh');
  await controller.mount(root);
  for(const [id,requiresRestart,hint] of [
    ['native-x64-ui-panels',false,'直接生效'],
    ['native-x64-desktop-search',false,'直接生效'],
    ['files',false,'刷新窗口生效'],
    ['native-x64-desktop-runtime',true,'需重启应用'],
  ]){
    response={changed:[id],requiresRestart};
    await controller.check(true,false,'test');
    assert.ok(status.includes(hint),status);
  }
  for(const error of ['[plugin_quarantined] 9','Plugin revision was quarantined after startup failures']){
    response=error;
    await controller.check(true,true,'test');
    buttons.clear();
    await controller.mount(root);
    assert.match(status,/启动保护已隔离/);
    if(error.startsWith('['))assert.match(status,/第 9 代/);
    assert.deepEqual([...buttons],['plugins.update.check']);
  }
});

for(const platform of ['src','android/web']){
  test(platform+' checks plugins on consecutive hourly ticks despite startup and network delays',async()=>{
    let now=5000,source='primary';
    const calls=[],commands=new Map();
    const api={register:(id,fn)=>commands.set(id,fn),invoke:(id,p)=>commands.get(id)(p)};
    const context=vm.createContext({Date:{now:()=>now}});
    const script=readFileSync(new URL('../../'+platform+'/js/component-updates.js',import.meta.url),'utf8');
    const controller=vm.runInContext(script+';componentUpdates',context);
    controller.register(api,async(method,{source})=>{
      assert.equal(method,'component_update');
      calls.push([now,source]);
      now+=100_000; // the interval timer continues while the request is pending
      return {available:false,applied:false};
    },()=>({source}),()=>'zh');
    const check=(manual=false)=>controller.check(manual,true,source);
    await check();
    now=5_000+55*60_000-1;
    await check();
    assert.equal(calls.length,1);
    const hour=3600_000;
    for(const tick of [hour,2*hour,3*hour]){
      now=tick;
      await check();
      await check(); // opening settings after the result must reuse it
    }
    assert.deepEqual(calls.map(([time])=>time),[5000,hour,2*hour,3*hour]);
    await check(true);
    source='secondary';
    await check();
    assert.deepEqual(calls.slice(-2).map(([,s])=>s),['primary','secondary']);
    assert.equal(calls.length,6);
  });
}

for(const scenario of ['button','auto','cached opt-in','busy before','busy after','opt-out','restart','native','services','bad signature','revision changed','editing']){
  test('component installation and handoff / '+scenario,async()=>{
    const rev='4'.repeat(64),pinned='https://tauri.localhost/__rhfiles_cordis/bundled/index.html?pane=2';
    const actions=new Map(),buttons=new Map(),timers=[],urls=[];
    const doc={baseURI:pinned,createElement:()=>({append(){},setAttribute(){}})};
    const node={ownerDocument:doc,isConnected:true,replaceChildren(){}};
    const api={register:(id,f)=>actions.set(id,f),invoke:(id,p)=>actions.get(id)(p)};
    let installed=false,checks=0,downloads=0,saves=0,ready=true,enabled=true;
    const raw=async(method,args)=>{
      if(method==='component_status')return {revision:installed?(scenario==='revision changed'?'7'.repeat(64):rev):'bundled'};
      assert.equal(method,'component_update');
      if(args.expectedRevision){
        assert.equal(args.expectedRevision,rev);
        downloads++;
        if(scenario==='bad signature')throw Error('bad signature');
        installed=true;
        if(scenario==='busy after')ready=false;
      }else checks++;
      return {revision:rev,available:true,changed:scenario==='services'?['native-x64-desktop-files','native-x64-desktop-devices','native-x64-desktop-protocols','native-x64-desktop-system','native-x64-desktop-preferences','native-x64-desktop-search']:[scenario==='native'?'native-x64-ui-files':'browser'],
        applied:installed,downloadBytes:1024,requiresRestart:scenario==='restart'};
    };
    const c=vm.createContext({URL,document:doc,location:{href:pinned,replace:url=>urls.push(url)},
      RHFilesUI:{listen:(el,event,fn,opts,site)=>buttons.set(site,fn)},
      setTimeout:(fn,ms)=>{if(!ms)return fn();timers.push(fn);return timers.length;}});
    vm.runInContext(readFileSync(new URL('../../src/js/component-updates.js',import.meta.url),'utf8'),c);
    const controller=vm.runInContext('componentUpdates',c);
    controller.register(api,raw,()=>({source:'origin',autoInstall:enabled}),()=>'zh',()=>ready,()=>{saves++;});
    await controller.mount(node);
    if(scenario==='button'){
      await buttons.get('plugins.update.check')();
      await buttons.get('plugins.update.apply')();
    }else{
      if(scenario==='cached opt-in')await controller.check(false,false,'origin');
      if(scenario==='opt-out'||scenario==='busy before')ready=false;
      if(scenario==='editing')doc.activeElement={matches:()=>true};
      await controller.check(false,true,'origin');
    }
    if(['busy before','busy after','editing','opt-out'].includes(scenario)){
      assert.equal(timers.length,1);assert.equal(urls.length,0);
      ready=true;doc.activeElement=null;
      if(scenario==='opt-out')enabled=false;
      await timers.shift()();
    }
    assert.equal(checks,1);
    assert.equal(downloads,scenario==='opt-out'?0:1);
    assert.equal(timers.length,0);
    const reload=!['opt-out','restart','native','services','bad signature','revision changed'].includes(scenario);
    assert.equal(saves,reload?1:0);
    assert.deepEqual(urls,reload?['https://tauri.localhost/index.html?pane=2&rhfiles-revision='+rev]:[]);
  });
}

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
  assert.deepEqual(navigation,['https://tauri.localhost/index.html?pane=second&rhfiles-revision='+revision]);
});

for(const scenario of ['fresh','staged','busy','race','opt-out','different source','rollback','other platform','manual-only','in-flight opt-in','manual check']){
  test('Windows Cordis restart handoff / '+scenario,async()=>{
    const revision='b'.repeat(64),source='cnb';
    const commands=new Map(),buttons=new Map(),timers=[],events=[];
    const api={register:(k,f)=>commands.set(k,f),invoke:(k,p)=>commands.get(k)(p)};
    const options={source,autoInstall:true,autoRestart:true,shellBusy:false};
    if(scenario==='manual-only'||scenario==='in-flight opt-in')options.autoInstall=options.autoRestart=false;
    if(scenario==='other platform')delete options.autoRestart;
    let pending=scenario==='staged',attempts=0,ready=true,downloads=0;
    const document={baseURI:'https://tauri.localhost/__rhfiles_cordis/bundled/index.html',createElement:()=>({append(){},setAttribute(){}})};
    const scope=vm.createContext({document,URL,
      setTimeout:(fn,delay)=>{timers.push({fn,delay});return timers.length;},
      RHFilesUI:{listen:(el,event,fn,opts,site)=>buttons.set(site,fn)}});
    const controller=vm.runInContext(readFileSync(new URL('../../src/js/component-updates.js',import.meta.url),'utf8')+';componentUpdates',scope);
    const raw=async(method,args)=>{
      if(method==='component_status')return {pendingRestart:pending,rolledBack:scenario==='rollback',revision:'bundled'};
      if(method==='component_update'){
        if(pending)return {available:false,applied:false,requiresRestart:true};
        if(scenario==='in-flight opt-in')options.autoInstall=options.autoRestart=true;
        if(args.expectedRevision){
          downloads++;pending=true;
          if(scenario==='busy')ready=false;
        }
        return {revision,available:true,applied:pending,requiresRestart:true,downloadBytes:1,changed:['native-x64-desktop-runtime']};
      }
      if(method!=='component_restart'||!args.automatic)throw Error('unexpected command');
      if(scenario==='race'&&++attempts===1)throw Error('[update_deferred] WebDAV request started');
      events.push('restart');
    };
    controller.register(api,raw,()=>options,()=>'zh',automatic=>automatic&&ready,async()=>{
      await Promise.resolve();events.push('saved');
      if(scenario==='opt-out')options.autoInstall=options.autoRestart=false;
      if(scenario==='different source')options.source='github';
    });
    const root={isConnected:true,ownerDocument:document,replaceChildren(){}};
    await controller.mount(root);
    if(scenario==='manual check')await buttons.get('plugins.update.check')();
    else await controller.check(false,options.autoInstall,source);
    if(['busy','race'].includes(scenario)){
      assert.equal(timers.length,1);assert.equal(timers[0].delay,5000);
      assert.ok(!events.includes('restart'));
      ready=true;await timers.shift().fn();
    }
    const success=['fresh','staged','busy','race','in-flight opt-in','manual check'].includes(scenario);
    if(success)await controller.check(true,true,source);
    assert.equal(events.filter(e=>e==='restart').length,success?1:0);
    if(success)assert.deepEqual(events.slice(-2),['saved','restart']);
    assert.equal(downloads,['staged','manual-only'].includes(scenario)?0:1);
    assert.equal(timers.length,0);
  });
}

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

for(const scenario of ['explicit','legacy','busy','split','already active']){
  test('Android host and file pane activate together / '+scenario,async()=>{
    const rev='d'.repeat(64),base='http://tauri.localhost/';
    const nav=[],commands=new Map();
    const frame={matches:s=>s==='iframe.file-pane'};
    const hostPinned=scenario==='already active'?rev:'bundled';
    const host={document:{baseURI:base+'__rhfiles_cordis/'+hostPinned+'/',getElementById:id=>id==='workbench'?{contains:f=>f===frame}:null},
      location:{href:base+'?layout=wide',replace:s=>nav.push(s)},RHFilesWorkbench:{dual:()=>scenario==='split'}};
    const prev=scenario==='explicit';
    const pane=base+'__rhfiles_cordis/'+(prev?'bundled':rev)+'/index.html?pane=first';
    const api={register:(id,f)=>commands.set(id,f),invoke:(id,p)=>commands.get(id)(p)};
    let confirmed=0;
    const raw=async k=>{if(k==='component_status')return {revision:rev};if(k==='component_boot_ok'){confirmed++;return true;}throw Error(k);};
    const sandbox=vm.createContext({URL,document:{baseURI:pane},location:{href:prev?pane:base+'index.html?pane=first',replace:()=>assert.fail('must reload owner')},
      parent:host,frameElement:frame,api,raw,idle:()=>scenario!=='busy',setTimeout:f=>f()});
    vm.runInContext(readFileSync(new URL('../../android/web/js/component-updates.js',import.meta.url),'utf8'),sandbox);
    vm.runInContext("componentUpdates.register(api,raw,()=>({}),()=>'zh',idle)",sandbox);
    if(prev)await api.invoke('plugins.update.activate');
    else await vm.runInContext('componentUpdates.confirmBoot()',sandbox);
    if(prev||scenario==='legacy'){
      assert.deepEqual(nav,[base+'?layout=wide&rhfiles-revision='+rev]);
      assert.equal(confirmed,0);
    }else assert.deepEqual(nav,[]);
  });
}

test('a second window keeps its pinned document across a provider-only update',async()=>{
  const actions=new Map(),buttons=new Set();
  const api={register:(id,fn)=>actions.set(id,fn),invoke:(id,p)=>actions.get(id)(p)};
  const doc={baseURI:'https://tauri.localhost/__rhfiles_cordis/bundled/index.html',createElement:()=>({append(){},setAttribute(){}})};
  const context=vm.createContext({URL,document:doc,RHFilesUI:{listen:(_,event,fn,options,id)=>buttons.add(id)}});
  const js=readFileSync(new URL('../../src/js/component-updates.js',import.meta.url),'utf8');
  const controller=vm.runInContext(js+';componentUpdates',context);
  const state={revision:'a'.repeat(64),sequence:2,compatibleDocuments:['bundled']};
  controller.register(api,async()=>state,()=>({source:'primary'}),()=>'zh');
  const node={ownerDocument:doc,isConnected:true,replaceChildren(){}};
  await controller.mount(node);
  assert.deepEqual([...buttons],['plugins.update.check']);
  state.revision='b'.repeat(64);
  state.compatibleDocuments=[state.revision];
  await controller.mount(node);
  assert.ok(buttons.has('plugins.update.activate'));
});
