import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {workspaceArtifacts} from './workspace-protocol.mjs';

// Compare with the original header, using the same backing tabs at the same
// logical width. Paths below exist only in the isolated browser fixture.
export async function checkTabs(page,renderer,settle){
  const initial=page.viewportSize();
  await page.evaluate(()=>{window.qaTabs={tabs:G.tabs,activeTab:G.activeTab,nextTabId:G.nextTabId};});
  try{
    const labels=['rh://Host/Work/收集','C:\\Users\\Account\\AppData\\Local\\Packages\\Project One','C:\\Users\\Account\\AppData\\Local\\Packages\\Project Two','C:\\Users\\Account\\AppData\\Local\\Packages\\资料库','D:\\团队共享\\项目','D:\\Files','D:\\AI\\Media-喜欢的照片','D:\\AI','D:\\git','D:\\software\\Apps','Winserver/Shared/工作目录','D:\\Documents\\Archive','C:\\Users\\Account\\Desktop\\Builds\\release-0.1.167'];
    await page.setViewportSize({width:1800,height:870});
    await page.evaluate(labels=>{
      const orig=getTab();
      G.tabs=labels.map((path,n)=>({...orig,id:n+1,path,pinned:n<6}));G.activeTab=10;G.nextTabId=100;
      renderTabs();RHWorkspace.invalidate();
    },labels);
    await page.waitForFunction(async()=>RHWorkspace.active()&&(await RHWorkspace.inspect()).some(h=>h.id==='tab:0:10'));
    await page.waitForTimeout(420);
    const info=await page.evaluate(async()=>{
      const b=document.querySelector('#tab-bar'),sty=getComputedStyle(b),rect=n=>{const {x,y,width:w,height:h}=n.getBoundingClientRect();return [x,y,w,h].map(Math.round)};
      const hits=await RHWorkspace.inspect();
      return {old:[rect(b),sty.flexWrap,sty.maxHeight,Array.from(b.querySelectorAll('.tab')).map(rect)],native:hits.filter(h=>/^tab:0:/.test(h.id)).map(h=>[h.id,h.rect.x,h.rect.y,h.rect.w].map(v=>typeof v==='number'?Math.round(v):v))};
    });
    assert.equal(info.old[1],'wrap');
    assert.equal(info.old[3].length,13);
    assert.equal(info.native.length,13);
    assert.equal(new Set(info.native.map(tab=>tab[2])).size,new Set(info.old[3].map(tab=>tab[1])).size);
    assert.equal(info.native[1][3],320);
    assert.equal(info.native[1][3],info.old[3][1][2]);
    assert.equal(info.native[12][3],320);
    const hit=async id=>page.evaluate(async id=>(await RHWorkspace.inspect()).find(h=>h.id===id)?.rect,id);
    assert(!await hit('tabclose:0:1'),'a pinned tab does not have a close button');
    assert(await hit('tabclose:0:10'));
    await renderer.capture('fixture-tabs-after');
    // These pinned paths differ only in their last three letters. Inspect
    // actual GPU pixels, not just the unabridged text sent to the renderer.
    const different=await page.evaluate(async({png,first,second})=>{
      const image=new Image();
      image.src='data:image/png;base64,'+png;
      await image.decode();
      const canvas=document.createElement('canvas');
      canvas.width=image.width;canvas.height=image.height;
      const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);
      const scale=image.width/innerWidth;
      const ink=rect=>ctx.getImageData(Math.round((rect.x+rect.w-48)*scale),Math.round((rect.y+5)*scale),
        Math.round(35*scale),Math.round(20*scale)).data;
      const a=ink(first),b=ink(second);
      let count=0;
      for(let i=0;i<a.length;i+=4)if(Math.abs(a[i]-b[i])>48)count++;
      return count;
    },{png:readFileSync(join(workspaceArtifacts,'fixture-tabs-after.png')).toString('base64'),
      first:await hit('tab:0:2'),second:await hit('tab:0:3')});
    assert(different>10,'last words must remain distinguishable');
    console.log('PASS distinct last words in GPU output, changed pixels',different);
    const a=await hit('tab:0:7'),b=await hit('tab:0:11');
    assert(a.y<b.y);
    await page.mouse.move(a.x+22,a.y+15);
    await page.mouse.down();
    await page.mouse.move(b.x+b.w/2,b.y+15,{steps:9});
    await page.evaluate(()=>RHWorkspace.inspect());
    await page.mouse.up();
    await settle(()=>G.tabs[10].id===7);
    assert.equal(await page.evaluate(()=>G.activeTab),10);
    await page.evaluate(()=>{
      const first=G.tabs[0];
      G.tabs=Array.from({length:50},(_,j)=>({...first,id:j+1,pinned:false,path:'D:/Deep/More/Utilities/Long Project Name '+j}));
      G.activeTab=50;
      G.tabs[49].path='D:/Work/Projects/Old/Sources/'+'最后一级'.repeat(6)+'-Release';
      renderTabs();RHWorkspace.invalidate();
    });
    await page.setViewportSize({width:780,height:680});
    await settle(async()=>RHWorkspace.active()&&(await RHWorkspace.inspect()).some(h=>h.id==='tab:0:50'&&h.rect.w>320));
    const current=await hit('tab:0:50'),more=await hit('tablist:0'),add=await hit('newtab:0');
    assert(current.w>320&&current.y<110&&add.x>=current.x+current.w&&more.x>=add.x+add.w);
    await renderer.capture('fixture-tabs-last');
    await page.mouse.click(more.x+13,more.y+14);
    await settle(()=>Array.from(document.querySelectorAll('.context-menu')).some(m=>m.getBoundingClientRect().height>0));
    await page.keyboard.press('Escape');
    await page.evaluate(()=>removeContextMenu());
    console.log('PASS original vs native tab wrap, fixed pins, cross-row drag, long last folder and 50-tab overflow');
  }finally{
    await page.setViewportSize(initial);
    await page.evaluate(()=>{Object.assign(G,qaTabs);delete window.qaTabs;renderTabs();RHWorkspace.invalidate();});
    await settle(async()=>{
      if(!RHWorkspace.active()||!getTab()?._loaded)return false;
      const hits=await RHWorkspace.inspect();
      return hits.some(h=>h.id==='tab:0:'+G.activeTab)&&hits.some(h=>h.id==='sort:0:name')&&hits.some(h=>h.id==='file:0:6');
    });
  }
}
