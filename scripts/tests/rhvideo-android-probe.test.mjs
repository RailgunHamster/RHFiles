import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {parse} from 'acorn';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const source=fs.readFileSync(new URL('../../android/gradle/app/src/androidTest/java/com/railgunhamster/rhfiles/RhVideoInstrumentation.java',import.meta.url),'utf8');

function admittedSharedAssets(){
  const runner=fs.readFileSync(new URL('../testing/rhvideo-android.mjs',import.meta.url),'utf8');
  const loop=parse(runner,{ecmaVersion:'latest',sourceType:'module'}).body.find(node=>node.type==='ForOfStatement'&&node.right.type==='ArrayExpression'&&node.right.elements.some(value=>value?.value==='rhvideo.html'));
  assert(loop,'Find the actual packaged shared-asset admission, not a separate test-only list');return new Set(loop.right.elements.map(node=>node.value));
}
test('Android APK admission covers every actual library document script and stylesheet',()=>{
  const html=fs.readFileSync(new URL('../../src/rhvideo.html',import.meta.url),'utf8'),admitted=admittedSharedAssets();
  const dependencies=[...html.matchAll(/<(?:script|link)\b[^>]+(?:src|href)="([^"]+)"/g)].map(match=>match[1]);assert(dependencies.length>10);
  assert.deepEqual(dependencies.filter(file=>!admitted.has(file)),[],'A new UI dependency must not silently escape the current-APK check');
});
test('Android APK admission covers actual search worker imports as well as the worker entry',()=>{
  const worker=fs.readFileSync(new URL('../../src/js/rhvideo-worker.js',import.meta.url),'utf8'),admitted=admittedSharedAssets();
  const call=parse(worker,{ecmaVersion:'latest'}).body.find(node=>node.type==='ExpressionStatement'&&node.expression.type==='CallExpression'&&node.expression.callee.name==='importScripts')?.expression;assert(call);
  assert(admitted.has('js/rhvideo-worker.js'));const dependencies=call.arguments.map(node=>new URL(node.value,'https://fixture.invalid/js/rhvideo-worker.js').pathname.slice(1));
  assert.deepEqual(dependencies.filter(file=>!admitted.has(file)),[],'Search must not be tested with stale worker dependencies');
});

test('task refresh touch diagnostics measure the original injected gesture without replacing it or relaxing recovery',()=>{
  const touch=source.slice(source.indexOf('private void touchStrip('),source.indexOf('private void waitStripViewport('));
  for(const field of ['downWaitMs','beforeUpMs','upWaitMs','longPressTimeoutMs'])assert(touch.includes(field));
  assert.equal([...touch.matchAll(/MotionEvent\.ACTION_DOWN/g)].length,1);assert.equal([...touch.matchAll(/MotionEvent\.ACTION_UP/g)].length,1);assert(touch.includes('Thread.sleep(40)'));
  const task=source.slice(source.indexOf('private void checkTaskCenter()'),source.indexOf('\n  private ',source.indexOf('private void checkTaskCenter()')+1));
  for(const event of ['pointerdown','pointerup','pointercancel','click','contextmenu','selectstart','selectionchange'])assert(task.includes("'"+event+"'"));
  assert(task.includes('capture:true,passive:true'));assert(task.includes('window.__taskTouchEvents.length<24'));assert(task.includes('document.removeEventListener'));
  assert(task.includes('end=System.currentTimeMillis()+15000'));assert.doesNotMatch(task,/preventDefault\(|\.click\(|performClick\(/);
});

test('unknown Android acceptance modes fail before SDK access or installing any APK',()=>{
  const runner=fileURLToPath(new URL('../testing/rhvideo-android.mjs',import.meta.url));
  for(const mode of ['grid-rotaton','exports-recover','__proto__','grid;adb']){
    const result=spawnSync(process.execPath,[runner,'emulator-5584','missing-product.apk','missing-probe.apk',mode],{encoding:'utf8',windowsHide:true,timeout:10000});
    assert.equal(result.status,1);assert.match(result.stderr,/Unknown owned Android acceptance mode/);assert.equal(result.stdout,'');
  }
});
test('native acceptance permits only the explicitly owned QA AVD names',()=>{
  const runner=fs.readFileSync(new URL('../testing/rhvideo-android.mjs',import.meta.url),'utf8'),node=parse(runner,{ecmaVersion:'latest',sourceType:'module'}).body.find(node=>node.type==='FunctionDeclaration'&&node.id?.name==='verifyOwnedAvdName');
  assert(node);const verify=vm.runInNewContext('('+runner.slice(node.start,node.end)+')',{assert});
  verify('RHFilesRhVideoQA20261027\r\nOK\r\n');verify('RHFilesRhVideoQA20261030Audio\nOK\n');verify('RHFilesRhVideoQA20261030HostGpu\nOK\n');
  verify('RHFilesRhVideoQA20261030Api36\nOK\n');
  verify('RHFilesRhVideoQA20261030Modern\nOK\n');
  for(const name of ['','Moto','RHFilesQA','RHFilesRhVideoQA20261030Audio-copy','RHFilesRhVideoQA20261030HostGpu-copy','RHFilesRhVideoQA20261030Api36-copy','RHFilesRhVideoQA20261030Modern-copy','arbitrary-emulator'])assert.throws(()=>verify(name));
  assert.match(runner,/assert\.equal\(run\(\['shell','getprop','ro\.kernel\.qemu'\]\)\.trim\(\),'1','Physical devices are not allowed'\)/);
});

test('Perfetto cannot leak into product acceptance or accept a mistyped environment flag',()=>{
  const runner=fileURLToPath(new URL('../testing/rhvideo-android.mjs',import.meta.url));
  for(const [mode,value]of [['grid','1'],['single','1'],['lifecycle','1'],['single-clock','yes']]){
    const result=spawnSync(process.execPath,[runner,'emulator-5586','missing-product.apk','missing-probe.apk',mode],{env:{...process.env,RHFILES_QA_PERFETTO:value},encoding:'utf8',windowsHide:true,timeout:10000});
    assert.equal(result.status,1);assert.match(result.stderr,/Perfetto is an explicit single-clock diagnostic/);assert.equal(result.stdout,'');
  }
});

test('physical player-button acceptance reveals controls with one native gesture, not a delayed background-WebView acknowledgement',()=>{
  const click=source.slice(source.indexOf('private void touchPlayerButton('),source.indexOf('private void revealPlayerControlsByTouch(')).replace(/^\s*\/\/.*$/gm,'');
  const reveal=source.slice(source.indexOf('private void revealPlayerControlsByTouch('),source.indexOf('private void clickPlayerText(')).replace(/^\s*\/\/.*$/gm,'');
  assert.match(click,/revealPlayerControlsByTouch\(\)/);assert.doesNotMatch(click,/action\(|controls\.show|performClick\(/);
  assert.match(reveal,/getGlobalVisibleRect/);assert.match(reveal,/hasWindowFocus/);assert.match(reveal,/getAlpha/);
  assert.equal([...reveal.matchAll(/sendPointerSync\(down\)/g)].length,1);assert.equal([...reveal.matchAll(/sendPointerSync\(up\)/g)].length,1);
  assert.doesNotMatch(reveal,/controllerShowTimeoutMs\s*=|\.performClick\(|while\s*\(/);
});

test('a cold first-click acceptance precedes unrelated image checks while its gallery is intentionally held',()=>{
  assert.match(source,/if\("single"\.equals\(args\.getString\("mode"\)\)\)\{checkReferenceSingle\(\);checkImageContent\(\);checkContextControls\(\);checkFavoriteSlideshow\(\);/);
});

test('grid star and mark acceptance uses actual guarded touches rather than native.ui.invoke',()=>{
  const touch=source.slice(source.indexOf('private void clickNativeLabel('),source.indexOf('private JSONObject waitGridFavorite('));
  assert.doesNotMatch(touch,/native\.ui\.invoke|performClick\(/);for(const guard of ['hasWindowFocus','getAlpha','getGlobalVisibleRect','getLocationOnScreen','getWindowToken'])assert(touch.includes(guard),guard);
  assert.equal([...touch.matchAll(/sendPointerSync\(down\)/g)].length,1);assert.equal([...touch.matchAll(/sendPointerSync\(up\)/g)].length,1);
});
test('rotation acceptance waits for the requested rendered orientation before queuing the opposite rotation',()=>{
  const wait=source.slice(source.indexOf('private JSONObject waitGrid(int count,boolean paused,int orientation)'),source.indexOf('private JSONArray gridIds('));
  assert.match(wait,/ORIENTATION_LANDSCAPE\)ready&=state\.getInt\("canvasWidth"\)>state\.getInt\("canvasHeight"\)/);
  assert.match(wait,/ORIENTATION_PORTRAIT\)ready&=state\.getInt\("canvasHeight"\)>state\.getInt\("canvasWidth"\)/);
  assert.match(wait,/System\.currentTimeMillis\(\)\+30000/,'The existing per-transition frame budget must not grow');
  assert.match(source,/setRotation\(UiAutomation\.ROTATION_FREEZE_90\),"Owned landscape rotation request must be accepted"\);restored=waitGrid\(3,true,android\.content\.res\.Configuration\.ORIENTATION_LANDSCAPE\);[^\n]+setRotation\(UiAutomation\.ROTATION_FREEZE_0\),"Owned portrait rotation request must be accepted"\);restored=waitGrid\(3,true,android\.content\.res\.Configuration\.ORIENTATION_PORTRAIT\)/);
});

test('grid continuity observes real time and frames while WebView timers are suspended, without driving the player',()=>{
  const start=source.indexOf('private JSONObject checkGridContinuity(');assert(start>=0);
  const nextMethod=source.indexOf('\n  private ',start);assert(nextMethod>start);
  const continuity=source.slice(start,nextMethod);
  assert.match(continuity,/library\.pauseTimers\(\).*Thread\.sleep\(5000\).*finally\{runOnMainSync\(\(\)->library\.resumeTimers\(\)\)/);
  assert.match(continuity,/position>=4000&&pts>=4000&&frames>=60/);
  assert.match(continuity,/a\.getLong\("inputId"\)==b\.getLong\("inputId"\)/);
  assert.match(continuity,/grid-failure-audio-snapshot/);
  assert.doesNotMatch(continuity,/gridControl\(|mainAction\(|action\(|\.performClick\(/);
  const original=continuity.slice(0,continuity.indexOf('if(!advancing)'));
  assert.equal([...original.matchAll(/nativeCall\(/g)].length,1,'Only read after the uninterrupted observation interval');
  assert.match(continuity,/if\(!advancing\)\{[^]*Thread\.sleep\(5000\)[^]*grid active-timer failure control/);
  assert.match(continuity,/require\(advancing,/,'A later diagnostic cannot replace the original failed sample');
  assert.match(source,/JSONObject first=checkGridContinuity\(waitGrid\(3,false\)\)/);
});
test('ordinary grid resizing retains codecs but keeps real background and explicit recreation release paths',()=>{
  const manifest=fs.readFileSync(new URL('../../android/manifest/AndroidManifest.xml',import.meta.url),'utf8'),proxy=fs.readFileSync(new URL('../../android/gradle/app/src/main/java/com/railgunhamster/rhfiles/RhVideoGridActivity.kt',import.meta.url),'utf8'),grid=fs.readFileSync(new URL('../../android/managed/ui-rhvideo-grid/RhVideoGridActivityDelegate.kt',import.meta.url),'utf8');
  const declaration=manifest.match(/<activity[^>]+android:name="\.RhVideoGridActivity"[^>]+>/)?.[0];assert(declaration);
  assert.match(declaration,/android:configChanges="orientation\|screenSize\|smallestScreenSize\|screenLayout"/);
  assert.match(proxy,/super\.onConfigurationChanged\(newConfig\)/);
  assert.match(proxy,/super\.onStop\(\)/);
  const resize=grid.slice(grid.indexOf('override fun onConfigurationChanged('),grid.indexOf('private fun updatePages('));
  assert.match(resize,/height\s*=\s*adjustmentHeight\(\)/);assert.match(resize,/grid\.requestLayout\(\)/);
  assert.doesNotMatch(resize,/releasePlayers\(|startPlayers\(|createEngine\(/);
  assert.match(grid,/override fun onStop\(\)\s*\{\s*handler\.removeCallbacks\(update\)\s*releasePlayers\(\)\s*\}/);
});

test('common favorite picture tools require seven fully reachable targets and actual zoom/fit taps',()=>{
  const start=source.indexOf('private void checkFavoriteImageToolbar()');assert(start>=0);const body=source.slice(start,source.indexOf('\n  private ',start));
  for(const id of ['wb-image-favorite','wb-image-mark','wb-image-reveal','image-zoom-out','image-fit','image-zoom-in','image-close'])assert(body.includes("'"+id+"'"));
  for(const check of ['controls.length()==7','c.getBoolean("inside")','c.getBoolean("hit")','>=44','scale(1.25)','scale(0.75)','scale(1)'])assert(body.includes(check),check);
  assert.match(body,/touchStrip\("#"\+touch\[0\],false\)/);assert.doesNotMatch(body,/\.click\(|performClick\(|\.scrollLeft\s*=/);
  assert.match(source,/waitFavoritePicture\(pictureId,picture\);checkFavoriteImageToolbar\(\)/);
});
test('Android late-play gate holds the actual uncached gallery locate, not an obsolete full-gallery query',()=>{
  const start=source.indexOf('private void checkLatestPlayIntent()');assert(start>=0);const body=source.slice(start,source.indexOf('\n  private ',start));
  assert(body.includes("message.args.locate?.videoId==='video-0'"));assert(!body.includes('message.args.allKeys'));assert(body.includes('window.__intentPost.call(window.__heldIntent.worker,window.__heldIntent.message,...window.__heldIntent.rest)'));
  for(const assertion of ['Old preparation must report stale without launching its source','Neither native playback nor its parent may be taken over by an old request'])assert(body.includes(assertion));
  const workbench=fs.readFileSync(new URL('../../src/js/rhvideo-workbench.js',import.meta.url),'utf8');const ordinary=workbench.slice(workbench.indexOf('async function play(media,'),workbench.indexOf('action("media.playLow"'));
  assert(ordinary.includes('send("query",{...args,locate:{videoId:media.id}})'));assert(!ordinary.includes('allKeys:true'));assert(ordinary.includes('if(intent!==singlePlayIntent)return {stale:true}'));
});
test('mobile image toolbar acceptance checks real geometry and a physical swipe without replacing command handlers',()=>{
  const start=source.indexOf('private void checkImageToolbar()');assert(start>=0);
  const body=source.slice(start,source.indexOf('\n  private ',start));
  for(const checkpoint of ['titleFits','titleAbove','closeVisible','touchTargets','separateLabels','stageHeight','previewId','scrollLeft>1','__toolbarClicks===0'])assert(body.includes(checkpoint),checkpoint);
  assert.match(body,/touchStrip\("#image-dialog \.viewer-bar>div",true\)/);
  assert.doesNotMatch(body,/\.scrollLeft\s*=|\.performClick\(|preventDefault\(|\.click\(/);
  assert.match(source,/checkImageToolbar\(\);action\("image.close"/);
  const css=fs.readFileSync(new URL('../../android/web/css/rhvideo-mobile.css',import.meta.url),'utf8');
  assert.match(css,/\.mobile-client \.image-dialog \.viewer-bar>div\{[^}]*flex-wrap:nowrap;justify-content:flex-start;[^}]*overflow-x:auto;[^}]*touch-action:pan-x/);
  assert.match(css,/\.mobile-client \.image-dialog #image-close\{position:absolute;/);
  assert.doesNotMatch(css,/\.mobile-client \.image-dialog[^{}]*button[^{}]*\{[^}]*display:none/,'Responsive layout cannot remove a command');
});

test('single-player clock control preserves ordinary audio/video output and observes an uninterrupted interval',()=>{
  const start=source.indexOf('private void checkSingleClockProbe()');assert(start>=0);
  const body=source.slice(start,source.indexOf('\n  private ',start));
  assert.match(body,/action\("media.open",new JSONObject\(\)\.put\("kind","video"\)\.put\("id","video-0"\)\)/);
  assert.match(body,/current\.getClass\(\)\.getSimpleName\(\)\.equals\("PlaybackActivity"\)/);
  assert.doesNotMatch(body,/waitView\("PlaybackActivity"\)/,'A pure native player contains no WebView; that helper would always time out');
  for(const field of ['count','rate','volume','decoderVolume','durationMs','rotationRenderer','nativeLayerAttached','rotationPipeline','tracks','selected','inputId','renderedFrames'])assert(body.includes('"'+field+'"'),field);
  assert.match(body,/library\.pauseTimers\(\).*Thread\.sleep\(5000\).*finally\{runOnMainSync\(\(\)->library\.resumeTimers\(\)\)/);
  assert.match(body,/position>=4000&&frames>=60/);
  const interval=body.slice(body.indexOf('long started='),body.indexOf('boolean advancing='));
  assert.equal([...interval.matchAll(/nativeCall\(/g)].length,1,'Read once after the sample, never advance it by polling');
  assert.doesNotMatch(body,/(?:setVolume\w*|setPlayback\w*|seek\w*|retry|restart|setAutoRotation|performClick)\s*\(/);
  assert.match(body,/QA: player-failure-audio-snapshot pid=/);
  assert.match(body,/require\(advancing,/);
  assert.match(source,/!"single-clock"\.equals\(args\.getString\("mode"\)\)/);
  assert.match(source,/PASS: single-player real-clock diagnostic; not full product acceptance/);
});
test('constant Android probe expressions parse as expressions, not standalone statements',()=>{
  const failures=[];let count=0;
  for(const match of source.matchAll(/\bexpression\(\w+,\s*("(?:\\.|[^"\\])*")\s*\)/g)){
    count++;const expression=JSON.parse(match[1]);
    try{parse('('+expression+');',{ecmaVersion:'latest'});}catch(error){failures.push({line:source.slice(0,match.index).split('\n').length,expression:expression.slice(0,180),message:error.message});}
  }
  assert(count>0,'No constant probe expressions were audited');assert.deepEqual(failures,[],count+' literal probe expressions checked');
});

const body=source.slice(source.indexOf('private Object expression('),source.indexOf('private Object action('));
const templates=[...body.matchAll(/eval\(web,((?:"(?:\\.|[^"\\])*"|nonce|expression|\s|\+)+)\);/g)].map(match=>match[1]);
function render(template,values){return [...template.matchAll(/"(?:\\.|[^"\\])*"|nonce|expression/g)].map(match=>match[0][0]==='"'?JSON.parse(match[0]):values[match[0]]).join('');}
test('the actual Android probe wrapper never publishes an old result into a newer request',async()=>{
  assert.equal(templates.length,1,'Atomic setup must not introduce another native WebView round trip');
  const context=vm.createContext({});context.window=context;
  const run=(nonce,expression)=>{const values={nonce:JSON.stringify(nonce),expression};vm.runInContext(render(templates[0],values),context);};
  run('old','new Promise(resolve=>globalThis.resolveOld=resolve)');run('current','42');await new Promise(setImmediate);
  assert.equal(context.__rhQa.request,'current');assert.equal(context.__rhQa.value,42);
  context.resolveOld('late');await new Promise(setImmediate);assert.equal(context.__rhQa.request,'current');assert.equal(context.__rhQa.value,42);
});
test('a probe syntax error cannot reuse the previous call acknowledgement',async()=>{
  const context=vm.createContext({});context.window=context;const values={nonce:'"syntax-error"',expression:'let broken=;'};
  context.__rhQa={request:'previous',value:'old success'};
  assert.throws(()=>vm.runInContext(render(templates[0],values),context),/Unexpected|Syntax/);
  // A failed parse cannot reset the page slot. The INDEPENDENT Java identity
  // still refuses the old result instead of accepting it as this new request.
  assert.notEqual(context.__rhQa.request,'syntax-error');
  assert.match(body,/String request=java\.util\.UUID\.randomUUID\(\)\.toString\(\),nonce=JSONObject\.quote\(request\)/);
  assert.match(body,/if\(request\.equals\(result\.optString\("request"\)\)\)\{if\(result\.has\("error"\)\)[^\n]+if\(result\.has\("value"\)\)/);
});

test('atomic dispatch retains typed results/runtime errors and requires no CSP eval bypass',async()=>{
  const context=vm.createContext({});context.window=context;
  const run=(nonce,expression)=>vm.runInContext(render(templates[0],{nonce:JSON.stringify(nonce),expression}),context);
  for(const [input,expected]of [['true',true],['42',42],['undefined',null],['[1,2]',[1,2]]]){run('typed',input);await new Promise(setImmediate);assert.deepEqual(JSON.parse(JSON.stringify(context.__rhQa.value)),expected);}
  run('error',"(()=>{throw Error('fixture-only')})()");await new Promise(setImmediate);assert.equal(context.__rhQa.request,'error');assert.match(context.__rhQa.error,/fixture-only/);assert(!Object.hasOwn(context.__rhQa,'value'));
  assert.doesNotMatch(render(templates[0],{nonce:'"id"',expression:'true'}),/\beval\s*\(|\bFunction\s*\(/);
});

test('mixed favorite smoke checks the actual newest-first target before waiting for a real video frame',()=>{
  const start=source.indexOf('JSONArray mixedItems='),end=source.indexOf('action("preferences.set",new JSONObject().put("key","gridCount")',start),mixed=source.slice(start,end);
  assert(start>0&&end>start);for(const marker of ['"video:video-0"','"picture:picture-0"','"viewer.state"','"picture"','"direction",-1','System.currentTimeMillis()+20000','"renderedFrames"','"nativeSurface"','"Image transition must release the native video"'])assert(mixed.includes(marker),marker);
  assert.doesNotMatch(mixed,/\.sort\(|\.reverse\(|\.click\(|"sort",/,'Never reorder the product queue to fit a test assumption');
});
