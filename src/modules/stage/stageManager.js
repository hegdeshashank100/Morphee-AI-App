/**
 * stageManager.js — Unified Three.js Scene, Camera, Lighting & Multi-Avatar Stage Orchestrator.
 *
 * CRITICAL ARCHITECTURAL ROLE:
 * Owns the single shared THREE.WebGLRenderer, THREE.Scene, PerspectiveCamera, OrbitControls,
 * and studio lighting rig. Coordinates rendering for one or more AvatarInstance objects in
 * a single draw pass (ZERO WebGL context duplication).
 *
 * Provides diagnostic resource introspection (renderer.info) for leak testing.
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { AvatarInstance } from './avatarInstance.js';

// ── Default Framing Configuration ──
const DEFAULT_FRAMING_CONFIG = {
  marginLeft: 0.15,
  marginRight: 0.15,
  marginTop: 0.12,
  marginBottom: 0.10,
  minFramingDelta: 0.05,
  expandLerpAlpha: 0.08,
  contractLerpAlpha: 0.03,
  contractDelayMs: 500,
  minCameraZ: 1.6,
  maxCameraZ: 8.0,
  avatarHalfWidth: 0.35,
  avatarHeight: 1.55,
  avatarBaseY: 0.60
};

// Legacy fallback URL preserved for backward compatibility with manual.js
export const DEFAULT_VRM_URL = 'https://raw.githubusercontent.com/madjin/vrm-samples/master/vroid/stable/AvatarSample_B.vrm';

export class StageManager {
  /**
   * @param {HTMLCanvasElement} canvas 
   */
  constructor(canvas) {
    this.canvas = canvas;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(30, 1, 0.05, 20);
    this.defaultCamPos = new THREE.Vector3(0, 1.28, 1.85);
    this.defaultCamTarget = new THREE.Vector3(0, 1.18, 0);
    this.camera.position.copy(this.defaultCamPos);
    this.camera.lookAt(this.defaultCamTarget);
    this.camera.updateMatrixWorld();

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance'
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 0.5;
    this.controls.maxDistance = 10.0;
    this.controls.target.copy(this.defaultCamTarget);
    this.controls.update();

    this._setupLights();
    this._setupStageEnvironment();

    // Map of active AvatarInstance objects: Map<string, AvatarInstance>
    this.avatars = new Map();
    // Map of active AvatarInstance objects by TrackID: Map<number, AvatarInstance>
    this.trackAvatars = new Map();
    this.primaryAvatar = null;

    // ─── Dynamic Auto-Fit Group Framing System ───
    this._autoFraming = true;
    this._framingConfig = { ...DEFAULT_FRAMING_CONFIG };

    // Pre-allocated scratch vectors for framing math (ZERO per-frame allocation)
    this._scratchGroupMin = new THREE.Vector3();
    this._scratchGroupMax = new THREE.Vector3();
    this._scratchGroupCenter = new THREE.Vector3();

    // Smooth camera targets
    this._targetCamPos = new THREE.Vector3().copy(this.defaultCamPos);
    this._targetCamLookAt = new THREE.Vector3().copy(this.defaultCamTarget);
    this._currentLerpAlpha = this._framingConfig.expandLerpAlpha;

    // Population tracking for hysteresis
    this._lastPopulation = 0;
    this._lastPopulationChangeMs = 0;
    this._framingDirty = false;

    // Legacy compat
    this._targetCamZ = 1.85;
    this._targetCamTargetY = 1.18;

    this._clock = new THREE.Clock();
    this._rfLast = performance.now();
    this._rfSmoothed = 0;
    this.lastRenderMs = 0;
    this.lastPhysicsMs = 0;
    this.onRenderFps = null;
    this._isLoopRunning = false;

    // External camera state (from CameraNavigator)
    this._cameraState = null;

    // Pre-allocated Set for tick loop (avoids per-frame GC)
    this._updatedAvatarsSet = new Set();

    // Pre-allocated scratch vectors for multi-avatar framing
    this._scratchGroupMin = new THREE.Vector3();
    this._scratchGroupMax = new THREE.Vector3();
    this._scratchGroupCenter = new THREE.Vector3();

    // Dynamic 3D environment state (interpolated smoothly in _tickCore)
    this._envTargetScaleX = 1.0;
    this._envTargetScaleZ = 1.0;
    this._envTargetCenterX = 0.0;
    this._envTargetGroupActive = 0.0; // 0 = solo studio, 1 = multi-person stage
    this._envCurrentGroupActive = 0.0;
    this._envCurrentCenterX = 0.0;
    this._envActiveTargets = []; // Array<{ trackId, x, z }>

    this._resizeHandler = () => this.resize();
    window.addEventListener('resize', this._resizeHandler);
  }

  _setupLights() {
    this._keyLight = new THREE.DirectionalLight(0xffffff, 1.6);
    this._keyLight.position.set(0.6, 1.6, 1);
    this.scene.add(this._keyLight);

    this._fillLight = new THREE.DirectionalLight(0x9fd8ff, 0.5);
    this._fillLight.position.set(-0.8, 1.2, 0.4);
    this.scene.add(this._fillLight);

    this._rimLight = new THREE.DirectionalLight(0x6ee7de, 0.45);
    this._rimLight.position.set(0.0, 1.65, -1.6);
    this.scene.add(this._rimLight);

    this._ambientLight = new THREE.AmbientLight(0xffffff, 0.7);
    this.scene.add(this._ambientLight);
  }

  /**
   * Builds a lightweight, translucent procedural 3D studio stage environment
   * that expands smoothly when 2+ people appear (zero external assets, zero GC).
   * @private
   */
  _setupStageEnvironment() {
    this._envDisposables = [];
    this._envGroup = new THREE.Group();
    this._envGroup.name = 'morphee_stage_env';
    this.scene.add(this._envGroup);

    // 1. Subtle circular studio floor disc (transparent so radial backdrop shines through)
    const floorGeo = new THREE.CircleGeometry(1.15, 64);
    const floorMat = new THREE.MeshBasicMaterial({
      color: 0x0f1f1d,
      transparent: true,
      opacity: 0.42,
      depthWrite: false
    });
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.rotation.x = -Math.PI * 0.5;
    floorMesh.position.y = 0.001;
    this._envGroup.add(floorMesh);
    this._envDisposables.push(floorGeo, floorMat);

    // 2. Crisp studio perimeter ring
    const ringGeo = new THREE.RingGeometry(1.11, 1.15, 64);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x4fd1c5,
      transparent: true,
      opacity: 0.28,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const ringMesh = new THREE.Mesh(ringGeo, ringMat);
    ringMesh.rotation.x = -Math.PI * 0.5;
    ringMesh.position.y = 0.003;
    this._envGroup.add(ringMesh);
    this._envRingMat = ringMat;
    this._envDisposables.push(ringGeo, ringMat);

    // 3. Subtle perspective grid for spatial depth
    const grid = new THREE.GridHelper(3.2, 12, 0x2c6b64, 0x162b29);
    grid.position.y = 0.002;
    if (Array.isArray(grid.material)) {
      grid.material.forEach((m) => {
        m.transparent = true;
        m.opacity = 0.22;
        m.depthWrite = false;
        this._envDisposables.push(m);
      });
    } else if (grid.material) {
      grid.material.transparent = true;
      grid.material.opacity = 0.22;
      grid.material.depthWrite = false;
      this._envDisposables.push(grid.material);
    }
    if (grid.geometry) this._envDisposables.push(grid.geometry);
    this._envGrid = grid;
    this._envGroup.add(grid);

    // 4. Subtle background horizon light bar (frames 1 vs 2 people cleanly in camera view)
    const backdropBarGeo = new THREE.PlaneGeometry(1.6, 0.018);
    const backdropBarMat = new THREE.MeshBasicMaterial({
      color: 0x4fd1c5,
      transparent: true,
      opacity: 0.20,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    this._envBackdropBar = new THREE.Mesh(backdropBarGeo, backdropBarMat);
    this._envBackdropBar.position.set(0, 0.85, -1.05);
    this.scene.add(this._envBackdropBar);
    this._envBackdropBarMat = backdropBarMat;
    this._envDisposables.push(backdropBarGeo, backdropBarMat);

    // 5. Soft translucent studio backdrop glow halo behind the stage
    const haloGeo = new THREE.RingGeometry(0.62, 0.65, 64);
    const haloMat = new THREE.MeshBasicMaterial({
      color: 0x4fd1c5,
      transparent: true,
      opacity: 0.14,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    this._envHalo = new THREE.Mesh(haloGeo, haloMat);
    this._envHalo.position.set(0, 1.18, -1.25);
    this.scene.add(this._envHalo);
    this._envHaloMat = haloMat;
    this._envDisposables.push(haloGeo, haloMat);

    // 6. Pre-allocated per-person halos behind each avatar (up to 8 tracks)
    const SPOT_COLORS = [0x4fd1c5, 0x9f7aea, 0xf6ad55, 0xf687b3];
    this._spotRings = [];
    for (let i = 0; i < 8; i++) {
      const sGeo = new THREE.RingGeometry(0.30, 0.315, 64);
      const sMat = new THREE.MeshBasicMaterial({
        color: SPOT_COLORS[i % SPOT_COLORS.length],
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const sMesh = new THREE.Mesh(sGeo, sMat);
      sMesh.visible = false;
      this.scene.add(sMesh);
      this._spotRings.push({ mesh: sMesh, mat: sMat, trackId: null });
      this._envDisposables.push(sGeo, sMat);
    }
  }

  /**
   * Smoothly adapts studio stage geometry, floor rings, and 3-point lighting
   * between single-person and multi-person layouts.
   * @private
   */
  _updateStageEnvironment(dt = 0.016) {
    if (!this._envGroup) return;
    const lerpAlpha = Math.min(1.0, dt * 4.5);

    this._envCurrentGroupActive += (this._envTargetGroupActive - this._envCurrentGroupActive) * lerpAlpha;
    this._envCurrentCenterX += (this._envTargetCenterX - this._envCurrentCenterX) * lerpAlpha;
    const g = this._envCurrentGroupActive;

    // Expand floor disc & grid smoothly for dual/multi-person stage
    this._envGroup.position.x = this._envCurrentCenterX;
    this._envGroup.scale.x += (this._envTargetScaleX - this._envGroup.scale.x) * lerpAlpha;
    this._envGroup.scale.z += (this._envTargetScaleZ - this._envGroup.scale.z) * lerpAlpha;
    if (this._envRingMat) {
      this._envRingMat.opacity = 0.28 + 0.16 * g;
    }

    // Widen & brighten backdrop horizon bar and framing halo
    if (this._envBackdropBar) {
      this._envBackdropBar.position.x = this._envCurrentCenterX;
      this._envBackdropBar.scale.x = 1.0 + 0.85 * g;
      if (this._envBackdropBarMat) {
        this._envBackdropBarMat.opacity = 0.18 + 0.18 * g;
      }
    }
    if (this._envHalo) {
      this._envHalo.position.x = this._envCurrentCenterX;
      this._envHalo.scale.x = 1.0 + 0.65 * g;
      this._envHalo.scale.y = 1.0 + 0.22 * g;
      if (this._envHaloMat) {
        this._envHaloMat.opacity = 0.12 * (1.0 - g);
      }
    }

    // Adaptive 3-point lighting tracks group midpoint and opens fill/rim for 2+ people
    if (this._keyLight) {
      this._keyLight.position.x = this._envCurrentCenterX + (0.6 + 0.45 * g);
      this._keyLight.intensity = 1.6 + 0.15 * g;
    }
    if (this._fillLight) {
      this._fillLight.position.x = this._envCurrentCenterX - (0.8 + 0.55 * g);
      this._fillLight.intensity = 0.5 + 0.28 * g;
    }
    if (this._rimLight) {
      this._rimLight.position.x = this._envCurrentCenterX;
      this._rimLight.intensity = 0.45 + 0.30 * g;
    }

    // Per-person halos: each track keeps its own ring and colour
    if (this._spotRings) {
      const targets = g > 0.01 ? (this._envActiveTargets || []) : [];
      for (const ring of this._spotRings) {
        if (ring.trackId !== null && !targets.some(t => t.trackId === ring.trackId) && ring.mat.opacity === 0) {
          ring.trackId = null;
          ring.mesh.visible = false;
        }
      }
      for (const t of targets) {
        if (!this._spotRings.some(r => r.trackId === t.trackId)) {
          const free = this._spotRings.find(r => r.trackId === null);
          if (free) free.trackId = t.trackId;
        }
      }
      for (const ring of this._spotRings) {
        if (ring.trackId === null) continue;
        const t = targets.find(x => x.trackId === ring.trackId);
        if (t) {
          ring.mesh.visible = true;
          ring.mesh.position.set(t.x, 1.35, (t.z || 0) - 0.4);
        }
        ring.mat.opacity += ((t ? 0.35 * g : 0) - ring.mat.opacity) * lerpAlpha;
        if (!t && ring.mat.opacity < 0.01) ring.mat.opacity = 0;
      }
    }
  }

  resize() {
    const wrap = this.canvas.parentElement;
    if (!wrap) return;
    const w = wrap.clientWidth;
    const h = wrap.clientHeight;
    if (w === 0 || h === 0) return;

    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /**
   * Dynamically adjusts renderer pixel ratio for adaptive quality scaling.
   * @param {number} maxRatio 
   */
  setPixelRatio(maxRatio = 2.0) {
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) ? window.devicePixelRatio : 2.0;
    const clamped = Math.min(dpr, maxRatio);
    if (this.renderer && typeof this.renderer.setPixelRatio === 'function') {
      this.renderer.setPixelRatio(clamped);
    }
  }

  /**
   * Toggles hardware anti-aliasing.
   * Recreates the single THREE.WebGLRenderer on the same canvas with zero resource leakage.
   * @param {boolean} enabled
   */
  setAntialiasing(enabled = true) {
    if (!this.canvas) return;
    const antialias = Boolean(enabled);
    if (this._antialiasing === antialias) return;
    this._antialiasing = antialias;

    const currentRatio = (this.renderer && typeof this.renderer.getPixelRatio === 'function') ? this.renderer.getPixelRatio() : 1;
    const width = this.canvas.parentElement ? this.canvas.parentElement.clientWidth : (this.canvas.width || 640);
    const height = this.canvas.parentElement ? this.canvas.parentElement.clientHeight : (this.canvas.height || 480);

    if (this.controls && typeof this.controls.dispose === 'function') {
      this.controls.dispose();
    }
    if (this.renderer && typeof this.renderer.dispose === 'function') {
      this.renderer.dispose();
    }

    try {
      this.renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        antialias,
        alpha: true,
        powerPreference: 'high-performance'
      });
      if (typeof this.renderer.setPixelRatio === 'function') {
        this.renderer.setPixelRatio(currentRatio);
      }
      if (typeof this.renderer.setSize === 'function') {
        this.renderer.setSize(width, height, false);
      }
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;

      if (typeof OrbitControls !== 'undefined') {
        this.controls = new OrbitControls(this.camera, this.renderer.domElement);
        this.controls.enableDamping = true;
        this.controls.dampingFactor = 0.08;
        this.controls.minDistance = 0.5;
        this.controls.maxDistance = 10.0;
        this.controls.target.copy(this.defaultCamTarget);
      }
    } catch (err) {
      // Headless / Node environment without WebGL canvas context
      this.renderer = {
        domElement: this.canvas,
        pixelRatio: currentRatio,
        antialias,
        setSize: () => { },
        setPixelRatio: (r) => { this.renderer.pixelRatio = r; },
        getPixelRatio: () => this.renderer.pixelRatio,
        render: () => { },
        dispose: () => { this.renderer.disposed = true; }
      };
    }
  }

  /**
   * Loads or switches the primary avatar.
   * Disposes the previous primary avatar cleanly before loading the new one.
   * @param {string} [url] 
   * @returns {Promise<number>} expression count
   */
  async loadPrimaryAvatar(url = DEFAULT_VRM_URL) {
    // 1. If an existing primary avatar exists, clean it up completely
    if (this.primaryAvatar) {
      this.removeAvatar(this.primaryAvatar.id);
      this.primaryAvatar = null;
    }

    // 2. Create a new isolated AvatarInstance
    const newAvatar = new AvatarInstance('primary', 'Primary Avatar');
    const count = await newAvatar.load(url);

    // 3. Attach into the shared Three.js scene
    this.addAvatar(newAvatar);
    this.primaryAvatar = newAvatar;

    return count;
  }

  /**
   * Sets the primary avatar without disposing it directly (allowing cache management).
   * @param {AvatarInstance} avatar 
   */
  setPrimaryAvatar(avatar) {
    if (this.primaryAvatar && this.primaryAvatar !== avatar) {
      if (this.primaryAvatar.vrm?.scene) {
        this.scene.remove(this.primaryAvatar.vrm.scene);
      }
      this.avatars.delete(this.primaryAvatar.id);
    }
    this.addAvatar(avatar);
    this.primaryAvatar = avatar;
  }

  /**
   * Adds an AvatarInstance into the shared Three.js scene.
   * @param {AvatarInstance} avatar 
   */
  addAvatar(avatar) {
    if (!avatar?.vrm?.scene) return;
    if (!this.scene.children.includes(avatar.vrm.scene)) {
      this.scene.add(avatar.vrm.scene);
    }
    this.avatars.set(avatar.id, avatar);
  }

  /**
   * Removes and completely disposes an AvatarInstance from the stage.
   * @param {string} avatarId 
   */
  removeAvatar(avatarId) {
    const avatar = this.avatars.get(avatarId);
    if (!avatar) return;

    if (avatar.vrm?.scene) {
      this.scene.remove(avatar.vrm.scene);
    }
    avatar.dispose();
    this.avatars.delete(avatarId);

    if (this.primaryAvatar?.id === avatarId) {
      this.primaryAvatar = null;
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // MULTI-AVATAR TRACK MANAGEMENT & POSITIONING
  // ─────────────────────────────────────────────────────────────────────────
  /**
   * Associates an AvatarInstance with a persistent TrackID on the shared stage.
   * @param {number} trackId 
   * @param {AvatarInstance} avatar 
   */
  addTrackAvatar(trackId, avatar) {
    if (!avatar?.vrm?.scene) return;

    // Detach any previous avatar for this track
    const existing = this.trackAvatars.get(trackId);
    if (existing && existing !== avatar) {
      if (existing.vrm?.scene) {
        this.scene.remove(existing.vrm.scene);
      }
      this.trackAvatars.delete(trackId);
      this.avatars.delete(`track_${trackId}`);
    }

    if (!this.scene.children.includes(avatar.vrm.scene)) {
      this.scene.add(avatar.vrm.scene);
    }
    avatar.visible = true;
    if (typeof avatar.resetTorsoCalibration === 'function') {
      avatar.resetTorsoCalibration();
    }
    this.trackAvatars.set(trackId, avatar);
    this.avatars.set(`track_${trackId}`, avatar);

    if (!this.primaryAvatar) {
      this.primaryAvatar = avatar;
    }
  }

  /**
   * Removes an AvatarInstance for a TrackID from the active stage.
   * Does NOT force-destroy VRM if it is managed by AvatarCache.
   * @param {number} trackId 
   * @returns {AvatarInstance|null}
   */
  removeTrackAvatar(trackId) {
    const avatar = this.trackAvatars.get(trackId);
    if (!avatar) return null;

    if (avatar.vrm?.scene) {
      this.scene.remove(avatar.vrm.scene);
      avatar.visible = false;
    }
    this.trackAvatars.delete(trackId);
    this.avatars.delete(`track_${trackId}`);

    if (this.primaryAvatar === avatar) {
      this.primaryAvatar = this.trackAvatars.values().next().value || null;
    }

    return avatar;
  }

  /**
   * Retrieves AvatarInstance for a persistent TrackID.
   * @param {number} trackId 
   * @returns {AvatarInstance|null}
   */
  getAvatarForTrack(trackId) {
    return this.trackAvatars.get(trackId) ?? null;
  }

  /**
   * Sets dynamic framing configuration.
   * @param {Object} config - Partial framing configuration to merge
   */
  setFramingConfig(config = {}) {
    Object.assign(this._framingConfig, config);
  }

  /**
   * Returns a copy of the current framing configuration.
   * @returns {Object}
   */
  getFramingConfig() {
    return { ...this._framingConfig };
  }

  /**
   * Returns the current dynamic framing state for telemetry and testing.
   * @returns {Object}
   */
  getFramingState() {
    return {
      targetCamPos: { x: this._targetCamPos.x, y: this._targetCamPos.y, z: this._targetCamPos.z },
      targetCamLookAt: { x: this._targetCamLookAt.x, y: this._targetCamLookAt.y, z: this._targetCamLookAt.z },
      targetCamZ: this._targetCamZ,
      autoFraming: this._autoFraming,
      currentLerpAlpha: this._currentLerpAlpha,
      lastPopulation: this._lastPopulation
    };
  }

  /**
   * Updates multi-avatar horizontal stage positioning, collision avoidance,
   * and dynamic auto-fit group framing.
   *
   * Maps physical tracked position into Three.js stage coordinates with smooth EMA.
   * Computes group bounding box and required camera distance to fit all avatars.
   *
   * @param {Array<Object>} trackedPersons - Surviving tracked persons from PersonTracker
   * @param {'auto'|'multi'|'single'} [trackingMode='auto']
   */
  updateTrackPositions(trackedPersons = [], trackingMode = 'auto') {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const persons = Array.isArray(trackedPersons) ? trackedPersons : [];
    const activePersons = persons.filter(
      p => p && (p.state === 'TRACKED' || p.state === 'INIT' || p.state === 'REACQUIRED' || p.state === 'COASTING')
    );

    const activeAvatars = [];
    for (const p of activePersons) {
      const av = this.trackAvatars.get(p.trackId);
      if (av && av.isLoaded) {
        activeAvatars.push({ person: p, avatar: av });
      }
    }

    const count = activeAvatars.length;
    const cfg = { ...DEFAULT_FRAMING_CONFIG, ...(this._framingConfig || {}) };

    if (!this.defaultCamPos) {
      this.defaultCamPos = new THREE.Vector3(0, 1.28, 1.85);
    }
    if (!this.defaultCamTarget) {
      this.defaultCamTarget = new THREE.Vector3(0, 1.18, 0);
    }
    if (!this._targetCamPos) {
      this._targetCamPos = new THREE.Vector3().copy(this.defaultCamPos);
    }
    if (!this._targetCamLookAt) {
      this._targetCamLookAt = new THREE.Vector3().copy(this.defaultCamTarget);
    }
    if (!this._scratchGroupMin) {
      this._scratchGroupMin = new THREE.Vector3();
      this._scratchGroupMax = new THREE.Vector3();
      this._scratchGroupCenter = new THREE.Vector3();
    }

    // ── Population change detection for hysteresis ──
    if (count !== (this._lastPopulation ?? 0)) {
      const prevPop = this._lastPopulation ?? 0;
      const expanding = count > prevPop;
      this._lastPopulationChangeMs = now;
      this._lastPopulation = count;
      // Use fast alpha for expansion, slow for contraction
      this._currentLerpAlpha = expanding ? cfg.expandLerpAlpha : cfg.contractLerpAlpha;
      this._framingDirty = true;

      // When transitioning between solo and multi-person, resume auto-framing unless user orbited
      if (this._cameraState && this._cameraState.mode === 'MANUAL') {
        const hasOrbited = Math.abs(this._cameraState.orbitYaw || 0) > 0.05 ||
          Math.abs(this._cameraState.orbitPitch || 0) > 0.05;
        const hasZoomed = Math.abs((this._cameraState.zoom ?? 1) - 1) > 0.05;
        if (trackingMode !== 'single' && !hasOrbited && !hasZoomed &&
          ((prevPop <= 1 && count >= 2) || (prevPop >= 2 && count <= 1))) {
          this._cameraState.setAuto();
        }
      }
    }

    // ── Single-Person Mode or Single Avatar active ──
    if (count <= 1 || trackingMode === 'single') {
      const primary = activeAvatars[0]?.avatar || this.primaryAvatar;
      if (primary) {
        primary.visible = true;
        // Smoothly return to center stage (0, 0, 0)
        const curX = primary.stagePosition.x;
        const newX = curX * 0.85; // Exponential decay to 0
        primary.setStagePosition(newX, 0, primary.stagePosition.z * 0.85);
      }
      if (trackingMode === 'single') {
        for (let i = 1; i < activeAvatars.length; i++) {
          activeAvatars[i].avatar.visible = false;
        }
      }
      // Single-person environment & framing: compact centered stage
      this._envTargetGroupActive = 0.0;
      this._envTargetScaleX = 1.0;
      this._envTargetScaleZ = 1.0;
      this._envTargetCenterX = 0.0;
      this._envActiveTargets = primary
        ? [{ trackId: activeAvatars[0]?.person?.trackId ?? 1, x: primary.stagePosition.x, z: primary.stagePosition.z }]
        : [];
      this._targetCamPos.set(this.defaultCamPos.x, this.defaultCamPos.y, this.defaultCamPos.z);
      this._targetCamLookAt.set(this.defaultCamTarget.x, this.defaultCamTarget.y, this.defaultCamTarget.z);
      this._targetCamZ = this.defaultCamPos.z;
      return;
    }

    // ── Restore visibility for all active avatars in multi / auto mode ──
    for (const item of activeAvatars) {
      item.avatar.visible = true;
    }

    // ── Multi-Avatar Mode: Layout based on physical horizontal position ──
    // Synchronize with mirrored camera: left on camera corresponds to left on stage (-X)
    const SPREAD_FACTOR = count === 2 ? 1.55 : 2.1;
    const MIN_SEPARATION = count === 2 ? 0.68 : 0.58;
    const MAX_PAIR_SEPARATION = 1.05;

    // Face size is a rough depth cue: the largest face is the nearest person
    const nearest = Math.max(...activeAvatars.map(i => i.person.scale || 0), 0.001);

    const items = activeAvatars.map(item => {
      const mirroredScreenX = 1.0 - item.person.centroid.x;
      const rawX = (mirroredScreenX - 0.5) * SPREAD_FACTOR;
      return {
        trackId: item.person.trackId,
        avatar: item.avatar,
        targetX: rawX,
        targetZ: -Math.min(0.6, Math.max(0, 1 - (item.person.scale || nearest) / nearest))
      };
    });

    items.sort((a, b) => a.targetX - b.targetX);

    // Collision avoidance relaxation passes (15 passes ensure complete multi-body convergence)
    for (let pass = 0; pass < 15; pass++) {
      for (let i = 0; i < items.length - 1; i++) {
        const a = items[i];
        const b = items[i + 1];
        const dist = b.targetX - a.targetX;
        if (dist < MIN_SEPARATION) {
          const overlap = (MIN_SEPARATION - dist) * 0.5;
          a.targetX -= overlap;
          b.targetX += overlap;
        }
      }
    }

    // Keep 2-person pairs comfortably close and balanced around stage center
    if (items.length === 2) {
      const dist = items[1].targetX - items[0].targetX;
      if (dist > MAX_PAIR_SEPARATION) {
        const excess = (dist - MAX_PAIR_SEPARATION) * 0.5;
        items[0].targetX += excess;
        items[1].targetX -= excess;
      }
      const pairMid = (items[0].targetX + items[1].targetX) * 0.5;
      const centerShift = pairMid * 0.72;
      items[0].targetX -= centerShift;
      items[1].targetX -= centerShift;
    }

    // Smoothly apply position via EMA
    let minStageX = Infinity;
    let maxStageX = -Infinity;
    for (const item of items) {
      const curX = item.avatar.stagePosition.x;
      const smoothedX = curX * 0.82 + item.targetX * 0.18;
      item.avatar.setStagePosition(smoothedX, 0, item.avatar.stagePosition.z * 0.9 + item.targetZ * 0.1);
      if (smoothedX < minStageX) minStageX = smoothedX;
      if (smoothedX > maxStageX) maxStageX = smoothedX;
    }

    // Expand 3D stage environment to frame the group
    const span = Math.max(0.7, maxStageX - minStageX);
    this._envTargetGroupActive = 1.0;
    this._envTargetCenterX = (minStageX + maxStageX) * 0.5;
    this._envTargetScaleX = Math.max(1.45, Math.min(2.6, 1.0 + span * 0.82));
    this._envTargetScaleZ = 1.15;
    this._envActiveTargets = items.map(it => ({
      trackId: it.trackId,
      x: it.avatar.stagePosition.x,
      z: it.avatar.stagePosition.z
    }));

    // ── Dynamic Auto-Fit Group Framing ──
    this._computeGroupFraming(items, count, now);
  }

  /**
   * Projects an avatar's head anchor into screen space (pixels) for 2D floating stage labels.
   * @param {number} trackId
   * @returns {{ x: number, y: number, visible: boolean } | null}
   */
  getAvatarScreenPosition(trackId) {
    const avatar = this.trackAvatars.get(trackId);
    if (!avatar || !avatar.isLoaded || !avatar.visible || !this.renderer || !this.camera) {
      return null;
    }

    if (!this._scratchProjVec) {
      this._scratchProjVec = new THREE.Vector3();
    }

    // Anchor point: top of avatar head in 3D world space
    const headBone = avatar.headBone || avatar.bones?.head || avatar.vrm?.humanoid?.getNormalizedBoneNode('head');
    let headY = 1.68;
    if (headBone) {
      headY = (headBone.position?.y || 1.45) + 0.28;
    }
    this.camera.updateMatrixWorld();
    this._scratchProjVec.set(avatar.stagePosition.x, avatar.stagePosition.y + headY, avatar.stagePosition.z);
    this._scratchProjVec.project(this.camera);

    // Behind camera check
    if (this._scratchProjVec.z > 1.0) {
      return null;
    }

    const domEl = this.renderer.domElement;
    if (!domEl) return null;
    const w = domEl.clientWidth || domEl.width || 640;
    const h = domEl.clientHeight || domEl.height || 480;

    const screenX = (this._scratchProjVec.x * 0.5 + 0.5) * w;
    const screenY = (-(this._scratchProjVec.y * 0.5) + 0.5) * h;

    return {
      x: screenX,
      y: screenY,
      visible: true
    };
  }

  /**
   * Computes group bounding box and required camera position to fit all avatars.
   * Uses pre-allocated scratch vectors for zero GC pressure.
   * @private
   */
  _computeGroupFraming(items, count, now) {
    const cfg = { ...DEFAULT_FRAMING_CONFIG, ...(this._framingConfig || {}) };

    // Compute group bounding box from avatar stage positions + visual extent
    const gMin = this._scratchGroupMin || new THREE.Vector3();
    const gMax = this._scratchGroupMax || new THREE.Vector3();
    const gCenter = this._scratchGroupCenter || new THREE.Vector3();

    gMin.set(Infinity, Infinity, 0);
    gMax.set(-Infinity, -Infinity, 0);

    for (const item of items) {
      const pos = item.avatar.stagePosition;
      const left = pos.x - cfg.avatarHalfWidth;
      const right = pos.x + cfg.avatarHalfWidth;
      const bottom = pos.y + cfg.avatarBaseY;
      // Use the avatar's real head height; the fixed value is only a fallback
      const head = item.avatar.headBone;
      if (head && !this._scratchHead) this._scratchHead = new THREE.Vector3();
      const top = head
        ? head.getWorldPosition(this._scratchHead).y + 0.22 // skull and hair above the head bone
        : pos.y + cfg.avatarHeight;

      if (left < gMin.x) gMin.x = left;
      if (right > gMax.x) gMax.x = right;
      if (bottom < gMin.y) gMin.y = bottom;
      if (top > gMax.y) gMax.y = top;
    }

    // Frame head to waist from the tallest head, so height differences don't push the camera back
    gMin.y = gMax.y - 0.95;

    // Group center
    gCenter.x = (gMin.x + gMax.x) * 0.5;
    gCenter.y = (gMin.y + gMax.y) * 0.5;

    // Group extent with safe margins
    const groupWidth = (gMax.x - gMin.x) * (1.0 + cfg.marginLeft + cfg.marginRight);
    const groupHeight = (gMax.y - gMin.y) * (1.0 + cfg.marginTop + cfg.marginBottom);

    // Required camera Z distance to fit group in view frustum
    const fov = this.camera?.fov || 30;
    const fovRad = fov * (Math.PI / 180);
    const aspect = this.camera?.aspect || 1;

    // Distance needed for vertical fit
    const distForHeight = (groupHeight * 0.5) / Math.tan(fovRad * 0.5);
    // Distance needed for horizontal fit
    const distForWidth = (groupWidth * 0.5) / (Math.tan(fovRad * 0.5) * aspect);

    let requiredZ = Math.max(distForHeight, distForWidth);
    // Give multi-person scenes comfortable horizontal & vertical breathing room above HUD cards
    if (count >= 2) {
      requiredZ = Math.max(requiredZ * 1.12, 2.35);
    }
    requiredZ = Math.max(cfg.minCameraZ, Math.min(cfg.maxCameraZ, requiredZ));

    const defCamY = this.defaultCamPos?.y ?? 1.28;
    const defTgtY = this.defaultCamTarget?.y ?? 1.18;

    // Target camera position: centered on group, at required distance
    const newTargetX = gCenter.x;
    // Anchor the view to the tallest head, leaving room for the top HUD bar
    const halfViewH = requiredZ * Math.tan(fovRad * 0.5);
    const lookY = gMax.y + 0.16 - halfViewH;
    const newTargetY = lookY + (defCamY - defTgtY);
    const newTargetZ = requiredZ;

    // Target look-at: group center vertically, preserve X centering
    const newLookAtX = gCenter.x;
    const newLookAtY = lookY;

    // ── Hysteresis: only update if framing change exceeds threshold ──
    const curZ = this._targetCamPos?.z ?? (this.defaultCamPos?.z ?? 0.9);
    const curX = this._targetCamPos?.x ?? (this.defaultCamPos?.x ?? 0);
    const deltaZ = Math.abs(newTargetZ - curZ);
    const deltaX = Math.abs(newTargetX - curX);

    // For contraction, apply delay
    const isContracting = newTargetZ < curZ;
    if (isContracting) {
      const elapsed = now - (this._lastPopulationChangeMs ?? 0);
      if (elapsed < cfg.contractDelayMs) {
        // Don't contract yet — hold current framing
        return;
      }
      this._currentLerpAlpha = cfg.contractLerpAlpha;
    }

    const deltaY = Math.abs(newTargetY - (this._targetCamPos?.y ?? defCamY));

    if (deltaY > cfg.minFramingDelta || deltaZ > cfg.minFramingDelta || deltaX > cfg.minFramingDelta || this._framingDirty) {
      if (!this._targetCamPos) this._targetCamPos = new THREE.Vector3();
      if (!this._targetCamLookAt) this._targetCamLookAt = new THREE.Vector3();
      this._targetCamPos.set(newTargetX, newTargetY, newTargetZ);
      this._targetCamLookAt.set(newLookAtX, newLookAtY, 0);
      this._targetCamZ = newTargetZ;
      this._framingDirty = false;
    }
  }

  resetView() {
    this.camera.position.copy(this.defaultCamPos);
    this.controls.target.copy(this.defaultCamTarget);
    this.controls.update();
  }

  /**
   * Resets camera framing, dynamic studio environment, lights, halo rings,
   * and primary avatar stage position back to clean solo defaults.
   */
  resetEnvironment() {
    if (this._cameraState && typeof this._cameraState.reset === 'function') {
      this._cameraState.reset();
    }

    if (this.defaultCamPos) {
      if (this._targetCamPos) this._targetCamPos.copy(this.defaultCamPos);
      if (this.camera?.position) this.camera.position.copy(this.defaultCamPos);
      this._targetCamZ = this.defaultCamPos.z;
    }
    if (this.defaultCamTarget) {
      if (this._targetCamLookAt) this._targetCamLookAt.copy(this.defaultCamTarget);
      if (this.controls?.target) this.controls.target.copy(this.defaultCamTarget);
    }
    if (this.controls && typeof this.controls.update === 'function') {
      this.controls.update();
    }

    this._lastPopulation = 0;
    this._framingDirty = true;

    this._envTargetScaleX = 1.0;
    this._envTargetScaleZ = 1.0;
    this._envTargetCenterX = 0.0;
    this._envTargetGroupActive = 0.0;
    this._envCurrentGroupActive = 0.0;
    this._envCurrentCenterX = 0.0;
    this._envActiveTargets = [];

    if (this._envGroup) {
      this._envGroup.position.x = 0;
      this._envGroup.scale.set(1, 1, 1);
    }
    if (this._envRingMat) this._envRingMat.opacity = 0.28;
    if (this._envBackdropBar) {
      this._envBackdropBar.position.x = 0;
      this._envBackdropBar.scale.x = 1.0;
      if (this._envBackdropBarMat) this._envBackdropBarMat.opacity = 0.18;
    }
    if (this._envHalo) {
      this._envHalo.position.x = 0;
      this._envHalo.scale.set(1, 1, 1);
      if (this._envHaloMat) this._envHaloMat.opacity = 0.12;
    }
    if (this._keyLight) {
      this._keyLight.position.x = 0.6;
      this._keyLight.intensity = 1.6;
    }
    if (this._fillLight) {
      this._fillLight.position.x = -0.8;
      this._fillLight.intensity = 0.5;
    }
    if (this._rimLight) {
      this._rimLight.position.x = 0.0;
      this._rimLight.intensity = 0.45;
    }
    if (Array.isArray(this._spotRings)) {
      for (const ring of this._spotRings) {
        ring.trackId = null;
        if (ring.mat) ring.mat.opacity = 0;
        if (ring.mesh) ring.mesh.visible = false;
      }
    }

    if (this.primaryAvatar && typeof this.primaryAvatar.setStagePosition === 'function') {
      this.primaryAvatar.setStagePosition(0, 0, 0);
    }
  }

  /**
   * Connects an external camera state object (from CameraNavigator).
   * When cameraState.mode === 'MANUAL', the render loop reads desired
   * camera position from cameraState instead of auto-framing.
   * @param {Object|null} state
   */
  setCameraState(state) {
    this._cameraState = state || null;
  }

  /**
   * Returns live WebGL resource information from Three.js renderer.
   * Used for memory profiling and leak verification.
   */
  getResourceInfo() {
    return {
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
      calls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      activeAvatars: this.trackAvatars.size || this.avatars.size
    };
  }

  /**
   * Performs a single render pass with the active camera and scene.
   */
  render() {
    if (this.renderer && this.scene && this.camera) {
      const t0 = performance.now();
      this.renderer.render(this.scene, this.camera);
      this.lastRenderMs = performance.now() - t0;
    }
  }

  setScheduler(scheduler) {
    this._scheduler = scheduler || null;
  }

  startRenderLoop() {
    if (this._isLoopRunning) return;
    this._isLoopRunning = true;

    const tick = () => {
      if (!this._isLoopRunning) return;
      requestAnimationFrame(tick);
      if (this._scheduler) {
        const gate = this._scheduler.checkRenderDue();
        if (gate.isDue) {
          this._tickCore();
        }
      } else {
        this._tickCore();
      }
    };

    tick();
  }

  stopRenderLoop() {
    this._isLoopRunning = false;
  }

  /**
   * Performs a single tick: camera lerp, VRM updates, render.
   * Called from the standalone RAF loop OR from main.js unified loop.
   * When main.js calls this, it should first stop the standalone loop.
   */
  tickOnce() {
    this._tickCore();
  }

  /**
   * Core tick logic — shared between standalone RAF and unified mode.
   * @private
   */
  _tickCore() {
    const delta = this._clock.getDelta();
    // Clamp delta to prevent physics explosion after tab-switch or frame spike
    const clampedDelta = Math.min(delta, 0.05); // Max 50ms = 20fps minimum

    this.controls.update();

    // Camera auto-framing smooth lerp (position + look-at)
    const cs = this._cameraState;
    if (cs && cs.mode === 'MANUAL') {
      const desired = cs.getDesiredCamPos();
      const target = cs.getDesiredCamTarget();
      const alpha = 0.07;
      this.camera.position.x += (desired.x - this.camera.position.x) * alpha;
      this.camera.position.y += (desired.y - this.camera.position.y) * alpha;
      this.camera.position.z += (desired.z - this.camera.position.z) * alpha;
      this.controls.target.x += (target.x - this.controls.target.x) * alpha;
      this.controls.target.y += (target.y - this.controls.target.y) * alpha;
      this.controls.target.z += (target.z - this.controls.target.z) * alpha;
    } else if (this._autoFraming) {
      const alpha = this._currentLerpAlpha || 0.06;
      this.camera.position.x += (this._targetCamPos.x - this.camera.position.x) * alpha;
      this.camera.position.y += (this._targetCamPos.y - this.camera.position.y) * alpha * 0.5;
      this.camera.position.z += (this._targetCamPos.z - this.camera.position.z) * alpha;
      this.controls.target.x += (this._targetCamLookAt.x - this.controls.target.x) * alpha;
      this.controls.target.y += (this._targetCamLookAt.y - this.controls.target.y) * alpha * 0.5;
      this.controls.target.z += (this._targetCamLookAt.z - this.controls.target.z) * alpha;
    }

    // Update dynamic 3D stage environment (floor expansion, spotlight rings, lighting)
    this._updateStageEnvironment(clampedDelta);

    // Update VRM spring-bone physics for all active avatars
    // Pre-allocated Set avoids per-frame GC (ROOT CAUSE #5)
    const tPhysics0 = performance.now();
    this._updatedAvatarsSet.clear();
    for (const avatar of this.trackAvatars.values()) {
      avatar.update(clampedDelta);
      this._updatedAvatarsSet.add(avatar);
    }
    for (const avatar of this.avatars.values()) {
      if (!this._updatedAvatarsSet.has(avatar)) {
        avatar.update(clampedDelta);
      }
    }
    this.lastPhysicsMs = performance.now() - tPhysics0;

    // Single unified render pass for all avatars
    const tRender0 = performance.now();
    this.renderer.render(this.scene, this.camera);
    this.lastRenderMs = performance.now() - tRender0;
    this._trackFps();
  }

  _trackFps() {
    const now = performance.now();
    const dt = now - this._rfLast;
    this._rfLast = now;
    if (dt <= 0) return;

    const inst = 1000 / dt;
    this._rfSmoothed = this._rfSmoothed ? this._rfSmoothed * 0.9 + inst * 0.1 : inst;
    if (this.onRenderFps) {
      this.onRenderFps(this._rfSmoothed);
    }
  }

  dispose() {
    this.stopRenderLoop();
    window.removeEventListener('resize', this._resizeHandler);

    // Dispose all active avatars
    for (const avatar of this.trackAvatars.values()) {
      if (avatar.vrm?.scene) {
        this.scene.remove(avatar.vrm.scene);
      }
      avatar.dispose();
    }
    this.trackAvatars.clear();

    for (const avatar of this.avatars.values()) {
      if (avatar.vrm?.scene) {
        this.scene.remove(avatar.vrm.scene);
      }
      avatar.dispose();
    }
    this.avatars.clear();
    this.primaryAvatar = null;

    if (Array.isArray(this._envDisposables)) {
      for (const res of this._envDisposables) {
        if (res && typeof res.dispose === 'function') res.dispose();
      }
      this._envDisposables = [];
    }
    if (this._envGroup) this.scene.remove(this._envGroup);
    if (this._envBackdropBar) this.scene.remove(this._envBackdropBar);
    if (this._envHalo) this.scene.remove(this._envHalo);
    if (Array.isArray(this._spotRings)) {
      for (const r of this._spotRings) this.scene.remove(r.mesh);
      this._spotRings = [];
    }

    this.controls.dispose();
    this.renderer.dispose();
  }
}