/**
 * bodyKinematics.js — Torso, shoulder shrug, and arm IK solvers for VRM avatars.
 *
 * All functions operate on an AvatarInstance's bone references and calibration fields
 * using hoisted scratchPool vectors/quaternions (zero per-frame heap allocations).
 */

import * as THREE from 'three';
import {
  scratchVecA, scratchVecB, scratchVecC,
  scratchShoulder, scratchElbow, scratchWrist,
  scratchUpperDir, scratchLowerDir, scratchLocalDir, scratchAxis, scratchDownDir,
  scratchHipLeft, scratchHipRight,
  scratchShoulderLeft, scratchShoulderRight,
  scratchQuatA, scratchQuatUpperInv, scratchQuatTarget, scratchQuatDrop,
  scratchQuatSpine, scratchQuatChest,
  scratchEuler
} from './scratchPool.js';
import {
  POSE_IDX,
  ARM_REST_DIR,
  scratchQuatIdentity,
  dampBoneQuat,
  poseToScratch
} from './kinematicsMath.js';

function pShoulderL_vis(worldLandmarks) {
  return worldLandmarks[POSE_IDX.leftShoulder]?.visibility ?? -1;
}

function pShoulderR_vis(worldLandmarks) {
  return worldLandmarks[POSE_IDX.rightShoulder]?.visibility ?? -1;
}

/**
 * Resolves torso pitch/roll/yaw, updates adaptive neutral roll baseline calibration,
 * and distributes rotations across spine, chest, and upperChest bones.
 * Assumes scratchShoulderLeft, scratchShoulderRight, and scratchVecA (midpoint)
 * are already populated by the caller.
 */
function applyTorsoKinematics(avatar, worldLandmarks, spineBone, chestBone, upperChestBone, alpha) {
  const pHipL = worldLandmarks[POSE_IDX.leftHip];
  const pHipR = worldLandmarks[POSE_IDX.rightHip];
  const pNose = worldLandmarks[0];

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
    const faceConf = (typeof avatar.faceConfidence === 'number') ? avatar.faceConfidence : 1.0;

    if (avatar.headBone && faceConf >= 0.35) {
      scratchEuler.setFromQuaternion(avatar.headBone.quaternion, 'YXZ');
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

  // ── Neutral Posture Calibration ──
  // The first stable stretch of tracking (60 pose updates) defines "upright",
  // even if the user's natural offset is larger than the resting thresholds.
  if (!avatar._torsoRollCalibrated && Math.abs(rawRoll) < THREE.MathUtils.degToRad(15)) {
    const moved = Math.abs(rawRoll - avatar._torsoRollBaseline) > THREE.MathUtils.degToRad(3);
    if (avatar._torsoRollCalibCount === 0 || moved) {
      avatar._torsoRollCalibCount = 1;
      avatar._torsoRollBaseline = rawRoll;
    } else {
      avatar._torsoRollCalibCount++;
      avatar._torsoRollBaseline += (rawRoll - avatar._torsoRollBaseline) / avatar._torsoRollCalibCount;
      if (avatar._torsoRollCalibCount >= 60) avatar._torsoRollCalibrated = true;
    }
  }

  // Lean is measured from the calibrated baseline. No roll is applied until then.
  const effectiveRoll = avatar._torsoRollCalibrated ? rawRoll - avatar._torsoRollBaseline : 0;
  const rollDeadband = hipsVisible ? THREE.MathUtils.degToRad(2.4) : THREE.MathUtils.degToRad(3.0);
  const isRestingAsymmetry = Math.abs(effectiveRoll) <= rollDeadband;

  if (!isRestingAsymmetry) {
    const excess = Math.abs(effectiveRoll) - rollDeadband;
    const maxRoll = hipsVisible ? THREE.MathUtils.degToRad(20) : THREE.MathUtils.degToRad(18);
    torsoRoll = Math.sign(effectiveRoll) * Math.min(maxRoll, excess * 1.15);
  } else if (avatar._torsoRollCalibrated) {
    // Slow drift correction while at rest
    avatar._torsoRollBaseline += (rawRoll - avatar._torsoRollBaseline) * 0.001;
  }

  // Confidence-aware roll attenuation
  const poseConf = (typeof avatar.poseConfidence === 'number') ? avatar.poseConfidence : 1.0;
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

  if (typeof window !== 'undefined') {
    const diagNow = performance.now();
    if (!avatar._lastTorsoDiagMs || (diagNow - avatar._lastTorsoDiagMs) > 1000) {
      avatar._lastTorsoDiagMs = diagNow;
      const r2d = THREE.MathUtils.radToDeg;
      const diag = {
        avatar: avatar.name,
        hipsVisible: !!hipsVisible,
        hipVis: [+(pHipL?.visibility ?? -1).toFixed(2), +(pHipR?.visibility ?? -1).toFixed(2)],
        shVis: [+(pShoulderL_vis(worldLandmarks)).toFixed(2), +(pShoulderR_vis(worldLandmarks)).toFixed(2)],
        noseVis: +(pNose?.visibility ?? -1).toFixed(2),
        shL: [+scratchShoulderLeft.x.toFixed(3), +scratchShoulderLeft.y.toFixed(3), +scratchShoulderLeft.z.toFixed(3)],
        shR: [+scratchShoulderRight.x.toFixed(3), +scratchShoulderRight.y.toFixed(3), +scratchShoulderRight.z.toFixed(3)],
        hipMid: hipsVisible ? [+scratchVecB.x.toFixed(3), +scratchVecB.y.toFixed(3), +scratchVecB.z.toFixed(3)] : null,
        nose: hasCol ? [+scratchVecC.x.toFixed(3), +scratchVecC.y.toFixed(3), +scratchVecC.z.toFixed(3)] : null,
        rawShRoll: +r2d(rawShoulderRoll).toFixed(2),
        rawColRoll: +r2d(rawColRoll).toFixed(2),
        rawRoll: +r2d(rawRoll).toFixed(2),
        baseline: +r2d(avatar._torsoRollBaseline).toFixed(2),
        calibrated: avatar._torsoRollCalibrated,
        calibCount: avatar._torsoRollCalibCount,
        isCoherentLean,
        isRestingAsymmetry,
        torsoPitch: +r2d(torsoPitch).toFixed(2),
        torsoYaw: +r2d(torsoYaw).toFixed(2),
        torsoRoll: +r2d(torsoRoll).toFixed(2),
        poseConf: +poseConf.toFixed(2),
        spineZ: spineBone ? +r2d(new THREE.Euler().setFromQuaternion(spineBone.quaternion, 'YXZ').z).toFixed(2) : null,
        chestZ: chestBone ? +r2d(new THREE.Euler().setFromQuaternion(chestBone.quaternion, 'YXZ').z).toFixed(2) : null,
        upperZ: upperChestBone ? +r2d(new THREE.Euler().setFromQuaternion(upperChestBone.quaternion, 'YXZ').z).toFixed(2) : null
      };
      window.__morpheeTorsoDiag = diag;
      console.log(
        `[TORSO_DIAG] rawRoll=${diag.rawRoll}° baseline=${diag.baseline}° torsoRoll=${diag.torsoRoll}° shVis=[${diag.shVis[0]}, ${diag.shVis[1]}]`,
        diag
      );
    }
  }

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
}

/**
 * Applies left/right clavicle shrug elevation relative to the shoulder midpoint.
 * Assumes scratchShoulderLeft, scratchShoulderRight, and scratchVecA (midpoint)
 * are already populated by the caller.
 */
function applyShoulderShrug(avatar, alpha) {
  for (const side of ['left', 'right']) {
    const shoulderBone = avatar.bones?.[`${side}Shoulder`] || avatar.vrm.humanoid.getNormalizedBoneNode(`${side}Shoulder`);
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
}

/**
 * Applies left/right upper arm and elbow hinge rotations from pose worldLandmarks,
 * smoothly relaxing arms downward if elbow/wrist landmarks drop out.
 */
function applyArmKinematics(avatar, worldLandmarks, alpha) {
  for (const side of ['left', 'right']) {
    const pShoulder = worldLandmarks[POSE_IDX[`${side}Shoulder`]];
    const pElbow = worldLandmarks[POSE_IDX[`${side}Elbow`]];
    const pWrist = worldLandmarks[POSE_IDX[`${side}Wrist`]];

    const upperBone = avatar.bones?.[`${side}UpperArm`] || avatar.vrm.humanoid.getNormalizedBoneNode(`${side}UpperArm`);
    const lowerBone = avatar.bones?.[`${side}LowerArm`] || avatar.vrm.humanoid.getNormalizedBoneNode(`${side}LowerArm`);
    const restDir = ARM_REST_DIR[`${side}UpperArm`];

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

/**
 * Full-body pose retargeting orchestrator: torso, shoulder shrugs, and arm IK.
 * @param {import('./avatarInstance.js').AvatarInstance} avatar
 * @param {Array} worldLandmarks
 * @param {number} [alpha=0.3]
 */
export function applyBodyPose(avatar, worldLandmarks, alpha = 0.3) {
  if (!avatar.vrm?.humanoid || !worldLandmarks) return;

  const pShoulderL = worldLandmarks[POSE_IDX.leftShoulder];
  const pShoulderR = worldLandmarks[POSE_IDX.rightShoulder];

  const spineBone = avatar.bones?.spine || avatar.vrm.humanoid.getNormalizedBoneNode('spine');
  const chestBone = avatar.bones?.chest || avatar.vrm.humanoid.getNormalizedBoneNode('chest');
  const upperChestBone = avatar.bones?.upperChest || avatar.vrm.humanoid.getNormalizedBoneNode('upperChest');

  if (pShoulderL && pShoulderR && (pShoulderL.visibility ?? 1) > 0.25 && (pShoulderR.visibility ?? 1) > 0.25) {
    poseToScratch(pShoulderL, scratchShoulderLeft);
    poseToScratch(pShoulderR, scratchShoulderRight);

    // Shoulder midpoint
    scratchVecA.copy(scratchShoulderLeft).add(scratchShoulderRight).multiplyScalar(0.5);

    applyTorsoKinematics(avatar, worldLandmarks, spineBone, chestBone, upperChestBone, alpha);
    applyShoulderShrug(avatar, alpha);
  } else {
    if (typeof window !== 'undefined') {
      const diagNow = performance.now();
      if (!avatar._lastTorsoDiagMs || (diagNow - avatar._lastTorsoDiagMs) > 1000) {
        avatar._lastTorsoDiagMs = diagNow;
        const shLVis = +(pShoulderL?.visibility ?? -1).toFixed(2);
        const shRVis = +(pShoulderR?.visibility ?? -1).toFixed(2);
        const baseDeg = +THREE.MathUtils.radToDeg(avatar._torsoRollBaseline).toFixed(2);
        const diag = {
          avatar: avatar.name,
          skipped: 'low_shoulder_visibility',
          rawRoll: null,
          baseline: baseDeg,
          torsoRoll: 0,
          shVis: [shLVis, shRVis],
          calibrated: avatar._torsoRollCalibrated,
          calibCount: avatar._torsoRollCalibCount
        };
        window.__morpheeTorsoDiag = diag;
        console.log(
          `[TORSO_DIAG] rawRoll=null (shoulders gated) baseline=${baseDeg}° torsoRoll=0° shVis=[${shLVis}, ${shRVis}]`,
          diag
        );
      }
    }
    if (spineBone) dampBoneQuat(spineBone, scratchQuatIdentity, alpha * 0.2);
    if (chestBone) dampBoneQuat(chestBone, scratchQuatIdentity, alpha * 0.2);
    if (upperChestBone) dampBoneQuat(upperChestBone, scratchQuatIdentity, alpha * 0.2);
    if (avatar.bones?.leftShoulder) dampBoneQuat(avatar.bones.leftShoulder, scratchQuatIdentity, alpha * 0.2);
    if (avatar.bones?.rightShoulder) dampBoneQuat(avatar.bones.rightShoulder, scratchQuatIdentity, alpha * 0.2);
  }

  applyArmKinematics(avatar, worldLandmarks, alpha);
}

/**
 * Smoothly relaxes torso and shoulder bones toward identity rest pose during stale-hold timeout.
 * @param {import('./avatarInstance.js').AvatarInstance} avatar
 */
export function relaxBodyPose(avatar) {
  const spine = avatar.bones?.spine || avatar.vrm?.humanoid?.getNormalizedBoneNode('spine');
  if (spine) {
    if (spine.quaternion.angleTo(scratchQuatIdentity) < 0.005) spine.quaternion.copy(scratchQuatIdentity);
    else spine.quaternion.slerp(scratchQuatIdentity, 0.08);
  }
  const chest = avatar.bones?.chest || avatar.vrm?.humanoid?.getNormalizedBoneNode('chest');
  if (chest) {
    if (chest.quaternion.angleTo(scratchQuatIdentity) < 0.005) chest.quaternion.copy(scratchQuatIdentity);
    else chest.quaternion.slerp(scratchQuatIdentity, 0.08);
  }
  const upperChest = avatar.bones?.upperChest || avatar.vrm?.humanoid?.getNormalizedBoneNode('upperChest');
  if (upperChest) {
    if (upperChest.quaternion.angleTo(scratchQuatIdentity) < 0.005) upperChest.quaternion.copy(scratchQuatIdentity);
    else upperChest.quaternion.slerp(scratchQuatIdentity, 0.08);
  }
  if (avatar.bones?.leftShoulder) {
    avatar.bones.leftShoulder.quaternion.slerp(scratchQuatIdentity, 0.08);
  }
  if (avatar.bones?.rightShoulder) {
    avatar.bones.rightShoulder.quaternion.slerp(scratchQuatIdentity, 0.08);
  }
}