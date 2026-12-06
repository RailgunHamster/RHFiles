import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo=fileURLToPath(new URL('../',import.meta.url));
const release=process.argv[2]==='release';
const platform=({win32:'windows',darwin:'macos'})[process.platform];
const triple=process.env.TAURI_ENV_TARGET_TRIPLE;
if(triple && !/^[a-z0-9_-]+$/.test(triple)) throw Error('Invalid Rust target triple');
const catalog=JSON.parse(readFileSync(path.join(repo,'crates/cordis-components.json'),'utf8'));
const components=catalog.filter(row=>row.platforms.includes(platform)).map(row=>row.crate);
if (!components.length) process.exit(0);
const args=['build','--locked',...components.flatMap(name=>['-p',name])];
if(release) args.push('--release');
if(triple) args.push('--target',triple);
execFileSync('cargo',args,{cwd:repo,stdio:'inherit'});
const runtimeArgs=['build','--locked','-p','rhfiles-tauri','--lib'];
if(release) runtimeArgs.push('--release');
if(triple) runtimeArgs.push('--target',triple);
execFileSync('cargo',runtimeArgs,{cwd:repo,stdio:'inherit'});
if(platform){
    const dir=path.resolve(repo,process.env.CARGO_TARGET_DIR||'target',triple||'',release?'release':'debug');
    const output=path.join(repo,'src-tauri/cordis-seeds',platform);
    mkdirSync(output,{recursive:true});
    for (const component of [...components,'rhfiles-tauri-lib']) {
        const stem=component.replaceAll('-','_');
        const filename=platform==='windows'?stem+'.dll':'lib'+stem+'.dylib';
        copyFileSync(path.join(dir,filename),path.join(output,filename));
    }
}
