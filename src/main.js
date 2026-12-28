import { LandmarkTracker } from './modules/landmarkTracker.js';
import { BodyTracker } from './modules/bodyTracker.js';
import { PersonTracker } from './modules/tracking/personTracker.js';
import { VrmRenderer as FaceRenderer } from './modules/vrmRenderer.js';
import { detectGPU, populateGPUInfo, updateActiveInferenceDelegate } from './modules/gpuDetect.js';
import { assetManager } from './modules/core/assetManager.js';
import { profiler } from './modules/core/profiler.js';
import { inferenceScheduler } from './modules/core/inferenceScheduler.js';
import { WorkerManager } from './modules/core/workerManager.js';
import AVATAR_MODELS from './modules/avatarModels.js';

// ────────────────────────────────────────────────
// DOM REFS
// ────────────────────────────────────────────────
const video = document.getElementById('webcam');
const overlay = document.getElementById('overlay');
const ctx = overlay.getContext('2d');
const startBtn = document.getElementById('startBtn');
const stopBtn = document.getElementById('stopBtn');
const statusLine = document.getElementById('statusLine');
const renderStatus = document.getElementById('renderStatus');
const fpsPill = document.getElementById('fpsPill');
const facePill = document.getElementById('facePill');
const mInfer = document.getElementById('mInfer');
const mRenderFps = document.getElementById('mRenderFps');
const mPose = document.getElementById('mPose');
const mBody = document.getElementById('mBody');
const blendList = document.getElementById('blendList');
const smoothRange = document.getElementById('smoothRange');
const poseToggle = document.getElementById('poseToggle');
const trackingModeSelect = document.getElementById('trackingModeSelect');
const maxPeopleSelect = document.getElementById('maxPeopleSelect');
const targetFpsSelect = document.getElementById('targetFpsSelect');
const perfModeSelect = document.getElementById('perfModeSelect');
const mTier = document.getElementById('mTier');
const mTiming = document.getElementById('mTiming');
const loadingOverlay = document.getElementById('loadingOverlay');
const renderCanvas = document.getElementById('renderCanvas');
const activeModelPill = document.getElementById('activeModelPill');
const avatarGrid = document.getElementById('avatarGrid');

// Status Strip DOM refs
const stripRenderFps = document.getElementById('stripRenderFps');
const stripFrameTime = document.getElementById('stripFrameTime');
const stripInference = document.getElementById('stripInference');
const stripInferenceFps = document.getElementById('stripInferenceFps');
const stripTracking = document.getElementById('stripTracking');
const stripAvatar = document.getElementById('stripAvatar');
const stripSkipped = document.getElementById('stripSkipped');
const stripTracks = document.getElementById('stripTracks');
const stripDelegate = document.getElementById('stripDelegate');
const toggleDiagBtn = document.getElementById('toggleDiagBtn');
const closeDiagBtn = document.getElementById('closeDiagBtn');
const diagnosticsDrawer = document.getElementById('diagnosticsDrawer');

// Diagnostics Drawer DOM refs
const dFaceConf = document.getElementById('dFaceConf');
const dPoseConf = document.getElementById('dPoseConf');
const dHandConf = document.getElementById('dHandConf');
const dHandState = document.getElementById('dHandState');
const dFaceLms = document.getElementById('dFaceLms');
const dPoseLms = document.getElementById('dPoseLms');
const dHandsCnt = document.getElementById('dHandsCnt');
const dJitter = document.getElementById('dJitter');
const dLostFrames = document.getElementById('dLostFrames');
const dReacquisitions = document.getElementById('dReacquisitions');
const dTrackSwitches = document.getElementById('dTrackSwitches');
const dAvatarSwitches = document.getElementById('dAvatarSwitches');
const dFaceInfer = document.getElementById('dFaceInfer');
const dPoseInfer = document.getElementById('dPoseInfer');
const dHandInfer = document.getElementById('dHandInfer');
const dTotalInfer = document.getElementById('dTotalInfer');
const dWorkerCompute = document.getElementById('dWorkerCompute');
const dRoundTrip = document.getElementById('dRoundTrip');
const dBitmapCreation = document.getElementById('dBitmapCreation');
const dIpcOverhead = document.getElementById('dIpcOverhead');
const dInferenceFps = document.getElementById('dInferenceFps');
const dThrottleTier = document.getElementById('dThrottleTier');
const dSkippedPerSec = document.getElementById('dSkippedPerSec');
const dSkippedInference = document.getElementById('dSkippedInference');
const dActiveTracks = document.getElementById('dActiveTracks');
const dTrackFrame = document.getElementById('dTrackFrame');
const dAvatarUpdate = document.getElementById('dAvatarUpdate');
const dRenderPass = document.getElementById('dRenderPass');

if (toggleDiagBtn && diagnosticsDrawer) {
  toggleDiagBtn.addEventListener('click', () => {
    const isHidden = diagnosticsDrawer.style.display === 'none';
    diagnosticsDrawer.style.display = isHidden ? 'block' : 'none';
  });
}
if (closeDiagBtn && diagnosticsDrawer) {
  closeDiagBtn.addEventListener('click', () => {
    diagnosticsDrawer.style.display = 'none';
  });
}

function setStatus(msg, isError = false) {
  statusLine.textContent = msg;
  statusLine.classList.toggle('error', isError);
}

// ────────────────────────────────────────────────
// GPU DETECTION
// ────────────────────────────────────────────────
const gpuInfo = detectGPU();
populateGPUInfo(gpuInfo);
console.log('[Morphee AI] GPU:', gpuInfo.renderer, '| Delegate:', gpuInfo.delegate, '| CUDA:', gpuInfo.isCudaCapable);

// ────────────────────────────────────────────────
// SIDEBAR NAVIGATION
// ────────────────────────────────────────────────
document.querySelectorAll('.nav-item').forEach(item => {
  item.addEventListener('click', (e) => {
    e.preventDefault();
    const viewId = item.dataset.view;

    // Update active nav
    document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
    item.classList.add('active');

    // Show correct view
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    const target = document.getElementById(`view-${viewId}`);
    if (target) target.classList.add('active');

    // Toggle sidebar tracking visibility via body class
    document.body.classList.toggle('live-active', viewId === 'live');
  });
});

// Set initial live-active state (Live Capture is default active view)
document.body.classList.add('live-active');

import { avatarRegistry } from './modules/library/avatarRegistry.js';
import { avatarCache } from './modules/library/avatarCache.js';
import { avatarPreviewGenerator } from './modules/library/avatarPreviewGenerator.js';
import { avatarAssignmentManager } from './modules/tracking/avatarAssignmentManager.js';
import { performanceManager } from './modules/performance/performanceManager.js';
import { settingsManager } from './modules/core/settingsManager.js';
import { renderScheduler } from './modules/core/renderScheduler.js';
import { MultiPersonHUD, TRACK_COLORS, getTrackColor } from './modules/ui/multiPersonHud.js';
import { ExpressionSlidersController } from './modules/ui/expressionSliders.js';
import { CameraNavigator } from './modules/ui/cameraNavigator.js';
import { cameraState } from './modules/ui/cameraState.js';

// ────────────────────────────────────────────────
// 3D RENDERER & HUD
// ────────────────────────────────────────────────
const faceRenderer = new FaceRenderer(renderCanvas);
faceRenderer.onRenderFps = (fps) => { mRenderFps.textContent = fps.toFixed(0); };
faceRenderer.resize();
faceRenderer.startRenderLoop();

const multiPersonHud = new MultiPersonHUD();

// Non-invasive manual expression sliders (collapsed by default)
const expressionSliders = new ExpressionSlidersController({
  gridEl: document.getElementById('expressionSlidersGrid'),
  drawerEl: document.getElementById('expressionDrawer'),
  toggleBtn: document.getElementById('toggleExprBtn'),
  closeBtn: document.getElementById('closeExprBtn'),
  resetBtn: document.getElementById('resetExprSlidersBtn'),
  overrideToggle: document.getElementById('exprOverrideToggle'),
  getAvatar: () => faceRenderer.stageManager.primaryAvatar
});

// Track selection state (bidirectionally shared with HUD, Stage Labels, and Camera PiP)
let selectedTrackId = null;
multiPersonHud.setOnTrackSelect((trackId) => {
  selectedTrackId = (selectedTrackId === trackId) ? null : trackId;
});

// Floating 3D Avatar Stage Labels
const avatarStageLabelsContainer = document.getElementById('avatarStageLabelsContainer');
const _stageLabelPool = new Map();

function updateAvatarStageLabels(trackedPersons, trackingMode) {
  if (!avatarStageLabelsContainer) return;
  const activeIds = new Set();

  for (const person of (trackedPersons || [])) {
    if (person.state === 'TERMINATED') continue;
    if (trackingMode === 'single' && person !== trackedPersons[0]) continue;

    const screenPos = faceRenderer.stageManager.getAvatarScreenPosition(person.trackId);
    if (!screenPos || !screenPos.visible) continue;

    activeIds.add(person.trackId);
    let record = _stageLabelPool.get(person.trackId);
    if (!record) {
      const labelEl = document.createElement('div');
      labelEl.className = 'avatar-stage-label';

      const header = document.createElement('div');
      header.className = 'avatar-stage-label-header';

      const badge = document.createElement('span');
      badge.className = 'stage-label-badge';

      const name = document.createElement('span');
      name.className = 'stage-label-name';

      header.appendChild(badge);
      header.appendChild(name);
      labelEl.appendChild(header);

      const sub = document.createElement('div');
      sub.className = 'stage-label-sub';

      const state = document.createElement('span');
      state.className = 'stage-label-state';
      sub.appendChild(state);
      labelEl.appendChild(sub);

      labelEl.addEventListener('click', (e) => {
        e.stopPropagation();
        selectedTrackId = (selectedTrackId === person.trackId) ? null : person.trackId;
      });

      avatarStageLabelsContainer.appendChild(labelEl);
      record = {
        el: labelEl,
        badge,
        name,
        state,
        lastX: -9999,
        lastY: -9999,
        lastSelected: null,
        lastName: null,
        lastState: null,
        lastColor: null
      };
      _stageLabelPool.set(person.trackId, record);
    }

    const { el: labelEl, badge, name, state: stateEl } = record;
    const color = getTrackColor(person.trackId);

    if (record.lastColor !== color) {
      record.lastColor = color;
      labelEl.style.setProperty('--track-color', color);
      labelEl.style.setProperty('--track-glow', color + '55');
      badge.textContent = `#${person.trackId}`;
      badge.style.background = color;
    }

    const posX = Math.round(screenPos.x);
    const posY = Math.round(screenPos.y);
    if (Math.abs(posX - record.lastX) >= 1 || Math.abs(posY - record.lastY) >= 1) {
      record.lastX = posX;
      record.lastY = posY;
      labelEl.style.left = `${posX}px`;
      labelEl.style.top = `${posY}px`;
    }

    const isSelected = (person.trackId === selectedTrackId);
    if (record.lastSelected !== isSelected) {
      record.lastSelected = isSelected;
      labelEl.classList.toggle('selected', isSelected);
    }

    const avatarId = avatarAssignmentManager.getAvatarIdForTrack(person.trackId);
    const assignmentState = avatarAssignmentManager.getAssignmentStateForTrack(person.trackId);
    const avText = (assignmentState === 'WAITING_FOR_UNIQUE_AVATAR' || !avatarId)
      ? 'Waiting'
      : (avatarRegistry.get(avatarId)?.name || avatarId);

    if (record.lastName !== avText) {
      record.lastName = avText;
      name.textContent = avText;
    }

    if (record.lastState !== person.state) {
      record.lastState = person.state;
      stateEl.textContent = person.state;
      stateEl.className = `stage-label-state status-${person.state.toLowerCase()}`;
    }
  }

  for (const [trackId, record] of _stageLabelPool.entries()) {
    if (!activeIds.has(trackId)) {
      const el = record.el || record;
      if (el && el.parentNode) el.parentNode.removeChild(el);
      _stageLabelPool.delete(trackId);
    }
  }
}

if (renderCanvas) {
  renderCanvas.addEventListener('click', () => {
    selectedTrackId = null;
  });
}

// ────────────────────────────────────────────────
// CAMERA NAVIGATOR
// ────────────────────────────────────────────────
const cameraNavContainer = document.getElementById('cameraNavigator');
const cameraNavigator = new CameraNavigator(cameraNavContainer, faceRenderer.stageManager);
faceRenderer.stageManager.setCameraState(cameraState);

// Diagnostic references for testing
if (typeof window !== 'undefined') {
  window.__morpheeRenderer = faceRenderer;
  window.__morpheeRegistry = avatarRegistry;
  window.__morpheeCache = avatarCache;
  window.__morpheePreviewGenerator = avatarPreviewGenerator;
  window.__morpheeAssignment = avatarAssignmentManager;
  window.__morpheePerformance = performanceManager;
  window.__morpheeSettings = settingsManager;
  window.__morpheeScheduler = renderScheduler;
  window.__morpheeInferenceScheduler = inferenceScheduler;
  window.__multiPersonHud = multiPersonHud;
  window.__morpheeCameraNav = cameraNavigator;
  window.__morpheeCameraState = cameraState;
}

// ────────────────────────────────────────────────
// FEATURE FLAGS
// ────────────────────────────────────────────────
// Set to 1 for single-person only, 2 to support up to 2 people, or 8 for full capacity.
const MAX_SUPPORTED_PEOPLE = 2;
// Set to true to re-enable all female avatar definitions in the gallery.
const FEMALE_AVATARS_ENABLED = false;
// Female avatars kept enabled while FEMALE_AVATARS_ENABLED is false (never set as default).
const ENABLED_FEMALE_AVATAR_IDS = new Set(['avatar_shibu', 'avatar_victoria']);

const getEffectiveTrackingMode = () => (MAX_SUPPORTED_PEOPLE <= 1 ? 'single' : settingsManager.get('trackingMode'));
const getEffectiveMaxPeople = () => {
  const configured = parseInt(settingsManager.get('maxPeople'), 10) || MAX_SUPPORTED_PEOPLE;
  return Math.max(1, Math.min(MAX_SUPPORTED_PEOPLE, configured));
};

// ────────────────────────────────────────────────
// SETTINGS INITIALIZATION & SUBSCRIPTIONS
// ────────────────────────────────────────────────
// 1. Establish two-way binding between UI elements and settingsManager
settingsManager.bindUI(document);

// Enforce MAX_SUPPORTED_PEOPLE cap without overwriting saved localStorage preferences
if (MAX_SUPPORTED_PEOPLE <= 1) {
  settingsManager.set('trackingMode', 'single', { skipPersist: true });
  settingsManager.set('maxPeople', 1, { skipPersist: true });
  document.querySelectorAll('[data-setting="trackingMode"], [data-setting="maxPeople"], #trackingModeSelect, #maxPeopleSelect').forEach((el) => {
    el.disabled = true;
    el.title = 'Multi-person tracking is currently disabled';
  });
} else {
  const clampedMax = getEffectiveMaxPeople();
  if (settingsManager.get('maxPeople') !== clampedMax) {
    settingsManager.set('maxPeople', clampedMax, { skipPersist: true });
  }
  document.querySelectorAll('[data-setting="maxPeople"], #maxPeopleSelect').forEach((selectEl) => {
    selectEl.disabled = false;
    selectEl.title = `Supports up to ${MAX_SUPPORTED_PEOPLE} people`;
    if (selectEl.options) {
      for (const opt of selectEl.options) {
        const overCap = parseInt(opt.value, 10) > MAX_SUPPORTED_PEOPLE;
        opt.disabled = overCap;
        opt.title = overCap ? `Currently capped at ${MAX_SUPPORTED_PEOPLE} people` : '';
      }
    }
  });
  document.querySelectorAll('[data-setting="trackingMode"], #trackingModeSelect').forEach((selectEl) => {
    selectEl.disabled = false;
    selectEl.title = '';
  });
}
if (multiPersonHud) {
  multiPersonHud.update([], avatarAssignmentManager, {
    trackingMode: getEffectiveTrackingMode(),
    maxPeople: getEffectiveMaxPeople(),
    bodyTracking: settingsManager.get('bodyTracking'),
    handTracking: settingsManager.get('handTracking'),
    telemetry: performanceManager.getTelemetry()
  });
}

// Remove female avatars at runtime when disabled (keeps VRM files & registry defaults intact),
// except any explicitly allowlisted IDs in ENABLED_FEMALE_AVATAR_IDS.
if (!FEMALE_AVATARS_ENABLED) {
  let keptFemaleCount = 0;
  for (const def of avatarRegistry.getAll()) {
    const pres = String(def.presentation || def.gender || '').toLowerCase();
    if (pres === 'female') {
      if (ENABLED_FEMALE_AVATAR_IDS.has(def.id)) {
        keptFemaleCount++;
      } else {
        avatarRegistry.unregister(def.id);
      }
    }
  }
  document.querySelectorAll('.filter-btn[data-filter="female"]').forEach((btn) => {
    btn.style.display = keptFemaleCount > 0 ? '' : 'none';
  });
  const firstMaleId = avatarRegistry.getAll().find(
    (def) => String(def.presentation || def.gender || '').toLowerCase() === 'male'
  )?.id || 'avatar_c';
  avatarCache.defaultAvatarId = firstMaleId;
}

// 2. Synchronize PerformanceManager, RenderScheduler & InferenceScheduler with initial settings
const initialTargetFps = settingsManager.get('targetFps');
const initialProfile = settingsManager.get('performanceProfile');
performanceManager.setTargetFps(initialTargetFps);
renderScheduler.setTargetFps(initialTargetFps);
inferenceScheduler.setTargetFps(initialTargetFps);
faceRenderer.setScheduler(renderScheduler);

performanceManager.setInferenceScheduler(inferenceScheduler);
performanceManager.setMode(initialProfile);
inferenceScheduler.setPerformanceProfile(initialProfile);
performanceManager.setUserPixelRatio(settingsManager.get('pixelRatio'));
faceRenderer.setPixelRatio(performanceManager.getEffectivePixelRatio());
faceRenderer.setAntialiasing(settingsManager.get('antiAliasing'));

// 3. Subscribe subsystems to authoritative settings changes
settingsManager.on('targetFps', (val) => {
  performanceManager.setTargetFps(val);
  renderScheduler.setTargetFps(val);
  inferenceScheduler.setTargetFps(val);
});

settingsManager.on('performanceProfile', (val) => {
  performanceManager.setMode(val);
  inferenceScheduler.setPerformanceProfile(val);
});

settingsManager.on('pixelRatio', (val) => {
  performanceManager.setUserPixelRatio(val);
  faceRenderer.setPixelRatio(performanceManager.getEffectivePixelRatio());
});

settingsManager.on('antiAliasing', (val) => {
  faceRenderer.setAntialiasing(val);
});

settingsManager.on('defaultAvatarId', (val) => {
  avatarAssignmentManager.setDefaultAvatarId(val);
  if (currentModelId !== val) {
    loadModel(val);
  }
});

settingsManager.on('cameraDeviceId', async (val) => {
  console.log(`[Morphee AI] Camera device setting changed to: ${val || 'Default'}`);
  if (running) {
    stopCamera();
    workerManager.incrementGeneration();
    await startCamera();
  }
});

settingsManager.on('avatarSelectionMode', (val) => {
  avatarAssignmentManager.setSelectionMode(val);
  console.log(`[Morphee AI] Avatar selection mode set to: ${val}`);
});
avatarAssignmentManager.setSelectionMode(settingsManager.get('avatarSelectionMode') || 'manual');

// Performance Manager tier change callback
performanceManager.onTierChanged = ({ currentTier, config }) => {
  faceRenderer.setPixelRatio(performanceManager.getEffectivePixelRatio());
  if (mTier) mTier.textContent = `${performanceManager.mode === 'AUTO' ? 'AUTO · ' : ''}${currentTier}`;
};

// Track which model is currently selected (keep a male avatar as default when female avatars are limited)
const savedDefaultAvatarId = settingsManager.get('defaultAvatarId');
const fallbackDefaultId = avatarRegistry.getAll().find(
  (def) => String(def.presentation || def.gender || '').toLowerCase() === 'male'
)?.id || avatarRegistry.getAll()[0]?.id || 'avatar_c';
let currentModelId = (savedDefaultAvatarId && avatarRegistry.has(savedDefaultAvatarId))
  ? savedDefaultAvatarId
  : fallbackDefaultId;
avatarAssignmentManager.setDefaultAvatarId(currentModelId);

const galleryNotification = document.getElementById('galleryNotification');
const avatarSearchInput = document.getElementById('avatarSearchInput');
const modelCountPill = document.getElementById('modelCountPill');

function showGalleryNotification(message, isWarning = false) {
  if (!galleryNotification) return;
  galleryNotification.textContent = message;
  galleryNotification.style.display = 'flex';
  galleryNotification.style.borderColor = isWarning ? 'var(--warn)' : 'var(--accent)';
  galleryNotification.style.color = isWarning ? 'var(--warn)' : 'var(--accent)';
}

function clearGalleryNotification() {
  if (!galleryNotification) return;
  galleryNotification.style.display = 'none';
  galleryNotification.textContent = '';
}

async function loadModel(modelDefOrId, options = {}) {
  const { resetEnvironment = false } = options;
  loadingOverlay.style.display = 'flex';
  if (activeModelPill) activeModelPill.textContent = 'Loading…';

  try {
    // 1. Acquire via AvatarCache (with lazy loading, in-flight deduping, and error boundary)
    const result = await avatarCache.acquire(modelDefOrId, { allowFallback: true });

    // 2. Unbind previous primary avatar into warm cache
    const prevPrimary = faceRenderer.stageManager.primaryAvatar;
    if (prevPrimary && prevPrimary.id !== result.avatar.id) {
      avatarCache.release(prevPrimary.id);
    }

    // 3. Set new primary avatar in StageManager and register Track 1
    faceRenderer.stageManager.setPrimaryAvatar(result.avatar);
    faceRenderer.stageManager.addTrackAvatar(1, result.avatar);
    result.avatar.visible = true;

    // 4. Auto-reset 3D stage environment, camera, calibration, and expressions on manual switch
    if (resetEnvironment) {
      if (typeof result.avatar.resetTorsoCalibration === 'function') {
        result.avatar.resetTorsoCalibration();
      }
      if (typeof result.avatar.resetAllInfluences === 'function') {
        result.avatar.resetAllInfluences();
      }
      expressionSliders.reset();
      faceRenderer.stageManager.resetEnvironment();
      cameraNavigator.resetUI();
    }

    loadingOverlay.style.display = 'none';
    const expressionCount = Object.keys(result.avatar.vrm?.expressionManager?.expressionMap ?? {}).length || 8;

    const activeDef = avatarRegistry.get(result.avatar.id) || (typeof modelDefOrId === 'object' ? modelDefOrId : { name: result.avatar.name });
    renderStatus.textContent = `${activeDef.name} loaded — ${expressionCount} expressions ready.${result.fromCache ? ' (from cache)' : ''}`;
    if (activeModelPill) activeModelPill.textContent = activeDef.name;
    currentModelId = result.avatar.id;
    avatarAssignmentManager.setDefaultAvatarId(currentModelId);
    if (settingsManager.get('defaultAvatarId') !== currentModelId) {
      settingsManager.set('defaultAvatarId', currentModelId);
    }

    if (result.fallback) {
      showGalleryNotification(`Requested avatar failed to load. Safely fell back to default (${activeDef.name}).`, true);
    } else {
      clearGalleryNotification();
    }

    // Update gallery selection UI
    document.querySelectorAll('.avatar-card').forEach(c => c.classList.remove('selected'));
    const card = document.querySelector(`.avatar-card[data-id="${currentModelId}"]`);
    if (card) card.classList.add('selected');

    return expressionCount;
  } catch (err) {
    console.error('[loadModel] Critical load error:', err);
    loadingOverlay.innerHTML = `<span>Failed to load: ${err.message}</span>`;
    if (activeModelPill) activeModelPill.textContent = 'Error';
    showGalleryNotification(`Failed to load avatar: ${err.message}`, true);
  }
}

// Load initial default model
loadModel(currentModelId);

// ────────────────────────────────────────────────
// AVATAR GALLERY
// ────────────────────────────────────────────────
let currentFilter = 'all';
let currentSearchTerm = '';

function renderAvatarGallery() {
  if (!avatarGrid) return;
  avatarGrid.innerHTML = '';

  const queryOptions = {
    search: currentSearchTerm,
    presentation: (currentFilter === 'male' || currentFilter === 'female') ? currentFilter : 'all',
    category: (currentFilter === 'anime' || currentFilter === 'stylized' || currentFilter === 'community') ? currentFilter : 'all',
    favoritesOnly: currentFilter === 'favorites'
  };

  const filtered = avatarRegistry.query(queryOptions);

  if (modelCountPill) {
    modelCountPill.textContent = `${filtered.length} of ${avatarRegistry.size} Models`;
  }

  if (filtered.length === 0) {
    const emptyMsg = document.createElement('div');
    emptyMsg.className = 'empty-gallery-msg';
    emptyMsg.style.gridColumn = '1 / -1';
    emptyMsg.style.padding = '32px';
    emptyMsg.style.textAlign = 'center';
    emptyMsg.style.color = 'var(--text-dim)';
    emptyMsg.style.fontSize = '13px';
    emptyMsg.textContent = 'No avatars match your search or filter criteria.';
    avatarGrid.appendChild(emptyMsg);
    return;
  }

  for (const model of filtered) {
    const isSelected = model.id === currentModelId;
    const isFav = avatarRegistry.isFavorite(model.id);
    const assignedTrackId = avatarAssignmentManager.getTrackIdForAvatar(model.id);
    const isAssigned = assignedTrackId !== null;

    // Get rendered thumbnail from registry, generator, or predefined thumbnail property
    const thumbnail = avatarRegistry.getThumbnail(model.id) || avatarPreviewGenerator.getThumbnail(model.id) || model.thumbnail;

    const card = document.createElement('div');
    card.className = 'avatar-card' + (isSelected ? ' selected' : '');
    card.dataset.id = model.id;

    // Visual preview: real VRM thumbnail or clean offline unavailable placeholder (NO EMOJI)
    const previewContent = thumbnail
      ? `<img src="${thumbnail}" alt="${model.name} VRM preview" class="avatar-preview-img" onerror="this.onerror=null; this.parentElement.innerHTML='<div class=\\'preview-unavailable\\'><span>Preview unavailable</span><span class=\\'preview-sub\\'>${model.bundled ? 'Generating…' : 'Remote — unavailable offline'}</span></div>';" />`
      : `<div class="preview-unavailable">
           <span>Preview unavailable</span>
           <span class="preview-sub">${model.bundled ? 'Generating…' : 'Remote — unavailable offline'}</span>
         </div>`;

    card.innerHTML = `
      <div class="avatar-preview">
        <button class="fav-btn ${isFav ? 'active' : ''}" title="Favorite" data-id="${model.id}">★</button>
        ${previewContent}
        <div class="select-badge">ACTIVE</div>
      </div>
      <div class="avatar-info">
        <div class="avatar-header-row">
          <div class="avatar-name">${model.name}</div>
          <span class="avatar-avail-badge ${isAssigned ? 'in-use' : 'available'}">
            ${isAssigned ? `● In Use (#${assignedTrackId})` : '○ Available'}
          </span>
        </div>
        <div class="avatar-meta">
          <div style="display: flex; gap: 4px; align-items: center;">
            <span class="avatar-gender ${model.presentation || model.gender}">${(model.presentation || model.gender).toUpperCase()}</span>
            <span class="avatar-category-tag">${model.category}</span>
          </div>
          <span class="avatar-bundle-badge ${model.bundled ? 'bundled' : 'remote'}">${model.bundled ? 'Bundled' : 'Remote'}</span>
        </div>
      </div>
    `;

    // Card click triggers lazy load and auto-resets the 3D environment
    card.addEventListener('click', (e) => {
      // Ignore if favorite button was clicked
      if (e.target.closest('.fav-btn')) return;
      if (model.id === currentModelId) return;
      loadModel(model, { resetEnvironment: true });
    });

    // Favorite button click
    const favBtn = card.querySelector('.fav-btn');
    favBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const active = avatarRegistry.toggleFavorite(model.id);
      favBtn.classList.toggle('active', active);
      if (currentFilter === 'favorites' && !active) {
        renderAvatarGallery();
      }
    });

    avatarGrid.appendChild(card);
  }
}

// Subscribe gallery updates when VRM thumbnails are generated
avatarPreviewGenerator.onThumbnailReady(() => {
  renderAvatarGallery();
});

// Render gallery immediately
renderAvatarGallery();

// Start background offscreen preview generation lazily without blocking tracking
if (typeof window !== 'undefined') {
  setTimeout(() => {
    avatarPreviewGenerator.generateAll().then(() => {
      renderAvatarGallery();
    }).catch((err) => {
      console.warn('[Morphee AI] Background preview generator warning:', err);
    });
  }, 500);
}

// Filter buttons (All, Female, Male, Favorites)
document.querySelectorAll('.filter-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    currentFilter = btn.dataset.filter;
    renderAvatarGallery();
  });
});

// Search input
if (avatarSearchInput) {
  avatarSearchInput.addEventListener('input', (e) => {
    currentSearchTerm = e.target.value;
    renderAvatarGallery();
  });
}

// ────────────────────────────────────────────────
// WORKER MANAGER & TRACKERS
// ────────────────────────────────────────────────
function handleAssignmentChanges(syncResult) {
  if (!syncResult) return;
  for (const item of syncResult.newlyAssigned) {
    const { trackId, avatarId } = item;
    if (!avatarId) continue;
    if (faceRenderer.stageManager.getAvatarForTrack(trackId)) continue;

    avatarCache.acquire(avatarId, { trackId, allowFallback: true })
      .then(res => {
        if (res?.avatar) {
          faceRenderer.stageManager.addTrackAvatar(trackId, res.avatar);
        }
      })
      .catch(err => {
        console.error(`[Morphee] Failed to load avatar '${avatarId}' for track #${trackId}:`, err);
      });
  }

  for (const item of syncResult.released) {
    const { trackId, avatarId } = item;
    const removedAvatar = faceRenderer.stageManager.removeTrackAvatar(trackId);
    if (removedAvatar) {
      avatarCache.release(avatarId, trackId);
    }
  }
}

function handleWorkerResult(payload) {
  const { timestampMs, faceResult, poseResult, handResult, timing } = payload;
  const now = performance.now();

  if (faceResult) {
    lastFaceResult = faceResult;
    inferenceScheduler.recordFaceResult(now, faceResult, timing?.faceInferMs || 0);
  }

  if (poseResult) {
    lastBodyResult.poses = poseResult.poses;
    lastBodyResult.poseCount = poseResult.poseCount;
    lastBodyResult.pose = poseResult.pose;
    lastBodyResult.poseConfidence = poseResult.poseConfidence;
    lastBodyResult.isPoseSkipped = false;
    inferenceScheduler.recordPoseResult(now, poseResult, timing?.poseInferMs || 0);
  } else {
    lastBodyResult.isPoseSkipped = true;
  }

  if (handResult) {
    lastBodyResult.hands = handResult.hands;
    lastBodyResult.handCount = handResult.handCount;
    lastBodyResult.handsRaw = handResult.handsRaw;
    lastBodyResult.handConfidence = handResult.handConfidence;
    lastBodyResult.isHandSkipped = false;
    inferenceScheduler.recordHandResult(now, handResult, timing?.handInferMs || 0);
  } else {
    lastBodyResult.isHandSkipped = true;
  }

  const tTrack0 = performance.now();
  lastTrackingOutput = personTracker.update(lastFaceResult, lastBodyResult, timestampMs);
  lastTrackingMs = performance.now() - tTrack0;

  const tAssign0 = performance.now();
  const syncResult = avatarAssignmentManager.sync(lastTrackingOutput.trackedPersons);
  lastAssignmentMs = performance.now() - tAssign0;

  handleAssignmentChanges(syncResult);
}

const workerManager = new WorkerManager({
  onResult: (payload) => {
    handleWorkerResult(payload);
  },
  onError: (err) => {
    console.warn('[Morphee AI] Worker inference error:', err);
  }
});

const tracker = new LandmarkTracker();
const bodyTracker = new BodyTracker();
const personTracker = new PersonTracker({ maxPeople: getEffectiveMaxPeople() });
let running = false;
let stream = null;

if (typeof window !== 'undefined') {
  window.__morpheeWorkerManager = workerManager;
  window.__morpheeTracker = tracker;
  window.__morpheeBodyTracker = bodyTracker;
  window.__morpheePersonTracker = personTracker;
}

settingsManager.on('maxPeople', async (val) => {
  if (val > MAX_SUPPORTED_PEOPLE) {
    settingsManager.set('maxPeople', MAX_SUPPORTED_PEOPLE, { skipPersist: true });
    return;
  }
  const currentMode = getEffectiveTrackingMode();
  const effectiveMaxPeople = getEffectiveMaxPeople();
  const effectiveCapacity = currentMode === 'single' ? 1 : effectiveMaxPeople;

  if (workerManager.status === 'READY') {
    if (currentMode === 'single') {
      workerManager.setTrackingMode('single', effectiveMaxPeople);
    } else {
      workerManager.setMaxPeople(effectiveMaxPeople);
    }
  }
  if (tracker && tracker.landmarker) {
    await tracker.setMaxFaces(effectiveCapacity);
    console.log(`[Morphee AI] FaceLandmarker capacity updated to ${effectiveCapacity} faces.`);
  }
  if (bodyTracker && bodyTracker.poseLandmarker) {
    await bodyTracker.setMaxPeople(effectiveCapacity);
    console.log(`[Morphee AI] BodyTracker capacity updated to ${effectiveCapacity} people (${effectiveCapacity} poses, ${effectiveCapacity * 2} hands).`);
  }
  if (personTracker) {
    personTracker.setMaxPeople(effectiveMaxPeople);
  }
});

settingsManager.on('trackingMode', async (mode) => {
  if (MAX_SUPPORTED_PEOPLE <= 1 && mode !== 'single') {
    settingsManager.set('trackingMode', 'single', { skipPersist: true });
    return;
  }
  const effectiveMode = getEffectiveTrackingMode();
  const configuredMaxPeople = getEffectiveMaxPeople();
  const targetCapacity = effectiveMode === 'single' ? 1 : configuredMaxPeople;

  console.log(`[Morphee AI] Tracking mode changed to '${effectiveMode}'. Dynamic capacity: ${targetCapacity} person(s).`);

  if (workerManager.status === 'READY') {
    workerManager.setTrackingMode(effectiveMode, configuredMaxPeople);
  }
  if (tracker && tracker.landmarker) {
    await tracker.setMaxFaces(targetCapacity);
  }
  if (bodyTracker && bodyTracker.poseLandmarker) {
    await bodyTracker.setMaxPeople(targetCapacity);
  }
});

// ────────────────────────────────────────────────
// CAMERA ENUMERATION & DEVICE MANAGEMENT
// ────────────────────────────────────────────────
async function populateCameraDevices() {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
    return;
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const videoDevices = devices.filter(d => d.kind === 'videoinput');
    const cameraSelectElements = [
      document.getElementById('cameraSelectSidebar'),
      document.getElementById('cameraSelectSettings')
    ].filter(Boolean);

    const savedDeviceId = settingsManager.get('cameraDeviceId') || '';

    cameraSelectElements.forEach(select => {
      const curVal = select.value || savedDeviceId;
      select.innerHTML = '';

      const defaultOpt = document.createElement('option');
      defaultOpt.value = '';
      defaultOpt.textContent = videoDevices.length > 0 ? 'Default Camera' : 'No Cameras Found';
      select.appendChild(defaultOpt);

      videoDevices.forEach((dev, idx) => {
        const opt = document.createElement('option');
        opt.value = dev.deviceId;
        opt.textContent = dev.label || `Camera ${idx + 1} (${dev.deviceId.slice(0, 8)}…)`;
        select.appendChild(opt);
      });

      if (videoDevices.some(d => d.deviceId === curVal)) {
        select.value = curVal;
      } else {
        select.value = '';
      }
    });
  } catch (err) {
    console.warn('[Morphee AI] Error enumerating camera devices:', err);
  }
}

if (typeof navigator !== 'undefined' && navigator.mediaDevices) {
  navigator.mediaDevices.addEventListener('devicechange', async () => {
    console.log('[Morphee AI] Media devices changed (plug/unplug event)');
    await populateCameraDevices();
  });
}

// Initial camera device discovery
populateCameraDevices();

async function startCamera() {
  startBtn.disabled = true;
  setStatus('Starting camera…');
  try {
    const maxPeople = getEffectiveMaxPeople();
    const trackingMode = getEffectiveTrackingMode();
    const effectiveCapacity = trackingMode === 'single' ? 1 : maxPeople;

    // Attempt to initialize background inference worker
    if (workerManager.status !== 'READY' && workerManager.status !== 'INITIALIZING') {
      try {
        setStatus('Initializing background inference worker…');
        const wasmPath = await assetManager.getWasmPath();
        const faceModel = await assetManager.getModelPath('face');
        const poseModel = await assetManager.getModelPath('pose');
        const handModel = await assetManager.getModelPath('hand');
        await workerManager.init({
          wasmPath,
          models: { face: faceModel, pose: poseModel, hand: handModel },
          delegate: gpuInfo.delegate,
          maxPeople: effectiveCapacity
        });
        if (trackingMode === 'single') {
          workerManager.setTrackingMode('single', effectiveCapacity);
        }
        console.log(`[Morphee AI] WorkerManager initialized with ${workerManager.activeDelegate} delegate (capacity: ${effectiveCapacity}).`);
        updateActiveInferenceDelegate(workerManager.activeDelegate);
      } catch (workerErr) {
        console.warn('[Morphee AI] Worker initialization failed, falling back to main-thread inference:', workerErr);
      }
    }

    // Synchronous fallback trackers if worker not ready
    if (workerManager.status !== 'READY') {
      if (!tracker.landmarker) {
        setStatus('Loading MediaPipe WASM runtime + face landmark model…');
        await tracker.init(gpuInfo.delegate, effectiveCapacity);
      }
      if (!bodyTracker.poseLandmarker) {
        setStatus('Loading pose + hand tracking models…');
        await bodyTracker.init(gpuInfo.delegate, effectiveCapacity);
      }
      updateActiveInferenceDelegate(tracker.delegate || 'CPU');
    }

    if (personTracker) {
      personTracker.setMaxPeople(maxPeople);
    }

    const preferredDeviceId = settingsManager.get('cameraDeviceId');
    let videoConstraints = { width: 640, height: 480 };
    if (preferredDeviceId) {
      videoConstraints.deviceId = { exact: preferredDeviceId };
    }

    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints });
    } catch (camErr) {
      if (preferredDeviceId && (camErr.name === 'OverconstrainedError' || camErr.name === 'NotFoundError' || camErr.name === 'DevicesNotFoundError')) {
        console.warn(`[Morphee AI] Preferred camera ${preferredDeviceId} not available, falling back to default camera:`, camErr);
        stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 } });
      } else {
        throw camErr;
      }
    }

    // Attach disconnect listener on active video track
    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      videoTrack.onended = () => {
        console.warn('[Morphee AI] Video track ended — camera disconnected.');
        if (running) {
          stopCamera();
          setStatus('Camera disconnected. Please reconnect your webcam.', true);
        }
      };
    }

    video.srcObject = stream;
    await new Promise((res) => { video.onloadedmetadata = res; });
    video.play();
    overlay.width = video.videoWidth;
    overlay.height = video.videoHeight;
    running = true;
    stopBtn.disabled = false;
    setStatus(`Running — ${workerManager.status === 'READY' ? 'Worker offloaded' : 'Main-thread'} inference driving 3D mesh.`);
    // Re-populate devices once permission granted so labels appear
    populateCameraDevices();
    // Stop standalone render loop — main loop will call tickOnce() directly (ROOT CAUSE #1 FIX)
    faceRenderer.stageManager.stopRenderLoop();
    requestAnimationFrame(loop);
  } catch (err) {
    console.error('[Morphee AI] startCamera failed:', err);
    let userMsg = 'Error: ' + err.message;
    if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
      userMsg = 'Camera permission denied. Please allow camera access in Windows Settings or Electron.';
    } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
      userMsg = 'No camera found. Please connect a webcam.';
    } else if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
      userMsg = 'Camera is in use by another application or unavailable.';
    } else if (err.name === 'OverconstrainedError') {
      userMsg = 'Selected camera does not support required video format. Falling back.';
    }
    setStatus(userMsg, true);
    startBtn.disabled = false;
  }
}

function stopCamera() {
  running = false;
  if (stream) {
    stream.getTracks().forEach((t) => {
      t.onended = null;
      try { t.stop(); } catch (_) {}
    });
    stream = null;
  }
  startBtn.disabled = false;
  stopBtn.disabled = true;
  ctx.clearRect(0, 0, overlay.width, overlay.height);
  facePill.textContent = 'no face';
  workerManager.incrementGeneration();
  inferenceScheduler.reset();
  if (personTracker) personTracker.reset();
  if (avatarAssignmentManager) avatarAssignmentManager.reset();
  lastFaceResult = null;
  lastBodyResult = { poses: [], hands: [], poseCount: 0, handCount: 0 };
  lastTrackingOutput = { trackedPersons: [], diagnostics: {} };
  lastTrackingMs = 0;
  lastAssignmentMs = 0;
  if (multiPersonHud) {
    multiPersonHud.reset({
      maxPeople: getEffectiveMaxPeople(),
      trackingMode: getEffectiveTrackingMode()
    });
  }
  if (fpsPill) fpsPill.textContent = '-- FPS';
  if (mInfer) mInfer.textContent = '--';
  if (mPose) mPose.textContent = '--';
  if (mBody) mBody.textContent = '0 pose · 0 hands';
  if (stripRenderFps) stripRenderFps.textContent = '-- FPS';
  if (stripFrameTime) stripFrameTime.textContent = '-- ms';
  if (stripInference) stripInference.textContent = '-- ms';
  if (stripInferenceFps) stripInferenceFps.textContent = '-- Hz';
  if (stripTracking) stripTracking.textContent = '-- ms';
  if (stripAvatar) stripAvatar.textContent = '-- ms';
  if (stripSkipped) stripSkipped.textContent = '0';
  if (stripTracks) stripTracks.textContent = '0 active';
  // Restart standalone render loop so avatar remains visible
  faceRenderer.stageManager.startRenderLoop();
  setStatus('Stopped.');
}

// Interactive click on Camera PiP to select/inspect physical person
if (overlay) {
  overlay.style.cursor = 'pointer';
  overlay.addEventListener('click', (e) => {
    const rect = overlay.getBoundingClientRect();
    const clickX = (e.clientX - rect.left) / rect.width;
    const clickY = (e.clientY - rect.top) / rect.height;
    // Mirrored display: transform scaleX(-1) inverts horizontal click
    const rawX = 1.0 - clickX;
    const rawY = clickY;

    let bestTid = null;
    let bestDist = 0.22;
    for (const p of (window.__morpheeActivePersons || [])) {
      const c = p.centroid;
      if (c) {
        const d = Math.hypot(c.x - rawX, c.y - rawY);
        if (d < bestDist) {
          bestDist = d;
          bestTid = p.trackId;
        }
      }
    }
    selectedTrackId = (selectedTrackId === bestTid) ? null : bestTid;
  });
}

function drawLandmarksSparse(trackedPersons) {
  ctx.clearRect(0, 0, overlay.width, overlay.height);
  if (!trackedPersons || trackedPersons.length === 0) return;

  // Cache active persons for click hit-testing
  if (typeof window !== 'undefined') {
    window.__morpheeActivePersons = trackedPersons;
  }

  for (let f = 0; f < trackedPersons.length; f++) {
    const person = trackedPersons[f];
    const landmarks = person.face?.landmarks;
    if (!landmarks || !landmarks.length) continue;

    // Consistent TrackID color coding across Stage Labels, HUD, and PiP
    const color = getTrackColor(person.trackId);
    const isSelected = (person.trackId === selectedTrackId);
    ctx.fillStyle = color;

    // 1. Draw landmarks sparsely (every 4th landmark)
    for (let i = 0; i < landmarks.length; i += 4) {
      const lm = landmarks[i];
      ctx.beginPath();
      ctx.arc(lm.x * overlay.width, lm.y * overlay.height, isSelected ? 2.2 : 1.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // 2. Compute face bounding box
    let minX = 1, minY = 1, maxX = 0, maxY = 0;
    for (let i = 0; i < landmarks.length; i += 8) {
      const lm = landmarks[i];
      if (lm.x < minX) minX = lm.x;
      if (lm.x > maxX) maxX = lm.x;
      if (lm.y < minY) minY = lm.y;
      if (lm.y > maxY) maxY = lm.y;
    }
    const pad = 10;
    const bbX = Math.max(0, minX * overlay.width - pad);
    const bbY = Math.max(0, minY * overlay.height - pad);
    const bbW = Math.min(overlay.width - bbX, (maxX - minX) * overlay.width + pad * 2);
    const bbH = Math.min(overlay.height - bbY, (maxY - minY) * overlay.height + pad * 2);

    // Draw cybernetic corner brackets
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = isSelected ? 2.5 : 1.2;
    if (isSelected) {
      ctx.shadowColor = color;
      ctx.shadowBlur = 10;
    }
    const cLen = Math.min(16, bbW * 0.25, bbH * 0.25);
    ctx.beginPath();
    // Top-left
    ctx.moveTo(bbX, bbY + cLen); ctx.lineTo(bbX, bbY); ctx.lineTo(bbX + cLen, bbY);
    // Top-right
    ctx.moveTo(bbX + bbW - cLen, bbY); ctx.lineTo(bbX + bbW, bbY); ctx.lineTo(bbX + bbW, bbY + cLen);
    // Bottom-right
    ctx.moveTo(bbX + bbW, bbY + bbH - cLen); ctx.lineTo(bbX + bbW, bbY + bbH); ctx.lineTo(bbX + bbW - cLen, bbY + bbH);
    // Bottom-left
    ctx.moveTo(bbX + cLen, bbY + bbH); ctx.lineTo(bbX, bbY + bbH); ctx.lineTo(bbX, bbY + bbH - cLen);
    ctx.stroke();
    ctx.restore();

    // 3. Persistent TrackID badge + Avatar Assignment + Tracking State!
    // Compensate canvas CSS scaleX(-1) so text renders left-to-right and is never reversed!
    if (landmarks[10]) {
      const topLm = landmarks[10];
      const avatarId = avatarAssignmentManager.getAvatarIdForTrack(person.trackId);
      const assignmentState = avatarAssignmentManager.getAssignmentStateForTrack(person.trackId);
      let label;
      if (assignmentState === 'WAITING_FOR_UNIQUE_AVATAR' || !avatarId) {
        label = `Track #${person.trackId} · Waiting · ${person.state}`;
      } else {
        const avatarDef = avatarRegistry.get(avatarId);
        const avatarName = avatarDef?.name || avatarId || 'Default';
        label = `Track #${person.trackId} · ${avatarName} · ${person.state}`;
      }

      ctx.font = 'bold 11px Inter, system-ui, sans-serif';
      const textWidth = ctx.measureText(label).width;
      const headX = topLm.x * overlay.width;
      const headY = Math.max(16, topLm.y * overlay.height - 10);

      ctx.save();
      // Mirror compensation: un-mirror in local coordinates so text renders normally left-to-right!
      ctx.translate(headX, headY);
      ctx.scale(-1, 1);

      const boxW = textWidth + 14;
      const boxH = 18;
      ctx.fillStyle = isSelected ? 'rgba(20, 26, 38, 0.95)' : 'rgba(14, 16, 21, 0.88)';
      ctx.fillRect(-boxW / 2, -boxH / 2, boxW, boxH);
      ctx.strokeStyle = color;
      ctx.lineWidth = isSelected ? 2 : 1;
      if (isSelected) {
        ctx.shadowColor = color;
        ctx.shadowBlur = 8;
      }
      ctx.strokeRect(-boxW / 2, -boxH / 2, boxW, boxH);

      ctx.fillStyle = color;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, 0, 0);
      ctx.restore();
    }
  }
}

// Pre-allocate 12 blendshape UI rows (ROOT CAUSE #2 FIX)
const _blendRows = [];
let _blendRowsInitialized = false;
let _lastBlendUpdateMs = 0;
const _BLEND_UI_INTERVAL_MS = 100; // Throttle blendshape UI to ~10fps

function _initBlendRows() {
  if (_blendRowsInitialized) return;
  blendList.innerHTML = '';
  for (let i = 0; i < 12; i++) {
    const row = document.createElement('div');
    row.className = 'blend-item';
    const nameEl = document.createElement('div');
    nameEl.className = 'blend-name';
    const trackEl = document.createElement('div');
    trackEl.className = 'blend-bar-track';
    const fillEl = document.createElement('div');
    fillEl.className = 'blend-bar-fill';
    trackEl.appendChild(fillEl);
    const valEl = document.createElement('div');
    valEl.className = 'blend-val';
    row.appendChild(nameEl);
    row.appendChild(trackEl);
    row.appendChild(valEl);
    blendList.appendChild(row);
    _blendRows.push({ row, nameEl, fillEl, valEl });
  }
  _blendRowsInitialized = true;
}

function updateBlendshapeUI(categories) {
  const now = performance.now();
  if (now - _lastBlendUpdateMs < _BLEND_UI_INTERVAL_MS) return;
  _lastBlendUpdateMs = now;
  if (!_blendRowsInitialized) _initBlendRows();

  const sorted = [...categories].sort((a, b) => b.score - a.score);
  for (let i = 0; i < 12; i++) {
    const entry = _blendRows[i];
    if (i < sorted.length) {
      const c = sorted[i];
      const pct = Math.round(c.score * 100);
      entry.nameEl.textContent = c.categoryName;
      entry.nameEl.title = c.categoryName;
      entry.fillEl.style.width = pct + '%';
      entry.valEl.textContent = pct + '%';
      entry.row.style.display = '';
    } else {
      entry.row.style.display = 'none';
    }
  }
}

// Tracking continuity state caches (preserves detections when inference is scheduled/skipped)
let lastFaceResult = { faces: [], blendshapes: [], transformationMatrices: [] };
let lastBodyResult = { poses: [], hands: [], poseCount: 0, handCount: 0 };
let lastTrackingOutput = { trackedPersons: [], diagnostics: {} };
let lastTrackingMs = 0;
let lastAssignmentMs = 0;
let lastLoopTimestamp = 0;
let lastLoopVideoTime = -1;

let lastTelemetryUpdateMs = 0;
let lastDiagnosticsUpdateMs = 0;
let lastReportedDelegate = null;
let isCreatingBitmap = false;

function loop() {
  if (!running) return;
  try {
  const now = performance.now();
  profiler.startFrame();
  const dtFrame = lastLoopTimestamp > 0 ? (now - lastLoopTimestamp) : 16.6;
  lastLoopTimestamp = now;

  const smoothing = settingsManager.get('smoothing');
  // Smoothing slider semantics:
  // 0% = instant snapping (alpha=1.0), 100% = maximum smoothing (alpha=0.05, never zero).
  // Previous formula `1 - (smoothing / 100)` caused alpha=0 at 100%, freezing the avatar.
  // New formula guarantees alpha ∈ [0.05, 1.0] — avatar always responds.
  const alpha = Math.max(0.05, 1 - (smoothing / 100));
  const trackingMode = getEffectiveTrackingMode();
  const bodyTracking = settingsManager.get('bodyTracking');
  const handTracking = settingsManager.get('handTracking');
  const headPoseEnabled = settingsManager.get('headPose');

  // Check whether camera has delivered a new video frame
  const currentVideoTime = video.currentTime;
  const isNewCameraFrame = (video.readyState >= 2 && currentVideoTime !== lastLoopVideoTime && currentVideoTime > 0);
  if (isNewCameraFrame) {
    lastLoopVideoTime = currentVideoTime;
  }

  // 1. Query intelligent inference schedule & hand-presence gating from InferenceScheduler
  const currentTracks = personTracker ? Array.from(personTracker.tracks.values()) : [];
  const workerMetrics = workerManager.getRecentMetrics();
  inferenceScheduler.updateMetrics({
    activeTracks: currentTracks.length,
    workerLatencyMs: workerMetrics.workerComputeMs,
    droppedFramesRatio: workerMetrics.droppedFramesRatio,
    now
  });

  const schedule = inferenceScheduler.getSchedule(now, {
    bodyTracking,
    handTracking,
    isNewCameraFrame,
    trackedPersons: currentTracks
  });

  let faceInferMs = 0;
  let poseInferMs = 0;
  let handInferMs = 0;
  let tTrack0 = performance.now();

  // 2. Offloaded vs Synchronous Inference Dispatch
  if (workerManager.status === 'READY') {
    // Adaptive throttle gate: only dispatch if scheduler allows based on measured latency
    const throttleAllowed = inferenceScheduler.shouldDispatchInference(now);
    if (isNewCameraFrame && !workerManager.isBusy && !isCreatingBitmap && throttleAllowed) {
      const runFace = schedule.face;
      const runPose = bodyTracking && schedule.pose;
      const runHands = handTracking && schedule.hands;
      if (runFace || runPose || runHands) {
        isCreatingBitmap = true;
        inferenceScheduler.recordInferenceDispatch(now);
        const tBitmap0 = performance.now();
        createImageBitmap(video).then((bitmap) => {
          isCreatingBitmap = false;
          const bitmapCreationMs = performance.now() - tBitmap0;
          workerManager.dispatchFrame({
            bitmap,
            timestampMs: now,
            runFace,
            runPose,
            runHands,
            bitmapCreationMs
          });
        }).catch(() => {
          isCreatingBitmap = false;
          // ignore frame capture error during camera transition
        });
      }
    }
    faceInferMs = workerManager.telemetry.lastFaceInferMs || workerManager.telemetry.faceInferMs;
    poseInferMs = workerManager.telemetry.lastPoseInferMs || workerManager.telemetry.poseInferMs;
    handInferMs = workerManager.telemetry.lastHandInferMs || workerManager.telemetry.handInferMs;
  } else {
    // Synchronous Fallback (Phase 3.1)
    let faceResult = lastFaceResult;
    if (schedule.face && tracker.landmarker) {
      const tFace0 = performance.now();
      faceResult = tracker.detect(video, now);
      faceInferMs = tracker.lastInferMs || (performance.now() - tFace0);
      lastFaceResult = faceResult;
      inferenceScheduler.recordFaceResult(now, faceResult, faceInferMs);
    }

    let bodyResult = lastBodyResult;
    const runPose = bodyTracking && schedule.pose;
    const runHands = handTracking && schedule.hands;

    if (bodyTracker.poseLandmarker && (runPose || runHands)) {
      const rawBody = bodyTracker.detect(video, now, { runPose, runHands });
      poseInferMs = rawBody.poseInferMs || 0;
      handInferMs = rawBody.handInferMs || 0;

      if (runPose) {
        bodyResult.poses = rawBody.poses;
        bodyResult.poseCount = rawBody.poseCount;
        bodyResult.pose = rawBody.pose;
        bodyResult.poseConfidence = rawBody.poseConfidence;
        inferenceScheduler.recordPoseResult(now, rawBody, poseInferMs);
      } else if (!bodyTracking) {
        bodyResult.poses = [];
        bodyResult.poseCount = 0;
        bodyResult.pose = null;
        bodyResult.poseConfidence = 0;
      }

      if (runHands) {
        bodyResult.hands = rawBody.hands;
        bodyResult.handCount = rawBody.handCount;
        bodyResult.handsRaw = rawBody.handsRaw;
        bodyResult.handConfidence = rawBody.handConfidence;
        inferenceScheduler.recordHandResult(now, rawBody, handInferMs);
      } else if (!handTracking) {
        bodyResult.hands = [];
        bodyResult.handCount = 0;
        bodyResult.handsRaw = null;
        bodyResult.handConfidence = 0;
      }
    }

    bodyResult.isHandSkipped = schedule.isHandSkipped;
    bodyResult.isPoseSkipped = schedule.isPoseSkipped;
    lastBodyResult = bodyResult;

    const tTrack0 = performance.now();
    lastTrackingOutput = personTracker.update(faceResult, bodyResult, now);
    lastTrackingMs = performance.now() - tTrack0;

    const tAssign0 = performance.now();
    const syncResult = avatarAssignmentManager.sync(lastTrackingOutput.trackedPersons);
    lastAssignmentMs = performance.now() - tAssign0;

    handleAssignmentChanges(syncResult);
  }

  const trackedPersons = lastTrackingOutput.trackedPersons || Array.from(personTracker.tracks.values());
  const activePersons = trackedPersons.filter(p => p.state === 'TRACKED' || p.state === 'INIT' || p.state === 'REACQUIRED');
  const bodyResult = lastBodyResult;

  // 3. Render Scheduler Gate: Determines whether 3D/2D rendering is due for the configured target FPS
  const renderGate = renderScheduler.checkRenderDue(now);
  let framingMs = 0;
  let avatarUpdateMs = 0;
  let renderPassMs = 0;
  let physicsMs = 0;

  if (renderGate.isDue) {
    // Update multi-avatar horizontal stage positioning and dynamic auto-fit framing
    const tFrame0 = performance.now();
    faceRenderer.stageManager.updateTrackPositions(trackedPersons, trackingMode);
    framingMs = performance.now() - tFrame0;

    // Draw 2D canvas telemetry & update status pills
    if (activePersons.length > 0) {
      drawLandmarksSparse(activePersons);
      if (activePersons.length === 1) {
        const p = activePersons[0];
        const avId = avatarAssignmentManager.getAvatarIdForTrack(p.trackId);
        const avName = avId ? (avatarRegistry.get(avId)?.name || avId) : 'No Unique Avatar';
        facePill.textContent = `Track #${p.trackId} (${avName})`;
      } else {
        const badges = activePersons.map(p => {
          const avId = avatarAssignmentManager.getAvatarIdForTrack(p.trackId);
          const avName = avId ? (avatarRegistry.get(avId)?.name || avId) : 'No Avatar';
          return `#${p.trackId}:${avName}`;
        }).join(' · ');
        facePill.textContent = `${activePersons.length} tracks (${badges})`;
      }
    } else {
      ctx.clearRect(0, 0, overlay.width, overlay.height);
      facePill.textContent = 'no face';
    }

    // Apply tracked data to each AvatarInstance independently by TrackID
    const tAvatar0 = performance.now();
    const primary = activePersons[0] || trackedPersons[0];
    for (const person of trackedPersons) {
      if (person.state === 'TERMINATED') continue;
      if (trackingMode === 'single' && person !== primary) continue;

      const avatar = faceRenderer.stageManager.getAvatarForTrack(person.trackId);
      if (!avatar || !avatar.isLoaded) continue;

      if (person.state === 'COASTING') {
        // Coasting: keep avatar visible, hold pose gracefully
        continue;
      }

      // Apply face tracking (skipped for primary avatar only when manual slider override is enabled)
      if (person.face && !(person === primary && expressionSliders.isOverrideActive())) {
        avatar.updateFace(person.face, {
          smoothingAlpha: alpha,
          headPoseEnabled,
          dtMs: dtFrame,
          confidence: person.face.confidence ?? person.confidence
        });
      } else if (person === primary && expressionSliders.isOverrideActive()) {
        expressionSliders.applyCurrentValues(avatar);
      }

      // Apply body / arm tracking
      if (bodyTracking && person.pose && person.pose.worldLandmarks?.length) {
        avatar.updatePose(person.pose, {
          alpha,
          confidence: person.pose.confidence ?? person.confidence
        });
      }

      // Apply hands tracking (strictly isolated to this physical person's hands)
      if (handTracking && person.hands && person.hands.length > 0 && !person.handsStale) {
        avatar.applyHands(
          person.hands,
          person.pose ? person.pose.landmarks : null,
          person.pose ? person.pose.worldLandmarks : null,
          alpha
        );
      } else {
        avatar.relaxHands(alpha * 0.35);
      }
    }
    avatarUpdateMs = performance.now() - tAvatar0;

    // Update primary avatar expression UI coefficients & head pose telemetry
    if (primary && primary.face) {
      if (primary.face.blendshapes && primary.face.blendshapes.length) {
        updateBlendshapeUI(primary.face.blendshapes);
      }
      if (primary.face.transformationMatrix && primary.face.transformationMatrix.length) {
        const m = primary.face.transformationMatrix;
        const yaw = Math.atan2(-m[8], m[0]) * (180 / Math.PI);
        const pitch = Math.atan2(m[9], m[10]) * (180 / Math.PI);
        if (mPose) mPose.textContent = `${yaw.toFixed(1)}° / ${pitch.toFixed(1)}°`;
      }
    } else {
      if (mPose) mPose.textContent = '--';
    }

    // Real-time Multi-Person Stage HUD update
    multiPersonHud.update(trackedPersons, avatarAssignmentManager, {
      trackingMode,
      maxPeople: getEffectiveMaxPeople(),
      bodyTracking: settingsManager.get('bodyTracking'),
      handTracking: settingsManager.get('handTracking'),
      isHandSkipped: bodyResult.isHandSkipped === true,
      telemetry: performanceManager.getTelemetry(),
      selectedTrackId
    });

    // Update 3D Floating Stage Labels over active avatars
    updateAvatarStageLabels(trackedPersons, trackingMode);

    // Single unified render tick — renders Three.js WebGL scene & spring-bones
    faceRenderer.stageManager.tickOnce();
    renderPassMs = faceRenderer.stageManager?.lastRenderMs || 0;
    physicsMs = faceRenderer.stageManager?.lastPhysicsMs || 0;
  }

  const trackingMs = lastTrackingMs;
  const assignmentMs = lastAssignmentMs;
  const handCount = bodyResult.handCount || 0;
  const isHandSkipped = bodyResult.isHandSkipped === true;
  let handStatusText;
  if (!handTracking) {
    handStatusText = 'OFF';
  } else if (isHandSkipped) {
    handStatusText = handCount > 0 ? `${handCount} (cached)` : 'cached';
  } else {
    handStatusText = handCount > 0 ? `${handCount} detected` : '0 detected';
  }

  mBody.textContent = `${bodyResult.poseCount} pose${bodyResult.poseCount === 1 ? '' : 's'} · ${handStatusText}`;

  // Record performance metrics in PerformanceManager
  const schedTelem = renderScheduler.getTelemetry();
  const instFps = dtFrame > 0 ? (1000 / dtFrame) : 60;
  const currentRenderFps = schedTelem.actualRenderFps > 0 ? schedTelem.actualRenderFps : (schedTelem.renderFps > 0 ? schedTelem.renderFps : instFps);
  const effectiveFps = currentRenderFps;

  // Authoritative per-frame worker inference latency:
  // - workerComputeMs: Time actually spent executing inference inside the Worker for the current frame
  // - roundTripMs: Main thread dispatch -> Worker processing -> result received by main thread
  // In fallback / synchronous mode: Time spent running the active scheduled models on this frame
  const workerComputeMs = workerManager.telemetry.workerComputeMs;
  const roundTripMs = workerManager.telemetry.roundTripMs;
  const actualInferMs = workerManager.status === 'READY'
    ? (workerComputeMs > 0 ? workerComputeMs : (roundTripMs > 0 ? roundTripMs : faceInferMs))
    : ((schedule.face ? faceInferMs : 0) + (schedule.pose ? poseInferMs : 0) + (schedule.hands ? handInferMs : 0));

  performanceManager.recordMetrics({
    fps: effectiveFps,
    frameTimeMs: dtFrame,
    workerComputeMs,
    roundTripMs,
    inferMs: actualInferMs,
    faceInferMs,
    poseInferMs,
    handInferMs,
    trackingMs,
    framingMs,
    avatarUpdateMs,
    renderMs: renderPassMs,
    activePeople: activePersons.length,
    activeAvatars: faceRenderer.stageManager.trackAvatars.size,
    timestampMs: now
  });

  // Update performance telemetry in UI (throttled to ~10Hz to prevent DOM layout thrashing)
  const telem = performanceManager.getTelemetry();
  const shouldUpdateDOM = (now - lastTelemetryUpdateMs >= 100);

  if (shouldUpdateDOM) {
    lastTelemetryUpdateMs = now;
    mInfer.textContent = `${actualInferMs.toFixed(1)} ms`;
    const displayFps = schedTelem.actualRenderFps > 0 ? schedTelem.actualRenderFps : (schedTelem.renderFps > 0 ? schedTelem.renderFps : telem.actualFps);
    fpsPill.textContent = `${displayFps.toFixed(1)} FPS`;
    if (mRenderFps) mRenderFps.textContent = displayFps.toFixed(0);
    if (mTier) mTier.textContent = `${telem.mode === 'AUTO' ? 'AUTO · ' : ''}${telem.tier}`;
    if (mTiming) mTiming.textContent = `F:${Math.round(telem.faceInferMs)} P:${Math.round(telem.poseInferMs)} H:${Math.round(telem.handInferMs)}`;

    // Inference scheduler telemetry for enhanced status strip
    const inferSchedTelem = inferenceScheduler.getTelemetry(now);

    // Update Performance Status Strip — truthfully distinguish Target FPS and Actual Render FPS
    if (stripRenderFps) stripRenderFps.textContent = `${displayFps.toFixed(1)} FPS`;
    if (stripFrameTime) stripFrameTime.textContent = `${telem.frameTimeMs.toFixed(1)} ms`;
    if (stripInference) {
      stripInference.textContent = `${actualInferMs.toFixed(1)} ms`;
      stripInference.title = `Worker Compute: ${workerComputeMs.toFixed(1)} ms | Round-Trip: ${roundTripMs.toFixed(1)} ms | Round-Robin models: F:${Math.round(telem.faceInferMs)} P:${Math.round(telem.poseInferMs)} H:${Math.round(telem.handInferMs)}`;
    }
    if (stripInferenceFps) stripInferenceFps.textContent = `${inferSchedTelem.inferenceFps} Hz`;
    if (stripTracking) stripTracking.textContent = `${(trackingMs + framingMs).toFixed(1)} ms`;
    if (stripAvatar) stripAvatar.textContent = `${avatarUpdateMs.toFixed(1)} ms`;
    const totalSkipped = inferSchedTelem.totalSkipped ?? (inferSchedTelem.throttleSkipCount + inferSchedTelem.concurrencyDropCount);
    if (stripSkipped) {
      stripSkipped.textContent = `${inferSchedTelem.skipsPerSec}/s (total ${totalSkipped})`;
      stripSkipped.title = `Rate: ${inferSchedTelem.skipsPerSec} skips/sec | Lifetime Total: ${totalSkipped}`;
    }
    if (stripTracks) stripTracks.textContent = `${activePersons.length} active`;
    const activeDel = workerManager.status === 'READY' ? (workerManager.activeDelegate || 'GPU') : (gpuInfo.delegate || 'GPU');
    if (stripDelegate) stripDelegate.textContent = activeDel;
    if (lastReportedDelegate !== activeDel) {
      lastReportedDelegate = activeDel;
      updateActiveInferenceDelegate(activeDel);
    }

    // Update Diagnostics Drawer
    if (diagnosticsDrawer && diagnosticsDrawer.style.display !== 'none') {
      const diag = lastTrackingOutput?.diagnostics || {};
      if (dFaceConf) dFaceConf.textContent = `${Math.round((diag.faceConfidence ?? 0.95) * 100)}%`;
      if (dPoseConf) dPoseConf.textContent = `${Math.round((diag.poseConfidence ?? 0.85) * 100)}%`;
      if (dHandConf) dHandConf.textContent = `${Math.round((diag.handConfidence ?? 0.85) * 100)}%`;
      if (dHandState) {
        const presence = inferenceScheduler.globalHandPresence;
        dHandState.textContent = !handTracking ? 'Disabled' : (presence === 'ABSENT' ? 'Gated (Absent)' : (isHandSkipped ? 'Cached (Interleaved)' : 'Active Frame'));
      }

      if (dFaceLms) dFaceLms.textContent = `${diag.validFaceLandmarks ?? 478} / 478 pts`;
      if (dPoseLms) dPoseLms.textContent = `${diag.validPoseLandmarks ?? 33} / 33 pts`;
      if (dHandsCnt) dHandsCnt.textContent = `${handCount} hand${handCount === 1 ? '' : 's'}`;
      if (dJitter) dJitter.textContent = `${(diag.averageJitter ?? 0).toFixed(4)} px/f`;

      if (dLostFrames) dLostFrames.textContent = `${diag.lostFramesTotal ?? 0}`;
      if (dReacquisitions) dReacquisitions.textContent = `${diag.reacquisitionsTotal ?? 0}`;
      if (dTrackSwitches) dTrackSwitches.textContent = `${diag.trackIdSwitches ?? 0}`;
      if (dAvatarSwitches) dAvatarSwitches.textContent = `${avatarAssignmentManager.avatarIdSwitches ?? 0}`;

      const activeFaceMs = workerManager.status === 'READY'
        ? (workerManager.telemetry.lastFaceInferMs || workerManager.telemetry.faceInferMs)
        : (tracker.lastInferMs || faceInferMs);
      const activePoseMs = workerManager.status === 'READY'
        ? (workerManager.telemetry.lastPoseInferMs || workerManager.telemetry.poseInferMs)
        : (bodyTracker.lastPoseInferMs || poseInferMs);
      const activeHandMs = workerManager.status === 'READY'
        ? (workerManager.telemetry.lastHandInferMs || workerManager.telemetry.handInferMs)
        : (bodyTracker.lastHandInferMs || handInferMs);
      const compositeModelSumMs = activeFaceMs + activePoseMs + activeHandMs;

      if (dFaceInfer) dFaceInfer.textContent = `${activeFaceMs.toFixed(1)} ms`;
      if (dPoseInfer) dPoseInfer.textContent = `${activePoseMs.toFixed(1)} ms`;
      if (dHandInfer) dHandInfer.textContent = `${activeHandMs.toFixed(1)} ms`;
      if (dTotalInfer) dTotalInfer.textContent = `${compositeModelSumMs.toFixed(1)} ms (composite)`;
      if (dWorkerCompute) dWorkerCompute.textContent = `${workerManager.telemetry.workerComputeMs.toFixed(1)} ms`;
      if (dRoundTrip) dRoundTrip.textContent = `${workerManager.telemetry.roundTripMs.toFixed(1)} ms`;
      if (dBitmapCreation) dBitmapCreation.textContent = `${workerManager.telemetry.bitmapCreationMs.toFixed(1)} ms`;
      if (dIpcOverhead) dIpcOverhead.textContent = `${workerManager.telemetry.ipcOverheadMs.toFixed(1)} ms`;
      if (dInferenceFps) dInferenceFps.textContent = `${inferSchedTelem.inferenceFps} Hz`;
      if (dThrottleTier) dThrottleTier.textContent = inferSchedTelem.inferenceThrottleTier;
      if (dSkippedPerSec) dSkippedPerSec.textContent = `${inferSchedTelem.skipsPerSec} /s`;
      if (dSkippedInference) dSkippedInference.textContent = `${totalSkipped}`;
      if (dActiveTracks) dActiveTracks.textContent = `${activePersons.length}`;
      if (dTrackFrame) dTrackFrame.textContent = `${(trackingMs + framingMs).toFixed(1)} ms`;
      if (dAvatarUpdate) dAvatarUpdate.textContent = `${avatarUpdateMs.toFixed(1)} ms`;
      if (dRenderPass) dRenderPass.textContent = `${(renderPassMs || 1.2).toFixed(1)} ms`;
    }
  }

  // Diagnostics API introspection for testing & automated verification (throttled to ~10 Hz)
  if (typeof window !== 'undefined' && (!window.__morpheeDiagnostics || now - lastDiagnosticsUpdateMs >= 100)) {
    lastDiagnosticsUpdateMs = now;
    const activeFaceMs = workerManager.status === 'READY'
      ? (workerManager.telemetry.lastFaceInferMs || workerManager.telemetry.faceInferMs)
      : (tracker.lastInferMs || faceInferMs);
    const activePoseMs = workerManager.status === 'READY'
      ? (workerManager.telemetry.lastPoseInferMs || workerManager.telemetry.poseInferMs)
      : (bodyTracker.lastPoseInferMs || poseInferMs);
    const activeHandMs = workerManager.status === 'READY'
      ? (workerManager.telemetry.lastHandInferMs || workerManager.telemetry.handInferMs)
      : (bodyTracker.lastHandInferMs || handInferMs);
    const compositeModelSumMs = activeFaceMs + activePoseMs + activeHandMs;
    const inferSchedTelem = inferenceScheduler.getTelemetry(now);
    const totalSkipped = inferSchedTelem.totalSkipped ?? (inferSchedTelem.throttleSkipCount + inferSchedTelem.concurrencyDropCount);

    window.__morpheeDiagnostics = {
      faceConfidence: lastTrackingOutput?.diagnostics?.faceConfidence ?? 0.95,
      poseConfidence: lastTrackingOutput?.diagnostics?.poseConfidence ?? 0.85,
      handConfidence: lastTrackingOutput?.diagnostics?.handConfidence ?? 0.85,
      validFaceLandmarks: lastTrackingOutput?.diagnostics?.validFaceLandmarks ?? 478,
      validPoseLandmarks: lastTrackingOutput?.diagnostics?.validPoseLandmarks ?? 33,
      detectedHands: bodyResult?.handCount ?? 0,
      handInferenceState: !handTracking ? 'disabled' : (inferenceScheduler.globalHandPresence === 'ABSENT' ? 'gated_absent' : (isHandSkipped ? 'cached' : 'detected')),
      handPresenceState: inferenceScheduler.globalHandPresence,
      handGatingReason: inferenceScheduler.handGatingReason,
      isHandStale: inferenceScheduler.isHandStale(now),
      faceCadenceHz: inferSchedTelem.faceCadenceHz,
      poseCadenceHz: inferSchedTelem.poseCadenceHz,
      handCadenceHz: inferSchedTelem.handCadenceHz,
      inferenceFps: inferSchedTelem.inferenceFps,
      skipsPerSec: inferSchedTelem.skipsPerSec,
      totalSkipped,
      inferenceThrottleTier: inferSchedTelem.inferenceThrottleTier,
      workerStatus: workerManager.status,
      workerDelegate: workerManager.activeDelegate,
      workerLatencyMs: workerManager.telemetry.roundTripMs,
      workerComputeMs: workerManager.telemetry.workerComputeMs,
      compositeModelSumMs,
      bitmapCreationMs: workerManager.telemetry.bitmapCreationMs,
      ipcOverheadMs: workerManager.telemetry.ipcOverheadMs,
      workerDroppedFrames: workerManager.telemetry.droppedFrames,
      trackingLostFrames: lastTrackingOutput?.diagnostics?.lostFramesTotal ?? 0,
      reacquisitionCount: lastTrackingOutput?.diagnostics?.reacquisitionsTotal ?? 0,
      averageJitter: lastTrackingOutput?.diagnostics?.averageJitter ?? 0,
      trackIdSwitches: lastTrackingOutput?.diagnostics?.trackIdSwitches ?? 0,
      primaryFocusChanges: lastTrackingOutput?.diagnostics?.primaryFocusChanges ?? 0,
      identitySwitches: lastTrackingOutput?.diagnostics?.identitySwitches ?? 0,
      facialChannels: faceRenderer?.stageManager?.primaryAvatar?.facialChannels ?? null,
      avatarIdSwitches: avatarAssignmentManager?.avatarIdSwitches ?? 0,
      inferenceLatencyMs: actualInferMs,
      renderFps: schedTelem.actualRenderFps > 0 ? schedTelem.actualRenderFps : (schedTelem.renderFps > 0 ? schedTelem.renderFps : telem.actualFps),
      targetFps: renderScheduler.targetFps,
      rafFrequencyHz: schedTelem.rafFrequencyHz,
      schedulerSkippedFrames: renderScheduler.skippedFrames,
      schedulerRenderedFrames: renderScheduler.renderedFrames,
      throttleSkipCount: inferSchedTelem.throttleSkipCount,
      activeTracks: activePersons.length,
      pacingErrorMs: renderGate.pacingErrorMs,
      breakdown: {
        faceInferMs: activeFaceMs,
        poseInferMs: activePoseMs,
        handInferMs: activeHandMs,
        totalInferMs: compositeModelSumMs,
        compositeSumMs: compositeModelSumMs,
        workerComputeMs: workerManager.telemetry.workerComputeMs,
        roundTripMs: workerManager.telemetry.roundTripMs,
        bitmapCreationMs: workerManager.telemetry.bitmapCreationMs,
        ipcOverheadMs: workerManager.telemetry.ipcOverheadMs,
        trackingMs,
        assignmentMs,
        framingMs,
        avatarUpdateMs,
        renderMs: renderPassMs
      }
    };
    window.__morpheeMetrics = window.__morpheeDiagnostics;
  }

  // High-Resolution Frame Pipeline Profiler (PHASE 1 & 2)
  const primaryAvInstance = faceRenderer.stageManager.primaryAvatar;
  profiler.recordFrame({
    targetFps: renderScheduler.targetFps,
    rafFrequencyHz: schedTelem.rafFrequencyHz,
    schedulerSkippedFrames: renderScheduler.skippedFrames,
    schedulerRenderedFrames: renderScheduler.renderedFrames,
    pacingErrorMs: renderGate.pacingErrorMs,
    frameIntervalMs: renderGate.isDue ? renderGate.renderDeltaMs : 0,
    faceMs: faceInferMs,
    poseMs: poseInferMs,
    handsMs: handInferMs,
    trackingMs: trackingMs,
    assignmentMs: assignmentMs,
    avatarUpdateMs: avatarUpdateMs,
    expressionMs: primaryAvInstance?.lastExpressionMs || 0,
    bodyRetargetMs: primaryAvInstance?.lastBodyRetargetMs || 0,
    handRetargetMs: primaryAvInstance?.lastHandRetargetMs || 0,
    physicsMs: physicsMs,
    framingMs: framingMs,
    renderMs: renderPassMs,
    totalFrameMs: performance.now() - now
  });
  } catch (err) {
    console.error('[Morphee AI] Error in frame loop:', err);
  } finally {
    if (running) {
      requestAnimationFrame(loop);
    }
  }
}

startBtn.addEventListener('click', startCamera);
stopBtn.addEventListener('click', stopCamera);

// Expose assetManager for offline verification & diagnostics
if (typeof window !== 'undefined') {
  window.__assetManager = assetManager;
  assetManager.getStatus().then((status) => {
    console.log(`[Morphee AI] Offline asset status: ${status.isFullyOffline ? 'FULL OFFLINE READY' : 'HYBRID/ONLINE'}`, status);
  }).catch((err) => {
    console.warn('[Morphee AI] Asset status check warning:', err);
  });

  // Clean shutdown without leaked camera tracks or orphaned workers
  window.addEventListener('beforeunload', () => {
    stopCamera();
    if (workerManager && workerManager.worker) {
      try {
        workerManager.worker.terminate();
      } catch (_) {}
    }
  });

  // Window minimize/restore handling: preserve viewport and rendering
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      console.log('[Morphee AI] Window minimized / hidden — background operation active.');
    } else {
      console.log('[Morphee AI] Window restored — refreshing renderer layout.');
      if (faceRenderer) {
        faceRenderer.resize();
      }
    }
  });
}

