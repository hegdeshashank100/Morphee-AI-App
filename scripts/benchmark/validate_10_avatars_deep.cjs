/**
 * validate_10_avatars_deep.cjs — Comprehensive Deep Validation of the 10 Curated VRM Avatars
 *
 * Evaluates for each avatar:
 * 1. Humanoid skeleton completeness (head, neck, spine, chest, shoulders, arms, hands, fingers, eyes).
 * 2. Eye bones presence vs fallback handling.
 * 3. VRM expression presets and custom blendshape bindings.
 * 4. Alias mapping for VRM 1.0 <-> VRM 0.0 canonical names.
 * 5. Parse and initialization latency (ms).
 * 6. File size and VRAM/geometry metrics (mesh count, node count).
 * 7. Pass/fail status across all 10 models.
 */

const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');

const AVATAR_DIR = path.join(__dirname, '..', '..', 'public', 'avatars');

const AVATAR_SPECS = [
  { id: 'avatar_b', name: 'Hana', file: 'AvatarSample_B.vrm', gender: 'female', category: 'anime', default: true },
  { id: 'avatar_a', name: 'Yuki', file: 'AvatarSample_A.vrm', gender: 'female', category: 'anime' },
  { id: 'avatar_shibu', name: 'Aiko', file: 'Sendagaya_Shibu.vrm', gender: 'female', category: 'stylized' },
  { id: 'avatar_victoria', name: 'Fantasy Female', file: 'Victoria_Rubin.vrm', gender: 'female', category: 'anime' },
  { id: 'avatar_vita', name: 'Superhero Female', file: 'Vita.vrm', gender: 'female', category: 'stylized' },
  { id: 'avatar_c', name: 'Taro', file: 'AvatarSample_C.vrm', gender: 'male', category: 'anime' },
  { id: 'avatar_shino', name: 'Kenji', file: 'Sendagaya_Shino.vrm', gender: 'male', category: 'anime' },
  { id: 'avatar_fumiriya', name: 'Hiro', file: 'Sakurada_Fumiriya.vrm', gender: 'male', category: 'stylized' },
  { id: 'avatar_goodknight', name: 'Hero', file: 'GoodKnight.vrm', gender: 'male', category: 'stylized' },
  { id: 'avatar_cyberpal', name: 'Superhero Male', file: 'Cyberpal.vrm', gender: 'male', category: 'stylized' }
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

const REQUIRED_BONES = [
  'hips', 'spine', 'chest', 'neck', 'head',
  'leftUpperArm', 'leftLowerArm', 'leftHand',
  'rightUpperArm', 'rightLowerArm', 'rightHand'
];

const FINGER_ROOTS = [
  'leftThumbProximal', 'leftIndexProximal', 'leftMiddleProximal', 'leftRingProximal', 'leftLittleProximal',
  'rightThumbProximal', 'rightIndexProximal', 'rightMiddleProximal', 'rightRingProximal', 'rightLittleProximal'
];

const CANONICAL_EXPRESSIONS = [
  'happy', 'sad', 'angry', 'surprised',
  'aa', 'ih', 'ou', 'ee', 'oh',
  'blink', 'blinkLeft', 'blinkRight',
  'lookUp', 'lookDown', 'lookLeft', 'lookRight'
];

const ALIAS_MAP = {
  happy: ['happy', 'joy', 'Happy', 'Joy'],
  sad: ['sad', 'sorrow', 'Sad', 'Sorrow'],
  angry: ['angry', 'Angry'],
  surprised: ['surprised', 'Surprised', 'fun', 'Fun'],
  aa: ['aa', 'a', 'Aa', 'A'],
  ih: ['ih', 'i', 'Ih', 'I'],
  ou: ['ou', 'u', 'Ou', 'U'],
  ee: ['ee', 'e', 'Ee', 'E'],
  oh: ['oh', 'o', 'Oh', 'O'],
  blink: ['blink', 'Blink'],
  blinkLeft: ['blinkLeft', 'blink_l', 'Blink_L', 'blink_left'],
  blinkRight: ['blinkRight', 'blink_r', 'Blink_R', 'blink_right'],
  lookUp: ['lookUp', 'lookup', 'LookUp'],
  lookDown: ['lookDown', 'lookdown', 'LookDown'],
  lookLeft: ['lookLeft', 'lookleft', 'LookLeft'],
  lookRight: ['lookRight', 'lookright', 'LookRight']
};

console.log('================================================================');
console.log('MORPHEE AI — 10 CURATED VRM AVATARS DEEP ARCHITECTURAL AUDIT');
console.log('================================================================\n');

const auditResults = [];

for (const spec of AVATAR_SPECS) {
  const fullPath = path.join(AVATAR_DIR, spec.file);
  const t0 = performance.now();
  const fileExists = fs.existsSync(fullPath);
  if (!fileExists) {
    console.error(`[FAIL] ${spec.name} (${spec.file}) NOT FOUND on disk!`);
    auditResults.push({ ...spec, pass: false, error: 'File not found' });
    continue;
  }

  const stat = fs.statSync(fullPath);
  const sizeMb = parseFloat((stat.size / (1024 * 1024)).toFixed(2));

  let gltf;
  try {
    gltf = readGlbJson(fullPath);
  } catch (err) {
    console.error(`[FAIL] ${spec.name} parse error: ${err.message}`);
    auditResults.push({ ...spec, pass: false, error: err.message });
    continue;
  }
  const parseTimeMs = parseFloat((performance.now() - t0).toFixed(2));

  const vrm0 = gltf.extensions?.VRM;
  const vrm1 = gltf.extensions?.VRMC_vrm;
  const specVersion = vrm1 ? '1.0' : (vrm0 ? (vrm0.specVersion || '0.0') : 'unknown');

  // Humanoid bones
  const humanoidBones = vrm0?.humanoid?.humanBones || [];
  const boneMap = {};
  for (const b of humanoidBones) {
    boneMap[b.bone] = b.node;
  }

  // Check required core bones
  const missingCore = REQUIRED_BONES.filter(b => boneMap[b] === undefined);
  const hasEyeBones = boneMap.leftEye !== undefined && boneMap.rightEye !== undefined;
  const hasUpperChest = boneMap.upperChest !== undefined;
  const hasJaw = boneMap.jaw !== undefined;
  const hasShoulders = boneMap.leftShoulder !== undefined && boneMap.rightShoulder !== undefined;
  const hasFingers = FINGER_ROOTS.every(b => boneMap[b] !== undefined);

  // Expression blendshape groups
  const blendshapeGroups = vrm0?.blendShapeMaster?.blendShapeGroups || [];
  const exprNames = blendshapeGroups.map(g => g.name || g.presetName);
  const exprPresetNames = blendshapeGroups.map(g => g.presetName || g.name);
  const allAvailableExprs = new Set([...exprNames, ...exprPresetNames]);

  // Check alias resolution for all canonical expressions
  const aliasCoverage = {};
  let resolvedCount = 0;
  for (const canon of CANONICAL_EXPRESSIONS) {
    const candidates = ALIAS_MAP[canon] || [canon];
    const match = candidates.find(c => allAvailableExprs.has(c));
    aliasCoverage[canon] = match || 'UNMAPPED';
    if (match) resolvedCount++;
  }

  // Geometry complexity metrics
  const meshCount = gltf.meshes?.length || 0;
  const nodeCount = gltf.nodes?.length || 0;
  const materialCount = gltf.materials?.length || 0;

  const isCompatible = missingCore.length === 0;

  const result = {
    id: spec.id,
    name: spec.name,
    file: spec.file,
    gender: spec.gender,
    category: spec.category,
    sizeMb,
    parseTimeMs,
    specVersion,
    totalBonesMapped: humanoidBones.length,
    missingCoreBones: missingCore,
    hasPhysicalEyeBones: hasEyeBones,
    hasUpperChest,
    hasShoulders,
    hasJaw,
    hasFingers,
    totalBlendshapePresets: blendshapeGroups.length,
    canonicalExpressionsSupported: `${resolvedCount} / ${CANONICAL_EXPRESSIONS.length}`,
    aliasCoverage,
    meshCount,
    nodeCount,
    materialCount,
    eyeBoneHandling: hasEyeBones ? 'PHYSICAL_ROTATION' : 'EXPRESSION_PRESET_FALLBACK',
    pass: isCompatible
  };

  auditResults.push(result);

  console.log(`[${result.pass ? 'PASS' : 'FAIL'}] ${spec.name} (${spec.file}):`);
  console.log(`  Size: ${sizeMb} MB | Parse: ${parseTimeMs} ms | VRM Version: ${specVersion}`);
  console.log(`  Bones: ${humanoidBones.length} mapped | Eyes: ${hasEyeBones} | Shoulders: ${hasShoulders} | UpperChest: ${hasUpperChest}`);
  console.log(`  Blendshapes: ${blendshapeGroups.length} presets | Aliases: ${resolvedCount}/${CANONICAL_EXPRESSIONS.length} canonical resolved`);
  console.log(`  Eye Strategy: ${result.eyeBoneHandling}`);
  console.log(`  Meshes: ${meshCount} | Nodes: ${nodeCount} | Materials: ${materialCount}\n`);
}

const allPassed = auditResults.every(r => r.pass);
console.log('================================================================');
console.log(`10-AVATAR AUDIT COMPLETE: ${auditResults.filter(r => r.pass).length} / 10 COMPATIBLE (${allPassed ? 'ALL PASSED' : 'FAILURES DETECTED'})`);
console.log('================================================================\n');

const outPath = path.resolve(__dirname, '../../reports/phase3/avatar_10_deep_audit_results.json');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(auditResults, null, 2), 'utf8');
console.log(`Audit metrics saved to: ${outPath}`);

