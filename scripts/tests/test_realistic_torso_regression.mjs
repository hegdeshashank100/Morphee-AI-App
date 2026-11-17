/**
 * test_realistic_torso_regression.mjs
 * Comprehensive realistic regression suite for avatar torso alignment & kinematics.
 * Tests realistic, non-ideal real-world webcam conditions across all 10 avatars.
 */

import * as THREE from 'three';
import { AvatarInstance } from '../../src/modules/stage/avatarInstance.js';
import { INITIAL_AVATAR_DEFINITIONS } from '../../src/modules/library/avatarRegistry.js';

let passed = 0;
let failed = 0;

function check(condition, message) {
  if (condition) {
    console.log(`[PASS] ${message}`);
    passed++;
  } else {
    console.error(`[FAIL] ${message}`);
    failed++;
  }
}

function createAvatar(id, name) {
  const av = new AvatarInstance(id, name);
  const createMockBone = (bName) => {
    const obj = new THREE.Object3D();
    obj.name = bName;
    return obj;
  };

  const hips = createMockBone('hips');
  const spine = createMockBone('spine');
  const chest = createMockBone('chest');
  const upperChest = createMockBone('upperChest');
  const neck = createMockBone('neck');
  const head = createMockBone('head');
  const leftShoulder = createMockBone('leftShoulder');
  const rightShoulder = createMockBone('rightShoulder');

  hips.add(spine);
  spine.add(chest);
  chest.add(upperChest);
  upperChest.add(neck);
  neck.add(head);
  upperChest.add(leftShoulder);
  upperChest.add(rightShoulder);

  av.bones = {
    hips, spine, chest, upperChest, neck, head, leftShoulder, rightShoulder,
    fingers: {}
  };
  av.headBone = head;
  av.vrm = {
    scene: new THREE.Group(),
    humanoid: {
      getNormalizedBoneNode: (n) => av.bones[n] || null
    }
  };
  return av;
}

console.log('═══════════════════════════════════════════════════════════════════');
console.log('  Morphee AI — Realistic Torso Alignment & Kinematics Test Suite   ');
console.log('═══════════════════════════════════════════════════════════════════\n');

// ── Test A: Normal Seated Posture (22mm mouse-shoulder drop, 12mm head offset, hips unavailable) ──
console.log('--- Test A: Normal Seated Posture (22mm mouse drop, 12mm head offset) ---');
const avA = createAvatar('avA', 'Hana');
const lmsA = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
lmsA[0] = { x: -0.012, y: -0.65, z: 0.00, visibility: 0.95 }; // 12mm head offset
lmsA[11] = { x: 0.18, y: -0.448, z: 0.00, visibility: 0.95 };
lmsA[12] = { x: -0.18, y: -0.426, z: 0.00, visibility: 0.95 }; // 22mm shoulder drop
lmsA[23] = { x: 0.08, y: 0.0, z: 0.00, visibility: 0.20 };    // Hips occluded behind desk
lmsA[24] = { x: -0.08, y: 0.0, z: 0.00, visibility: 0.20 };

for (let i = 0; i < 40; i++) {
  avA.updatePose({ worldLandmarks: lmsA }, { alpha: 0.8 });
}

const eulerA_spine = new THREE.Euler().setFromQuaternion(avA.bones.spine.quaternion, 'YXZ').z;
const eulerA_chest = new THREE.Euler().setFromQuaternion(avA.bones.chest.quaternion, 'YXZ').z;
const eulerA_upper = new THREE.Euler().setFromQuaternion(avA.bones.upperChest.quaternion, 'YXZ').z;
const rollDegA = THREE.MathUtils.radToDeg(eulerA_spine + eulerA_chest + eulerA_upper);

check(Math.abs(rollDegA) < 0.05, `Test A: Seated mouse drop + head offset produces upright torso (got: ${rollDegA.toFixed(3)}°)`);

// ── Test B: Mouse-Hand Shoulder Drop (30mm shoulder drop, head centered) ──
console.log('\n--- Test B: Mouse-Hand Shoulder Drop (30mm shoulder drop) ---');
const avB = createAvatar('avB', 'Yuki');
const lmsB = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
lmsB[0] = { x: 0.00, y: -0.65, z: 0.00, visibility: 0.95 };
lmsB[11] = { x: 0.18, y: -0.455, z: 0.00, visibility: 0.95 };
lmsB[12] = { x: -0.18, y: -0.425, z: 0.00, visibility: 0.95 }; // 30mm shoulder drop
lmsB[23] = { x: 0, y: 0, z: 0, visibility: 0.10 };
lmsB[24] = { x: 0, y: 0, z: 0, visibility: 0.10 };

for (let i = 0; i < 40; i++) {
  avB.updatePose({ worldLandmarks: lmsB }, { alpha: 0.8 });
}

const rollDegB = THREE.MathUtils.radToDeg(new THREE.Euler().setFromQuaternion(avB.bones.spine.quaternion, 'YXZ').z);
check(Math.abs(rollDegB) < 0.05, `Test B: 30mm isolated shoulder drop produces upright spine (got: ${rollDegB.toFixed(3)}°)`);

// ── Test C: Natural Head Offset (Head 18mm off center, shoulders level) ──
console.log('\n--- Test C: Natural Head Offset (18mm head offset, shoulders level) ---');
const avC = createAvatar('avC', 'Hiro');
const lmsC = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
lmsC[0] = { x: 0.018, y: -0.65, z: 0.00, visibility: 0.95 }; // 18mm offset
lmsC[11] = { x: 0.18, y: -0.450, z: 0.00, visibility: 0.95 };
lmsC[12] = { x: -0.18, y: -0.450, z: 0.00, visibility: 0.95 };
lmsC[23] = { x: 0, y: 0, z: 0, visibility: 0.10 };
lmsC[24] = { x: 0, y: 0, z: 0, visibility: 0.10 };

for (let i = 0; i < 40; i++) {
  avC.updatePose({ worldLandmarks: lmsC }, { alpha: 0.8 });
}

const rollDegC = THREE.MathUtils.radToDeg(new THREE.Euler().setFromQuaternion(avC.bones.spine.quaternion, 'YXZ').z);
check(Math.abs(rollDegC) < 0.05, `Test C: Natural head offset produces upright spine (got: ${rollDegC.toFixed(3)}°)`);

// ── Test D: Intentional Left Lean (Coherent lateral displacement) ──
console.log('\n--- Test D: Intentional Left Lean (Coherent lateral displacement) ---');
const avD = createAvatar('avD', 'Hana');
const lmsLeanLeft = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
lmsLeanLeft[0] = { x: 0.08, y: -0.63, z: 0.00, visibility: 0.95 }; // Head displaced 8cm left
lmsLeanLeft[11] = { x: 0.27, y: -0.40, z: 0.00, visibility: 0.95 }; // Left shoulder lower
lmsLeanLeft[12] = { x: -0.13, y: -0.46, z: 0.00, visibility: 0.95 }; // Right shoulder higher (60mm tilt)
lmsLeanLeft[23] = { x: 0, y: 0, z: 0, visibility: 0.05 };
lmsLeanLeft[24] = { x: 0, y: 0, z: 0, visibility: 0.05 };

for (let i = 0; i < 30; i++) {
  avD.updatePose({ worldLandmarks: lmsLeanLeft }, { alpha: 0.8 });
}

const eulerD_spine = THREE.MathUtils.radToDeg(new THREE.Euler().setFromQuaternion(avD.bones.spine.quaternion, 'YXZ').z);
const eulerD_chest = THREE.MathUtils.radToDeg(new THREE.Euler().setFromQuaternion(avD.bones.chest.quaternion, 'YXZ').z);
check(eulerD_spine < -0.5, `Test D: Intentional left lean produces negative spine roll (got: ${eulerD_spine.toFixed(2)}°)`);
check(eulerD_chest < -1.0, `Test D: Intentional left lean produces negative chest roll (got: ${eulerD_chest.toFixed(2)}°)`);

// ── Test D2: Subtle 4.5° Intentional Left Lean (Seated, no hips) ──
console.log('\n--- Test D2: Subtle 4.5° Intentional Left Lean ---');
const avD2 = createAvatar('avD2', 'Hana');
const lmsSubtleLeanLeft = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
const rollRad45 = 4.5 * Math.PI / 180;
const halfSpan = 0.18;
lmsSubtleLeanLeft[11] = { x: halfSpan * Math.cos(rollRad45), y: -0.45 + halfSpan * Math.sin(rollRad45), z: 0, visibility: 0.95 };
lmsSubtleLeanLeft[12] = { x: -halfSpan * Math.cos(rollRad45), y: -0.45 - halfSpan * Math.sin(rollRad45), z: 0, visibility: 0.95 };
lmsSubtleLeanLeft[0] = { x: 0.20 * Math.sin(rollRad45), y: -0.45 - 0.20 * Math.cos(rollRad45), z: 0, visibility: 0.95 };
lmsSubtleLeanLeft[23] = { x: 0, y: 0, z: 0, visibility: 0.05 };
lmsSubtleLeanLeft[24] = { x: 0, y: 0, z: 0, visibility: 0.05 };

for (let i = 0; i < 30; i++) {
  avD2.updatePose({ worldLandmarks: lmsSubtleLeanLeft }, { alpha: 0.8 });
}
const eulerD2_spine = THREE.MathUtils.radToDeg(new THREE.Euler().setFromQuaternion(avD2.bones.spine.quaternion, 'YXZ').z);
check(eulerD2_spine < -0.15, `Test D2: Subtle 4.5° left lean articulates spine cleanly (no frozen spine, got: ${eulerD2_spine.toFixed(2)}°)`);
check(avD2._torsoRollCalibCount === 0, `Test D2: Subtle 4.5° left lean is NOT absorbed into calibration baseline (calibCount: ${avD2._torsoRollCalibCount})`);

// ── Test E: Intentional Right Lean (Coherent lateral displacement) ──
console.log('\n--- Test E: Intentional Right Lean (Coherent lateral displacement) ---');
const avE = createAvatar('avE', 'Hana');
const lmsLeanRight = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
lmsLeanRight[0] = { x: -0.08, y: -0.63, z: 0.00, visibility: 0.95 }; // Head displaced 8cm right
lmsLeanRight[11] = { x: 0.13, y: -0.46, z: 0.00, visibility: 0.95 };
lmsLeanRight[12] = { x: -0.27, y: -0.40, z: 0.00, visibility: 0.95 };
lmsLeanRight[23] = { x: 0, y: 0, z: 0, visibility: 0.05 };
lmsLeanRight[24] = { x: 0, y: 0, z: 0, visibility: 0.05 };

for (let i = 0; i < 30; i++) {
  avE.updatePose({ worldLandmarks: lmsLeanRight }, { alpha: 0.8 });
}

const eulerE_spine = THREE.MathUtils.radToDeg(new THREE.Euler().setFromQuaternion(avE.bones.spine.quaternion, 'YXZ').z);
const eulerE_chest = THREE.MathUtils.radToDeg(new THREE.Euler().setFromQuaternion(avE.bones.chest.quaternion, 'YXZ').z);
check(eulerE_spine > 0.5, `Test E: Intentional right lean produces positive spine roll (got: ${eulerE_spine.toFixed(2)}°)`);
check(eulerE_chest > 1.0, `Test E: Intentional right lean produces positive chest roll (got: ${eulerE_chest.toFixed(2)}°)`);

// ── Test E2: Subtle 4.5° Intentional Right Lean (Seated, no hips) ──
console.log('\n--- Test E2: Subtle 4.5° Intentional Right Lean ---');
const avE2 = createAvatar('avE2', 'Hana');
const lmsSubtleLeanRight = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
lmsSubtleLeanRight[11] = { x: halfSpan * Math.cos(-rollRad45), y: -0.45 + halfSpan * Math.sin(-rollRad45), z: 0, visibility: 0.95 };
lmsSubtleLeanRight[12] = { x: -halfSpan * Math.cos(-rollRad45), y: -0.45 - halfSpan * Math.sin(-rollRad45), z: 0, visibility: 0.95 };
lmsSubtleLeanRight[0] = { x: 0.20 * Math.sin(-rollRad45), y: -0.45 - 0.20 * Math.cos(-rollRad45), z: 0, visibility: 0.95 };
lmsSubtleLeanRight[23] = { x: 0, y: 0, z: 0, visibility: 0.05 };
lmsSubtleLeanRight[24] = { x: 0, y: 0, z: 0, visibility: 0.05 };

for (let i = 0; i < 30; i++) {
  avE2.updatePose({ worldLandmarks: lmsSubtleLeanRight }, { alpha: 0.8 });
}
const eulerE2_spine = THREE.MathUtils.radToDeg(new THREE.Euler().setFromQuaternion(avE2.bones.spine.quaternion, 'YXZ').z);
check(eulerE2_spine > 0.15, `Test E2: Subtle 4.5° right lean articulates spine cleanly (no frozen spine, got: ${eulerE2_spine.toFixed(2)}°)`);
check(avE2._torsoRollCalibCount === 0, `Test E2: Subtle 4.5° right lean is NOT absorbed into calibration baseline (calibCount: ${avE2._torsoRollCalibCount})`);

// ── Test F: Return to Neutral (Smooth return without residual tilt) ──
console.log('\n--- Test F: Return to Neutral (No residual tilt) ---');
// Transition avD back to neutral
for (let i = 0; i < 40; i++) {
  avD.updatePose({ worldLandmarks: lmsA }, { alpha: 0.8 });
}

const eulerF_spine = THREE.MathUtils.radToDeg(new THREE.Euler().setFromQuaternion(avD.bones.spine.quaternion, 'YXZ').z);
const eulerF_chest = THREE.MathUtils.radToDeg(new THREE.Euler().setFromQuaternion(avD.bones.chest.quaternion, 'YXZ').z);
const totalF = Math.abs(eulerF_spine) + Math.abs(eulerF_chest);
check(totalF < 0.05, `Test F: Returns cleanly to neutral without residual tilt (residual: ${totalF.toFixed(4)}°)`);

// ── Test G: Missing Hips / Seated Fallback Robustness ──
console.log('\n--- Test G: Missing Hips / Seated Fallback Robustness ---');
const avG = createAvatar('avG', 'Aiko');
const lmsG = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
// Hips completely zeroed and visibility 0.0:
lmsG[23] = { x: 0, y: 0, z: 0, visibility: 0.0 };
lmsG[24] = { x: 0, y: 0, z: 0, visibility: 0.0 };
lmsG[0] = { x: -0.008, y: -0.65, z: 0.00, visibility: 0.95 };
lmsG[11] = { x: 0.18, y: -0.450, z: 0.00, visibility: 0.95 };
lmsG[12] = { x: -0.18, y: -0.432, z: 0.00, visibility: 0.95 }; // 18mm drop

for (let i = 0; i < 30; i++) {
  avG.updatePose({ worldLandmarks: lmsG }, { alpha: 0.8 });
}

const eulerG_spine = THREE.MathUtils.radToDeg(new THREE.Euler().setFromQuaternion(avG.bones.spine.quaternion, 'YXZ').z);
check(Math.abs(eulerG_spine) < 0.05, `Test G: Missing hips fallback maintains perfectly upright spine (got: ${eulerG_spine.toFixed(3)}°)`);

// ── Test H: Multiple Avatars & Calibration Reset ──
console.log('\n--- Test H: Multi-Avatar Integrity & Calibration Reset ---');
const avH1 = createAvatar('avH1', 'Kenji');
const avH2 = createAvatar('avH2', 'Taro');

// Prime avH1 with lean
for (let i = 0; i < 20; i++) {
  avH1.updatePose({ worldLandmarks: lmsLeanLeft }, { alpha: 0.8 });
}
// Reset avH1 calibration
avH1.resetTorsoCalibration();
check(avH1._torsoRollCalibrated === false, 'Test H: resetTorsoCalibration resets calibrated flag');
check(avH1._torsoRollBaseline === 0, 'Test H: resetTorsoCalibration resets baseline to 0');

// Verify all 10 registered avatars maintain upright alignment under realistic seated asymmetry
console.log('\n--- Verification Across All 10 Registered Avatars Under Real Seated Posture ---');
for (const def of INITIAL_AVATAR_DEFINITIONS) {
  const avInstance = createAvatar(def.id, def.name);
  for (let i = 0; i < 30; i++) {
    avInstance.updatePose({ worldLandmarks: lmsA }, { alpha: 0.8 });
  }
  const spineRot = THREE.MathUtils.radToDeg(new THREE.Euler().setFromQuaternion(avInstance.bones.spine.quaternion, 'YXZ').z);
  const chestRot = THREE.MathUtils.radToDeg(new THREE.Euler().setFromQuaternion(avInstance.bones.chest.quaternion, 'YXZ').z);
  const totalDev = Math.abs(spineRot) + Math.abs(chestRot);
  check(totalDev < 0.05, `Avatar '${def.name}' (${def.id}) remains upright (deviation: ${totalDev.toFixed(4)}°)`);
}

console.log('\n═══════════════════════════════════════════════════════════════════');
console.log(`TOTAL RESULTS: ${passed} PASSED | ${failed} FAILED`);
console.log('═══════════════════════════════════════════════════════════════════');

if (failed > 0) process.exit(1);
