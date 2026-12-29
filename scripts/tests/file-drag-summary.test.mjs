import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read=path=>readFileSync(new URL('../../src/'+path,import.meta.url),'utf8');
const common=read('js/common.js');
function fixture(lang){
  const dict=JSON.parse(read('i18n/'+lang+'.json'));
  const ctx=vm.createContext({
    _lang:lang,
    t:(key,{count})=>dict[key].replace('{count}',count),
    document:{createElement:()=>({style:{},children:[],remove(){},setAttribute(k,v){this[k]=v},appendChild(node){this.children.push(node)}}),body:{appendChild(){}}},
    _builtinIcon:e=>e.is_dir?'folder':'file',
    setTimeout:fn=>fn(),rememberRhfilesFileDragSource(){},currentFileDragWindowId:()=>'a',
    G:{},RHFILES_FILE_DRAG_MIME:'application/rhfiles',RHFILES_FILE_DRAG_PREFIX:'paths:',
  });
  const fn=common.slice(common.indexOf('function fileDragSummary('),common.indexOf('\n}',common.indexOf('function setRhfilesFileDragData('))+2);
  vm.runInContext(fn,ctx);
  return ctx;
}

test('full selection preserves offscreen types, unknown metadata and locale',()=>{
  const entries=Array.from({length:2001},(_,i)=>({path:'D:/'+i+'.txt',is_dir:i!==2000}));
  for(const [lang,folders,files,items] of [['zh','拖动 2 个文件夹','拖动 2 个文件','拖动 2001 个项目'],
    ['en','Dragging 2 folders','Dragging 2 files','Dragging 2001 items']]){
    const {fileDragSummary:summary}=fixture(lang);
    assert.equal(summary(entries,new Set([0,1999])),folders);
    assert.equal(summary(entries),items);
    assert.equal(summary(entries,new Set([0,-1,3000])),'');
    assert.equal(summary([{path:'a',is_dir:false},{path:'b',is_dir:false}]),files);
    assert.equal(summary([...entries.slice(0,2000),{path:'unknown'}]),items);
  }
});
test('HTML fallback shows unique leaf names while preserving all original paths',()=>{
  const ctx=fixture('zh');
  let preview;
  const transfer={setData(){},setDragImage(node){preview=node}};
  const a={path:'D:/one',is_dir:true},b={path:'D:/two',is_dir:true};
  ctx.setRhfilesFileDragData(transfer,[a,a,null],false);
  assert.equal(preview,undefined);
  ctx.setRhfilesFileDragData(transfer,[a,b,a,null],true);
  assert.deepEqual(preview.children.map(t=>t.innerHTML),['folder','folder']);
  assert.deepEqual(preview.children.map(t=>t.children[0].textContent),['one','two']);
  assert.equal(preview['aria-label'],'拖动 2 个文件夹');
  const payload=ctx.G._activeFileDragPayload;
  assert.equal(payload.sourcePane,'right');
  assert.deepEqual(Array.from(payload.paths),[a.path,b.path]);
  ctx.setRhfilesFileDragData(transfer,[a.path,b.path],false);
  assert.deepEqual(preview.children.map(t=>t.innerHTML),['file','file']);
  assert.equal(preview['aria-label'],'拖动 2 个项目');
});

test('ten folders have ten names in two columns and no visible count',()=>{
  const ctx=fixture('zh');
  const entries=Array.from({length:10},(_,i)=>({is_dir:true,name:i+'.png',path:'D:/'+i}));
  const ghost=ctx.buildFileDragGhost(entries);
  assert.equal(ghost.children.length,10);
  assert(ghost.children.every(t=>t.innerHTML==='folder'));
  assert.equal(ghost.style.gridTemplateColumns,'repeat(2, minmax(0, 1fr))');
  assert.deepEqual(ghost.children.map(t=>t.children[0].textContent),entries.map(e=>e.name));
  assert(!ghost.textContent);
  const icon=(name,dir)=>dir?'folder':name.endsWith('.png')?'image':'txt';
  const snapshot=(a,b)=>JSON.parse(JSON.stringify(ctx.fileDragPages(a,b,icon)(0,10)));
  assert.deepEqual(snapshot(entries,entries.keys()),entries.map(e=>['folder',e.name,'']));
  entries[2000]={is_dir:false,name:'offscreen.png'};
  entries[2001]={is_dir:false,name:'other.txt'};
  assert.deepEqual(snapshot(entries,[2000,1,3,2001,-1,2008]),[['image','offscreen.png',''],['folder','1.png',''],['folder','3.png',''],['txt','other.txt','']]);
});

test('page through every selected name, preserving duplicate leaf provenance across pages',()=>{
  const ctx=fixture('zh');
  const items=Array.from({length:513},(_,i)=>({name:'folder-'+i,is_dir:true}));
  for(const [i,parent] of [[0,'场景'],[512,'角色']]){
    items[i]={name:'贴图',is_dir:true,path:'D:/art/'+parent+'/贴图'};
  }
  const page=ctx.fileDragPages(items,items.keys(),()=> 'folder');
  const visible=[];
  for(let start=0;start<items.length;start+=20)visible.push(...page(start,20));
  assert.deepEqual(visible.map(r=>r[1]),items.map(e=>e.name));
  assert.equal(visible[0][2],'场景');
  assert.equal(visible.at(-1)[2],'角色');
  assert.equal(ctx.buildFileDragGhost(items).children.at(-1).textContent,'另有 508 项');
});

test('HTML single and double column boundaries, disclosure and Unicode labels',()=>{
  const ctx=fixture('en');
  const name='城市👩🏽‍💻模型_abcdefghijklmnop_终版.png';
  for(const count of [2,5,6,10,11]){
    const g=ctx.buildFileDragGhost(Array.from({length:count},()=>({name,is_dir:false})));
    assert.equal(g.children.length,count>10?6:count);
    assert.equal(g.style.gridTemplateColumns.includes('repeat(2'),count>=6&&count<=10);
    assert.match(g.children[0].children[0].textContent,/^城市👩🏽‍💻.*….*\.png$/);
    if(count>10)assert.equal(g.children.at(-1).textContent,'6 more');
  }
});
