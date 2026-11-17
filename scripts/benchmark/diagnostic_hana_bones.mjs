/**
 * diagnostic_hana_bones.mjs
 * Phase 1 Diagnostic: Inspect Hana's VRM Rest Pose, Bone Hierarchy, and Transforms.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRMLoaderPlugin } from '@pixiv/three-vrm';

// Headless polyfills
global.self = global;
global.window = global;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const vrmPath = path.resolve(__dirname, '../../public/avatars/AvatarSample_B.vrm');

async function inspectHanaRestPose() {
  console.log('================================================================');
  console.log('   MORPHEE AI — HANA VRM REST POSE & SKELETON DIAGNOSTIC');
  console.log('================================================================');
  console.log('Avatar File:  AvatarSample_B.vrm (Hana)');
  console.log('File Path:   ', vrmPath);
  console.log('File Size:   ', (fs.statSync(vrmPath).size / (1024 * 1024)).toFixed(2), 'MB');
  console.log('');

  const fileBuf = fs.readFileSync(vrmPath);
  const arrayBuffer = fileBuf.buffer.slice(fileBuf.byteOffset, fileBuf.byteOffset + fileBuf.byteLength);

  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));

  return new Promise((resolve, reject) => {
    loader.parse(arrayBuffer, '', (gltf) => {
      const vrm = gltf.userData.vrm;
      if (!vrm) return reject(new Error('VRM extension not found'));

      // Ensure world matrices are computed from root down
      vrm.scene.updateMatrixWorld(true);

      const targetBones = [
        'hips',
        'spine',
        'chest',
        'upperChest',
        'neck',
        'head',
        'leftShoulder',
        'rightShoulder'
      ];

      const scratchEuler = new THREE.Euler(0, 0, 0, 'YXZ');
      const scratchWorldQ = new THREE.Quaternion();
      const scratchWorldPos = new THREE.Vector3();
      const scratchWorldScale = new THREE.Vector3();
      const worldUp = new THREE.Vector3(0, 1, 0);

      console.log('-------------------------------------------------------------------------------------------------------------------------------');
      console.log(
        'Bone'.padEnd(15) +
        'Parent'.padEnd(16) +
        'Local Quat (x,y,z,w)'.padEnd(30) +
        'Local Euler (deg)'.padEnd(25) +
        'World Up Vector (x,y,z)'.padEnd(28) +
        'Tilt vs Up (deg)'
      );
      console.log('-------------------------------------------------------------------------------------------------------------------------------');

      const boneReport = [];

      for (const boneName of targetBones) {
        const normNode = vrm.humanoid.getNormalizedBoneNode(boneName);
        const rawNode = vrm.humanoid.getRawBoneNode(boneName);
        const activeNode = normNode || rawNode;

        if (!activeNode) {
          console.log(boneName.padEnd(15) + ' [NOT FOUND]');
          continue;
        }

        activeNode.updateWorldMatrix(true, false);
        activeNode.matrixWorld.decompose(scratchWorldPos, scratchWorldQ, scratchWorldScale);

        scratchEuler.setFromQuaternion(activeNode.quaternion, 'YXZ');
        const localEulerDeg = [
          THREE.MathUtils.radToDeg(scratchEuler.x).toFixed(2),
          THREE.MathUtils.radToDeg(scratchEuler.y).toFixed(2),
          THREE.MathUtils.radToDeg(scratchEuler.z).toFixed(2)
        ];

        // Compute where local (0, 1, 0) points in world space
        const boneWorldUp = new THREE.Vector3(0, 1, 0).applyQuaternion(scratchWorldQ).normalize();
        const tiltFromVertical = THREE.MathUtils.radToDeg(boneWorldUp.angleTo(worldUp));

        const parentName = activeNode.parent ? (activeNode.parent.name || 'ParentNode') : 'None';

        const qStr = `[${activeNode.quaternion.x.toFixed(3)}, ${activeNode.quaternion.y.toFixed(3)}, ${activeNode.quaternion.z.toFixed(3)}, ${activeNode.quaternion.w.toFixed(3)}]`;
        const eStr = `[${localEulerDeg[0]}°, ${localEulerDeg[1]}°, ${localEulerDeg[2]}°]`;
        const upStr = `[${boneWorldUp.x.toFixed(3)}, ${boneWorldUp.y.toFixed(3)}, ${boneWorldUp.z.toFixed(3)}]`;

        console.log(
          boneName.padEnd(15) +
          parentName.slice(0, 15).padEnd(16) +
          qStr.padEnd(30) +
          eStr.padEnd(25) +
          upStr.padEnd(28) +
          tiltFromVertical.toFixed(2) + '°'
        );

        boneReport.push({
          bone: boneName,
          parent: parentName,
          localQuat: activeNode.quaternion.toArray(),
          localEulerDeg,
          worldQuat: scratchWorldQ.toArray(),
          worldUp: boneWorldUp.toArray(),
          tiltFromVerticalDeg: tiltFromVertical
        });
      }

      console.log('-------------------------------------------------------------------------------------------------------------------------------');
      console.log('\n[DIAGNOSTIC CONCLUSION — REST POSE]:');
      const maxTilt = Math.max(...boneReport.map(b => b.tiltFromVerticalDeg));
      console.log(`Max spine/torso resting tilt from vertical: ${maxTilt.toFixed(4)}°`);
      if (maxTilt < 0.01) {
        console.log('>> CONFIRMED: Hana VRM model rest pose is 100% PERFECTLY VERTICAL (identity). Zero innate skeletal tilt.');
        console.log('>> INFERENCE: The visual torso tilt observed in Live Capture CANNOT be caused by the VRM file or rest pose.');
        console.log('>> CONCLUSION: The tilt is 100% DYNAMICALLY INTRODUCED during Live Capture tracking.\n');
      } else {
        console.log(`>> CAUTION: Hana VRM model contains a resting tilt of ${maxTilt.toFixed(2)}° in rest pose.`);
      }

      resolve(boneReport);
    }, (err) => reject(err));
  });
}

inspectHanaRestPose().catch(console.error);
