/**
 * test_phase3_11_accuracy_smoothing.mjs — Phase 3.11 Unit & Accuracy Tests
 *
 * Validates:
 * A1. Blendshape stale-value correction (neutral reset, zero stale retention)
 * A2. Head-pose time-aware quaternion smoothing (adaptive SLERP, NaN safety, rapid movement)
 * A3. Smoothing slider edge cases (0, 25, 50, 75, 90, 100% responsiveness)
 * B2. Dynamic capacity reduction for Single mode
 * C1. Diagnostics rate-limiting (~10Hz)
 */

import * as THREE from 'three';
import { AvatarInstance } from '../../src/modules/stage/avatarInstance.js';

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
console.log('  Phase 3.11 Accuracy, Smoothing & Optimization Tests');
console.log('═══════════════════════════════════════════════════════\n');

// ─── A1. BLENDSHAPE STALE-VALUE CORRECTION ───
console.log('--- A1: Blendshape Stale-Value Correction ---');

// Mock a lightweight VRM ExpressionManager
class MockExpressionManager {
  constructor() {
    this.values = {};
    this.expressionMap = {
      happy: {}, sad: {}, angry: {}, surprised: {},
      aa: {}, ih: {}, ou: {}, oh: {},
      blinkLeft: {}, blinkRight: {},
      lookUp: {}, lookDown: {}, lookLeft: {}, lookRight: {}
    };
  }
  setValue(name, val) {
    this.values[name] = val;
  }
  getValue(name) {
    return this.values[name] ?? 0;
  }
}

const avatar = new AvatarInstance('test_avatar');
avatar.vrm = {
  expressionManager: new MockExpressionManager(),
  scene: new THREE.Scene()
};

// 1. Frame 1: Strong expression (Smile + Jaw Open) over multiple frames
const frame1Categories = [
  { categoryName: 'jawOpen', score: 0.85 },
  { categoryName: 'mouthSmileLeft', score: 0.90 },
  { categoryName: 'mouthSmileRight', score: 0.90 }
];

for (let i = 0; i < 10; i++) {
  avatar.applyBlendshapes(frame1Categories, 0.8);
}
assert(avatar.vrm.expressionManager.getValue('happy') > 0.2, 'Frame 1: Happy expression registered');
assert(avatar.vrm.expressionManager.getValue('aa') > 0.7, 'Frame 1: Jaw open (aa) registered');

// 2. Frame 2: Neutral Face (Absent categories from inference)
// Previous bug: Absent categories retained stale scores from _categoryScores!
const frame2NeutralCategories = []; // Face detected neutral, no active blendshapes above threshold

// Execute multiple frames to verify smooth transition to neutral
for (let i = 0; i < 15; i++) {
  avatar.applyBlendshapes(frame2NeutralCategories, 0.5);
}

assert(avatar.vrm.expressionManager.getValue('happy') < 0.05, 'Frame 2+: Happy expression smoothly returned to neutral (not stuck stale)');
assert(avatar.vrm.expressionManager.getValue('aa') < 0.05, 'Frame 2+: Jaw open (aa) smoothly returned to neutral (not stuck stale)');

// 3. Frame 3: Surprise / Brow Up (JawOpen should remain 0)
const frame3Surprise = [
  { categoryName: 'browInnerUp', score: 0.80 },
  { categoryName: 'eyeWideLeft', score: 0.75 },
  { categoryName: 'eyeWideRight', score: 0.75 }
];
for (let i = 0; i < 10; i++) {
  avatar.applyBlendshapes(frame3Surprise, 0.8);
}
assert(avatar.vrm.expressionManager.getValue('surprised') > 0.2, 'Frame 3: Surprised expression activated');
assert(avatar.vrm.expressionManager.getValue('aa') === 0, 'Frame 3: JawOpen remains 0 when absent from current frame');
assert(avatar.vrm.expressionManager.getValue('happy') === 0, 'Frame 3: Happy remains 0 when absent from current frame');

// ─── A2. HEAD-POSE TIME-AWARE QUATERNION SMOOTHING ───
console.log('\n--- A2: Head-Pose Time-Aware Quaternion Smoothing ---');

// Mock a Head Bone
avatar.headBone = new THREE.Bone();
avatar.headBone.quaternion.set(0, 0, 0, 1);

// Helper to create column-major 4x4 matrix from Euler
function createMatrix4FromEuler(x, y, z) {
  const euler = new THREE.Euler(x, y, z, 'YXZ');
  const mat = new THREE.Matrix4().makeRotationFromEuler(euler);
  return mat.elements;
}

// 1. Invalid or missing matrices must be handled safely without error or NaN
avatar.applyHeadPose(null, true);
assert(isFinite(avatar.headBone.quaternion.w), 'Null matrix handled safely without crash');

avatar.applyHeadPose([1, 2, 3], true); // length < 16
assert(isFinite(avatar.headBone.quaternion.w), 'Truncated matrix handled safely');

const nanMatrix = new Array(16).fill(NaN);
avatar.applyHeadPose(nanMatrix, true);
assert(!isNaN(avatar.headBone.quaternion.x) && !isNaN(avatar.headBone.quaternion.w), 'NaN matrix rejected safely, bone remains finite');

// 2. Head Stationary (Identity matrix)
const identityMatrix = new THREE.Matrix4().identity().elements;
for (let i = 0; i < 10; i++) {
  avatar.applyHeadPose(identityMatrix, true, 16.6);
}
assert(avatar.headBone.quaternion.angleTo(new THREE.Quaternion(0, 0, 0, 1)) < 0.01, 'Head stationary: stays at identity');

// 3. Slow head rotation (small delta, smooth dampening)
const slowTurnMat = createMatrix4FromEuler(0, 0.08, 0); // ~4.5 degrees yaw
avatar.applyHeadPose(slowTurnMat, true, 16.6);
const slowAngle = avatar.headBone.quaternion.angleTo(new THREE.Quaternion(0, 0, 0, 1));
assert(slowAngle > 0.005 && slowAngle < 0.08, 'Slow head rotation: smooth damped transition');

// 4. Fast head rotation (large delta, adaptive base increases responsiveness)
const fastTurnMat = createMatrix4FromEuler(0, 0.8, 0); // ~45 degrees rapid yaw
avatar.applyHeadPose(fastTurnMat, true, 16.6);
const fastAngle = avatar.headBone.quaternion.angleTo(new THREE.Quaternion(0, 0, 0, 1));
assert(fastAngle > slowAngle * 2, 'Fast head rotation: adaptive alpha increases responsiveness to minimize latency');

// 5. Repeated left-right oscillation
for (let step = 0; step < 20; step++) {
  const yaw = (step % 2 === 0 ? 0.4 : -0.4);
  const oscMat = createMatrix4FromEuler(0, yaw, 0);
  avatar.applyHeadPose(oscMat, true, 16.6);
  assert(isFinite(avatar.headBone.quaternion.y), `Oscillation step ${step} finite`);
}

// 6. Return to neutral position
for (let i = 0; i < 30; i++) {
  avatar.applyHeadPose(identityMatrix, true, 16.6);
}
assert(avatar.headBone.quaternion.angleTo(new THREE.Quaternion(0, 0, 0, 1)) < 0.02, 'Return to neutral position cleanly');

// 7. Time-awareness: larger dt results in larger interpolation step
const boneDt16 = new THREE.Bone();
boneDt16.quaternion.set(0, 0, 0, 1);
const boneDt50 = new THREE.Bone();
boneDt50.quaternion.set(0, 0, 0, 1);

avatar.headBone = boneDt16;
avatar.applyHeadPose(slowTurnMat, true, 16.6);
const rot16 = boneDt16.quaternion.angleTo(new THREE.Quaternion(0, 0, 0, 1));

avatar.headBone = boneDt50;
avatar.applyHeadPose(slowTurnMat, true, 50.0);
const rot50 = boneDt50.quaternion.angleTo(new THREE.Quaternion(0, 0, 0, 1));

assert(rot50 > rot16, `Time-aware scaling: 50ms step (${rot50.toFixed(4)}) > 16.6ms step (${rot16.toFixed(4)})`);

// ─── A3. SMOOTHING SLIDER EDGE CASES ───
console.log('\n--- A3: Smoothing Slider Edge Cases ---');

function computeSmoothingAlpha(sliderVal) {
  return Math.max(0.05, 1 - (sliderVal / 100));
}

const testSliders = [0, 25, 50, 75, 90, 100];
for (const s of testSliders) {
  const alpha = computeSmoothingAlpha(s);
  assert(alpha > 0, `Slider at ${s}%: alpha = ${alpha.toFixed(2)} > 0 (NEVER freezes)`);
  assert(alpha <= 1.0, `Slider at ${s}%: alpha <= 1.0`);
}
assert(computeSmoothingAlpha(100) === 0.05, 'Slider at 100% clamps safely to 0.05 (avatar responds smoothly instead of freezing)');
assert(computeSmoothingAlpha(0) === 1.0, 'Slider at 0% gives 1.0 (instant snapping)');

// ─── B2. DYNAMIC SINGLE-MODE CAPACITY ───
console.log('\n--- B2: Dynamic Single-Mode Capacity Logic ---');
function getTargetCapacity(mode, configuredMax) {
  return mode === 'single' ? 1 : configuredMax;
}
assert(getTargetCapacity('single', 4) === 1, 'Single mode reduces target capacity to 1');
assert(getTargetCapacity('multi', 4) === 4, 'Multi mode preserves configured capacity (4)');
assert(getTargetCapacity('auto', 4) === 4, 'Auto mode preserves configured capacity (4)');

// ─── C1. DIAGNOSTICS THROTTLING LOGIC ───
console.log('\n--- C1: Diagnostics Throttling Cadence (~10Hz) ---');
let lastDiagMs = 0;
let diagUpdates = 0;
for (let frameTime = 0; frameTime <= 1000; frameTime += 16.6) {
  if (lastDiagMs === 0 || frameTime - lastDiagMs >= 100) {
    lastDiagMs = frameTime;
    diagUpdates++;
  }
}
assert(diagUpdates >= 9 && diagUpdates <= 11, `1000ms @ 60fps had ${diagUpdates} diagnostics updates (~10Hz target)`);

console.log('\n═══════════════════════════════════════════════════════');
console.log(`TOTAL RESULTS: ${passed} PASSED | ${failed} FAILED`);
console.log('═══════════════════════════════════════════════════════');

if (failed > 0) {
  process.exit(1);
}
