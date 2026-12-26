// Sandboxed browser fixture -> the real Cordis libraries and Rust input engine.
// Replaces only the OS surface and filesystem, never the UI or event controller.
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {existsSync,mkdirSync,readFileSync} from 'node:fs';
import path from 'node:path';
import {root} from './source.mjs';

export const workspaceArtifacts=path.join(root,'test-artifacts/workspace');
export function runProtocol(){
  const exe=path.resolve(root,process.env.CARGO_TARGET_DIR||'target','debug','examples','workspace_protocol'+(process.platform==='win32'?'.exe':''));
  if(!existsSync(exe))throw Error('Build workspace providers and cargo build -p rhfiles-ui-host --examples first');
  mkdirSync(workspaceArtifacts,{recursive:true});
  const child=spawn(exe,[workspaceArtifacts],{stdio:['pipe','pipe','inherit'],windowsHide:true});
  const queue=[];
  const reader=createInterface({input:child.stdout});
  reader.on('line',line=>{
    const job=queue.shift();
    const value=JSON.parse(line);
    if(!job)throw Error('Unexpected workspace response');
    if(value.error)job.reject(Error(value.error));else job.resolve(value.ok);
  });
  const closed=new Promise(resolve=>child.on('close',code=>{
    for(const item of queue)item.reject(Error('Workspace stopped: '+code));
    resolve(code);
  }));
  const send=message=>new Promise((resolve,reject)=>{
    queue.push({resolve,reject});child.stdin.write(JSON.stringify(message)+'\n');
  });
  let fixturePage;
  return {
    send,async reference(name){
      if(!/^fixture-[a-z0-9-]+$/.test(name))throw Error("Invalid fixture name");
      // In the isolated protocol fixture the WebView and GPU outputs are separate.
      // Capture the two surfaces without navigating or replaying the action.
      if(process.env.RHFILES_WORKSPACE_COMPARE==='1'&&fixturePage){
        await fixturePage.evaluate(()=>document.fonts.ready.then(()=>null));
        await fixturePage.waitForTimeout(320);
        await fixturePage.screenshot({path:path.join(workspaceArtifacts,name+'-reference.png')});
      }
    },
    async capture(name){
      await this.reference(name);
      return send({capture:name});
    },
    close:async()=>{child.stdin.end();const code=await closed;if(code!==0)throw Error('Workspace exited '+code);},
    async bind(page){
      fixturePage=page;
      await page.exposeFunction('workspaceTestTransport',send);
      await page.addInitScript(()=>{
        // IPC is local to the application page. Avoid mistaking an iframe
        // fixture for a second Tauri activity.
        window.workspaceTestInvoke=(command,p)=>{
          if(command==='workspace_frame')return window.workspaceTestTransport(p.frame);
          if(command==='workspace_hide')return window.workspaceTestTransport({hide:p});
          throw Error('Invalid workspace command');
        };
      });
    },
  };
}
export const desktopDriver=()=>readFileSync(new URL('./workspace-driver.js',import.meta.url),'utf8');
