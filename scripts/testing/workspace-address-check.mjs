import assert from 'node:assert/strict';

export async function checkAddress(page,renderer,settle){
  const field='#path-input', option='#address-suggest .address-suggest-item';
  const before=await page.evaluate(()=>getTab().path);
  const rect=await page.evaluate(async()=>(await RHWorkspace.inspect()).find(h=>h.id==='address:0').rect);
  await page.mouse.click(rect.x+rect.w-43,rect.y+rect.h/2);
  await settle(()=>RHWorkspace.active()&&RHWorkspace.state().panels.includes('address-editor'));
  const bounds=await page.locator(field).boundingBox();
  for(const [name,key] of Object.entries({x:'x',y:'y',width:'w',height:'h'}))assert(Math.abs(bounds[name]-rect[key])<1,'native address '+name);
  await page.evaluate(()=>{
    window.qaList=listPathEntries;
    window.qaPending=[];
    listPathEntries=async path=>path.startsWith('C:\\Testing')?new Promise(resolve=>qaPending.push(resolve)):qaList(path,'');
  });
  const release=(i,folder)=>page.evaluate(({i,folder})=>qaPending[i]([{name:folder,path:'C:\\Testing\\'+folder,is_dir:true}]),{i,folder});
  await page.fill(field,'C:\\Testing\\old');
  await settle(()=>qaPending.length===1);
  await page.fill(field,'C:\\Testing\\new');
  await settle(()=>qaPending.length===2);
  await release(1,'new-directory');
  await settle(()=>document.querySelector('#address-suggest .address-suggest-path')?.textContent.endsWith('new-directory'));
  await release(0,'old-directory');
  await page.waitForTimeout(150);
  assert.equal(await page.locator(option).count(),1);
  assert.match(await page.locator(option).textContent(),/new-directory/);
  await page.keyboard.press('ArrowDown');
  await settle(()=>!!document.querySelector('#address-suggest .active'));
  await renderer.capture('fixture-address-suggestions');
  await page.keyboard.press('Tab');
  assert.equal(await page.inputValue(field),'C:\\Testing\\new-directory');
  await page.fill(field,'C:\\Testing\\late');
  await settle(()=>qaPending.length===3);
  await page.keyboard.press('Escape');
  await release(2,'late-directory');
  await page.waitForTimeout(150);
  assert.equal(await page.locator(option).count(),0);
  assert.equal(await page.evaluate(()=>getTab().path),before);
  await settle(()=>RHWorkspace.active()&&!RHWorkspace.state().panels.includes('address-editor'));
  await page.keyboard.press('Control+l');
  await settle(()=>RHWorkspace.active()&&RHWorkspace.state().panels.includes('address-editor'));
  await page.fill(field,'C:\\Testing\\click');
  await settle(()=>qaPending.length===4);
  await release(3,'clicked');
  await settle(()=>document.querySelector('#address-suggest .address-suggest-path')?.textContent.endsWith('clicked'));
  await page.evaluate(()=>{
    window.qaNavigate=navigateAddressInput;
    navigateAddressInput=async(path,right)=>{window.qaPicked={path,right};return true;};
  });
  await page.locator(option).click({timeout:3500});
  await settle(()=>RHWorkspace.active()&&window.qaPicked&&!RHWorkspace.state().panels.includes('address-editor'));
  assert.deepEqual(await page.evaluate(()=>qaPicked),{path:'C:\\Testing\\clicked',right:false});
  await page.evaluate(()=>{listPathEntries=qaList;navigateAddressInput=qaNavigate;});
  console.log('PASS native address alignment, stale and dismissed queries, keyboard and mouse');
}
