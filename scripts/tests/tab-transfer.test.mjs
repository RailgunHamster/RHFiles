import assert from 'node:assert/strict';
import test from 'node:test';
import {context,load,deferred,plain} from '../testing/source.mjs';

function fixture(right=false) {
  const tab={id:17,path:'D:\\项目',sortF:'size',sortAsc:false,pinned:true};
  const moves=[],requests=[],channels=[],opened=deferred();
  const list=[tab],other=[{id:17,path:'C:\\other'}];
  const G={windowLabel:'main',homeDirPath:'C:\\home',tabs:right?other:list,rpTabs:right?list:other};
  const ctx=context({G,invoke:true,crypto:{randomUUID:()=>'nonce'},innerWidth:900,innerHeight:600,
    call:(cmd,args)=>{requests.push([cmd,plain(args)]);return opened.promise},
    addTab:(path,pane)=>{assert.equal(pane,right);moves.push(['add',path]);list.push({id:18,path})},
    closeTab:(id,pane)=>{assert.equal(pane,right);moves.push(['close',id]);list.splice(0,1)},
    saveTabState:()=>moves.push(['save']),
    BroadcastChannel:class {
      constructor(name){assert.equal(name,'rhfiles-tab-nonce');channels.push(this)}
      close(){this.closed=true}
    }});
  load(ctx,'tabs.js',['tabTransfers','detachWorkspaceTab','outsideTabWindow']);
  const start=()=>ctx.detachWorkspaceTab(17,right,-33,99);
  const ack=extra=>channels[0].onmessage({data:{label:'new',path:'D:\\项目',loaded:true,...extra}});
  return {ctx,tab,list,other,requests,channels,opened,start,ack,moves};
}

test('tab release coordinates are relative to the client, with exclusive far edges',()=>{
  const {ctx}=fixture();
  for(const [x,y,outside] of [[0,0,false],[899.5,599.5,false],[-1,0,true],[0,-1,true],[900,1,true],[1,600,true]])
    assert.equal(ctx.outsideTabWindow(x,y),outside);
});
for(const right of [false,true])test('transfer preserves the pane and sort state, including early acknowledgement, right='+right,async()=>{
  const f=fixture(right),result=f.start();
  assert.equal(await f.start(),false);
  assert.deepEqual(f.requests,[['open_new_window',{initialPath:f.tab.path,transfer:{
    token:'nonce',source:'main',x:-33,y:99,sortF:'size',sortAsc:false,pinned:true
  }}]]);
  f.ack();
  assert.deepEqual(f.moves,[]);
  f.opened.resolve('new');
  assert.equal(await result,true);
  assert.deepEqual(f.moves,[['add',right?'C:\\home':'home://'],['close',17],['save']]);
  assert.equal(f.other.length,1);
  assert.equal(f.channels[0].closed,true);
});
for(const reason of ['error','timeout','wrong window','different path','navigation failed','source replaced','source changed']){
  test('no source changes if '+reason,async()=>{
    const f=fixture();
    if(reason==='timeout')f.ctx.setTimeout=callback=>queueMicrotask(callback);
    const result=f.start();
    if(reason==='source replaced')f.list[0]={...f.tab};
    if(reason==='source changed')f.tab.path='C:\\changed';
    if(reason==='error')f.opened.reject(Error('closed'));
    else {
      f.opened.resolve('new');
      if(reason!=='timeout')f.ack(reason==='wrong window'?{label:'stale'}:
        reason==='different path'?{path:'C:\\other'}:{loaded:reason!=='navigation failed'});
    }
    assert.equal(await result,false);
    assert.deepEqual(f.moves,[]);
    assert.equal(f.channels[0].closed,true);
  });
}
