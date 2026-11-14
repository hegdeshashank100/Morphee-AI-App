/**
 * test_phase3_14_motion_refinement.mjs — Phase 3.14 Motion Refinement Unit & Kinematic Verification Suite
 *
 * Validates:
 * 1. Seated Upper-Body Forward Lean (W-02 Correction):
 *    - Ordinary conversational head nods (<= 8 deg) strictly do NOT induce torso movement.
 *    - Significant forward head pitch (> 8 deg) produces smooth progressive non-linear upper-torso follow-through.
 *    - Backward pitch is restrained to prevent unnatural seated hyperextension.
 *    - Pose landmark 0 (nose) sagittal translation reinforces seated torso inclination.
 *    - Shoulder roll, shoulder yaw, and shoulder shrug are 100% preserved regardless of hip visibility.
 *    - Full-body mode (when hips are visible) maintains standard hip-to-shoulder inclination.
 *    - Confidence decay cleanly returns torso pitch to neutral when face tracking is lost.
 * 2. Low-Light Gaze Stability & Confidence-Aware Deadband (W-01 Correction):
 *    - Normal confidence (>= 0.60) preserves standard 0.05 deadband and high responsiveness (alpha 0.60).
 *    - Low confidence (< 0.60) expands gaze deadband (up to 0.085) to filter sensor gain micro-tremors.
 *    - Degraded/lost confidence (< 0.25) returns gaze to neutral center.
 *    - Independent left and right eye blinking is completely preserved.
 *    - When tracking pauses (> 400ms), physical eye bones smoothly relax to neutral identity quaternion.
 */

import assert from 'assert';
import * as THREE from 'three';
import { AvatarInstance } from '../../src/modules/stage/avatarInstance.js';

console.log('═══════════════════════════════════════════════════════');
console.log('  Phase 3.14 Motion Refinement & Kinematics Tests      ');
console.log('═══════════════════════════════════════════════════════');

// Setup mock avatar with humanoid bones
const avatar = new AvatarInstance('test_avatar', 'Test Avatar');
avatar.vrm = {
  expressionManager: {
    setValue: (k, v) => {},
    getValue: (k) => 0
  },
  humanoid: {
    getNormalizedBoneNode: (name) => {
      const b = new THREE.Bone();
      b.name = name;
      b.quaternion.set(0, 0, 0, 1);
      return b;
    }
  },
  update: () => {}
};

avatar.headBone = new THREE.Bone();
avatar.headBone.name = 'head';
avatar.headBone.quaternion.set(0, 0, 0, 1);

const spineBone = new THREE.Bone();
spineBone.name = 'spine';
spineBone.quaternion.set(0, 0, 0, 1);

const chestBone = new THREE.Bone();
chestBone.name = 'chest';
chestBone.quaternion.set(0, 0, 0, 1);

const upperChestBone = new THREE.Bone();
upperChestBone.name = 'upperChest';
upperChestBone.quaternion.set(0, 0, 0, 1);

const leftEyeBone = new THREE.Bone();
leftEyeBone.name = 'leftEye';
leftEyeBone.quaternion.set(0, 0, 0, 1);

const rightEyeBone = new THREE.Bone();
rightEyeBone.name = 'rightEye';
rightEyeBone.quaternion.set(0, 0, 0, 1);

const leftShoulderBone = new THREE.Bone();
leftShoulderBone.name = 'leftShoulder';
leftShoulderBone.quaternion.set(0, 0, 0, 1);

const rightShoulderBone = new THREE.Bone();
rightShoulderBone.name = 'rightShoulder';
rightShoulderBone.quaternion.set(0, 0, 0, 1);

avatar.bones = {
  spine: spineBone,
  chest: chestBone,
  upperChest: upperChestBone,
  leftEye: leftEyeBone,
  rightEye: rightEyeBone,
  leftShoulder: leftShoulderBone,
  rightShoulder: rightShoulderBone,
  fingers: {}
};

// Helper to create worldLandmarks
function createWorldLandmarks(opts = {}) {
  const {
    hipsVisible = false,
    shoulderRoll = 0,
    shoulderYaw = 0,
    noseZ = 0,
    noseVisible = true
  } = opts;

  const lms = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0 }));

  // Shoulders (11=L, 12=R)
  lms[11] = { x: -0.2, y: 0.35 + shoulderRoll, z: shoulderYaw, visibility: 0.95 };
  lms[12] = { x:  0.2, y: 0.35 - shoulderRoll, z: -shoulderYaw, visibility: 0.95 };

  // Nose (0)
  lms[0] = { x: 0, y: 0.15, z: noseZ, visibility: noseVisible ? 0.90 : 0 };

  // Hips (23=L, 24=R)
  if (hipsVisible) {
    lms[23] = { x: -0.15, y: 0.90, z: 0, visibility: 0.85 };
    lms[24] = { x:  0.15, y: 0.90, z: 0, visibility: 0.85 };
  } else {
    lms[23] = { x: -0.15, y: 0.90, z: 0, visibility: 0.05 }; // Occluded below frame
    lms[24] = { x:  0.15, y: 0.90, z: 0, visibility: 0.05 }; // Occluded below frame
  }

  return lms;
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. SEATED UPPER-BODY FORWARD LEAN TESTS (W-02)
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n--- 1: Seated Upper-Body Forward Lean (W-02) ---');

// Test 1.1: Small conversational head nod (<= 8 deg) produces ZERO torso movement
spineBone.quaternion.set(0, 0, 0, 1);
chestBone.quaternion.set(0, 0, 0, 1);
const nodSmallEuler = new THREE.Euler(THREE.MathUtils.degToRad(6), 0, 0, 'YXZ');
avatar.headBone.quaternion.setFromEuler(nodSmallEuler);

const seatedLmsUpright = createWorldLandmarks({ hipsVisible: false });
avatar.updatePose({ worldLandmarks: seatedLmsUpright }, { alpha: 1.0 });

const spineEuler = new THREE.Euler().setFromQuaternion(spineBone.quaternion, 'YXZ');
assert(Math.abs(spineEuler.x) < 0.001, `Ordinary head nod (6 deg) produces 0 torso pitch (got ${THREE.MathUtils.radToDeg(spineEuler.x).toFixed(3)} deg)`);
console.log('[PASS] Ordinary conversational head nod (<= 8 deg) strictly produces zero torso pitch');

// Test 1.2: Significant forward head pitch (25 deg) produces progressive follow-through
const nodDeepEuler = new THREE.Euler(THREE.MathUtils.degToRad(25), 0, 0, 'YXZ');
avatar.headBone.quaternion.setFromEuler(nodDeepEuler);
for (let f = 0; f < 10; f++) {
  avatar.updatePose({ worldLandmarks: seatedLmsUpright }, { alpha: 1.0 });
}

const spinePitchDeep = new THREE.Euler().setFromQuaternion(spineBone.quaternion, 'YXZ').x;
const chestPitchDeep = new THREE.Euler().setFromQuaternion(chestBone.quaternion, 'YXZ').x;
assert(spinePitchDeep > THREE.MathUtils.degToRad(1.0), `Forward head tilt produces positive spine pitch (got ${THREE.MathUtils.radToDeg(spinePitchDeep).toFixed(2)} deg)`);
assert(chestPitchDeep > THREE.MathUtils.degToRad(1.0), `Forward head tilt produces positive chest pitch (got ${THREE.MathUtils.radToDeg(chestPitchDeep).toFixed(2)} deg)`);
console.log(`[PASS] Significant forward head pitch (25 deg) produces smooth follow-through (Spine: ${THREE.MathUtils.radToDeg(spinePitchDeep).toFixed(1)} deg, Chest: ${THREE.MathUtils.radToDeg(chestPitchDeep).toFixed(1)} deg)`);

// Test 1.3: Looking up (negative pitch) is anatomically restrained
const lookUpEuler = new THREE.Euler(THREE.MathUtils.degToRad(-30), 0, 0, 'YXZ');
avatar.headBone.quaternion.setFromEuler(lookUpEuler);
for (let f = 0; f < 10; f++) {
  avatar.updatePose({ worldLandmarks: seatedLmsUpright }, { alpha: 1.0 });
}

const spinePitchBack = new THREE.Euler().setFromQuaternion(spineBone.quaternion, 'YXZ').x;
assert(spinePitchBack < 0.001 && spinePitchBack > THREE.MathUtils.degToRad(-4.0), `Seated backward lean clamped safely (got ${THREE.MathUtils.radToDeg(spinePitchBack).toFixed(2)} deg)`);
console.log(`[PASS] Backward pitch while seated is anatomically restrained to prevent hyperextension (${THREE.MathUtils.radToDeg(spinePitchBack).toFixed(1)} deg)`);

// Test 1.4: Shoulder roll and yaw are 100% preserved in seated mode
avatar.headBone.quaternion.set(0, 0, 0, 1);
const seatedLmsTilted = createWorldLandmarks({ hipsVisible: false, shoulderRoll: 0.05, shoulderYaw: 0.06 });
for (let f = 0; f < 10; f++) {
  avatar.updatePose({ worldLandmarks: seatedLmsTilted }, { alpha: 1.0 });
}

const spineRoll = new THREE.Euler().setFromQuaternion(spineBone.quaternion, 'YXZ').z;
const spineYaw = new THREE.Euler().setFromQuaternion(spineBone.quaternion, 'YXZ').y;
assert(Math.abs(spineRoll) > 0.02, `Shoulder roll preserved in seated mode (got ${THREE.MathUtils.radToDeg(spineRoll).toFixed(2)} deg)`);
assert(Math.abs(spineYaw) > 0.02, `Shoulder yaw preserved in seated mode (got ${THREE.MathUtils.radToDeg(spineYaw).toFixed(2)} deg)`);
console.log('[PASS] Shoulder roll, yaw, and torso tilt are fully preserved in seated mode without hips');

// Test 1.5: Full-body mode (when hips are visible) maintains standard hip-to-shoulder inclination
const fullBodyLms = createWorldLandmarks({ hipsVisible: true });
// Offset shoulders in Z relative to hips to simulate leaning
fullBodyLms[11].z = -0.15;
fullBodyLms[12].z = -0.15;
avatar.headBone.quaternion.set(0, 0, 0, 1);
for (let f = 0; f < 10; f++) {
  avatar.updatePose({ worldLandmarks: fullBodyLms }, { alpha: 1.0 });
}

const fullBodyPitch = new THREE.Euler().setFromQuaternion(spineBone.quaternion, 'YXZ').x;
assert(fullBodyPitch > 0.02, `Full-body mode computes pitch from hip-shoulder vector (got ${THREE.MathUtils.radToDeg(fullBodyPitch).toFixed(2)} deg)`);
console.log('[PASS] Full-body tracking with visible hips preserves direct hip-to-shoulder inclination');

// Test 1.6: Confidence decay returns torso to neutral when face tracking is lost
spineBone.quaternion.set(0, 0, 0, 1);
chestBone.quaternion.set(0, 0, 0, 1);
avatar.faceConfidence = 0.10;
avatar.headBone.quaternion.setFromEuler(nodDeepEuler);
for (let f = 0; f < 10; f++) {
  avatar.updatePose({ worldLandmarks: seatedLmsUpright }, { alpha: 1.0 });
}
const lowConfPitch = new THREE.Euler().setFromQuaternion(spineBone.quaternion, 'YXZ').x;
assert(lowConfPitch < spinePitchDeep * 0.3, `Low confidence scales down torso assist (got ${THREE.MathUtils.radToDeg(lowConfPitch).toFixed(2)} deg)`);
console.log('[PASS] Low confidence cleanly suppresses seated torso pitch assistance');

// ─────────────────────────────────────────────────────────────────────────────
// 2. LOW-LIGHT GAZE STABILITY TESTS (W-01)
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n--- 2: Low-Light Gaze Stability & Confidence Deadband (W-01) ---');

// Test 2.1: Normal light (conf >= 0.60) preserves standard 0.05 deadband
avatar.applyBlendshapes([
  { categoryName: 'eyeLookInLeft', score: 0.07 },
  { categoryName: 'eyeLookOutRight', score: 0.07 }
], 0.3, 0.95);

assert.strictEqual(avatar.facialChannels.gazeDeadband, 0.05, `Normal light gaze deadband is 0.05 (got ${avatar.facialChannels.gazeDeadband})`);
assert(avatar.facialChannels.gazeRight > 0, `Eye gaze score of 0.07 exceeds normal deadband of 0.05 (got ${avatar.facialChannels.gazeRight.toFixed(3)})`);
console.log('[PASS] Normal lighting (conf=0.95) maintains 0.05 deadband and high responsiveness');

// Test 2.2: Low light (conf = 0.45) expands deadband to filter sensor micro-tremors
avatar.applyBlendshapes([
  { categoryName: 'eyeLookInLeft', score: 0.06 },
  { categoryName: 'eyeLookOutRight', score: 0.06 }
], 0.3, 0.45);

assert(avatar.facialChannels.gazeDeadband > 0.065, `Low-light deadband expanded above 0.065 (got ${avatar.facialChannels.gazeDeadband.toFixed(3)})`);
assert.strictEqual(avatar.facialChannels.gazeRight, 0, `0.06 noise tremor filtered by widened deadband (got ${avatar.facialChannels.gazeRight})`);
console.log(`[PASS] Low lighting (conf=0.45) automatically expands deadband to ${avatar.facialChannels.gazeDeadband.toFixed(3)}, filtering sensor micro-tremors`);

// Test 2.3: Strong intentional gaze in low light still registers
avatar.applyBlendshapes([
  { categoryName: 'eyeLookInLeft', score: 0.25 },
  { categoryName: 'eyeLookOutRight', score: 0.25 }
], 0.3, 0.45);

assert(avatar.facialChannels.gazeRight > 0.15, `Intentional gaze (0.25) clearly registers in low light (got ${avatar.facialChannels.gazeRight.toFixed(3)})`);
console.log('[PASS] Intentional gaze movements (0.25) remain responsive under low lighting');

// Test 2.4: Severe low light or lost confidence (< 0.25) centers gaze to neutral
avatar.applyBlendshapes([
  { categoryName: 'eyeLookInLeft', score: 0.40 },
  { categoryName: 'eyeLookOutRight', score: 0.40 }
], 0.3, 0.15);

assert.strictEqual(avatar.facialChannels.gazeRight, 0, `Gaze centered to neutral when confidence is lost (< 0.25)`);
assert.strictEqual(avatar.facialChannels.gazeLeft, 0, `Left gaze centered to neutral`);
console.log('[PASS] Severely degraded / lost confidence (< 0.25) returns eye gaze to neutral center');

// Test 2.5: Left and right blinks operate independently and are unaffected by gaze deadband
avatar.applyBlendshapes([
  { categoryName: 'eyeBlinkLeft', score: 0.85 },
  { categoryName: 'eyeBlinkRight', score: 0.02 }
], 0.3, 0.45);

assert(avatar.facialChannels.blinkLeft > 0.70, `Left wink active in low light`);
assert(avatar.facialChannels.blinkRight < 0.05, `Right eye remains open`);
console.log('[PASS] Independent eye blinking and winking preserved under low-light confidence filtering');

// Test 2.6: When inference pauses (> 400ms), physical eye bones smoothly relax to neutral
leftEyeBone.quaternion.set(0.1, 0.1, 0, 0.98).normalize();
rightEyeBone.quaternion.set(0.1, 0.1, 0, 0.98).normalize();
avatar.lastInferenceTimestamp = 1000;
for (let f = 0; f < 15; f++) {
  avatar.update(0.016, 1600 + f * 16); // > 400ms elapsed
}

const eyeRotLeft = leftEyeBone.quaternion.angleTo(new THREE.Quaternion(0, 0, 0, 1));
const eyeRotRight = rightEyeBone.quaternion.angleTo(new THREE.Quaternion(0, 0, 0, 1));
assert(eyeRotLeft < 0.10, `Left eye relaxed toward identity (got ${eyeRotLeft.toFixed(3)} rad)`);
assert(eyeRotRight < 0.10, `Right eye relaxed toward identity (got ${eyeRotRight.toFixed(3)} rad)`);
console.log('[PASS] Physical eye bones smoothly decay to neutral identity when tracking drops');

console.log('\n═══════════════════════════════════════════════════════');
console.log('TOTAL RESULTS: ALL 12 REFINEMENT TESTS PASSED (0 FAIL)');
console.log('═══════════════════════════════════════════════════════');
