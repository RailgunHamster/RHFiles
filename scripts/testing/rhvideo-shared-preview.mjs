// Disposable, interactive Windows preview. Reuse the same isolated host as E2E.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {launchApp, until, sleep} from './app-session.mjs';
import {cdpSession} from './library-session.mjs';
import {rhvideoFixture} from './rhvideo-fixture.mjs';
import {makePresentationMarkers} from './rhvideo-presentation-input.mjs';
import {verify} from '../rhvideo-frontend.mjs';

assert.equal(process.platform, 'win32', 'The interactive fixture uses Windows WebView2');
const frontend = verify();
const root = fileURLToPath(new URL('../..', import.meta.url));
const executable = process.env.RHFILES_TEST_EXECUTABLE ||
    path.join(process.env.CARGO_TARGET_DIR || path.join(root, 'target'), 'debug/rhfiles.exe');
assert(fs.existsSync(executable), 'Build with cargo build --locked -p rhfiles-tauri or set RHFILES_TEST_EXECUTABLE');
process.env.RHFILES_TEST_EXECUTABLE = path.resolve(executable);
const app = await launchApp();
let fixture, page, stop = false;
const onStop = () => { stop = true; };
process.once('SIGINT', onStop);
process.once('SIGTERM', onStop);
try {
    const clip = path.join(app.directory, 'sample.mp4');
    makePresentationMarkers(clip);
    fixture = await rhvideoFixture({videoFile:clip, videoCount:3, pictureCount:3, videoDuration:20});
    await app.evaluate('RHFilesAPI.invoke("rhvideo.open")');
    const library = async () => {
        const response = await fetch('http://127.0.0.1:' + app.port + '/json/list', {signal:AbortSignal.timeout(2500)});
        return (await response.json()).find(t => new URL(t.url).pathname === '/rhvideo-shared.html');
    };
    const target = await until(library, 'RHVideo library');
    page = await cdpSession(target, 30000);
    const id = await page.evaluate('fetch("vendor/rhvideo/frontend/manifest.json").then(r => r.json()).then(m => m.id)');
    assert.equal(id, frontend.id, 'Rebuild RHFiles after importing the current frontend');
    const connect = {server:fixture.url, username:'preview', password:'fixture-only'};
    assert((await page.evaluate('RHFilesAPI.invoke("rhvideo.connect",' + JSON.stringify(connect) + ')')).connected);
    await page.evaluate('RHFilesAPI.invoke("rhvideo.shared.call",{name:"navigation.tab",args:["grid"]})');
    await until(() => page.evaluate('Array.from(document.querySelectorAll("#tab-grid img")).some(i => i.naturalWidth > 0)'), 'sample grid');
    console.log('RHVideo 预览已打开。仅使用合成样片和临时配置。关闭媒体库或按 Ctrl+C 结束。');
    if (!process.argv.includes('--smoke')) {
        while (!stop && await library().catch(() => null)) await sleep(1000);
    }
} finally {
    page?.close();
    await app.close();
    await fixture?.close();
    process.removeListener('SIGINT', onStop);
    process.removeListener('SIGTERM', onStop);
    // Only a new directory minted by launchApp under the system temp root.
    if (path.dirname(app.directory) === os.tmpdir() && /^rhfiles-e2e-[a-z0-9]{6}$/i.test(path.basename(app.directory))) {
        fs.rmSync(app.directory, {recursive:true, force:true, maxRetries:5, retryDelay:150});
    }
}
