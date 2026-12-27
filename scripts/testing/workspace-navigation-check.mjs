import assert from 'node:assert/strict';

// Use the input surface, not DOM mouseenter/click on the controls underneath.
export async function checkNavigation({page,renderer,box,click,settle}){
  await page.evaluate(()=>{
    const active=getTab();
    const files=Array.from({length:15},(_,i)=>({name:'Picture '+i+'.png',path:'C:\\Photos\\'+i+'.png',is_dir:false}));
    const start='C:\\Gallery\\2026\\上海照片';
    const parents=Array.from({length:160},(_,i)=>({name:'Album '+i,path:'C:\\Gallery\\Album '+i,is_dir:true}));
    window.navFixture={tabs:G.tabs,active:G.activeTab,original:listPathEntries,start,parents,reads:[],files,watch:!!G._watchTimer};
    // Suppress the independent 2s file watcher while counting preview reads.
    stopFileWatch();
    G.tabs=[{...active,path:start,id:41,entries:[parents[0],...files]},{...active,path:'C:\\Cold',id:42,_loaded:false,entries:[]}];
    G.activeTab=41;
    listPathEntries=async path=>{
      navFixture.reads.push(path);
      if(path==='C:\\Cold'||navFixture.hold)return new Promise(resolve=>{navFixture.reply=()=>resolve([{name:'Stale',path:path+'\\Stale',is_dir:true}]);});
      if(path!=='C:\\Gallery')throw Error('unexpected enumeration '+path);
      return [...files,...parents];
    };
    renderTabs();renderBreadcrumb(start);RHWorkspace.invalidate();
  });
  const hover=async id=>{
    const b=await box(id);assert.ok(b,'missing '+id);
    await page.mouse.move(b.x+22,b.y+b.h/2);
  };
  const preview=()=>page.evaluate(()=>document.querySelector('.tab-preview.visible')?.innerText||'');
  const hasPanel=kind=>page.evaluate(kind=>RHWorkspace.active()&&RHWorkspace.state().panels.includes(kind),kind);
  try{
    await settle(async()=>RHWorkspace.active()&&(await RHWorkspace.inspect()).some(h=>h.id==='tab:0:42'));
    await hover('tab:0:41');
    await page.waitForTimeout(100);
    assert.equal(await preview(),'','hover delay');
    await settle(()=>RHWorkspace.state().panels.includes('tab-preview'));
    assert.ok(await hasPanel('tab-preview'),'hover creates a native summary');
    assert.match(await preview(),/上海照片/);
    assert.equal(await page.locator('.tab-preview-item').count(),10);
    assert.deepEqual(await page.evaluate(()=>navFixture.reads),[],'loaded tab avoids another directory read');
    assert.ok(await page.evaluate(()=>fixtureImageLayer.draw.some(d=>d.Text?.[3]==='Picture 8.png')),'tenth entry visible');
    await renderer.capture('fixture-nav-summary');
    await hover('tab:0:42');
    await settle(()=>!!navFixture.reply);
    await hover('tab:0:41');
    await settle(()=>RHWorkspace.state().panels.includes('tab-preview')&&document.querySelector('.tab-preview.visible')?.innerText.includes('上海照片'));
    await page.evaluate(()=>navFixture.reply());
    assert.doesNotMatch(await preview(),/Stale/);
    await page.mouse.move(500,490);
    await settle(()=>!document.querySelector('.tab-preview.visible'));
    const id='crumb-menu:0:1';
    await click(id);
    await settle(()=>RHWorkspace.state().panels.includes('breadcrumb-menu'));
    assert.equal(await page.locator('#bc-dropdown .bc-dropdown-item').first().textContent(),'Album 0');
    assert.ok(await page.evaluate(()=>fixtureImageLayer.draw.some(d=>d.Text?.[3]==='Album 0')));
    await renderer.capture('fixture-nav-siblings');
    await page.locator('#bc-dropdown').evaluate(el=>{el.scrollTop=el.scrollHeight;});
    await settle(()=>fixtureImageLayer.draw.some(d=>d.Text?.[3]==='Album 159'));
    await page.keyboard.press('Escape');
    await settle(()=>!document.querySelector('.bc-dropdown.show'));
    await page.evaluate(()=>{navFixture.hold=true;navFixture.reply=null;});
    await click(id);
    await settle(()=>!!navFixture.reply);
    await page.keyboard.press('Escape');
    await page.evaluate(()=>navFixture.reply());
    assert.equal(await page.locator('.bc-dropdown.show').count(),0,'dismissed lookup stays dismissed');
    await page.evaluate(()=>{navFixture.hold=false;});
    const menu=await page.evaluate(()=>RHFilesAPI.invoke('navigation.breadcrumb.menu',{pane:'left',index:1}));
    assert.equal(menu.count,160);
    const tail=await page.evaluate(()=>RHFilesAPI.invoke('navigation.breadcrumb.items',{pane:'left',offset:100}));
    assert.deepEqual([menu.items.length,tail.items.length,tail.items.at(-1).name],[100,60,'Album 159']);
    await page.evaluate(()=>RHFilesAPI.invoke('navigation.breadcrumb.close',{}));
    assert.equal(await page.locator('.bc-dropdown.show').count(),0);
    const info=await page.evaluate(()=>RHFilesAPI.invoke('tabs.preview',{pane:'left',tabId:41}));
    assert.deepEqual([info.folders,info.files,info.items.length],[1,15,10]);
    await page.evaluate(()=>RHFilesAPI.invoke('tabs.preview.close',{}));
    assert.equal(await preview(),'');
    assert.equal(await page.evaluate(()=>getTab().path),'C:\\Gallery\\2026\\上海照片');
    console.log('PASS native tab summary, stale reads, folder menu, scrolling and automation');
  }finally{
    await page.evaluate(()=>{
      const f=navFixture;
      listPathEntries=f.original;
      G.tabs=f.tabs;G.activeTab=f.active;
      renderTabs();renderBreadcrumb(getTab().path);
      if(f.watch)startFileWatch();
      RHWorkspace.invalidate();delete window.navFixture;
    });
    await settle(async()=>(await RHWorkspace.inspect()).some(h=>h.id==='tab:0:'+G.activeTab));
  }
}
