import test from 'node:test';
import assert from 'node:assert/strict';
import m from '../../android/web/js/list-model.js';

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
