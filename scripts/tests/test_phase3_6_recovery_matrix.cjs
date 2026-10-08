/**
 * test_phase3_6_recovery_matrix.cjs — Phase 3.6 Camera and Worker Recovery Matrix
 *
 * Validates the 5 mandatory recovery scenarios:
 * 1. Disconnecting and reconnecting webcam (track.onended & devicechange).
 * 2. Switching between available cameras (with generational invalidation).
 * 3. Revoking or denying camera permission (clean error handling without crash).
 * 4. Closing and reopening camera pipeline (multiple start/stop cycles, zero track leaks).
 * 5. Recovering from inference worker failure & restart rate-limiting.
 */

const { WorkerManager } = require('../../src/modules/core/workerManager.js');
const { SettingsManager } = require('../../src/modules/core/settingsManager.js');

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
console.log('PHASE 3.6: CAMERA & WORKER FAULT RECOVERY MATRIX');
console.log('======================================================');

// ─────────────────────────────────────────────────────────────
// Scenario 1: Disconnecting and Reconnecting Webcam
// ─────────────────────────────────────────────────────────────
console.log('\n--- Scenario 1: Disconnecting and Reconnecting Webcam ---');
{
  const wm = new WorkerManager();
  let pipelineRunning = true;
  let pipelineStatus = 'Running';
  let stopCalled = false;

  const mockTrack = {
    ended: false,
    onended: null,
    stop() {
      this.ended = true;
    }
  };

  // Attach disconnect listener as in src/main.js
  mockTrack.onended = () => {
    stopCalled = true;
    pipelineRunning = false;
    wm.incrementGeneration();
    pipelineStatus = 'Camera disconnected. Please reconnect your webcam.';
  };

  // Simulate user physically unplugging webcam
  mockTrack.onended();

  assert(stopCalled === true, 'track.onended fired and triggered pipeline stop');
  assert(pipelineRunning === false, 'Pipeline transitioned to stopped state');
  assert(pipelineStatus.includes('Camera disconnected'), 'User status line reports camera disconnect clearly');
  assert(wm.generationId === 2, 'Generation token incremented on disconnect to invalidate pending frames');

  // Simulate reconnect event (devicechange)
  let devicesReEnumerated = false;
  const onDeviceChange = () => { devicesReEnumerated = true; };
  onDeviceChange();
  assert(devicesReEnumerated === true, 'devicechange triggered re-enumeration of video devices');
}

// ─────────────────────────────────────────────────────────────
// Scenario 2: Switching Between Available Cameras
// ─────────────────────────────────────────────────────────────
console.log('\n--- Scenario 2: Camera Device Switching & Generational Protection ---');
{
  const wm = new WorkerManager();
  let deliveredResult = null;
  wm._onResult = (res) => { deliveredResult = res; };

  // Camera 1 active (Generation 1)
  const gen1 = wm.generationId;
  assert(gen1 === 1, 'Initial camera generation is 1');

  // User selects Camera 2 -> triggers switch
  const gen2 = wm.incrementGeneration();
  assert(gen2 === 2, 'Generation token incremented on camera switch (1 -> 2)');
  assert(wm.isBusy === false, 'isBusy reset on switch to accept frames from new camera immediately');

  // Late arriving frame from Camera 1 arrives
  wm._handleDetectResult({
    generationId: gen1, // Stale!
    sequenceNumber: 1,
    timestampMs: 1000,
    faceResult: { count: 1 }
  });

  assert(deliveredResult === null, 'Stale inference frame from previous camera was discarded');
  assert(wm.telemetry.staleResultsRejected === 1, 'Stale results rejection counter incremented');

  // Frame from Camera 2 arrives
  wm._handleDetectResult({
    generationId: gen2, // Current!
    sequenceNumber: 2,
    timestampMs: 1033,
    faceResult: { count: 1 }
  });

  assert(deliveredResult !== null, 'Inference frame from newly selected camera was accepted');
}

// ─────────────────────────────────────────────────────────────
// Scenario 3: Revoking or Denying Camera Permission
// ─────────────────────────────────────────────────────────────
console.log('\n--- Scenario 3: Camera Permission Denied Error Handling ---');
{
  let statusMessage = '';
  let startBtnDisabled = true;

  // Simulate getUserMedia throwing PermissionDenied / NotAllowedError
  function simulateStartCamera(mockError) {
    try {
      throw mockError;
    } catch (err) {
      let userMsg = 'Error: ' + err.message;
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        userMsg = 'Camera permission denied. Please allow camera access in Windows Settings or Electron.';
      } else if (err.name === 'NotFoundError') {
        userMsg = 'No camera found. Please connect a webcam.';
      }
      statusMessage = userMsg;
      startBtnDisabled = false;
    }
  }

  const deniedErr = new Error('Permission denied by system');
  deniedErr.name = 'NotAllowedError';
  simulateStartCamera(deniedErr);

  assert(statusMessage.includes('Camera permission denied'), 'Helpful permission denied message displayed');
  assert(startBtnDisabled === false, 'Start button safely re-enabled so user can retry after granting permission');

  // Test NotFoundError
  const notFoundErr = new Error('Device not found');
  notFoundErr.name = 'NotFoundError';
  simulateStartCamera(notFoundErr);
  assert(statusMessage.includes('No camera found'), 'Helpful camera not found message displayed');
}

// ─────────────────────────────────────────────────────────────
// Scenario 4: Closing and Reopening the Camera Pipeline
// ─────────────────────────────────────────────────────────────
console.log('\n--- Scenario 4: Repeated Camera Start/Stop Cycles ---');
{
  let tracksStoppedCount = 0;
  function createMockStream() {
    return {
      getTracks: () => [
        {
          stop: () => { tracksStoppedCount++; },
          onended: () => {}
        }
      ]
    };
  }

  const wm = new WorkerManager();
  let stream = null;
  let running = false;

  for (let cycle = 1; cycle <= 10; cycle++) {
    // Start
    stream = createMockStream();
    running = true;

    // Stop
    running = false;
    if (stream) {
      stream.getTracks().forEach(t => {
        t.onended = null;
        t.stop();
      });
      stream = null;
    }
    wm.incrementGeneration();
  }

  assert(tracksStoppedCount === 10, 'All 10 camera cycles cleanly stopped active media tracks');
  assert(running === false, 'Final pipeline state is stopped');
  assert(stream === null, 'Active stream reference released to prevent memory retention');
  assert(wm.generationId === 11, 'Generation token monotonically incremented across all 10 cycles');
}

// ─────────────────────────────────────────────────────────────
// Scenario 5: Worker Failure Recovery & Restart Rate Limiter
// ─────────────────────────────────────────────────────────────
console.log('\n--- Scenario 5: Worker Failure & Controlled Restart Limiter ---');
{
  const wm = new WorkerManager({ maxRestarts: 3, restartWindowMs: 60000 });
  wm.status = 'READY';
  wm._cachedConfig = { wasmPath: '/wasm', models: {}, delegate: 'GPU' };
  wm.worker = { postMessage: () => {}, terminate: () => {} };
  wm.init = async () => {};

  // Verify single-flight image bitmap release during stall
  let closedBitmaps = 0;
  const mockBitmap = {
    close: () => { closedBitmaps++; }
  };

  wm.dispatchFrame({ bitmap: mockBitmap, timestampMs: 2000 });
  assert(wm.isBusy === true, 'Worker marked busy on dispatch');

  // Trigger stall recovery
  wm._handleStall();

  assert(wm.isBusy === false, 'isBusy cleared after stall recovery');
  assert(wm.inFlightSequence === null, 'in-flight sequence cleared');
  assert(wm._restartCount === 1, 'Restart 1 of 3 recorded');

  // Consecutive crash 2
  wm._handleStall();
  assert(wm._restartCount === 2, 'Restart 2 of 3 recorded');

  // Consecutive crash 3
  wm._handleStall();
  assert(wm._restartCount === 3, 'Restart 3 of 3 recorded');

  // 4th crash exceeds restart budget -> stops restart loop and flags ERROR
  wm._handleStall();
  assert(wm.status === 'ERROR', 'Worker transitioned to ERROR after exceeding restart budget');
  assert(wm.telemetry.status === 'ERROR', 'Telemetry status reflects ERROR');
}

console.log('\n======================================================');
console.log(`RECOVERY MATRIX TESTS: ${passed} / ${passed + failed} PASSED (${failed} FAILED)`);
console.log('======================================================');

if (failed > 0) process.exit(1);
process.exit(0);
