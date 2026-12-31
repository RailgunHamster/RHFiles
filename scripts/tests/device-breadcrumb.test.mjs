import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {context,load} from '../testing/source.mjs';

const P=createRequire(import.meta.url)('../../src/js/device-paths.js');
const group='a'.repeat(64),other='d'.repeat(64),peer='b'.repeat(64),second='c'.repeat(64);
const state=(name='Winserver',alias='')=>({
  groups:[{id:group.toUpperCase(),name:'RH',members:[
    {id:peer.toUpperCase(),name,server:{}},{id:second,name:'Claw',server:{}}
  ]},{id:other,name:'Work',members:[{id:peer,name:'Office',server:{}}]}],
  deviceAliases:alias?{[peer]:alias}:{}
});
function node(){
  return {dataset:{},children:[],style:{},get firstElementChild(){return this.children[0];},
    replaceChildren(){this.children=[];},append(...items){this.children.push(...items);},
    addEventListener(event,handler){this[event]=handler;}};
}
function setup(){
  const bars={breadcrumb:node(),'right-breadcrumb':node(),'path-input':{value:'rh://manually edited',selectionStart:6}};
  const calls=[],reads=[];
  const ctx=context({document:{createElement:node,getElementById:id=>bars[id]},G:{},_lang:'zh',
    RHFilesDevicePaths:P,window:{RHFilesAPI:{register(){}},RHWorkspace:{invalidate(){calls.push('redraw');}}},
    RHFilesAPI:{invoke:async(action,args)=>calls.push([action,{...args}])},
    t:key=>key==='recycle.title'?'回收站':key,showNotice:assert.fail,
    call:()=>new Promise(resolve=>reads.push(resolve)),requestAnimationFrame:f=>f()});
  load(ctx,'device-browser.js');
  load(ctx,'recycle.js',['isRecyclePath','parseRecycleDevice']);
  load(ctx,'common.js',['displayPath']);
  load(ctx,'tabs.js',['tabName','renderBreadcrumb','revealBreadcrumbTail']);
  const device=vm.runInContext('deviceBrowser',ctx);
  return {ctx,device,bars,calls,reads,left:bars.breadcrumb,right:bars['right-breadcrumb'],
    render:(path,r=false)=>ctx.renderBreadcrumb(path,r?'right-breadcrumb':undefined,null,null,r)};
}

test('restored device roots follow the accepted registry without replacing either address editor',async()=>{
  const {ctx,device,bars,calls,reads,left,right,render}=setup();
  const path=P.make(group,peer),folder=P.make(group,second,'/D/中文');
  render(path);render(folder,true);
  const initial=left.firstElementChild,leaf=right.children[4];
  assert.equal(initial.textContent,'RHFiles 设备');
  const old=device.refresh(),current=device.refresh();
  reads[1](state());await current;reads[0](state('stale'));assert.ok((await old).stale);
  assert.equal(left.firstElementChild,initial);
  assert.equal(initial.textContent,'Winserver');
  assert.equal(ctx.tabName(path),initial.textContent);
  assert.equal(device.copyAddress(path),'rh://Winserver/');
  assert.equal(right.firstElementChild.textContent,'Claw');
  assert.equal(leaf.textContent,'中文');
  assert.deepEqual(calls,['redraw']);
  const renamed=device.refresh();reads[2](state('Winserver','书房'));await renamed;
  assert.equal(initial.textContent,'书房');
  assert.equal(device.copyAddress(path),'rh://RH@书房/');
  assert.equal(right.children[4],leaf);
  assert.deepEqual(bars['path-input'],{value:'rh://manually edited',selectionStart:6});
  await leaf.click();
  assert.deepEqual(calls.at(-1),['devices.open',{group,peer:second,path:'/D/中文',pane:'right'}]);
  const reset=device.refresh();reads[3](state());await reset;
  assert.equal(initial.textContent,'Winserver');
});

test('same peer in two groups, remote trash, navigation away and revocation retain identity',async()=>{
  const {device,calls,reads,left,right,render}=setup();
  render(P.make(group,peer));render('recycle://device/'+other+'/'+peer,true);
  const current=device.refresh();reads[0](state());await current;
  assert.equal(left.firstElementChild.textContent,'Winserver');
  assert.equal(right.firstElementChild.textContent,'Office');
  assert.equal(right.children[1].textContent,'回收站');
  await right.firstElementChild.click();
  assert.deepEqual(calls.at(-1),['devices.open',{group:other,peer,path:'/',pane:'right'}]);
  const pending=device.refresh(),local=node();local.textContent='Documents';
  left.replaceChildren();left.append(local);
  reads[1]({groups:[]});await pending;
  assert.equal(local.textContent,'Documents');
  assert.equal(right.firstElementChild.textContent,'RHFiles 设备');
  assert.throws(()=>device.copyAddress(P.make(other,peer)),/device_not_found/);
});
