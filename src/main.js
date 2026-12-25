import './style.css';
import { Experience } from './scene/Experience.js';
import { HandController } from './interaction/HandController.js';
import { Controls } from './ui/Controls.js';
import { setupMobileLandscape } from './ui/MobileLandscape.js';
import { SoundEngine } from './audio/SoundEngine.js';
import { PhotoStore } from './storage/PhotoStore.js';
import { readTreeShare, treeShareUrl } from './storage/TreeShare.js';

const canvas = document.getElementById('scene');
const errorOverlay = document.getElementById('webgl-error');
const errorTitle = document.getElementById('webgl-error-title');
const errorText = document.getElementById('webgl-error-text');
const sharedId = new URL(location.href).searchParams.get('s');
let sharedTree;

function showFatalError(msg) {
  document.getElementById('start-screen')?.remove();
  errorText.textContent = msg;
  errorOverlay.classList.remove('hidden');
  if (sharedId === null) return;

  const fallback = document.getElementById('share-fallback');
  fallback.classList.remove('hidden');
  const makeTree = document.createElement('a');
  makeTree.href = treeShareUrl();
  makeTree.className = 'tool-btn';
  makeTree.textContent = '制作我的圣诞树';
  errorTitle.textContent = sharedTree?.greeting || '无法打开圣诞树分享';
  fallback.replaceChildren();
  if (sharedTree) {
    const blessing = document.createElement('p');
    blessing.textContent = [sharedTree.blessing?.to, ...(sharedTree.blessing?.lines || [])].filter(Boolean).join('\n');
    const grid = document.createElement('div');
    grid.className = 'photo-grid';
    for (const photo of sharedTree.photos) {
      const original = document.createElement('a');
      original.className = 'photo-thumb-card';
      original.href = photo.url;
      const img = document.createElement('img');
      img.src = photo.url;
      img.alt = '查看分享照片';
      img.loading = 'lazy';
      original.append(img);
      grid.append(original);
    }
    fallback.append(blessing, grid);
  }
  fallback.append(makeTree);
}

async function start() {
  const sound = new SoundEngine({ deferStart: true });
  const tryUnlockAudio = (e) => {
    if (!sound.readyToPlay) return;
    if (e.target?.closest?.('#btn-sound, #btn-music-next')) return;
    sound.unlock({ fromGesture: true });
  };
  for (const evt of ['touchend', 'click', 'keydown']) {
    window.addEventListener(evt, tryUnlockAudio, { capture: true, passive: true });
  }
  const unlockInWeChat = () => {
    if (!sound.readyToPlay) return;
    if (typeof window.WeixinJSBridge?.invoke === 'function') {
      window.WeixinJSBridge.invoke('getNetworkType', {}, () => sound.unlock({ fromGesture: true }));
    } else {
      sound.unlock({ fromGesture: true });
    }
  };
  if (typeof window.WeixinJSBridge?.invoke !== 'function') {
    document.addEventListener('WeixinJSBridgeReady', unlockInWeChat, { once: true });
  }
  document.addEventListener('visibilitychange', () => sound.setPageHidden(document.hidden));

  if (sharedId !== null) {
    errorTitle.textContent = '正在打开圣诞树分享';
    errorText.textContent = '正在读取照片和祝福…';
    errorOverlay.classList.remove('hidden');
    sharedTree = await readTreeShare(sharedId);
    errorOverlay.classList.add('hidden');
  }
  let controls = null;
  let landscape;
  const syncPlayback = () => landscape?.setPlaying(
    !experience.introCompleted || Boolean(controls?.openingPlaying) || experience.photoFireworks.playing
  );

  const photoStore = sharedTree ? null : new PhotoStore();
  const startScreen = document.createElement('button');
  startScreen.id = 'start-screen';
  startScreen.disabled = true;
  document.body.append(startScreen);
  const playOpening = () => {
    controls.playIntroPoetry();
    syncPlayback();
    handController.schedulePreload();
  };
  startScreen.addEventListener('click', () => {
    startScreen.remove();
    sound.markSceneReady({ fromGesture: true });
    playOpening();
    setTimeout(() => {
      if (sound.isPendingUnlock) controls.showAutoplayHint();
    }, 450);
  }, { once: true });

  const experience = new Experience(canvas, {
    onStatus: (info) => controls?.updateStatus(info),
    onError: (msg) => showFatalError(msg),
    onSpark: () => sound.playSpark((experience._ndc?.x || 0) * 0.65),
    onFireworkSound: (type, detail) => sound.playFireworkEvent(type, detail),
    onIntroStart: () => {
      document.body.classList.add('intro-pending');
      controls?.cancelIntroPoetry();
      syncPlayback();
    },
    onIntroReveal: () => document.body.classList.remove('intro-pending'),
    onIntroComplete: () => {
      if (!startScreen.isConnected) return playOpening();
      startScreen.textContent = '轻点屏幕开始';
      startScreen.disabled = false;
      startScreen.focus({ preventScroll: true });
    },
    onFocusChange: (photoId) => {
      controls?.syncModeUI();
      if (photoId) sound.playSfx('flip');
    },
    onReticleUpdate: (st) => controls?.updateReticle(st),
    onCanvasTap: () => landscape?.toggleControls(),
    onPhotoFireworksChange: (playing, failed) => {
      controls?.syncPhotoFireworksUI(playing, failed);
      syncPlayback();
    },
    playFireworksWithoutPhotos: (complete) => controls.playFireworksWithoutPhotos(complete),
  });

  const handController = new HandController({
    video: document.getElementById('webcam-video'),
    previewCanvas: document.getElementById('webcam-canvas'),
    onStateChange: (st) => controls?.handleCamState(st),
    onGestureLabel: (text, active) => controls?.handleGestureLabel(text, active),
    onFireworksGesture: () => controls?.startFireworks(),
    onModeCommand: (mode) => {
      if (experience.photoFireworks.playing) return;
      if (mode === 'SCATTER' && experience.mode === 'FOCUS') return;
      if (experience.mode !== mode) {
        experience.setMode(mode);
        controls?.syncModeUI();
        sound.playSfx(mode === 'SCATTER' ? 'explode' : 'gather');
      }
    },
    hasPhotos: () =>
      experience.photoWall.hasVisiblePhotos() &&
      (experience.mode === 'SCATTER' || experience.mode === 'FOCUS'),
    onPinchGrab: (ndcX, ndcY) => {
      experience.grabNearestPhoto(ndcX, ndcY, true);
    },
    onPinchRelease: () => experience.releasePinchedPhoto(),
    onPinchSpark: (ndcX, ndcY) => {
      experience.triggerSparkAtNDC(ndcX, ndcY);
    },
    onFrame: (handState, dt) => {
      experience.applyHandInput(handState, dt);
    },
  });

  controls = new Controls({
    experience,
    handController,
    photoStore,
    sharedTree,
    sound,
    onOpeningPlaybackChange: syncPlayback,
  });

  landscape = setupMobileLandscape(
    document.getElementById('btn-landscape'),
    document.getElementById('btn-toolbar-landscape'),
    experience.mobile,
    () => controls.setToolbarHidden(true)
  );
  syncPlayback();
  controls.updateStatus({
    count: experience.treeParticles.particleCount,
    mode: experience.mode,
    theme: experience.targetTheme.name,
  });
}

start().catch((err) => {
  console.error(err);
  showFatalError(err?.message || '初始化 WebGL 渲染环境失败，请检查浏览器硬件加速设置。');
});
