import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {parse} from 'acorn';

const appSource = fs.readFileSync(new URL('../../src/vendor/rhvideo/frontend/static/app.js', import.meta.url), 'utf8');
const hostMediaSource = fs.readFileSync(new URL('../../src/vendor/rhvideo/frontend/static/host-media.js', import.meta.url), 'utf8');

function extractPageVolumeSnippet() {
  const start = appSource.indexOf('const PAGE_VOLUME_DEFAULT = 0.2;');
  const end = appSource.indexOf('let allVideos = [];');
  assert(start > 0 && end > start, 'Expected pageVolume section in vendored app.js');
  return appSource.slice(start, end);
}

test('pageVolume scales browser video audio via Web Audio GainNode without overwriting video.volume', () => {
  const gains = [];
  const sources = [];
  const docListeners = new Map();
  class FakeAudioContext {
    constructor() { this.state = 'running'; this.destination = {kind: 'destination'}; }
    createGain() {
      const node = {gain: {value: 1}, connectedTo: null, connect(target) { this.connectedTo = target; }};
      gains.push(node);
      return node;
    }
    createMediaElementSource(video) {
      const source = {video, connectedTo: null, connect(target) { this.connectedTo = target; }};
      sources.push(source);
      return source;
    }
    async resume() { this.state = 'running'; }
  }
  const videos = [];
  const makeVideo = () => {
    const listeners = new Map();
    const video = {
      volume: 1,
      muted: false,
      dataset: {},
      closest: () => null,
      addEventListener(name, fn) { (listeners.get(name) || listeners.set(name, []).get(name)).push(fn); },
      dispatch(name) { for (const fn of listeners.get(name) || []) fn(); },
    };
    videos.push(video);
    return video;
  };
  const storage = new Map();
  const slider = {value: '0.2'}, label = {textContent: '20%'};
  const scope = vm.createContext({
    token: 'user1',
    RHVideoHost: {storage: {getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v)}},
    document: {
      addEventListener: (n, fn) => docListeners.set(n, fn),
      getElementById: id => id === 'page-volume-slider' ? slider : id === 'page-volume-value' ? label : null,
      querySelectorAll: sel => sel === 'video' ? videos : [],
    },
    window: {AudioContext: FakeAudioContext, RHVideoNativeMedia: {calls: [], setPageVolume(v) { this.calls.push(v); }}},
    WeakMap,
    Math,
    Number,
    String,
    parseFloat,
    isFinite,
  });
  vm.runInContext(extractPageVolumeSnippet(), scope);

  const video = makeVideo();
  scope.pageVolumeBind(video, 1);

  // Default: pageVolume = 20%, video.volume remains 100%, effective audio = 20%.
  assert.equal(video.volume, 1, 'video.volume must stay at 100%, not be overwritten to 20%');
  assert.equal(gains.length, 1);
  assert.equal(sources.length, 1);
  assert.equal(gains[0].gain.value, 0.2);
  assert.equal(Number((video.volume * gains[0].gain.value).toFixed(4)), 0.2);

  // User sets video volume to 20% -> effective audio = 20% * 20% = 4%.
  video.volume = 0.2;
  video.dispatch('volumechange');
  assert.equal(video.volume, 0.2);
  assert.equal(gains[0].gain.value, 0.2);
  assert.equal(Number((video.volume * gains[0].gain.value).toFixed(4)), 0.04);

  // User changes pageVolume to 50% -> video.volume stays 20%, effective audio = 20% * 50% = 10%.
  scope.setPageVolume(0.5);
  assert.equal(video.volume, 0.2, 'changing pageVolume must not overwrite video.volume');
  assert.equal(gains[0].gain.value, 0.5);
  assert.equal(Number((video.volume * gains[0].gain.value).toFixed(4)), 0.1);
  assert.equal(scope.window.RHVideoNativeMedia.calls.at(-1), 0.5);
});

test('host-media.js exposes multiplicative setPageVolume for native media slots', () => {
  assert.match(hostMediaSource, /function setPageVolume\(/);
  assert.match(hostMediaSource, /Math\.round\(s\.volume \* pageScale \* 100\)/);
  assert.match(hostMediaSource, /node\.crossOrigin = 'anonymous'/);
  parse(hostMediaSource, {ecmaVersion: 'latest'});
});
