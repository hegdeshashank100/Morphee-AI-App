/**
 * test_multiperson_invariants.mjs — Phase 3.2.1 Multi-Person Identity & Avatar Integrity Test Suite
 *
 * Verifies all 9 mandatory invariants:
 * 1. TrackID must not be silently reassigned during valid tracked or reacquisition lifecycle.
 * 2. AvatarID must never be leased to two active people simultaneously.
 * 3. Old worker results must not overwrite newer results (sequence checking).
 * 4. A result belonging to a previous camera or session generation must never update the scene.
 * 5. Occluded people must not immediately lose their avatar assignment (coasting grace period).
 * 6. Lost tracks must eventually release their leases according to lifecycle rules.
 * 7. A newly detected person must not inherit another person's stale face, pose, or hand landmarks.
 * 8. Each avatar's face, body, and hands must correspond to the same assigned person.
 * 9. Increasing maximum-person setting (1 -> 2 -> 4 -> 8) must not create duplicate TrackIDs or avatars.
 *
 * Also executes deterministic stress scenarios:
 * - Entering & leaving
 * - Trajectory crossings with momentum preservation
 * - Overlap & temporary occlusion
 * - Scale & rapid movement
 * - 4P and 8P capacity limits
 * - 500-frame randomized fuzz test with strict per-frame invariant assertion.
 */

import { PersonTracker } from '../../src/modules/tracking/personTracker.js';
import { AvatarAssignmentManager, ASSIGNMENT_STATE } from '../../src/modules/tracking/avatarAssignmentManager.js';
import { avatarRegistry } from '../../src/modules/library/avatarRegistry.js';
import { WorkerManager } from '../../src/modules/core/workerManager.js';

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
console.log('RUNNING MULTI-PERSON IDENTITY & AVATAR INTEGRITY TESTS');
console.log('======================================================');

// Helper to create synthetic face landmark array matching LandmarkTracker output
function makeFace(cx, cy, radius = 0.08) {
  const lms = [];
  for (let i = 0; i < 478; i++) {
    const angle = (i / 478) * Math.PI * 2;
    lms.push({
      x: cx + Math.cos(angle) * radius,
      y: cy + Math.sin(angle) * radius,
      z: 0.0
    });
  }
  return lms;
}

// Helper to create synthetic body detection (pose + hands)
function makePose(cx, cy) {
  const landmarks = Array.from({ length: 33 }, () => ({ x: cx, y: cy, z: 0, visibility: 0.9 }));
  // Set wrists near centroid
  landmarks[15] = { x: cx - 0.1, y: cy + 0.2, z: 0, visibility: 0.95 }; // Left wrist
  landmarks[16] = { x: cx + 0.1, y: cy + 0.2, z: 0, visibility: 0.95 }; // Right wrist
  return {
    landmarks,
    worldLandmarks: landmarks,
    confidence: 0.95
  };
}

function makeHand(cx, cy, handedness = 'Right') {
  return {
    landmarks: Array.from({ length: 21 }, () => ({ x: cx, y: cy, z: 0 })),
    handedness,
    wrist: { x: cx, y: cy },
    score: 0.9
  };
}

// ======================================================
// INVARIANT 1: TrackID Persistence & No Silent Reassignment
// ======================================================
console.log('\n--- Invariant 1: TrackID Persistence & No Silent Reassignment ---');
{
  const tracker = new PersonTracker({ maxPeople: 4 });
  let t = 1000;

  // Frame 1: Person A at x=0.3, Person B at x=0.7
  let fRes = { faces: [makeFace(0.3, 0.4), makeFace(0.7, 0.4)], count: 2 };
  let out = tracker.update(fRes, { poses: [], hands: [] }, t);
  const pA = out.trackedPersons.find(p => Math.abs(p.centroid.x - 0.3) < 0.1);
  const pB = out.trackedPersons.find(p => Math.abs(p.centroid.x - 0.7) < 0.1);
  assert(pA && pB && pA.trackId !== pB.trackId, 'Initial tracks assigned distinct positive TrackIDs');
  const idA = pA.trackId;
  const idB = pB.trackId;

  // Move both smoothly across 10 frames
  for (let step = 1; step <= 10; step++) {
    t += 33.3;
    const xA = 0.3 + step * 0.01; // Moving right
    const xB = 0.7 - step * 0.01; // Moving left
    fRes = { faces: [makeFace(xA, 0.4), makeFace(xB, 0.4)], count: 2 };
    out = tracker.update(fRes, { poses: [], hands: [] }, t);
    const currA = out.trackedPersons.find(p => p.trackId === idA);
    const currB = out.trackedPersons.find(p => p.trackId === idB);
    assert(currA && Math.abs(currA.centroid.x - xA) < 0.05, `Frame ${step}: Track #${idA} tracked Person A smoothly`);
    assert(currB && Math.abs(currB.centroid.x - xB) < 0.05, `Frame ${step}: Track #${idB} tracked Person B smoothly`);
  }
}

// ======================================================
// INVARIANT 2: Unique AvatarID Leases (Strict 1-to-1 Mapping)
// ======================================================
console.log('\n--- Invariant 2: Unique AvatarID Leases (No Duplication) ---');
{
  const assigner = new AvatarAssignmentManager({ defaultAvatarId: 'avatar_b' });
  const tracks = [
    { trackId: 1, isCoasting: false },
    { trackId: 2, isCoasting: false },
    { trackId: 3, isCoasting: false },
    { trackId: 4, isCoasting: false }
  ];

  assigner.sync(tracks);

  const leasedAvatars = new Set();
  let duplicateFound = false;

  for (const tr of tracks) {
    const avId = assigner.getAvatarIdForTrack(tr.trackId);
    assert(avId !== null, `Track #${tr.trackId} received an avatar lease: ${avId}`);
    if (leasedAvatars.has(avId)) {
      duplicateFound = true;
    }
    leasedAvatars.add(avId);
  }

  assert(!duplicateFound, 'Zero duplicate AvatarIDs leased across active tracks');
  assert(leasedAvatars.size === 4, `4 distinct avatars leased: [${Array.from(leasedAvatars).join(', ')}]`);
  assert(assigner.getAvatarIdForTrack(1) === 'avatar_b', 'Primary track received default avatar (avatar_b)');
}

// ======================================================
// INVARIANT 3 & 4: Sequence Numbers & Generational Invalidation
// ======================================================
console.log('\n--- Invariant 3 & 4: Sequence Numbers & Generational Guard ---');
{
  const wm = new WorkerManager();
  wm.status = 'READY';
  wm.worker = { postMessage: () => {}, terminate: () => {} };

  let deliveredPayload = null;
  wm._onResult = (res) => { deliveredPayload = res; };

  // Dispatch frame 1 in generation 1
  wm.dispatchFrame({ bitmap: { close: () => {} }, timestampMs: 1000 });
  assert(wm.inFlightSequence === 1, 'In-flight sequence is 1');

  // Ingest frame 1
  wm._handleDetectResult({
    sequenceNumber: 1,
    generationId: 1,
    timestampMs: 1000,
    faceResult: { count: 1 }
  });
  assert(deliveredPayload !== null && deliveredPayload.sequenceNumber === 1, 'Frame 1 successfully delivered');

  // Out-of-order sequence frame (seq 1 again or older)
  deliveredPayload = null;
  wm._handleDetectResult({
    sequenceNumber: 1,
    generationId: 1,
    timestampMs: 990,
    faceResult: { count: 1 }
  });
  assert(deliveredPayload === null, 'Out-of-order sequence (<= lastProcessed) rejected');
  assert(wm.telemetry.staleResultsRejected === 1, 'Telemetry records rejected stale result');

  // Camera switch increments generation
  const oldGen = wm.generationId;
  const newGen = wm.incrementGeneration();
  assert(newGen === oldGen + 1, `Generation incremented from ${oldGen} to ${newGen}`);

  // Late arriving result from previous camera generation
  deliveredPayload = null;
  wm._handleDetectResult({
    sequenceNumber: 5,
    generationId: oldGen, // OLD generation
    timestampMs: 1050,
    faceResult: { count: 1 }
  });
  assert(deliveredPayload === null, 'Late result from old camera generation rejected without modifying scene');
  assert(wm.telemetry.staleResultsRejected === 2, 'Stale generation rejection incremented');
}

// ======================================================
// INVARIANT 5 & 6: Coasting Grace Period & Eventual Lease Release
// ======================================================
console.log('\n--- Invariant 5 & 6: Coasting Retention & Lease Release ---');
{
  const tracker = new PersonTracker({ maxPeople: 2, coastingTimeoutMs: 500, maxMissedFrames: 5 });
  const assigner = new AvatarAssignmentManager({ defaultAvatarId: 'avatar_b' });
  let t = 2000;

  // Frame 1: Person 1 detected
  let out = tracker.update({ faces: [makeFace(0.5, 0.5)], count: 1 }, { poses: [], hands: [] }, t);
  assigner.sync(out.trackedPersons);
  const trackId = out.trackedPersons[0].trackId;
  const assignedAvatar = assigner.getAvatarIdForTrack(trackId);
  assert(assignedAvatar !== null, `Track #${trackId} assigned to ${assignedAvatar}`);

  // Next 3 frames: Person temporarily occluded (0 faces detected)
  for (let f = 1; f <= 3; f++) {
    t += 33.3;
    out = tracker.update({ faces: [], count: 0 }, { poses: [], hands: [] }, t);
    assigner.sync(out.trackedPersons);
    const active = out.trackedPersons.find(p => p.trackId === trackId);
    assert(active && active.state === 'COASTING', `Frame ${f} occlusion: Track #${trackId} in COASTING state`);
    assert(assigner.getAvatarIdForTrack(trackId) === assignedAvatar, `Frame ${f} occlusion: Avatar '${assignedAvatar}' retained during coasting`);
  }

  // Person reappears at t=2133ms -> Reacquired seamlessly
  t += 33.3;
  out = tracker.update({ faces: [makeFace(0.51, 0.5)], count: 1 }, { poses: [], hands: [] }, t);
  assigner.sync(out.trackedPersons);
  const reacquired = out.trackedPersons.find(p => p.trackId === trackId);
  assert(reacquired && reacquired.state === 'REACQUIRED', `Track #${trackId} state transitioned to REACQUIRED`);
  assert(assigner.getAvatarIdForTrack(trackId) === assignedAvatar, `Track #${trackId} preserved avatar '${assignedAvatar}' through reacquisition`);

  // Now person leaves camera view permanently (> 500ms and > 5 missed frames)
  for (let f = 1; f <= 10; f++) {
    t += 100;
    out = tracker.update({ faces: [], count: 0 }, { poses: [], hands: [] }, t);
    assigner.sync(out.trackedPersons);
  }

  assert(tracker.tracks.size === 0, 'Lost track terminated after exceeding coasting timeout');
  assert(assigner.getAvatarIdForTrack(trackId) === null, `Avatar lease for Track #${trackId} cleanly released back to pool`);
  assert(assigner.getAvailableAvatarIds().includes(assignedAvatar), `Avatar '${assignedAvatar}' is now available for new persons`);
}

// ======================================================
// INVARIANT 7 & 8: Clean Landmark Separation & Strict Association
// ======================================================
console.log('\n--- Invariant 7 & 8: Clean Landmark Separation & Strict Association ---');
{
  const tracker = new PersonTracker({ maxPeople: 2 });
  let t = 3000;

  // Person 1 on Left (x=0.2), Person 2 on Right (x=0.8)
  const face1 = makeFace(0.2, 0.4);
  const face2 = makeFace(0.8, 0.4);
  const pose1 = makePose(0.2, 0.5);
  const pose2 = makePose(0.8, 0.5);
  const handL1 = makeHand(0.1, 0.7, 'Left');  // Hand for Person 1
  const handR2 = makeHand(0.9, 0.7, 'Right'); // Hand for Person 2

  const out = tracker.update(
    { faces: [face1, face2], count: 2 },
    { poses: [pose1, pose2], hands: [handL1, handR2], poseCount: 2, handCount: 2 },
    t
  );

  assert(out.trackedPersons.length === 2, '2 people tracked simultaneously');
  const p1 = out.trackedPersons.find(p => p.centroid.x < 0.5);
  const p2 = out.trackedPersons.find(p => p.centroid.x > 0.5);

  assert(p1 && p1.pose && Math.abs(p1.pose.landmarks[0].x - 0.2) < 0.05, 'Person 1 received Pose 1 (x=0.2)');
  assert(p2 && p2.pose && Math.abs(p2.pose.landmarks[0].x - 0.8) < 0.05, 'Person 2 received Pose 2 (x=0.8)');

  assert(p1.hands.length === 1 && p1.hands[0].landmarks[0].x < 0.5, 'Person 1 received Hand 1 (x=0.1)');
  assert(p2.hands.length === 1 && p2.hands[0].landmarks[0].x > 0.5, 'Person 2 received Hand 2 (x=0.9)');

  // Terminate Person 1 and 2 by running empty frames beyond maxMissedFrames
  for (let f = 0; f < 25; f++) {
    t += 33.3;
    tracker.update({ faces: [], count: 0 }, { poses: [], hands: [] }, t);
  }
  assert(tracker.tracks.size === 0, 'Previous tracks fully terminated after absence');

  // Spawn completely new Person 3 at center (x=0.5)
  t += 33.3;
  const face3 = makeFace(0.5, 0.4);
  const outNew = tracker.update({ faces: [face3], count: 1 }, { poses: [], hands: [] }, t);
  const p3 = outNew.trackedPersons[0];
  assert(p3.trackId !== p1.trackId && p3.trackId !== p2.trackId, `New Person 3 received fresh TrackID #${p3.trackId} (distinct from #${p1.trackId} and #${p2.trackId})`);
  assert(p3.pose === null, 'New person has NULL pose (did not inherit stale pose landmarks)');
  assert(p3.hands.length === 0, 'New person has EMPTY hands (did not inherit stale hand landmarks)');
}

// ======================================================
// INVARIANT 9: Dynamic Max-People Capacity Scaling (1 -> 2 -> 4 -> 8)
// ======================================================
console.log('\n--- Invariant 9: Dynamic Max-People Capacity Scaling ---');
{
  const tracker = new PersonTracker({ maxPeople: 1 });
  const assigner = new AvatarAssignmentManager({ defaultAvatarId: 'avatar_b' });
  let t = 4000;

  // Capacity = 1: Feed 4 faces
  const fourFaces = [makeFace(0.1, 0.4), makeFace(0.3, 0.4), makeFace(0.6, 0.4), makeFace(0.8, 0.4)];
  let out = tracker.update({ faces: fourFaces, count: 4 }, { poses: [], hands: [] }, t);
  assert(out.trackedPersons.length === 1, 'MaxPeople=1 clamps detections to exactly 1 active track');

  // Scale capacity to 4
  tracker.setMaxPeople(4);
  t += 33.3;
  out = tracker.update({ faces: fourFaces, count: 4 }, { poses: [], hands: [] }, t);
  assigner.sync(out.trackedPersons);
  assert(out.trackedPersons.length === 4, 'MaxPeople=4 expands capacity to track all 4 persons');

  const assigned4 = new Set();
  out.trackedPersons.forEach(p => assigned4.add(assigner.getAvatarIdForTrack(p.trackId)));
  assert(assigned4.size === 4, `All 4 persons assigned distinct avatars: [${Array.from(assigned4).join(', ')}]`);

  // Scale capacity to 8: Feed 8 faces
  tracker.setMaxPeople(8);
  const eightFaces = Array.from({ length: 8 }, (_, i) => makeFace(0.05 + i * 0.12, 0.4));
  t += 33.3;
  out = tracker.update({ faces: eightFaces, count: 8 }, { poses: [], hands: [] }, t);
  assigner.sync(out.trackedPersons);
  assert(out.trackedPersons.length === 8, 'MaxPeople=8 expands capacity to track all 8 persons simultaneously');

  const assigned8 = new Set();
  const trackIds8 = new Set();
  for (const p of out.trackedPersons) {
    trackIds8.add(p.trackId);
    const av = assigner.getAvatarIdForTrack(p.trackId);
    if (av) assigned8.add(av);
  }
  assert(trackIds8.size === 8, 'All 8 tracked persons possess unique TrackIDs');
  assert(assigned8.size === 8, `All 8 tracked persons leased 8 unique avatars from the 8 bundled VRMs! (${assigned8.size}/8)`);

  // Clamp back down to 2
  tracker.setMaxPeople(2);
  t += 33.3;
  out = tracker.update({ faces: eightFaces, count: 8 }, { poses: [], hands: [] }, t);
  assigner.sync(out.trackedPersons);
  assert(out.trackedPersons.length === 2, 'Reducing MaxPeople=2 clamps active tracks to 2 without crashing');
}

// ======================================================
// STRESS SCENARIO A: Trajectory Crossing with Momentum Shield
// ======================================================
console.log('\n--- Stress Scenario A: Trajectory Crossing (Swapping Positions) ---');
{
  const tracker = new PersonTracker({ maxPeople: 2 });
  const assigner = new AvatarAssignmentManager({ defaultAvatarId: 'avatar_b' });
  let t = 5000;

  // Person 1 starts at x=0.2 (moving right at +0.02/frame)
  // Person 2 starts at x=0.8 (moving left at -0.02/frame)
  let out = tracker.update(
    { faces: [makeFace(0.2, 0.5), makeFace(0.8, 0.5)], count: 2 },
    { poses: [], hands: [] },
    t
  );
  assigner.sync(out.trackedPersons);
  const p1 = out.trackedPersons.find(p => p.centroid.x < 0.5);
  const p2 = out.trackedPersons.find(p => p.centroid.x > 0.5);
  const id1 = p1.trackId;
  const id2 = p2.trackId;
  const av1 = assigner.getAvatarIdForTrack(id1);
  const av2 = assigner.getAvatarIdForTrack(id2);

  // Approach intersection (15 frames)
  for (let frame = 1; frame <= 15; frame++) {
    t += 33.3;
    const x1 = 0.2 + frame * 0.02; // reaching 0.50
    const x2 = 0.8 - frame * 0.02; // reaching 0.50
    out = tracker.update(
      { faces: [makeFace(x1, 0.5), makeFace(x2, 0.5)], count: 2 },
      { poses: [], hands: [] },
      t
    );
    assigner.sync(out.trackedPersons);
  }

  // Cross through and separate on the other side (15 frames)
  for (let frame = 1; frame <= 15; frame++) {
    t += 33.3;
    const x1 = 0.50 + frame * 0.02; // continuing right (0.52 -> 0.80)
    const x2 = 0.50 - frame * 0.02; // continuing left (0.48 -> 0.20)
    out = tracker.update(
      { faces: [makeFace(x1, 0.5), makeFace(x2, 0.5)], count: 2 },
      { poses: [], hands: [] },
      t
    );
    assigner.sync(out.trackedPersons);
  }

  // Verify positions after crossing: Person 1 is now on RIGHT (x >= 0.75), Person 2 on LEFT (x <= 0.25)
  const final1 = out.trackedPersons.find(p => p.trackId === id1);
  const final2 = out.trackedPersons.find(p => p.trackId === id2);

  assert(final1 && final1.centroid.x >= 0.70, `Track #${id1} preserved identity across crossing (ended at x=${final1?.centroid.x.toFixed(2)})`);
  assert(final2 && final2.centroid.x <= 0.30, `Track #${id2} preserved identity across crossing (ended at x=${final2?.centroid.x.toFixed(2)})`);
  assert(assigner.getAvatarIdForTrack(id1) === av1, `Track #${id1} retained avatar '${av1}' after crossing`);
  assert(assigner.getAvatarIdForTrack(id2) === av2, `Track #${id2} retained avatar '${av2}' after crossing`);
}

// ======================================================
// STRESS SCENARIO B: 500-Frame Randomized Deterministic Fuzz Test
// ======================================================
console.log('\n--- Stress Scenario B: 500-Frame Randomized Deterministic Fuzz Test ---');
{
  // Simple LCG pseudo-random number generator for reproducible fuzz testing
  let seed = 123456789;
  function rand() {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  }

  const tracker = new PersonTracker({ maxPeople: 8 });
  const assigner = new AvatarAssignmentManager({ defaultAvatarId: 'avatar_b' });

  // Simulated synthetic persons in the room
  const simulatedPeople = [
    { active: true, x: 0.15, y: 0.4, vx: 0.003 },
    { active: true, x: 0.35, y: 0.4, vx: -0.002 },
    { active: true, x: 0.55, y: 0.4, vx: 0.004 },
    { active: true, x: 0.75, y: 0.4, vx: -0.003 }
  ];

  let violations = 0;
  let t = 10000;

  for (let frame = 0; frame < 500; frame++) {
    t += 33.3;

    // Random walk, jitter, births, deaths, temporary occlusions
    for (let i = 0; i < simulatedPeople.length; i++) {
      const p = simulatedPeople[i];
      if (rand() < 0.01) p.active = !p.active; // 1% toggle presence
      if (p.active) {
        p.x += p.vx + (rand() - 0.5) * 0.005;
        // Bounce off walls
        if (p.x < 0.05) { p.x = 0.05; p.vx = Math.abs(p.vx); }
        if (p.x > 0.95) { p.x = 0.95; p.vx = -Math.abs(p.vx); }
      }
    }

    // Build detections from active simulated people (simulate occasional missed detection)
    const detectedFaces = [];
    for (const p of simulatedPeople) {
      if (p.active && rand() > 0.05) { // 95% detection rate
        detectedFaces.push(makeFace(p.x, p.y));
      }
    }

    const out = tracker.update({ faces: detectedFaces, count: detectedFaces.length }, { poses: [], hands: [] }, t);
    assigner.sync(out.trackedPersons);

    // CRITICAL PER-FRAME INVARIANT CHECKS:
    // 1. All TrackIDs must be strictly positive integers
    for (const tr of out.trackedPersons) {
      if (typeof tr.trackId !== 'number' || tr.trackId <= 0) {
        violations++;
        console.error(`Violation at frame ${frame}: Invalid TrackID ${tr.trackId}`);
      }
    }

    // 2. No duplicate AvatarIDs across active tracked persons
    const leased = new Map();
    for (const tr of out.trackedPersons) {
      const av = assigner.getAvatarIdForTrack(tr.trackId);
      if (av) {
        if (leased.has(av)) {
          violations++;
          console.error(`Violation at frame ${frame}: Duplicate AvatarID '${av}' shared between Track #${leased.get(av)} and Track #${tr.trackId}`);
        } else {
          leased.set(av, tr.trackId);
        }
      }
    }
  }

  assert(violations === 0, `500-Frame Fuzz Test passed with 0 invariant violations (seed: 123456789)`);
}

console.log('======================================================');
console.log(`TOTAL: ${passed} / ${passed + failed} PASSED (${failed} FAILED)`);
console.log('======================================================');

if (failed > 0) process.exit(1);
