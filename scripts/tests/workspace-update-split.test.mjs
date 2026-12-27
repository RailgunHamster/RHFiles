import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../../src/js/workspace-navigation.js',import.meta.url),'utf8');
function windowFixture(){
  const G={windowLabel:'qa',activeTab:0,activeRpTab:21,rpInitialized:true,dualOn:true,lastActivePane:'right'};
  const data=new Map();
  const location={href:'https://tauri.localhost/?rhfiles-revision='+'c'.repeat(64)};
  let saves=0,opens=0;
  const context=vm.createContext({window:{},document:{},URL,G,location,RHFilesUI:{listen(){}},
    sessionStorage:{getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)},
    saveTabState(){saves++;},toggleDualPane(value){G.dualOn=value;opens++;}});
  const nav=vm.runInContext(source+'\ndesktopWorkspaceNavigation',context);
  return {G,data,location,nav,counts:()=>[saves,opens]};
}

test('Cordis reload restores a split and its focus once, including left tab zero',()=>{
  for(const focus of ['right','left']){
    const {G,nav,data,counts}=windowFixture();
    G.lastActivePane=focus;
    nav.saveForUpdate();
    G.dualOn=false;G.lastActivePane='left';
    nav.install();
    assert.equal(G.dualOn,true);
    assert.equal(G.lastActivePane,focus);
    assert.equal(data.size,0);
    G.dualOn=false;
    nav.install();
    assert.deepEqual(counts(),[1,1]);
  }
});

test('closed split, normal launch, wrong window and stale tab identities stay closed',()=>{
  for(const variant of ['closed','ordinary','window','left','right','missing']){
    const {G,location,nav,data,counts}=windowFixture();
    G.dualOn=variant!=='closed';
    nav.saveForUpdate();
    G.dualOn=false;
    if(variant==='ordinary')location.href='https://tauri.localhost/';
    if(variant==='window')G.windowLabel='other';
    if(variant==='left')G.activeTab++;
    if(variant==='right')G.activeRpTab++;
    if(variant==='missing')G.rpInitialized=false;
    nav.install();
    assert.equal(G.dualOn,false,variant);
    assert.deepEqual(counts(),[1,0]);
    assert.equal(data.size,0);
  }
});
