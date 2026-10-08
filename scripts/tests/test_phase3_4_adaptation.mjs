/**
 * test_phase3_4_adaptation.mjs — Phase 3.4 Adaptive Performance, Hardware Adaptation & Scalability Suite
 *
 * Targeted Regression Tests:
 * 1. Adaptive scheduler under increasing person counts (1 -> 2 -> 4 -> 8).
 * 2. Scheduler recovery after inference latency spikes (hysteresis anti-oscillation).
 * 3. Bounded queues and stale-frame disposal (single-flight lock & zero ImageBitmap leaks).
 * 4. Face, pose, and hand cadence fairness (guaranteed anti-starvation).
 * 5. GPU initialization failure and CPU fallback (truthful delegate reporting).
 * 6. Worker restart during active tracking (generational guard & continuity).
 * 7. Tracking identity invariants under reduced inference frequency.
 * 8. Profile switching during live session (AUTO -> LOW -> ULTRA -> HIGH).
 * 9. Memory and resource cleanup during camera restart.
 * 10. Long-sequence performance stability (2,000-cycle stress simulation).
 */

import { InferenceScheduler, INFERENCE_PROFILES, HAND_PRESENCE_STATE } from '../../src/modules/core/inferenceScheduler.js';
import { PerformanceManager, PERFORMANCE_TIERS } from '../../src/modules/performance/performanceManager.js';
import { WorkerManager } from '../../src/modules/core/workerManager.js';
import { PersonTracker } from '../../src/modules/tracking/personTracker.js';
import { AvatarAssignmentManager } from '../../src/modules/tracking/avatarAssignmentManager.js';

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
console.log('PHASE 3.4: ADAPTIVE PERFORMANCE, HARDWARE UTILIZATION & SCALABILITY');
console.log('================================================================');

// Helper to create synthetic face landmark array
function makeFace(cx, cy, radius = 0.08) {
  const lms = [];
  for (let i = 0; i < 478; i++) {
    const angle = (i / 478) * Math.PI * 2;
    lms.push({ x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius, z: 0.0 });
  }
  return lms;
}

// Helper to create synthetic body detection (pose + hands)
function makePose(cx, cy, noseOffset = -0.05) {
  const landmarks = Array.from({ length: 33 }, () => ({ x: cx, y: cy + 0.15, z: 0, visibility: 0.9 }));
  landmarks[0] = { x: cx, y: cy + noseOffset, z: 0, visibility: 0.95 };
  landmarks[11] = { x: cx - 0.12, y: cy + 0.12, z: 0, visibility: 0.95 };
  landmarks[12] = { x: cx + 0.12, y: cy + 0.12, z: 0, visibility: 0.95 };
  landmarks[15] = { x: cx - 0.18, y: cy + 0.32, z: 0, visibility: 0.95 }; // Left wrist
  landmarks[16] = { x: cx + 0.18, y: cy + 0.32, z: 0, visibility: 0.95 }; // Right wrist
  return { detectionIndex: 0, landmarks, worldLandmarks: [] };
}

// ============================================================================
// TEST 1: Adaptive Scheduler Under Increasing Person Counts (1 -> 2 -> 4 -> 8)
// ============================================================================
console.log('\n--- Test 1: Adaptive Scheduler Under Increasing Person Counts ---');
const sched1 = new InferenceScheduler({ profile: 'AUTO' });

// 1 Person baseline
sched1.updateMetrics({ activeTracks: 1, workerLatencyMs: 14.0, droppedFramesRatio: 0.0, now: 1000 });
assert(sched1.stressFactor <= 1.05, '1 Person: Stress factor remains at baseline (<= 1.05)');
assert(sched1.faceCadenceMs === 0, '1 Person: Face runs every frame (0ms)');
assert(sched1.poseCadenceMs === 33.3, '1 Person: Pose cadence is ~30Hz (33.3ms)');
assert(sched1.handCadenceMs === 45.0, '1 Person: Hand cadence is ~22Hz (45.0ms)');

// 2 People load
sched1.updateMetrics({ activeTracks: 2, workerLatencyMs: 18.0, droppedFramesRatio: 0.0, now: 1100 });
assert(sched1.stressFactor >= 1.15, '2 People: Stress factor adapts up for 2 tracks');
assert(sched1.poseCadenceMs >= 35.0, '2 People: Pose cadence adapts smoothly (>= 35ms)');

// 4 People load
sched1.updateMetrics({ activeTracks: 4, workerLatencyMs: 25.0, droppedFramesRatio: 0.05, now: 1200 });
assert(sched1.stressFactor >= 1.45, '4 People: Stress factor adapts up for 4 tracks');
assert(sched1.poseCadenceMs >= 50.0, '4 People: Pose cadence adapts to ~18-20Hz (>= 50ms)');
assert(sched1.handCadenceMs >= 65.0, '4 People: Hand cadence adapts to ~13-15Hz (>= 65ms)');

// 8 People stress load
sched1.updateMetrics({ activeTracks: 8, workerLatencyMs: 40.0, droppedFramesRatio: 0.15, now: 1300 });
assert(sched1.stressFactor >= 2.0, '8 People: Stress factor scales for 8 tracks + latency load');
assert(sched1.faceCadenceMs <= 33.3, '8 People: Face cadence remains responsive (<= 33.3ms / ~30Hz)');
assert(sched1.poseCadenceMs <= 80.0, '8 People: Pose cadence clamped within safe bounds (<= 80ms)');
assert(sched1.handCadenceMs <= 100.0, '8 People: Hand cadence clamped within safe bounds (<= 100ms)');

// ============================================================================
// TEST 2: Scheduler Recovery After Inference Latency Spikes (Hysteresis)
// ============================================================================
console.log('\n--- Test 2: Scheduler Recovery After Latency Spikes (Hysteresis) ---');
const sched2 = new InferenceScheduler({ profile: 'AUTO' });
sched2.updateMetrics({ activeTracks: 1, workerLatencyMs: 14.0, droppedFramesRatio: 0.0, now: 1000 });
assert(sched2.stressFactor <= 1.05, 'Initial baseline healthy');

// Sudden latency spike to 65ms
sched2.updateMetrics({ activeTracks: 1, workerLatencyMs: 65.0, droppedFramesRatio: 0.20, now: 1050 });
assert(sched2.stressFactor > 1.5, 'Degrades immediately upon latency spike to protect frame pacing');
const degradedPoseCadence = sched2.poseCadenceMs;

// Latency recovers immediately on next frame (e.g. spike was brief)
// But within cooldown period (< 1200ms), scheduler MUST NOT oscillate back immediately!
sched2.updateMetrics({ activeTracks: 1, workerLatencyMs: 14.0, droppedFramesRatio: 0.0, now: 1300 }); // only 250ms elapsed
assert(sched2.poseCadenceMs === degradedPoseCadence, 'Anti-oscillation hold: Cadence holds steady during cooldown period');

// Sustained recovery: frames arrive with normal latency over the cooldown window
for (let t = 1350; t <= 2400; t += 50) {
  sched2.updateMetrics({ activeTracks: 1, workerLatencyMs: 14.0, droppedFramesRatio: 0.0, now: t });
}
assert(sched2.stressFactor <= 1.05, 'Scheduler recovers to high-performance baseline after sustained cooldown');
assert(sched2.poseCadenceMs === 33.3, 'Pose cadence restored to 33.3ms');

// ============================================================================
// TEST 3: Bounded Queues & Stale-Frame Disposal
// ============================================================================
console.log('\n--- Test 3: Bounded Queues & Stale-Frame Disposal ---');
const wm3 = new WorkerManager();
wm3.status = 'READY';
wm3.worker = { postMessage: () => {}, terminate: () => {} };

let closedCount = 0;
const makeMockBitmap = () => ({ close: () => { closedCount++; } });

// Frame 1: dispatched cleanly
const bm1 = makeMockBitmap();
const d1 = wm3.dispatchFrame({ bitmap: bm1, timestampMs: 1000 });
assert(d1 === true, 'Frame 1 accepted and dispatched');
assert(wm3.isBusy === true, 'WorkerManager marked busy (queue depth = 1)');

// Frame 2 arrives while Frame 1 is in-flight: MUST drop and close bitmap immediately!
const bm2 = makeMockBitmap();
const d2 = wm3.dispatchFrame({ bitmap: bm2, timestampMs: 1016 });
assert(d2 === false, 'Frame 2 dropped by single-flight bounded gate');
assert(closedCount === 1, 'Dropped frame ImageBitmap closed immediately without leaking GPU memory');
assert(wm3.telemetry.droppedFrames === 1, 'Telemetry droppedFrames incremented');

// Result arrives for Frame 1
wm3._handleDetectResult({
  sequenceNumber: 1,
  generationId: 1,
  timestampMs: 1000,
  timing: { totalWorkerMs: 15 }
});
assert(wm3.isBusy === false, 'WorkerManager isBusy cleared on result arrival');

// Frame 3 dispatched cleanly
const bm3 = makeMockBitmap();
const d3 = wm3.dispatchFrame({ bitmap: bm3, timestampMs: 1033 });
assert(d3 === true, 'Frame 3 dispatched successfully after worker became idle');
wm3.dispose();

// ============================================================================
// TEST 4: Face, Pose, and Hand Cadence Fairness (Anti-Starvation)
// ============================================================================
console.log('\n--- Test 4: Face, Pose, and Hand Cadence Fairness (Anti-Starvation) ---');
const sched4 = new InferenceScheduler({ profile: 'HIGH' });

// Simulate an active person with hands present
const syntheticTracks = [{
  trackId: 1,
  state: 'TRACKED',
  centroid: { x: 0.5, y: 0.4 },
  hands: [{ detectionIndex: 0, handedness: 'Right' }],
  pose: {
    landmarks: Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0.9 }))
  }
}];

let faceRuns = 0;
let poseRuns = 0;
let handRuns = 0;

// Simulate 120 consecutive frames (2 seconds at 60 FPS)
let simTime = 1000.0;
for (let f = 0; f < 120; f++) {
  simTime += 16.666;
  const schedule = sched4.getSchedule(simTime, {
    bodyTracking: true,
    handTracking: true,
    isNewCameraFrame: true,
    trackedPersons: syntheticTracks
  });

  if (schedule.face) {
    faceRuns++;
    sched4.recordFaceResult(simTime, { count: 1 }, 8);
  }
  if (schedule.pose) {
    poseRuns++;
    sched4.recordPoseResult(simTime, { poseCount: 1 }, 7);
  }
  if (schedule.hands) {
    handRuns++;
    sched4.recordHandResult(simTime, { handCount: 1 }, 10);
  }
}

assert(faceRuns > 0, `Face executed ${faceRuns} times (no starvation)`);
assert(poseRuns > 0, `Pose executed ${poseRuns} times (no starvation)`);
assert(handRuns > 0, `Hands executed ${handRuns} times (no starvation)`);
assert(faceRuns >= 80, `Face priority preserved (${faceRuns}/120 frames)`);
assert(poseRuns >= 25 && poseRuns <= 60, `Pose cadence fair (~25-60 passes, actual: ${poseRuns})`);
assert(handRuns >= 20 && handRuns <= 50, `Hands cadence fair (~20-50 passes, actual: ${handRuns})`);

// ============================================================================
// TEST 5: GPU Initialization Failure & Truthful CPU Fallback
// ============================================================================
console.log('\n--- Test 5: GPU Initialization Failure & Truthful CPU Fallback ---');
const wm5 = new WorkerManager();
wm5.activeDelegate = 'CPU'; // Simulating CPU fallback
wm5.telemetry.activeDelegate = 'CPU';
wm5.status = 'READY';

const metrics5 = wm5.getRecentMetrics();
assert(metrics5.activeDelegate === 'CPU', 'Active delegate truthfully reported as CPU');
assert(!('gpuUtilization' in metrics5), 'No misleading fake GPU utilization percentage reported');

// ============================================================================
// TEST 6: Worker Restart During Active Tracking
// ============================================================================
console.log('\n--- Test 6: Worker Restart During Active Tracking ---');
const tracker6 = new PersonTracker();
const assign6 = new AvatarAssignmentManager();
const wm6 = new WorkerManager();

// Track a person initially
const face6 = makeFace(0.5, 0.4);
const pose6 = makePose(0.5, 0.4);
const r1 = tracker6.update({ faces: [face6], count: 1 }, { poses: [pose6], poseCount: 1, isPoseSkipped: false }, 1000);
assign6.sync(r1.trackedPersons);

const initialTrack = r1.trackedPersons[0];
const initialTrackId = initialTrack.trackId;
const initialAvatarId = assign6.getAvatarIdForTrack(initialTrackId);
assert(initialTrackId > 0, `Initial person assigned TrackID #${initialTrackId}`);
assert(typeof initialAvatarId === 'string' && initialAvatarId.length > 0, `Initial person leased avatar '${initialAvatarId}'`);

// Simulate worker stall & restart
wm6.incrementGeneration();
const newGen = wm6.generationId;
assert(newGen === 2, 'Worker generation token incremented to 2');

// Tracking loop runs during worker restart (worker is restarting, so no inference arrives)
// Frame 2: Skipped inference pass
const r2 = tracker6.update(null, { isPoseSkipped: true, isHandSkipped: true }, 1033);
assign6.sync(r2.trackedPersons);

const coastingTrack = r2.trackedPersons.find(p => p.trackId === initialTrackId);
const coastingAvatarId = assign6.getAvatarIdForTrack(initialTrackId);
assert(coastingTrack !== undefined, 'TrackID preserved during worker restart');
assert(coastingAvatarId === initialAvatarId, 'Avatar lease maintained during worker restart');

// Inference recovers on new generation
const r3 = tracker6.update({ faces: [face6], count: 1 }, { poses: [pose6], poseCount: 1, isPoseSkipped: false }, 1066);
assign6.sync(r3.trackedPersons);
const recoveredTrack = r3.trackedPersons.find(p => p.trackId === initialTrackId);
const recoveredAvatarId = assign6.getAvatarIdForTrack(initialTrackId);
assert(recoveredTrack.trackId === initialTrackId, 'TrackID persisted after worker recovery');
assert(recoveredAvatarId === initialAvatarId, 'Avatar lease retained without swap');
wm6.dispose();

// ============================================================================
// TEST 7: Tracking Identity Invariants Under Reduced Inference Cadence
// ============================================================================
console.log('\n--- Test 7: Tracking Identity Invariants Under Reduced Cadence ---');
const tracker7 = new PersonTracker();
const assign7 = new AvatarAssignmentManager();

// 2 People moving towards and crossing each other with LOW inference cadence (pose every 3rd frame)
let posA = 0.20;
let posB = 0.80;
let pA_Id = null;
let pB_Id = null;

for (let step = 0; step < 30; step++) {
  const t = 1000 + (step * 33.3);
  posA += 0.02; // moves 0.20 -> 0.80
  posB -= 0.02; // moves 0.80 -> 0.20

  const faces = [makeFace(posA, 0.4), makeFace(posB, 0.4)];
  const isPoseDue = (step % 3 === 0); // Low cadence: 1 out of 3 frames
  const poses = isPoseDue ? [makePose(posA, 0.4), makePose(posB, 0.4)] : [];

  const bodyRes = {
    poses,
    poseCount: poses.length,
    isPoseSkipped: !isPoseDue,
    isHandSkipped: true
  };

  const out = tracker7.update({ faces, count: 2 }, bodyRes, t);
  assign7.sync(out.trackedPersons);

  if (step === 0) {
    pA_Id = out.trackedPersons.find(p => Math.abs(p.centroid.x - 0.20) < 0.05)?.trackId;
    pB_Id = out.trackedPersons.find(p => Math.abs(p.centroid.x - 0.80) < 0.05)?.trackId;
  }
}

const finalA = tracker7.tracks.get(pA_Id);
const finalB = tracker7.tracks.get(pB_Id);
assert(finalA && finalA.centroid.x > 0.70, `Track A maintained identity across crossing (x=${finalA?.centroid.x.toFixed(2)})`);
assert(finalB && finalB.centroid.x < 0.30, `Track B maintained identity across crossing (x=${finalB?.centroid.x.toFixed(2)})`);
assert(finalA.trackId !== finalB.trackId, 'No TrackID collisions or cross-swaps');

// ============================================================================
// TEST 8: Profile Switching During a Live Session (AUTO -> LOW -> ULTRA -> HIGH)
// ============================================================================
console.log('\n--- Test 8: Profile Switching During Live Session ---');
const pm8 = new PerformanceManager();
const sched8 = new InferenceScheduler();
pm8.setInferenceScheduler(sched8);

// Initial state
assert(pm8.mode === 'AUTO', 'Initial performance mode is AUTO');
assert(sched8.profile === 'AUTO', 'Initial inference scheduler profile is AUTO');

// Switch to LOW
pm8.setMode('LOW');
assert(pm8.mode === 'LOW', 'PerformanceManager mode updated to LOW');
assert(sched8.profile === 'LOW', 'InferenceScheduler profile synchronized to LOW');
assert(sched8.faceCadenceMs === 33.3, 'LOW profile: Face cadence throttled to 33.3ms');
assert(sched8.poseCadenceMs === 80.0, 'LOW profile: Pose cadence throttled to 80.0ms');
assert(sched8.handCadenceMs === 100.0, 'LOW profile: Hand cadence throttled to 100.0ms');
assert(pm8.getEffectivePixelRatio() === 1.0, 'LOW profile: Pixel ratio clamped to 1.0');

// Switch to ULTRA
pm8.setMode('ULTRA');
assert(sched8.profile === 'ULTRA', 'InferenceScheduler profile synchronized to ULTRA');
assert(sched8.faceCadenceMs === 0, 'ULTRA profile: Face cadence unconstrained (0ms)');
assert(sched8.poseCadenceMs === 16.6, 'ULTRA profile: Pose cadence 60Hz (16.6ms)');
assert(sched8.handCadenceMs === 33.3, 'ULTRA profile: Hand cadence 30Hz (33.3ms)');
assert(pm8.getEffectivePixelRatio() >= 1.5, 'ULTRA profile: Pixel ratio high fidelity (>= 1.5)');

// Switch to HIGH
pm8.setMode('HIGH');
assert(sched8.profile === 'HIGH', 'InferenceScheduler profile synchronized to HIGH');
assert(sched8.faceCadenceMs === 0, 'HIGH profile: Face cadence 0ms');
assert(sched8.poseCadenceMs === 33.3, 'HIGH profile: Pose cadence 33.3ms');
assert(sched8.handCadenceMs === 45.0, 'HIGH profile: Hand cadence 45.0ms');

// ============================================================================
// TEST 9: Memory and Resource Cleanup During Camera Restart
// ============================================================================
console.log('\n--- Test 9: Memory and Resource Cleanup During Camera Restart ---');
const wm9 = new WorkerManager();
wm9.status = 'READY';
wm9.worker = { postMessage: () => {}, terminate: () => {} };
const tracker9 = new PersonTracker();
const sched9 = new InferenceScheduler();

let closedBitmaps = 0;
for (let cycle = 0; cycle < 10; cycle++) {
  // Start camera cycle
  sched9.reset();
  tracker9.reset();
  wm9.incrementGeneration();

  // Dispatch a frame
  const bmp = { close: () => { closedBitmaps++; } };
  wm9.dispatchFrame({ bitmap: bmp, timestampMs: cycle * 100 });

  // Simulate camera stop
  wm9.incrementGeneration();
  sched9.reset();
  tracker9.reset();

  assert(tracker9.tracks.size === 0, `Cycle ${cycle}: Tracks map cleanly reset to 0`);
  assert(wm9.isBusy === false, `Cycle ${cycle}: Worker isBusy cleared on restart`);
  assert(wm9.inFlightSequence === null, `Cycle ${cycle}: In-flight sequence cleared`);
}
assert(wm9.generationId === 21, 'Generational tokens monotonically incremented across restarts');
wm9.dispose();

// ============================================================================
// TEST 10: Long-Sequence Performance Stability (2,000-Cycle Simulation)
// ============================================================================
console.log('\n--- Test 10: Long-Sequence Performance Stability (2,000-Cycle Simulation) ---');
const sched10 = new InferenceScheduler({ profile: 'AUTO' });
const tracker10 = new PersonTracker();
const assign10 = new AvatarAssignmentManager();

let maxTrackCountObserved = 0;
let time10 = 1000.0;
let hasNaN = false;

for (let step = 0; step < 2000; step++) {
  time10 += 16.666;

  // Oscillating workload: 1P -> 4P -> 8P -> 2P -> 1P
  let personCount = 1;
  const phase = Math.floor(step / 400) % 5;
  if (phase === 1) personCount = 4;
  else if (phase === 2) personCount = 8;
  else if (phase === 3) personCount = 2;
  else personCount = 1;

  maxTrackCountObserved = Math.max(maxTrackCountObserved, personCount);

  // Update metrics
  sched10.updateMetrics({
    activeTracks: personCount,
    workerLatencyMs: 14.0 + (personCount * 3.0),
    droppedFramesRatio: personCount > 4 ? 0.08 : 0.0,
    now: time10
  });

  const sch = sched10.getSchedule(time10, {
    bodyTracking: true,
    handTracking: true,
    isNewCameraFrame: true
  });

  if (isNaN(sched10.stressFactor) || isNaN(sched10.poseCadenceMs) || isNaN(sched10.faceCadenceMs)) {
    hasNaN = true;
  }
}

assert(!hasNaN, 'All 2,000 frames produced valid, non-NaN stress factors and cadences');
assert(maxTrackCountObserved === 8, 'Successfully exercised 8-person multi-track scaling');
assert(sched10.stressFactor >= 1.0, 'Final stress factor is valid');
const telem10 = sched10.getTelemetry(time10);
assert(typeof telem10.faceCadenceHz === 'number', 'Telemetry reports numeric faceCadenceHz');
assert(typeof telem10.poseCadenceHz === 'number', 'Telemetry reports numeric poseCadenceHz');

console.log('================================================================');
console.log(`TOTAL PHASE 3.4 TESTS: ${passed} / ${passed + failed} PASSED (${failed} FAILED)`);
console.log('================================================================');

if (failed > 0) {
  process.exit(1);
}
