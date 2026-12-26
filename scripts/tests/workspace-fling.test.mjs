import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

// Use an exact gesture timeline independent of CDP delivery and display refresh.
function list(){
  let motion,now=0;
  const view={id:'files:0',offset:25000,max:50000,rect:{x:0,y:0,w:390,h:800}};
  const panes=[{current:()=>true}];
  const window={__TAURI_INTERNALS__:{invoke(){}},parent:{RHWorkspace:{state:()=>({scrolls:[view],panels:[]})}}};
  runInNewContext(readFileSync(new URL('../../android/web/js/workspace-mobile.js',import.meta.url),'utf8'),
    {window,RHWorkspaceRuntime:{create:a=>{motion=a.motion}},performance:{now:()=>now}});
  window.RHMobileWorkspace.host({});
  const pointer=(type,y,t)=>motion.pointer({pointerType:'touch',pointerId:1,type:'pointer'+type,clientX:90,clientY:y,timeStamp:now=t},panes);
  function advance(t){
    now+=t;
    const events=[];
    motion.advance([view],events);
    if(events.length)view.offset=events[0].delta;
    return view.offset;
  }
  function flick(speed,hold=0){
    const t=now;
    pointer('down',400,t);
    for(let j=1;j<=5;j++)pointer('move',400-speed*j*8,t+j*8);
    pointer('up',400-speed*40,t+40+hold);
    view.offset+=speed*40;
    motion.acknowledge([view],[{kind:'up',pointer:1,time:now}]);
    return view.offset;
  }
  return {pointer,flick,advance};
}
function coast(speed,hold=0){
  const l=list(),release=l.flick(speed,hold);
  return l.advance(2000)-release;
}
test('fast flicks follow a bounded superlinear distance curve in both directions',()=>{
  const ratio=coast(4)/coast(2);
  assert.ok(ratio>3.2&&ratio<3.4,ratio);
  assert.ok(coast(4)>2000);
  assert.equal(coast(4),-coast(-4));
  assert.equal(coast(12),coast(8));
  assert.equal(coast(2,120),0);
  assert.equal(coast(.1),0);
});
test('only quick same-direction flings carry residual velocity',()=>{
  function next(speed){
    const l=list();
    l.flick(2);
    l.advance(70);
    const origin=l.flick(speed);
    return l.advance(2000)-origin;
  }
  assert.ok(next(2)>coast(2)*1.4);
  assert.ok(Math.abs(next(-2)-coast(-2))<.001);
  assert.ok(Math.abs(next(.4)-coast(.4))<.001);
});
test('finger contact brakes without opening a file and dropped frames preserve distance',()=>{
  const l=list(),release=l.flick(3);
  for(const delay of [16,33,80,160])l.advance(delay);
  assert.ok(Math.abs(l.advance(2000)-release-coast(3))<.001);
  const stop=list();
  stop.flick(4);
  const before=stop.advance(60);
  stop.pointer('down',300,100);
  assert.equal(stop.pointer('up',300,170),'brake');
  assert.equal(stop.advance(500),before);
});
