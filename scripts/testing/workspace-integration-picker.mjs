import path from 'node:path';
import assert from 'node:assert/strict';
import {browserFixture} from '../../android/web/tests/browser-fixture.mjs';
import {runProtocol} from './workspace-protocol.mjs';
const fixture=await browserFixture(path.resolve('src')),renderer=runProtocol();
const context=await fixture.browser.newContext({viewport:{width:370,height:320},deviceScaleFactor:2});
const page=await context.newPage(),errors=[];
page.on('pageerror',err=>errors.push(err.message));
try{
  await renderer.bind(page);
  await page.addInitScript(()=>{
    const q=window.fixturePicker={requests:[],closeCount:0,tiles:new Set()};
    const make=name=>({locale:'zh',targetKind:'windowsFileDialog',selectionKind:'file',selectedName:name,
      selectedPath:name?'D:\\Demo\\'+name:null,locations:[{path:'D:\\Demo',active:true},{path:'D:\\Photos'}]});
    const png='iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAALklEQVR4AYXBMQEAIAzEwPCyUIAqdGCtA1pg7Za7sdd9NGcWXRBBBBFEEEEE8QFTBARd95yHpQAAAABJRU5ErkJggg==';
    q.choose=name=>q.set({payload:make(name)});
    window.__TAURI_INTERNALS__={
      event:{listen:async(type,set)=>{if(type==='file-dialog-picker-state')q.set=set;}},
      invoke:async(command,args)=>{
        if(command.startsWith('workspace_')){
          const result=await window.workspaceTestInvoke(command,args);
          for(const tile of args?.frame?.images||[])if(tile.data)q.tiles.add(tile.key);
          if(args?.frame?.model?.presentation)q.draw=args.frame.model.presentation.draw;
          return result;
        }
        if(command==='automation_receipt_transport')return null;
        if(command==='hide_file_dialog_picker'){q.closeCount++;return;}
        if(command==='set_file_dialog_picker_compact')return {...make('sample.png'),compact:args.compact};
        if(command==='get_file_dialog_picker_state')return make('sample.png');
        if(command==='get_file_info')return {sizeDisplay:'42 KB'};
        if(command==='get_thumbnail'){
          q.requests.push(args.path);
          if(args.path.endsWith('slow.png'))await new Promise(r=>q.resume=r);
          return png;
        }
        throw Error('Unexpected command '+command);
      }
    };
  });
  await page.goto(fixture.url+'/integration-picker.html');
  await page.waitForFunction(()=>window.RHWorkspace?.state().panels.includes('integration-picker')&&fixturePicker.draw?.some(d=>d.Photo&&fixturePicker.tiles.has(d.Photo[1])));
  assert.ok(await page.evaluate(()=>document.getElementById('rh-workspace-input').hidden));
  await renderer.capture('fixture-picker-photo');
  await page.evaluate(()=>{const q=fixturePicker;q.choose('slow.png');q.choose(null);q.resume();});
  await page.waitForFunction(()=>!fixturePicker.draw?.some(d=>d.Photo));
  assert.equal(await page.locator('#picker-preview-visual img').count(),0);
  assert.equal(await page.locator('#picker-preview-meta').textContent(),'');
  await renderer.capture('fixture-picker-no-photo');
  await page.evaluate(()=>fixturePicker.choose('new.png'));
  await page.waitForFunction(()=>fixturePicker.draw?.some(d=>d.Photo&&fixturePicker.tiles.has(d.Photo[1])));
  await page.locator('#picker-close').click();
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(()=>fixturePicker.closeCount),2);
  assert.deepEqual(errors,[]);
  console.log('PASS picker surfaces, stale thumbnail rejection, new selection, close and Escape');
}finally{await context.close();await renderer.close();await fixture.close();}
