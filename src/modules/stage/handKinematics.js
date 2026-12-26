/**
 * handKinematics.js — Bipartite hand assignment, 3D wrist orientation, and finger curl solvers.
 *
 * Uses hoisted scratchPool vectors/quaternions for zero per-frame heap allocations.
 */

import * as THREE from 'three';
import {
  scratchElbow, scratchWrist,
  scratchHandWrist, scratchHandMcp, scratchHandFwd, scratchForearmDir,
  scratchPalmNormal, scratchHandSide, scratchHandIndexMcp, scratchHandPinkyMcp,
  scratchJointV0, scratchJointV1, scratchJointV2, scratchJointV3,
  scratchSeg0, scratchSeg1, scratchSeg2,
  scratchQuatB, scratchQuatC,
  scratchQuatTwist, scratchQuatTarget, scratchQuatWristRot
} from './scratchPool.js';
import {
  POSE_IDX,
  FINGER_LANDMARKS,
  FINGER_BONE_NAMES,
  scratchQuatIdentity,
  deadZone,
  poseToScratch
} from './kinematicsMath.js';

/**
 * Computes a bone parent's orientation relative to the VRM model root (`vrm.scene`),
 * deliberately excluding `vrm.scene`'s own transform (e.g. `rotateVRM0`'s 180° Y rotation).
 * Matches the model-root coordinate frame used by MediaPipe pose/arm vectors.
 */
function getParentQuatInModelSpace(bone, modelRoot, outQuat) {
  outQuat.identity();
  let node = bone ? bone.parent : null;
  while (node && node !== modelRoot) {
    outQuat.premultiply(node.quaternion);
    node = node.parent;
  }
  return outQuat;
}

/**
 * Applies bipartite hand assignment, 3D wrist orientation via palm normal,
 * and per-joint finger curls with abduction (splay) and thumb opposition.
 *
 * @param {import('./avatarInstance.js').AvatarInstance} avatar
 * @param {Array|Object} handsInput
 * @param {Array|null} poseImageLandmarks
 * @param {Array|null} poseWorldLandmarks
 * @param {number} [alpha=0.4]
 */
export function applyHandKinematics(avatar, handsInput, poseImageLandmarks, poseWorldLandmarks, alpha = 0.4) {
  if (!avatar.vrm?.humanoid || !handsInput) return;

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
    const handBone = avatar.bones?.[`${side}Hand`] || avatar.vrm.humanoid.getNormalizedBoneNode(`${side}Hand`);
    if (handBone && worldLm && poseWorldLandmarks) {
      // Use the same depth scale (-0.3) as poseToScratch() so forearm & palm vectors share one space.
      poseToScratch(worldLm[0], scratchHandWrist);
      poseToScratch(worldLm[9], scratchHandMcp);
      poseToScratch(worldLm[5], scratchHandIndexMcp);
      poseToScratch(worldLm[17], scratchHandPinkyMcp);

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
      poseToScratch(pElbow, scratchElbow);
      poseToScratch(pWrist, scratchWrist);
      scratchForearmDir.copy(scratchWrist).sub(scratchElbow).normalize();

      if (scratchForearmDir.lengthSq() > 0 && scratchHandFwd.lengthSq() > 0) {
        scratchQuatTwist.setFromUnitVectors(scratchForearmDir, scratchHandFwd);
        const twistAngle = 2 * Math.acos(Math.abs(THREE.MathUtils.clamp(scratchQuatTwist.w, -1, 1)));
        const maxWrist = THREE.MathUtils.degToRad(85);

        if (twistAngle > maxWrist) {
          scratchQuatTarget.copy(scratchQuatIdentity).slerp(scratchQuatTwist, maxWrist / twistAngle);
        } else {
          scratchQuatTarget.copy(scratchQuatTwist);
        }

        // Add supination / pronation twist around forearm axis
        if (scratchPalmNormal.lengthSq() > 0) {
          const rollAngle = THREE.MathUtils.clamp(scratchPalmNormal.x * 0.45, -0.65, 0.65);
          scratchQuatWristRot.setFromAxisAngle(scratchForearmDir, rollAngle);
          scratchQuatTarget.premultiply(scratchQuatWristRot);
        }

        // Convert model-root delta quaternion into handBone's local space:
        // Q_local = qParent^-1 * Q_delta_model * qParent
        // where qParent excludes vrm.scene's rotateVRM0 transform.
        const modelRoot = avatar.vrm?.scene || null;
        getParentQuatInModelSpace(handBone, modelRoot, scratchQuatB);
        scratchQuatC.copy(scratchQuatB).invert();
        scratchQuatTarget.premultiply(scratchQuatC).multiply(scratchQuatB);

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
        const bone = avatar.bones?.fingers?.[boneKey] || avatar.vrm.humanoid.getNormalizedBoneNode(boneKey);
        if (!bone) continue;

        const key = `${side}_${finger}_${j}`;
        const prev = avatar._fingerCurlState[key] ?? 0;
        const diff = Math.abs(jointCurls[j] - prev);
        const a = diff < 0.05 ? alpha * 0.15 : alpha * 0.55;

        const curl = prev + (jointCurls[j] - prev) * a;
        avatar._fingerCurlState[key] = curl;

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
 * Smoothly relaxes finger curls and wrist rotations toward neutral resting pose when hands are absent or stale.
 * @param {import('./avatarInstance.js').AvatarInstance} avatar
 * @param {number} [alpha=0.15]
 */
export function relaxHandKinematics(avatar, alpha = 0.15) {
  if (!avatar.bones || !avatar.bones.fingers) return;
  const maxRot = THREE.MathUtils.degToRad(75);

  for (const key in avatar._fingerCurlState) {
    const prev = avatar._fingerCurlState[key];
    if (prev > 0.001) {
      const curl = prev * (1 - alpha);
      avatar._fingerCurlState[key] = curl < 0.001 ? 0 : curl;
      const [side, finger, jStr] = key.split('_');
      const j = parseInt(jStr, 10);
      const bones = FINGER_BONE_NAMES[finger];
      if (bones && bones[j]) {
        const boneKey = `${side}${bones[j]}`;
        const bone = avatar.bones.fingers[boneKey] || avatar.vrm?.humanoid?.getNormalizedBoneNode(boneKey);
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
    const handBone = avatar.bones?.[`${side}Hand`] || avatar.vrm?.humanoid?.getNormalizedBoneNode(`${side}Hand`);
    if (handBone && handBone.quaternion) {
      handBone.quaternion.slerp(scratchQuatIdentity, alpha * 0.5);
    }
  }
}
