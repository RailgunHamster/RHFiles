// Browser integration: Android native copy/move/delete enqueue into FileTasks
// and display live backend progress without blocking browsing, new folders, or
// subsequent copy/paste operations.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserFixture } from './browser-fixture.mjs';

const fixture = await browserFixture(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
const context = await fixture.browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: 'reduce' });
const page = await context.newPage();
let checks = 0;
const errors = [];
page.on('pageerror', e => errors.push(e.message));
const check = (value, label) => { assert.ok(value, label); console.log('ok ' + (++checks) + ' - ' + label); };

await context.addInitScript(() => {
  const root = '/storage/emulated/0';
  const entry = (name, isDir = false, size = 100) => ({ name, path: root + '/' + name, isDir, kind: isDir ? 'folder' : 'document', size, modifiedMs: 1 });
  const model = window.__queueQA = {
    root,
    calls: [],
    jobs: [],
    fs: {
      [root]: [entry('Target', true, 0), entry('first.bin', false, 1000), entry('second.bin', false, 2000)],
      [root + '/Target']: [],
    },
  };
  let seq = 0;
  window.__TAURI_INTERNALS__ = {
    invoke: async (cmd, args = {}) => {
      model.calls.push({ cmd, args });
      switch (cmd) {
        case 'get_permission_status': return { manageExternalStorage: true, sharedStorageReadable: true };
        case 'index_status': return { entryCount: 3, indexing: false, lastFinishedMs: Date.now() };
        case 'index_start': return;
        case 'debug_note': return;
        case 'app_info': return { version: 'queue-qa' };
        case 'list_dir': return { path: args.path, entries: structuredClone(model.fs[args.path] || []) };
        case 'create_directory': {
          const full = args.parent.replace(/\/+$/, '') + '/' + args.name;
          model.fs[args.parent] = [...(model.fs[args.parent] || []), { name: args.name, path: full, isDir: true, kind: 'folder', size: 0, modifiedMs: Date.now() }];
          model.fs[full] = [];
          return full;
        }
        default: throw Error('Unmocked Rust ' + cmd);
      }
    },
  };
  window.RHFilesNative = {
    postMessage(raw) {
      const { id, command, args = {} } = JSON.parse(raw);
      model.calls.push({ command, args });
      Promise.resolve().then(() => {
        switch (command) {
          case 'capabilities': return { version: 3, nativeBack: true };
          case 'theme': case 'permission': return true;
          case 'roots': return [{ path: root, label: '内部存储' }];
          case 'shares': case 'connection.retired': return [];
          case 'fileServer.requested': return false;
          case 'jobs': return structuredClone([...model.jobs].sort((a, b) => b.started - a.started));
          case 'job.status': return structuredClone(model.jobs.find(j => j.id === args.id));
          case 'job.start': {
            const hasRunning = model.jobs.some(j => ['running', 'scanning', 'paused'].includes(j.state));
            const jobId = 'qjob-' + (++seq);
            const record = {
              id: jobId,
              op: args.op,
              args: structuredClone(args.args),
              state: hasRunning ? 'queued' : 'running',
              bytes: hasRunning ? 0 : 400,
              total: 1000,
              files: (args.args?.sources || []).length || 1,
              done: 0,
              current: (args.args?.sources || [])[0] || '',
              message: '',
              started: Date.now() + seq,
              finished: 0,
              completed: [],
              outputs: [],
              failures: [],
            };
            model.jobs.push(record);
            return jobId;
          }
          default: throw Error('Unmocked native ' + command);
        }
      }).then(
        result => window.RHFilesNative.onmessage({ data: JSON.stringify({ id, result }) }),
        error => window.RHFilesNative.onmessage({ data: JSON.stringify({ id, error: error.message }) }),
      );
    },
  };
});

const more = name => page.locator('#filelist .row').filter({ hasText: name }).locator('button.entry-more');
const sheetBtn = label => page.locator('#sheet-panel button.sheet-item').getByText(label, { exact: true });

try {
  await page.goto(fixture.url);
  await page.locator('[data-tile=storage-0]').click();
  await page.locator('#filelist .name').getByText('first.bin', { exact: true }).waitFor();

  // 1. Copy first.bin into Target -> enqueues Job 1 (running), does NOT block UI
  await more('first.bin').click();
  await sheetBtn('复制').click();
  await page.locator('#filelist .name').getByText('Target', { exact: true }).click();
  await page.locator('#btn-paste').click();
  await page.locator('#native-task-chip').waitFor({ state: 'visible' });
  check(await page.locator('#paste-bar').isHidden() && await page.locator('#task-bar').isHidden(), 'starting copy clears clipboard and uses non-blocking progress bar');
  check((await page.locator('#native-task-chip').innerText()).includes('正在复制 → 内部存储/Target') && (await page.locator('#native-task-chip').innerText()).includes('40%'), 'progress bar shows active backend copy destination and percentage');

  // 2. While Job 1 is actively running, create a new subfolder directly via #btn-new
  check(await page.locator('#btn-new').isEnabled(), 'new folder button stays enabled while copy job is running');
  await page.locator('#btn-new').click();
  await sheetBtn('文件夹').click();
  await page.locator('.sheet-form input').fill('第二批目录');
  await page.locator('.sheet-form button[type=submit]').click();
  await page.locator('#filelist .name').getByText('第二批目录', { exact: true }).waitFor();
  check(true, 'user can create a new folder while a copy progress bar is actively running');

  // 3. While Job 1 is STILL running, copy second.bin and navigate to 第二批目录
  await page.locator('#btn-up').click();
  await page.locator('#filelist .name').getByText('second.bin', { exact: true }).waitFor();
  await more('second.bin').click();
  await sheetBtn('复制').click();
  await page.locator('#filelist .name').getByText('Target', { exact: true }).click();
  await page.locator('#filelist .name').getByText('第二批目录', { exact: true }).click();
  await page.locator('#paste-bar').waitFor({ state: 'visible' });

  // Verify native-task-chip, paste-bar, and browse-actions stack cleanly without overlap
  const layoutOk = await page.evaluate(() => {
    const chip = document.getElementById('native-task-chip').getBoundingClientRect();
    const paste = document.getElementById('paste-bar').getBoundingClientRect();
    const browse = document.getElementById('browse-actions').getBoundingClientRect();
    const btnNew = document.getElementById('btn-new').getBoundingClientRect();
    const hit = document.elementFromPoint(btnNew.left + btnNew.width / 2, btnNew.top + btnNew.height / 2);
    return chip.height > 0 && paste.height > 0 && browse.height > 0
      && chip.bottom <= paste.top + 1
      && paste.bottom <= browse.top + 1
      && !!hit && !!hit.closest('#btn-new');
  });
  check(layoutOk, 'task progress bar, paste bar, and bottom browse actions stack cleanly without obscuring New Folder');
  fs.mkdirSync('test-artifacts', { recursive: true });
  await page.screenshot({ path: 'test-artifacts/android-queued-transfer.png' });

  // 4. Paste second.bin -> queues Job 2 behind running Job 1
  await page.locator('#btn-paste').click();
  await page.locator('#native-task-chip .native-task-queue').waitFor({ state: 'visible' });
  const chipText = await page.locator('#native-task-chip').innerText();
  check(chipText.includes('正在复制 → 内部存储/Target') && chipText.includes('排队 +1'), 'active progress chip stays on running Job 1 while showing queued Job 2 count');
  check(await page.evaluate(() => __queueQA.jobs.length === 2 && __queueQA.jobs[0].state === 'running' && __queueQA.jobs[1].state === 'queued'), 'backend queue contains Job 1 running and Job 2 queued');

  // 5. Advance backend: Job 1 completes -> Job 2 starts running
  await page.evaluate(() => {
    const [j1, j2] = __queueQA.jobs;
    j1.state = 'completed'; j1.bytes = 1000; j1.done = 1; j1.finished = Date.now();
    j1.completed = [...j1.args.sources]; j1.outputs = [j1.args.destination + '/first.bin'];
    __queueQA.fs[j1.args.destination].push({ name: 'first.bin', path: j1.args.destination + '/first.bin', isDir: false, kind: 'document', size: 1000, modifiedMs: Date.now() });
    j2.state = 'running'; j2.bytes = 500;
  });
  await page.waitForFunction(() => document.getElementById('native-task-chip')?.innerText.includes('第二批目录'));
  check(!(await page.locator('#native-task-chip .native-task-queue').isVisible()), 'when Job 1 finishes, progress bar advances to Job 2 and clears queue badge');

  // 6. Complete Job 2 -> current folder auto-refreshes and progress bar hides
  await page.evaluate(() => {
    const j2 = __queueQA.jobs[1];
    j2.state = 'completed'; j2.bytes = 1000; j2.done = 1; j2.finished = Date.now();
    j2.completed = [...j2.args.sources]; j2.outputs = [j2.args.destination + '/second.bin'];
    __queueQA.fs[j2.args.destination].push({ name: 'second.bin', path: j2.args.destination + '/second.bin', isDir: false, kind: 'document', size: 2000, modifiedMs: Date.now() });
  });
  await page.locator('#native-task-chip').waitFor({ state: 'hidden' });
  await page.locator('#filelist .name').getByText('second.bin', { exact: true }).waitFor();
  check(true, 'completing queued Job 2 refreshes the active folder and hides the progress bar');

  check(errors.length === 0, 'zero uncaught frontend errors: ' + errors.join(';'));
  console.log('PASS ' + checks + ' queued transfer checks');
} finally {
  await context.close();
  await fixture.close();
}
