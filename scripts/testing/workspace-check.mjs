import {launchApp,sleep,until} from './app-session.mjs';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
const app=await launchApp({desktopId:'workspace-synthetic',emulateFocus:true});
try{
  const fixture=join(app.directory,'Workspace');
  mkdirSync(fixture);
  mkdirSync(join(fixture,'A-示例目录'));
  for(let i=0;i<329;i++)writeFileSync(join(fixture,'Row '+String(i).padStart(3,'0')+'.txt'),'RHFiles fixture '+i);
  console.log('Isolated artifacts',app.artifactDir);
  const script=readFileSync(new URL('./workspace-driver.js',import.meta.url),'utf8');
  await app.evaluate('window.workspaceTestResult=null;('+script+')('+JSON.stringify(fixture)+').then(value=>window.workspaceTestResult=value);true');
  const result=await until(()=>app.evaluate('window.workspaceTestResult'),'native test runner',95000);
  writeFileSync(join(app.artifactDir,'workspace.json'),JSON.stringify(result,null,2));
  console.log(JSON.stringify(result));
  assert.equal(result.pass,true);
  // Real WebView pointer events through the same host, including pixel scaling.
  const hit=(await app.evaluate('RHWorkspace.inspect()')).find(h=>h.id==='file:0:5');
  assert.ok(hit);
  const p={x:hit.rect.x+hit.rect.w*.3,y:hit.rect.y+hit.rect.h*.5};
  await app.send('Input.dispatchMouseEvent',{...p,type:'mouseMoved'});
  await app.send('Input.dispatchMouseEvent',{...p,type:'mousePressed',button:'left',buttons:1,clickCount:1});
  await sleep(50);
  await app.send('Input.dispatchMouseEvent',{...p,type:'mouseReleased',button:'left',buttons:0,clickCount:1});
  await until(()=>app.evaluate('getTab().sel.size===1&&getTab().sel.has(5)'),'CDP pointer delivery');
  console.log('CDP pointer event OK');
  // Use only the private test directory. WebView2 delivers the mouse
  // events, the real file provider performs the moves and copy.
  async function dragRow(from,to,band=false,ctrl=false){
    const hits=await app.evaluate('RHWorkspace.inspect()');
    const rect=id=>hits.find(h=>h.id===id)?.rect;
    const header=rect('sort:0:name');
    assert.ok(header,'details name column');
    const point=(index,dx)=>{
      const r=rect('file:0:'+index);
      assert.ok(r,'file '+index);
      return {x:band?Math.min(header.x+header.w+14+dx,r.x+r.w-26):header.x+44,y:r.y+r.h/2};
    };
    const start=point(from,0),end=point(to,70);
    const event=(type,p,buttons)=>app.send('Input.dispatchMouseEvent',{...p,type,button:'left',buttons,clickCount:1,modifiers:ctrl?2:0});
    await event('mousePressed',start,1);
    for(let i=1;i<=6;i++)await event('mouseMoved',{x:start.x+(end.x-start.x)*i/6,y:start.y+(end.y-start.y)*i/6},1);
    await app.evaluate('RHWorkspace.inspect()');
    await event('mouseReleased',end,0);
  }
  const target=join(fixture,'A-示例目录');
  const ready=()=>until(()=>app.evaluate('RHWorkspace.active() && getTab().entries[0]?.is_dir && RHWorkspace.state().layout[0]?.count===getTab().entries.length'),'folder view',20000);
  await ready();
  await dragRow(2,4,true);
  await until(()=>app.evaluate('getTab().sel.size===3'),'marquee selection');
  const names=await app.evaluate('Array.from(getTab().sel,i=>getTab().entries[i].name)');
  assert.equal(new Set(names).size,3);
  assert.ok(names.every(name=>/^Row [0-9]{3}\.txt$/.test(name)));
  await dragRow(3,0);
  await until(()=>names.every(n=>existsSync(join(target,n))&&!existsSync(join(fixture,n))),'multi-file move',20000);
  for(const n of names)assert.equal(readFileSync(join(target,n),'utf8'),'RHFiles fixture '+Number(n.slice(4,7)));
  await until(()=>app.evaluate('getTab().entries.length===327'),'refresh after drop',20000);
  await app.evaluate('clearFinishedOperationTasks()');
  await ready();
  const name=await app.evaluate('getTab().entries[1].name');
  assert.match(name,/^Row [0-9]{3}\.txt$/);
  await dragRow(1,0,false,true);
  await until(()=>existsSync(join(target,name)),'Ctrl drag copy',20000);
  assert.equal(readFileSync(join(fixture,name),'utf8'),readFileSync(join(target,name),'utf8'));
  console.log('Native marquee, 3 file moves and Ctrl copy verified on disk');
}finally{await app.close();}
