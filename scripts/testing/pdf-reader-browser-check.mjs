import {runProtocol} from './workspace-protocol.mjs';
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {browserFixture} from '../../android/web/tests/browser-fixture.mjs';
const root=path.resolve('src'),fixtures=path.resolve('test-artifacts/pdf-reader-fixtures'),requests=[],errors=[];
const legacy=process.argv.includes('--legacy');
const fixture=await browserFixture(root,(req,res)=>{
 const url=new URL(req.url,'http://localhost');
 if(legacy&&url.pathname==='/js/pdf-compat.mjs'){
   // Run before module initialization in both realms, including the real worker.
   const reset='delete Promise.withResolvers;delete Promise.try;delete AbortSignal.any;delete ArrayBuffer.prototype.transferToFixedLength;\n';
   res.writeHead(200,{'Content-Type':'text/javascript'}).end(reset+fs.readFileSync(path.join(root,'js/pdf-compat.mjs'),'utf8'));return true;
 }
 if(url.pathname==='/qa-pdf.html'){res.writeHead(200,{'Content-Type':'text/html'}).end('<!doctype html><html lang="zh"><head><meta charset="utf-8"><link rel="stylesheet" href="css/pdf-reader.css"></head><body><div id="host"></div><script src="js/automation-core.js"></script><script src="js/workspace-runtime.js"></script><script src="js/workspace-documents.js"></script><script src="js/pdf-reader.js"></script><script>RHFilesPdfReader.register(RHFilesAPI);RHWorkspaceDocuments.mountWindow("pdf-reader")</script></body></html>');return true;}
 if(url.pathname.startsWith('/fixtures/')){
  const name=path.basename(url.pathname),file=path.join(fixtures,name);if(!fs.existsSync(file)){res.writeHead(404).end();return true;}const size=fs.statSync(file).size,match=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||'');let start=match?Number(match[1]):0,end=match&&match[2]?Math.min(size-1,Number(match[2])):size-1;
  if(start>=size||end<start){res.writeHead(416,{'Content-Range':'bytes */'+size}).end();return true;}requests.push({name,start,end,range:!!match});const headers={'Content-Type':'application/pdf','Accept-Ranges':'bytes','Content-Length':end-start+1};if(match)headers['Content-Range']=`bytes ${start}-${end}/${size}`;res.writeHead(match?206:200,headers);if(req.method==='HEAD'){res.end();return true;}const input=fs.createReadStream(file,{start,end,highWaterMark:16384});input.pipe(res);res.on('close',()=>input.destroy());return true;
 }
 if(url.pathname.endsWith('.mjs')||url.pathname.endsWith('.wasm')){const file=path.resolve(root,'.'+url.pathname);if(!file.startsWith(root+path.sep)){res.writeHead(403).end();return true;}res.writeHead(200,{'Content-Type':url.pathname.endsWith('.mjs')?'text/javascript':'application/wasm'});fs.createReadStream(file).pipe(res);return true;}
 return false;
});
const context=await fixture.browser.newContext({viewport:{width:1100,height:820}}),page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')console.log('BROWSER '+m.text());});
const renderer=process.argv.includes('--native')?runProtocol():null;
if(legacy)await page.addInitScript(()=>{
  const supports=CSS.supports.bind(CSS);
  CSS.supports=(...args)=>args.some(x=>String(x).includes('round('))?false:supports(...args);
  for(const property of ['width','height']){
    const desc=Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype,property);
    if(desc?.set&&desc.configurable)Object.defineProperty(CSSStyleDeclaration.prototype,property,{...desc,set(value){
      if(!String(value).includes('round('))desc.set.call(this,value);
    }});
  }
});
if(renderer){
 await renderer.bind(page);
 await page.addInitScript(()=>{
   const uploaded=new Set();let required=new Set();
   const q=window.nativePdf={draw:[],painted:false};
   window.__TAURI_INTERNALS__={invoke:async(command,args)=>{
     if(!command.startsWith('workspace_'))return null;
     const result=await window.workspaceTestInvoke(command,args);
     if(command==='workspace_frame'){
       const model=args.frame.model?.presentation;
       if(model){
         q.draw=model.draw;
         required=new Set(q.draw.flatMap(d=>d.Photo?[d.Photo[1]]:[]));
       }
       for(const {key,data} of args.frame.images)if(data)uploaded.add(key);
       q.painted=!!required.size&&[...required].every(key=>uploaded.has(key)&&!result.images?.includes(key));
     }
     return result;
   }};
 });
}
async function capture(name,withPhoto=true){
 if(!renderer)return;
 await page.evaluate(()=>{nativePdf.draw=[];nativePdf.painted=false;RHWorkspace.invalidate();});
 await page.waitForFunction(photo=>RHWorkspace.state().active&&RHWorkspace.state().panels.includes('pdf-reader')&&nativePdf.draw.length&&(!photo||nativePdf.painted),withPhoto,{timeout:10000});
 check(await page.evaluate(()=>nativePdf.draw.every(d=>!d.Text||!/(中文阅读测试|needle-\d|qa-reader)/.test(d.Text[3]))),'page text and passwords not duplicated in draw commands '+name);
 await renderer.capture('fixture-pdf-'+name);
}
let checks=0;const check=(value,label)=>{assert.ok(value,label);console.log('ok '+(++checks)+' - '+label);};
const action=(name,args={})=>page.evaluate(({name,args})=>RHFilesAPI.invoke('pdf.reader.'+name,args),{name,args});
async function open(name,{bridge=false,language='zh',mobile=false}={}){
 await page.evaluate(({name,url,bridge,length,language,mobile})=>{window.qaReads=[];window.qaClosed=false;window.qaReady=RHFilesPdfReader.open(document.getElementById('host'),{name,path:name,language,mobile,api:RHFilesAPI,source:async()=>bridge?{length,readRange:async(offset,length)=>{qaReads.push({offset,length});const response=await fetch(url,{headers:{Range:`bytes=${offset}-${offset+length-1}`}});if(response.status!==206)throw Error('Expected range response');return new Uint8Array(await response.arrayBuffer());}}:{url},close:()=>{RHFilesPdfReader.destroy();qaClosed=true;}});},{name,url:fixture.url+'/fixtures/'+name,bridge,length:fs.statSync(path.join(fixtures,name)).size,language,mobile});
}
async function loaded(){await page.waitForFunction(()=>RHFilesPdfReader.state().pageCount>0&&!RHFilesPdfReader.state().loading&&document.querySelector('.pdfViewer canvas'));await page.waitForFunction(()=>document.querySelector('.textLayer')?.textContent.includes('needle'));}
try{
 await page.goto(fixture.url+'/qa-pdf.html');await open('normal.pdf');await loaded();check((await action('state')).pageCount===3,'actual PDF worker renders all document metadata');
 if(legacy)check(await page.evaluate(()=>{
   for(const n of [0,2,4,8]){
     const from=new Uint8Array([9,7,5,3]).buffer;
     const copy=from.transferToFixedLength(n);
     if(from.byteLength!==0||copy.byteLength!==n||copy.resizable||
       new Uint8Array(copy).join()!==[9,7,5,3,0,0,0,0].slice(0,n).join())return false;
   }
   return true;
 }),'legacy transfer detaches the old buffer and preserves data across shrink and grow');
 await page.waitForSelector('.pdfViewer canvas[data-rh-page]');
 check(await page.evaluate(()=>{
   // The title band spans (36,40) to (559,136) in 595 x 842 page units.
   // PDF.js can emit a completed white bitmap if it swallowed a worker exception.
   const canvas=document.querySelector('.pdfViewer canvas[data-rh-page]');
   const [r,g,b,a]=canvas.getContext('2d').getImageData(canvas.width*.7,canvas.height*.09,1,1).data;
   return a>235&&r<60&&g>35&&g<105&&b>80&&b<148;
 }),'page bitmap contains the synthetic blue title band');
 check(await page.locator('.textLayer').first().innerText().then(t=>t.includes('中文阅读测试')),'Chinese text is decoded and selectable with bundled CMaps');
 await capture('desktop');
 if(renderer){
   await page.evaluate(()=>{
     const span=document.querySelector('.textLayer span');
     const range=document.createRange();range.selectNodeContents(span);
     getSelection().removeAllRanges();getSelection().addRange(range);
   });
   await page.waitForFunction(()=>nativePdf.draw.some(d=>d.Box?.[2]==='#3d80f358'));
   await capture('selection');
   await page.evaluate(()=>getSelection().removeAllRanges());
 }
 await page.screenshot({path:'test-artifacts/pdf-reader-desktop.png'});
 await action('page.set',{page:3});check((await action('state')).page===3,'page jump');await action('previous');check((await action('state')).page===2,'previous page');await action('zoom.set',{value:'page-fit'});await action('zoom.set',{value:1.5});check(Math.abs((await action('state')).scale-1.5)<.01,'numeric and fit zoom');await action('rotate');check((await action('state')).rotation===90,'rotate pages');
 if(renderer){
   await page.waitForFunction(()=>document.querySelector('.pdfViewer canvas[data-rh-page]'));
   await capture('rotated');
 }
 await action('search',{query:'needle-2'});await page.waitForFunction(()=>RHFilesPdfReader.state().matches.total===1);check((await action('state')).matches.total===1,'actual full-document text search');await page.waitForFunction(()=>RHFilesPdfReader.state().outline.length===3);await action('outline.toggle');await action('outline.go',{index:0});check((await action('state')).page===1,'outline links navigate to page');
 await page.keyboard.press('Control+f');check(await page.locator('.pdf-search').isVisible(),'keyboard find');await action('close');check((await action('state')).opened===false,'close releases reader');
 await open('encrypted.pdf');await page.waitForFunction(()=>RHFilesPdfReader.state().passwordRequired);await capture('password',false);await action('password.submit',{password:'wrong'});await page.waitForFunction(()=>RHFilesPdfReader.state().passwordRequired);check(await page.locator('.pdf-password').innerText().then(t=>t.includes('密码不正确')),'wrong password prompts again without download');await action('password.submit',{password:'qa-reader'});await loaded();check((await action('state')).pageCount===3,'AES-encrypted PDF opens after correct password');
 await open('large.pdf');await loaded();const ranges=requests.filter(r=>r.name==='large.pdf'&&r.range);check(ranges.length>0,'URL source issues HTTP Range requests');check(ranges.reduce((sum,r)=>sum+r.end-r.start+1,0)<8*1024*1024,'first page does not fetch the entire 20 MB document');check((await action('state')).renderedPages<20,'500-page document keeps canvas count bounded');await action('page.set',{page:500});await page.waitForFunction(()=>RHFilesPdfReader.state().page===500&&document.querySelector('.page[data-page-number="500"] canvas'));check((await action('state')).renderedPages<20,'last-page jump remains bounded');
 await page.setViewportSize({width:412,height:820});await open('large.pdf',{bridge:true,mobile:true});await loaded();await capture('phone');
 if(legacy)check(await page.evaluate(()=>{
  const sheet=document.querySelector('.pdf-basic-layout .pdfViewer .page');
  const page=sheet.getBoundingClientRect(),canvas=sheet.querySelector('canvas[data-rh-page]').getBoundingClientRect();
  return page.width>0&&page.width<=innerWidth+1&&Math.abs(page.width-canvas.width)<=1&&Math.abs(page.height-canvas.height)<=1;
 }),'legacy WebView canvas fits the mobile viewport without CSS round()');
 check((await page.evaluate('qaReads.reduce((n,r)=>n+r.length,0)'))<8*1024*1024,'Android bridge uses bounded partial reads');check((await page.evaluate('qaReads.every(r=>r.length<=1048576)')),'native chunks never exceed 1 MB');await page.screenshot({path:'test-artifacts/pdf-reader-mobile.png'});await action('page.set',{page:250});check((await action('state')).page===250,'mobile native-range source can jump directly');
 await action('close');check(await page.evaluate('document.querySelectorAll("#host canvas").length===0'),'closing discards canvases');
 await open('rotated.pdf',{language:'en'});await loaded();check(await page.getByRole('button',{name:'Fit width',exact:true}).isVisible(),'English controls');
 check(errors.length===0,'no uncaught browser errors: '+errors.join('; '));console.log('PASS '+checks+' PDF reader checks');
}finally{await context.close();await renderer?.close();await fixture.close();}
