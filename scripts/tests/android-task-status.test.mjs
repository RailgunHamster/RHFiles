import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {parse} from 'acorn';
import {sourceRoot} from '../testing/source.mjs';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);

function fixture(jobs){
  const source=fs.readFileSync(path.join(sourceRoot,'android/web/js/features.js'),'utf8');
  const declarations=parse(source,{ecmaVersion:'latest'}).body[0].declarations[0].init.callee.body.body;
  const paintChipFn=declarations.find(n=>n.type==='FunctionDeclaration'&&n.id.name==='paintTaskChip');
  const fn=declarations.find(n=>n.type==='FunctionDeclaration'&&n.id.name==='pollJobs');
  const makeNode=(tag,cls,text)=>({tag,cls,textContent:text||'',children:[],attributes:{},setAttribute(k,v){this.attributes[k]=v;},append(...n){this.children.push(...n)},replaceChildren(...n){this.children=n;this.textContent=n.map(c=>c.textContent||'').join(' ');}});
  const chip=makeNode('button','native-task-chip');chip.hidden=true;
  const calls=[],ctx=vm.createContext({
    api:{tasksAvailable:()=>false,featuresAvailable:()=>true,native:async command=>{calls.push(command);return structuredClone(jobs);},indexStatus:async()=>({indexing:true})},
    app:{state:{route:{screen:'home'}}},lastJobs:[],active:j=>['queued','scanning','running','paused'].includes(j.state),
    names:{copy:'复制',move:'移动',trash:'移入回收站',delete:'永久删除'},states:{running:'进行中',queued:'排队',scanning:'计算大小',paused:'已暂停'},
    fmt:{size:()=>'',displayPath:p=>p,displayPathText:p=>p},ui:{el:makeNode,toast:()=>{}},
    document:{createElement:tag=>makeNode(tag)},
    $:()=>chip,refreshedJobs:new Set(),trackedJobs:new Map(),jobsSeeded:false,pollPromise:null,pollAgain:false,
    scheduleJobPoll:()=>{},paintJobs:()=>{},androidTasks:{},
  });
  vm.runInContext(source.slice(paintChipFn.start,paintChipFn.end)+'\n'+source.slice(fn.start,fn.end),ctx);
  return {chip,calls,poll:()=>vm.runInContext('pollJobs()',ctx)};
}
test('the live card follows the worker before the newest queued item, including zero progress deletes',async()=>{
  const jobs=[{id:'later',state:'queued',op:'copy',started:3},
    {id:'now',state:'running',op:'trash',started:2,files:5,done:0,total:0}];
  const f=fixture(jobs);await f.poll();
  assert.match(f.chip.attributes['aria-label'],/移入回收站.*0\/5 项 \(0%\).*共 2 个/);
  assert.equal(f.chip.children.at(-1).value,0);
  jobs[1].done=3;await f.poll();
  assert.match(f.chip.attributes['aria-label'],/60%/);
  jobs[1].state='completed';await f.poll();
  assert.match(f.chip.attributes['aria-label'],/排队中.*复制/);
  assert.equal(f.chip.children.at(-1).value,undefined);
  jobs[0].state='completed';await f.poll();assert.equal(f.chip.hidden,true);
});
test('completed file tasks never leave a needs-attention banner',async()=>{
  const f=fixture([{id:'done',state:'completed',failures:[],files:0,done:0}]);
  await f.poll();await f.poll();assert.equal(f.chip.hidden,true);
  assert.deepEqual(f.calls,['jobs','jobs']);
});
test('historical failures stay in history without creating a pending-work banner',async()=>{
  const jobs=[{id:'permission-denied',state:'failed'},{id:'old-done',state:'completed'}],f=fixture(jobs);
  await f.poll();assert.equal(f.chip.hidden,true);assert.equal(f.chip.textContent,'');assert.equal(jobs.length,2);
});
test('failures do not mask active tasks and running-to-failed hides the active banner',async()=>{
  const jobs=[{id:'old',state:'failed'},{id:'active',op:'copy',state:'running'}],f=fixture(jobs);
  await f.poll();assert.equal(f.chip.hidden,false);assert.match(f.chip.attributes['aria-label']||'',/复制/);
  jobs[1].state='failed';await f.poll();assert.equal(f.chip.hidden,true);assert.equal(f.chip.textContent,'');
});
test('failed and interrupted records only show results, with no replay/cancel/acknowledge buttons',()=>{
  const source=fs.readFileSync(path.join(sourceRoot,'android/web/js/features.js'),'utf8');
  const body=parse(source,{ecmaVersion:'latest'}).body[0].declarations[0].init.callee.body.body;
  const fn=body.find(n=>n.type==='FunctionDeclaration'&&n.id.name==='paintJobs');
  const node=(tag,cls,text)=>({tag,cls,text,children:[],append(...n){this.children.push(...n)},replaceChildren(...n){this.children=n}});
  const target=node('section');target.parentElement={scrollTop:123};
  const buttons=[],jobs=['failed','interrupted'].map((state,i)=>({id:String(i),state,op:'move',started:1,finished:2,files:2,done:1,bytes:5,total:10,current:'source',message:'HTTP 403',failures:[],outputs:['published-output']}));
  const context=vm.createContext({lastJobs:jobs,names:{move:'移动'},states:{failed:'失败',interrupted:'中断'},
    ui:{el:node},document:{createElement:node},fmt:require(path.join(sourceRoot,'android/web/js/format.js')),
    fileTaskGuidance:require(path.join(sourceRoot,'android/web/js/task-guidance.js')),
    active:j=>['running','queued','scanning','paused'].includes(j.state),
    button:label=>{buttons.push(label);return node('button','',label)},
    notice:(parent,text)=>parent.append(node('p','',text)),target,
  });
  vm.runInContext(source.slice(fn.start,fn.end)+'\npaintJobs(target)',context);
  assert.deepEqual(buttons,[]);assert.equal(target.parentElement.scrollTop,123);
  const text=JSON.stringify(target.children);assert.match(text,/HTTP 403/);assert.match(text,/published-output/);assert.equal(jobs.length,2);
});
