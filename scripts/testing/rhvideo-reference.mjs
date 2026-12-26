// Private reference integration is run locally; public CI must report why it
// cannot run it, not request personal credentials or pretend fixture parity.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
export const rhvideoReferenceSource=path.resolve(process.env.RHVIDEO_SOURCE||'../RHVideo');
const localFrontend=path.join(rhvideoReferenceSource,'static/index.html');
// The versioned frontend shipped by RHFiles also exists on a clean CI checkout.
export const rhvideoFrontendReference=process.env.RHVIDEO_SOURCE||fs.existsSync(localFrontend)
  ? localFrontend
  : fileURLToPath(new URL('../../src/vendor/rhvideo/frontend/static/index.html',import.meta.url));
// Differential tests read the canonical source, whether it is still inline or
// has been mechanically extracted into ordinary script/style modules.
export function rhvideoReferenceDocument(file){
  let html=fs.readFileSync(file,'utf8');
  for(const [name,tag]of [['app.css','style'],['app.js','script']]){
    const module=path.join(path.dirname(file),name);
    if(fs.existsSync(module))html+='\n<'+tag+'>\n'+fs.readFileSync(module,'utf8')+'\n</'+tag+'>';
  }
  return html;
}
export function rhvideoReferenceContext(values={}){
  const scope=vm.createContext(values);
  // Isolated extracts of app.js rely on the same initial globals as the page.
  // Keep the actual counter and page cancellation code in the differential.
  scope.window??=scope;
  scope.mediaPageSource??=null;
  scope.mediaPageRequest??=null;
  scope.mediaRotated??=false;
  scope.telegramMasonryPager??=null;
  const directory=path.dirname(rhvideoFrontendReference);
  const controls=path.join(directory,'video-controls.js');
  if(!scope.window.RHVideoControls&&fs.existsSync(controls)){
    vm.runInContext(fs.readFileSync(controls,'utf8'),scope,{filename:controls});
  }
  scope.RHVideoControls??=scope.window.RHVideoControls;
  if(scope.mediaItems||scope.gridMedia){
    const app=path.join(directory,'app.js');
    if(fs.existsSync(app)){
      const code=fs.readFileSync(app,'utf8');
      for(const name of ['cancelMediaPageRequest','updateMediaCounter']){
        const fn=code.match(new RegExp('^([ \\t]*)function '+name+'\\(\\) *\\{[\\s\\S]*?^\\1\\}', 'm'));
        if(fn&&!scope[name])vm.runInContext(fn[0],scope,{filename:app});
      }
    }
  }
  // The web adapter is deliberately an identity media mapper. Native adapters
  // are covered by separate real-host tests, not substituted in differentials.
  scope.RHVideoHost={native:false,asset:value=>value,setVideoSource(node,value){node.src=value;},get storage(){return scope.localStorage;}};
  return scope;
}
export function rhvideoReferenceSkip(files=['app/main.py']){
  const missing=files.filter(file=>!fs.existsSync(path.join(rhvideoReferenceSource,file)));
  if(!missing.length)return false;
  if(process.env.RHVIDEO_SOURCE)throw Error('Explicit RHVIDEO_SOURCE lacks reference files: '+missing.join(', '));
  return 'Private RHVideo reference is unavailable; run locally with RHVIDEO_SOURCE (generated data only)';
}
