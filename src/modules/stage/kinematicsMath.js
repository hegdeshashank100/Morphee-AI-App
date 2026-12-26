/**
 * kinematicsMath.js — Shared constants and zero-allocation helpers for VRM body & hand kinematics.
 */

import * as THREE from 'three';

export const scratchQuatIdentity = new THREE.Quaternion();

// ── Pose Landmark Indices (MediaPipe Pose) ──
export const POSE_IDX = {
  leftShoulder: 11, rightShoulder: 12,
  leftElbow: 13, rightElbow: 14,
  leftWrist: 15, rightWrist: 16,
  leftHip: 23, rightHip: 24
};

// ── VRM Normalized T-Pose Rest Directions ──
export const ARM_REST_DIR = {
  leftUpperArm: new THREE.Vector3(1, 0, 0),
  rightUpperArm: new THREE.Vector3(-1, 0, 0)
};

// ── Finger Landmark Indices & Bone Names ──
export const FINGER_LANDMARKS = {
  thumb: [1, 2, 3, 4],
  index: [5, 6, 7, 8],
  middle: [9, 10, 11, 12],
  ring: [13, 14, 15, 16],
  little: [17, 18, 19, 20]
};

export const FINGER_BONE_NAMES = {
  thumb: ['ThumbMetacarpal', 'ThumbProximal', 'ThumbDistal'],
  index: ['IndexProximal', 'IndexIntermediate', 'IndexDistal'],
  middle: ['MiddleProximal', 'MiddleIntermediate', 'MiddleDistal'],
  ring: ['RingProximal', 'RingIntermediate', 'RingDistal'],
  little: ['LittleProximal', 'LittleIntermediate', 'LittleDistal']
};

export function dampBoneQuat(bone, targetQ, baseAlpha) {
  const angle = bone.quaternion.angleTo(targetQ);
  if (angle < 0.005) {
    bone.quaternion.copy(targetQ);
    return;
  }
  const a = angle < 0.05 ? baseAlpha * 0.5 : baseAlpha;
  bone.quaternion.slerp(targetQ, a);
}

export function deadZone(x) {
  return x < 0.12 ? 0 : x;
}

/** Convert a MediaPipe Pose WORLD landmark to Three.js space into a destination vector (zero allocation) */
export function poseToScratch(lm, outVec) {
  outVec.set(lm.x, lm.y, -lm.z * 0.3);
  return outVec;
}
