import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read=path=>readFileSync(new URL('../../'+path,import.meta.url));

test('macOS has a usable app image in a clean debug checkout',()=>{
  const bytes=read('src-tauri/icons/icon.icns');
  assert.equal(bytes.toString('ascii',0,4),'icns');
  assert.equal(bytes.readUInt32BE(4),bytes.length);
  const sizes=[];
  for(let i=8;i<bytes.length;){
    const n=bytes.readUInt32BE(i+4);
    assert(n>8&&i+n<=bytes.length,'malformed icon representation');
    if(n>=32&&bytes.toString('ascii',i+9,i+12)==='PNG'){
      const width=bytes.readUInt32BE(i+24);
      assert.equal(width,bytes.readUInt32BE(i+28));
      sizes.push(width);
    }
    i+=n;
  }
  assert(sizes.some(n=>n>=512),'an empty ICNS header gives AppKit a zero-sized image');
});

test('desktop and Android ship the same workspace transport and update client',()=>{
  for(const name of ['workspace-runtime.js','workspace-documents.js','component-updates.js']){
    const source=p=>read(p+'/js/'+name).toString().replaceAll('\r\n','\n');
    assert.equal(source('src'),source('android/web'),name);
  }
});

test('native-only generations repaint the workspace, mixed updates still ask for reload',async()=>{
  const document={baseURI:'https://tauri.localhost/__rhfiles_cordis/bundled/index.html'};
  const commands=new Map(),paint=[],navigate=[];
  let revision='a'.repeat(64),changed=['native-x64-ui-panels','native-x64-ui-files'];
  const api={register:(name,fn)=>commands.set(name,fn),invoke:(name,args)=>commands.get(name)(args)};
  const native=async(method,params)=>method==='component_status'?{revision}:
    {applied:revision===params.expectedRevision,available:true,revision,changed};
  const scope=vm.createContext({api,native,URL,document,RHWorkspace:{invalidate:()=>paint.push(revision)},
    setTimeout:fn=>fn(),location:{href:document.baseURI,replace:href=>navigate.push(href)}});
  vm.runInContext(read('src/js/component-updates.js').toString(),scope);
  vm.runInContext("componentUpdates.register(api,native,()=>({source:'local'}),()=>'en',()=>true)",scope);
  await api.invoke('plugins.update.apply',{revision});
  assert.deepEqual(paint,[revision]);
  assert.equal((await api.invoke('plugins.update.activate')).reloading,false);
  assert.equal(navigate.length,0);
  revision='b'.repeat(64);
  changed=['native-x64-ui-files','workspace-bridge'];
  await api.invoke('plugins.update.apply',{revision});
  assert.equal((await api.invoke('plugins.update.activate')).reloading,true);
  assert.deepEqual(navigate,['https://tauri.localhost/index.html?rhfiles-revision='+revision]);
});
