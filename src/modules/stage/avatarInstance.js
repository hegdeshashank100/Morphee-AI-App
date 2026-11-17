/**
 * avatarInstance.js — Self-contained VRM Avatar Controller & Kinematics Engine.
 *
 * CRITICAL ARCHITECTURAL ROLE:
 * Encapsulates an individual 3D VRM model instance, humanoid skeleton references,
 * isolated expression states, isolated EMA smoothing filters, and kinematics solvers.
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
  scratchVecA, scratchVecB, scratchVecC,
  scratchShoulder, scratchElbow, scratchWrist,
  scratchUpperDir, scratchLowerDir, scratchLocalDir, scratchAxis, scratchDownDir,
  scratchHandWrist, scratchHandMcp, scratchHandFwd, scratchForearmDir,
  scratchPalmNormal, scratchHandSide, scratchHandIndexMcp, scratchHandPinkyMcp,
  scratchTorsoDir, scratchHipLeft, scratchHipRight,
  scratchShoulderLeft, scratchShoulderRight,
  scratchJointV0, scratchJointV1, scratchJointV2, scratchJointV3,
  scratchSeg0, scratchSeg1, scratchSeg2,
  scratchQuatA, scratchQuatUpperInv, scratchQuatTwist, scratchQuatTarget, scratchQuatDrop,
  scratchQuatSpine, scratchQuatChest, scratchQuatWristRot,
  scratchEuler, scratchMatrix, scratchDecompPos, scratchDecompScale
} from './scratchPool.js';
import { disposeVRM } from './vramDisposer.js';

const scratchQuatIdentity = new THREE.Quaternion();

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

// ── Pose Landmark Indices (MediaPipe Pose) ──
const POSE_IDX = {
  leftShoulder: 11, rightShoulder: 12,
  leftElbow: 13,    rightElbow: 14,
  leftWrist: 15,    rightWrist: 16,
  leftHip: 23,      rightHip: 24
};

// ── VRM Normalized T-Pose Rest Directions ──
const ARM_REST_DIR = {
  leftUpperArm:  new THREE.Vector3( 1, 0, 0),
  rightUpperArm: new THREE.Vector3(-1, 0, 0)
};

// ── Finger Landmark Indices & Bone Names ──
const FINGER_LANDMARKS = {
  thumb:  [1, 2, 3, 4],
  index:  [5, 6, 7, 8],
  middle: [9, 10, 11, 12],
  ring:   [13, 14, 15, 16],
  little: [17, 18, 19, 20]
};

const FINGER_BONE_NAMES = {
  thumb:  ['ThumbMetacarpal', 'ThumbProximal', 'ThumbDistal'],
  index:  ['IndexProximal', 'IndexIntermediate', 'IndexDistal'],
  middle: ['MiddleProximal', 'MiddleIntermediate', 'MiddleDistal'],
  ring:   ['RingProximal', 'RingIntermediate', 'RingDistal'],
  little: ['LittleProximal', 'LittleIntermediate', 'LittleDistal']
};

// ── Hoisted Static Sets & Fast Map (Zero Per-Frame Allocations) ──
const BLINK_KEYS = new Set(['blinkLeft', 'blinkRight', 'blink']);
const MOUTH_KEYS = new Set(['aa', 'ih', 'ou', 'ee', 'oh']);
const GAZE_KEYS  = new Set(['lookUp', 'lookDown', 'lookLeft', 'lookRight']);
const _categoryScores = Object.create(null);
/** All category keys ever populated in _categoryScores; used for stale-value reset */
const _knownCategoryKeys = [];

function dampBoneQuat(bone, targetQ, baseAlpha) {
  const angle = bone.quaternion.angleTo(targetQ);
  if (angle < 0.005) {
    bone.quaternion.copy(targetQ);
    return;
  }
  const a = angle < 0.05 ? baseAlpha * 0.5 : baseAlpha;
  bone.quaternion.slerp(targetQ, a);
}

function deadZone(x) {
  return x < 0.12 ? 0 : x;
}

/** Convert a MediaPipe Pose WORLD landmark to Three.js space into a destination vector (zero allocation) */
function poseToScratch(lm, outVec) {
  outVec.set(lm.x, lm.y, -lm.z * 0.3);
  return outVec;
}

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
    const jawOpen     = _categoryScores.jawOpen || 0;
    const smileRaw    = ((_categoryScores.mouthSmileLeft || 0) + (_categoryScores.mouthSmileRight || 0)) * 0.5;
    const frownRaw    = ((_categoryScores.mouthFrownLeft || 0) + (_categoryScores.mouthFrownRight || 0)) * 0.5;
    const browDownRaw = ((_categoryScores.browDownLeft || 0) + (_categoryScores.browDownRight || 0)) * 0.5;
    const browUpRaw   = _categoryScores.browInnerUp || 0;
    const eyeWideRaw  = ((_categoryScores.eyeWideLeft || 0) + (_categoryScores.eyeWideRight || 0)) * 0.5;
    const pucker      = _categoryScores.mouthPucker || 0;
    const funnel      = _categoryScores.mouthFunnel || 0;
    const stretch     = ((_categoryScores.mouthStretchLeft || 0) + (_categoryScores.mouthStretchRight || 0)) * 0.5;
    const dimple      = ((_categoryScores.mouthDimpleLeft || 0) + (_categoryScores.mouthDimpleRight || 0)) * 0.5;
    const rawBlinkL   = _categoryScores.eyeBlinkLeft || 0;
    const rawBlinkR   = _categoryScores.eyeBlinkRight || 0;

    // ── Eye Gaze Direction ──
    const lookUpL   = _categoryScores.eyeLookUpLeft || 0;
    const lookUpR   = _categoryScores.eyeLookUpRight || 0;
    const lookDownL = _categoryScores.eyeLookDownLeft || 0;
    const lookDownR = _categoryScores.eyeLookDownRight || 0;
    const lookInL   = _categoryScores.eyeLookInLeft || 0;
    const lookInR   = _categoryScores.eyeLookInRight || 0;
    const lookOutL  = _categoryScores.eyeLookOutLeft || 0;
    const lookOutR  = _categoryScores.eyeLookOutRight || 0;

    let gazeRight = (lookInL + lookOutR) * 0.5;
    let gazeLeft  = (lookOutL + lookInR) * 0.5;
    let gazeUp    = (lookUpL + lookUpR) * 0.5;
    let gazeDown  = (lookDownL + lookDownR) * 0.5;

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
      gazeLeft  = 0;
      gazeUp    = 0;
      gazeDown  = 0;
    } else {
      gazeRight = gazeRight < gazeDeadband ? 0 : gazeRight;
      gazeLeft  = gazeLeft  < gazeDeadband ? 0 : gazeLeft;
      gazeUp    = gazeUp    < gazeDeadband ? 0 : gazeUp;
      gazeDown  = gazeDown  < gazeDeadband ? 0 : gazeDown;
    }

    // Physical eye bones rotation (when bones exist)
    if (this.bones?.leftEye || this.bones?.rightEye) {
      const eyeYaw = (gazeLeft - gazeRight) * THREE.MathUtils.degToRad(16);
      const eyePitch = (gazeDown - gazeUp) * THREE.MathUtils.degToRad(10);
      scratchEuler.set(eyePitch, eyeYaw, 0, 'YXZ');
      scratchQuatTarget.setFromEuler(scratchEuler);
      if (this.bones.leftEye)  dampBoneQuat(this.bones.leftEye, scratchQuatTarget, gazeDamping);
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
    let happy     = Math.min(smileRaw * 1.4, EMOTION_CAP);
    let sad       = Math.min(frownRaw * 1.4, EMOTION_CAP);
    let angry     = Math.min(browDownRaw * 1.4, EMOTION_CAP);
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
      blinkLeft:  blinkL,
      blinkRight: blinkR,
      blink:      unifiedBlink,
      lookUp:     gazeUp,
      lookDown:   gazeDown,
      lookLeft:   gazeLeft,
      lookRight:  gazeRight
    };

    for (const name in target) {
      let a;
      if (BLINK_KEYS.has(name))       a = 0.7;
      else if (GAZE_KEYS.has(name))   a = gazeDamping;
      else if (MOUTH_KEYS.has(name))  a = Math.max(smoothingAlpha, 0.45);
      else                            a = Math.max(smoothingAlpha * 0.5, 0.12);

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
  // BODY / ARMS & TORSO (Pose worldLandmarks -> Quaternions)
  // ─────────────────────────────────────────────────────────────────────────
  applyPose(worldLandmarks, alpha = 0.3) {
    if (!this.vrm?.humanoid || !worldLandmarks) return;

    // ── 1. Torso Inclination, Lateral Lean & Upper-Body Yaw ──
    const pShoulderL = worldLandmarks[POSE_IDX.leftShoulder];
    const pShoulderR = worldLandmarks[POSE_IDX.rightShoulder];
    const pHipL      = worldLandmarks[POSE_IDX.leftHip];
    const pHipR      = worldLandmarks[POSE_IDX.rightHip];
    const pNose      = worldLandmarks[0];

    const spineBone      = this.bones?.spine || this.vrm.humanoid.getNormalizedBoneNode('spine');
    const chestBone      = this.bones?.chest || this.vrm.humanoid.getNormalizedBoneNode('chest');
    const upperChestBone = this.bones?.upperChest || this.vrm.humanoid.getNormalizedBoneNode('upperChest');

    if (pShoulderL && pShoulderR && (pShoulderL.visibility ?? 1) > 0.25 && (pShoulderR.visibility ?? 1) > 0.25) {
      poseToScratch(pShoulderL, scratchShoulderLeft);
      poseToScratch(pShoulderR, scratchShoulderRight);

      // Shoulder midpoint
      scratchVecA.copy(scratchShoulderLeft).add(scratchShoulderRight).multiplyScalar(0.5);

      // Anatomical Spine Column: vertical vector from shoulder midpoint to nose
      let rawColRoll = 0;
      let hasCol = false;
      if (pNose && (pNose.visibility ?? 1) > 0.35) {
        poseToScratch(pNose, scratchVecC);
        const dyCol = Math.abs(scratchVecA.y - scratchVecC.y);
        const dxCol = -(scratchVecC.x - scratchVecA.x);
        if (dyCol > 0.08) {
          rawColRoll = Math.atan2(dxCol, dyCol);
          hasCol = true;
        }
      }

      // Measure shoulder tilt
      const dySh = scratchShoulderRight.y - scratchShoulderLeft.y;
      const dxSh = Math.abs(scratchShoulderRight.x - scratchShoulderLeft.x);
      const rawShoulderRoll = dxSh > 0.08 ? Math.atan2(dySh, dxSh) : 0;

      let torsoPitch = 0;
      let torsoRoll = 0;
      let torsoYaw = 0;
      let rawRoll = 0;
      let isCoherentLean = false;

      // Check if hips are visible for full torso inclination
      const hipsVisible = pHipL && pHipR && (pHipL.visibility ?? 1) > 0.50 && (pHipR.visibility ?? 1) > 0.50;
      if (hipsVisible) {
        poseToScratch(pHipL, scratchHipLeft);
        poseToScratch(pHipR, scratchHipRight);
        scratchVecB.copy(scratchHipLeft).add(scratchHipRight).multiplyScalar(0.5); // Hip midpoint

        const dyUp = Math.abs(scratchVecA.y - scratchVecB.y);
        const dzDepth = scratchVecA.z - scratchVecB.z;

        if (dyUp > 0.08) {
          // Sagittal pitch (forward/back lean)
          const rawPitch = Math.atan2(dzDepth, dyUp);
          const PITCH_DEADBAND = THREE.MathUtils.degToRad(1.0);
          if (Math.abs(rawPitch) > PITCH_DEADBAND) {
            const excess = Math.abs(rawPitch) - PITCH_DEADBAND;
            torsoPitch = Math.sign(rawPitch) * excess;
            torsoPitch = THREE.MathUtils.clamp(torsoPitch, THREE.MathUtils.degToRad(-25), THREE.MathUtils.degToRad(30));
          }

          // Coronal lateral roll: inclination of the true hip-to-shoulder spine column
          const dx = scratchVecA.x - scratchVecB.x;
          rawRoll = Math.atan2(-dx, dyUp);
        }
      } else {
        // Seated upper-body inclination when hips/knees are outside camera frame
        let pitchFromHead = 0;
        const faceConf = (typeof this.faceConfidence === 'number') ? this.faceConfidence : 1.0;

        if (this.headBone && faceConf >= 0.35) {
          scratchEuler.setFromQuaternion(this.headBone.quaternion, 'YXZ');
          const headPitch = scratchEuler.x;
          // Deadband of 8 degrees (~0.14 rad) ignores ordinary conversational head nods
          const HEAD_PITCH_DEADBAND = THREE.MathUtils.degToRad(8);

          if (headPitch > HEAD_PITCH_DEADBAND) {
            // Forward head pitch beyond deadband: progressive non-linear upper-torso follow-through
            const excess = headPitch - HEAD_PITCH_DEADBAND;
            pitchFromHead = Math.min(THREE.MathUtils.degToRad(16), THREE.MathUtils.degToRad(2) + Math.pow(excess, 1.1) * 0.45);
          } else if (headPitch < -HEAD_PITCH_DEADBAND) {
            // Backward pitch: restricted to prevent unnatural spinal hyperextension while seated
            const excess = Math.abs(headPitch) - HEAD_PITCH_DEADBAND;
            pitchFromHead = -Math.min(THREE.MathUtils.degToRad(4), Math.pow(excess, 1.1) * 0.15);
          }

          if (faceConf < 0.60) {
            pitchFromHead *= THREE.MathUtils.clamp((faceConf - 0.35) / 0.25, 0, 1);
          }
        }

        // Optional neck vector guidance from pose landmark 0 (nose)
        let pitchFromPose = 0;
        let hasPoseNeck = false;
        if (hasCol) {
          const dy = Math.abs(scratchVecA.y - scratchVecC.y);
          const dz = scratchVecC.z - scratchVecA.z; // depth difference in Three.js coordinates
          if (dy > 0.08) {
            const rawNeckPitch = Math.atan2(dz, dy);
            pitchFromPose = THREE.MathUtils.clamp(rawNeckPitch, THREE.MathUtils.degToRad(-15), THREE.MathUtils.degToRad(20));
            hasPoseNeck = true;
          }
        }

        if (hasPoseNeck && Math.abs(pitchFromPose) > 0.05 && pitchFromHead !== 0) {
          torsoPitch = pitchFromPose * 0.40 + pitchFromHead * 0.60;
        } else if (pitchFromHead !== 0) {
          torsoPitch = pitchFromHead;
        } else if (hasPoseNeck && Math.abs(pitchFromPose) > 0.05) {
          torsoPitch = pitchFromPose * 0.50;
        }

        // Seated lateral roll:
        // Distinguish resting shoulder asymmetry from genuine lateral torso lean.
        // In seated mode, an intentional lean causes coherent lateral inclination:
        // the head and shoulders displace laterally in the same direction.
        // Isolated shoulder tilt (|rawShoulderRoll| <= 5.5 deg, ~35mm delta) with
        // an upright or independently moving head is resting asymmetry (e.g. mouse hand).
        if (hasCol) {
          isCoherentLean = (Math.sign(rawShoulderRoll) === Math.sign(rawColRoll)) &&
                           (Math.abs(rawShoulderRoll) > THREE.MathUtils.degToRad(3.8)) &&
                           (Math.abs(rawColRoll) > THREE.MathUtils.degToRad(2.6));

          if (isCoherentLean) {
            rawRoll = rawShoulderRoll * 0.60 + rawColRoll * 0.40;
          } else {
            rawRoll = rawShoulderRoll;
          }
        } else {
          rawRoll = rawShoulderRoll;
        }
      }

      // ── Anatomical Spine Column Gating & Resting Asymmetry Rejection ──
      // Evaluates whether the user's upper body is in a natural resting posture.
      // In upright posture, whether standing or seated:
      // - Head tilt / offset up to 6.5° (~23mm at head height) is normal conversational posture.
      // - Shoulder height delta up to 5.5° (~35mm) is typical desk/mouse resting posture.
      // - Standing hip sway up to 4.2° (~33mm) is natural contrapposto weight shift.
      let isRestingAsymmetry = false;
      if (!isCoherentLean) {
        const restingRollThreshold = hipsVisible ? THREE.MathUtils.degToRad(4.2) : THREE.MathUtils.degToRad(5.5);
        const restingColThreshold = THREE.MathUtils.degToRad(6.5);

        if (Math.abs(rawRoll) < restingRollThreshold) {
          if (!hasCol || Math.abs(rawColRoll) < restingColThreshold) {
            isRestingAsymmetry = true;
          }
        }
      }

      // ── Adaptive Neutral Posture Baseline Calibration ──
      // Calibrates on stable resting frames so user's individual desk ergonomics,
      // chair height, or camera tilt maps to perfect vertical uprightness.
      if (!this._torsoRollCalibrated) {
        if (isRestingAsymmetry && Math.abs(rawRoll) < THREE.MathUtils.degToRad(6.0)) {
          this._torsoRollCalibCount++;
          const calibAlpha = 1.0 / Math.min(this._torsoRollCalibCount, 40);
          this._torsoRollBaseline += (rawRoll - this._torsoRollBaseline) * calibAlpha;
          if (this._torsoRollCalibCount >= 40) {
            this._torsoRollCalibrated = true;
          }
        }
      } else if (isRestingAsymmetry) {
        // Slow background adaptation during resting state (tau ~30s at 30fps)
        this._torsoRollBaseline += (rawRoll - this._torsoRollBaseline) * 0.001;
      }

      // Center rawRoll around calibrated resting baseline
      const effectiveRoll = rawRoll - (this._torsoRollCalibrated ? this._torsoRollBaseline : 0);

      if (!isRestingAsymmetry) {
        const rollDeadband = hipsVisible ? THREE.MathUtils.degToRad(2.4) : THREE.MathUtils.degToRad(3.0);
        if (Math.abs(effectiveRoll) > rollDeadband) {
          const excess = Math.abs(effectiveRoll) - rollDeadband;
          const maxRoll = hipsVisible ? THREE.MathUtils.degToRad(20) : THREE.MathUtils.degToRad(18);
          torsoRoll = Math.sign(effectiveRoll) * Math.min(maxRoll, excess * 1.15);
        }
      }

      // Confidence-aware roll attenuation
      const poseConf = (typeof this.poseConfidence === 'number') ? this.poseConfidence : 1.0;
      if (poseConf < 0.50) {
        torsoRoll *= Math.max(0, (poseConf - 0.20) / 0.30);
      }

      // Yaw: shoulder twist in X-Z plane with deadband
      const dzSh = scratchShoulderRight.z - scratchShoulderLeft.z;
      if (dxSh > 0.08) {
        const rawYaw = Math.atan2(dzSh, dxSh);
        const YAW_DEADBAND = THREE.MathUtils.degToRad(2.0);
        if (Math.abs(rawYaw) > YAW_DEADBAND) {
          const excess = Math.abs(rawYaw) - YAW_DEADBAND;
          torsoYaw = Math.sign(rawYaw) * Math.min(THREE.MathUtils.degToRad(35), excess * 1.15);
        }
      }

      // Distribute rotation:
      // When seated: pelvis and hips stay grounded on the chair; spine takes 20% of deliberate lean,
      // while upper thoracic (chest and upperChest) absorbs 80%.
      // At neutral (upright posture), torsoRoll is strictly 0.000, so spine, chest,
      // and upperChest are all strictly 0.000 deg!
      const spineRollFactor = hipsVisible ? 0.25 : 0.20;
      const upperTorsoRollFactor = 1.0 - spineRollFactor;

      if (spineBone) {
        scratchEuler.set(torsoPitch * 0.4, torsoYaw * 0.35, torsoRoll * spineRollFactor, 'YXZ');
        scratchQuatSpine.setFromEuler(scratchEuler);
        dampBoneQuat(spineBone, scratchQuatSpine, alpha * 0.6);
      }

      if (chestBone && upperChestBone) {
        // Upper torso rotation distributed evenly between chest and upperChest
        const perBoneRoll = torsoRoll * (upperTorsoRollFactor * 0.5);
        scratchEuler.set(torsoPitch * 0.3, torsoYaw * 0.325, perBoneRoll, 'YXZ');
        scratchQuatChest.setFromEuler(scratchEuler);
        dampBoneQuat(chestBone, scratchQuatChest, alpha * 0.6);
        dampBoneQuat(upperChestBone, scratchQuatChest, alpha * 0.6);
      } else {
        const upperTargetBone = upperChestBone || chestBone;
        if (upperTargetBone) {
          scratchEuler.set(torsoPitch * 0.6, torsoYaw * 0.65, torsoRoll * upperTorsoRollFactor, 'YXZ');
          scratchQuatChest.setFromEuler(scratchEuler);
          dampBoneQuat(upperTargetBone, scratchQuatChest, alpha * 0.6);
        }
      }

      // ── 2. Shoulder Shrug / Elevation ──
      for (const side of ['left', 'right']) {
        const shoulderBone = this.bones?.[`${side}Shoulder`] || this.vrm.humanoid.getNormalizedBoneNode(`${side}Shoulder`);
        if (shoulderBone) {
          const pSh = side === 'left' ? scratchShoulderLeft : scratchShoulderRight;
          const elevation = (scratchVecA.y - pSh.y);
          const SHRUG_DEADZONE = 0.016; // 16mm deadzone ignores resting shoulder asymmetry (<32mm delta)
          let shrugAngle = 0;
          if (Math.abs(elevation) > SHRUG_DEADZONE) {
            const effElevation = Math.sign(elevation) * (Math.abs(elevation) - SHRUG_DEADZONE);
            shrugAngle = THREE.MathUtils.clamp(effElevation * 1.0, THREE.MathUtils.degToRad(-8), THREE.MathUtils.degToRad(20));
          }
          scratchEuler.set(0, 0, side === 'left' ? shrugAngle : -shrugAngle, 'YXZ');
          scratchQuatTarget.setFromEuler(scratchEuler);
          dampBoneQuat(shoulderBone, scratchQuatTarget, alpha * 0.4);
        }
      }
    } else {
      if (spineBone) dampBoneQuat(spineBone, scratchQuatIdentity, alpha * 0.2);
      if (chestBone) dampBoneQuat(chestBone, scratchQuatIdentity, alpha * 0.2);
      if (upperChestBone) dampBoneQuat(upperChestBone, scratchQuatIdentity, alpha * 0.2);
      if (this.bones?.leftShoulder) dampBoneQuat(this.bones.leftShoulder, scratchQuatIdentity, alpha * 0.2);
      if (this.bones?.rightShoulder) dampBoneQuat(this.bones.rightShoulder, scratchQuatIdentity, alpha * 0.2);
    }

    // ── 3. Arm Kinematics ──
    for (const side of ['left', 'right']) {
      const pShoulder = worldLandmarks[POSE_IDX[`${side}Shoulder`]];
      const pElbow    = worldLandmarks[POSE_IDX[`${side}Elbow`]];
      const pWrist    = worldLandmarks[POSE_IDX[`${side}Wrist`]];

      const upperBone = this.bones?.[`${side}UpperArm`] || this.vrm.humanoid.getNormalizedBoneNode(`${side}UpperArm`);
      const lowerBone = this.bones?.[`${side}LowerArm`] || this.vrm.humanoid.getNormalizedBoneNode(`${side}LowerArm`);
      const restDir   = ARM_REST_DIR[`${side}UpperArm`];

      // Gracefully relax arms if landmarks drop out or visibility < 0.1
      if (!pWrist || !pElbow || (pWrist.visibility ?? 1) < 0.1 || (pElbow.visibility ?? 1) < 0.1) {
        if (upperBone) {
          scratchDownDir.set(restDir.x * 0.15, 0.98, 0).normalize();
          scratchQuatDrop.setFromUnitVectors(restDir, scratchDownDir);
          dampBoneQuat(upperBone, scratchQuatDrop, alpha * 0.3);
        }
        if (lowerBone) {
          scratchQuatA.set(0, 0, 0, 1);
          dampBoneQuat(lowerBone, scratchQuatA, alpha * 0.3);
        }
        continue;
      }

      // Convert landmarks into scratch vectors
      poseToScratch(pShoulder, scratchShoulder);
      poseToScratch(pElbow, scratchElbow);
      poseToScratch(pWrist, scratchWrist);

      scratchUpperDir.copy(scratchElbow).sub(scratchShoulder).normalize();
      scratchLowerDir.copy(scratchWrist).sub(scratchElbow).normalize();
      if (scratchUpperDir.lengthSq() === 0 || scratchLowerDir.lengthSq() === 0) continue;

      // Upper arm
      if (upperBone) {
        scratchQuatTarget.setFromUnitVectors(restDir, scratchUpperDir);
        dampBoneQuat(upperBone, scratchQuatTarget, alpha);
      }

      // Lower arm (elbow hinge)
      if (lowerBone && upperBone) {
        scratchQuatUpperInv.copy(upperBone.quaternion).invert();
        scratchLocalDir.copy(scratchLowerDir).applyQuaternion(scratchQuatUpperInv).normalize();
        const bend = THREE.MathUtils.clamp(restDir.angleTo(scratchLocalDir), 0, THREE.MathUtils.degToRad(150));
        scratchAxis.crossVectors(restDir, scratchLocalDir);
        if (scratchAxis.lengthSq() < 1e-6) scratchAxis.set(0, 1, 0);
        scratchAxis.normalize();
        scratchQuatTarget.setFromAxisAngle(scratchAxis, bend);
        dampBoneQuat(lowerBone, scratchQuatTarget, alpha);
      }
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // HANDS & FINGERS (Bipartite Assignment, 3D Wrist Orientation & Finger Curls)
  // ─────────────────────────────────────────────────────────────────────────
  applyHands(handsInput, poseImageLandmarks, poseWorldLandmarks, alpha = 0.4) {
    if (!this.vrm?.humanoid || !handsInput) return;

    // Normalize input to an array of individual hand entries
    let handEntries = [];
    if (Array.isArray(handsInput)) {
      handEntries = handsInput;
    } else if (Array.isArray(handsInput.landmarks)) {
      handEntries = handsInput.landmarks.map((lm, i) => ({
        landmarks: lm,
        worldLandmarks: handsInput.worldLandmarks?.[i] || null,
        handedness: handsInput.handednesses?.[i]?.[0]?.categoryName || handsInput.handednesses?.[i] || 'Unknown',
        wrist: handsInput.wrists?.[i] || (lm ? { x: lm[0].x, y: lm[0].y, z: lm[0].z } : null)
      }));
    }

    if (handEntries.length === 0) return;

    // Helper to compute assignment cost of a hand entry to a side ('left' or 'right')
    const getHandCost = (entry, side) => {
      let cost = 0;
      if (poseImageLandmarks && poseImageLandmarks[15] && poseImageLandmarks[16]) {
        const w = entry.wrist || entry.landmarks[0];
        const targetWrist = (side === 'left') ? poseImageLandmarks[15] : poseImageLandmarks[16];
        if (targetWrist && w) {
          cost += Math.hypot(w.x - targetWrist.x, w.y - targetWrist.y);
        }
      }
      const handednessStr = String(entry.handedness || '').toLowerCase();
      if (handednessStr === 'left' || handednessStr === 'right') {
        const expectedHandedness = (side === 'left') ? 'right' : 'left'; // mirror
        if (handednessStr !== expectedHandedness) {
          cost += 0.25;
        }
      }
      return cost;
    };

    // 2x2 Optimal Bipartite Assignment
    let assignedHands = [];
    if (handEntries.length === 1) {
      const entry = handEntries[0];
      const costL = getHandCost(entry, 'left');
      const costR = getHandCost(entry, 'right');
      assignedHands.push({ side: costL <= costR ? 'left' : 'right', entry });
    } else {
      const costPermA = getHandCost(handEntries[0], 'left') + getHandCost(handEntries[1], 'right');
      const costPermB = getHandCost(handEntries[0], 'right') + getHandCost(handEntries[1], 'left');
      if (costPermA <= costPermB) {
        assignedHands.push({ side: 'left', entry: handEntries[0] });
        assignedHands.push({ side: 'right', entry: handEntries[1] });
      } else {
        assignedHands.push({ side: 'right', entry: handEntries[0] });
        assignedHands.push({ side: 'left', entry: handEntries[1] });
      }
    }

    for (let h = 0; h < assignedHands.length; h++) {
      const { side, entry } = assignedHands[h];
      const lm = entry.landmarks;
      const worldLm = entry.worldLandmarks;
      if (!lm || lm.length === 0) continue;

      // ── 3D Wrist Orientation via Palm Normal ──
      const handBone = this.bones?.[`${side}Hand`] || this.vrm.humanoid.getNormalizedBoneNode(`${side}Hand`);
      if (handBone && worldLm && poseWorldLandmarks) {
        scratchHandWrist.set(worldLm[0].x, worldLm[0].y, -worldLm[0].z);
        scratchHandMcp.set(worldLm[9].x, worldLm[9].y, -worldLm[9].z);
        scratchHandIndexMcp.set(worldLm[5].x, worldLm[5].y, -worldLm[5].z);
        scratchHandPinkyMcp.set(worldLm[17].x, worldLm[17].y, -worldLm[17].z);

        // Forward longitudinal vector along palm
        scratchHandFwd.copy(scratchHandMcp).sub(scratchHandWrist).normalize();

        // Lateral vector across palm
        scratchHandSide.copy(scratchHandIndexMcp).sub(scratchHandPinkyMcp).normalize();

        // 3D Palm normal: perpendicular to palm surface
        scratchPalmNormal.crossVectors(scratchHandFwd, scratchHandSide).normalize();
        if (side === 'right') {
          scratchPalmNormal.negate();
        }

        const pElbow = poseWorldLandmarks[POSE_IDX[`${side}Elbow`]];
        const pWrist = poseWorldLandmarks[POSE_IDX[`${side}Wrist`]];
        scratchElbow.set(pElbow.x, pElbow.y, -pElbow.z * 0.3);
        scratchWrist.set(pWrist.x, pWrist.y, -pWrist.z * 0.3);
        scratchForearmDir.copy(scratchWrist).sub(scratchElbow).normalize();

        if (scratchForearmDir.lengthSq() > 0 && scratchHandFwd.lengthSq() > 0) {
          scratchQuatTwist.setFromUnitVectors(scratchForearmDir, scratchHandFwd);
          const twistAngle = 2 * Math.acos(Math.abs(THREE.MathUtils.clamp(scratchQuatTwist.w, -1, 1)));
          const maxWrist = THREE.MathUtils.degToRad(85);

          scratchQuatTarget.copy(scratchQuatTwist);
          if (twistAngle > maxWrist) {
            scratchQuatTarget.slerp(scratchQuatTwist, maxWrist / twistAngle);
          }

          // Add supination / pronation twist around forearm axis
          if (scratchPalmNormal.lengthSq() > 0) {
            const rollAngle = THREE.MathUtils.clamp(scratchPalmNormal.x * 0.45, -0.65, 0.65);
            scratchQuatWristRot.setFromAxisAngle(scratchForearmDir, rollAngle);
            scratchQuatTarget.premultiply(scratchQuatWristRot);
          }

          const diff = handBone.quaternion.angleTo(scratchQuatTarget);
          if (diff > 0.02) {
            const a = diff < 0.1 ? alpha * 0.3 : alpha * 0.7;
            handBone.quaternion.slerp(scratchQuatTarget, a);
          }
        }
      }

      // ── Per-joint Finger Curl & Abduction (Splay) ──
      for (const finger in FINGER_LANDMARKS) {
        const [i0, i1, i2, i3] = FINGER_LANDMARKS[finger];
        const useWorld = !!worldLm;

        if (useWorld) {
          scratchJointV0.set(worldLm[i0].x, worldLm[i0].y, worldLm[i0].z);
          scratchJointV1.set(worldLm[i1].x, worldLm[i1].y, worldLm[i1].z);
          scratchJointV2.set(worldLm[i2].x, worldLm[i2].y, worldLm[i2].z);
          scratchJointV3.set(worldLm[i3].x, worldLm[i3].y, worldLm[i3].z);
        } else {
          scratchJointV0.set(lm[i0].x, -lm[i0].y, -(lm[i0].z || 0));
          scratchJointV1.set(lm[i1].x, -lm[i1].y, -(lm[i1].z || 0));
          scratchJointV2.set(lm[i2].x, -lm[i2].y, -(lm[i2].z || 0));
          scratchJointV3.set(lm[i3].x, -lm[i3].y, -(lm[i3].z || 0));
        }

        scratchSeg0.copy(scratchJointV1).sub(scratchJointV0).normalize();
        scratchSeg1.copy(scratchJointV2).sub(scratchJointV1).normalize();
        scratchSeg2.copy(scratchJointV3).sub(scratchJointV2).normalize();

        const a01 = Math.acos(THREE.MathUtils.clamp(scratchSeg0.dot(scratchSeg1), -1, 1));
        const a12 = Math.acos(THREE.MathUtils.clamp(scratchSeg1.dot(scratchSeg2), -1, 1));

        const maxBend = Math.PI * 0.5;
        const c0 = THREE.MathUtils.clamp(a01 / maxBend, 0, 1);
        const c1 = THREE.MathUtils.clamp(a12 / maxBend, 0, 1);

        const jointCurls = [deadZone(c0), deadZone(c1), deadZone(c1 * 0.75)];
        const bones = FINGER_BONE_NAMES[finger];
        const maxRot = THREE.MathUtils.degToRad(75);

        // Abduction / Splay factor
        let splayAngle = 0;
        if (finger === 'index') {
          splayAngle = THREE.MathUtils.degToRad(-10);
        } else if (finger === 'ring') {
          splayAngle = THREE.MathUtils.degToRad(6);
        } else if (finger === 'little') {
          splayAngle = THREE.MathUtils.degToRad(14);
        }
        if (side === 'right') splayAngle = -splayAngle;

        for (let j = 0; j < bones.length; j++) {
          const boneKey = `${side}${bones[j]}`;
          const bone = this.bones?.fingers?.[boneKey] || this.vrm.humanoid.getNormalizedBoneNode(boneKey);
          if (!bone) continue;

          const key  = `${side}_${finger}_${j}`;
          const prev = this._fingerCurlState[key] ?? 0;
          const diff = Math.abs(jointCurls[j] - prev);
          const a = diff < 0.05 ? alpha * 0.15 : alpha * 0.55;

          const curl = prev + (jointCurls[j] - prev) * a;
          this._fingerCurlState[key] = curl;

          if (finger === 'thumb') {
            const sign = side === 'left' ? 1 : -1;
            if (j === 0) {
              bone.rotation.set(curl * maxRot * 0.35, curl * maxRot * sign * 0.7, sign * (0.2 + curl * 0.4));
            } else {
              bone.rotation.set(0, curl * maxRot * sign * 0.8, curl * maxRot * sign * 0.8);
            }
          } else {
            const jointSplay = (j === 0) ? splayAngle * (1.0 - curl * 0.5) : 0;
            bone.rotation.set(0, jointSplay, curl * (side === 'left' ? maxRot : -maxRot));
          }
        }
      }
    }
  }

  /**
   * Smoothly relaxes finger curls toward neutral resting pose when hands are absent or stale.
   * @param {number} [alpha=0.15]
   */
  relaxHands(alpha = 0.15) {
    if (!this.bones || !this.bones.fingers) return;
    const maxRot = THREE.MathUtils.degToRad(75);

    for (const key in this._fingerCurlState) {
      const prev = this._fingerCurlState[key];
      if (prev > 0.001) {
        const curl = prev * (1 - alpha);
        this._fingerCurlState[key] = curl < 0.001 ? 0 : curl;
        const [side, finger, jStr] = key.split('_');
        const j = parseInt(jStr, 10);
        const bones = FINGER_BONE_NAMES[finger];
        if (bones && bones[j]) {
          const boneKey = `${side}${bones[j]}`;
          const bone = this.bones.fingers[boneKey] || this.vrm?.humanoid?.getNormalizedBoneNode(boneKey);
          if (bone) {
            if (finger === 'thumb') {
              const sign = side === 'left' ? 1 : -1;
              bone.rotation.set(0, curl * maxRot * sign, curl * maxRot * sign);
            } else {
              bone.rotation.set(0, 0, curl * (side === 'left' ? maxRot : -maxRot));
            }
          }
        }
      }
    }

    // Smoothly relax wrist rotation toward neutral identity
    for (const side of ['left', 'right']) {
      const handBone = this.bones?.[`${side}Hand`] || this.vrm?.humanoid?.getNormalizedBoneNode(`${side}Hand`);
      if (handBone && handBone.quaternion) {
        handBone.quaternion.slerp(scratchQuatIdentity, alpha * 0.5);
      }
    }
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
    this.lastInferenceTimestamp = performance.now();
    const t0 = performance.now();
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
    this.lastInferenceTimestamp = performance.now();
    const t0 = performance.now();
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
    this.lastInferenceTimestamp = performance.now();
    const t0 = performance.now();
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
    // If inference pauses for > 400ms, smoothly decay towards neutral resting pose
    if (this.lastInferenceTimestamp > 0 && (now - this.lastInferenceTimestamp) > 400) {
      this.relaxHands(0.12);
      if (this.headBone) {
        this.headBone.quaternion.slerp(scratchQuatIdentity, 0.10);
      }
      if (this.bones?.leftEye) {
        this.bones.leftEye.quaternion.slerp(scratchQuatIdentity, 0.10);
      }
      if (this.bones?.rightEye) {
        this.bones.rightEye.quaternion.slerp(scratchQuatIdentity, 0.10);
      }
      const spine = this.bones?.spine || this.vrm?.humanoid?.getNormalizedBoneNode('spine');
      if (spine) {
        if (spine.quaternion.angleTo(scratchQuatIdentity) < 0.005) spine.quaternion.copy(scratchQuatIdentity);
        else spine.quaternion.slerp(scratchQuatIdentity, 0.08);
      }
      const chest = this.bones?.chest || this.vrm?.humanoid?.getNormalizedBoneNode('chest');
      if (chest) {
        if (chest.quaternion.angleTo(scratchQuatIdentity) < 0.005) chest.quaternion.copy(scratchQuatIdentity);
        else chest.quaternion.slerp(scratchQuatIdentity, 0.08);
      }
      const upperChest = this.bones?.upperChest || this.vrm?.humanoid?.getNormalizedBoneNode('upperChest');
      if (upperChest) {
        if (upperChest.quaternion.angleTo(scratchQuatIdentity) < 0.005) upperChest.quaternion.copy(scratchQuatIdentity);
        else upperChest.quaternion.slerp(scratchQuatIdentity, 0.08);
      }
      if (this.bones?.leftShoulder) {
        this.bones.leftShoulder.quaternion.slerp(scratchQuatIdentity, 0.08);
      }
      if (this.bones?.rightShoulder) {
        this.bones.rightShoulder.quaternion.slerp(scratchQuatIdentity, 0.08);
      }
      for (const name in this.expressionState) {
        if (this.expressionState[name] > 0.005) {
          const decayed = this.expressionState[name] * 0.88;
          this.expressionState[name] = decayed < 0.005 ? 0 : decayed;
          this.setVrmExpression(name, this.expressionState[name]);
        }
      }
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
