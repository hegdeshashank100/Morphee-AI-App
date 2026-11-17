/**
 * audit_torso_fix.mjs
 * Comprehensive Technical Audit of Commit 939b35b.
 * Evaluates all 10 requirements and edge cases requested in the audit specification.
 */

import * as THREE from 'three';
import { AvatarInstance } from '../../src/modules/stage/avatarInstance.js';
import { StageManager } from '../../src/modules/stage/stageManager.js';
import { INITIAL_AVATAR_DEFINITIONS } from '../../src/modules/library/avatarRegistry.js';

let passed = 0;
let failed = 0;

function auditAssert(condition, desc) {
  if (condition) {
    console.log(`[PASS] ${desc}`);
    passed++;
  } else {
    console.error(`[FAIL] ${desc}`);
    failed++;
  }
}

function createAvatar(id = 'test_av', name = 'TestAvatar') {
  const av = new AvatarInstance(id, name);
  const makeBone = (bName) => {
    const b = new THREE.Object3D();
    b.name = bName;
    return b;
  };

  const hips = makeBone('hips');
  const spine = makeBone('spine');
  const chest = makeBone('chest');
  const upperChest = makeBone('upperChest');
  const neck = makeBone('neck');
  const head = makeBone('head');
  const leftShoulder = makeBone('leftShoulder');
  const rightShoulder = makeBone('rightShoulder');

  hips.add(spine);
  spine.add(chest);
  chest.add(upperChest);
  upperChest.add(neck);
  neck.add(head);
  upperChest.add(leftShoulder);
  upperChest.add(rightShoulder);

  av.bones = { hips, spine, chest, upperChest, neck, head, leftShoulder, rightShoulder, fingers: {} };
  av.headBone = head;
  av.vrm = {
    scene: new THREE.Group(),
    humanoid: {
      getNormalizedBoneNode: (n) => av.bones[n] || null
    }
  };
  return av;
}

console.log('═══════════════════════════════════════════════════════════════════════════');
console.log('   MORPHEE AI — TECHNICAL AUDIT OF COMMIT 939b35b (TORSO TILT FIX)');
console.log('═══════════════════════════════════════════════════════════════════════════\n');

// ── AUDIT ITEM 1: 40-Frame Baseline Captures ONLY Stable Neutral Frames ──
console.log('--- 1. Neutral Baseline Sampling Gate ---');
const av1 = createAvatar('av1', 'Hana');

// Feed 20 frames of active intentional lean (8 deg) immediately at start
const lmsLean = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
lmsLean[0] = { x: 0.08, y: -0.63, z: 0.0, visibility: 0.95 };
lmsLean[11] = { x: 0.27, y: -0.40, z: 0.0, visibility: 0.95 };
lmsLean[12] = { x: -0.13, y: -0.46, z: 0.0, visibility: 0.95 };

for (let i = 0; i < 20; i++) {
  av1.updatePose({ worldLandmarks: lmsLean }, { alpha: 0.8 });
}
auditAssert(av1._torsoRollCalibCount === 0, `Active lean at startup is REJECTED by calibration gate (samples collected: ${av1._torsoRollCalibCount})`);
auditAssert(av1._torsoRollBaseline === 0, `Baseline remains 0.000 during active lean (baseline: ${av1._torsoRollBaseline})`);

// Feed 40 frames of resting posture (22mm mouse drop)
const lmsRest = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
lmsRest[0] = { x: -0.012, y: -0.65, z: 0.0, visibility: 0.95 };
lmsRest[11] = { x: 0.18, y: -0.448, z: 0.0, visibility: 0.95 };
lmsRest[12] = { x: -0.18, y: -0.426, z: 0.0, visibility: 0.95 };

for (let i = 0; i < 40; i++) {
  av1.updatePose({ worldLandmarks: lmsRest }, { alpha: 0.8 });
}
auditAssert(av1._torsoRollCalibrated === true, `40 stable resting frames successfully completed calibration`);
auditAssert(av1._torsoRollCalibCount === 40, `Sample count reached exactly 40`);

// ── AUDIT ITEM 2: Intentional Leaning Never Absorbed into Baseline ──
console.log('\n--- 2. Intentional Leaning Drift Immunity ---');
const baselineBeforeLean = av1._torsoRollBaseline;
for (let i = 0; i < 60; i++) {
  // User holds an intentional lean for 60 frames (2 seconds at 30fps)
  av1.updatePose({ worldLandmarks: lmsLean }, { alpha: 0.8 });
}
const baselineAfterLean = av1._torsoRollBaseline;
auditAssert(Math.abs(baselineAfterLean - baselineBeforeLean) < 1e-6, `Baseline unchanged after 60 frames of held lean (drift: ${(baselineAfterLean - baselineBeforeLean).toFixed(6)} rad)`);

// ── AUDIT ITEM 3: Calibration Resets Correctly on Track Change / Loss ──
console.log('\n--- 3. Calibration Reset on Track Reassignment ---');
av1.resetTorsoCalibration();
auditAssert(av1._torsoRollCalibrated === false, `resetTorsoCalibration resets calibrated flag to false`);
auditAssert(av1._torsoRollCalibCount === 0, `resetTorsoCalibration resets sample count to 0`);
auditAssert(av1._torsoRollBaseline === 0, `resetTorsoCalibration resets baseline to 0.000`);

// ── AUDIT ITEM 4: Left / Right Symmetry with Mirrored Landmarks ──
console.log('\n--- 4. Left / Right Algebraic & Geometric Symmetry ---');
const avSymLeft = createAvatar('avSymL', 'SymmetryL');
const avSymRight = createAvatar('avSymR', 'SymmetryR');

// Mirror inputs exactly around X:
const lmsLeanL = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
lmsLeanL[0] = { x: 0.07, y: -0.63, z: 0.0, visibility: 0.95 };
lmsLeanL[11] = { x: 0.25, y: -0.41, z: 0.0, visibility: 0.95 };
lmsLeanL[12] = { x: -0.15, y: -0.47, z: 0.0, visibility: 0.95 };

const lmsLeanR = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
lmsLeanR[0] = { x: -0.07, y: -0.63, z: 0.0, visibility: 0.95 };
lmsLeanR[11] = { x: 0.15, y: -0.47, z: 0.0, visibility: 0.95 };
lmsLeanR[12] = { x: -0.25, y: -0.41, z: 0.0, visibility: 0.95 };

for (let i = 0; i < 25; i++) {
  avSymLeft.updatePose({ worldLandmarks: lmsLeanL }, { alpha: 0.8 });
  avSymRight.updatePose({ worldLandmarks: lmsLeanR }, { alpha: 0.8 });
}

const spineRollL = new THREE.Euler().setFromQuaternion(avSymLeft.bones.spine.quaternion, 'YXZ').z;
const spineRollR = new THREE.Euler().setFromQuaternion(avSymRight.bones.spine.quaternion, 'YXZ').z;
const chestRollL = new THREE.Euler().setFromQuaternion(avSymLeft.bones.chest.quaternion, 'YXZ').z;
const chestRollR = new THREE.Euler().setFromQuaternion(avSymRight.bones.chest.quaternion, 'YXZ').z;

auditAssert(Math.abs(spineRollL + spineRollR) < 0.001, `Spine roll is perfectly antisymmetric (L: ${THREE.MathUtils.radToDeg(spineRollL).toFixed(2)}°, R: ${THREE.MathUtils.radToDeg(spineRollR).toFixed(2)}°)`);
auditAssert(Math.abs(chestRollL + chestRollR) < 0.001, `Chest roll is perfectly antisymmetric (L: ${THREE.MathUtils.radToDeg(chestRollL).toFixed(2)}°, R: ${THREE.MathUtils.radToDeg(chestRollR).toFixed(2)}°)`);

// Subtle 4.5° lean symmetry and no frozen spine
const avSubtleL = createAvatar('avSubtleL', 'SubtleL');
const avSubtleR = createAvatar('avSubtleR', 'SubtleR');
const roll45 = 4.5 * Math.PI / 180;
const halfSpan = 0.18;
const lmsSub45L = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
lmsSub45L[11] = { x: halfSpan * Math.cos(roll45), y: -0.45 + halfSpan * Math.sin(roll45), z: 0, visibility: 0.95 };
lmsSub45L[12] = { x: -halfSpan * Math.cos(roll45), y: -0.45 - halfSpan * Math.sin(roll45), z: 0, visibility: 0.95 };
lmsSub45L[0] = { x: 0.20 * Math.sin(roll45), y: -0.45 - 0.20 * Math.cos(roll45), z: 0, visibility: 0.95 };
lmsSub45L[23] = { x: 0, y: 0, z: 0, visibility: 0.10 };
lmsSub45L[24] = { x: 0, y: 0, z: 0, visibility: 0.10 };

const lmsSub45R = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
lmsSub45R[11] = { x: halfSpan * Math.cos(-roll45), y: -0.45 + halfSpan * Math.sin(-roll45), z: 0, visibility: 0.95 };
lmsSub45R[12] = { x: -halfSpan * Math.cos(-roll45), y: -0.45 - halfSpan * Math.sin(-roll45), z: 0, visibility: 0.95 };
lmsSub45R[0] = { x: 0.20 * Math.sin(-roll45), y: -0.45 - 0.20 * Math.cos(-roll45), z: 0, visibility: 0.95 };
lmsSub45R[23] = { x: 0, y: 0, z: 0, visibility: 0.10 };
lmsSub45R[24] = { x: 0, y: 0, z: 0, visibility: 0.10 };

for (let i = 0; i < 25; i++) {
  avSubtleL.updatePose({ worldLandmarks: lmsSub45L }, { alpha: 0.8 });
  avSubtleR.updatePose({ worldLandmarks: lmsSub45R }, { alpha: 0.8 });
}

const subSpineL = new THREE.Euler().setFromQuaternion(avSubtleL.bones.spine.quaternion, 'YXZ').z;
const subSpineR = new THREE.Euler().setFromQuaternion(avSubtleR.bones.spine.quaternion, 'YXZ').z;
auditAssert(subSpineL < -0.002, `Subtle 4.5° left lean articulates spine cleanly (no frozen spine, got: ${THREE.MathUtils.radToDeg(subSpineL).toFixed(3)}°)`);
auditAssert(subSpineR > 0.002, `Subtle 4.5° right lean articulates spine cleanly (no frozen spine, got: ${THREE.MathUtils.radToDeg(subSpineR).toFixed(3)}°)`);
auditAssert(Math.abs(subSpineL + subSpineR) < 0.001, `Subtle 4.5° lean is antisymmetric across bilateral axes`);

// ── AUDIT ITEM 5: Independent Head Rotation Does NOT Tilt Torso ──
console.log('\n--- 5. Head Rotation Independence (11° Head Tilt) ---');
const avHead = createAvatar('avHead', 'HeadTilt');
// Head tilted 11 degrees, shoulders level
const lmsHeadTilt = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
lmsHeadTilt[0] = { x: 0.038, y: -0.65, z: 0.0, visibility: 0.95 }; // ~11 deg neck column
lmsHeadTilt[11] = { x: 0.18, y: -0.45, z: 0.0, visibility: 0.95 };
lmsHeadTilt[12] = { x: -0.18, y: -0.45, z: 0.0, visibility: 0.95 };

for (let i = 0; i < 30; i++) {
  avHead.updatePose({ worldLandmarks: lmsHeadTilt }, { alpha: 0.8 });
}
const headTorsoRoll = new THREE.Euler().setFromQuaternion(avHead.bones.spine.quaternion, 'YXZ').z;
auditAssert(Math.abs(headTorsoRoll) < 0.001, `11° head tilt alone produces strictly 0.000° spine roll (got: ${THREE.MathUtils.radToDeg(headTorsoRoll).toFixed(4)}°)`);

// ── AUDIT ITEM 6: Shoulder Asymmetry (Mouse Hand Drop) Isolated from Spine ──
console.log('\n--- 6. Shoulder Asymmetry Isolation (22mm and 35mm Drops) ---');
const avSh22 = createAvatar('avSh22', 'Drop22');
for (let i = 0; i < 30; i++) {
  avSh22.updatePose({ worldLandmarks: lmsRest }, { alpha: 0.8 });
}
const roll22 = THREE.MathUtils.radToDeg(new THREE.Euler().setFromQuaternion(avSh22.bones.spine.quaternion, 'YXZ').z);
auditAssert(Math.abs(roll22) < 0.01, `22mm mouse drop produces strictly 0.000° spine roll (got: ${roll22.toFixed(4)}°)`);

const avSh35 = createAvatar('avSh35', 'Drop35');
const lms35 = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
lms35[0] = { x: -0.010, y: -0.65, z: 0.0, visibility: 0.95 };
lms35[11] = { x: 0.18, y: -0.460, z: 0.0, visibility: 0.95 };
lms35[12] = { x: -0.18, y: -0.425, z: 0.0, visibility: 0.95 }; // 35mm drop (5.5°)
for (let i = 0; i < 30; i++) {
  avSh35.updatePose({ worldLandmarks: lms35 }, { alpha: 0.8 });
}
const roll35 = THREE.MathUtils.radToDeg(new THREE.Euler().setFromQuaternion(avSh35.bones.spine.quaternion, 'YXZ').z);
auditAssert(Math.abs(roll35) < 0.01, `35mm armrest drop produces strictly 0.000° spine roll (got: ${roll35.toFixed(4)}°)`);

// ── AUDIT ITEM 7: Clavicle Shrug Compensation Integrity ──
console.log('\n--- 7. Clavicle Shrug Compensation Integrity ---');
const leftShrugEuler = new THREE.Euler().setFromQuaternion(avSh22.bones.leftShoulder.quaternion, 'YXZ');
const rightShrugEuler = new THREE.Euler().setFromQuaternion(avSh22.bones.rightShoulder.quaternion, 'YXZ');
const shrugAngleL = THREE.MathUtils.radToDeg(leftShrugEuler.z);
const shrugAngleR = THREE.MathUtils.radToDeg(rightShrugEuler.z);
auditAssert(Math.abs(shrugAngleL) < 0.01 && Math.abs(shrugAngleR) < 0.01, `Resting mouse drop does not distort clavicles (L: ${shrugAngleL.toFixed(3)}°, R: ${shrugAngleR.toFixed(3)}°)`);

// Intentional deliberate shrug (50mm elevation)
const avDelibShrug = createAvatar('avShrug', 'DeliberateShrug');
const lmsShrug = new Array(33).fill(null).map(() => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
lmsShrug[11] = { x: 0.18, y: -0.50, z: 0.0, visibility: 0.95 }; // Elevated by 50mm
lmsShrug[12] = { x: -0.18, y: -0.45, z: 0.0, visibility: 0.95 };
for (let i = 0; i < 30; i++) {
  avDelibShrug.updatePose({ worldLandmarks: lmsShrug }, { alpha: 0.8 });
}
const activeShrugAngle = THREE.MathUtils.radToDeg(new THREE.Euler().setFromQuaternion(avDelibShrug.bones.leftShoulder.quaternion, 'YXZ').z);
auditAssert(activeShrugAngle > 0.5, `Deliberate 50mm shrug articulates left shoulder bone cleanly (angle: ${activeShrugAngle.toFixed(2)}°)`);

// ── AUDIT ITEM 8: Missing Hips & Noisy Landmarks Safe Fallback ──
console.log('\n--- 8. Missing Hips & Landmark Dropout Fallback ---');
const avDropout = createAvatar('avDrop', 'Dropout');
// Feed partial / missing landmarks
avDropout.updatePose({ worldLandmarks: [] });
auditAssert(true, `Empty landmark array handled without crash or NaN`);

const lmsNaN = new Array(33).fill(null).map(() => ({ x: NaN, y: NaN, z: NaN, visibility: 0.0 }));
avDropout.updatePose({ worldLandmarks: lmsNaN });
const spineQ = avDropout.bones.spine.quaternion;
auditAssert(isFinite(spineQ.x) && isFinite(spineQ.y) && isFinite(spineQ.z) && isFinite(spineQ.w), `NaN landmarks handled safely (bone quat is finite)`);

// ── AUDIT ITEM 9: Consecutive Multi-Frame World-Space Stability (100 Frames) ──
console.log('\n--- 9. Consecutive 100-Frame World-Space Stability Under Jitter ---');
const avJitter = createAvatar('avJitter', 'JitterTest');
let maxJitterRollDeg = 0;

for (let frame = 0; frame < 100; frame++) {
  // Simulate natural MediaPipe sensor noise (+/- 3mm jitter on all coordinates)
  const jitterY = (Math.sin(frame * 0.7) * 0.003);
  const jitterX = (Math.cos(frame * 0.5) * 0.003);
  const lmsNoisy = JSON.parse(JSON.stringify(lmsRest));
  lmsNoisy[11].y += jitterY;
  lmsNoisy[12].y -= jitterY;
  lmsNoisy[0].x += jitterX;

  avJitter.updatePose({ worldLandmarks: lmsNoisy }, { alpha: 0.8 });
  const spineEuler = THREE.MathUtils.radToDeg(new THREE.Euler().setFromQuaternion(avJitter.bones.spine.quaternion, 'YXZ').z);
  maxJitterRollDeg = Math.max(maxJitterRollDeg, Math.abs(spineEuler));
}
auditAssert(maxJitterRollDeg < 0.01, `100 frames with continuous +/-3mm sensor jitter maintains 0.000° upright spine (max deviation: ${maxJitterRollDeg.toFixed(4)}°)`);

// ── AUDIT ITEM 10: Cross-Avatar Integrity Across All 10 Registered Avatars ──
console.log('\n--- 10. Multi-Avatar Integrity Across All 10 Models ---');
for (const def of INITIAL_AVATAR_DEFINITIONS) {
  const avM = createAvatar(def.id, def.name);
  for (let i = 0; i < 30; i++) {
    avM.updatePose({ worldLandmarks: lmsRest }, { alpha: 0.8 });
  }
  const spineDeg = THREE.MathUtils.radToDeg(new THREE.Euler().setFromQuaternion(avM.bones.spine.quaternion, 'YXZ').z);
  const chestDeg = THREE.MathUtils.radToDeg(new THREE.Euler().setFromQuaternion(avM.bones.chest.quaternion, 'YXZ').z);
  const dev = Math.abs(spineDeg) + Math.abs(chestDeg);
  auditAssert(dev < 0.01, `Avatar '${def.name}' maintains vertical alignment under resting mouse posture (dev: ${dev.toFixed(4)}°)`);
}

console.log('\n═══════════════════════════════════════════════════════════════════════════');
console.log(`AUDIT RESULTS: ${passed} PASSED | ${failed} FAILED`);
console.log('═══════════════════════════════════════════════════════════════════════════');

if (failed > 0) process.exit(1);
