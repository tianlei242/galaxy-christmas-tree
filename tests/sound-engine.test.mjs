import assert from 'node:assert/strict';
import test from 'node:test';
import { CHRISTMAS_TRACKS } from '../src/config/tracks.js';
import { SoundEngine } from '../src/audio/SoundEngine.js';
import { PhotoFireworks, sampleFireworkImage } from '../src/scene/PhotoFireworks.js';
import { BlessingFinale } from '../src/ui/BlessingFinale.js';

function createAudioParam(initial = 0, logList = null) {
  const param = {
    value: initial,
    setValueAtTime(val, at) {
      param.value = val;
      logList?.push(['set', val, at]);
    },
    linearRampToValueAtTime(val, at) {
      param.value = val;
      logList?.push(['linear', val, at]);
    },
    exponentialRampToValueAtTime(val, at) {
      param.value = val;
      logList?.push(['exp', val, at]);
    },
    cancelScheduledValues() {},
  };
  return param;
}

function createFakeAudioContextClass(log) {
  return class FakeAudioContext {
    constructor() {
      this.state = 'suspended';
      this.currentTime = 1.0;
      this.sampleRate = 44100;
      this.destination = { kind: 'destination' };
      log.instances.push(this);
    }
    createGain() {
      return { gain: createAudioParam(1), connect() {} };
    }
    createOscillator() {
      const freqLog = [];
      const osc = {
        type: 'sine',
        frequency: createAudioParam(440, freqLog),
        connect() {},
        start() {
          log.oscillators.push({ type: osc.type, freqLog });
        },
        stop() {
          if (arguments.length === 0) log.forcedStops = (log.forcedStops || 0) + 1;
        },
      };
      return osc;
    }
    createBiquadFilter() {
      const filter = {
        type: 'lowpass',
        frequency: createAudioParam(1000),
        Q: createAudioParam(1),
        connect() {},
      };
      log.filters.push(filter);
      return filter;
    }
    createBufferSource() {
      const source = {
        buffer: null,
        playbackRate: { value: 1 },
        connect() {},
        start(when = 0) {
          log.buffersStarted++;
          log.bufferStarts?.push({ buffer: source.buffer, when, rate: source.playbackRate.value });
        },
        stop() {
          if (arguments.length === 0) log.forcedStops = (log.forcedStops || 0) + 1;
        },
      };
      return source;
    }
    createStereoPanner() {
      const panner = { pan: createAudioParam(0), connect() {} };
      log.panners?.push(panner);
      return panner;
    }
    createDynamicsCompressor() {
      return {
        threshold: createAudioParam(-10),
        knee: createAudioParam(16),
        ratio: createAudioParam(4),
        attack: createAudioParam(0.003),
        release: createAudioParam(0.18),
        connect() {},
      };
    }
    createBuffer(channels, length) {
      return { getChannelData: () => new Float32Array(length), numberOfChannels: channels, length };
    }
    async resume() {
      this.state = 'running';
      log.resumes++;
    }
    async suspend() {
      this.state = 'suspended';
      log.suspends++;
    }
    async close() {
      this.state = 'closed';
    }
  };
}

test('CHRISTMAS_TRACKS defines the 4 switchable tracks with exact tempos, sleighBell flags, and aligned bars', () => {
  assert.equal(CHRISTMAS_TRACKS.length, 4);
  assert.deepEqual(
    CHRISTMAS_TRACKS.map((t) => [t.tempoMs, t.sleighBell]),
    [
      [275, true],
      [250, true],
      [360, false],
      [265, true],
    ]
  );
  assert.match(CHRISTMAS_TRACKS[0].name, /Last Christmas/);
  assert.match(CHRISTMAS_TRACKS[1].name, /Jingle Bells Pop/);
  assert.match(CHRISTMAS_TRACKS[2].name, /Silent Night Starlight/);
  assert.match(CHRISTMAS_TRACKS[3].name, /We Wish You Swing/);

  for (const track of CHRISTMAS_TRACKS) {
    assert.equal(track.melody.length % 8, 0);
    const bars = track.melody.length / 8;
    assert.equal(track.chords.length, bars);
    assert.equal(track.bass.length, bars);
  }
});

test('SoundEngine schedules bell melody, warm pad + bass every 8 steps, 5800Hz sleigh shaker every 2 steps, and switches tracks', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const store = new Map();
  const log = { instances: [], oscillators: [], filters: [], buffersStarted: 0, resumes: 0, suspends: 0 };
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };
  globalThis.AudioContext = createFakeAudioContextClass(log);
  t.after(() => {
    delete globalThis.localStorage;
    delete globalThis.AudioContext;
  });

  const engine = new SoundEngine();
  t.after(() => engine.dispose());

  const unlocked = await engine.unlock();
  assert.equal(unlocked, true);
  assert.equal(engine.isPlaying, true);
  assert.equal(engine.currentTrack.tempoMs, 275);
  assert.equal(engine.currentTrack.sleighBell, true);
  assert.match(engine.currentTrack.name, /Last Christmas/);

  // Step 0: melody (2 osc) + warm pad (3 triangle osc) + bass (2 osc) + sleigh shaker (1 noise)
  assert.equal(log.oscillators.length, 7);
  assert.equal(log.buffersStarted, 1);
  assert.ok(log.filters.some((f) => f.type === 'highpass' && f.frequency.value === 5800));

  // Step 1 (275ms): melody = 0 rest, odd step -> no shaker
  t.mock.timers.tick(275);
  assert.equal(log.buffersStarted, 1);

  // Step 2 (550ms): melody = 0 rest, even step -> sleigh shaker (+1 noise)
  t.mock.timers.tick(275);
  assert.equal(log.buffersStarted, 2);
  assert.equal(log.oscillators.length, 7);

  // Step 3 (825ms): melody note (2 osc), odd step -> no shaker
  t.mock.timers.tick(275);
  assert.equal(log.buffersStarted, 2);
  assert.equal(log.oscillators.length, 9);

  // Switch to Jingle Bells Pop (250ms, sleighBell: true)
  const track2 = await engine.nextTrack();
  assert.equal(track2.tempoMs, 250);
  assert.equal(track2.sleighBell, true);
  assert.equal(log.buffersStarted, 3);

  // Switch to Silent Night Starlight (360ms, sleighBell: false)
  const track3 = await engine.nextTrack();
  assert.equal(track3.tempoMs, 360);
  assert.equal(track3.sleighBell, false);
  const bufBeforeTrack3Step2 = log.buffersStarted;
  t.mock.timers.tick(720); // steps 1 & 2
  assert.equal(log.buffersStarted, bufBeforeTrack3Step2);

  // Switch to We Wish You Swing (265ms, sleighBell: true)
  const track4 = await engine.nextTrack();
  assert.equal(track4.tempoMs, 265);
  assert.equal(track4.sleighBell, true);
  assert.equal(log.buffersStarted, bufBeforeTrack3Step2 + 1);
});

test('SoundEngine defaults to enabled on load and unified toggle controls both music and all 5 SFX', async (t) => {
  const log = { instances: [], oscillators: [], filters: [], buffersStarted: 0, resumes: 0, suspends: 0 };
  globalThis.AudioContext = createFakeAudioContextClass(log);
  t.after(() => {
    delete globalThis.AudioContext;
  });

  const engine = new SoundEngine();
  t.after(() => engine.dispose());
  assert.equal(engine.enabled, true);

  await engine.unlock();
  assert.equal(engine.isPlaying, true);

  const countBeforeFirework = log.oscillators.length;
  engine.playSfx('firework');
  const fireworkOscs = log.oscillators.slice(countBeforeFirework);
  assert.equal(fireworkOscs.length, 7);
  assert.equal(fireworkOscs[0].type, 'sine');
  assert.equal(fireworkOscs[0].freqLog[0][1], 210);
  assert.equal(fireworkOscs[0].freqLog[1][1], 48);

  const countBeforeFlip = log.oscillators.length;
  engine.playSfx('flip');
  assert.equal(log.oscillators.length - countBeforeFlip, 4);

  const countBeforeExplode = log.oscillators.length;
  engine.playSfx('explode');
  assert.equal(log.oscillators.length - countBeforeExplode, 10);

  const countBeforeGather = log.oscillators.length;
  engine.playSfx('gather');
  assert.equal(log.oscillators.length - countBeforeGather, 8);

  const countBeforeTheme = log.oscillators.length;
  engine.playSfx('theme');
  assert.equal(log.oscillators.length - countBeforeTheme, 8);

  // Unified toggle off mutes BOTH background music and all SFX
  const afterMute = await engine.toggle();
  assert.equal(afterMute, false);
  assert.equal(engine.enabled, false);
  assert.equal(engine.isPlaying, false);

  const countMuted = log.oscillators.length;
  for (const type of ['flip', 'explode', 'gather', 'theme', 'firework']) {
    engine.playSfx(type);
  }
  engine.playSpark();
  assert.equal(log.oscillators.length, countMuted);

  // Unified toggle back on re-enables music and SFX
  const afterUnmute = await engine.toggle();
  assert.equal(afterUnmute, true);
  assert.equal(engine.enabled, true);
  assert.equal(engine.isPlaying, true);
  const countBeforeResumeFlip = log.oscillators.length;
  engine.playSfx('flip');
  assert.equal(log.oscillators.length - countBeforeResumeFlip, 4);

  // Page visibility suspend/resume
  await engine.setPageHidden(true);
  assert.equal(engine.isPlaying, false);
  assert.equal(log.suspends, 1);
  await engine.setPageHidden(false);
  assert.equal(engine.isPlaying, true);
});

test('SoundEngine no-ops gracefully when AudioContext is unavailable', async () => {
  const prevCtx = globalThis.AudioContext;
  const prevWebkit = globalThis.webkitAudioContext;
  delete globalThis.AudioContext;
  delete globalThis.webkitAudioContext;
  try {
    const engine = new SoundEngine();
    assert.equal(await engine.unlock(), false);
    engine.playSfx('firework');
    engine.playSpark();
    assert.equal(await engine.toggle(), false);
    engine.dispose();
  } finally {
    if (prevCtx) globalThis.AudioContext = prevCtx;
    if (prevWebkit) globalThis.webkitAudioContext = prevWebkit;
  }
});

test('PhotoFireworks emits launch once and burst once per photo with stereo pan', async (t) => {
  const frame = sampleFireworkImage(new Uint8ClampedArray([200, 150, 100, 255]), 1, 1);
  const events = [];
  const show = new PhotoFireworks(
    () => {},
    async () => frame,
    (done) => done(),
    (type, detail) => events.push({ type, ...detail })
  );
  t.after(() => show.dispose());

  show.start(['a']);
  await new Promise((r) => setImmediate(r));

  show.update(0.2, true, 1280, 720);
  show.update(0.2, true, 1280, 720);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'launch');

  show.update(0.4, true, 1280, 720);
  show.update(0.4, true, 1280, 720);
  assert.equal(events.length, 2);
  assert.equal(events[1].type, 'burst');
});

test('BlessingFinale emits launch, burst, and chime sound events in sync with fireworks', (t) => {
  t.mock.method(Math, 'random', () => 0.5);
  const noop = () => {};
  let frame;
  globalThis.requestAnimationFrame = (render) => { frame = render; return 1; };
  globalThis.cancelAnimationFrame = () => { frame = null; };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });

  const ctx = {
    createRadialGradient: () => ({ addColorStop: noop }),
    measureText: () => ({ width: 30 }),
    getImageData: () => ({ data: [] }),
    setTransform: noop, clearRect: noop, fillRect: noop, fillText: noop, strokeText: noop,
    beginPath: noop, moveTo: noop, lineTo: noop, stroke: noop, drawImage: noop,
  };
  const canvas = { getContext: () => ctx, setAttribute: noop };
  globalThis.window = { innerWidth: 1280, innerHeight: 720, matchMedia: () => ({ matches: false }) };
  globalThis.document = { createElement: () => canvas };

  const events = [];
  const finale = new BlessingFinale(
    canvas,
    () => ({ accent: '#ffd082', textColor: '#fff7e2' }),
    (type, detail) => events.push({ type, ...(detail || {}) })
  );
  finale.play({ fireworkText: '圣诞快乐' }, noop);

  for (let now = 0; frame && now <= 8000; now += 50) frame(now);

  assert.equal(events.filter((e) => e.type === 'launch').length, 7);
  assert.equal(events.filter((e) => e.type === 'burst').length, 7);
  assert.equal(events.filter((e) => e.type === 'chime').length, 1);
});

test('SoundEngine preloads real firework MP3 samples and plays stereo lift, burst, and delayed crackle', async (t) => {
  const fetched = [];
  const log = {
    instances: [],
    oscillators: [],
    filters: [],
    buffersStarted: 0,
    bufferStarts: [],
    panners: [],
    resumes: 0,
    suspends: 0,
  };
  const FakeAudio = createFakeAudioContextClass(log);
  FakeAudio.prototype.decodeAudioData = async function decode(arrayBuffer) {
    return { decodedFrom: new TextDecoder().decode(arrayBuffer) };
  };
  globalThis.AudioContext = FakeAudio;
  globalThis.fetch = async (url) => {
    fetched.push(url);
    return {
      ok: true,
      async arrayBuffer() {
        return new TextEncoder().encode(url).buffer;
      },
    };
  };
  t.after(() => {
    delete globalThis.AudioContext;
    delete globalThis.fetch;
  });

  const engine = new SoundEngine();
  t.after(() => engine.dispose());

  await engine.unlock();
  assert.equal(fetched.length, 0);
  await engine.preloadFireworkSamples();

  assert.equal(fetched.length, 9);
  assert.equal(engine.samples.lift.length, 3);
  assert.equal(engine.samples.burst.length, 2);
  assert.equal(engine.samples.burstSmall.length, 2);
  assert.equal(engine.samples.crackle.length, 1);
  assert.equal(engine.samples.crackleSmall.length, 1);

  const oscBefore = log.oscillators.length;
  const bufBefore = log.bufferStarts.length;

  assert.equal(engine.playFireworkEvent('launch', { pan: -0.5, big: true }) ?? true, true);
  assert.equal(log.oscillators.length, oscBefore);
  assert.equal(log.bufferStarts.length, bufBefore + 1);
  assert.match(log.bufferStarts.at(-1).buffer.decodedFrom, /lift[123]\.mp3$/);
  assert.equal(log.panners.at(-1).pan.value, -0.5);

  engine.playFireworkEvent('burst', { pan: 0.6, big: true });
  assert.equal(log.oscillators.length, oscBefore); // real samples skip synth fallback oscillator
  assert.equal(log.bufferStarts.length, bufBefore + 3); // burst + delayed crackle
  assert.match(log.bufferStarts.at(-2).buffer.decodedFrom, /burst[12]\.mp3$/);
  assert.match(log.bufferStarts.at(-1).buffer.decodedFrom, /crackle1\.mp3$/);
  assert.ok(log.bufferStarts.at(-1).when > log.bufferStarts.at(-2).when);
});

test('pending pre-gesture resume does not deadlock subsequent user-gesture toggle()', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const log = { instances: [], oscillators: [], filters: [], buffersStarted: 0, resumes: 0, suspends: 0 };
  const BaseCtx = createFakeAudioContextClass(log);

  // Simulate Chromium/Safari autoplay policy: first pre-gesture resume() stays pending forever
  globalThis.AudioContext = class BlockingAudioContext extends BaseCtx {
    resume() {
      log.resumes++;
      if (log.resumes === 1) {
        return new Promise(() => {});
      }
      this.state = 'running';
      return Promise.resolve();
    }
  };
  t.after(() => {
    delete globalThis.AudioContext;
  });

  const engine = new SoundEngine();
  t.after(() => engine.dispose());
  assert.equal(engine.enabled, true);
  assert.equal(engine.isPendingUnlock, true);
  assert.equal(engine.isPlaying, false);

  // Pre-gesture unlock hangs on the first resume() while context remains suspended
  engine.unlock();
  await Promise.resolve();
  assert.equal(log.resumes, 1);
  assert.equal(engine.ctx.state, 'suspended');
  assert.equal(engine.isPlaying, false);
  assert.equal(engine.isPendingUnlock, true);

  // User clicks #btn-sound -> toggle() calls unlock() again and must invoke resume(), not hang
  const playing = await engine.toggle();
  assert.equal(playing, true);
  assert.equal(log.resumes, 2);
  assert.equal(engine.ctx.state, 'running');
  assert.equal(engine.isPlaying, true);
  assert.equal(engine.isPendingUnlock, false);
  assert.ok(engine.musicTimer !== null);
  assert.ok(log.oscillators.length > 0);

  // Subsequent unlock() while already playing is a no-op without calling resume() again
  assert.equal(await engine.unlock(), true);
  assert.equal(log.resumes, 2);

  // Muting clears both isPlaying and isPendingUnlock
  assert.equal(await engine.toggle(), false);
  assert.equal(engine.enabled, false);
  assert.equal(engine.isPlaying, false);
  assert.equal(engine.isPendingUnlock, false);
});

test('start tap plays immediately and only sustained buffering retries at the same position', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const plays = [];
  globalThis.Audio = class extends EventTarget {
    currentTime = 0;
    readyState = 4;
    load() { this.currentTime = 0; }
    pause() { this.paused = true; }
    play() {
      this.paused = false;
      plays.push(this.currentTime);
      return Promise.resolve();
    }
  };
  const engine = new SoundEngine({ deferStart: true });
  t.after(() => { engine.dispose(); delete globalThis.Audio; });
  assert.deepEqual(plays, []);
  engine.markSceneReady({ fromGesture: true });
  assert.deepEqual(plays, [0]);
  await Promise.resolve();
  const audio = engine._trackAudio;
  audio.currentTime = 10;
  audio.readyState = 2;
  audio.dispatchEvent(new Event('stalled'));
  audio.currentTime = 11;
  t.mock.timers.tick(3000);
  assert.deepEqual(plays, [0]);
  audio.dispatchEvent(new Event('waiting'));
  t.mock.timers.tick(3000);
  assert.deepEqual(plays, [0, 11]);
  audio.currentTime = 15;
  audio.dispatchEvent(new Event('waiting'));
  await engine.setPageHidden(true);
  t.mock.timers.tick(3000);
  assert.deepEqual(plays, [0, 11]);
});

test('deferStart waits for markSceneReady() before playing music even if unlocked early', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const log = { instances: [], oscillators: [], filters: [], buffersStarted: 0, resumes: 0, suspends: 0 };
  globalThis.AudioContext = createFakeAudioContextClass(log);
  t.after(() => {
    delete globalThis.AudioContext;
  });

  const engine = new SoundEngine({ deferStart: true });
  t.after(() => engine.dispose());

  // Early user tap unlocks AudioContext during loading without starting music yet
  const playingEarly = await engine.unlock({ fromGesture: true });
  assert.equal(playingEarly, false);
  assert.equal(engine.ctx.state, 'running');
  assert.equal(engine.isPlaying, false);
  assert.equal(log.oscillators.length, 0);

  // First rendered particle frame triggers markSceneReady() and starts playback immediately
  engine.markSceneReady();
  assert.equal(engine.isPlaying, true);
  assert.ok(log.oscillators.length > 0);
});

test('iOS unlock configures playback audioSession, resumes interrupted state, and falls back to silent HTML Audio on older iOS', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const setMockNavigator = (value) => {
    Object.defineProperty(globalThis, 'navigator', {
      value,
      configurable: true,
      writable: true,
    });
  };
  t.after(() => {
    if (prevNavDesc) Object.defineProperty(globalThis, 'navigator', prevNavDesc);
    else delete globalThis.navigator;
    delete globalThis.AudioContext;
    delete globalThis.Audio;
  });

  // Part A: iOS 17+ with navigator.audioSession & interrupted Web Audio state
  const log = { instances: [], oscillators: [], filters: [], buffersStarted: 0, bufferStarts: [], resumes: 0, suspends: 0 };
  const BaseCtx = createFakeAudioContextClass(log);
  globalThis.AudioContext = class InterruptedIOSContext extends BaseCtx {
    constructor() {
      super();
      this.state = 'interrupted';
    }
  };
  const iosSession = { type: 'ambient' };
  setMockNavigator({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
    audioSession: iosSession,
  });

  const engineA = new SoundEngine();
  t.after(() => engineA.dispose());

  // Pre-gesture unlock on iOS skips creating a dead locked AudioContext
  assert.equal(await engineA.unlock({ fromGesture: false }), false);
  assert.equal(log.instances.length, 0);

  // First gesture configures playback session (bypasses silent switch), primes buffer, and resumes interrupted state
  assert.equal(await engineA.unlock({ fromGesture: true }), true);
  assert.equal(iosSession.type, 'playback');
  assert.equal(log.instances.length, 1);
  assert.equal(log.resumes, 1);
  assert.ok(log.buffersStarted >= 1);
  assert.equal(engineA.ctx.state, 'running');
  assert.equal(engineA.isPlaying, true);

  // Part B: Older iOS (< 17) without navigator.audioSession uses silent HTML5 Audio fallback
  const htmlPlays = [];
  globalThis.Audio = class FakeIOSHtmlAudio {
    constructor(src) {
      this.src = src;
      this.playsInline = false;
      this.loop = false;
      this.volume = 1;
      this.currentTime = 0;
      this.attrs = {};
    }
    setAttribute(k, v) {
      this.attrs[k] = v;
    }
    addEventListener() {}
    pause() {}
    play() {
      htmlPlays.push(this);
      return Promise.resolve();
    }
  };
  setMockNavigator({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
  });

  const engineB = new SoundEngine();
  t.after(() => engineB.dispose());

  assert.equal(await engineB.unlock({ fromGesture: true }), true);
  // MP3 track avoids spawning a second conflicting silent WAV <audio> element
  const mp3Play = htmlPlays.find(
    (el) => el.src === './audio/last-christmas-opt.mp3'
  );
  const silentWavDuringMp3 = htmlPlays.find((el) => /^data:audio\/wav;base64,/.test(el.src));
  assert.ok(mp3Play);
  assert.equal(mp3Play.playsInline, true);
  assert.equal(mp3Play.loop, true);
  assert.equal(silentWavDuringMp3, undefined);
  assert.equal(engineB.isPlaying, true);

  // Silent WAV priming still works when starting directly on a synth track on older iOS
  const engineC = new SoundEngine();
  engineC.currentTrackIdx = 1;
  t.after(() => engineC.dispose());
  await engineC.unlock({ fromGesture: true });
  const silentWavForSynth = htmlPlays.find((el) => /^data:audio\/wav;base64,/.test(el.src));
  assert.ok(silentWavForSynth);
  assert.equal(silentWavForSynth.playsInline, true);
});

test('SoundEngine streams default Last Christmas MP3, handles pause/resume/switch, and retries after NotAllowedError', async (t) => {
  const log = { instances: [], oscillators: [], filters: [], buffersStarted: 0, resumes: 0, suspends: 0 };
  globalThis.AudioContext = createFakeAudioContextClass(log);

  let rejectNextPlay = true;
  const created = [];
  globalThis.Audio = class FakeTrackAudio {
    constructor(src) {
      this.src = src;
      this.loop = false;
      this.preload = '';
      this.playsInline = false;
      this.muted = false;
      this.volume = 1;
      this.currentTime = 0;
      this.playCalls = 0;
      this.pauseCalls = 0;
      this.listeners = new Map();
      created.push(this);
    }
    setAttribute() {}
    addEventListener(type, fn) {
      this.listeners.set(type, fn);
    }
    play() {
      this.playCalls++;
      if (rejectNextPlay) {
        rejectNextPlay = false;
        const err = new Error('Blocked');
        err.name = 'NotAllowedError';
        return Promise.reject(err);
      }
      return Promise.resolve();
    }
    pause() {
      this.pauseCalls++;
    }
  };
  t.after(() => {
    delete globalThis.AudioContext;
    delete globalThis.Audio;
  });

  const engine = new SoundEngine();
  t.after(() => engine.dispose());

  // First autoplay attempt blocked -> stays pending unlock
  assert.equal(await engine.unlock({ fromGesture: false }), false);
  assert.equal(engine.isPlaying, false);
  assert.equal(engine.isPendingUnlock, true);
  assert.equal(created.length, 1);
  assert.equal(
    created[0].src,
    './audio/last-christmas-opt.mp3'
  );
  assert.equal(created[0].loop, true);
  assert.equal(created[0].playsInline, true);

  // User gesture succeeds and starts MP3
  assert.equal(await engine.unlock({ fromGesture: true }), true);
  assert.equal(engine.isPlaying, true);
  assert.equal(engine.isPendingUnlock, false);
  assert.equal(created[0].playCalls, 2);

  // Simulate playback progress; toggle off pauses without resetting currentTime
  created[0].currentTime = 42.5;
  assert.equal(await engine.toggle(), false);
  assert.equal(created[0].pauseCalls, 1);
  assert.equal(created[0].currentTime, 42.5);
  assert.equal(await engine.toggle(), true);
  assert.equal(created[0].currentTime, 42.5);

  // Page hidden pauses, page visible resumes
  await engine.setPageHidden(true);
  assert.equal(engine.isPlaying, false);
  assert.equal(created[0].pauseCalls, 2);
  await engine.setPageHidden(false);
  assert.equal(engine.isPlaying, true);
  assert.equal(created[0].currentTime, 42.5);

  // Switching to synth track pauses and resets MP3 currentTime
  const next = await engine.nextTrack();
  assert.match(next.name, /Jingle Bells Pop/);
  assert.equal(created[0].currentTime, 0);
  assert.ok(engine.musicTimer !== 0);
  assert.equal(engine.isPlaying, true);

  // Cycle back to Last Christmas MP3
  await engine.nextTrack();
  await engine.nextTrack();
  const back = await engine.nextTrack();
  assert.match(back.name, /Last Christmas/);
  assert.equal(engine.musicTimer, 0);
  assert.equal(engine.isPlaying, true);
  assert.ok(created[0].playCalls >= 5);
});

test('SoundEngine falls back from jsDelivr CDN to fastly mirror, local GitHub Pages MP3, and finally synth', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const log = { instances: [], oscillators: [], filters: [], buffersStarted: 0, resumes: 0, suspends: 0 };
  globalThis.AudioContext = createFakeAudioContextClass(log);

  const triedUrls = [];
  let createdCount = 0;
  globalThis.Audio = class FailingTrackAudio {
    constructor(src) {
      createdCount++;
      this.src = src;
      this.loop = false;
      this.preload = '';
      this.playsInline = false;
      this.volume = 1;
      this.currentTime = 0;
      this.readyState = 0;
      this.listeners = new Map();
    }
    setAttribute() {}
    addEventListener(type, fn) {
      this.listeners.set(type, fn);
    }
    load() {}
    play() {
      triedUrls.push(this.src);
      const err = new Error('Network error');
      err.name = 'NotSupportedError';
      return Promise.reject(err);
    }
    pause() {}
  };
  t.after(() => {
    delete globalThis.AudioContext;
    delete globalThis.Audio;
  });

  const engine = new SoundEngine();
  t.after(() => engine.dispose());

  await engine.unlock({ fromGesture: true });

  // Reuses the single unlocked <audio> element across all fallback URLs
  assert.equal(createdCount, 1);
  assert.deepEqual(triedUrls, [
    './audio/last-christmas-opt.mp3',
    'https://cdn.jsdelivr.net/gh/zwxll/galaxy-christmas-tree@main/public/audio/last-christmas-opt.mp3',
    'https://fastly.jsdelivr.net/gh/zwxll/galaxy-christmas-tree@main/public/audio/last-christmas-opt.mp3',
  ]);
  // After all 3 MP3 sources fail, automatically falls back to Web Audio synth
  assert.ok(engine.musicTimer !== 0);
  assert.equal(engine.isPlaying, true);
});

test('fireworks do not duck background music and use a lower SFX mix', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const log = { instances: [], oscillators: [], filters: [], buffersStarted: 0, resumes: 0, suspends: 0 };
  globalThis.AudioContext = createFakeAudioContextClass(log);

  const created = [];
  globalThis.Audio = class FakeTrackAudio {
    constructor(src) {
      this.src = src;
      this.loop = false;
      this.preload = '';
      this.playsInline = false;
      this.muted = false;
      this.volume = 1;
      this.currentTime = 0;
      this.listeners = new Map();
      created.push(this);
    }
    setAttribute() {}
    addEventListener(type, fn) {
      this.listeners.set(type, fn);
    }
    load() {}
    play() {
      return Promise.resolve();
    }
    pause() {}
  };
  t.after(() => {
    delete globalThis.AudioContext;
    delete globalThis.Audio;
  });

  const engine = new SoundEngine();
  t.after(() => engine.dispose());
  await engine.unlock({ fromGesture: true });

  // Normal level before fireworks
  assert.equal(created[0].volume, 0.90);
  assert.equal(engine.musicGain.gain.value, 0.96);
  assert.equal(engine.sfxGain.gain.value, 0.72);

  // Fireworks show leaves the music at its regular level.
  engine.setFireworksActive(true);
  assert.equal(created[0].volume, 0.90);
  assert.equal(engine.musicGain.gain.value, 0.96);

  // Fireworks show ends without a volume jump or timer-driven music change.
  engine.setFireworksActive(false);
  assert.equal(created[0].volume, 0.90);
  assert.equal(engine.musicGain.gain.value, 0.96);
});

test('WeChat markSceneReady invokes WeixinJSBridge and retries paused audio on tap', async (t) => {
  const log = { instances: [], oscillators: [], filters: [], buffersStarted: 0, resumes: 0, suspends: 0 };
  globalThis.AudioContext = createFakeAudioContextClass(log);

  let bridgeCalls = 0;
  let allowPlay = false;
  const created = [];
  globalThis.Audio = class FakeWeChatAudio {
    constructor(src) {
      this.src = src;
      this.loop = false;
      this.preload = '';
      this.playsInline = false;
      this.muted = false;
      this.volume = 1;
      this.currentTime = 0;
      this.paused = true;
      this.playCalls = 0;
      this.listeners = new Map();
      created.push(this);
    }
    setAttribute() {}
    addEventListener(type, fn) {
      this.listeners.set(type, fn);
    }
    load() {}
    play() {
      this.playCalls++;
      if (!allowPlay) {
        // Simulates WeChat silently keeping audio paused without throwing
        this.paused = true;
        return Promise.resolve();
      }
      this.paused = false;
      return Promise.resolve();
    }
    pause() {
      this.paused = true;
    }
  };
  globalThis.WeixinJSBridge = {
    invoke(name, _args, cb) {
      if (name === 'getNetworkType') {
        bridgeCalls++;
        setTimeout(() => {
          allowPlay = true;
          cb?.();
        }, 5);
      }
    },
  };
  t.after(() => {
    delete globalThis.AudioContext;
    delete globalThis.Audio;
    delete globalThis.WeixinJSBridge;
  });

  const engine = new SoundEngine({ deferStart: true });
  t.after(() => engine.dispose());

  engine.markSceneReady();
  // Before WeixinJSBridge callback resolves, silently paused audio must NOT report isPlaying = true
  assert.equal(engine.isPlaying, false);
  assert.equal(engine.isPendingUnlock, true);
  assert.equal(bridgeCalls, 1);

  await new Promise((r) => setTimeout(r, 25));
  assert.equal(engine.isPlaying, true);
  assert.equal(created[0].paused, false);
  assert.ok(engine.ctx);
  assert.equal(engine.ctx.state, 'running');
});

test('Android WeChat back-to-back tap events do not abort an in-flight audio.play()', async (t) => {
  const log = { instances: [], oscillators: [], filters: [], buffersStarted: 0, resumes: 0, suspends: 0 };
  globalThis.AudioContext = createFakeAudioContextClass(log);

  let resolvePlay;
  const created = [];
  globalThis.Audio = class SlowAndroidWeChatAudio {
    constructor(src) {
      this.src = src;
      this.loop = false;
      this.preload = '';
      this.playsInline = false;
      this.muted = false;
      this.volume = 1;
      this.currentTime = 0;
      this.paused = true;
      this.playCalls = 0;
      this.pauseCalls = 0;
      this.listeners = new Map();
      created.push(this);
    }
    setAttribute() {}
    addEventListener(type, fn) {
      this.listeners.set(type, fn);
    }
    load() {}
    play() {
      this.playCalls++;
      return new Promise((resolve) => {
        resolvePlay = () => {
          this.paused = false;
          resolve();
        };
      });
    }
    pause() {
      this.pauseCalls++;
      this.paused = true;
    }
  };
  t.after(() => {
    delete globalThis.AudioContext;
    delete globalThis.Audio;
  });

  const engine = new SoundEngine();
  t.after(() => engine.dispose());

  // Simulate touchend immediately followed by click while play() is still buffering
  const firstTap = engine.unlock({ fromGesture: true });
  const secondTap = engine.unlock({ fromGesture: true });

  assert.equal(created[0].playCalls, 1);
  assert.equal(created[0].pauseCalls, 0);

  resolvePlay();
  const [r1, r2] = await Promise.all([firstTap, secondTap]);
  assert.equal(r1, true);
  assert.equal(r2, true);
  assert.equal(created[0].pauseCalls, 0);
  assert.equal(created[0].paused, false);
  assert.equal(engine.isPlaying, true);
});

test('deferStart silent priming ignores early playing event and stays silent until markSceneReady()', async (t) => {
  const log = { instances: [], oscillators: [], filters: [], buffersStarted: 0, resumes: 0, suspends: 0 };
  globalThis.AudioContext = createFakeAudioContextClass(log);

  const created = [];
  const pauseSnapshots = [];
  const playingSnapshots = [];
  globalThis.Audio = class RealOrderAudio {
    constructor(src) {
      this.src = src;
      this.loop = false;
      this.preload = '';
      this.playsInline = false;
      this.muted = false;
      this.volume = 1;
      this.currentTime = 0;
      this.paused = true;
      this.playCalls = 0;
      this.pauseCalls = 0;
      this.listeners = new Map();
      created.push(this);
    }
    setAttribute() {}
    addEventListener(type, fn) {
      this.listeners.set(type, fn);
    }
    load() {}
    play() {
      this.playCalls++;
      this.paused = false;
      playingSnapshots.push({ muted: this.muted, volume: this.volume });
      // Browsers fire 'playing' before play() promise resolves
      this.listeners.get('playing')?.();
      return Promise.resolve();
    }
    pause() {
      this.pauseCalls++;
      pauseSnapshots.push({ muted: this.muted, volume: this.volume });
      this.paused = true;
    }
  };
  t.after(() => {
    delete globalThis.AudioContext;
    delete globalThis.Audio;
  });

  const engine = new SoundEngine({ deferStart: true });
  t.after(() => engine.dispose());

  const playingEarly = await engine.unlock({ fromGesture: true });
  await Promise.resolve();
  assert.equal(playingEarly, false);
  assert.equal(engine.isPlaying, false);
  assert.equal(created[0].paused, true);
  assert.equal(created[0].currentTime, 0);
  assert.equal(created[0].muted, false);
  assert.equal(created[0].volume, 0.90);
  // First play() was strictly muted and volume 0, and pause() ran before unmuting
  assert.deepEqual(playingSnapshots[0], { muted: true, volume: 0 });
  assert.deepEqual(pauseSnapshots[0], { muted: true, volume: 0 });

  engine.markSceneReady();
  await Promise.resolve();
  assert.equal(engine.isPlaying, true);
  assert.equal(created[0].paused, false);
  assert.equal(created[0].muted, false);
  assert.equal(created[0].volume, 0.90);
});
