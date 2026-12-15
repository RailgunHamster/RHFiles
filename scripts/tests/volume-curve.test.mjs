import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { context, load } from '../testing/source.mjs';

const require = createRequire(import.meta.url);
const RHFilesVolume = require('../../src/js/volume-curve.js');

test('perceptual volume curve is monotonic, hits anchors and round-trips 0..100', () => {
  assert.equal(RHFilesVolume.percentToGain(0), 0);
  assert.equal(RHFilesVolume.percentToGain(100), 1);
  assert.ok(Math.abs(RHFilesVolume.percentToGain(5) - 0.00441) < 1e-4);
  assert.ok(Math.abs(RHFilesVolume.percentToGain(20) - 0.02422) < 1e-4);
  assert.ok(Math.abs(RHFilesVolume.percentToGain(50) - 0.12390) < 1e-4);

  let prev = -1;
  for (let pct = 0; pct <= 100; pct++) {
    const gain = RHFilesVolume.percentToGain(pct);
    assert.ok(gain > prev, `gain must increase at ${pct}% (${prev} -> ${gain})`);
    assert.equal(RHFilesVolume.gainToPercent(gain), pct, `round-trip failed at ${pct}%`);
    prev = gain;
  }
});

test('preview pane applies perceptual gain and avoids volumechange feedback loops', () => {
  const listeners = new Map();
  let volumeAssignments = 0;
  let storedGain = 1;
  const mediaEl = {
    dataset: {},
    get volume() { return storedGain; },
    set volume(v) { volumeAssignments++; storedGain = v; },
    addEventListener(type, fn) { listeners.set(type, fn); }
  };
  const label = { textContent: '' };
  const slider = { value: '100' };
  let saves = 0;
  const ctx = context({
    RHFilesVolume,
    G: { settings: { previewVolume: 20 } },
    saveSettings: () => { saves++; },
    document: {
      getElementById: id => id === 'settings-preview-volume-value' ? label : id === 'settings-preview-volume' ? slider : null,
      querySelectorAll: () => [mediaEl]
    }
  });
  load(ctx, 'pane.js', ['previewVolumePercent', 'previewVolumeGain', 'previewVolumeFromGain', 'setPreviewVolume', 'applyPreviewVolume']);

  ctx.applyPreviewVolume();
  assert.ok(Math.abs(storedGain - RHFilesVolume.percentToGain(20)) < 1e-9);
  assert.equal(volumeAssignments, 1);

  // Simulating the browser firing volumechange for the exact same gain must not re-assign or persist.
  listeners.get('volumechange')();
  assert.equal(volumeAssignments, 1);
  assert.equal(saves, 0);

  // Dragging the native <video controls> thumb to 50% gain level updates setting cleanly without snapping back.
  storedGain = RHFilesVolume.percentToGain(50);
  const beforeChange = volumeAssignments;
  listeners.get('volumechange')();
  assert.equal(ctx.G.settings.previewVolume, 50);
  assert.equal(label.textContent, '50%');
  assert.equal(slider.value, '50');
  assert.equal(saves, 1);
  assert.equal(volumeAssignments, beforeChange);

  // Changing via settings slider writes the curved gain to the active preview media element.
  ctx.setPreviewVolume(5);
  assert.ok(Math.abs(storedGain - RHFilesVolume.percentToGain(5)) < 1e-9);
  assert.equal(saves, 2);
});

test('macOS file viewer playback applies perceptual gain while reporting logical integer volume', async () => {
  const appended = [];
  const createdNodes = [];
  const invoked = [];
  const ctx = context({
    RHFilesVolume,
    performance: { now: () => 10 },
    AbortController,
    document: {
      createElement(tag) {
        assert.equal(tag, 'video');
        const node = {
          tagName: 'VIDEO',
          style: {},
          volume: 1,
          playbackRate: 1,
          readyState: 1,
          paused: false,
          ended: false,
          currentTime: 0,
          duration: 12,
          addEventListener() {},
          removeEventListener() {},
          removeAttribute() {},
          load() {},
          pause() {},
          play: async () => {},
          remove() {}
        };
        createdNodes.push(node);
        return node;
      }
    }
  });
  load(ctx, 'file-viewer-macos-playback.js');
  const RHFilesMacPlayback = vm.runInContext('RHFilesMacPlayback', ctx);

  const playback = RHFilesMacPlayback.create({
    source: async () => 'file:///tmp/demo.mp4',
    invoke: async (action, args) => { invoked.push({ action, args }); return null; },
    wake: () => {}
  });
  const track = { append: node => appended.push(node) };
  playback.open({
    generation: 1,
    selection: 7,
    index: 0,
    videoVolume: 20,
    entries: [{ name: 'demo.mp4', path: '/tmp/demo.mp4' }]
  }, track);

  assert.equal(createdNodes.length, 1);
  assert.ok(Math.abs(createdNodes[0].volume - RHFilesVolume.percentToGain(20)) < 1e-9);

  let snap = await playback.request('video.state', {});
  assert.equal(snap.volume, 20);
  assert.equal(snap.decoderVolume, Math.round(RHFilesVolume.percentToGain(20) * 1000) / 10);

  snap = await playback.request('video.control', {
    generation: 1,
    selection: 7,
    expectedInput: 7,
    command: 'volume',
    value: 5
  });
  assert.equal(invoked.at(-1).action, 'video.volume');
  assert.equal(invoked.at(-1).args.value, 5);
  assert.ok(Math.abs(createdNodes[0].volume - RHFilesVolume.percentToGain(5)) < 1e-9);
  assert.equal(snap.volume, 5);
});
