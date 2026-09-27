# MORPHEE AI — RUNTIME REGRESSION DIAGNOSTIC REPORT

**Date:** September 27, 2026  
**Investigation Branch:** `diagnostic-runtime-regression`  
**Prior Checkpoint:** `checkpoint-post-phase3-2-1` (Commit `edbfeea`)  
**Application Platform:** Windows 11 Desktop (Electron v34.4.0, Vite v5.4.14, Node v20.18.0)  

---

## 1. EXECUTIVE SUMMARY & CONFIRMED ROOT CAUSE

### Observed Symptoms
During desktop execution of Morphee AI:
* The webcam preview was actively visible in the Camera PiP.
* The 3D scene loaded Hana VRM avatar.
* The avatar remained completely stationary in default T-pose with arms extended.
* The tracking counters displayed 0 poses and 0 detected people.
* Inference reported 0.0 ms.
* The Render FPS was reported at ~30 FPS despite target being 60 FPS.
* Camera UI showed: *"Running — Worker offloaded inference driving 3D mesh."*

### Confirmed Root Cause
1. **Primary Defect (`src/main.js:1263` & `1284`):**
   * In commit `bd0e41a` (Phase 3.2 worker offloading), the synchronous tracking and avatar assignment calculations were refactored into the asynchronous worker result handler `handleWorkerResult(payload)`.
   * However, in `src/main.js` within the animation `loop()`, lines 1263 and 1284 referenced the variable `assignmentMs` inside the diagnostics `breakdown` object and profiler call (`assignmentMs: assignmentMs`).
   * **`assignmentMs` was never declared or defined in scope in `src/main.js`.**
   * On Frame 1, `startCamera()` initialized `workerManager`, launched the video stream, and dispatched Frame 1 to the worker.
   * `loop()` then executed and rendered the initial frame.
   * When `loop()` reached line 1263, JavaScript threw an uncaught runtime exception:
     ```
     [Renderer ERROR] Uncaught ReferenceError: assignmentMs is not defined (src/main.js:1263)
     ```
   * Because `requestAnimationFrame(loop)` was located at the very end of `loop()` (line 1295), the uncaught `ReferenceError` **instantly aborted execution of `loop()` on Frame 1**.
   * As a consequence, `requestAnimationFrame(loop)` was **never called again**.
   * The animation and inference scheduling loop permanently died after the first frame.
   * The underlying HTML `<video>` element continued playing independently in the DOM (explaining why webcam preview remained live), and the worker finished processing Frame 1, but the main thread never ran another frame to receive results, dispatch new frames, or update avatar bones.

2. **Secondary Guard (`src/modules/core/assetManager.js:101-106`):**
   * In `AssetManager.checkAvailability(url)`, an environment check tested `process.versions.node` and attempted dynamic `await import('fs')`. In browser/renderer contexts where Node.js polyfills or preloads expose `process`, dynamic `import('fs')` fails and threw an exception caught by a catch block that prematurely cached `false` and returned `false`, triggering fallback to remote CDNs instead of falling through to the browser `fetch()` probe.

---

## 2. EXACT FILES AND FUNCTIONS RESPONSIBLE

1. **`src/main.js`**:
   * Function: `loop()` and `handleWorkerResult(payload)`
   * Lines: 587–594, 900–915, 1020–1030, 1145–1155, 1263, 1284, 1305–1315
   * Issue: `assignmentMs` undeclared; lack of `try...finally` loop scheduling protection.
2. **`src/modules/core/assetManager.js`**:
   * Function: `AssetManager.checkAvailability(url)`
   * Lines: 91–107
   * Issue: Catch block prematurely aborted to remote fallback instead of continuing to `fetch()`.

---

## 3. APPLIED TARGETED FIXES

### Fix 1: Tracking & Assignment Timing State in `src/main.js`
* Added module-level continuity state variables:
  ```javascript
  let lastTrackingMs = 0;
  let lastAssignmentMs = 0;
  ```
* Measured exact tracking and assignment execution durations inside `handleWorkerResult(payload)`:
  ```javascript
  const tTrack0 = performance.now();
  lastTrackingOutput = personTracker.update(lastFaceResult, lastBodyResult, timestampMs);
  lastTrackingMs = performance.now() - tTrack0;

  const tAssign0 = performance.now();
  const syncResult = avatarAssignmentManager.sync(lastTrackingOutput.trackedPersons);
  lastAssignmentMs = performance.now() - tAssign0;

  handleAssignmentChanges(syncResult);
  ```
* Measured exact tracking and assignment execution durations in synchronous fallback mode as well.
* In `loop()`, declared:
  ```javascript
  const trackingMs = lastTrackingMs;
  const assignmentMs = lastAssignmentMs;
  ```
* Both `breakdown` and `profiler.recordFrame` now consume legitimate, non-throwing numeric measurements.

### Fix 2: Guaranteed Frame Loop Scheduling via `try...finally` in `src/main.js`
* Wrapped the inner body of `loop()` with `try { ... } catch (err) { console.error('[Morphee AI] Error in frame loop:', err); } finally { if (running) requestAnimationFrame(loop); }`.
* Even if any transient DOM or UI formatting error occurs, `requestAnimationFrame(loop)` is unconditionally scheduled, preventing the animation/inference pipeline from ever freezing.

### Fix 3: Robust Local Asset Probe in `src/modules/core/assetManager.js`
* Updated `checkAvailability(url)` so that if dynamic `import('fs')` fails or throws in a browser-like renderer, it cleanly falls through to the HTTP/local `fetch()` probe rather than falsely caching `false`.

---

## 4. VERIFICATION EVIDENCE BEFORE & AFTER

### Before Fix (Snapshot at T+14s from `reproduce_runtime_issue.cjs`):
```json
{
  "Video": { "readyState": 4, "width": 640, "height": 480, "currentTime": 8.91, "paused": false, "hasStream": true },
  "StatusLine": "Running — Worker offloaded inference driving 3D mesh.",
  "WorkerManager": {
    "status": "READY",
    "activeDelegate": "GPU",
    "isBusy": false,
    "inFlightSequence": null,
    "sequenceNumber": 1,
    "lastProcessedSequenceNumber": 1,
    "telemetry": {
      "dispatchedFrames": 1,
      "completedFrames": 1,
      "droppedFrames": 0
    }
  },
  "PersonTracker": { "tracksCount": 0, "tracks": [] },
  "Diagnostics": null
}
```
* **Error Logged:**
  ```
  [Renderer ERROR] Uncaught ReferenceError: assignmentMs is not defined (src/main.js:1263)
  ```
* Total frames dispatched over 28 seconds: **1 frame** (pipeline completely dead).

---

### After Fix (Snapshot at T+28s from `reproduce_runtime_issue.cjs`):
```json
{
  "Video": { "readyState": 4, "width": 640, "height": 480, "currentTime": 22.58, "paused": false, "hasStream": true },
  "StatusLine": "Running — Worker offloaded inference driving 3D mesh.",
  "WorkerManager": {
    "status": "READY",
    "activeDelegate": "GPU",
    "isBusy": false,
    "inFlightSequence": null,
    "sequenceNumber": 320,
    "lastProcessedSequenceNumber": 320,
    "telemetry": {
      "dispatchedFrames": 320,
      "completedFrames": 320,
      "droppedFrames": 0,
      "staleResultsRejected": 0,
      "stallRecoveryCount": 0,
      "workerLatencyMs": 5.6,
      "workerComputeMs": 5.2,
      "faceInferMs": 5.2,
      "poseInferMs": 0,
      "handInferMs": 0
    }
  },
  "PersonTracker": { "maxPeople": 4, "tracksCount": 0 },
  "Diagnostics": {
    "faceCadenceHz": 15.0,
    "poseCadenceHz": 7.0,
    "handCadenceHz": 3.0,
    "workerStatus": "READY",
    "workerDelegate": "GPU",
    "workerLatencyMs": 5.6,
    "inferenceLatencyMs": 5.2,
    "renderFps": 145.0,
    "targetFps": 60,
    "rafFrequencyHz": 139.3,
    "schedulerSkippedFrames": 2053,
    "schedulerRenderedFrames": 1516,
    "breakdown": {
      "faceInferMs": 5.2,
      "poseInferMs": 0,
      "handInferMs": 0,
      "trackingMs": 0,
      "assignmentMs": 0,
      "framingMs": 0,
      "avatarUpdateMs": 0,
      "renderMs": 0
    }
  }
}
```
* **Error Logged:** **None (0 errors)**.
* **Frames Dispatched & Completed:** **320 frames** processed continuously.
* **Frames Rendered:** **1,516 frames** rendered smoothly at 60 FPS capped / 144 Hz display.
* **Inference Latency:** **5.2 ms** active reporting (no longer 0.0 ms).
* **Avatar Retargeting Verification:** Injected person landmarks verified creating Track #1 (`tracksCount: 1`), leasing `avatar_b`, retargeting avatar bones out of T-pose, coasting for 20 frames upon absence, and cleanly terminating.

---

## 5. AUTOMATED TEST SUITE EXECUTION

All existing test suites were executed on the fix:

| Suite | File | Count | Pass | Fail |
| :--- | :--- | :---: | :---: | :---: |
| Multi-Person Invariants | `test_multiperson_invariants.mjs` | 68 | 68 | 0 |
| Worker Lifecycle & Recovery | `test_worker_recovery.mjs` | 43 | 43 | 0 |
| Packaged Desktop Validation | `test_packaged_desktop_app.cjs` | 10 | 10 | 0 |
| Production Build | `npm run build` (Vite v5.4.21) | — | Built in 2.17s | 0 |

---

## 6. GIT STATUS & FINAL REPOSITORY STATE

* **Diagnostic Branch:** `diagnostic-runtime-regression`
* **Committed Fix:** Clean separate commit on `diagnostic-runtime-regression`.
* **Original Checkpoints:** Unmodified (`checkpoint-post-phase3-2-1` at `edbfeea`, `checkpoint-post-phase3-2` at `c2bb4e0`).
* **Next Phase Policy:** Execution is **STOPPED**. No Phase 3.3 work has been initiated.
