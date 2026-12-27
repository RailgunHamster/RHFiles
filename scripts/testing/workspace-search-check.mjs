import assert from 'node:assert/strict';

export async function checkSearch({page,renderer,click,box,settle}){
  const field='#filter-input';
  await page.evaluate(()=>showTypeSearchHud('Row',2,329,false,false));
  await settle(()=>RHWorkspace.active()&&RHWorkspace.state().panels.includes('type-search'));
  assert.equal(await page.evaluate(()=>{
    const b=document.querySelector('.type-search-hud').getBoundingClientRect();
    return document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)?.id;
  }),'rh-workspace-input');
  await renderer.capture('fixture-search-keyboard');
  await page.evaluate(()=>resetTypeSearch());
  await click('search');
  await settle(()=>document.activeElement.id==='filter-input');
  await settle(()=>RHWorkspace.active()&&RHWorkspace.state().panels.includes('search-editor'));
  const state=await page.evaluate(()=>RHWorkspace.state());
  assert(state.panels.includes('search-editor')&&await page.evaluate(()=>RHWorkspace.active()),
    'search click left the native workspace: '+JSON.stringify([state.reason,state.panels]));
  const rect=await box('search'),input=await page.locator(field).boundingBox();
  assert(input.x>=rect.x-1&&input.x+input.width<=rect.x+rect.w-76&&Math.abs(input.y+input.height/2-rect.y-rect.h/2)<2);
  await renderer.capture('fixture-search');
  await page.evaluate(()=>{
    window.qaSearchCalls=[];
    window.qaOldSearchCall=window.call;
    window.call=(cmd,args)=>{
      if(!['search_recursive','quick_search'].includes(cmd))return qaOldSearchCall(cmd,args);
      return new Promise((resolve,reject)=>qaSearchCalls.push({cmd,args,resolve,reject}));
    };
  });
  const search=async text=>{
    await page.fill(field,text);
    await page.keyboard.press('Enter');
  };
  await search('first');
  await settle(()=>qaSearchCalls.length===1);
  await search('second');
  await settle(()=>qaSearchCalls.length===2);
  await page.evaluate(()=>{
    const base=getTab().path;
    qaSearchCalls[1].resolve(['Summer','Winter'].map(folder=>({
      path:base+'\\common\\extra-long-directory-name-for-clipping\\'+folder+'\\photo.png',
      name:'photo.png',extension:'png',is_dir:false,kind:'image',size:200
    })));
  });
  await settle(()=>getTab().entries.length===2&&G.searchQuery==='second'&&RHWorkspace.active());
  await page.evaluate(()=>qaSearchCalls[0].reject('late'));
  await settle(async()=>(await RHWorkspace.inspect()).some(h=>h.id==='file:0:1'));
  const rows=await page.evaluate(()=>desktopWorkspaceBrowser.read(0,id=>id).rows(0,2));
  assert.match(rows[0].detail,/Summer$/);assert.match(rows[1].detail,/Winter$/);
  assert.equal(await page.locator('.search-error-state').count(),0);
  await renderer.capture('fixture-search-homonyms');
  await click('search:help');
  await settle(()=>RHWorkspace.active()&&RHWorkspace.state().panels.includes('search-help'));
  await renderer.capture('fixture-search-help');
  await page.keyboard.press('Escape');
  await settle(()=>!RHWorkspace.state().panels.includes('search-help'));
  await click('file:0:1');
  await settle(()=>getTab().sel.has(1));
  await click('search');
  await settle(()=>document.activeElement.id==='filter-input');
  await search('fail');
  await settle(()=>qaSearchCalls.length===3);
  await page.evaluate(()=>qaSearchCalls[2].reject('SEARCH_TIMEOUT|Generated timeout'));
  await settle(()=>RHWorkspace.active()&&RHWorkspace.state().panels.includes('search-failure'));
  assert.deepEqual(await page.evaluate(()=>[getTab().sel.size,getTab().entries.length]),[0,0]);
  assert.equal(await box('file:0:1'),undefined);
  await renderer.capture('fixture-search-error');
  await page.locator('.search-error-state button.primary').click({timeout:4000});
  await settle(()=>qaSearchCalls.length===4);
  await page.evaluate(()=>qaSearchCalls[3].resolve([]));
  await settle(()=>RHWorkspace.active()&&document.querySelector('.file-list-empty')?.textContent===t('search.noResults'));
  await page.evaluate(()=>RHFilesAPI.invoke('search.close',{pane:'left'}));
  await settle(()=>getTab().entries.length===330&&RHWorkspace.active());
  await page.evaluate(()=>RHFilesAPI.invoke('search.focus',{pane:'left'}));
  await settle(()=>RHWorkspace.state().panels.includes('search-editor'));
  await page.fill(field,'cancel');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(420);
  assert.equal(await page.evaluate(()=>qaSearchCalls.length),4);
  await page.evaluate(()=>toggleDualPane(true));
  await settle(()=>G.dualOn&&G.rp?._loaded&&RHWorkspace.state().layout.length===2);
  await page.evaluate(()=>RHFilesAPI.invoke('search.focus',{pane:'left'}));
  await settle(()=>RHWorkspace.state().panels.includes('search-editor'));
  await page.fill(field,'before timer');
  await page.evaluate(()=>activatePane('right'));
  await page.waitForTimeout(420);
  assert.equal(await page.evaluate(()=>qaSearchCalls.length),4,'switch before timer must not retarget the new pane');
  await page.evaluate(()=>RHFilesAPI.invoke('search.focus',{pane:'right'}));
  await search('before switch');
  await settle(()=>qaSearchCalls.length===5);
  await page.evaluate(()=>{
    activatePane('left');activatePane('right');
    qaSearchCalls[4].resolve([{name:'late.png',path:'C:/Workspace/late.png'}]);
  });
  assert.equal(await page.evaluate(()=>!!G.rp._searchResult||!!getTab()._searchResult),false);
  await page.evaluate(()=>{
    window.qaQuery=RHFilesAPI.invoke('search.run',{pane:'right',query:'sample',mode:'wildcard',scope:'folder'});
  });
  await settle(()=>qaSearchCalls.length===6);
  assert.equal(await page.evaluate(()=>qaSearchCalls[5].args.query),'wildcards:sample');
  await page.evaluate(()=>qaSearchCalls[5].resolve([{name:'sample.txt',path:G.rp.path+'\\sample.txt'}]));
  const result=await page.evaluate(()=>qaQuery);
  assert.equal(result.count,1,JSON.stringify(result));
  await page.evaluate(()=>activatePane('left'));
  assert.equal(await page.inputValue(field),'');
  assert.equal(await page.evaluate(()=>getTab().entries.length),330);
  await page.evaluate(()=>activatePane('right'));
  assert.equal(await page.inputValue(field),'sample');
  await page.evaluate(()=>RHFilesAPI.invoke('search.close',{pane:'right'}));
  await page.evaluate(()=>{toggleSearchMode('normal');toggleDualPane(false);activatePane('left');});
  await settle(()=>!G.dualOn&&RHWorkspace.active()&&RHWorkspace.state().layout.length===1);
  await page.evaluate(()=>{
    const original=window.call;
    window.call=(cmd,args)=>{
      if(cmd==='log_error'&&args.message?.includes('missing'))return Promise.resolve();
      if(cmd==='list_dir'&&args.path.endsWith('missing'))return Promise.reject('not found');
      return original(cmd,args);
    };
    return navigateTo('C:\\Workspace\\missing');
  });
  await settle(()=>RHWorkspace.active()&&RHWorkspace.state().panels.includes('navigation-failure'));
  assert.equal(await box('file:0:1'),undefined);
  await page.evaluate(()=>{window.call=qaOldSearchCall;});
  await page.locator('.navigation-error button.primary').click({timeout:4000});
  await settle(()=>getTab()._loaded&&getTab().path.endsWith('missing'));
  await page.evaluate(()=>navigateTo('C:\\Workspace'));
  await page.evaluate(()=>{window.call=qaOldSearchCall;delete window.qaSearchCalls;delete window.qaOldSearchCall;});
  await settle(async()=>RHWorkspace.active()&&(await RHWorkspace.inspect()).some(h=>h.id==='file:0:6'));
  console.log('PASS search stays native, same-name paths, stale failure, empty results, retry, selection reset and Escape');
  console.log('PASS switch before timer, cross-pane ABA, search API, location failure and retry');
}
