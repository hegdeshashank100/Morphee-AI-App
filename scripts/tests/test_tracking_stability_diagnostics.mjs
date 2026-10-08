/**
 * test_tracking_stability_diagnostics.mjs — Phase 3.10 Deterministic Tracking & Identity Diagnostics
 *
 * Reproduces and analyzes all 8 required scenarios:
 * 1. Single person with intermittent missed detections.
 * 2. Single person with multiple simultaneous face or pose detections.
 * 3. Brief detection loss followed by reacquisition.
 * 4. False-positive and duplicate detections.
 * 5. Two synthetic trajectories crossing.
 * 6. Two tracks temporarily overlapping.
 * 7. A person leaving and re-entering.
 * 8. Track coasting and expiration boundaries.
 */

import { PersonTracker } from '../../src/modules/tracking/personTracker.js';
import { AvatarAssignmentManager, ASSIGNMENT_STATE } from '../../src/modules/tracking/avatarAssignmentManager.js';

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

function makePose(cx, cy) {
  const landmarks = Array.from({ length: 33 }, () => ({ x: cx, y: cy + 0.15, z: 0, visibility: 0.9 }));
  landmarks[0] = { x: cx, y: cy - 0.05, z: 0, visibility: 0.95 }; // Nose
  landmarks[11] = { x: cx - 0.12, y: cy + 0.12, z: 0, visibility: 0.95 };
  landmarks[12] = { x: cx + 0.12, y: cy + 0.12, z: 0, visibility: 0.95 };
  return { poses: [{ landmarks }] };
}

const scenarioResults = {};

console.log('================================================================');
console.log('MORPHEE AI — PHASE 3.10: TRACKING STABILITY & IDENTITY DIAGNOSTICS');
console.log('================================================================\n');

// ─── Scenario 1: Intermittent Missed Detections ─────────────────────────────
console.log('--- Scenario 1: Single Person with Intermittent Missed Detections ---');
{
  const tracker = new PersonTracker({ maxMissedFrames: 20 });
  const assignment = new AvatarAssignmentManager();
  const log = [];

  let t = 1000;
  // Pattern: 1 hit, 1 miss, 2 hits, 1 miss, 3 hits, 2 misses, 2 hits
  const pattern = [1, 0, 1, 1, 0, 1, 1, 1, 0, 0, 1, 1];
  for (let i = 0; i < pattern.length; i++) {
    const hasDet = pattern[i] === 1;
    const faceRes = hasDet ? { faces: [makeFace(0.5, 0.5)] } : { faces: [] };
    const res = tracker.update(faceRes, makePose(0.5, 0.5), t);
    assignment.sync(res.trackedPersons);

    const primary = res.trackedPersons[0];
    const diag = res.diagnostics;
    log.push({
      frame: i,
      detected: hasDet,
      trackCount: res.trackedPersons.length,
      trackId: primary?.trackId,
      state: primary?.state,
      coastingCount: diag.coastingTracks,
      trackIdSwitches: diag.trackIdSwitches,
      avatarId: assignment.getAvatarIdForTrack(primary?.trackId)
    });
    t += 33;
  }

  const finalDiag = tracker.diagnostics;
  console.log(`  Frames: ${pattern.length} | TrackID Switches: ${finalDiag.trackIdSwitches} | Reacquisitions: ${finalDiag.reacquisitionsTotal}`);
  console.log(`  Initial Track ID: ${log[0].trackId} | Final Track ID: ${log[log.length - 1].trackId}`);
  console.log(`  Avatar Switches: ${assignment.avatarIdSwitches} | Assigned Avatar: ${log[log.length - 1].avatarId}`);
  
  scenarioResults.scenario1 = {
    name: 'Intermittent Missed Detections',
    trackIdSwitches: finalDiag.trackIdSwitches,
    reacquisitions: finalDiag.reacquisitionsTotal,
    avatarSwitches: assignment.avatarIdSwitches,
    identityPreserved: log[0].trackId === log[log.length - 1].trackId,
    log
  };
}

// ─── Scenario 2: Multiple Simultaneous Detections from 1 Person ─────────────
console.log('\n--- Scenario 2: Single Person with Multiple Simultaneous Face Detections (Phantom/Noise) ---');
{
  const tracker = new PersonTracker({ maxMissedFrames: 20 });
  const assignment = new AvatarAssignmentManager();
  const log = [];

  let t = 1000;
  // Frame 0-9: 1 clean face at (0.5, 0.5)
  for (let i = 0; i < 10; i++) {
    const res = tracker.update({ faces: [makeFace(0.5, 0.5)] }, makePose(0.5, 0.5), t);
    assignment.sync(res.trackedPersons);
    t += 33;
  }

  const initialTrackId = tracker.tracks.values().next().value.trackId;
  const initialSwitches = tracker.diagnostics.trackIdSwitches;

  // Frame 10-15: Sudden burst of 4 detections (1 real at 0.5, 0.5 + 3 nearby phantom faces)
  console.log(`  >>> Injecting 4 simultaneous detections (1 real + 3 phantom) at frame 10...`);
  for (let i = 10; i < 25; i++) {
    // MediaPipe produces 4 faces
    const faces = [
      makeFace(0.5, 0.5),      // Real face
      makeFace(0.52, 0.49),    // Phantom 1 (close reflection)
      makeFace(0.48, 0.53),    // Phantom 2 (nearby shadow)
      makeFace(0.65, 0.5)      // Phantom 3 (background artifact)
    ];

    // Simulate detection jitter: phantom faces flicker on/off
    const activeFaces = (i % 2 === 0) 
      ? [faces[0], faces[1], faces[2]] 
      : [faces[1], faces[0], faces[3]]; // Order swap + flicker

    const res = tracker.update({ faces: activeFaces }, makePose(0.5, 0.5), t);
    assignment.sync(res.trackedPersons);

    log.push({
      frame: i,
      activeFaces: activeFaces.length,
      trackCount: res.trackedPersons.length,
      tracks: res.trackedPersons.map(tr => ({ id: tr.trackId, state: tr.state, x: tr.centroid.x.toFixed(2) })),
      trackIdSwitches: res.diagnostics.trackIdSwitches,
      reacquisitions: res.diagnostics.reacquisitionsTotal,
      avatarSwitches: assignment.avatarIdSwitches
    });
    t += 33;
  }

  // Frame 25-35: Clean 1 face again
  for (let i = 25; i < 35; i++) {
    const res = tracker.update({ faces: [makeFace(0.5, 0.5)] }, makePose(0.5, 0.5), t);
    assignment.sync(res.trackedPersons);
    t += 33;
  }

  const deltaSwitches = tracker.diagnostics.trackIdSwitches - initialSwitches;
  console.log(`  Burst TrackID Switches: ${deltaSwitches} | Total Tracks Created: ${tracker.diagnostics.totalTracksCreated}`);
  console.log(`  Avatar Switches: ${assignment.avatarIdSwitches}`);
  console.log(`  Active tracks during burst: ${log[0]?.trackCount} -> ${log[5]?.trackCount}`);

  scenarioResults.scenario2 = {
    name: 'Multiple Simultaneous Detections (Phantom Burst)',
    trackIdSwitches: tracker.diagnostics.trackIdSwitches,
    deltaSwitches,
    totalTracksCreated: tracker.diagnostics.totalTracksCreated,
    avatarSwitches: assignment.avatarIdSwitches,
    log: log.slice(0, 8)
  };
}

// ─── Scenario 3: Brief Detection Loss & Reacquisition ────────────────────────
console.log('\n--- Scenario 3: Brief Detection Loss Followed by Reacquisition ---');
{
  const tracker = new PersonTracker({ maxMissedFrames: 20 });
  const assignment = new AvatarAssignmentManager();

  let t = 1000;
  // Step 1: Track person 10 frames
  for (let i = 0; i < 10; i++) {
    const res = tracker.update({ faces: [makeFace(0.4, 0.4)] }, makePose(0.4, 0.4), t);
    assignment.sync(res.trackedPersons);
    t += 33;
  }
  const idBefore = Array.from(tracker.tracks.values())[0].trackId;
  const avatarBefore = assignment.getAvatarIdForTrack(idBefore);

  // Step 2: Occlusion for 8 frames (<= maxMissedFrames)
  for (let i = 0; i < 8; i++) {
    const res = tracker.update({ faces: [] }, null, t);
    assignment.sync(res.trackedPersons);
    t += 33;
  }
  const stateDuring = tracker.tracks.get(idBefore)?.state;

  // Step 3: Reappear at slightly moved position (0.43, 0.42)
  for (let i = 0; i < 10; i++) {
    const res = tracker.update({ faces: [makeFace(0.43, 0.42)] }, makePose(0.43, 0.42), t);
    assignment.sync(res.trackedPersons);
    t += 33;
  }
  const idAfter = Array.from(tracker.tracks.values())[0]?.trackId;
  const avatarAfter = assignment.getAvatarIdForTrack(idAfter);

  console.log(`  ID Before: ${idBefore} | State During: ${stateDuring} | ID After: ${idAfter}`);
  console.log(`  Avatar Before: ${avatarBefore} | Avatar After: ${avatarAfter}`);
  console.log(`  Reacquisitions: ${tracker.diagnostics.reacquisitionsTotal} | Switches: ${tracker.diagnostics.trackIdSwitches}`);

  scenarioResults.scenario3 = {
    name: 'Brief Detection Loss & Reacquisition',
    preservedTrackId: idBefore === idAfter,
    preservedAvatar: avatarBefore === avatarAfter,
    reacquisitionsTotal: tracker.diagnostics.reacquisitionsTotal,
    trackIdSwitches: tracker.diagnostics.trackIdSwitches
  };
}

// ─── Scenario 4: False-Positive & Duplicate Overlapping Detections ─────────
console.log('\n--- Scenario 4: False-Positive & Duplicate Overlapping Detections ---');
{
  const tracker = new PersonTracker({ maxMissedFrames: 20 });
  const assignment = new AvatarAssignmentManager();

  let t = 1000;
  // Real face at 0.5, 0.5 with IoU > 0.8 duplicate detection
  for (let i = 0; i < 10; i++) {
    const faces = [
      makeFace(0.50, 0.50), // Main
      makeFace(0.505, 0.502) // Duplicate with 95% overlap
    ];
    const res = tracker.update({ faces }, makePose(0.5, 0.5), t);
    assignment.sync(res.trackedPersons);
    t += 33;
  }

  console.log(`  Active tracks: ${tracker.tracks.size} (MaxPeople: ${tracker.maxPeople})`);
  console.log(`  Track IDs: ${Array.from(tracker.tracks.keys()).join(', ')}`);
  console.log(`  Total Tracks Created: ${tracker.diagnostics.totalTracksCreated}`);
  console.log(`  TrackID Switches: ${tracker.diagnostics.trackIdSwitches}`);
  console.log(`  Avatar Assignments:`, Array.from(assignment.getAssignments().entries()));

  scenarioResults.scenario4 = {
    name: 'Duplicate Overlapping Detections',
    activeTrackCount: tracker.tracks.size,
    totalTracksCreated: tracker.diagnostics.totalTracksCreated,
    trackIdSwitches: tracker.diagnostics.trackIdSwitches
  };
}

// ─── Scenario 5: Two Synthetic Trajectories Crossing ──────────────────────
console.log('\n--- Scenario 5: Two Synthetic Trajectories Crossing (L->R and R->L) ---');
{
  const tracker = new PersonTracker({ maxMissedFrames: 20 });
  const assignment = new AvatarAssignmentManager();

  let t = 1000;
  const frames = 30;
  let crossFrame = -1;
  const log = [];

  // Person A starts at x=0.2, moves to x=0.8
  // Person B starts at x=0.8, moves to x=0.2
  // Crossing at x=0.5 (frame 15)
  for (let i = 0; i < frames; i++) {
    const xA = 0.2 + (i / (frames - 1)) * 0.6;
    const xB = 0.8 - (i / (frames - 1)) * 0.6;

    if (Math.abs(xA - xB) < 0.05 && crossFrame < 0) {
      crossFrame = i;
    }

    const faces = [makeFace(xA, 0.5), makeFace(xB, 0.5)];
    const poses = {
      poses: [
        makePose(xA, 0.5).poses[0],
        makePose(xB, 0.5).poses[0]
      ]
    };

    const res = tracker.update({ faces }, poses, t);
    const assignRes = assignment.sync(res.trackedPersons);

    const tA = Array.from(tracker.tracks.values()).find(tr => Math.hypot(tr.centroid.x - xA, tr.centroid.y - 0.5) < 0.1);
    const tB = Array.from(tracker.tracks.values()).find(tr => Math.hypot(tr.centroid.x - xB, tr.centroid.y - 0.5) < 0.1);

    log.push({
      frame: i,
      xA: xA.toFixed(2),
      xB: xB.toFixed(2),
      idAtA: tA?.trackId,
      idAtB: tB?.trackId,
      avatarAtA: assignment.getAvatarIdForTrack(tA?.trackId),
      avatarAtB: assignment.getAvatarIdForTrack(tB?.trackId)
    });
    t += 33;
  }

  const initialA = log[0].idAtA;
  const initialB = log[0].idAtB;
  const finalA = log[log.length - 1].idAtA;
  const finalB = log[log.length - 1].idAtB;

  const initialAvatarA = log[0].avatarAtA;
  const initialAvatarB = log[0].avatarAtB;
  const finalAvatarA = log[log.length - 1].avatarAtA;
  const finalAvatarB = log[log.length - 1].avatarAtB;

  const trajectoryIdentityPreserved = (initialA === finalA) && (initialB === finalB);
  const avatarPreserved = (initialAvatarA === finalAvatarA) && (initialAvatarB === finalAvatarB);

  console.log(`  Crossing at frame: ${crossFrame}`);
  console.log(`  Track at Position A: Start ID=${initialA} -> End ID=${finalA} (Preserved: ${initialA === finalA})`);
  console.log(`  Track at Position B: Start ID=${initialB} -> End ID=${finalB} (Preserved: ${initialB === finalB})`);
  console.log(`  Avatar at A: ${initialAvatarA} -> ${finalAvatarA} (Preserved: ${initialAvatarA === finalAvatarA})`);
  console.log(`  Avatar at B: ${initialAvatarB} -> ${finalAvatarB} (Preserved: ${initialAvatarB === finalAvatarB})`);
  console.log(`  TrackID Switches: ${tracker.diagnostics.trackIdSwitches} | Avatar Switches: ${assignment.avatarIdSwitches}`);

  scenarioResults.scenario5 = {
    name: 'Trajectory Crossing',
    trajectoryIdentityPreserved,
    avatarPreserved,
    initialA, finalA, initialB, finalB,
    trackIdSwitches: tracker.diagnostics.trackIdSwitches,
    avatarIdSwitches: assignment.avatarIdSwitches
  };
}

// ─── Scenario 6: Two Tracks Temporarily Overlapping ───────────────────────
console.log('\n--- Scenario 6: Two Tracks Temporarily Overlapping (Standing Together) ---');
{
  const tracker = new PersonTracker({ maxMissedFrames: 20 });
  const assignment = new AvatarAssignmentManager();

  let t = 1000;
  // Step 1: 2 persons separated at (0.3, 0.5) and (0.7, 0.5)
  for (let i = 0; i < 10; i++) {
    tracker.update({ faces: [makeFace(0.3, 0.5), makeFace(0.7, 0.5)] }, null, t);
    t += 33;
  }
  const idL = Array.from(tracker.tracks.values()).find(tr => tr.centroid.x < 0.5).trackId;
  const idR = Array.from(tracker.tracks.values()).find(tr => tr.centroid.x > 0.5).trackId;

  // Step 2: Overlap closely at (0.49, 0.5) and (0.51, 0.5) for 15 frames
  for (let i = 0; i < 15; i++) {
    tracker.update({ faces: [makeFace(0.49, 0.5), makeFace(0.51, 0.5)] }, null, t);
    t += 33;
  }

  // Step 3: Separate back to (0.3, 0.5) and (0.7, 0.5)
  for (let i = 0; i < 10; i++) {
    tracker.update({ faces: [makeFace(0.3, 0.5), makeFace(0.7, 0.5)] }, null, t);
    t += 33;
  }

  const endL = Array.from(tracker.tracks.values()).find(tr => tr.centroid.x < 0.5)?.trackId;
  const endR = Array.from(tracker.tracks.values()).find(tr => tr.centroid.x > 0.5)?.trackId;

  console.log(`  Initial Left: ${idL} -> Final Left: ${endL}`);
  console.log(`  Initial Right: ${idR} -> Final Right: ${endR}`);
  console.log(`  Identities Preserved: ${idL === endL && idR === endR}`);
  console.log(`  TrackID Switches: ${tracker.diagnostics.trackIdSwitches}`);

  scenarioResults.scenario6 = {
    name: 'Temporary Overlap',
    identitiesPreserved: idL === endL && idR === endR,
    trackIdSwitches: tracker.diagnostics.trackIdSwitches
  };
}

// ─── Scenario 7: Person Leaving and Re-entering ───────────────────────────
console.log('\n--- Scenario 7: Person Leaving (Expiring) and Re-entering ---');
{
  const tracker = new PersonTracker({ maxMissedFrames: 20 });
  const assignment = new AvatarAssignmentManager();

  let t = 1000;
  // Step 1: Person present
  for (let i = 0; i < 10; i++) {
    const res = tracker.update({ faces: [makeFace(0.5, 0.5)] }, null, t);
    assignment.sync(res.trackedPersons);
    t += 33;
  }
  const id1 = Array.from(tracker.tracks.keys())[0];
  const avatar1 = assignment.getAvatarIdForTrack(id1);

  // Step 2: Person leaves for 25 frames (> maxMissedFrames = 20)
  for (let i = 0; i < 25; i++) {
    const res = tracker.update({ faces: [] }, null, t);
    assignment.sync(res.trackedPersons);
    t += 33;
  }
  const activeDuringLeave = tracker.tracks.size;
  const assignmentsDuringLeave = assignment.getAssignments().size;

  // Step 3: Person re-enters
  for (let i = 0; i < 10; i++) {
    const res = tracker.update({ faces: [makeFace(0.5, 0.5)] }, null, t);
    assignment.sync(res.trackedPersons);
    t += 33;
  }
  const id2 = Array.from(tracker.tracks.keys())[0];
  const avatar2 = assignment.getAvatarIdForTrack(id2);

  console.log(`  First Session: Track #${id1}, Avatar: ${avatar1}`);
  console.log(`  During Absence: Active Tracks=${activeDuringLeave}, Active Leases=${assignmentsDuringLeave}`);
  console.log(`  Re-entry Session: Track #${id2}, Avatar: ${avatar2}`);
  console.log(`  Lease released cleanly: ${assignmentsDuringLeave === 0}`);
  console.log(`  Default avatar reassigned to new track: ${avatar1 === avatar2}`);

  scenarioResults.scenario7 = {
    name: 'Person Leaving and Re-entering',
    id1, id2,
    avatar1, avatar2,
    cleanRelease: assignmentsDuringLeave === 0,
    avatarReassigned: avatar1 === avatar2
  };
}

// ─── Scenario 8: Coasting and Expiration Boundaries ───────────────────────
console.log('\n--- Scenario 8: Coasting and Expiration Boundary Analysis ---');
{
  const tracker = new PersonTracker({ maxMissedFrames: 20 });
  const assignment = new AvatarAssignmentManager();

  let t = 1000;
  // Frame 0: Detect person
  const r0 = tracker.update({ faces: [makeFace(0.5, 0.5)] }, null, t);
  assignment.sync(r0.trackedPersons);
  const trackId = Array.from(tracker.tracks.keys())[0];
  t += 33;

  const coastingStates = [];
  // Coast for frames 1..25
  for (let f = 1; f <= 25; f++) {
    const res = tracker.update({ faces: [] }, null, t);
    assignment.sync(res.trackedPersons);
    const tr = tracker.tracks.get(trackId);
    coastingStates.push({
      frame: f,
      missedFrames: tr?.missedFrames,
      state: tr?.state || 'TERMINATED',
      inMap: tracker.tracks.has(trackId),
      hasAvatar: assignment.getAvatarIdForTrack(trackId) !== null
    });
    t += 33;
  }

  const atFrame19 = coastingStates[18]; // frame 19
  const atFrame20 = coastingStates[19]; // frame 20
  const atFrame21 = coastingStates[20]; // frame 21

  console.log(`  Frame 19 (missed=${atFrame19.missedFrames}): state=${atFrame19.state}, inMap=${atFrame19.inMap}, hasAvatar=${atFrame19.hasAvatar}`);
  console.log(`  Frame 20 (missed=${atFrame20.missedFrames}): state=${atFrame20.state}, inMap=${atFrame20.inMap}, hasAvatar=${atFrame20.hasAvatar}`);
  console.log(`  Frame 21: state=${atFrame21.state}, inMap=${atFrame21.inMap}, hasAvatar=${atFrame21.hasAvatar}`);

  scenarioResults.scenario8 = {
    name: 'Coasting & Expiration Boundary',
    atFrame19, atFrame20, atFrame21
  };
}

console.log('\n================================================================');
console.log('DIAGNOSTICS SUMMARY COMPLETE');
console.log('================================================================');
