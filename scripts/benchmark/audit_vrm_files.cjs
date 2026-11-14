/**
 * audit_vrm_files.cjs — Inspects VRM specification, version, humanoid bones, and expressions
 * across all 10 curated avatars directly from their GLB chunks.
 */
const fs = require('fs');
const path = require('path');

const AVATAR_DIR = path.join(__dirname, '..', '..', 'public', 'avatars');

const AVATARS = [
  'AvatarSample_B.vrm',
  'AvatarSample_A.vrm',
  'Sendagaya_Shibu.vrm',
  'Victoria_Rubin.vrm',
  'Vita.vrm',
  'AvatarSample_C.vrm',
  'Sendagaya_Shino.vrm',
  'Sakurada_Fumiriya.vrm',
  'GoodKnight.vrm',
  'Cyberpal.vrm'
];

function readGlbJson(filePath) {
  const fd = fs.openSync(filePath, 'r');
  const headerBuf = Buffer.alloc(12);
  fs.readSync(fd, headerBuf, 0, 12, 0);
  const magic = headerBuf.readUInt32LE(0);
  if (magic !== 0x46546C67) {
    fs.closeSync(fd);
    throw new Error('Not a GLB file: ' + filePath);
  }
  const chunkHeader = Buffer.alloc(8);
  fs.readSync(fd, chunkHeader, 0, 8, 12);
  const chunkLength = chunkHeader.readUInt32LE(0);
  const chunkType = chunkHeader.readUInt32LE(4);
  if (chunkType !== 0x4E4F534A) {
    fs.closeSync(fd);
    throw new Error('First chunk is not JSON');
  }
  const jsonBuf = Buffer.alloc(chunkLength);
  fs.readSync(fd, jsonBuf, 0, chunkLength, 20);
  fs.closeSync(fd);
  return JSON.parse(jsonBuf.toString('utf8'));
}

function audit() {
  console.log('=== VRM 10-AVATAR METADATA & SKELETON AUDIT ===\n');
  const results = {};

  for (const file of AVATARS) {
    const fullPath = path.join(AVATAR_DIR, file);
    if (!fs.existsSync(fullPath)) {
      console.error(`File missing: ${file}`);
      continue;
    }
    const gltf = readGlbJson(fullPath);
    const vrm0 = gltf.extensions?.VRM;
    const vrm1 = gltf.extensions?.VRMC_vrm;
    const version = vrm1 ? '1.0' : (vrm0 ? (vrm0.specVersion || '0.0') : 'unknown');

    let humanoidBones = [];
    let expressions = [];
    let hasEyeBones = false;
    let hasJawBone = false;
    let hasFingers = false;

    if (vrm0) {
      const hb = vrm0.humanoid?.humanBones || [];
      humanoidBones = hb.map(b => b.bone);
      hasEyeBones = humanoidBones.includes('leftEye') || humanoidBones.includes('rightEye');
      hasJawBone = humanoidBones.includes('jaw');
      hasFingers = humanoidBones.some(b => b.includes('Thumb') || b.includes('Index'));
      const blendShapeGroups = vrm0.blendShapeMaster?.blendShapeGroups || [];
      expressions = blendShapeGroups.map(g => g.name || g.presetName);
    } else if (vrm1) {
      const hb = vrm1.humanoid?.humanBones || {};
      humanoidBones = Object.keys(hb);
      hasEyeBones = humanoidBones.includes('leftEye') || humanoidBones.includes('rightEye');
      hasJawBone = humanoidBones.includes('jaw');
      hasFingers = humanoidBones.some(b => b.includes('Thumb') || b.includes('Index'));
      const exprPreset = vrm1.expressions?.preset || {};
      const exprCustom = vrm1.expressions?.custom || {};
      expressions = [...Object.keys(exprPreset), ...Object.keys(exprCustom)];
    }

    results[file] = {
      version,
      hasEyeBones,
      hasJawBone,
      hasFingers,
      boneCount: humanoidBones.length,
      expressionCount: expressions.length,
      expressions: expressions.slice(0, 15),
      allExpressions: expressions
    };

    console.log(`[${file}]`);
    console.log(`  VRM Version:    ${version}`);
    console.log(`  Humanoid Bones: ${humanoidBones.length} bones (EyeBones: ${hasEyeBones}, Jaw: ${hasJawBone}, Fingers: ${hasFingers})`);
    console.log(`  Expressions:    ${expressions.length} presets/shapes`);
    console.log(`  Sample Exprs:   ${expressions.slice(0, 8).join(', ')}`);
    console.log('');
  }

  return results;
}

audit();

