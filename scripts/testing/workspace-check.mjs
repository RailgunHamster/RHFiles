import {launchApp,sleep,until} from './app-session.mjs';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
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
}finally{await app.close();}
