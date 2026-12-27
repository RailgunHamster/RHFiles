import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { context, load } from '../testing/source.mjs';

function makeHarness(initialNoticeMs = 15000) {
  let nextTimerId = 1;
  const timers = new Map();
  let centerHidden = true;
  const listEl = {
    children: [],
    insertBefore(node, before) {
      node.remove();
      node.parentNode = this;
      this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, node);
    },
  };
  const centerEl = {
    get hidden() { return centerHidden; },
    set hidden(v) { centerHidden = !!v; },
    classList: { toggle() {} },
  };
  const makeNode = (tag = 'div') => ({
    tag,
    className: '',
    textContent: '',
    title: '',
    innerHTML: '',
    type: '',
    disabled: false,
    hidden: false,
    dataset: {},
    style: {},
    children: [],
    setAttribute() {},
    append(...nodes) { for (const node of nodes) this.appendChild(node); },
    appendChild(node) { node.parentNode = this; this.children.push(node); return node; },
    remove() {
      if (!this.parentNode) return;
      const siblings = this.parentNode.children;
      siblings.splice(siblings.indexOf(this), 1);
      this.parentNode = null;
    },
  });
  const ctx = context({
    G: { settings: { noticeDurationMs: initialNoticeMs } },
    t: key => key,
    fmtSize: n => String(n),
    localStorage: { getItem: () => null, setItem() {} },
    RHFilesUI: { listen() {} },
    document: {
      getElementById: id => id === 'operation-center' ? centerEl : id === 'operation-task-list' ? listEl : null,
      createDocumentFragment: () => makeNode('fragment'),
      createElement: tag => makeNode(tag),
    },
    setTimeout: (fn, delay) => {
      const id = nextTimerId++;
      timers.set(id, { fn, delay });
      return id;
    },
    clearTimeout: id => { timers.delete(id); },
  });
  load(ctx, 'task-center.js');
  return {
    ctx,
    timers,
    listEl,
    isCenterHidden: () => centerHidden,
    fireAll: () => {
      for (const [id, entry] of [...timers.entries()]) {
        timers.delete(id);
        entry.fn();
      }
    },
  };
}

test('completed operation task auto-dismisses after default 15s and hides operation center', () => {
  const h = makeHarness(15000);
  const id = h.ctx.showProgress('Copying files');
  assert.equal(h.isCenterHidden(), false);
  assert.equal(h.timers.size, 0, 'running tasks never arm auto-dismiss');

  h.ctx.completeOperationTask(id);
  assert.equal(h.timers.size, 1, 'completed task arms auto-dismiss timer');
  assert.equal([...h.timers.values()][0].delay, 15000, 'default auto-dismiss delay is 15000ms');

  h.fireAll();
  assert.equal(h.listEl.children.length, 0, 'completed task is dismissed when timer fires');
  assert.equal(h.isCenterHidden(), true, 'operation center hides once no tasks remain');
});

test('failed and warning tasks never auto-dismiss, while permanent (0) disables auto-dismiss', () => {
  const h = makeHarness(1000);
  const failedId = h.ctx.showProgress('Copy 1');
  h.ctx.failOperationTask(failedId, 'Access denied');
  assert.equal(h.timers.size, 0, 'failed task must not arm auto-dismiss');

  const warnId = h.ctx.showProgress('Copy 2');
  h.ctx.completeOperationTask(warnId, { status: 'warning', error: 'Partial' });
  assert.equal(h.timers.size, 0, 'warning task must not arm auto-dismiss');

  h.ctx.G.settings.noticeDurationMs = 0;
  const permanentId = h.ctx.showProgress('Copy 3');
  h.ctx.completeOperationTask(permanentId);
  assert.equal(h.timers.size, 0, 'permanent setting (0) must not arm auto-dismiss');
  assert.equal(h.listEl.children.length, 3);
});

test('rescheduleCompletedOperationTasks updates or cancels timers for already-finished tasks', () => {
  const h = makeHarness(0);
  const id = h.ctx.showProgress('Move files');
  h.ctx.completeOperationTask(id);
  assert.equal(h.timers.size, 0);

  h.ctx.G.settings.noticeDurationMs = 360000;
  h.ctx.rescheduleCompletedOperationTasks();
  assert.equal(h.timers.size, 1);
  assert.equal([...h.timers.values()][0].delay, 360000);

  h.ctx.G.settings.noticeDurationMs = 0;
  h.ctx.rescheduleCompletedOperationTasks();
  assert.equal(h.timers.size, 0, 'switching back to permanent cancels armed timers');

  h.ctx.G.settings.noticeDurationMs = 1000;
  h.ctx.rescheduleCompletedOperationTasks();
  assert.equal(h.timers.size, 1);
  assert.equal([...h.timers.values()][0].delay, 1000);
  h.ctx.dismissOperationTask(id);
  assert.equal(h.timers.size, 0, 'manual dismiss clears timer');
});

test('settings dialog exposes 1s..360s + permanent presets with 15s default and i18n keys exist', () => {
  const zh = JSON.parse(fs.readFileSync('src/i18n/zh.json', 'utf8'));
  const en = JSON.parse(fs.readFileSync('src/i18n/en.json', 'utf8'));
  const expectedKeys = [
    'settings.noticeDuration1s',
    'settings.noticeDuration2s',
    'settings.noticeDuration5s',
    'settings.noticeDuration10s',
    'settings.noticeDuration15s',
    'settings.noticeDuration30s',
    'settings.noticeDuration60s',
    'settings.noticeDuration120s',
    'settings.noticeDuration180s',
    'settings.noticeDuration360s',
    'settings.noticeDurationPermanent',
  ];
  for (const key of expectedKeys) {
    assert.ok(zh[key], `zh.json missing ${key}`);
    assert.ok(en[key], `en.json missing ${key}`);
  }
  const dlgCtx = context({
    G: { settings: { noticeDurationMs: 15000 } },
    IS_MAC: false,
    t: key => zh[key] || key,
    esc: s => String(s),
    document: { addEventListener() {} },
    saveSettings: () => {},
    rescheduleCompletedOperationTasks: () => {},
  });
  load(dlgCtx, 'dialogs.js');
  const html = dlgCtx.buildNoticeDurationOptions(15000);
  assert.ok(html.includes('value="1000"'), '1s option exists');
  assert.ok(html.includes('value="15000" selected'), '15s is selected by default');
  assert.ok(html.includes('value="360000"'), '360s option exists');
  assert.ok(html.includes('value="0"'), 'permanent option exists');
});
