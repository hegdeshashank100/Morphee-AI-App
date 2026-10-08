import { InferenceScheduler, HAND_PRESENCE_STATE } from '../../src/modules/core/inferenceScheduler.js';

let passed = 0;
let failed = 0;

function assert(condition, testName) {
  if (condition) {
    console.log(`[PASS] ${testName}`);
    passed++;
  } else {
    console.error(`[FAIL] ${testName}`);
    failed++;
  }
}

console.log('======================================================');
console.log('RUNNING INFERENCE SCHEDULER & HAND GATING UNIT TESTS');
console.log('======================================================');

// ── TEST GROUP A: Inference Scheduling & Cadence Independence ──

const scheduler = new InferenceScheduler({
  faceCadenceMs: 0,       // Every frame
  poseCadenceMs: 33.3,    // ~30Hz
  handCadenceMs: 50.0,    // ~20Hz
  handProbeIntervalMs: 350,// Probe when absent
  handGracePeriodMs: 600,
  staleHandThresholdMs: 500
});

// Test A1: First camera frame schedules Face and Pose
let s0 = scheduler.getSchedule(1000, {
  isNewCameraFrame: true,
  bodyTracking: true,
  handTracking: true,
  trackedPersons: []
});
assert(s0.face === true, 'First frame: Face scheduled immediately');
assert(s0.pose === true, 'First frame: Pose scheduled immediately');
assert(s0.isHandSkipped === true || s0.hands === false, 'First frame: Heavy models staggered/interleaved to prevent 42ms stall');

scheduler.recordFaceResult(1000, {}, 15);
scheduler.recordPoseResult(1000, {}, 8);

// Test A2: Frame 16ms later (Face due, Pose NOT due yet because 16ms < 33.3ms)
let s1 = scheduler.getSchedule(1016.6, {
  isNewCameraFrame: true,
  bodyTracking: true,
  handTracking: true,
  trackedPersons: []
});
assert(s1.face === true, '16ms later: Face due again (faceCadenceMs=0)');
assert(s1.pose === false, '16ms later: Pose NOT due yet (elapsed 16.6ms < 33.3ms)');
assert(s1.isPoseSkipped === true, '16ms later: Pose marked skipped');

// Test A3: Frame without new camera frame skips everything
let sNoCam = scheduler.getSchedule(1020, {
  isNewCameraFrame: false,
  bodyTracking: true,
  handTracking: true
});
assert(sNoCam.face === false && sNoCam.pose === false && sNoCam.hands === false, 'Camera not ready: all inference skipped');
assert(sNoCam.reason === 'no_new_camera_frame', 'Reason correctly identified as no_new_camera_frame');

// Test A4: Concurrency Guard prevents queuing
scheduler.setBusy(true);
let sBusy = scheduler.getSchedule(1033.3, { isNewCameraFrame: true, bodyTracking: true, handTracking: true });
assert(sBusy.face === false && sBusy.pose === false && sBusy.hands === false, 'Inference busy: frame dropped without queue accumulation');
assert(sBusy.reason === 'inference_busy', 'Reason correctly identified as inference_busy');
scheduler.setBusy(false);

// Test A5: Missed deadline / large stall handles cleanly without burst
let sStall = scheduler.getSchedule(2000, { isNewCameraFrame: true, bodyTracking: true, handTracking: true });
assert(sStall.face === true, 'Stall recovery: Face runs immediately');
scheduler.recordFaceResult(2000, {}, 15);

// ── TEST GROUP B: Hand-Presence Gating State Machine ──

const track1 = {
  trackId: 1,
  state: 'TRACKED',
  pose: {
    landmarks: [
      { x: 0.5, y: 0.2, visibility: 0.99 }, // 0: nose
      ...new Array(14).fill({ x: 0.5, y: 0.5, visibility: 0.9 }),
      { x: 0.4, y: 0.6, visibility: 0.85 }, // 15: left wrist (IN VIEW)
      { x: 0.6, y: 0.6, visibility: 0.85 }  // 16: right wrist (IN VIEW)
    ]
  },
  hands: []
};

// Test B1: Both wrists in camera view -> OCCLUDED / PROBING
let presenceB1 = scheduler.evaluateHandPresence([track1], 3000);
assert(presenceB1 === HAND_PRESENCE_STATE.OCCLUDED || presenceB1 === HAND_PRESENCE_STATE.PRESENT,
  'Wrists in camera view evaluated as active presence (OCCLUDED/PRESENT)');

// Test B2: Hands actively detected -> PRESENT
track1.hands = [{ landmarks: new Array(21).fill({ x: 0.5, y: 0.5, z: 0 }) }];
scheduler.recordHandResult(3000, { landmarks: [track1.hands[0].landmarks] }, 12);
let presenceB2 = scheduler.evaluateHandPresence([track1], 3000);
assert(presenceB2 === HAND_PRESENCE_STATE.PRESENT, 'Hands actively detected -> PRESENT');

// Test B3: One wrist in view, other wrist off camera -> Still PRESENT
track1.pose.landmarks[15] = { x: -0.2, y: 0.5, visibility: 0.1 }; // left wrist off-screen
track1.pose.landmarks[16] = { x: 0.6, y: 0.7, visibility: 0.88 }; // right wrist in view
let presenceB3 = scheduler.evaluateHandPresence([track1], 3100);
assert(presenceB3 === HAND_PRESENCE_STATE.PRESENT, 'One wrist in view remains PRESENT');

// Test B4: Both wrists leave camera view -> Hysteresis grace period maintains state
track1.hands = []; // no hands detected
track1.pose.landmarks[15] = { x: -0.2, y: 1.5, visibility: 0.1 }; // off-screen
track1.pose.landmarks[16] = { x: 1.3, y: 1.5, visibility: 0.1 };  // off-screen

// At t = 3200 (200ms after last detection < 600ms grace period)
let presenceGrace = scheduler.evaluateHandPresence([track1], 3200);
assert(presenceGrace === HAND_PRESENCE_STATE.PRESENT || presenceGrace === HAND_PRESENCE_STATE.OCCLUDED,
  'During grace period (200ms < 600ms), presence is maintained by hysteresis');

// At t = 3700 (700ms after last detection > 600ms grace period)
let presenceAbsent = scheduler.evaluateHandPresence([track1], 3700);
assert(presenceAbsent === HAND_PRESENCE_STATE.ABSENT,
  'After grace period expires, hands outside camera view drop to ABSENT');

// Test B5: Verification Probe Cadence when ABSENT
// Record that hands ran/probed at 3700
scheduler.recordHandResult(3700, { landmarks: [] }, 10);

// Hand cadence is normally 50ms, but when ABSENT it must probe only every 350ms
// At t = 3750 (50ms after probe):
let schedAbsent1 = scheduler.getSchedule(3750, { isNewCameraFrame: true, handTracking: true, bodyTracking: false, trackedPersons: [track1] });
assert(schedAbsent1.hands === false, 'When ABSENT, hands NOT scheduled at 50ms (throttled to 350ms probe)');

// At t = 4055 (355ms after probe):
let schedProbe = scheduler.getSchedule(4055, { isNewCameraFrame: true, handTracking: true, bodyTracking: false, trackedPersons: [track1] });
assert(schedProbe.hands === true, 'When ABSENT, periodic verification probe fires at 350ms interval');
scheduler.recordHandResult(4055, { landmarks: [] }, 10);

// Test B6: Hands re-entering camera view triggers immediate presence
track1.pose.landmarks[15] = { x: 0.35, y: 0.55, visibility: 0.92 }; // left wrist back in frame
let presenceReenter = scheduler.evaluateHandPresence([track1], 4110);
assert(presenceReenter === HAND_PRESENCE_STATE.OCCLUDED || presenceReenter === HAND_PRESENCE_STATE.PRESENT,
  'Hands re-entering camera view immediately restores presence state');

// ── TEST GROUP C: Multi-Person Independence & Stale Result Safety ──

const track2 = {
  trackId: 2,
  state: 'TRACKED',
  pose: {
    landmarks: [
      ...new Array(15).fill({ x: 0.8, y: 0.5, visibility: 0.9 }),
      { x: -0.5, y: 1.5, visibility: 0.05 }, // wrists off-screen
      { x: -0.5, y: 1.5, visibility: 0.05 }
    ]
  },
  hands: []
};

// Track 1 has wrists on screen, Track 2 has wrists off-screen
let multiPresence = scheduler.evaluateHandPresence([track1, track2], 4200);
assert(multiPresence === HAND_PRESENCE_STATE.OCCLUDED || multiPresence === HAND_PRESENCE_STATE.PRESENT,
  'Multi-person: If ANY person has hands in frame, global inference runs');

// Test C2: Freshness & Stale detection
assert(scheduler.isHandStale(4155) === false, 'Recently probed hands are not stale (age 100ms < 500ms)');
assert(scheduler.isHandStale(4600) === true, 'Old hands after 500ms threshold are marked stale (age 545ms > 500ms)');

// Test C3: Generation reset on mode change
const prevGen = scheduler.generation;
scheduler.reset();
assert(scheduler.generation === prevGen + 1, 'Generation token incremented on scheduler reset');
assert(scheduler.globalHandPresence === HAND_PRESENCE_STATE.ABSENT, 'Scheduler reset clears presence to ABSENT');

// Test C4: Telemetry output
scheduler.recordFaceResult(6000, {}, 14);
scheduler.recordPoseResult(6000, {}, 7);
scheduler.recordHandResult(6000, { landmarks: [] }, 11);
const telem = scheduler.getTelemetry(6000);
assert(typeof telem.faceCadenceHz === 'number', 'Telemetry reports numeric faceCadenceHz');
assert(typeof telem.handCadenceHz === 'number', 'Telemetry reports numeric handCadenceHz');
assert(typeof telem.globalHandPresence === 'string', 'Telemetry reports globalHandPresence string');
assert(telem.totalFaceCalls > 0 && telem.totalPoseCalls > 0, 'Telemetry tracks cumulative model calls');

console.log('======================================================');
console.log(`TOTAL: ${passed} / ${passed + failed} PASSED (${failed} FAILED)`);
console.log('======================================================');

if (failed > 0) process.exit(1);
else process.exit(0);
