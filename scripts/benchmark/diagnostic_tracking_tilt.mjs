/**
 * diagnostic_tracking_tilt.mjs
 * Simulates the live capture tracking pipeline with real-world user postures.
 */

import * as THREE from 'three';
import { AvatarInstance } from '../../src/modules/stage/avatarInstance.js';

function createAvatar() {
  const av = new AvatarInstance('hana_diag', 'Hana');
  const createMockBone = (name) => {
    const obj = new THREE.Object3D();
    obj.name = name;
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
      getNormalizedBoneNode: (name) => av.bones[name] || null
    }
  };
  return av;
}

console.log('================================================================');
console.log('   MORPHEE AI — LIVE TRACKING TORSO ROLL DIAGNOSTIC SIMULATION');
console.log('================================================================\n');

// ── Test Scenario 1: Real-World Neutral Seated Posture ──
// User sitting upright in chair.
// Right hand on mouse -> right shoulder is 22mm lower than left shoulder.
// User looking at screen -> head naturally 12mm off sternum centerline.
console.log('--- SCENARIO 1: Real-world Seated User (22mm mouse-shoulder drop, 12mm head offset) ---');
const av1 = createAvatar();

const realWorldSeatedLandmarks = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
// In MediaPipe, -Y is up:
// Nose 12mm to the right: x = -0.012 (viewer left / user right)
realWorldSeatedLandmarks[0] = { x: -0.012, y: -0.65, z: 0.00, visibility: 0.95 };
// Left shoulder (user left = viewer right = +X in mirrored coords):
realWorldSeatedLandmarks[11] = { x: 0.18, y: -0.448, z: 0.00, visibility: 0.95 };
// Right shoulder (user right = viewer left = -X, 22mm lower: y is less negative = -0.426):
realWorldSeatedLandmarks[12] = { x: -0.18, y: -0.426, z: 0.00, visibility: 0.95 };
// Hips are occluded behind desk (visibility 0.20):
realWorldSeatedLandmarks[23] = { x: 0.08, y: 0.0, z: 0.00, visibility: 0.20 };
realWorldSeatedLandmarks[24] = { x: -0.08, y: 0.0, z: 0.00, visibility: 0.20 };

// Run 30 frames of tracking
for (let f = 0; f < 30; f++) {
  av1.applyPose(realWorldSeatedLandmarks, 0.8);
}

const spineE1 = new THREE.Euler().setFromQuaternion(av1.bones.spine.quaternion, 'YXZ');
const chestE1 = new THREE.Euler().setFromQuaternion(av1.bones.chest.quaternion, 'YXZ');
const upperChestE1 = new THREE.Euler().setFromQuaternion(av1.bones.upperChest.quaternion, 'YXZ');

const spineDeg1 = THREE.MathUtils.radToDeg(spineE1.z);
const chestDeg1 = THREE.MathUtils.radToDeg(chestE1.z);
const upperChestDeg1 = THREE.MathUtils.radToDeg(upperChestE1.z);
const totalRoll1 = spineDeg1 + chestDeg1 + upperChestDeg1;

console.log(`Computed Bone Rotations:`);
console.log(`  Spine Roll:      ${spineDeg1.toFixed(3)}°`);
console.log(`  Chest Roll:      ${chestDeg1.toFixed(3)}°`);
console.log(`  UpperChest Roll: ${upperChestDeg1.toFixed(3)}°`);
console.log(`  TOTAL TORSO TILT: ${totalRoll1.toFixed(3)}°`);
console.log(`Tilt Direction:   ${totalRoll1 < 0 ? 'AVATAR LEANING TO HER LEFT (CLOCKWISE)' : 'AVATAR LEANING TO HER RIGHT'}`);
console.log(`Result:           ${Math.abs(totalRoll1) > 0.05 ? '❌ UNINTENDED PERSISTENT TILT DETECTED!' : '✅ PERFECTLY UPRIGHT'}\n`);

// ── Test Scenario 2: What happened in the synthetic test (nose perfectly centered at 0.000) ──
console.log('--- SCENARIO 2: Synthetic Test Condition (nose perfectly at 0.000mm) ---');
const av2 = createAvatar();
const syntheticLandmarks = JSON.parse(JSON.stringify(realWorldSeatedLandmarks));
syntheticLandmarks[0].x = 0.000; // Force nose to exact 0.000mm

for (let f = 0; f < 30; f++) {
  av2.applyPose(syntheticLandmarks, 0.8);
}

const spineE2 = new THREE.Euler().setFromQuaternion(av2.bones.spine.quaternion, 'YXZ');
const totalRoll2 = THREE.MathUtils.radToDeg(spineE2.z);
console.log(`  TOTAL TORSO TILT with nose at 0.000mm: ${totalRoll2.toFixed(3)}° (${totalRoll2 === 0 ? '✅ 0.000° because resting asymmetry triggered' : '❌'})\n`);

// ── Test Scenario 3: Standing upright with normal hip sway (hips visible, visibility 0.85) ──
console.log('--- SCENARIO 3: Standing Upright with slight natural hip weight shift (hips visible) ---');
const av3 = createAvatar();
const standingLandmarks = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
standingLandmarks[0] = { x: 0.010, y: -0.65, z: 0.00, visibility: 0.95 }; // Head 10mm off center
standingLandmarks[11] = { x: 0.19, y: -0.45, z: 0.00, visibility: 0.95 };
standingLandmarks[12] = { x: -0.19, y: -0.45, z: 0.00, visibility: 0.95 };
// Hips visible, but user has weight slightly on right foot (hip mid is at x = -0.025, 2.5cm shift):
standingLandmarks[23] = { x: 0.075, y: 0.0, z: 0.00, visibility: 0.90 };
standingLandmarks[24] = { x: -0.125, y: 0.0, z: 0.00, visibility: 0.90 };

for (let f = 0; f < 30; f++) {
  av3.applyPose(standingLandmarks, 0.8);
}

const spineE3 = new THREE.Euler().setFromQuaternion(av3.bones.spine.quaternion, 'YXZ');
const chestE3 = new THREE.Euler().setFromQuaternion(av3.bones.chest.quaternion, 'YXZ');
const upperChestE3 = new THREE.Euler().setFromQuaternion(av3.bones.upperChest.quaternion, 'YXZ');
const totalRoll3 = THREE.MathUtils.radToDeg(spineE3.z) + THREE.MathUtils.radToDeg(chestE3.z) + THREE.MathUtils.radToDeg(upperChestE3.z);
console.log(`  TOTAL TORSO TILT with 25mm hip shift: ${totalRoll3.toFixed(3)}° (${Math.abs(totalRoll3) > 0.05 ? '❌ UNINTENDED PERSISTENT TILT DETECTED!' : '✅ UPRIGHT'})\n`);
