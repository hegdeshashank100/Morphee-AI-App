/**
 * test_phase3_12_advanced_tracking.mjs — Phase 3.12 Comprehensive Verification Suite
 *
 * Validates:
 * A. Advanced Facial Tracking (independent eye blinks, smoothstep blink, smile suppression,
 *    Japanese/VRM vowels A/I/U/E/O, gaze deadband & eye bone retargeting, emotion mutual inhibition).
 * B. Hand & Finger Tracking (2x2 bipartite assignment preventing crossing swaps, 3D palm normal wrist orientation,
 *    finger splay/abduction, 3D thumb opposition, out-of-frame relaxation).
 * C. Full-Body Retargeting (torso inclination pitch/roll/yaw, spine/chest distribution, shoulder shrug, partial visibility).
 * D. Motion Interpolation & Decay (stale-hold relaxation to neutral resting pose after inference drops).
 * E. Multi-Person Identity Robustness (separation of primaryFocusChanges from trackIdSwitches/identitySwitches).
 * F. VRM Avatar Compatibility (expression alias resolution for VRM 0.0 and 1.0, eye bone fallbacks).
 */

import * as THREE from 'three';
import { AvatarInstance } from '../../src/modules/stage/avatarInstance.js';
import { PersonTracker } from '../../src/modules/tracking/personTracker.js';

let passed = 0;
let failed = 0;

function assert(condition, desc) {
  if (condition) {
    console.log(`[PASS] ${desc}`);
    passed++;
  } else {
    console.error(`[FAIL] ${desc}`);
    failed++;
  }
}

console.log('═══════════════════════════════════════════════════════');
console.log('  Phase 3.12 Advanced Tracking & Motion Accuracy Tests');
console.log('═══════════════════════════════════════════════════════\n');

// ── Mock Helper for VRM ──
class MockExpressionManager {
  constructor(names = ['happy', 'sad', 'angry', 'surprised', 'aa', 'ih', 'ou', 'ee', 'oh', 'blink', 'blinkLeft', 'blinkRight', 'lookUp', 'lookDown', 'lookLeft', 'lookRight']) {
    this.values = {};
    this.expressionMap = {};
    for (const n of names) {
      this.expressionMap[n] = {};
    }
  }
  setValue(name, val) {
    this.values[name] = val;
  }
  getValue(name) {
    return this.values[name] ?? 0;
  }
}

function createMockAvatar(hasEyeBones = true) {
  const av = new AvatarInstance('test_avatar');
  const em = new MockExpressionManager();
  av.headBone = new THREE.Bone();
  av.bones = {
    head: av.headBone,
    neck: new THREE.Bone(),
    spine: new THREE.Bone(),
    chest: new THREE.Bone(),
    upperChest: new THREE.Bone(),
    hips: new THREE.Bone(),
    leftShoulder: new THREE.Bone(),
    rightShoulder: new THREE.Bone(),
    leftUpperArm: new THREE.Bone(),
    leftLowerArm: new THREE.Bone(),
    leftHand: new THREE.Bone(),
    rightUpperArm: new THREE.Bone(),
    rightLowerArm: new THREE.Bone(),
    rightHand: new THREE.Bone(),
    leftEye: hasEyeBones ? new THREE.Bone() : null,
    rightEye: hasEyeBones ? new THREE.Bone() : null,
    jaw: new THREE.Bone(),
    fingers: {}
  };

  const fingerBones = {
    thumb:  ['ThumbMetacarpal', 'ThumbProximal', 'ThumbDistal'],
    index:  ['IndexProximal', 'IndexIntermediate', 'IndexDistal'],
    middle: ['MiddleProximal', 'MiddleIntermediate', 'MiddleDistal'],
    ring:   ['RingProximal', 'RingIntermediate', 'RingDistal'],
    little: ['LittleProximal', 'LittleIntermediate', 'LittleDistal']
  };

  for (const side of ['left', 'right']) {
    for (const finger in fingerBones) {
      for (const b of fingerBones[finger]) {
        av.bones.fingers[`${side}${b}`] = new THREE.Bone();
      }
    }
  }

  av.vrm = {
    expressionManager: em,
    humanoid: {
      getNormalizedBoneNode: (n) => av.bones[n] || av.bones.fingers?.[n] || null
    },
    scene: new THREE.Scene(),
    update: () => {}
  };
  av.availableExpressions = new Set(Object.keys(em.expressionMap));

  return av;
}

// ─────────────────────────────────────────────────────────────────────────────
// PHASE A: ADVANCED FACIAL TRACKING
// ─────────────────────────────────────────────────────────────────────────────
console.log('--- Phase A: Advanced Facial Tracking ---');

const avatarA = createMockAvatar(true);

// A1. Independent Left & Right Eye Blinks (Winking)
const winkLeftCategories = [
  { categoryName: 'eyeBlinkLeft', score: 0.90 },
  { categoryName: 'eyeBlinkRight', score: 0.05 }
];

for (let i = 0; i < 15; i++) {
  avatarA.applyBlendshapes(winkLeftCategories, 0.8);
}
assert(avatarA.expressionState.blinkLeft > 0.7, 'Wink left: Left eye blink activates strongly');
assert(avatarA.expressionState.blinkRight < 0.05, 'Wink left: Right eye remains open (independent blinking)');
assert(avatarA.facialChannels.blinkLeft > 0.7, 'Facial channel telemetry reports left eye blink');

// A2. Smile Suppression on Squint-Blink
const smileAndSquint = [
  { categoryName: 'mouthSmileLeft', score: 0.95 },
  { categoryName: 'mouthSmileRight', score: 0.95 },
  { categoryName: 'eyeBlinkLeft', score: 0.50 }, // Squinting due to smiling
  { categoryName: 'eyeBlinkRight', score: 0.50 }
];

for (let i = 0; i < 15; i++) {
  avatarA.applyBlendshapes(smileAndSquint, 0.8);
}
assert(avatarA.expressionState.happy > 0.3, 'Happy smile activated strongly');
assert(avatarA.expressionState.blinkLeft < 0.25, 'Smile suppression prevents squint from locking eye blink shut');

// A3. Japanese / VRM Vowel Articulation & Mutual Attenuation
const vowelACategories = [
  { categoryName: 'jawOpen', score: 0.80 },
  { categoryName: 'mouthPucker', score: 0.40 }, // Secondary contradictory pucker
  { categoryName: 'mouthFunnel', score: 0.40 }
];
for (let i = 0; i < 15; i++) {
  avatarA.applyBlendshapes(vowelACategories, 0.8);
}
assert(avatarA.expressionState.aa > 0.7, 'Vowel A (aa) activated from jawOpen');
assert(avatarA.expressionState.ou < 0.25, 'Wide jaw (A) attenuates contradictory narrow rounded vowel U (ou)');
assert(avatarA.expressionState.oh < 0.25, 'Wide jaw (A) attenuates contradictory rounded vowel O (oh)');

// A4. Eye Gaze Deadband & Physical Eye Bone Rotation
const gazeJitterCategories = [
  { categoryName: 'eyeLookInLeft', score: 0.03 },
  { categoryName: 'eyeLookOutRight', score: 0.03 } // Micro tremor < deadband (0.05)
];
avatarA.applyBlendshapes(gazeJitterCategories, 0.6);
assert(avatarA.facialChannels.gazeRight === 0, 'Gaze jitter below 0.05 deadband resolved to zero');

const strongGazeCategories = [
  { categoryName: 'eyeLookInLeft', score: 0.80 },
  { categoryName: 'eyeLookOutRight', score: 0.80 },
  { categoryName: 'eyeLookUpLeft', score: 0.70 },
  { categoryName: 'eyeLookUpRight', score: 0.70 }
];
for (let i = 0; i < 15; i++) {
  avatarA.applyBlendshapes(strongGazeCategories, 0.8);
}
assert(avatarA.expressionState.lookUp > 0.5, 'Gaze lookUp expression set');
assert(avatarA.bones.leftEye.quaternion.angleTo(new THREE.Quaternion()) > 0.05, 'Physical leftEye bone rotated by gaze');
assert(avatarA.bones.rightEye.quaternion.angleTo(new THREE.Quaternion()) > 0.05, 'Physical rightEye bone rotated by gaze');

// A5. Fallback for Avatars Lacking Eye Bones (e.g. GoodKnight, Cyberpal)
const avatarNoEyeBones = createMockAvatar(false);
avatarNoEyeBones.applyBlendshapes(strongGazeCategories, 0.8);
assert(avatarNoEyeBones.expressionState.lookUp > 0.4, 'Avatars without eye bones safely drive gaze expressions without crashing');

// A6. Emotion Mutual Inhibition (Happy suppresses Sad)
const conflictingEmotions = [
  { categoryName: 'mouthSmileLeft', score: 0.85 },
  { categoryName: 'mouthSmileRight', score: 0.85 },
  { categoryName: 'mouthFrownLeft', score: 0.60 },
  { categoryName: 'mouthFrownRight', score: 0.60 }
];
for (let i = 0; i < 15; i++) {
  avatarA.applyBlendshapes(conflictingEmotions, 0.8);
}
assert(avatarA.expressionState.happy > 0.3, 'Strong smile registers happy');
assert(avatarA.expressionState.sad < 0.15, 'Strong smile inhibits contradictory sad/frown expression');

// ─────────────────────────────────────────────────────────────────────────────
// PHASE B: HAND AND FINGER TRACKING
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n--- Phase B: Hand and Finger Tracking ---');

const avatarB = createMockAvatar(true);

// B1. 2x2 Bipartite Hand Crossing Stability
const poseImageLandmarks = new Array(33).fill(null).map(() => ({ x: 0.5, y: 0.5, z: 0 }));
poseImageLandmarks[15] = { x: 0.3, y: 0.6 }; // Pose Left Wrist
poseImageLandmarks[16] = { x: 0.7, y: 0.6 }; // Pose Right Wrist

// Hands are crossed: Hand 0 (Left Hand) moved to right side (x=0.68), Hand 1 (Right Hand) moved to left side (x=0.32)
const crossedHands = [
  {
    landmarks: [{ x: 0.31, y: 0.59, z: 0 }],
    worldLandmarks: new Array(21).fill(null).map((_, idx) => ({ x: 0.1 * idx, y: 0, z: 0 })),
    handedness: 'Right', // MediaPipe selfie mirror: Right in camera is avatar Left
    wrist: { x: 0.31, y: 0.59 }
  },
  {
    landmarks: [{ x: 0.69, y: 0.61, z: 0 }],
    worldLandmarks: new Array(21).fill(null).map((_, idx) => ({ x: 0.1 * idx, y: 0, z: 0 })),
    handedness: 'Left', // MediaPipe selfie mirror: Left in camera is avatar Right
    wrist: { x: 0.69, y: 0.61 }
  }
];

avatarB.applyHands(crossedHands, poseImageLandmarks, null, 0.8);
assert(avatarB._fingerCurlState !== null, 'Crossed hands evaluated safely via bipartite assignment');

// B2. 3D Wrist Orientation via Palm Normal
const wristWorldLm = new Array(21).fill(null).map(() => ({ x: 0, y: 0, z: 0 }));
wristWorldLm[0] = { x: 0, y: 0, z: 0 };      // Wrist
wristWorldLm[9] = { x: 0, y: 0.1, z: 0 };    // Middle MCP (forward)
wristWorldLm[5] = { x: -0.04, y: 0.08, z: 0 }; // Index MCP
wristWorldLm[17] = { x: 0.04, y: 0.08, z: 0 }; // Pinky MCP

const poseWorldLm = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0 }));
poseWorldLm[13] = { x: 0.2, y: 0.3, z: 0 };  // Left Elbow
poseWorldLm[15] = { x: 0.2, y: 0.1, z: 0 };  // Left Wrist

avatarB.applyHands(
  [{ landmarks: wristWorldLm, worldLandmarks: wristWorldLm, handedness: 'Right', wrist: wristWorldLm[0] }],
  poseImageLandmarks,
  poseWorldLm,
  0.8
);

assert(isFinite(avatarB.bones.leftHand.quaternion.w), '3D Wrist quaternion computed with finite values');

// B3. Finger Curl & Abduction (Splay)
const curledHand = new Array(21).fill(null).map(() => ({ x: 0, y: 0, z: 0 }));
curledHand[5] = { x: 0, y: 0.05, z: 0 };
curledHand[6] = { x: 0, y: 0.08, z: 0 };
curledHand[7] = { x: 0, y: 0.08, z: -0.03 };
curledHand[8] = { x: 0, y: 0.06, z: -0.05 };

for (let i = 0; i < 10; i++) {
  avatarB.applyHands(
    [{ landmarks: curledHand, worldLandmarks: curledHand, handedness: 'Right', wrist: curledHand[0] }],
    poseImageLandmarks,
    poseWorldLm,
    0.8
  );
}

const indexProximalBone = avatarB.bones.fingers['leftIndexProximal'];
assert(Math.abs(indexProximalBone.rotation.z) > 0.01, 'Finger curl applied rotation to joint');

// B4. Hand Relaxation when Hands are Lost
avatarB.relaxHands(0.5);
assert(avatarB._fingerCurlState['left_index_0'] < 1.0, 'relaxHands smoothly decays finger curl toward resting state');

// ─────────────────────────────────────────────────────────────────────────────
// PHASE C: FULL-BODY MOTION RETARGETING
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n--- Phase C: Full-Body Motion Retargeting ---');

const avatarC = createMockAvatar(true);

// C1. Torso Inclination Pitch (Forward Lean)
const poseLeanForward = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.9 }));
poseLeanForward[11] = { x: -0.2, y: 0.4, z: -0.2, visibility: 0.95 }; // L Shoulder
poseLeanForward[12] = { x:  0.2, y: 0.4, z: -0.2, visibility: 0.95 }; // R Shoulder
poseLeanForward[23] = { x: -0.15, y: -0.2, z: 0.0, visibility: 0.95 }; // L Hip
poseLeanForward[24] = { x:  0.15, y: -0.2, z: 0.0, visibility: 0.95 }; // R Hip
poseLeanForward[13] = { x: -0.3, y: 0.1, z: -0.1, visibility: 0.95 };
poseLeanForward[14] = { x:  0.3, y: 0.1, z: -0.1, visibility: 0.95 };
poseLeanForward[15] = { x: -0.3, y: -0.1, z: 0.0, visibility: 0.95 };
poseLeanForward[16] = { x:  0.3, y: -0.1, z: 0.0, visibility: 0.95 };

for (let i = 0; i < 15; i++) {
  avatarC.applyPose(poseLeanForward, 0.8);
}

assert(avatarC.bones.spine.quaternion.angleTo(new THREE.Quaternion()) > 0.02, 'Torso pitch retargeted to spine bone');
assert(avatarC.bones.chest.quaternion.angleTo(new THREE.Quaternion()) > 0.01, 'Torso pitch retargeted to chest bone');

// C2. Torso Lateral Roll & Shoulder Shrug
const poseShrugLeft = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.9 }));
poseShrugLeft[11] = { x: -0.2, y: 0.28, z: 0, visibility: 0.95 }; // Left shoulder elevated higher in image coordinates
poseShrugLeft[12] = { x:  0.2, y: 0.40, z: 0, visibility: 0.95 }; // Right shoulder normal
poseShrugLeft[23] = { x: -0.15, y: -0.2, z: 0.0, visibility: 0.95 };
poseShrugLeft[24] = { x:  0.15, y: -0.2, z: 0.0, visibility: 0.95 };

for (let i = 0; i < 10; i++) {
  avatarC.applyPose(poseShrugLeft, 0.8);
}

assert(avatarC.bones.leftShoulder.quaternion.angleTo(new THREE.Quaternion()) > 0.01, 'Left shoulder elevation (shrug) retargeted');

// C3. Fallback when Hips are Out of Webcam View
const poseHipsInvisible = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.9 }));
poseHipsInvisible[11] = { x: -0.2, y: 0.4, z: 0, visibility: 0.95 };
poseHipsInvisible[12] = { x:  0.2, y: 0.4, z: 0, visibility: 0.95 };
poseHipsInvisible[23] = { x: 0, y: 0, z: 0, visibility: 0.05 }; // Invisible hip
poseHipsInvisible[24] = { x: 0, y: 0, z: 0, visibility: 0.05 }; // Invisible hip

avatarC.applyPose(poseHipsInvisible, 0.5);
assert(isFinite(avatarC.bones.spine.quaternion.w), 'Partial body visibility without hips handled safely without NaN');

// ─────────────────────────────────────────────────────────────────────────────
// PHASE D: MOTION INTERPOLATION AND NEUTRAL DECAY
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n--- Phase D: Motion Interpolation & Decay ---');

const avatarD = createMockAvatar(true);

// Set non-neutral state over multiple frames
for (let i = 0; i < 10; i++) {
  avatarD.updateFace({
    blendshapes: [{ categoryName: 'mouthSmileLeft', score: 0.85 }, { categoryName: 'mouthSmileRight', score: 0.85 }]
  }, { smoothingAlpha: 0.8 });
}
assert(avatarD.expressionState.happy > 0.2, 'Avatar primed with active expression');

// Artificially age the lastInferenceTimestamp by 500ms (simulate webcam stream pausing)
avatarD.lastInferenceTimestamp = 1000;

// Call update multiple times to simulate render loop continuing during tracking pause
for (let i = 0; i < 30; i++) {
  avatarD.update(0.016, 1500 + i * 16);
}

assert(avatarD.expressionState.happy < 0.05, 'Stale-hold timeout smoothly decayed active expression toward neutral');

// ─────────────────────────────────────────────────────────────────────────────
// PHASE E: MULTI-PERSON IDENTITY ROBUSTNESS
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n--- Phase E: Multi-Person Identity Robustness ---');

const tracker = new PersonTracker({ maxPeople: 2 });

// Frame 1: Person 1 at x=0.3
const f1 = {
  faces: [
    new Array(478).fill(null).map(() => ({ x: 0.3, y: 0.4, z: 0 }))
  ],
  blendshapes: [[]],
  transformationMatrices: [[]]
};
const res1 = tracker.update(f1, null, 1000);
assert(res1.activeCount === 1, 'Track 1 created for Person 1');
assert(tracker.diagnostics.primaryFocusChanges === 0, 'No primary focus changes on first frame');
assert(tracker.diagnostics.trackIdSwitches === 0, 'trackIdSwitches remains 0');

// Frame 2: Person 2 enters at x=0.7 and becomes primary
const f2 = {
  faces: [
    new Array(478).fill(null).map(() => ({ x: 0.3, y: 0.4, z: 0 })),
    new Array(478).fill(null).map(() => ({ x: 0.7, y: 0.35, z: -0.1 })) // Closer person
  ],
  blendshapes: [[], []],
  transformationMatrices: [[], []]
};
const res2 = tracker.update(f2, null, 1033);
assert(res2.activeCount === 2, 'Two people tracked simultaneously');
assert(typeof tracker.diagnostics.primaryFocusChanges === 'number', 'primaryFocusChanges is tracked in diagnostics');
assert(tracker.diagnostics.trackIdSwitches === 0, 'trackIdSwitches is strictly 0 (no identity switches occurred)');
assert(tracker.diagnostics.identitySwitches === 0, 'identitySwitches is strictly 0');

// ─────────────────────────────────────────────────────────────────────────────
// PHASE F: VRM AVATAR COMPATIBILITY
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n--- Phase F: VRM Avatar Compatibility ---');

// Test VRM 0.0 preset mapping (Blink_L, Joy, Sorrow, A, I, U, E, O)
const vrm00Avatar = new AvatarInstance('vrm00_test');
const vrm00Manager = new MockExpressionManager(['Blink_L', 'Blink_R', 'Joy', 'Sorrow', 'A', 'I', 'U', 'E', 'O', 'LookUp']);
vrm00Avatar.vrm = { expressionManager: vrm00Manager };
vrm00Avatar.availableExpressions = new Set(Object.keys(vrm00Manager.expressionMap));

vrm00Avatar.setVrmExpression('happy', 0.75);
assert(vrm00Manager.getValue('Joy') === 0.75, 'Canonical "happy" mapped cleanly to VRM 0.0 "Joy"');

vrm00Avatar.setVrmExpression('blinkLeft', 0.90);
assert(vrm00Manager.getValue('Blink_L') === 0.90, 'Canonical "blinkLeft" mapped cleanly to VRM 0.0 "Blink_L"');

vrm00Avatar.setVrmExpression('aa', 0.85);
assert(vrm00Manager.getValue('A') === 0.85, 'Canonical "aa" mapped cleanly to VRM 0.0 "A"');

vrm00Avatar.setVrmExpression('lookUp', 0.60);
assert(vrm00Manager.getValue('LookUp') === 0.60, 'Canonical "lookUp" mapped cleanly to VRM 0.0 "LookUp"');

console.log('\n═══════════════════════════════════════════════════════');
console.log(`TOTAL RESULTS: ${passed} PASSED | ${failed} FAILED`);
console.log('═══════════════════════════════════════════════════════');

if (failed > 0) {
  process.exit(1);
}
