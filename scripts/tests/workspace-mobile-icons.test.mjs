import test from 'node:test';
import assert from 'node:assert/strict';
import m from '../../android/web/js/list-model.js';

test('location refresh keeps internal thumbnails and only acknowledges submitted textures',async()=>{
  const loader=m.thumbnailLoader(async e=>'thumb:'+e.path);
  const root='/storage/emulated/0';
  const entries=[root+'/a.jpg',root+'1/a.jpg','remote://demo/a.jpg'].map(path=>({path,size:1,modifiedMs:7}));
  for(const entry of entries)await loader.load(entry,()=>true);
  const staged=loader.stage(entries[0],'displayed');
  assert.equal(loader.textureKey(entries[0]),undefined);
  staged.record.submitted=true;
  loader.clear(root);
  assert.equal(loader.textureKey(entries[0]),'displayed');
  assert.equal(loader.stage(entries[0],'again'),undefined);
  assert.equal(loader.peek({...entries[0],modifiedMs:8}),'');
  for(const other of entries.slice(1))assert.equal(loader.peek(other),'');
  loader.clear();
  assert.equal(loader.peek(entries[0]),'');
});

test('texture reuse follows live, successful thumbnails only',async()=>{
  let reads=0;
  const loader=m.thumbnailLoader(async e=>{reads++;return e.path==='missing'?null:'picture';},{capacity:2});
  const entry={path:'cover',modifiedMs:4,size:42,coverShowHidden:false,coverEpoch:12};
  const live=()=>true;
  assert.equal(await loader.load(entry,live,'first'),'picture');
  assert.equal(loader.textureKey({...entry}),'first');
  for(const change of [{modifiedMs:5},{size:0},{coverShowHidden:true},{coverEpoch:13}])
    assert.equal(loader.textureKey({...entry,...change}),undefined);
  assert.equal(await loader.load({path:'missing'},live,'empty'),'');
  assert.equal(loader.textureKey({path:'missing'}),undefined);
  assert.equal(await loader.load({path:'detached'},()=>false,'gone'),'');
  assert.equal(loader.textureKey({path:'detached'}),undefined);
  assert.equal(reads,2);
  await loader.load({path:'other'},live,'third');
  assert.equal(loader.textureKey(entry),undefined);
  loader.clear();
  assert.equal(loader.textureKey({path:'other'}),undefined);
});
