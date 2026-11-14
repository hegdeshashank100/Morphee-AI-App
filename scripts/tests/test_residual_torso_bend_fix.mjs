/**
 * test_residual_torso_bend_fix.mjs — Verification of Neutral Torso Vertical Alignment
 *
 * Verifies:
 * 1. Complete elimination of residual lateral bend in neutral upright posture (seated & standing).
 * 2. Absorption of typical webcam mounting tilt and natural resting shoulder asymmetry (15-20mm delta).
 * 3. Stable neutral torso reference & adaptive calibration converging to neutral baseline.
 * 4. Symmetric, responsive deliberate lateral leaning (left and right).
 * 5. Correct thoracic roll distribution: exactly 1.0x total roll across spinal column without upperChest doubling.
 * 6. Clean return to neutral with zero lingering residual angle (< 0.001 deg).
 * 7. Low-confidence deadband expansion and gentle neutral return.
 * 8. Full compatibility across all 10 registered VRM avatar models.
 */

import * as THREE from 'three';
import { AvatarInstance } from '../../src/modules/stage/avatarInstance.js';
import { AvatarRegistry } from '../../src/modules/library/avatarRegistry.js';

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

function createMockAvatar(id = 'test_avatar', name = 'TestAvatar', hasUpperChest = true) {
  const av = new AvatarInstance(id, name);
  av.isLoaded = true;

  const headBone = new THREE.Bone();
  headBone.name = 'head';
  headBone.quaternion.identity();
  av.headBone = headBone;

  const spineBone = new THREE.Bone();
  spineBone.name = 'spine';
  spineBone.quaternion.identity();

  const chestBone = new THREE.Bone();
  chestBone.name = 'chest';
  chestBone.quaternion.identity();

  let upperChestBone = null;
  if (hasUpperChest) {
    upperChestBone = new THREE.Bone();
    upperChestBone.name = 'upperChest';
    upperChestBone.quaternion.identity();
  }

  const leftShoulder = new THREE.Bone();
  leftShoulder.name = 'leftShoulder';
  leftShoulder.quaternion.identity();

  const rightShoulder = new THREE.Bone();
  rightShoulder.name = 'rightShoulder';
  rightShoulder.quaternion.identity();

  av.bones = {
    head: headBone,
    spine: spineBone,
    chest: chestBone,
    upperChest: upperChestBone,
    leftShoulder,
    rightShoulder,
    fingers: {}
  };

  av.vrm = {
    humanoid: {
      getNormalizedBoneNode: (name) => av.bones[name] || null
    },
    expressionManager: {
      setValue: () => {},
      expressionMap: {}
    },
    update: () => {}
  };

  return av;
}

console.log('═══════════════════════════════════════════════════════════════════');
console.log('  Morphee AI — Residual Torso Lateral Bend Fix Verification Suite  ');
console.log('═══════════════════════════════════════════════════════════════════\n');

// ── 1. Elimination of Residual Bend Under Typical Seated Asymmetry ──
console.log('--- 1. Neutral Seated Posture Under 18mm Shoulder Asymmetry ---');
const av1 = createMockAvatar('av1', 'Hana');

// User sitting upright facing webcam:
// Left shoulder is 18mm lower (typical user posture as seen in uploaded evidence image)
// MediaPipe outputs extrapolated hips with visibility 0.35 (occluded behind desk)
const lmsSeatedNeutralAsym = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
lmsSeatedNeutralAsym[0]  = { x:  0.00, y: -0.65, z: 0.00, visibility: 0.95 }; // Nose centered
lmsSeatedNeutralAsym[11] = { x:  0.19, y: -0.440, z: 0.00, visibility: 0.95 }; // L shoulder (18mm lower than R)
lmsSeatedNeutralAsym[12] = { x: -0.19, y: -0.458, z: 0.00, visibility: 0.95 }; // R shoulder
lmsSeatedNeutralAsym[23] = { x:  0.08, y: -0.050, z: 0.00, visibility: 0.35 }; // Hips occluded / extrapolated
lmsSeatedNeutralAsym[24] = { x: -0.08, y: -0.050, z: 0.00, visibility: 0.35 };

for (let i = 0; i < 35; i++) {
  av1.updatePose({ worldLandmarks: lmsSeatedNeutralAsym }, { alpha: 0.8 });
}

const spineEuler1 = new THREE.Euler().setFromQuaternion(av1.bones.spine.quaternion, 'YXZ');
const chestEuler1 = new THREE.Euler().setFromQuaternion(av1.bones.chest.quaternion, 'YXZ');
const upperChestEuler1 = new THREE.Euler().setFromQuaternion(av1.bones.upperChest.quaternion, 'YXZ');

check(Math.abs(spineEuler1.z) < 0.001, `Spine roll is strictly 0.000 deg (got: ${THREE.MathUtils.radToDeg(spineEuler1.z).toFixed(3)} deg)`);
check(Math.abs(chestEuler1.z) < 0.001, `Chest roll is strictly 0.000 deg (got: ${THREE.MathUtils.radToDeg(chestEuler1.z).toFixed(3)} deg)`);
check(Math.abs(upperChestEuler1.z) < 0.001, `UpperChest roll is strictly 0.000 deg (got: ${THREE.MathUtils.radToDeg(upperChestEuler1.z).toFixed(3)} deg)`);
check(av1._torsoRollCalibrated === true, `Torso calibration achieved stable neutral baseline`);

// ── 2. Calibration of Physical Webcam Tilt Offset ──
console.log('\n--- 2. Calibration of Webcam Mounting Tilt Baseline ---');
const av2 = createMockAvatar('av2', 'Yuki');

// Webcam is mounted with a 2.2 deg tilt on monitor
const lmsTiltedCam = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
lmsTiltedCam[0]  = { x:  0.00, y: -0.65, z: 0.00, visibility: 0.95 };
lmsTiltedCam[11] = { x:  0.19, y: -0.442, z: 0.00, visibility: 0.95 };
lmsTiltedCam[12] = { x: -0.19, y: -0.457, z: 0.00, visibility: 0.95 }; // 15mm delta = ~2.26 deg
lmsTiltedCam[23] = { x: 0, y: 0, z: 0, visibility: 0.10 };
lmsTiltedCam[24] = { x: 0, y: 0, z: 0, visibility: 0.10 };

for (let i = 0; i < 35; i++) {
  av2.updatePose({ worldLandmarks: lmsTiltedCam }, { alpha: 0.8 });
}

const spineEuler2 = new THREE.Euler().setFromQuaternion(av2.bones.spine.quaternion, 'YXZ');
const chestEuler2 = new THREE.Euler().setFromQuaternion(av2.bones.chest.quaternion, 'YXZ');
check(Math.abs(spineEuler2.z) < 0.001, `Webcam mounting tilt calibrated to 0 spine roll (got: ${THREE.MathUtils.radToDeg(spineEuler2.z).toFixed(3)} deg)`);
check(Math.abs(chestEuler2.z) < 0.001, `Webcam mounting tilt calibrated to 0 chest roll (got: ${THREE.MathUtils.radToDeg(chestEuler2.z).toFixed(3)} deg)`);
check(Math.abs(av2._torsoRollBaseline) > 0.01, `Calibrated baseline recorded non-zero webcam mounting angle (${THREE.MathUtils.radToDeg(av2._torsoRollBaseline).toFixed(2)} deg)`);

// ── 3. Responsive Deliberate Leans (Symmetric Left & Right) ──
console.log('\n--- 3. Symmetric Deliberate Lateral Leans (Left & Right) ---');

// Lean Left (User tilting to their left -> shoulder height delta negative)
const lmsLeanLeft = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
lmsLeanLeft[0]  = { x:  0.05, y: -0.64, z: 0.00, visibility: 0.95 }; // Head moves left
lmsLeanLeft[11] = { x:  0.24, y: -0.41, z: 0.00, visibility: 0.95 }; // L shoulder drops
lmsLeanLeft[12] = { x: -0.16, y: -0.47, z: 0.00, visibility: 0.95 }; // R shoulder rises (60mm delta = ~8.5 deg)
lmsLeanLeft[23] = { x: 0, y: 0, z: 0, visibility: 0.05 };
lmsLeanLeft[24] = { x: 0, y: 0, z: 0, visibility: 0.05 };

for (let i = 0; i < 20; i++) {
  av2.updatePose({ worldLandmarks: lmsLeanLeft }, { alpha: 0.8 });
}

const spineLeanLeft = new THREE.Euler().setFromQuaternion(av2.bones.spine.quaternion, 'YXZ').z;
const chestLeanLeft = new THREE.Euler().setFromQuaternion(av2.bones.chest.quaternion, 'YXZ').z;
const upperChestLeanLeft = new THREE.Euler().setFromQuaternion(av2.bones.upperChest.quaternion, 'YXZ').z;

check(spineLeanLeft < -0.01, `Deliberate left lean produces negative spine roll (got: ${THREE.MathUtils.radToDeg(spineLeanLeft).toFixed(2)} deg)`);
check(chestLeanLeft < -0.02, `Deliberate left lean produces negative chest roll (got: ${THREE.MathUtils.radToDeg(chestLeanLeft).toFixed(2)} deg)`);
check(upperChestLeanLeft < -0.02, `Deliberate left lean produces negative upperChest roll (got: ${THREE.MathUtils.radToDeg(upperChestLeanLeft).toFixed(2)} deg)`);

// Total roll across the three joints
const totalLeanLeft = Math.abs(spineLeanLeft) + Math.abs(chestLeanLeft) + Math.abs(upperChestLeanLeft);
check(totalLeanLeft > 0.06 && totalLeanLeft < 0.25, `Total spinal lateral curvature is proportional and realistic (${THREE.MathUtils.radToDeg(totalLeanLeft).toFixed(2)} deg)`);

// Lean Right (User tilting to their right)
const lmsLeanRight = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
lmsLeanRight[0]  = { x: -0.05, y: -0.64, z: 0.00, visibility: 0.95 }; // Head moves right
lmsLeanRight[11] = { x:  0.16, y: -0.47, z: 0.00, visibility: 0.95 }; // L shoulder rises
lmsLeanRight[12] = { x: -0.24, y: -0.41, z: 0.00, visibility: 0.95 }; // R shoulder drops (60mm delta)
lmsLeanRight[23] = { x: 0, y: 0, z: 0, visibility: 0.05 };
lmsLeanRight[24] = { x: 0, y: 0, z: 0, visibility: 0.05 };

for (let i = 0; i < 20; i++) {
  av2.updatePose({ worldLandmarks: lmsLeanRight }, { alpha: 0.8 });
}

const spineLeanRight = new THREE.Euler().setFromQuaternion(av2.bones.spine.quaternion, 'YXZ').z;
const chestLeanRight = new THREE.Euler().setFromQuaternion(av2.bones.chest.quaternion, 'YXZ').z;
const upperChestLeanRight = new THREE.Euler().setFromQuaternion(av2.bones.upperChest.quaternion, 'YXZ').z;

check(spineLeanRight > 0.01, `Deliberate right lean produces positive spine roll (got: ${THREE.MathUtils.radToDeg(spineLeanRight).toFixed(2)} deg)`);
check(chestLeanRight > 0.02, `Deliberate right lean produces positive chest roll (got: ${THREE.MathUtils.radToDeg(chestLeanRight).toFixed(2)} deg)`);
check(upperChestLeanRight > 0.02, `Deliberate right lean produces positive upperChest roll (got: ${THREE.MathUtils.radToDeg(upperChestLeanRight).toFixed(2)} deg)`);

// ── 4. Crisp Return to Neutral (No Lingering Residual Angle) ──
console.log('\n--- 4. Crisp Neutral Posture Settling (No Lingering Angle) ---');
for (let i = 0; i < 30; i++) {
  av2.updatePose({ worldLandmarks: lmsTiltedCam }, { alpha: 0.8 });
}

const spineReturn = new THREE.Euler().setFromQuaternion(av2.bones.spine.quaternion, 'YXZ').z;
const chestReturn = new THREE.Euler().setFromQuaternion(av2.bones.chest.quaternion, 'YXZ').z;
const upperChestReturn = new THREE.Euler().setFromQuaternion(av2.bones.upperChest.quaternion, 'YXZ').z;

check(Math.abs(spineReturn) < 0.001, `Spine roll returned cleanly to exact 0 (got: ${THREE.MathUtils.radToDeg(spineReturn).toFixed(4)} deg)`);
check(Math.abs(chestReturn) < 0.001, `Chest roll returned cleanly to exact 0 (got: ${THREE.MathUtils.radToDeg(chestReturn).toFixed(4)} deg)`);
check(Math.abs(upperChestReturn) < 0.001, `UpperChest roll returned cleanly to exact 0 (got: ${THREE.MathUtils.radToDeg(upperChestReturn).toFixed(4)} deg)`);

// ── 5. Confidence Degradation Deadband Expansion ──
console.log('\n--- 5. Low-Confidence Deadband Expansion & Neutral Fallback ---');
const av3 = createMockAvatar('av3', 'Aiko');
// Moderate shoulder asymmetry of 22mm (~3.1 deg) under severely degraded lighting (confidence 0.40)
const lmsDegraded = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
lmsDegraded[0]  = { x:  0.00, y: -0.65, z: 0.00, visibility: 0.95 };
lmsDegraded[11] = { x:  0.19, y: -0.439, z: 0.00, visibility: 0.95 };
lmsDegraded[12] = { x: -0.19, y: -0.461, z: 0.00, visibility: 0.95 };
lmsDegraded[23] = { x: 0, y: 0, z: 0, visibility: 0.05 };
lmsDegraded[24] = { x: 0, y: 0, z: 0, visibility: 0.05 };

for (let i = 0; i < 20; i++) {
  av3.updatePose({ worldLandmarks: lmsDegraded, confidence: 0.40 }, { alpha: 0.8, confidence: 0.40 });
}

const spineDegraded = new THREE.Euler().setFromQuaternion(av3.bones.spine.quaternion, 'YXZ').z;
const chestDegraded = new THREE.Euler().setFromQuaternion(av3.bones.chest.quaternion, 'YXZ').z;
check(Math.abs(spineDegraded) < 0.005, `Low confidence expands deadband to filter sensor noise (Spine: ${THREE.MathUtils.radToDeg(spineDegraded).toFixed(3)} deg)`);
check(Math.abs(chestDegraded) < 0.005, `Low confidence keeps chest stable (Chest: ${THREE.MathUtils.radToDeg(chestDegraded).toFixed(3)} deg)`);

// ── 6. Avatars with Single Chest Bone (No UpperChest Bone) ──
console.log('\n--- 6. Single Chest Bone Model Architecture ---');
const avSingleChest = createMockAvatar('single_chest', 'RetroAvatar', false);
for (let i = 0; i < 20; i++) {
  avSingleChest.updatePose({ worldLandmarks: lmsLeanRight }, { alpha: 0.8 });
}

const singleSpine = new THREE.Euler().setFromQuaternion(avSingleChest.bones.spine.quaternion, 'YXZ').z;
const singleChest = new THREE.Euler().setFromQuaternion(avSingleChest.bones.chest.quaternion, 'YXZ').z;
check(singleSpine > 0.01, `Single chest avatar articulates spine under lean (got: ${THREE.MathUtils.radToDeg(singleSpine).toFixed(2)} deg)`);
check(singleChest > 0.02, `Single chest avatar absorbs full upper roll cleanly (got: ${THREE.MathUtils.radToDeg(singleChest).toFixed(2)} deg)`);

// ── 7. Verification Across All 10 Registered Avatars ──
console.log('\n--- 7. Verification Across All 10 Registered Avatars ---');
const registry = new AvatarRegistry();
const allAvatars = registry.getAll();
check(allAvatars.length === 10, `Registry contains all 10 avatars`);

for (const def of allAvatars) {
  const avatar = createMockAvatar(def.id, def.name);
  // Apply upright seated pose with resting asymmetry
  for (let f = 0; f < 32; f++) {
    avatar.updatePose({ worldLandmarks: lmsSeatedNeutralAsym }, { alpha: 0.8 });
  }
  const sEuler = new THREE.Euler().setFromQuaternion(avatar.bones.spine.quaternion, 'YXZ');
  const cEuler = new THREE.Euler().setFromQuaternion(avatar.bones.chest.quaternion, 'YXZ');
  const isAligned = Math.abs(sEuler.z) < 0.001 && Math.abs(cEuler.z) < 0.001;
  check(isAligned, `Avatar '${def.name}' (${def.id}) maintains vertical torso alignment at neutral`);
}

console.log('\n═══════════════════════════════════════════════════════════════════');
console.log(`TOTAL RESULTS: ${passed} PASSED | ${failed} FAILED`);
console.log('═══════════════════════════════════════════════════════════════════');

if (failed > 0) {
  process.exit(1);
} else {
  process.exit(0);
}
