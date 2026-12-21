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

test('pageVolume scales browser video audio via Web Audio GainNode with per-video loudness normalization', () => {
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
  const makeVideo = (src = '') => {
    const listeners = new Map();
    const video = {
      volume: 1,
      muted: false,
      src,
      currentSrc: src,
      dataset: {},
      closest: () => null,
      addEventListener(name, fn) { (listeners.get(name) || listeners.set(name, []).get(name)).push(fn); },
      dispatch(name) { for (const fn of listeners.get(name) || []) fn(); },
    };
    videos.push(video);
    return video;
  };
  const storage = new Map();
  const slider = {value: '0.2'}, label = {textContent: '20%'}, normToggle = {checked: true};
  const scope = vm.createContext({
    token: 'user1',
    RHVideoHost: {storage: {getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v)}},
    document: {
      addEventListener: (n, fn) => docListeners.set(n, fn),
      getElementById: id => id === 'page-volume-slider' ? slider : id === 'page-volume-value' ? label : id === 'audio-normalize-toggle' ? normToggle : null,
      querySelectorAll: sel => sel === 'video' ? videos : [],
    },
    window: {
      AudioContext: FakeAudioContext,
      RHVideoNativeMedia: {
        calls: [],
        gains: [],
        setPageVolume(v) { this.calls.push(v); },
        setVideoGain(node, g) { this.gains.push(g); },
      },
    },
    Map,
    WeakMap,
    Math,
    Number,
    String,
    parseFloat,
    isFinite,
  });
  vm.runInContext(extractPageVolumeSnippet(), scope);

  scope.updateVideoLoudnessMap([
    {id: 'loud1', audio_lufs: -10, audio_true_peak: -0.5, audio_gain: 0.5},
    {id: 'quiet1', audio_lufs: -22, audio_true_peak: -10, audio_gain: 1.8},
  ]);

  const video = makeVideo('/api/v1/videos/loud1/play');
  scope.pageVolumeBind(video, 1, 'loud1');

  // gains[0] = master pageAudioGain (0.2), gains[1] = per-video loudness GainNode (0.5).
  assert.equal(video.volume, 1, 'video.volume must stay at 100%, not be overwritten');
  assert.equal(gains.length, 2);
  assert.equal(sources.length, 1);
  assert.equal(gains[0].gain.value, 0.2);
  assert.equal(gains[1].gain.value, 0.5);
  assert.equal(Number((video.volume * gains[0].gain.value * gains[1].gain.value).toFixed(4)), 0.1);

  // User sets video volume to 20% -> effective audio = 20% * 20% * 0.5 = 2%.
  video.volume = 0.2;
  video.dispatch('volumechange');
  assert.equal(video.volume, 0.2);
  assert.equal(Number((video.volume * gains[0].gain.value * gains[1].gain.value).toFixed(4)), 0.02);

  // Disabling loudness normalization restores per-video gain to 1.0 -> effective audio = 20% * 20% = 4%.
  scope.setAudioNormalizeEnabled(false);
  assert.equal(gains[1].gain.value, 1);
  assert.equal(Number((video.volume * gains[0].gain.value * gains[1].gain.value).toFixed(4)), 0.04);

  // User changes pageVolume to 50% -> video.volume stays 20%, effective audio = 20% * 50% = 10%.
  scope.setPageVolume(0.5);
  assert.equal(video.volume, 0.2, 'changing pageVolume must not overwrite video.volume');
  assert.equal(gains[0].gain.value, 0.5);
  assert.equal(Number((video.volume * gains[0].gain.value * gains[1].gain.value).toFixed(4)), 0.1);
  assert.equal(scope.window.RHVideoNativeMedia.calls.at(-1), 0.5);

  // Click-outside-video hit-testing: portrait 9:16 video rendered inside 1000x500 box (drawW = 281.25, left ~359, right ~641)
  const portraitVideo = {
    tagName: 'VIDEO',
    controls: true,
    videoWidth: 900,
    videoHeight: 1600,
    classList: {contains: () => false},
    getBoundingClientRect: () => ({left: 0, top: 0, right: 1000, bottom: 500, width: 1000, height: 500}),
  };
  assert.equal(scope.isPointOutsideMediaElement(portraitVideo, 100, 250), true, 'clicking empty left pillarbox is outside');
  assert.equal(scope.isPointOutsideMediaElement(portraitVideo, 900, 250), true, 'clicking empty right pillarbox is outside');
  assert.equal(scope.isPointOutsideMediaElement(portraitVideo, 500, 250), false, 'clicking center of video is inside');
  assert.equal(scope.isPointOutsideMediaElement(portraitVideo, 500, 480), false, 'clicking bottom controls bar is inside');
});

test('host-media.js exposes multiplicative setPageVolume and setVideoGain for native media slots', () => {
  assert.match(hostMediaSource, /function setPageVolume\(/);
  assert.match(hostMediaSource, /function setVideoGain\(/);
  assert.match(hostMediaSource, /Math\.round\(s\.volume \* pageScale \* gain \* 100\)/);
  assert.match(hostMediaSource, /node\.crossOrigin = 'anonymous'/);
  parse(hostMediaSource, {ecmaVersion: 'latest'});
});
