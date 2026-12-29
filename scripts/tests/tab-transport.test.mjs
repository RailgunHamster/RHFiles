import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {webcrypto} from 'node:crypto';

// Drive the shipped transport with a controlled clock. A slow native reply
// must neither queue hundreds of obsolete positions nor swallow the release.
function transport(snapshot=()=>({model:{panes:[]}})){
  const events=new Map(),requests=[],timers=new Map(),frames=new Map();
  let now=10,seq=0;
  const input={style:{},focus(){},setAttribute(){},setPointerCapture(){}};
  const win={__TAURI_INTERNALS__:{invoke:(cmd,{frame})=>{
    assert.equal(cmd,'workspace_frame');
    return new Promise(resolve=>requests.push({frame,reply:result=>resolve({frame:frame.sequence,scrolls:[],...result})}));
  }}};
  const listen=(node,type,fn)=>{
    if(!events.has(node))events.set(node,new Map());
    events.get(node).set(type,fn);
  };
  const env={window:win,document:{createElement:()=>input,body:{appendChild(){}}},RHFilesUI:{listen},
    innerWidth:1000,innerHeight:500,devicePixelRatio:2,crypto:webcrypto,queueMicrotask,
    performance:{now:()=>now},setTimeout:(fn,delay)=>{timers.set(++seq,{fn,at:now+delay});return seq},
    clearTimeout:id=>timers.delete(id),requestAnimationFrame:fn=>{frames.set(++seq,fn);return seq},
    cancelAnimationFrame:id=>frames.delete(id)};
  runInNewContext(readFileSync(new URL('../../src/js/workspace-runtime.js',import.meta.url),'utf8'),env);
  const api=win.RHWorkspaceRuntime.create({blocked:()=>false,snapshot});
  function dispatch(type,x,pointerId=1,trusted=true){
    const e={type,isTrusted:trusted,isPrimary:true,clientX:x,clientY:10,pointerId,pointerType:'mouse',button:0,buttons:type==='pointerup'?0:1,
      timeStamp:now,target:x<0?env.document:input,stopPropagation(){}};
    events.get(win)?.get(type)?.(e);
    if(e.target===input)events.get(input)?.get(type)?.(e);
  }
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  async function advance(ms){
    now+=ms;
    for(const [id,t] of timers)if(t.at<=now){timers.delete(id);t.fn()}
    await settle();
  }
  return {api,dispatch,requests,advance,frames,async start(){
    const [id,cb]=frames.entries().next().value;
    frames.delete(id);cb(now);requests[0].reply();await settle();
    assert(api.active(),api.state().reason);
  }};
}
test('captured mouse: backlog collapses to the latest sample and releases outside exactly once',async()=>{
  const q=transport();
  await q.start();
  q.dispatch('pointerup',-1);
  await q.advance(10);
  q.dispatch('pointerdown',22);
  await q.advance(0);
  await q.advance(1);
  assert.equal(q.requests.length,2);
  for(let i=0;i<500;i++)q.dispatch('pointermove',i);
  assert.equal(q.requests.length,2);
  q.requests[1].reply();
  await q.advance(6);
  assert.equal(q.requests.length,2);
  await q.advance(1);
  assert.equal(q.requests.length,3);
  const latest=q.requests[2].frame;
  assert.equal(latest.events.length,1);
  assert.equal(latest.events[0].x,499);
  assert.equal(latest.model,undefined);
  q.dispatch('pointerup',-50,2);
  q.dispatch('pointermove',-31);
  q.dispatch('pointerup',-50);
  q.dispatch('pointerup',-55);
  assert.equal(q.requests.length,3);
  q.requests[2].reply();
  await q.advance(1);
  assert.deepEqual(Array.from(q.requests[3].frame.events,e=>[e.kind,e.x]),[['move',-31],['up',-50]]);
  assert.equal(q.frames.size,0);
  q.requests[3].reply();
});

test('only a second right press refreshes a dismissed Windows menu before hit testing',async()=>{
  for(const button of [0,2]){
    let overlay={kind:'web-menu'};
    const q=transport(()=>({model:{panes:[],overlay}}));
    await q.start();
    overlay=null;
    q.api.invalidate();
    for(const kind of ['down','up'])q.api.send({kind,pointer:1,x:12,y:22,button});
    await q.advance(0);
    await q.advance(1);
    const {frame,reply}=q.requests[1];
    assert.deepEqual(Array.from(frame.events,e=>e.kind),['down','up']);
    if(button===2)assert.equal(frame.model.overlay,null);
    else assert.equal(frame.model,undefined,'left click must only dismiss the existing menu');
    reply();
  }
});

test('only a live native file hit may transfer to Windows, once, before release',async()=>{
  for(const mode of ['outside','slow','stationary','cancelled','untrusted','tab','late']){
    const calls=[];
    const q=transport(()=>({
      model:{panes:[]},
      outside:async()=>mode==='stationary'||mode==='cancelled',
      externalDrag:(press,pane,count,row)=>{calls.push([press.pointerId,pane,count,row]);return true}
    }));
    await q.start();
    q.dispatch('pointerdown',50,1,mode!=='untrusted');
    q.dispatch('pointermove',mode==='slow'?1020:200);
    await q.advance(10);
    if(mode==='late')q.dispatch('pointerup',-40);
    q.requests[1].reply(mode==='tab'?{}:{fileDrag:[1,1,3,12]});
    await q.advance(1);
    if(mode==='cancelled')q.dispatch('pointercancel',200);
    if(['stationary','cancelled'].includes(mode))await q.advance(40);
    else if(mode!=='slow')q.dispatch('pointermove',-40);
    q.dispatch('pointermove',-60);
    await q.advance(42);
    assert.deepEqual(calls,['outside','slow','stationary'].includes(mode)?[[1,1,3,12]]:[],mode);
  }
});
