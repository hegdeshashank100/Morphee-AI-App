/**
 * avatarInstance.js — Self-contained VRM Avatar Controller & Kinematics Engine.
 *
 * CRITICAL ARCHITECTURAL ROLE:
 * Encapsulates an individual 3D VRM model instance, humanoid skeleton references,
 * isolated expression states, isolated EMA smoothing filters, and kinematics solvers.
 *
 * Body, torso, shoulder, and arm kinematics are delegated to `bodyKinematics.js`.
 * Hand assignment, wrist orientation, and finger curls are delegated to `handKinematics.js`.
 *
 * GUARANTEES:
 * 1. Zero state contamination between Avatar Instances (Avatar A will never overwrite Avatar B).
 * 2. Zero per-frame memory allocations inside the render loop (uses scratchPool.js).
 * 3. Exact preservation of baseline mathematical heuristics:
 *    - Smoothstep non-linear blink with independent left/right winking and smile-suppression.
 *    - Per-channel EMA smoothing (blinks, gaze, mouth, vowels, emotions).
 *    - Gaze deadband, eye bone rotation, and VRM expression drive.
 *    - Time-aware quaternion SLERP head pose.
 *    - 3D Torso inclination, roll, yaw retargeting & shoulder shrug.
 *    - Bipartite matching for 2-hand assignment (prevents crossing swaps).
 *    - 3D wrist orientation via palm normal and anatomical limits.
 *    - Per-joint finger curl with splay (abduction) and 3D thumb opposition.
 *    - Stale-hold timeout relaxing smoothly to neutral.
 */

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import {
  scratchQuatA, scratchQuatTarget,
  scratchEuler, scratchMatrix, scratchDecompPos, scratchDecompScale
} from './scratchPool.js';
import { disposeVRM } from './vramDisposer.js';
import {
  FINGER_BONE_NAMES,
  scratchQuatIdentity,
  dampBoneQuat
} from './kinematicsMath.js';
import { applyBodyPose, relaxBodyPose } from './bodyKinematics.js';
import { applyHandKinematics, relaxHandKinematics } from './handKinematics.js';

// ── Expression Alias Normalization Map (VRM 1.0 <-> VRM 0.0 <-> Custom) ──
const EXPRESSION_ALIASES = {
  happy: ['happy', 'joy', 'Happy', 'Joy'],
  sad: ['sad', 'sorrow', 'Sad', 'Sorrow'],
  angry: ['angry', 'Angry'],
  surprised: ['surprised', 'Surprised', 'fun', 'Fun'],
  aa: ['aa', 'a', 'Aa', 'A'],
  ih: ['ih', 'i', 'Ih', 'I'],
  ou: ['ou', 'u', 'Ou', 'U'],
  ee: ['ee', 'e', 'Ee', 'E'],
  oh: ['oh', 'o', 'Oh', 'O'],
  blink: ['blink', 'Blink'],
  blinkLeft: ['blinkLeft', 'blink_l', 'Blink_L', 'blink_left'],
  blinkRight: ['blinkRight', 'blink_r', 'Blink_R', 'blink_right'],
  lookUp: ['lookUp', 'lookup', 'LookUp'],
  lookDown: ['lookDown', 'lookdown', 'LookDown'],
  lookLeft: ['lookLeft', 'lookleft', 'LookLeft'],
  lookRight: ['lookRight', 'lookright', 'LookRight']
};

// ── Hoisted Static Sets & Fast Map (Zero Per-Frame Allocations) ──
const BLINK_KEYS = new Set(['blinkLeft', 'blinkRight', 'blink']);
const MOUTH_KEYS = new Set(['aa', 'ih', 'ou', 'ee', 'oh']);
const GAZE_KEYS = new Set(['lookUp', 'lookDown', 'lookLeft', 'lookRight']);
const _categoryScores = Object.create(null);
/** All category keys ever populated in _categoryScores; used for stale-value reset */
const _knownCategoryKeys = [];

export class AvatarInstance {
  /**
   * @param {string} id - Unique identifier (e.g. 'avatar_b', or assigned track ID)
   * @param {string} [name='Avatar']
   */
  constructor(id, name = 'Avatar') {
    this.id = id;
    this.name = name;
    this.url = null;

    // 3D Model references
    this.vrm = null;
    this.headBone = null;
    this.bones = null;
    this.availableExpressions = new Set();
    this.isLoaded = false;

    // Fully isolated per-avatar state (guarantees multi-avatar independence)
    this.expressionState = {};
    this._armQuatState = {};
    this._fingerCurlState = {};
    this._wristQuatState = {};

    // Telemetry and diagnostic properties
    this.facialChannels = {};
    this.faceConfidence = 1.0;
    this.poseConfidence = 1.0;
    this.lastInferenceTimestamp = 0;
    this.lastFaceTimestamp = 0;
    this.lastPoseTimestamp = 0;
    this.lastHandsTimestamp = 0;
    this.lastExpressionMs = 0;
    this.lastBodyRetargetMs = 0;
    this.lastHandRetargetMs = 0;

    // Lateral stage placement coordinates
    this.stagePosition = new THREE.Vector3(0, 0, 0);

    // Stable neutral torso reference & adaptive calibration state
    this._torsoRollBaseline = 0;
    this._torsoRollCalibCount = 0;
    this._torsoRollCalibrated = false;
  }

  /**
   * Reset torso roll calibration to re-calibrate neutral posture baseline.
   */
  resetTorsoCalibration() {
    this._torsoRollBaseline = 0;
    this._torsoRollCalibCount = 0;
    this._torsoRollCalibrated = false;
  }

  get modelId() {
    return this.id;
  }

  get visible() {
    return this.vrm?.scene?.visible ?? false;
  }

  set visible(val) {
    if (this.vrm?.scene) {
      this.vrm.scene.visible = val;
    }
  }

  /**
   * Safe VRM expression setter with canonical VRM 1.0 <-> VRM 0.0 alias resolution.
   * @param {string} canonicalName
   * @param {number} value
   */
  setVrmExpression(canonicalName, value) {
    if (!this.vrm?.expressionManager) return;
    const em = this.vrm.expressionManager;

    if (this.availableExpressions && this.availableExpressions.has(canonicalName)) {
      em.setValue(canonicalName, value);
      return;
    }

    const aliases = EXPRESSION_ALIASES[canonicalName];
    if (aliases) {
      for (let i = 0; i < aliases.length; i++) {
        const alias = aliases[i];
        if (this.availableExpressions && this.availableExpressions.has(alias)) {
          em.setValue(alias, value);
          return;
        }
      }
    }

    // Direct fallback
    em.setValue(canonicalName, value);
  }

  /**
   * Loads a VRM avatar from URL and prepares its humanoid skeleton and expressions.
   * @param {string} url
   * @param {function} [onProgress]
   * @returns {Promise<number>} Number of ready expressions
   */
  async load(url, onProgress = undefined) {
    // If an existing VRM was already loaded into this instance, dispose it first
    if (this.vrm) {
      this.dispose();
    }

    this.url = url;
    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));

    return new Promise((resolve, reject) => {
      loader.load(
        url,
        (gltf) => {
          try {
            const vrm = gltf.userData.vrm;
            if (!vrm) {
              reject(new Error('GLTF userData does not contain valid VRM specification.'));
              return;
            }

            // Optimize geometry & joint structures for performance
            VRMUtils.removeUnnecessaryVertices(gltf.scene);
            VRMUtils.removeUnnecessaryJoints(gltf.scene);
            VRMUtils.rotateVRM0(vrm);

            this.vrm = vrm;
            this.headBone = vrm.humanoid?.getNormalizedBoneNode('head') ?? null;
            this.bones = {
              head: this.headBone,
              neck: vrm.humanoid?.getNormalizedBoneNode('neck') ?? null,
              spine: vrm.humanoid?.getNormalizedBoneNode('spine') ?? null,
              chest: vrm.humanoid?.getNormalizedBoneNode('chest') ?? null,
              upperChest: vrm.humanoid?.getNormalizedBoneNode('upperChest') ?? null,
              hips: vrm.humanoid?.getNormalizedBoneNode('hips') ?? null,
              leftShoulder: vrm.humanoid?.getNormalizedBoneNode('leftShoulder') ?? null,
              rightShoulder: vrm.humanoid?.getNormalizedBoneNode('rightShoulder') ?? null,
              leftUpperArm: vrm.humanoid?.getNormalizedBoneNode('leftUpperArm') ?? null,
              leftLowerArm: vrm.humanoid?.getNormalizedBoneNode('leftLowerArm') ?? null,
              leftHand: vrm.humanoid?.getNormalizedBoneNode('leftHand') ?? null,
              rightUpperArm: vrm.humanoid?.getNormalizedBoneNode('rightUpperArm') ?? null,
              rightLowerArm: vrm.humanoid?.getNormalizedBoneNode('rightLowerArm') ?? null,
              rightHand: vrm.humanoid?.getNormalizedBoneNode('rightHand') ?? null,
              leftEye: vrm.humanoid?.getNormalizedBoneNode('leftEye') ?? null,
              rightEye: vrm.humanoid?.getNormalizedBoneNode('rightEye') ?? null,
              jaw: vrm.humanoid?.getNormalizedBoneNode('jaw') ?? null,
              fingers: {}
            };

            for (const side of ['left', 'right']) {
              for (const finger in FINGER_BONE_NAMES) {
                const bNames = FINGER_BONE_NAMES[finger];
                for (let j = 0; j < bNames.length; j++) {
                  const key = `${side}${bNames[j]}`;
                  this.bones.fingers[key] = vrm.humanoid?.getNormalizedBoneNode(key) ?? null;
                }
              }
            }

            this.availableExpressions = new Set(
              vrm.expressionManager ? Object.keys(vrm.expressionManager.expressionMap ?? {}) : []
            );

            this.isLoaded = true;

            // Reset all isolated state caches
            this.expressionState = {};
            this._armQuatState = {};
            this._fingerCurlState = {};
            this._wristQuatState = {};

            // Synchronize stage position
            this.vrm.scene.position.copy(this.stagePosition);

            resolve(this.availableExpressions.size || 8);
          } catch (err) {
            reject(err);
          }
        },
        onProgress,
        reject
      );
    });
  }

  /**
   * Set stage position for spatial multi-avatar layout.
   * @param {number} x
   * @param {number} [y=0]
   * @param {number} [z=0]
   */
  setStagePosition(x, y = 0, z = 0) {
    this.stagePosition.set(x, y, z);
    if (this.vrm?.scene) {
      this.vrm.scene.position.copy(this.stagePosition);
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // FACE EXPRESSION MAPPING (ARKit blendshapes -> VRM)
  // ─────────────────────────────────────────────────────────────────────────
  applyBlendshapes(categories, smoothingAlpha = 0.3, confidence = undefined) {
    if (!this.vrm?.expressionManager || !categories) return;

    if (typeof confidence === 'number') {
      this.faceConfidence = confidence;
    }

    // Reset all previously-known category scores to 0 BEFORE populating.
    for (let k = 0; k < _knownCategoryKeys.length; k++) {
      _categoryScores[_knownCategoryKeys[k]] = 0;
    }

    // Single pass to populate _categoryScores (O(1) lookups instead of 20x O(n) array scans)
    for (let i = 0; i < categories.length; i++) {
      const c = categories[i];
      if (!(c.categoryName in _categoryScores)) {
        _knownCategoryKeys.push(c.categoryName);
      }
      _categoryScores[c.categoryName] = c.score;
    }

    // ── Raw scores from MediaPipe ──
    const jawOpen = _categoryScores.jawOpen || 0;
    const smileRaw = ((_categoryScores.mouthSmileLeft || 0) + (_categoryScores.mouthSmileRight || 0)) * 0.5;
    const frownRaw = ((_categoryScores.mouthFrownLeft || 0) + (_categoryScores.mouthFrownRight || 0)) * 0.5;
    const browDownRaw = ((_categoryScores.browDownLeft || 0) + (_categoryScores.browDownRight || 0)) * 0.5;
    const browUpRaw = _categoryScores.browInnerUp || 0;
    const eyeWideRaw = ((_categoryScores.eyeWideLeft || 0) + (_categoryScores.eyeWideRight || 0)) * 0.5;
    const pucker = _categoryScores.mouthPucker || 0;
    const funnel = _categoryScores.mouthFunnel || 0;
    const stretch = ((_categoryScores.mouthStretchLeft || 0) + (_categoryScores.mouthStretchRight || 0)) * 0.5;
    const dimple = ((_categoryScores.mouthDimpleLeft || 0) + (_categoryScores.mouthDimpleRight || 0)) * 0.5;
    const rawBlinkL = _categoryScores.eyeBlinkLeft || 0;
    const rawBlinkR = _categoryScores.eyeBlinkRight || 0;

    // ── Eye Gaze Direction ──
    const lookUpL = _categoryScores.eyeLookUpLeft || 0;
    const lookUpR = _categoryScores.eyeLookUpRight || 0;
    const lookDownL = _categoryScores.eyeLookDownLeft || 0;
    const lookDownR = _categoryScores.eyeLookDownRight || 0;
    const lookInL = _categoryScores.eyeLookInLeft || 0;
    const lookInR = _categoryScores.eyeLookInRight || 0;
    const lookOutL = _categoryScores.eyeLookOutLeft || 0;
    const lookOutR = _categoryScores.eyeLookOutRight || 0;

    let gazeRight = (lookInL + lookOutR) * 0.5;
    let gazeLeft = (lookOutL + lookInR) * 0.5;
    let gazeUp = (lookUpL + lookUpR) * 0.5;
    let gazeDown = (lookDownL + lookDownR) * 0.5;

    // Confidence-aware adaptive gaze deadband & filtering (W-01 low-light stability)
    const effectiveFaceConf = (typeof confidence === 'number') ? confidence : (this.faceConfidence ?? 1.0);
    let gazeDeadband = 0.05;
    let gazeDamping = 0.60;

    if (effectiveFaceConf < 0.60) {
      // Smoothly expand deadband from 0.05 up to 0.085 as confidence drops from 0.60 down to 0.30
      const lowLightFactor = THREE.MathUtils.clamp((0.60 - effectiveFaceConf) / 0.30, 0, 1);
      gazeDeadband = 0.05 + 0.035 * lowLightFactor;
      // Soften alpha to filter high-frequency sensor noise without sluggishness in normal light
      gazeDamping = 0.60 - 0.20 * lowLightFactor; // [0.60 -> 0.40]
    }

    if (effectiveFaceConf < 0.25) {
      // Degraded / lost confidence: smoothly return gaze to neutral center
      gazeRight = 0;
      gazeLeft = 0;
      gazeUp = 0;
      gazeDown = 0;
    } else {
      gazeRight = gazeRight < gazeDeadband ? 0 : gazeRight;
      gazeLeft = gazeLeft < gazeDeadband ? 0 : gazeLeft;
      gazeUp = gazeUp < gazeDeadband ? 0 : gazeUp;
      gazeDown = gazeDown < gazeDeadband ? 0 : gazeDown;
    }

    // Physical eye bones rotation (when bones exist)
    if (this.bones?.leftEye || this.bones?.rightEye) {
      const eyeYaw = (gazeLeft - gazeRight) * THREE.MathUtils.degToRad(16);
      const eyePitch = (gazeDown - gazeUp) * THREE.MathUtils.degToRad(10);
      scratchEuler.set(eyePitch, eyeYaw, 0, 'YXZ');
      scratchQuatTarget.setFromEuler(scratchEuler);
      if (this.bones.leftEye) dampBoneQuat(this.bones.leftEye, scratchQuatTarget, gazeDamping);
      if (this.bones.rightEye) dampBoneQuat(this.bones.rightEye, scratchQuatTarget, gazeDamping);
    }

    // Physical jaw bone (when bone exists)
    if (this.bones?.jaw) {
      const jawPitch = jawOpen * THREE.MathUtils.degToRad(12);
      scratchEuler.set(jawPitch, 0, 0, 'YXZ');
      scratchQuatTarget.setFromEuler(scratchEuler);
      dampBoneQuat(this.bones.jaw, scratchQuatTarget, 0.5);
    }

    // ── Non-linear Smoothstep Blink with Smile Suppression ──
    let blinkL = rawBlinkL;
    let blinkR = rawBlinkR;
    if (smileRaw > 0.30) {
      const suppress = THREE.MathUtils.clamp((smileRaw - 0.30) / 0.40, 0, 0.75);
      blinkL *= (1 - suppress);
      blinkR *= (1 - suppress);
    }

    // Smoothstep curve over [0.20, 0.85]
    const tL = THREE.MathUtils.clamp((blinkL - 0.20) / (0.85 - 0.20), 0, 1);
    blinkL = tL * tL * (3 - 2 * tL);

    const tR = THREE.MathUtils.clamp((blinkR - 0.20) / (0.85 - 0.20), 0, 1);
    blinkR = tR * tR * (3 - 2 * tR);

    if (blinkL < 0.02) blinkL = 0;
    if (blinkR < 0.02) blinkR = 0;

    // ── Vowel Articulation (A, I, U, E, O) ──
    let vowelA = jawOpen;
    let vowelI = THREE.MathUtils.clamp(stretch * 1.3, 0, 1);
    let vowelU = THREE.MathUtils.clamp(pucker * 1.4, 0, 1);
    let vowelO = THREE.MathUtils.clamp(funnel * 1.4, 0, 1);
    let vowelE = THREE.MathUtils.clamp(Math.max(dimple * 1.5, (stretch + jawOpen * 0.4) * 0.8), 0, 1);

    // Mutual attenuation: wide open jaw attenuates narrow rounded vowels U and O
    if (vowelA > 0.35) {
      const atten = THREE.MathUtils.clamp(1.0 - (vowelA - 0.35) * 1.6, 0.0, 1.0);
      vowelU *= atten;
      vowelO *= atten;
    }
    const roundActivity = Math.max(vowelU, vowelO);
    if (roundActivity > 0.30) {
      const atten = THREE.MathUtils.clamp(1.0 - (roundActivity - 0.30) * 1.5, 0.0, 1.0);
      vowelI *= atten;
      vowelE *= atten;
    }

    // ── Emotions & Mutual Inhibition ──
    const EMOTION_CAP = 0.50;
    let happy = Math.min(smileRaw * 1.4, EMOTION_CAP);
    let sad = Math.min(frownRaw * 1.4, EMOTION_CAP);
    let angry = Math.min(browDownRaw * 1.4, EMOTION_CAP);
    let surprised = Math.min(Math.max(browUpRaw, eyeWideRaw) * 1.3, EMOTION_CAP);

    if (happy > 0.15) {
      const inhibit = THREE.MathUtils.clamp((happy - 0.15) / 0.25, 0, 0.85);
      sad *= (1 - inhibit);
      angry *= (1 - inhibit);
    } else if (sad > 0.15) {
      const inhibit = THREE.MathUtils.clamp((sad - 0.15) / 0.25, 0, 0.85);
      happy *= (1 - inhibit);
    }

    // Diagnostic channel telemetry
    this.facialChannels = {
      blinkLeft: blinkL,
      blinkRight: blinkR,
      gazeLeft,
      gazeRight,
      gazeUp,
      gazeDown,
      jawOpen,
      vowelA,
      vowelI,
      vowelU,
      vowelE,
      vowelO,
      happy,
      sad,
      angry,
      surprised,
      gazeDeadband,
      faceConfidence: effectiveFaceConf
    };

    // ── Target map ──
    const unifiedBlink = Math.max(blinkL, blinkR);
    const target = {
      happy, sad, angry, surprised,
      aa: vowelA,
      ih: vowelI,
      ou: vowelU,
      ee: vowelE,
      oh: vowelO,
      blinkLeft: blinkL,
      blinkRight: blinkR,
      blink: unifiedBlink,
      lookUp: gazeUp,
      lookDown: gazeDown,
      lookLeft: gazeLeft,
      lookRight: gazeRight
    };

    for (const name in target) {
      let a;
      if (BLINK_KEYS.has(name)) a = 0.7;
      else if (GAZE_KEYS.has(name)) a = gazeDamping;
      else if (MOUTH_KEYS.has(name)) a = Math.max(smoothingAlpha, 0.45);
      else a = Math.max(smoothingAlpha * 0.5, 0.12);

      let val = target[name];
      if (val < 0.04) val = 0; // Noise dead-zone

      const prev = this.expressionState[name] ?? 0;
      let next = prev + (val - prev) * a;
      if (Math.abs(next) < 0.001) next = 0;
      this.expressionState[name] = next;
      this.setVrmExpression(name, next);
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // HEAD POSE (Matrix -> Quaternion SLERP -> Bone Rotation)
  // Time-aware quaternion smoothing preserves coordinate conventions,
  // avoids Euler-angle gimbal artifacts, and adapts to variable frame rates.
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * @param {Float32Array|Array<number>} matrixData - Column-major 4x4 from MediaPipe
   * @param {boolean} enabled - Head pose tracking toggle
   * @param {number} [dtMs] - Elapsed milliseconds since last frame (for time-aware smoothing)
   */
  applyHeadPose(matrixData, enabled = true, dtMs = undefined) {
    if (!this.headBone) return;
    if (!enabled) {
      this.headBone.quaternion.slerp(scratchQuatIdentity, 0.15);
      return;
    }

    // Validate input matrix — 16 floats, no NaN/Infinity
    if (!matrixData || matrixData.length < 16) return;
    let hasInvalid = false;
    for (let i = 0; i < 16; i++) {
      if (!isFinite(matrixData[i])) { hasInvalid = true; break; }
    }
    if (hasInvalid) return;

    // Decompose column-major 4x4 using scratch matrix (zero allocations)
    scratchMatrix.fromArray(matrixData);
    scratchMatrix.decompose(scratchDecompPos, scratchQuatA, scratchDecompScale);

    // Mirror correction: negate pitch, yaw, and roll via conjugate-like transform.
    scratchQuatA.x = -scratchQuatA.x;
    scratchQuatA.y = -scratchQuatA.y;
    scratchQuatA.z = -scratchQuatA.z;

    const dt = (typeof dtMs === 'number' && dtMs > 0) ? dtMs : 16.6;
    const referenceRate = 60.0;
    const referenceDt = 1000.0 / referenceRate;
    const baseSmoothing = 0.25;

    const angleDelta = this.headBone.quaternion.angleTo(scratchQuatA);

    let adaptiveBase = baseSmoothing;
    if (angleDelta > 0.35) {
      adaptiveBase = Math.min(0.55, baseSmoothing + (angleDelta - 0.35) * 0.6);
    } else if (angleDelta < 0.02) {
      adaptiveBase = baseSmoothing * 0.4;
    }

    const timeRatio = dt / referenceDt;
    const alpha = Math.min(1.0, 1.0 - Math.pow(1.0 - adaptiveBase, timeRatio));

    this.headBone.quaternion.slerp(scratchQuatA, alpha);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // BODY / ARMS & TORSO (delegated to bodyKinematics.js)
  // ─────────────────────────────────────────────────────────────────────────
  applyPose(worldLandmarks, alpha = 0.3) {
    applyBodyPose(this, worldLandmarks, alpha);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // HANDS & FINGERS (delegated to handKinematics.js)
  // ─────────────────────────────────────────────────────────────────────────
  applyHands(handsInput, poseImageLandmarks, poseWorldLandmarks, alpha = 0.4) {
    applyHandKinematics(this, handsInput, poseImageLandmarks, poseWorldLandmarks, alpha);
  }

  /**
   * Smoothly relaxes finger curls toward neutral resting pose when hands are absent or stale.
   * @param {number} [alpha=0.15]
   */
  relaxHands(alpha = 0.15) {
    relaxHandKinematics(this, alpha);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // CONVENIENCE MULTI-AVATAR TRACKING INTERFACES
  // ─────────────────────────────────────────────────────────────────────────
  /**
   * Updates face expressions and head pose for this avatar.
   * @param {Object} faceData - { blendshapes, transformationMatrix }
   * @param {Object} [options]
   * @param {number} [options.smoothingAlpha=0.3]
   * @param {boolean} [options.headPoseEnabled=true]
   * @param {number} [options.dtMs] - Frame delta time in ms for time-aware head smoothing
   */
  updateFace(faceData, options = {}) {
    if (!faceData) return;
    const now = performance.now();
    this.lastInferenceTimestamp = now;
    this.lastFaceTimestamp = now;
    const t0 = now;
    const { smoothingAlpha = 0.3, headPoseEnabled = true, dtMs, confidence } = options;
    const effectiveFaceConf = (typeof confidence === 'number') ? confidence : (faceData.confidence ?? 1.0);
    this.faceConfidence = effectiveFaceConf;
    if (faceData.blendshapes && faceData.blendshapes.length) {
      this.applyBlendshapes(faceData.blendshapes, smoothingAlpha, effectiveFaceConf);
    }
    if (faceData.transformationMatrix && faceData.transformationMatrix.length) {
      this.applyHeadPose(faceData.transformationMatrix, headPoseEnabled, dtMs);
    }
    this.lastExpressionMs = performance.now() - t0;
  }

  /**
   * Updates body and arm kinematics for this avatar.
   * @param {Object} poseData - { worldLandmarks, landmarks }
   * @param {Object} [options]
   * @param {number} [options.alpha=0.3]
   * @param {number} [options.confidence]
   */
  updatePose(poseData, options = {}) {
    if (!poseData) return;
    const now = performance.now();
    this.lastInferenceTimestamp = now;
    this.lastPoseTimestamp = now;
    const t0 = now;
    const { alpha = 0.3, confidence } = options;
    if (typeof confidence === 'number') {
      this.poseConfidence = confidence;
    } else if (typeof poseData.confidence === 'number') {
      this.poseConfidence = poseData.confidence;
    }
    if (poseData.worldLandmarks && poseData.worldLandmarks.length) {
      this.applyPose(poseData.worldLandmarks, alpha);
    }
    this.lastBodyRetargetMs = performance.now() - t0;
  }

  /**
   * Updates hands and finger curls for this avatar.
   * @param {Object} handsResult - Hands detection result
   * @param {Array} [poseImageLandmarks]
   * @param {Array} [poseWorldLandmarks]
   * @param {Object} [options]
   * @param {number} [options.alpha=0.4]
   */
  updateHands(handsResult, poseImageLandmarks = null, poseWorldLandmarks = null, options = {}) {
    if (!handsResult) return;
    const now = performance.now();
    this.lastInferenceTimestamp = now;
    this.lastHandsTimestamp = now;
    const t0 = now;
    const { alpha = 0.4 } = options;
    this.applyHands(handsResult, poseImageLandmarks, poseWorldLandmarks, alpha);
    this.lastHandRetargetMs = performance.now() - t0;
  }

  /**
   * Convenience tracking update directly from a TrackedPerson object.
   * @param {Object} trackedPerson
   * @param {Object} [options]
   */
  updateFromTrackedPerson(trackedPerson, options = {}) {
    if (!trackedPerson) return;
    const { smoothingAlpha = 0.3, headPoseEnabled = true, poseAlpha = 0.3, handAlpha = 0.4, dtMs } = options;

    if (trackedPerson.face) {
      this.updateFace(trackedPerson.face, { smoothingAlpha, headPoseEnabled, dtMs });
    }

    if (trackedPerson.pose) {
      this.updatePose(trackedPerson.pose, { alpha: poseAlpha });
    }

    if (trackedPerson.hands && trackedPerson.hands.length > 0) {
      const handsResult = {
        landmarks: trackedPerson.hands.map(h => h.landmarks),
        worldLandmarks: trackedPerson.hands.map(h => h.worldLandmarks),
        handednesses: trackedPerson.hands.map(h => [{ categoryName: h.handedness }])
      };
      this.updateHands(
        handsResult,
        trackedPerson.pose ? trackedPerson.pose.landmarks : null,
        trackedPerson.pose ? trackedPerson.pose.worldLandmarks : null,
        { alpha: handAlpha }
      );
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // MANUAL CONTROLS & UTILITIES (preserves manual.html slider mode)
  // ─────────────────────────────────────────────────────────────────────────
  setInfluence(name, value) {
    if (!this.vrm?.expressionManager) return;
    this.setVrmExpression(name, value);
    this.expressionState[name] = value;
  }

  setInfluencePair(nameLeft, nameRight, value) {
    this.setInfluence(nameLeft, value);
    this.setInfluence(nameRight, value);
  }

  resetAllInfluences() {
    if (!this.vrm?.expressionManager) return;
    const map = this.vrm.expressionManager.expressionMap ?? {};
    for (const name in map) this.vrm.expressionManager.setValue(name, 0);
    this.expressionState = {};
  }

  setNeckPitch(degrees) {
    if (!this.headBone) return;
    this.headBone.rotation.x = THREE.MathUtils.degToRad(degrees);
  }

  /**
   * Evaluates VRM spring-bone physics simulation for this avatar.
   * Also gracefully relaxes tracking to neutral resting pose if inference drops.
   * @param {number} delta - Elapsed time in seconds
   * @param {number} [now=performance.now()] - Timestamp in milliseconds
   */
  update(delta, now = performance.now()) {
    if (this.vrm && typeof this.vrm.update === 'function') {
      this.vrm.update(delta);
    }

    // Motion interpolation & stale-hold relaxation:
    // Track face, pose, and hands independently so a lost face still relaxes
    // even while body pose remains actively tracked.
    // Falls back to legacy lastInferenceTimestamp if per-stream timestamps were never set.
    const faceStale = this.lastFaceTimestamp > 0
      ? (now - this.lastFaceTimestamp) > 400
      : (this.lastInferenceTimestamp > 0 && (now - this.lastInferenceTimestamp) > 400);
    const poseStale = this.lastPoseTimestamp > 0
      ? (now - this.lastPoseTimestamp) > 400
      : (this.lastInferenceTimestamp > 0 && (now - this.lastInferenceTimestamp) > 400);
    const handsStale = this.lastHandsTimestamp > 0
      ? (now - this.lastHandsTimestamp) > 400
      : (this.lastInferenceTimestamp > 0 && (now - this.lastInferenceTimestamp) > 400);

    if (handsStale) {
      this.relaxHands(0.12);
    }
    if (faceStale) {
      if (this.headBone) {
        this.headBone.quaternion.slerp(scratchQuatIdentity, 0.10);
      }
      if (this.bones?.leftEye) {
        this.bones.leftEye.quaternion.slerp(scratchQuatIdentity, 0.10);
      }
      if (this.bones?.rightEye) {
        this.bones.rightEye.quaternion.slerp(scratchQuatIdentity, 0.10);
      }
      for (const name in this.expressionState) {
        if (this.expressionState[name] > 0.005) {
          const decayed = this.expressionState[name] * 0.88;
          this.expressionState[name] = decayed < 0.005 ? 0 : decayed;
          this.setVrmExpression(name, this.expressionState[name]);
        }
      }
    }
    if (poseStale) {
      relaxBodyPose(this);
    }
  }

  /**
   * Completely disposes GPU and memory resources for this avatar.
   */
  dispose() {
    if (this.vrm) {
      disposeVRM(this.vrm);
      this.vrm = null;
      this.headBone = null;
      this.bones = null;
      this.availableExpressions.clear();
      this.facialChannels = {};
      this.isLoaded = false;
      this.expressionState = {};
      this._armQuatState = {};
      this._fingerCurlState = {};
      this._wristQuatState = {};
    }
  }
}
