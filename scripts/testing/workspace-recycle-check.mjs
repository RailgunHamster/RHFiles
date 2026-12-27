// Runs in the explicitly generated workspace fixture. No real trash operations.
import assert from 'node:assert/strict';
export async function verifyRecycleResults({page,renderer,settle,click}){
  const initial=await page.evaluate(()=>recycleSelectedIds(getTab()));
  assert.equal(initial.length,3);
  const list=await page.evaluate(()=>RHWorkspace.state().scrolls.find(s=>s.id==='files:0').rect);
  await page.mouse.move(list.x+150,list.y+110);
  await page.mouse.wheel(0,580);
  await settle(()=>RHWorkspace.state().scrolls.find(s=>s.id==='files:0').offset>320);
  await page.waitForTimeout(340);
  const offset=()=>page.evaluate(()=>RHWorkspace.state().scrolls.find(s=>s.id==='files:0').offset);
  const before=await offset();
  for(const key of ['report','truncated','error']){
    await page.evaluate(key=>{
      const p=getTab(),m=recycleModel(p);
      Object.assign(m,{error:'',truncated:false,report:null});
      const items=(n,name)=>Array.from({length:n},(_,i)=>({name:name+' '+i+'.txt',code:'conflict'}));
      m[key]=key==='report'?{completed:[],skipped:items(25,'Skipped'),failed:items(58,'Failed')}:
        key==='error'?'Generated error':true;
      recyclePaint(p);RHWorkspace.invalidate();
    },key);
    await settle(async()=>RHWorkspace.active()&&(await RHWorkspace.inspect()).some(h=>h.id==='trash:0:notice'));
    assert.ok(Math.abs(before-await offset())<=1,'retain native scroll position for '+key);
    const state=await page.evaluate(()=>RHFilesAPI.invoke('recycle.results',{}));
    if(key==='report'){
      assert.equal(state.pages,3);
      assert.equal(state.rows[25].name,'Failed 0.txt');
      await renderer.capture('fixture-recycle-report');
    }
    await click('trash:0:notice');
    await settle(()=>RHWorkspace.active()&&RHWorkspace.state().panels.includes('file-dialog')&&!!document.querySelector('.recycle-details'));
    if(key==='report'){
      const count=()=>page.locator('.recycle-details-body section').count();
      assert.equal(await count(),40);
      await renderer.capture('fixture-recycle-details');
      await page.locator('[data-page="next"]').click({timeout:3000});
      await settle(()=>document.querySelector('.recycle-details output')?.textContent==='2 / 3');
      assert.equal((await page.evaluate(()=>RHFilesAPI.invoke('recycle.results.page',{page:2}))).rows.length,3);
      assert.equal(await count(),3);
      assert(await page.evaluate(()=>!!document.activeElement.closest('.recycle-details')),'keep focus at the last page');
      await page.locator('[data-page="previous"]').click({timeout:3000});
      await settle(()=>document.querySelector('.recycle-details output')?.textContent==='2 / 3');
      await page.locator('[data-page="previous"]').click({timeout:3000});
      await settle(()=>document.querySelector('.recycle-details output')?.textContent==='1 / 3');
      assert(await page.evaluate(()=>!!document.activeElement.closest('.recycle-details')),'keep focus at the first page');
    }
    if(key==='truncated')await page.evaluate(()=>RHFilesAPI.invoke('recycle.results.close',{}));
    else await page.keyboard.press('Escape');
    await settle(()=>!document.querySelector('.recycle-details')&&RHWorkspace.active()&&!RHWorkspace.state().panels.includes('file-dialog'));
    assert.deepEqual(await page.evaluate(()=>recycleSelectedIds(getTab())),initial);
    assert.ok(Math.abs(before-await offset())<=1,'restore list offset after dismissing '+key);
    console.log('PASS native recycle',key,'details, focus and selection at scroll',before);
  }
  await page.evaluate(()=>{const p=getTab();Object.assign(recycleModel(p),{error:'',report:null,truncated:false});recyclePaint(p);RHWorkspace.invalidate();});
  await page.mouse.move(list.x+150,list.y+110);
  await page.mouse.wheel(0,-2300);
  await settle(async()=>RHWorkspace.active()&&(await RHWorkspace.inspect()).some(h=>h.id==='trash-check:0:2'));
}
