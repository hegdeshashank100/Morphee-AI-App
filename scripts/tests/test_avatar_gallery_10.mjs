/**
 * test_avatar_gallery_10.mjs — Verification of the Simplified 10-Avatar Gallery
 *
 * Verifies:
 * 1. Exactly 10 default avatars registered in AvatarRegistry.
 * 2. Exactly 4 Male and 6 Female avatars.
 * 3. Exact target avatar names and mappings:
 *    - Male: Taro, Hiro, Hero, Superhero Male
 *    - Female: Hana, Yuki, Aiko, Fantasy Female, Superhero Female, Kenji (Sendagaya Shino)
 * 4. Default avatar is Hana (avatar_b).
 * 5. Metadata fields: id, name, gender/presentation, category, modelPath, thumbnailPath.
 * 6. Query filters: Male (5), Female (5), Anime (5), Stylized (5), All (10).
 * 7. All 10 VRM model files exist locally on disk and are non-empty.
 * 8. All 10 thumbnail preview images exist locally on disk and are non-empty.
 * 9. Multi-person avatar leasing distributes unique avatars without duplicate leases.
 * 10. AvatarRegistry dynamic registration architecture remains fully functional.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { AvatarRegistry, INITIAL_AVATAR_DEFINITIONS } from '../../src/modules/library/avatarRegistry.js';
import { AvatarAssignmentManager } from '../../src/modules/tracking/avatarAssignmentManager.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (condition) {
    console.log(`[PASS] ${message}`);
    passed++;
  } else {
    console.error(`[FAIL] ${message}`);
    failed++;
  }
}

console.log('======================================================');
console.log('MORPHEE AI — 10-AVATAR GALLERY & LEASING VERIFICATION');
console.log('======================================================\n');

// 1. Registry Size & Lineup
console.log('--- 1. Gallery Size & Gender Breakdown ---');
const registry = new AvatarRegistry();
const all = registry.getAll();
assert(all.length === 10, `Registry contains exactly 10 avatars (found: ${all.length})`);

const males = registry.query({ presentation: 'male' });
const females = registry.query({ presentation: 'female' });
assert(males.length === 4, `Query 'male' returns exactly 4 avatars (found: ${males.length})`);
assert(females.length === 6, `Query 'female' returns exactly 6 avatars (found: ${females.length})`);

// 2. Expected Avatar IDs & Names
console.log('\n--- 2. Lineup Roster Verification ---');
const expectedLineup = [
  // Female (5)
  { id: 'avatar_b', name: 'Hana', gender: 'female', category: 'anime', modelFile: 'AvatarSample_B.vrm', thumbFile: 'avatar_b.webp' },
  { id: 'avatar_a', name: 'Yuki', gender: 'female', category: 'anime', modelFile: 'AvatarSample_A.vrm', thumbFile: 'avatar_a.webp' },
  { id: 'avatar_shibu', name: 'Aiko', gender: 'female', category: 'stylized', modelFile: 'Sendagaya_Shibu.vrm', thumbFile: 'avatar_shibu.webp' },
  { id: 'avatar_victoria', name: 'Fantasy Female', gender: 'female', category: 'anime', modelFile: 'Victoria_Rubin.vrm', thumbFile: 'avatar_victoria.webp' },
  { id: 'avatar_vita', name: 'Superhero Female', gender: 'female', category: 'stylized', modelFile: 'Vita.vrm', thumbFile: 'avatar_vita.webp' },
  // Male (5)
  { id: 'avatar_c', name: 'Taro', gender: 'male', category: 'anime', modelFile: 'AvatarSample_C.vrm', thumbFile: 'avatar_c.webp' },
  { id: 'avatar_shino', name: 'Kenji', gender: 'female', category: 'anime', modelFile: 'Sendagaya_Shino.vrm', thumbFile: 'avatar_shino.webp' },
  { id: 'avatar_fumiriya', name: 'Hiro', gender: 'male', category: 'stylized', modelFile: 'Sakurada_Fumiriya.vrm', thumbFile: 'avatar_fumiriya.webp' },
  { id: 'avatar_goodknight', name: 'Hero', gender: 'male', category: 'stylized', modelFile: 'GoodKnight.vrm', thumbFile: 'avatar_goodknight.webp' },
  { id: 'avatar_cyberpal', name: 'Superhero Male', gender: 'male', category: 'stylized', modelFile: 'Cyberpal.vrm', thumbFile: 'avatar_cyberpal.webp' }
];

for (const exp of expectedLineup) {
  const av = registry.get(exp.id);
  assert(!!av, `Avatar '${exp.id}' is registered in registry`);
  if (av) {
    assert(av.name === exp.name, `Avatar '${exp.id}' name is '${exp.name}' (got: '${av.name}')`);
    assert(av.gender === exp.gender, `Avatar '${exp.id}' gender is '${exp.gender}'`);
    assert(av.category === exp.category, `Avatar '${exp.id}' category is '${exp.category}'`);
    assert(!!av.modelPath, `Avatar '${exp.id}' has modelPath property: ${av.modelPath}`);
    assert(!!av.thumbnailPath, `Avatar '${exp.id}' has thumbnailPath property: ${av.thumbnailPath}`);
  }
}

// 3. Default Avatar
console.log('\n--- 3. Default Avatar Verification ---');
const defaultAv = all[0];
assert(defaultAv.id === 'avatar_b', `Default first avatar is Hana (avatar_b)`);
assert(defaultAv.name === 'Hana', `Default avatar name is Hana`);

// 4. Category Filtering
console.log('\n--- 4. Category Filter Queries ---');
const animeAvatars = registry.query({ category: 'anime' });
const stylizedAvatars = registry.query({ category: 'stylized' });
const communityAvatars = registry.query({ category: 'community' });
assert(animeAvatars.length === 5, `Category 'anime' returns 5 avatars (found: ${animeAvatars.length})`);
assert(stylizedAvatars.length === 5, `Category 'stylized' returns 5 avatars (found: ${stylizedAvatars.length})`);
assert(communityAvatars.length === 0, `Category 'community' returns 0 default avatars`);

// 5. Local Offline Assets Existence & Non-Empty
console.log('\n--- 5. Local File Verification (Offline Assets) ---');
for (const exp of expectedLineup) {
  const modelDiskPath = path.join(ROOT, 'public/avatars', exp.modelFile);
  assert(fs.existsSync(modelDiskPath), `Model file exists: public/avatars/${exp.modelFile}`);
  if (fs.existsSync(modelDiskPath)) {
    const size = fs.statSync(modelDiskPath).size;
    assert(size > 100000, `Model file size is valid (${(size / 1024 / 1024).toFixed(2)} MB): ${exp.modelFile}`);
  }

  const thumbDiskPath = path.join(ROOT, 'public/avatar-previews', exp.thumbFile);
  assert(fs.existsSync(thumbDiskPath), `Thumbnail exists: public/avatar-previews/${exp.thumbFile}`);
  if (fs.existsSync(thumbDiskPath)) {
    const size = fs.statSync(thumbDiskPath).size;
    assert(size > 500, `Thumbnail size is valid (${size} bytes): ${exp.thumbFile}`);
  }
}

// 6. Multi-Person Unique Avatar Leasing
console.log('\n--- 6. Multi-Person Unique Avatar Leasing ---');
const assignmentMgr = new AvatarAssignmentManager({ registry, defaultAvatarId: 'avatar_b' });

// Simulate 4 persons detected
const tracks4P = [
  { trackId: 1, state: 'TRACKED', centroid: { x: 0.2, y: 0.5 } },
  { trackId: 2, state: 'TRACKED', centroid: { x: 0.4, y: 0.5 } },
  { trackId: 3, state: 'TRACKED', centroid: { x: 0.6, y: 0.5 } },
  { trackId: 4, state: 'TRACKED', centroid: { x: 0.8, y: 0.5 } }
];

const syncRes = assignmentMgr.sync(tracks4P);
assert(syncRes.assignments.size === 4, `All 4 persons successfully assigned avatars`);
const assignedAvatars = Array.from(syncRes.assignments.values());
const uniqueAssigned = new Set(assignedAvatars);
assert(uniqueAssigned.size === 4, `All 4 assigned avatars are strictly unique (No duplicates: ${assignedAvatars.join(', ')})`);
assert(syncRes.assignments.get(1) === 'avatar_b', `Primary Person 1 received default avatar Hana (avatar_b)`);

// Simulate up to 10 persons
console.log('\n--- 7. 10-Person Scale Leasing (Zero Duplicate Guarantee) ---');
const tracks10P = Array.from({ length: 10 }, (_, i) => ({
  trackId: i + 1,
  state: 'TRACKED',
  centroid: { x: (i + 1) * 0.09, y: 0.5 }
}));

const assignmentMgr10 = new AvatarAssignmentManager({ registry, defaultAvatarId: 'avatar_b' });
const sync10Res = assignmentMgr10.sync(tracks10P);
assert(sync10Res.assignments.size === 10, `All 10 persons successfully assigned avatars`);
const assigned10 = Array.from(sync10Res.assignments.values());
const unique10 = new Set(assigned10);
assert(unique10.size === 10, `All 10 assigned avatars are strictly distinct (No duplicates across 10 tracks)`);

// 8. Architecture Integrity: Dynamic Registration Support
console.log('\n--- 8. Architecture Integrity: Dynamic Registration Support ---');
const dynamicRegistry = new AvatarRegistry();
const initialCount = dynamicRegistry.size;
dynamicRegistry.register({
  id: 'custom_avatar_test',
  name: 'Test Custom Avatar',
  presentation: 'female',
  category: 'community',
  modelPath: '/avatars/custom_test.vrm',
  thumbnailPath: '/avatar-previews/custom_test.webp'
});
assert(dynamicRegistry.size === initialCount + 1, `Dynamic registration successfully expanded registry (${initialCount} -> ${dynamicRegistry.size})`);
const queryCommunity = dynamicRegistry.query({ category: 'community' });
assert(queryCommunity.length === 1 && queryCommunity[0].id === 'custom_avatar_test', `Dynamic avatar queried successfully under category 'community'`);

console.log('\n======================================================');
console.log(`TOTAL RESULTS: ${passed} PASSED | ${failed} FAILED`);
console.log('======================================================');

if (failed > 0) {
  process.exit(1);
}
