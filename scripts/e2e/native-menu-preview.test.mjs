import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {launchApp,until,sleep} from '../testing/app-session.mjs';

test('Windows native HTML preview and cascading file, folder, blank and selection menus', {timeout:210000}, async t=>{
  const app=await launchApp({emulateFocus:true,documentTimeoutMs:120000});
  t.after(()=>app.close());
  const ev=app.evaluate;
  const wait=(expr,reason)=>until(()=>ev(expr),reason,12500);
  const inspect=()=>ev('RHWorkspace.inspect()');
  const key=async(key,code)=>{
    for(const type of ['keyDown','keyUp'])await app.send('Input.dispatchKeyEvent',{type,key,windowsVirtualKeyCode:code});
    await sleep(90);
  };
  const click=async(id,right=false,modifiers=0)=>{
    const r=await until(async()=>(await inspect()).find(h=>h.id===id)?.rect,id);
    const x=r.x+r.w*.38,y=id.startsWith('blank:')?r.y+r.h-20:r.y+r.h/2;
    for(const type of ['mousePressed','mouseReleased'])await app.send('Input.dispatchMouseEvent',{
      type,x,y,button:right?'right':'left',buttons:type==='mouseReleased'?0:right?2:1,modifiers,clickCount:1});
    await sleep(170);
  };
  function assertHtmlPixels(bitmap,viewport,pane){
    const w=bitmap.readInt32LE(18),h=bitmap.readInt32LE(22),offset=bitmap.readUInt32LE(10);
    assert.equal(bitmap.readUInt16LE(28),32);
    let inside=0,outside=0;
    for(let y=0;y<Math.abs(h);y++)for(let x=0;x<w;x++){
      const pos=offset+4*((h<0?y:h-1-y)*w+x);
      if(bitmap[pos]===119&&bitmap[pos+1]===203&&bitmap[pos+2]===17){
        const px=x*viewport[0]/w,py=y*viewport[1]/Math.abs(h);
        if(px<pane.left||px>pane.right||py<pane.top||py>pane.bottom)outside++;else inside++;
      }
    }
    console.log('HTML marker pixels', {inside,outside});
    assert.ok(inside>5000);
    assert.equal(outside,0);
  }
  const shot=async name=>{
    await sleep(240);
    assert.equal(await ev('RHWorkspace.active()'),true,name+' must stay native');
    await app.screenshot(name+'-web');
    if(process.env.RHFILES_NATIVE_PLAYER_QA==='1'){
      const frame=await app.readMainFrame();
      fs.copyFileSync(frame.path,path.join(app.artifactDir,name+'.bmp'));
      if(name==='html')assertHtmlPixels(fs.readFileSync(frame.path),await ev('[innerWidth,innerHeight]'),await ev("document.querySelector('#preview-pane').getBoundingClientRect().toJSON()"));
    }
    console.log('verified',name);
  };
  const opened=()=>wait("RHWorkspace.active()&&!!document.querySelector('.context-menu')&&RHWorkspace.inspect().then(a=>a.some(h=>h.id.startsWith('menu:')))","native menu");
  const closed=()=>wait("!document.querySelector('.context-menu')&&RHWorkspace.active()&&RHWorkspace.inspect().then(a=>a.some(h=>h.id==='file:0:0'))","restore native input");
  const has=icon=>ev("!!document.querySelector('.context-menu > .ctx-item > .ctx-item-main > .ctx-icon-"+icon+"')");
  console.log('artifacts',app.artifactDir);
  try{
    await ev("if(!RHWorkspace.enabled())RHWorkspace.setMode('native');true");
    await wait('G.startupReady&&RHWorkspace.active()','native startup');
    const folder=path.join(app.directory,'menus');
    fs.mkdirSync(folder);
    fs.mkdirSync(path.join(folder,'A folder'));
    fs.writeFileSync(path.join(folder,'B.html'),'<style>body{background:rgb(17,203,119);height:1600px}</style><h1>Isolated HTML</h1><script>parent.document.title="unsafe"</script>');
    fs.writeFileSync(path.join(folder,'C.md'),'# Markdown');
    await ev('setInspectorMode("preview",false);navigateTo('+JSON.stringify(folder)+',false)');
    await wait('getTab()._loaded&&getTab().entries.length===3&&RHWorkspace.active()','directory');
    const names=await ev('getTab().entries.map(x=>x.name)');
    const id=name=>'file:0:'+names.indexOf(name);
    const header=()=>ev("RHWorkspace.inspect().then(a=>a.filter(h=>h.id.startsWith('tab:')||h.id==='nav:0:back').map(h=>[h.id,h.rect]))");
    const before=await header();
    assert.ok(before.length);
    await click(id('B.html'));
    await wait("!!document.querySelector('iframe.preview-html-frame:not([hidden])')?.srcdoc","HTML frame");
    await shot('html');
    assert.deepEqual(await header(),before);
    assert.equal(await ev("document.querySelector('.preview-html-frame').getAttribute('sandbox')===''&&document.title!=='unsafe'&&!document.querySelector('.preview-html-frame').srcdoc.includes('parent.document.title')"),true);
    await app.click('[data-html-mode="source"]');
    await wait("document.querySelector('.preview-html-frame').hidden&&RHWorkspace.active()","source");
    await app.click('[data-html-mode="preview"]');
    await wait("!document.querySelector('.preview-html-frame').hidden&&RHWorkspace.active()","return to HTML");
    const folderRect=(await inspect()).find(h=>h.id===id('A folder')).rect;
    await click(id('B.html'),true);
    await opened();
    assert.equal(await has('window'),true);
    assert.equal(await has('folderPlus'),false);
    await shot('file');
    const row='.context-menu > .ctx-item:has(> .ctx-item-main > .ctx-icon-window)';
    await app.hover(row);
    await wait("!!document.querySelector('.ctx-open > .ctx-submenu')?.offsetHeight","hover opens child");
    await app.hover(row+' > .ctx-submenu > .ctx-item:not(.disabled)');
    await shot('submenu');
    await key('Escape',27);
    assert.equal(await ev("!!contextMenu&&!contextMenu.querySelector('.ctx-open')"),true);
    await key('ArrowRight',39);
    assert.equal(await ev("!!contextMenu.querySelector('.ctx-submenu > .ctx-current')"),true);
    await key('ArrowLeft',37);
    // Right-click a different row outside the open menu without an intermediate dismissal.
    for(const type of ['mousePressed','mouseReleased'])await app.send('Input.dispatchMouseEvent',{
      type,x:folderRect.x+23,y:folderRect.y+folderRect.h/2,button:'right',buttons:type==='mouseReleased'?0:2,clickCount:1});
    await wait("!!document.querySelector('.context-menu .ctx-icon-tab')","direct re-target to folder");
    await opened();
    assert.equal(await has('tab'),true);
    await shot('folder');
    await key('Escape',27);
    await closed();
    await click(id('C.md'),false,2);
    await wait("getTab().sel.size===2","two rows");
    await click(id('C.md'),true);
    await opened();
    assert.equal(await ev('getTab().sel.size'),2);
    assert.equal(await has('batch'),true);
    assert.equal(await has('rename'),false);
    await key('Escape',27);
    await closed();
    await click('blank:0',true);
    await opened();
    assert.equal(await ev('getTab().sel.size'),0);
    assert.equal(await has('folderPlus'),true);
    assert.equal(await has('delete'),false);
    await shot('blank');
    const outside={x:30,y:150};
    for(const type of ['mousePressed','mouseReleased'])await app.send('Input.dispatchMouseEvent',{
      type,...outside,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1});
    await closed();
    assert.equal(await ev('getTab().sel.size'),0);
    for(const side of ['left','right']){
      await ev(`(()=>{window.__calls=0;showMenuAt(${side==='left'?5:'innerWidth-4'},innerHeight-4,[{label:'Disabled',disabled:true},{label:'Parent',submenu:[{label:'Run',action:()=>window.__calls++}]}]);})()`);
      await opened();
      await key('ArrowDown',40);
      await key('ArrowRight',39);
      const bounds=await ev("Array.from(document.querySelectorAll('.context-menu,.ctx-submenu'),e=>{const b=e.getBoundingClientRect();return {left:b.left,right:b.right,visible:b.width>0&&b.left>=0&&b.right<=innerWidth&&b.top>=0&&b.bottom<=innerHeight}})");
      assert.ok(bounds.length===2&&bounds.every(b=>b.visible));
      assert.ok(side==='left'?bounds[1].left>=bounds[0].right-1:bounds[1].right<=bounds[0].left+1);
      if(side==='right')await app.click('.ctx-submenu > .ctx-item');
      else await key('Enter',13);
      await closed();
      assert.equal(await ev('window.__calls'),1);
    }
  }catch(err){
    console.error(await ev("JSON.stringify({state:RHWorkspace.state(),selection:[...getTab().sel],hits:[],labels:[...document.querySelectorAll('.context-menu > .ctx-item > .ctx-item-main > .ctx-label')].map(e=>e.textContent),focus:document.activeElement?.className})").catch(()=>null));
    await app.screenshot('failure').catch(()=>{});
    throw err;
  }
});
