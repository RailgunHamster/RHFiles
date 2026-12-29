import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read=path=>readFileSync(new URL('../../src/'+path,import.meta.url),'utf8');
const common=read('js/common.js');
function fixture(lang){
  const dict=JSON.parse(read('i18n/'+lang+'.json'));
  const ctx=vm.createContext({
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
test('HTML fallback counts unique drag paths and does not leak names in a multi-item image',()=>{
  const ctx=fixture('zh');
  let preview;
  const transfer={setData(){},setDragImage(node){preview=node}};
  const a={path:'D:/one',is_dir:true},b={path:'D:/two',is_dir:true};
  ctx.setRhfilesFileDragData(transfer,[a,a,null],false);
  assert.equal(preview,undefined);
  ctx.setRhfilesFileDragData(transfer,[a,b,a,null],true);
  assert.deepEqual(preview.children.map(t=>t.innerHTML),['folder','folder']);
  assert.equal(preview['aria-label'],'拖动 2 个文件夹');
  const payload=ctx.G._activeFileDragPayload;
  assert.equal(payload.sourcePane,'right');
  assert.deepEqual(Array.from(payload.paths),[a.path,b.path]);
  ctx.setRhfilesFileDragData(transfer,[a.path,b.path],false);
  assert.deepEqual(preview.children.map(t=>t.innerHTML),['file','file']);
  assert.equal(preview['aria-label'],'拖动 2 个项目');
});

test('ten folders have ten separate tiles in five columns and no visible count',()=>{
  const ctx=fixture('zh');
  const entries=Array.from({length:10},(_,i)=>({is_dir:true,name:i+'.png',path:'D:/'+i}));
  const ghost=ctx.buildFileDragGhost(entries);
  assert.equal(ghost.children.length,10);
  assert(ghost.children.every(t=>t.innerHTML==='folder'));
  assert.equal(ghost.style.gridTemplateColumns,'repeat(5, 32px)');
  assert(!ghost.textContent);
  const icon=name=>name.endsWith('.png')?'image':'txt';
  const snapshot=(a,b)=>JSON.parse(JSON.stringify(ctx.fileDragIcons(a,b,icon)));
  assert.deepEqual(snapshot(entries,entries.keys()),[['folder',10]]);
  entries[2000]={is_dir:false,name:'offscreen.png'};
  entries[2001]={is_dir:false,name:'other.txt'};
  assert.deepEqual(snapshot(entries,[2000,1,3,2001,-1,2008]),[['image',1],['folder',2],['txt',1]]);
});
