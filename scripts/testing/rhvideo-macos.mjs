// Run on macOS with a short synthetic video. No credentials or media library.
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

assert.equal(process.platform, 'darwin');
assert(process.argv[2], 'Pass a generated H.264 test MP4 longer than 8 seconds');
const root = fileURLToPath(new URL('../..', import.meta.url));
const source = path.resolve(process.argv[2]);
const size = fs.statSync(source).size;
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rhvideo-macos-'));
const server = http.createServer((request, response) => {
    if (request.url !== '/video.mp4' || !['GET', 'HEAD'].includes(request.method)) {
        response.writeHead(404).end();
        return;
    }
    const range = request.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
    const start = Number(range?.[1] || 0);
    const end = Math.min(size - 1, Number(range?.[2] || size - 1));
    if (start > end) {
        response.writeHead(416, {'Content-Range': 'bytes */' + size}).end();
        return;
    }
    response.writeHead(range ? 206 : 200, {
        'Accept-Ranges': 'bytes', 'Content-Type': 'video/mp4', 'Content-Length': end - start + 1,
        ...(range ? {'Content-Range': 'bytes ' + start + '-' + end + '/' + size} : {})
    });
    if (request.method === 'HEAD') return response.end();
    const input = fs.createReadStream(source, {start, end});
    response.on('close', () => input.destroy());
    input.on('error', () => response.destroy()).pipe(response);
});
try {
    fs.copyFileSync(path.join(root, 'src/vendor/rhvideo/frontend/static/host-media.js'), path.join(work, 'host-media.js'));
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + server.address().port + '/video.mp4';
    const probes = ['avplayer', 'webkit'];
    if (process.argv.includes('--webkit-first')) probes.reverse();
    for (const name of probes) {
        const exe = path.join(work, name);
        execFileSync('clang', ['-fobjc-arc', '-fblocks', 'scripts/testing/rhvideo-' + name + '-smoke.m',
            'src-tauri/src/rhvideo_avplayer.m', '-framework', 'WebKit', '-framework', 'AppKit',
            '-framework', 'AVFoundation', '-framework', 'QuartzCore', '-framework', 'CoreMedia', '-framework', 'IOKit', '-o', exe],
        {cwd: root, stdio: 'inherit'});
        const result = await new Promise((resolve, reject) => {
            const child = spawn(exe, [url], {cwd: work, stdio: 'inherit', timeout: 35000, killSignal: 'SIGKILL'});
            child.once('error', reject).once('exit', (code, signal) => resolve(code ?? signal));
        });
        if (result !== 0) {
            console.error(name, 'failed', result);
            process.exitCode = 1;
        }
    }
} finally {
    server.close();
    server.closeAllConnections();
    fs.rmSync(work, {recursive: true, force: true});
}
