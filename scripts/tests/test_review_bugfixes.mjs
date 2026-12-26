/**
 * test_review_bugfixes.mjs — Targeted regression tests for:
 * 1. PerformanceManager AUTO mode no longer locks InferenceScheduler out of AUTO.
 * 2. AvatarInstance independent face/pose/hands staleness timestamps.
 * 3. handKinematics wrist rotation in model-root space on a REAL VRM 0.0 humanoid
 *    with rotateVRM0 applied and NON-straight wrist bends (pitch & yaw/side-to-side).
 * 4. MultiPersonHUD.reset() respects single-person maxPeople (0 / 1 ACTIVE).
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';

import { PerformanceManager, PERFORMANCE_TIERS } from '../../src/modules/performance/performanceManager.js';
import { InferenceScheduler } from '../../src/modules/core/inferenceScheduler.js';
import { AvatarInstance } from '../../src/modules/stage/avatarInstance.js';
import { applyHandKinematics } from '../../src/modules/stage/handKinematics.js';
import { applyBodyPose } from '../../src/modules/stage/bodyKinematics.js';
import { MultiPersonHUD } from '../../src/modules/ui/multiPersonHud.js';

global.self = global;
global.window = global;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');

let passed = 0;
let failed = 0;

function check(cond, msg) {
  if (cond) {
    console.log(`[PASS] ${msg}`);
    passed++;
  } else {
    console.error(`[FAIL] ${msg}`);
    failed++;
  }
}

async function loadRealVRM(filename) {
  const fullPath = path.join(ROOT, 'public/avatars', filename);
  const buf = fs.readFileSync(fullPath);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));

  const origErr = console.error;
  const origWarn = console.warn;
  console.error = () => {};
  console.warn = () => {};
  try {
    return await new Promise((resolve, reject) => {
      loader.parse(ab, '', (gltf) => {
        const vrm = gltf.userData.vrm;
        if (!vrm) return reject(new Error('No VRM in GLTF'));
        VRMUtils.rotateVRM0(vrm);
        vrm.scene.updateMatrixWorld(true);
        resolve(vrm);
      }, reject);
    });
  } finally {
    console.error = origErr;
    console.warn = origWarn;
  }
}

function makeAvatarFromVRM(vrm) {
  const av = new AvatarInstance('avatar_c', 'Taro');
  av.vrm = vrm;
  av.headBone = vrm.humanoid.getNormalizedBoneNode('head');
  av.bones = {
    head: av.headBone,
    neck: vrm.humanoid.getNormalizedBoneNode('neck'),
    spine: vrm.humanoid.getNormalizedBoneNode('spine'),
    chest: vrm.humanoid.getNormalizedBoneNode('chest'),
    upperChest: vrm.humanoid.getNormalizedBoneNode('upperChest'),
    hips: vrm.humanoid.getNormalizedBoneNode('hips'),
    leftShoulder: vrm.humanoid.getNormalizedBoneNode('leftShoulder'),
    rightShoulder: vrm.humanoid.getNormalizedBoneNode('rightShoulder'),
    leftUpperArm: vrm.humanoid.getNormalizedBoneNode('leftUpperArm'),
    leftLowerArm: vrm.humanoid.getNormalizedBoneNode('leftLowerArm'),
    leftHand: vrm.humanoid.getNormalizedBoneNode('leftHand'),
    rightUpperArm: vrm.humanoid.getNormalizedBoneNode('rightUpperArm'),
    rightLowerArm: vrm.humanoid.getNormalizedBoneNode('rightLowerArm'),
    rightHand: vrm.humanoid.getNormalizedBoneNode('rightHand'),
    leftEye: vrm.humanoid.getNormalizedBoneNode('leftEye'),
    rightEye: vrm.humanoid.getNormalizedBoneNode('rightEye'),
    jaw: vrm.humanoid.getNormalizedBoneNode('jaw'),
    fingers: {}
  };
  av.isLoaded = true;
  return av;
}

function getHandDirInModelRoot(vrm, handBone, restAxis) {
  vrm.scene.updateMatrixWorld(true);
  const rootWorldQ = new THREE.Quaternion();
  const handWorldQ = new THREE.Quaternion();
  vrm.scene.getWorldQuaternion(rootWorldQ);
  handBone.getWorldQuaternion(handWorldQ);
  const handModelQ = rootWorldQ.clone().invert().multiply(handWorldQ);
  return restAxis.clone().applyQuaternion(handModelQ).normalize();
}

function makePoseWithLeftArmRaisedForward() {
  const lms = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
  lms[0] = { x: 0, y: -0.65, z: 0, visibility: 0.95 };
  lms[11] = { x: 0.18, y: -0.45, z: 0, visibility: 0.95 }; // Left shoulder
  lms[12] = { x: -0.18, y: -0.45, z: 0, visibility: 0.95 }; // Right shoulder
  lms[13] = { x: 0.18, y: -0.15, z: 0, visibility: 0.95 }; // Elbow directly below shoulder (+Y)
  lms[15] = { x: 0.18, y: -0.45, z: 0, visibility: 0.95 }; // Wait: forearm straight UP (-Y)!
  lms[23] = { x: 0.08, y: 0, z: 0, visibility: 0.1 };
  lms[24] = { x: -0.08, y: 0, z: 0, visibility: 0.1 };
  // Set left upper arm straight along +X (outward), then left forearm straight UP (-Y in worldLandmarks)
  lms[13] = { x: 0.45, y: -0.45, z: 0, visibility: 0.95 }; // Upper arm along +X
  lms[15] = { x: 0.45, y: -0.15, z: 0, visibility: 0.95 }; // Forearm along +Y (in poseToScratch space)
  return lms;
}

function makeHandLandmarks(fwdVecModelSpace) {
  // Construct 21 hand landmarks where wrist (0) -> middle MCP (9) equals fwdVecModelSpace
  // Remember poseToScratch(lm) = (lm.x, lm.y, -lm.z * 0.3)
  const raw = new Array(21).fill(null).map(() => ({ x: 0, y: 0, z: 0 }));
  raw[0] = { x: 0, y: 0, z: 0 };
  raw[9] = { x: fwdVecModelSpace.x * 0.1, y: fwdVecModelSpace.y * 0.1, z: -fwdVecModelSpace.z * 0.1 / 0.3 };
  raw[5] = { x: raw[9].x + 0.02, y: raw[9].y, z: raw[9].z };
  raw[17] = { x: raw[9].x - 0.02, y: raw[9].y, z: raw[9].z };
  return raw;
}

console.log('════════════════════════════════════════════════════════════════');
console.log('  Morphee AI — Review Bugfix Regression Tests');
console.log('════════════════════════════════════════════════════════════════\n');

// ── 1. PerformanceManager AUTO Mode Must NOT Lock InferenceScheduler ──
console.log('--- 1. PerformanceManager AUTO Mode ---');
const pm = new PerformanceManager({ mode: 'AUTO', targetFps: 60 });
const sched = new InferenceScheduler({ targetFps: 60, profile: 'AUTO' });
pm.setInferenceScheduler(sched);
check(sched.profile === 'AUTO', `Initial scheduler profile is AUTO (got: ${sched.profile})`);

pm._setTier(PERFORMANCE_TIERS.MEDIUM, 'test downgrade');
check(pm.currentTier === PERFORMANCE_TIERS.MEDIUM, `PerformanceManager tier changed to MEDIUM`);
check(sched.profile === 'AUTO', `InferenceScheduler profile REMAINS AUTO after _setTier(MEDIUM) (got: ${sched.profile})`);

pm._setTier(PERFORMANCE_TIERS.HIGH, 'test recovery');
check(sched.profile === 'AUTO', `InferenceScheduler profile REMAINS AUTO after _setTier(HIGH) (got: ${sched.profile})`);

pm.setMode('LOW');
check(sched.profile === 'LOW', `Explicit manual mode LOW passes through to InferenceScheduler`);
pm.setMode('AUTO');
check(sched.profile === 'AUTO', `Switching back to AUTO restores InferenceScheduler profile to AUTO`);

// ── 2. Independent Face / Pose / Hands Stale-Hold Timestamps ──
console.log('\n--- 2. Independent Face / Pose / Hands Staleness ---');
const avStale = new AvatarInstance('stale_test', 'Taro');
const makeBone = (n) => { const b = new THREE.Object3D(); b.name = n; return b; };
const sHips = makeBone('hips'), sSpine = makeBone('spine'), sChest = makeBone('chest'), sUpper = makeBone('upperChest'), sHead = makeBone('head');
sHips.add(sSpine); sSpine.add(sChest); sChest.add(sUpper); sUpper.add(sHead);
avStale.bones = { hips: sHips, spine: sSpine, chest: sChest, upperChest: sUpper, head: sHead, fingers: {} };
avStale.headBone = sHead;
avStale.vrm = {
  scene: new THREE.Group(),
  humanoid: { getNormalizedBoneNode: (n) => avStale.bones[n] || null },
  expressionManager: {
    expressionMap: { happy: {} },
    setValue: () => {}
  }
};
avStale.availableExpressions.add('happy');
avStale.expressionState.happy = 0.8;

const tBase = 10000;
avStale.lastFaceTimestamp = tBase - 600;  // Face lost 600ms ago
avStale.lastPoseTimestamp = tBase;        // Pose STILL active right now!
avStale.lastHandsTimestamp = tBase;       // Hands STILL active right now!
avStale.lastInferenceTimestamp = tBase;   // Legacy shared timestamp stays fresh!

// Put an intentional rotation on spine to ensure pose is NOT relaxed
avStale.bones.spine.rotation.z = 0.25;
const spineBefore = avStale.bones.spine.quaternion.z;

for (let i = 0; i < 15; i++) {
  avStale.update(0.016, tBase + i * 16);
}
check(avStale.expressionState.happy < 0.25, `Lost face decays toward neutral even while pose stays fresh (happy: ${avStale.expressionState.happy.toFixed(3)})`);
check(Math.abs(avStale.bones.spine.quaternion.z - spineBefore) < 0.001, `Active pose does NOT relax while face is lost`);

// ── 3. Non-Straight Wrist on REAL VRM 0.0 Humanoid with rotateVRM0 ──
console.log('\n--- 3. Non-Straight Wrist Test on Real VRM 0.0 (AvatarSample_C.vrm / Taro) ---');
const vrm = await loadRealVRM('AvatarSample_C.vrm');
const rootEuler = new THREE.Euler().setFromQuaternion(vrm.scene.quaternion, 'YXZ');
check(Math.abs(Math.abs(rootEuler.y) - Math.PI) < 0.01, `vrm.scene has rotateVRM0 ~180° Y rotation (got: ${THREE.MathUtils.radToDeg(rootEuler.y).toFixed(1)}°)`);

// Test 3A: Bend wrist forward toward +Z (45° bend from forearm pointing along +Y)
{
  const av = makeAvatarFromVRM(vrm);
  const pose = makePoseWithLeftArmRaisedForward();
  // Apply body pose first so upperArm and lowerArm reach exact target pose
  for (let i = 0; i < 40; i++) applyBodyPose(av, pose, 1.0);
  vrm.update(0);

  const restAxis = new THREE.Vector3(1, 0, 0); // left arm rest direction
  const expectedDir = new THREE.Vector3(0, Math.SQRT1_2, Math.SQRT1_2).normalize();
  const handLm = makeHandLandmarks(expectedDir);
  const handsInput = [{ landmarks: handLm, worldLandmarks: handLm, handedness: 'Right', wrist: pose[15] }];

  // Reset hand bone first
  av.bones.leftHand.quaternion.identity();
  for (let i = 0; i < 40; i++) {
    applyHandKinematics(av, handsInput, pose, pose, 1.0);
  }
  vrm.update(0);

  const actualDir = getHandDirInModelRoot(vrm, av.bones.leftHand, restAxis);
  const angleErrDeg = THREE.MathUtils.radToDeg(actualDir.angleTo(expectedDir));
  console.log(`  3A (forward 45° bend) expected=[${expectedDir.toArray().map(n => n.toFixed(3))}] actual=[${actualDir.toArray().map(n => n.toFixed(3))}] err=${angleErrDeg.toFixed(2)}°`);
  check(angleErrDeg < 15.0, `3A: Real VRM 0.0 forward 45° wrist bend aligns in model-root space (err: ${angleErrDeg.toFixed(2)}°)`);
  check(actualDir.z > 0.4, `3A: Wrist bends toward +Z (NOT flipped backwards by rotateVRM0, actual z=${actualDir.z.toFixed(3)})`);
}

// Test 3B: Bend wrist side-to-side toward +X (45° bend from forearm pointing along +Y)
{
  const av = makeAvatarFromVRM(vrm);
  const pose = makePoseWithLeftArmRaisedForward();
  for (let i = 0; i < 40; i++) applyBodyPose(av, pose, 1.0);
  vrm.update(0);

  const restAxis = new THREE.Vector3(1, 0, 0);
  const expectedDir = new THREE.Vector3(Math.SQRT1_2, Math.SQRT1_2, 0).normalize();
  const handLm = makeHandLandmarks(expectedDir);
  const handsInput = [{ landmarks: handLm, worldLandmarks: handLm, handedness: 'Right', wrist: pose[15] }];

  av.bones.leftHand.quaternion.identity();
  for (let i = 0; i < 40; i++) {
    applyHandKinematics(av, handsInput, pose, pose, 1.0);
  }
  vrm.update(0);

  const actualDir = getHandDirInModelRoot(vrm, av.bones.leftHand, restAxis);
  const angleErrDeg = THREE.MathUtils.radToDeg(actualDir.angleTo(expectedDir));
  console.log(`  3B (side 45° bend)    expected=[${expectedDir.toArray().map(n => n.toFixed(3))}] actual=[${actualDir.toArray().map(n => n.toFixed(3))}] err=${angleErrDeg.toFixed(2)}°`);
  check(angleErrDeg < 15.0, `3B: Real VRM 0.0 side-to-side 45° wrist bend aligns in model-root space (err: ${angleErrDeg.toFixed(2)}°)`);
  check(actualDir.x > 0.4, `3B: Wrist bends toward +X (NOT flipped by rotateVRM0, actual x=${actualDir.x.toFixed(3)})`);
}

// Test 3C: Extreme >85° bend clamps properly instead of staying unclamped
{
  const av = makeAvatarFromVRM(vrm);
  const pose = makePoseWithLeftArmRaisedForward();
  for (let i = 0; i < 40; i++) applyBodyPose(av, pose, 1.0);
  vrm.update(0);

  // Hand pointing straight DOWN (180° away from forearm +Y)
  const extremeDir = new THREE.Vector3(0, -1, 0.01).normalize();
  const handLm = makeHandLandmarks(extremeDir);
  const handsInput = [{ landmarks: handLm, worldLandmarks: handLm, handedness: 'Right', wrist: pose[15] }];

  av.bones.leftHand.quaternion.identity();
  for (let i = 0; i < 40; i++) {
    applyHandKinematics(av, handsInput, pose, pose, 1.0);
  }
  vrm.update(0);

  const actualAngleDeg = THREE.MathUtils.radToDeg(av.bones.leftHand.quaternion.angleTo(new THREE.Quaternion()));
  check(actualAngleDeg <= 95.0, `3C: Extreme 180° wrist bend is clamped near maxWrist (~85°, got: ${actualAngleDeg.toFixed(1)}°)`);
}

// ── 4. MultiPersonHUD.reset() Respects Single-Person Capacity ──
console.log('\n--- 4. MultiPersonHUD Reset Capacity ---');
const fakePop = { textContent: '', classList: { remove() {} } };
global.document = { getElementById: (id) => (id === 'hudPopulationPill' ? fakePop : null) };
const hud = new MultiPersonHUD({ container: null });
hud._popEl = fakePop;
hud.reset({ maxPeople: 1 });
check(fakePop.textContent === '0 / 1 ACTIVE', `HUD reset displays '0 / 1 ACTIVE' (got: '${fakePop.textContent}')`);

console.log('\n════════════════════════════════════════════════════════════════');
console.log(`TOTAL RESULTS: ${passed} PASSED | ${failed} FAILED`);
console.log('════════════════════════════════════════════════════════════════');
if (failed > 0) process.exit(1);
