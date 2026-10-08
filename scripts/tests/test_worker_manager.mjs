/**
 * test_worker_manager.mjs — Comprehensive Unit Tests for WorkerManager
 *
 * Tests deterministic behaviors:
 * 1. State machine & initial status
 * 2. Single-flight lock & frame dropping
 * 3. Generation invalidation (camera stop/switch/restart)
 * 4. Out-of-order result rejection
 * 5. Stall detection and recovery
 * 6. Controlled restart rate limiting
 * 7. Telemetry reporting
 * 8. Clean disposal
 */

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
console.log('RUNNING WORKER MANAGER UNIT TESTS');
console.log('======================================================');

// 1. Initial State
const wm = new WorkerManager({ stallTimeoutMs: 200 });
assert(wm.status === 'UNINITIALIZED', 'Initial status is UNINITIALIZED');
assert(wm.isBusy === false, 'Initial isBusy is false');
assert(wm.generationId === 1, 'Initial generationId is 1');
assert(wm.telemetry.droppedFrames === 0, 'Initial dropped frames is 0');

// 2. Dispatch when not ready
const mockBitmap1 = { close: () => { mockBitmap1.closed = true; } };
const dispatchedNotReady = wm.dispatchFrame({ bitmap: mockBitmap1, timestampMs: 1000 });
assert(dispatchedNotReady === false, 'Cannot dispatch frame when worker is not ready');
assert(mockBitmap1.closed === true, 'Transferred bitmap closed when dispatch fails');

// 3. Mock Ready State
wm.status = 'READY';
wm.worker = {
  postMessage: (msg, transfer) => {
    wm.worker.lastMessage = msg;
    wm.worker.lastTransfer = transfer;
  },
  terminate: () => { wm.worker.terminated = true; }
};

// 4. Successful Dispatch
const mockBitmap2 = { close: () => { mockBitmap2.closed = true; } };
const dispatchedOk = wm.dispatchFrame({
  bitmap: mockBitmap2,
  timestampMs: 1016,
  runFace: true,
  runPose: false,
  runHands: true
});
assert(dispatchedOk === true, 'Frame dispatched successfully when READY and IDLE');
assert(wm.isBusy === true, 'Worker marked isBusy = true after dispatch');
assert(wm.inFlightSequence === 1, 'inFlightSequence set to 1');
assert(wm.telemetry.dispatchedFrames === 1, 'Telemetry records 1 dispatched frame');

// 5. Single-Flight Lock & Frame Dropping
const mockBitmap3 = { close: () => { mockBitmap3.closed = true; } };
const dispatchedBusy = wm.dispatchFrame({ bitmap: mockBitmap3, timestampMs: 1033 });
assert(dispatchedBusy === false, 'Frame dropped because worker is already busy');
assert(mockBitmap3.closed === true, 'Dropped frame bitmap closed immediately');
assert(wm.telemetry.droppedFrames === 1, 'Telemetry droppedFrames incremented to 1');

// 6. Successful Ingestion of In-Flight Result
let receivedResult = null;
wm._onResult = (res) => { receivedResult = res; };

wm._handleDetectResult({
  sequenceNumber: 1,
  timestampMs: 1016,
  generationId: 1,
  faceResult: { count: 1 },
  poseResult: null,
  handResult: { count: 2 },
  timing: { totalWorkerMs: 12.5, faceInferMs: 8.0, poseInferMs: 0, handInferMs: 4.5 }
});

assert(wm.isBusy === false, 'Worker isBusy cleared after result ingestion');
assert(receivedResult !== null, 'Result delivered to onResult callback');
assert(receivedResult.faceResult.count === 1, 'Face result preserved');
assert(wm.telemetry.completedFrames === 1, 'Completed frames incremented to 1');
assert(wm.telemetry.workerComputeMs === 12.5, 'Telemetry workerComputeMs matches payload');

// 7. Generational Invalidation (Session / Camera Switch)
const oldGen = wm.generationId;
const newGen = wm.incrementGeneration();
assert(newGen === oldGen + 1, 'incrementGeneration increments token');
assert(wm.isBusy === false, 'incrementGeneration clears isBusy flag');

// Simulate a late arriving result from previous generation
let lateResultReceived = false;
wm._onResult = () => { lateResultReceived = true; };
wm._handleDetectResult({
  sequenceNumber: 2,
  timestampMs: 1050,
  generationId: oldGen, // OLD GENERATION!
  faceResult: { count: 1 }
});

assert(lateResultReceived === false, 'Late result from old generation discarded');
assert(wm.telemetry.staleResultsRejected === 1, 'staleResultsRejected incremented for old generation');

// 8. Out-of-Order Result Rejection
wm.lastProcessedSequenceNumber = 5;
let outOfOrderReceived = false;
wm._onResult = () => { outOfOrderReceived = true; };
wm._handleDetectResult({
  sequenceNumber: 4, // SEQUENCE 4 < 5!
  timestampMs: 1060,
  generationId: wm.generationId,
  faceResult: { count: 1 }
});

assert(outOfOrderReceived === false, 'Out-of-order sequence rejected');
assert(wm.telemetry.staleResultsRejected === 2, 'staleResultsRejected incremented for out-of-order');

// 9. Stall Detection & Recovery
wm.isBusy = true;
wm.inFlightSequence = 10;
wm._handleStall();
assert(wm.isBusy === false, 'isBusy cleared after stall recovery');
assert(wm.inFlightSequence === null, 'inFlightSequence cleared after stall recovery');
assert(wm.telemetry.stallRecoveryCount === 1, 'stallRecoveryCount incremented to 1');

// 10. Controlled Restart Limit (Prevents infinite restart loops)
wm._cachedConfig = { wasmPath: '/wasm' };
wm._restartCount = 3; // Maximum restarts reached
wm._handleStall();
assert(wm.status === 'ERROR', 'Worker marked ERROR when max restart limit is exceeded');

// 11. Disposal
wm.dispose();
assert(wm.status === 'TERMINATED', 'Status is TERMINATED after dispose');
assert(wm.worker === null, 'Worker reference cleared after dispose');

console.log('======================================================');
console.log(`TOTAL: ${passed} / ${passed + failed} PASSED (${failed} FAILED)`);
console.log('======================================================');

if (failed > 0) {
  process.exit(1);
}
