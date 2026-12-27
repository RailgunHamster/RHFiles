// Use one target directory for the real dynamic providers, test host and GPU fixtures.
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {strict as assert} from 'node:assert';
import {root} from './source.mjs';

const shared=path=>readFileSync(new URL('../../'+path,import.meta.url),'utf8').replaceAll('\r\n','\n');
for(const file of ['workspace-runtime.js','workspace-documents.js','component-updates.js']){
  assert.equal(shared('src/js/'+file),shared('android/web/js/'+file),file+' differs between platforms');
}
const args=['kit','host','desktop','mobile','files','panels'].flatMap(id=>['-p','rhfiles-ui-'+id]);
const run=(program,...args)=>execFileSync(program,args,{cwd:root,stdio:'inherit',windowsHide:true});
run('cargo','build','--locked',...args);
run('cargo','build','--locked','-p','rhfiles-ui-host','--examples');
run('cargo','test','--locked',...args);
run(process.execPath,'scripts/testing/workspace-browser-check.mjs');
run(process.execPath,'android/web/tests/native-workspace-check.mjs');
run(process.execPath,'scripts/testing/file-viewer-browser-check.mjs','--native');
run(process.execPath,'scripts/testing/save-dialog-browser-check.mjs','--native');
run(process.execPath,'scripts/testing/workspace-integration-picker.mjs');
