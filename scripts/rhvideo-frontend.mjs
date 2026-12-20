// Import a versioned RHVideo frontend artifact; never copy/rewrite its UI sources.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
export const destination = fileURLToPath(new URL('../src/vendor/rhvideo/frontend/', import.meta.url));
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
export function verify(root = destination) {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
    if (manifest.format !== 'rhvideo-frontend' || manifest.version !== 1 || manifest.hostProtocol !== 1) throw Error('Unsupported RHVideo frontend protocol');
    if (hash(JSON.stringify(manifest.files)) !== manifest.id || manifest.entry !== 'static/index.html') throw Error('Invalid frontend identity');
    for (const name of ['index.html','app.js','platform.js','bindings.js','host-media.js','operation-contract.json']) {
        if (!manifest.files['static/' + name]) throw Error('Missing RHVideo frontend file: ' + name);
    }
    for (const [file, spec] of Object.entries(manifest.files)) {
        if (!/^static\/(?:[a-z0-9-]+\.(html|css|js|json)|rhvideo-icon\.(svg|png|ico)|vendor\/pinyin-pro\/(?:pinyin-pro-3\.29\.5\.js|LICENSE))$/.test(file)) throw Error('Invalid frontend asset: ' + file);
        const bytes = fs.readFileSync(path.join(root, file));
        if (hash(bytes) !== spec.sha256 || bytes.length !== spec.bytes) throw Error('Frontend asset does not match manifest: ' + file);
    }
    return manifest;
}
export function install(source) {
    const manifest = verify(source);
    fs.mkdirSync(destination, {recursive: true});
    for (const file of ['manifest.json', ...Object.keys(manifest.files)]) {
        const target = path.join(destination, file); fs.mkdirSync(path.dirname(target), {recursive: true});
        fs.copyFileSync(path.join(source, file), target);
    }
    fs.writeFileSync(path.resolve(destination, '../../../rhvideo-shared.html'), wrapper());
    return verify();
}
// Only the entry wrapper is generated. Every shared source remains byte-identical.
export function wrapper(root = destination) {
    return fs.readFileSync(path.join(root, 'static/index.html'), 'utf8')
        .replace('<head>', `<head>\n<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: http://127.0.0.1:*; media-src 'self' blob: http://127.0.0.1:*; connect-src 'self' ipc: http://ipc.localhost https://ipc.localhost http://127.0.0.1:*; worker-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'self'">\n<script src="js/automation-core.js"></script>\n<script src="js/rhvideo-shared-host.js"></script>`)
        .replaceAll('href="/static/', 'href="vendor/rhvideo/frontend/static/')
        .replaceAll('src="/static/', 'src="vendor/rhvideo/frontend/static/');

}
// A signed UI revision cannot widen the running native bridge's allowlist.
// Check the actual archives being published, even on a different working tree.
export function verifyPlugin(base, updated) {
    const previous = verify(base), next = verify(updated);
    const routes = root => JSON.parse(fs.readFileSync(path.join(root,'static/operation-contract.json'),'utf8')).business_operations.map(op=>op.id);
    const current = new Set(routes(base));
    const added = routes(updated).filter(id=>!current.has(id));
    if (previous.hostProtocol !== next.hostProtocol || added.length)
        throw Error('RHVideo native adapter update required before a UI-only update: ' + added.join(', '));
    if (fs.readFileSync(path.resolve(updated, '../../../rhvideo-shared.html'),'utf8').replace(/\r\n/g,'\n') !== wrapper(updated))
        throw Error('Cordis RHVideo entry and frontend differ');
    return next;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const [action, from] = process.argv.slice(2);
    let manifest;
    if (action === '--check-plugin') {
        const root = tree => path.resolve(tree,'src/vendor/rhvideo/frontend');
        console.log('Verified RHVideo plugin: ' + verifyPlugin(root(from),root(process.argv[4])).id);
        process.exit(0);
    }
    if (action === '--build' || action === '--compare') {
        const source = path.resolve(from || fileURLToPath(new URL('../../RHVideo', import.meta.url)));
        const stage = fs.mkdtempSync(path.join(os.tmpdir(),'rhfiles-frontend-'));
        try {
            execFileSync(process.execPath, ['scripts/build-frontend.cjs', '--output', stage], {cwd:source, stdio:'inherit'});
            if (action === '--compare') {
                manifest = verify();
                if (manifest.id !== verify(stage).id) throw Error('RHFiles frontend differs from the website build');
            } else manifest = install(stage);
        } finally { fs.rmSync(stage, {recursive:true,force:true}); }
    } else if (action === '--import') manifest = install(path.resolve(from));
    else if (!action || action === '--verify') manifest = verify();
    else throw Error('Expected --build [RHVideo], --compare [RHVideo], --import <artifact> or --verify');
    if (fs.readFileSync(path.resolve(destination, '../../../rhvideo-shared.html'),'utf8').replace(/\r\n/g,'\n') !== wrapper())
        throw Error('Stale RHVideo entry. Reimport the frontend artifact.');
    console.log('RHFiles shared frontend verified: ' + manifest.id);
}
