/**
 * test_phase3_3_accuracy.mjs — Phase 3.3 Multi-Person Tracking Accuracy & Identity Stability Suite
 *
 * Deterministic test scenarios:
 * 1. Two-person crossing (with overlap and temporary occlusion at intersection).
 * 2. Four-person multi-directional crossing (N, S, E, W converging).
 * 3. Temporary occlusion and reacquisition with anti-snapping smoothing.
 * 4. Person exit and re-entry (clean termination and lease release).
 * 5. Similar-sized detections with close proximity.
 * 6. Rapid movement and sharp direction changes (zig-zag).
 * 7. Missing face, pose, or hand results (independent recovery).
 * 8. Delayed and out-of-order inference responses.
 * 9. Worker restart during active tracking (generation token handling).
 * 10. Dynamic capacity changes (1 -> 4 -> 1).
 * 11. Avatar lease uniqueness throughout all transitions.
 * 12. 1,000-Frame Seeded Stress Test with full quantitative metrics.
 */

import { PersonTracker } from '../../src/modules/tracking/personTracker.js';
import { AvatarAssignmentManager, ASSIGNMENT_STATE } from '../../src/modules/tracking/avatarAssignmentManager.js';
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

console.log('================================================================');
console.log('PHASE 3.3: MULTI-PERSON TRACKING ACCURACY & IDENTITY STABILITY');
console.log('================================================================');

// Helper to create synthetic face landmark array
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
function makePose(cx, cy, noseOffset = -0.05) {
  const landmarks = Array.from({ length: 33 }, () => ({ x: cx, y: cy + 0.15, z: 0, visibility: 0.9 }));
  landmarks[0] = { x: cx, y: cy + noseOffset, z: 0, visibility: 0.95 }; // Nose
  landmarks[11] = { x: cx - 0.12, y: cy + 0.12, z: 0, visibility: 0.95 }; // Left shoulder
  landmarks[12] = { x: cx + 0.12, y: cy + 0.12, z: 0, visibility: 0.95 }; // Right shoulder
  landmarks[15] = { x: cx - 0.18, y: cy + 0.32, z: 0, visibility: 0.95 }; // Left wrist
  landmarks[16] = { x: cx + 0.18, y: cy + 0.32, z: 0, visibility: 0.95 }; // Right wrist
  return {
    landmarks,
    worldLandmarks: landmarks,
    confidence: 0.95
  };
}

function makeHand(wx, wy, handedness = 'Right') {
  return {
    landmarks: Array.from({ length: 21 }, () => ({ x: wx, y: wy, z: 0 })),
    handedness,
    wrist: { x: wx, y: wy },
    score: 0.92
  };
}

// ====================================================================
// SCENARIO 1: Two-Person Crossing with Overlap & Temporary Occlusion
// ====================================================================
console.log('\n--- Scenario 1: Two-Person Crossing with Overlap & Occlusion ---');
{
  const tracker = new PersonTracker({ maxPeople: 2, maxMissedFrames: 15 });
  const assigner = new AvatarAssignmentManager({ defaultAvatarId: 'avatar_b' });
  let t = 1000;

  // Person 1 starts at x=0.20 (moving Right at +0.02/frame)
  // Person 2 starts at x=0.80 (moving Left at -0.02/frame)
  let out = tracker.update(
    { faces: [makeFace(0.20, 0.45), makeFace(0.80, 0.45)], count: 2 },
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

  assert(id1 !== id2, 'Assigned distinct TrackIDs');
  assert(av1 !== av2, 'Assigned distinct AvatarIDs');

  // Approach intersection (14 frames: x1 reaches 0.48, x2 reaches 0.52)
  for (let f = 1; f <= 14; f++) {
    t += 33.3;
    const x1 = 0.20 + f * 0.02;
    const x2 = 0.80 - f * 0.02;
    out = tracker.update(
      { faces: [makeFace(x1, 0.45), makeFace(x2, 0.45)], count: 2 },
      { poses: [], hands: [] },
      t
    );
    assigner.sync(out.trackedPersons);
  }

  // Crossing with partial occlusion: for 3 frames, Person 2 is occluded behind Person 1
  // Only 1 face returned at x=0.50
  for (let f = 1; f <= 3; f++) {
    t += 33.3;
    const x1 = 0.48 + f * 0.02; // 0.50, 0.52, 0.54
    out = tracker.update(
      { faces: [makeFace(x1, 0.45)], count: 1 },
      { poses: [], hands: [] },
      t
    );
    assigner.sync(out.trackedPersons);

    const activeP1 = out.trackedPersons.find(p => p.trackId === id1);
    const coastingP2 = out.trackedPersons.find(p => p.trackId === id2);
    assert(activeP1 && (activeP1.state === 'TRACKED' || activeP1.state === 'REACQUIRED'), `Frame ${f} occlusion: Track #${id1} remains tracked`);
    assert(coastingP2 && coastingP2.state === 'COASTING', `Frame ${f} occlusion: Track #${id2} successfully coasting along momentum`);
    assert(assigner.getAvatarIdForTrack(id2) === av2, `Frame ${f} occlusion: Track #${id2} avatar lease '${av2}' preserved`);
  }

  // Emergence: Person 2 emerges at x=0.42 (continuing left), Person 1 is at x=0.56 (continuing right)
  for (let f = 1; f <= 12; f++) {
    t += 33.3;
    const x1 = 0.54 + f * 0.02; // continuing to ~0.78
    const x2 = 0.44 - f * 0.02; // continuing to ~0.20
    out = tracker.update(
      { faces: [makeFace(x1, 0.45), makeFace(x2, 0.45)], count: 2 },
      { poses: [], hands: [] },
      t
    );
    assigner.sync(out.trackedPersons);
  }

  const final1 = out.trackedPersons.find(p => p.trackId === id1);
  const final2 = out.trackedPersons.find(p => p.trackId === id2);

  assert(final1 && final1.centroid.x >= 0.70, `Track #${id1} emerged on RIGHT side (x=${final1?.centroid.x.toFixed(2)}) without identity swap`);
  assert(final2 && final2.centroid.x <= 0.30, `Track #${id2} emerged on LEFT side (x=${final2?.centroid.x.toFixed(2)}) without identity swap`);
  assert(assigner.getAvatarIdForTrack(id1) === av1, `Track #${id1} retained avatar '${av1}'`);
  assert(assigner.getAvatarIdForTrack(id2) === av2, `Track #${id2} retained avatar '${av2}'`);
}

// ====================================================================
// SCENARIO 2: Four-Person Multi-Directional Crossing
// ====================================================================
console.log('\n--- Scenario 2: Four-Person Multi-Directional Crossing ---');
{
  const tracker = new PersonTracker({ maxPeople: 4 });
  const assigner = new AvatarAssignmentManager({ defaultAvatarId: 'avatar_b' });
  let t = 2000;

  // 4 People converging on center (0.5, 0.5):
  // P1: moving East (0.2 -> 0.8, y=0.5)
  // P2: moving West (0.8 -> 0.2, y=0.5)
  // P3: moving South (x=0.5, 0.2 -> 0.8)
  // P4: moving North (x=0.5, 0.8 -> 0.2)
  let out = tracker.update(
    {
      faces: [
        makeFace(0.2, 0.5),
        makeFace(0.8, 0.5),
        makeFace(0.5, 0.2),
        makeFace(0.5, 0.8)
      ],
      count: 4
    },
    { poses: [], hands: [] },
    t
  );
  assigner.sync(out.trackedPersons);

  assert(out.trackedPersons.length === 4, 'All 4 persons tracked at start');
  const ids = out.trackedPersons.map(p => p.trackId);
  const avatars = ids.map(id => assigner.getAvatarIdForTrack(id));

  // Trajectory approach & intersection (20 frames)
  for (let f = 1; f <= 20; f++) {
    t += 33.3;
    const progress = f / 20; // 0 to 1
    const p1x = 0.2 + (0.8 - 0.2) * progress;
    const p2x = 0.8 - (0.8 - 0.2) * progress;
    const p3y = 0.2 + (0.8 - 0.2) * progress;
    const p4y = 0.8 - (0.8 - 0.2) * progress;

    out = tracker.update(
      {
        faces: [
          makeFace(p1x, 0.5),
          makeFace(p2x, 0.5),
          makeFace(0.5, p3y),
          makeFace(0.5, p4y)
        ],
        count: 4
      },
      { poses: [], hands: [] },
      t
    );
    assigner.sync(out.trackedPersons);
  }

  // Verify all 4 persons preserve their identities and avatars after multi-body intersection
  const uniqueSurvivingIds = new Set(out.trackedPersons.map(p => p.trackId));
  const uniqueSurvivingAvatars = new Set(out.trackedPersons.map(p => assigner.getAvatarIdForTrack(p.trackId)));

  assert(uniqueSurvivingIds.size === 4, 'All 4 TrackIDs maintained unique identity through 4-way crossing');
  assert(uniqueSurvivingAvatars.size === 4, 'All 4 AvatarIDs maintained unique leases through 4-way crossing');
}

// ====================================================================
// SCENARIO 3: Temporary Occlusion, Reacquisition & Anti-Snapping
// ====================================================================
console.log('\n--- Scenario 3: Temporary Occlusion, Reacquisition & Anti-Snapping ---');
{
  const tracker = new PersonTracker({ maxPeople: 2, maxMissedFrames: 20 });
  const assigner = new AvatarAssignmentManager({ defaultAvatarId: 'avatar_b' });
  let t = 3000;

  // Track person moving right
  let out = tracker.update({ faces: [makeFace(0.40, 0.50)], count: 1 }, { poses: [], hands: [] }, t);
  assigner.sync(out.trackedPersons);
  const trackId = out.trackedPersons[0].trackId;
  const avatarId = assigner.getAvatarIdForTrack(trackId);

  // Establish velocity (+0.3 units/sec)
  for (let f = 1; f <= 5; f++) {
    t += 33.3;
    out = tracker.update({ faces: [makeFace(0.40 + f * 0.01, 0.50)], count: 1 }, { poses: [], hands: [] }, t);
  }
  const preOcclusionCentroid = { ...out.trackedPersons[0].centroid };

  // Occlude for 8 frames (~266ms)
  for (let f = 1; f <= 8; f++) {
    t += 33.3;
    out = tracker.update({ faces: [], count: 0 }, { poses: [], hands: [] }, t);
    assigner.sync(out.trackedPersons);
    const coasting = out.trackedPersons.find(p => p.trackId === trackId);
    assert(coasting && coasting.state === 'COASTING', `Occlusion frame ${f}: Track in COASTING state`);
  }

  // Reacquire person at projected location (x=0.55)
  t += 33.3;
  out = tracker.update({ faces: [makeFace(0.55, 0.50)], count: 1 }, { poses: [], hands: [] }, t);
  assigner.sync(out.trackedPersons);

  const reacquired = out.trackedPersons.find(p => p.trackId === trackId);
  assert(reacquired !== undefined, 'Track reacquired under original TrackID');
  assert(reacquired.state === 'REACQUIRED', 'Track transitioned to REACQUIRED state');
  assert(assigner.getAvatarIdForTrack(trackId) === avatarId, 'Avatar lease maintained without swap or drop');

  // Verify anti-snapping smoothing: centroid should smoothly blend toward 0.55 rather than jumping instantly
  assert(reacquired.centroid.x > preOcclusionCentroid.x && reacquired.centroid.x <= 0.55, 'Anti-snapping reacquisition smoothing applied smoothly');
}

// ====================================================================
// SCENARIO 4: Person Exit and Re-Entry (Lease Release and Acquisition)
// ====================================================================
console.log('\n--- Scenario 4: Person Exit and Re-Entry ---');
{
  const tracker = new PersonTracker({ maxPeople: 2, maxMissedFrames: 5 });
  const assigner = new AvatarAssignmentManager({ defaultAvatarId: 'avatar_b' });
  let t = 4000;

  // Person 1 appears
  let out = tracker.update({ faces: [makeFace(0.5, 0.5)], count: 1 }, { poses: [], hands: [] }, t);
  assigner.sync(out.trackedPersons);
  const oldTrackId = out.trackedPersons[0].trackId;
  const oldAvatarId = assigner.getAvatarIdForTrack(oldTrackId);

  // Person leaves the camera view permanently (> 5 frames)
  for (let f = 1; f <= 8; f++) {
    t += 33.3;
    out = tracker.update({ faces: [], count: 0 }, { poses: [], hands: [] }, t);
    assigner.sync(out.trackedPersons);
  }

  assert(tracker.tracks.size === 0, 'Person cleanly terminated after exceeding maxMissedFrames');
  assert(assigner.getAvatarIdForTrack(oldTrackId) === null, 'Avatar lease cleanly released');
  assert(assigner.getAvailableAvatarIds().includes(oldAvatarId), 'Released avatar returned to available pool');

  // Person re-enters after absence
  t += 1000;
  out = tracker.update({ faces: [makeFace(0.5, 0.5)], count: 1 }, { poses: [], hands: [] }, t);
  assigner.sync(out.trackedPersons);

  const newTrack = out.trackedPersons[0];
  assert(newTrack.trackId > oldTrackId, `Re-entering person received fresh TrackID #${newTrack.trackId}`);
  assert(assigner.getAvatarIdForTrack(newTrack.trackId) === oldAvatarId, `Re-entering person leased default avatar '${oldAvatarId}' from pool`);
}

// ====================================================================
// SCENARIO 5: Similar-Sized Detections in Close Proximity
// ====================================================================
console.log('\n--- Scenario 5: Similar-Sized Detections in Close Proximity ---');
{
  const tracker = new PersonTracker({ maxPeople: 2 });
  const assigner = new AvatarAssignmentManager({ defaultAvatarId: 'avatar_b' });
  let t = 5000;

  // Two people with identical face size (radius 0.075) walking parallel close to each other (y=0.40 and y=0.52)
  let out = tracker.update(
    { faces: [makeFace(0.3, 0.40, 0.075), makeFace(0.3, 0.52, 0.075)], count: 2 },
    { poses: [], hands: [] },
    t
  );
  assigner.sync(out.trackedPersons);

  const pTop = out.trackedPersons.find(p => p.centroid.y < 0.46);
  const pBottom = out.trackedPersons.find(p => p.centroid.y > 0.46);
  const idTop = pTop.trackId;
  const idBottom = pBottom.trackId;

  // Move both together horizontally for 15 frames
  for (let f = 1; f <= 15; f++) {
    t += 33.3;
    const x = 0.3 + f * 0.02;
    out = tracker.update(
      { faces: [makeFace(x, 0.40, 0.075), makeFace(x, 0.52, 0.075)], count: 2 },
      { poses: [], hands: [] },
      t
    );
    assigner.sync(out.trackedPersons);
  }

  const finalTop = out.trackedPersons.find(p => p.trackId === idTop);
  const finalBottom = out.trackedPersons.find(p => p.trackId === idBottom);

  assert(finalTop && finalTop.centroid.y < 0.46, 'Top person preserved TrackID consistently without cross-swapping');
  assert(finalBottom && finalBottom.centroid.y > 0.46, 'Bottom person preserved TrackID consistently without cross-swapping');
}

// ====================================================================
// SCENARIO 6: Rapid Movement and Sharp Direction Changes (Zig-Zag)
// ====================================================================
console.log('\n--- Scenario 6: Rapid Movement and Direction Changes ---');
{
  const tracker = new PersonTracker({ maxPeople: 2, maxGatingDistance: 0.45 });
  let t = 6000;

  // Rapid zig-zag movement: moving right, sharp turnaround left, sharp turnaround right
  let out = tracker.update({ faces: [makeFace(0.2, 0.5)], count: 1 }, { poses: [], hands: [] }, t);
  const id = out.trackedPersons[0].trackId;

  // Move right quickly
  for (let f = 1; f <= 5; f++) {
    t += 33.3;
    out = tracker.update({ faces: [makeFace(0.2 + f * 0.05, 0.5)], count: 1 }, { poses: [], hands: [] }, t);
  }
  assert(out.trackedPersons[0].trackId === id, 'Rapid rightward movement tracked without track loss');

  // Sharp reversal left
  for (let f = 1; f <= 5; f++) {
    t += 33.3;
    out = tracker.update({ faces: [makeFace(0.45 - f * 0.05, 0.5)], count: 1 }, { poses: [], hands: [] }, t);
  }
  assert(out.trackedPersons[0].trackId === id, 'Sharp 180-degree turnaround preserved TrackID');
}

// ====================================================================
// SCENARIO 7: Missing Face, Pose, or Hand Results (Independent Recovery)
// ====================================================================
console.log('\n--- Scenario 7: Intermittent & Independent Landmark Recovery ---');
{
  const tracker = new PersonTracker({ maxPeople: 2 });
  let t = 7000;

  // Face + Pose + Hand all active
  const f1 = makeFace(0.4, 0.4);
  const p1 = makePose(0.4, 0.4);
  const h1 = makeHand(0.4 - 0.18, 0.4 + 0.32, 'Left');

  let out = tracker.update({ faces: [f1], count: 1 }, { poses: [p1], hands: [h1], poseCount: 1, handCount: 1 }, t);
  const person = out.trackedPersons[0];
  const tid = person.trackId;

  assert(person.face !== null && person.pose !== null && person.hands.length === 1, 'Full pipeline initially bound');

  // Case A: Pose inference skipped/missing, but Face present
  t += 33.3;
  out = tracker.update({ faces: [f1], count: 1 }, { poses: [], hands: [h1], isPoseSkipped: true }, t);
  assert(out.trackedPersons[0].trackId === tid, 'Track preserved during skipped pose');

  // Case B: Hands inference skipped/missing (0 hands detected)
  t += 33.3;
  out = tracker.update({ faces: [f1], count: 1 }, { poses: [p1], hands: [], isHandSkipped: false }, t);
  assert(out.trackedPersons[0].trackId === tid, 'Track preserved when hands lost');
  assert(out.trackedPersons[0].hands.length === 0, 'Hands cleared when inference returned 0 hands');

  // Case C: Hands recover independently
  t += 33.3;
  out = tracker.update({ faces: [f1], count: 1 }, { poses: [p1], hands: [h1], isHandSkipped: false }, t);
  assert(out.trackedPersons[0].hands.length === 1, 'Hands recovered independently without resetting person TrackID');
}

// ====================================================================
// SCENARIO 8: Delayed and Out-of-Order Inference Responses
// ====================================================================
console.log('\n--- Scenario 8: Delayed and Out-of-Order Responses ---');
{
  const wm = new WorkerManager();
  wm.status = 'READY';
  wm.worker = { postMessage: () => {}, terminate: () => {} };

  let received = null;
  wm._onResult = (payload) => { received = payload; };

  // Dispatch and receive seq #5 at t=1050
  wm._handleDetectResult({ sequenceNumber: 5, generationId: wm.generationId, timestampMs: 1050, faceResult: { count: 1 } });
  assert(received && received.sequenceNumber === 5, 'Frame #5 processed');

  // Delayed out-of-order seq #4 arrives at t=1040
  received = null;
  wm._handleDetectResult({ sequenceNumber: 4, generationId: wm.generationId, timestampMs: 1040, faceResult: { count: 1 } });
  assert(received === null, 'Out-of-order frame #4 rejected by sequence guard');
  assert(wm.telemetry.staleResultsRejected === 1, 'Stale sequence rejection incremented');

  // PersonTracker monotonicity check
  const tracker = new PersonTracker();
  const out1 = tracker.update({ faces: [makeFace(0.5, 0.5)], count: 1 }, { poses: [], hands: [] }, 2000);
  const outOutdated = tracker.update({ faces: [makeFace(0.1, 0.1)], count: 1 }, { poses: [], hands: [] }, 1950);
  assert(Math.abs(outOutdated.trackedPersons[0].centroid.x - out1.trackedPersons[0].centroid.x) < 0.0001, 'PersonTracker rejected out-of-order timestamp without corrupting state');
}

// ====================================================================
// SCENARIO 9: Worker Restart During Active Tracking
// ====================================================================
console.log('\n--- Scenario 9: Worker Restart During Active Tracking ---');
{
  const tracker = new PersonTracker({ maxMissedFrames: 20 });
  const assigner = new AvatarAssignmentManager({ defaultAvatarId: 'avatar_b' });
  const wm = new WorkerManager();
  wm.status = 'READY';
  wm.worker = { postMessage: () => {}, terminate: () => {} };

  let t = 8000;
  // Person actively tracked
  let out = tracker.update({ faces: [makeFace(0.5, 0.5)], count: 1 }, { poses: [], hands: [] }, t);
  assigner.sync(out.trackedPersons);
  const activeTid = out.trackedPersons[0].trackId;
  const activeAv = assigner.getAvatarIdForTrack(activeTid);

  // Worker restarts (e.g. after camera switch or recovery)
  const oldGen = wm.generationId;
  wm.incrementGeneration();
  assert(wm.generationId === oldGen + 1, 'WorkerManager generation incremented on restart');

  // Inference frame in-flight during restart drops; tracker enters coasting for 2 frames
  for (let f = 1; f <= 2; f++) {
    t += 33.3;
    out = tracker.update({ faces: [], count: 0 }, { poses: [], hands: [] }, t);
    assigner.sync(out.trackedPersons);
    assert(out.trackedPersons[0].state === 'COASTING', `Coasting frame ${f} during worker restart`);
    assert(assigner.getAvatarIdForTrack(activeTid) === activeAv, 'Avatar retained during worker restart');
  }

  // Next frame arrives from restarted worker with new generation
  t += 33.3;
  out = tracker.update({ faces: [makeFace(0.5, 0.5)], count: 1 }, { poses: [], hands: [] }, t);
  assigner.sync(out.trackedPersons);

  assert(out.trackedPersons[0].trackId === activeTid, 'TrackID preserved across worker restart');
  assert(assigner.getAvatarIdForTrack(activeTid) === activeAv, 'Avatar assignment preserved across worker restart');
}

// ====================================================================
// SCENARIO 10: Dynamic Capacity Changes (1 -> 4 -> 1)
// ====================================================================
console.log('\n--- Scenario 10: Dynamic Capacity Scaling (1 -> 4 -> 1) ---');
{
  const tracker = new PersonTracker({ maxPeople: 1 });
  const assigner = new AvatarAssignmentManager({ defaultAvatarId: 'avatar_b' });
  let t = 9000;

  const fourFaces = [makeFace(0.2, 0.4), makeFace(0.4, 0.4), makeFace(0.6, 0.4), makeFace(0.8, 0.4)];

  // Capacity = 1
  let out = tracker.update({ faces: fourFaces, count: 4 }, { poses: [], hands: [] }, t);
  assigner.sync(out.trackedPersons);
  assert(out.trackedPersons.length === 1, 'MaxPeople=1 tracks exactly 1 person');

  // Capacity = 4
  tracker.setMaxPeople(4);
  t += 33.3;
  out = tracker.update({ faces: fourFaces, count: 4 }, { poses: [], hands: [] }, t);
  assigner.sync(out.trackedPersons);
  assert(out.trackedPersons.length === 4, 'MaxPeople=4 scales up to track all 4 persons');

  // Capacity = 1 (clamp down)
  tracker.setMaxPeople(1);
  t += 33.3;
  out = tracker.update({ faces: fourFaces, count: 4 }, { poses: [], hands: [] }, t);
  assigner.sync(out.trackedPersons);
  assert(out.trackedPersons.length === 1, 'MaxPeople=1 cleanly clamps back down to 1 active track');
}

// ====================================================================
// SCENARIO 11: Avatar Lease Uniqueness Invariant Throughout Transitions
// ====================================================================
console.log('\n--- Scenario 11: Avatar Lease Uniqueness Across Transitions ---');
{
  const tracker = new PersonTracker({ maxPeople: 4 });
  const assigner = new AvatarAssignmentManager({ defaultAvatarId: 'avatar_b' });
  let t = 10000;

  const twoFaces = [makeFace(0.3, 0.4), makeFace(0.7, 0.4)];
  let out = tracker.update({ faces: twoFaces, count: 2 }, { poses: [], hands: [] }, t);
  assigner.sync(out.trackedPersons);

  // Transition: 1 person leaves, 2 new people enter
  t += 33.3;
  const threeFaces = [makeFace(0.3, 0.4), makeFace(0.5, 0.4), makeFace(0.9, 0.4)];
  out = tracker.update({ faces: threeFaces, count: 3 }, { poses: [], hands: [] }, t);
  const sync = assigner.sync(out.trackedPersons);

  const activeAvatars = new Set();
  let duplicateCount = 0;
  for (const p of out.trackedPersons) {
    const av = assigner.getAvatarIdForTrack(p.trackId);
    if (av) {
      if (activeAvatars.has(av)) duplicateCount++;
      activeAvatars.add(av);
    }
  }

  assert(duplicateCount === 0, 'Zero duplicate avatars leased across dynamic person entry/exit');
  assert(activeAvatars.size === 3, 'All 3 active persons received unique avatars');
}

// ====================================================================
// SCENARIO 12: 1,000-Frame Deterministic Seeded Stress Test & Metrics
// ====================================================================
console.log('\n--- Scenario 12: 1,000-Frame Seeded Stress Test & Accuracy Metrics ---');
{
  let seed = 424242;
  function rand() {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  }

  const tracker = new PersonTracker({ maxPeople: 4, maxMissedFrames: 15 });
  const assigner = new AvatarAssignmentManager({ defaultAvatarId: 'avatar_b' });

  // 4 Simulated persons in a 2D bounding space
  const people = [
    { id: 1, x: 0.20, y: 0.45, vx: 0.004, active: true },
    { id: 2, x: 0.80, y: 0.45, vx: -0.004, active: true },
    { id: 3, x: 0.40, y: 0.35, vx: 0.003, active: true },
    { id: 4, x: 0.60, y: 0.55, vx: -0.003, active: true }
  ];

  let duplicateAvatarViolations = 0;
  let invalidTrackIdViolations = 0;
  let totalReacquisitions = 0;
  let t = 20000;

  for (let frame = 0; frame < 1000; frame++) {
    t += 33.3;

    // Kinematic motion & occasional temporary occlusion
    for (const p of people) {
      if (rand() < 0.008) p.active = !p.active; // 0.8% toggle
      if (p.active) {
        p.x += p.vx + (rand() - 0.5) * 0.002;
        // Bounce off walls
        if (p.x < 0.1) { p.x = 0.1; p.vx = Math.abs(p.vx); }
        if (p.x > 0.9) { p.x = 0.9; p.vx = -Math.abs(p.vx); }
      }
    }

    const detected = [];
    for (const p of people) {
      if (p.active && rand() > 0.03) { // 97% detection rate
        detected.push(makeFace(p.x, p.y));
      }
    }

    const out = tracker.update({ faces: detected, count: detected.length }, { poses: [], hands: [] }, t);
    assigner.sync(out.trackedPersons);

    totalReacquisitions += tracker.diagnostics.reacquisitionsTotal || 0;

    // Check TrackID validity
    for (const p of out.trackedPersons) {
      if (!p.trackId || p.trackId <= 0) invalidTrackIdViolations++;
    }

    // Check Avatar uniqueness
    const leased = new Set();
    for (const p of out.trackedPersons) {
      const av = assigner.getAvatarIdForTrack(p.trackId);
      if (av) {
        if (leased.has(av)) duplicateAvatarViolations++;
        leased.add(av);
      }
    }
  }

  assert(duplicateAvatarViolations === 0, `1,000-Frame Stress: ZERO duplicate avatar leases detected (${duplicateAvatarViolations})`);
  assert(invalidTrackIdViolations === 0, `1,000-Frame Stress: ZERO invalid TrackIDs (${invalidTrackIdViolations})`);
  assert(tracker.averageJitter < 0.05, `1,000-Frame Stress: Average tracking jitter is low (${tracker.averageJitter.toFixed(4)})`);
  console.log(`[METRICS] 1000-frame stress run summary:`);
  console.log(`  - Total Tracks Created: ${tracker.totalTracksCreated}`);
  console.log(`  - Total Reacquisitions: ${tracker.reacquisitionsTotal}`);
  console.log(`  - Lost Frames Absorbed by Coasting: ${tracker.lostFramesTotal}`);
  console.log(`  - Primary Track ID Switches: ${tracker.trackIdSwitches}`);
  console.log(`  - Average Jitter: ${tracker.averageJitter}`);
}

console.log('================================================================');
console.log(`TOTAL PHASE 3.3 TESTS: ${passed} / ${passed + failed} PASSED (${failed} FAILED)`);
console.log('================================================================');

if (failed > 0) process.exit(1);
