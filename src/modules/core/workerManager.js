/**
 * WorkerManager — Offloaded MediaPipe Inference Coordinator for Morphee AI
 *
 * ARCHITECTURAL ROLE:
 * Offloads synchronous MediaPipe Tasks Vision inference (Face, Pose, Hands) from
 * the Electron renderer's main thread to a dedicated Web Worker.
 *
 * CONSTRAINTS & GUARANTEES:
 * 1. Single-Flight / Bounded Latest-Frame Policy: At most 1 frame in flight. No unbounded queues.
 * 2. Monotonic Ordering & Generation Safety: Out-of-order or stale results from previous sessions are discarded.
 * 3. Transferable ImageBitmap: Zero-copy GPU buffer transfer to worker; explicit release via .close().
 * 4. Automatic GPU -> CPU Fallback: Truthful delegate detection without false GPU reporting.
 * 5. Stall Recovery: Unresponsive worker timeout recovery without uncontrolled restart loops.
 */

export class WorkerManager {
  /**
   * @param {object} options
   * @param {Function} [options.onResult] - Callback when fresh inference results arrive
   * @param {Function} [options.onError] - Callback on worker errors
   * @param {number} [options.stallTimeoutMs=2000] - In-flight stall timeout in ms for steady state
   * @param {number} [options.warmupTimeoutMs=8000] - Initial frame warmup timeout in ms
   */
  constructor(options = {}) {
    this._onResult = options.onResult || null;
    this._onError = options.onError || null;
    this._stallTimeoutMs = options.stallTimeoutMs || 2000;
    this._warmupTimeoutMs = options.warmupTimeoutMs ?? (options.stallTimeoutMs ? options.stallTimeoutMs : 8000);
    this._isWarmedUp = false;
    this._consecutiveCompletedFrames = 0;

    this.worker = null;
    this.status = 'UNINITIALIZED'; // 'UNINITIALIZED' | 'INITIALIZING' | 'GPU_WARMUP' | 'READY' | 'ERROR' | 'TERMINATED'
    this.activeDelegate = 'GPU';

    // Generational & sequence counters
    this.generationId = 1;
    this.sequenceNumber = 0;
    this.lastProcessedSequenceNumber = 0;

    // Concurrency / In-Flight state
    this.isBusy = false;
    this.inFlightSequence = null;
    this.inFlightTimestamp = null;
    this.inFlightDispatchTime = null;
    this._stallTimer = null;

    // Controlled restart limiter (prevents infinite restart loops)
    this._restartCount = 0;
    this._lastRestartMs = 0;
    this._maxRestarts = 3;
    this._restartWindowMs = 60000;

    // Rolling 1-second drop ratio tracking
    this._recentDispatched = 0;
    this._recentDropped = 0;
    this._lastRateResetTime = 0;
    this._recentDroppedRatio = 0.0;

    // Telemetry
    this.telemetry = {
      status: 'UNINITIALIZED',
      activeDelegate: 'GPU',
      generationId: 1,
      inFlightSequence: null,
      roundTripMs: 0,
      workerComputeMs: 0,
      faceInferMs: 0,
      poseInferMs: 0,
      handInferMs: 0,
      lastFaceInferMs: 0,
      lastPoseInferMs: 0,
      lastHandInferMs: 0,
      ipcOverheadMs: 0,
      bitmapCreationMs: 0,
      dispatchedFrames: 0,
      completedFrames: 0,
      droppedFrames: 0,
      staleResultsRejected: 0,
      stallRecoveryCount: 0
    };

    // Stored config for auto-reinit
    this._cachedConfig = null;
  }

  /**
   * Initializes the inference worker with local WASM and task models.
   * @param {object} config
   * @param {string} config.wasmPath
   * @param {{face: string, pose: string, hand: string}} config.models
   * @param {'GPU'|'CPU'} [config.delegate='GPU']
   * @param {number} [config.maxPeople=4]
   * @returns {Promise<{activeDelegate: string}>}
   */
  async init(config) {
    this._cachedConfig = { ...config };
    this.status = 'INITIALIZING';
    this.telemetry.status = 'INITIALIZING';

    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // ignore
      }
      this.worker = null;
    }

    return new Promise((resolve, reject) => {
      try {
        this.worker = new Worker(
          new URL('../../workers/inferenceWorker.js', import.meta.url),
          { type: 'module' }
        );

        const initTimeout = setTimeout(() => {
          this.status = 'ERROR';
          this.telemetry.status = 'ERROR';
          reject(new Error('Worker initialization timed out after 30 seconds'));
        }, 30000);

        this.worker.onmessage = (e) => {
          const { type, payload } = e.data || {};

          if (type === 'STATUS') {
            if (payload && payload.status) {
              this.status = payload.status;
              this.telemetry.status = payload.status;
            }
          } else if (type === 'INIT_SUCCESS') {
            clearTimeout(initTimeout);
            this.status = 'READY';
            this.activeDelegate = payload.delegate || 'GPU';
            this.telemetry.status = 'READY';
            this.telemetry.activeDelegate = this.activeDelegate;
            if (payload.timing) {
              this.telemetry.initTiming = payload.timing;
            }
            this._isWarmedUp = (this.activeDelegate !== 'GPU') || (payload.timing && payload.timing.warmupMs > 0);
            this._consecutiveCompletedFrames = 0;
            this._setupMessageHandler();
            resolve({ activeDelegate: this.activeDelegate, timing: payload.timing });
          } else if (type === 'INIT_ERROR') {
            clearTimeout(initTimeout);
            this.status = 'ERROR';
            this.telemetry.status = 'ERROR';
            reject(new Error(payload.error || 'Worker initialization failed'));
          }
        };

        this.worker.onerror = (err) => {
          clearTimeout(initTimeout);
          this.status = 'ERROR';
          this.telemetry.status = 'ERROR';
          reject(new Error(`Worker fatal error: ${err.message}`));
        };

        this.worker.postMessage({
          type: 'INIT',
          payload: {
            wasmPath: config.wasmPath,
            models: config.models,
            delegate: config.delegate || 'GPU',
            maxPeople: config.maxPeople || 4
          }
        });
      } catch (err) {
        this.status = 'ERROR';
        this.telemetry.status = 'ERROR';
        reject(err);
      }
    });
  }

  /**
   * Internal message handler for normal runtime operations.
   * @private
   */
  _setupMessageHandler() {
    if (!this.worker) return;

    this.worker.onmessage = (e) => {
      const { type, payload } = e.data || {};

      if (type === 'DETECT_RESULT') {
        this._handleDetectResult(payload);
      } else if (type === 'DETECT_ERROR') {
        this._handleDetectError(payload);
      } else if (type === 'OPTIONS_UPDATED') {
        // Options update acknowledged
      }
    };

    this.worker.onerror = (err) => {
      console.error('[WorkerManager] Uncaught worker error:', err);
      if (this._onError) this._onError(err);
      this._handleStall();
    };
  }

  /**
   * Dispatches a video frame ImageBitmap to the worker if worker is ready and not busy.
   * Enforces single-flight lock and bounded latest-frame policy.
   *
   * @param {object} params
   * @param {ImageBitmap} params.bitmap - Transferable ImageBitmap
   * @param {number} params.timestampMs - Observation timestamp
   * @param {boolean} [params.runFace=true]
   * @param {boolean} [params.runPose=true]
   * @param {boolean} [params.runHands=true]
   * @returns {boolean} True if dispatched, False if dropped/busy
   */
  dispatchFrame({ bitmap, timestampMs, runFace = true, runPose = true, runHands = true, bitmapCreationMs = 0 }) {
    if (bitmapCreationMs > 0) {
      this.telemetry.bitmapCreationMs = bitmapCreationMs;
    }
    const now = performance.now();
    if (this._lastRateResetTime === 0 || (now - this._lastRateResetTime >= 1000)) {
      const total = this._recentDispatched + this._recentDropped;
      this._recentDroppedRatio = total > 0 ? (this._recentDropped / total) : 0;
      this._recentDispatched = 0;
      this._recentDropped = 0;
      this._lastRateResetTime = now;
    }

    if (this.status !== 'READY' || !this.worker) {
      this._recentDropped++;
      if (bitmap && typeof bitmap.close === 'function') {
        try { bitmap.close(); } catch { /* ignore */ }
      }
      return false;
    }

    // Single-Flight guard: Drop frame if previous inference is still in-flight
    if (this.isBusy) {
      this.telemetry.droppedFrames++;
      this._recentDropped++;
      if (bitmap && typeof bitmap.close === 'function') {
        try { bitmap.close(); } catch { /* ignore */ }
      }
      return false;
    }

    const seq = ++this.sequenceNumber;
    this.isBusy = true;
    this.inFlightSequence = seq;
    this.inFlightTimestamp = timestampMs;
    this.inFlightDispatchTime = performance.now();
    this.telemetry.inFlightSequence = seq;
    this.telemetry.dispatchedFrames++;
    this._recentDispatched++;

    // Arm stall watchdog timer
    this._armStallTimer();

    try {
      this.worker.postMessage(
        {
          type: 'DETECT',
          payload: {
            bitmap,
            sequenceNumber: seq,
            timestampMs,
            generationId: this.generationId,
            runFace,
            runPose,
            runHands
          }
        },
        [bitmap] // Transfer ownership zero-copy!
      );
      return true;
    } catch (err) {
      console.error('[WorkerManager] Failed to postMessage to worker:', err);
      this._clearStallTimer();
      this.isBusy = false;
      this.inFlightSequence = null;
      if (bitmap && typeof bitmap.close === 'function') {
        try { bitmap.close(); } catch { /* ignore */ }
      }
      return false;
    }
  }

  /**
   * Processes a successful inference result from the worker.
   * @private
   */
  _handleDetectResult(payload) {
    this._clearStallTimer();
    const now = performance.now();
    const roundTripMs = this.inFlightDispatchTime ? (now - this.inFlightDispatchTime) : 0;

    this.isBusy = false;
    this.inFlightSequence = null;
    this.telemetry.inFlightSequence = null;

    // 1. Generation Guard: Discard results from old sessions / restarts
    if (payload.generationId !== this.generationId) {
      this.telemetry.staleResultsRejected++;
      return;
    }

    // 2. Monotonic Sequence Guard: Discard out-of-order results
    if (payload.sequenceNumber <= this.lastProcessedSequenceNumber) {
      this.telemetry.staleResultsRejected++;
      return;
    }
    this.lastProcessedSequenceNumber = payload.sequenceNumber;
    this.telemetry.completedFrames++;
    this._consecutiveCompletedFrames++;
    if (this._consecutiveCompletedFrames >= 3) {
      this._isWarmedUp = true;
    }

    // Update telemetry
    this.telemetry.roundTripMs = roundTripMs;
    if (payload.timing) {
      this.telemetry.workerComputeMs = payload.timing.totalWorkerMs || 0;
      this.telemetry.faceInferMs = payload.timing.faceInferMs || 0;
      this.telemetry.poseInferMs = payload.timing.poseInferMs || 0;
      this.telemetry.handInferMs = payload.timing.handInferMs || 0;

      // Keep track of the most recent active model timings so interleaved models do not flicker to 0
      if (payload.timing.faceInferMs > 0) this.telemetry.lastFaceInferMs = payload.timing.faceInferMs;
      if (payload.timing.poseInferMs > 0) this.telemetry.lastPoseInferMs = payload.timing.poseInferMs;
      if (payload.timing.handInferMs > 0) this.telemetry.lastHandInferMs = payload.timing.handInferMs;
    }
    this.telemetry.ipcOverheadMs = Math.max(0, roundTripMs - this.telemetry.workerComputeMs);

    // Forward to callback
    if (this._onResult) {
      this._onResult({
        sequenceNumber: payload.sequenceNumber,
        timestampMs: payload.timestampMs,
        faceResult: payload.faceResult,
        poseResult: payload.poseResult,
        handResult: payload.handResult,
        timing: payload.timing,
        roundTripMs
      });
    }
  }

  /**
   * Handles inference error response from worker.
   * @private
   */
  _handleDetectError(payload) {
    this._clearStallTimer();
    this.isBusy = false;
    this.inFlightSequence = null;
    this.telemetry.inFlightSequence = null;
    console.warn('[WorkerManager] Worker reported detection error:', payload.error);
    if (this._onError) this._onError(new Error(payload.error));
  }

  /**
   * Arms a stall detection timer for the currently in-flight frame.
   * Uses warmupTimeoutMs during the initial frames on GPU to allow for any late shader compilation.
   * @private
   */
  _armStallTimer() {
    this._clearStallTimer();
    const timeout = (!this._isWarmedUp && this.activeDelegate === 'GPU')
      ? this._warmupTimeoutMs
      : this._stallTimeoutMs;

    this._stallTimer = setTimeout(() => {
      this._handleStall();
    }, timeout);
  }

  /**
   * Clears the active stall timer.
   * @private
   */
  _clearStallTimer() {
    if (this._stallTimer) {
      clearTimeout(this._stallTimer);
      this._stallTimer = null;
    }
  }

  /**
   * Recovers from an in-flight stall without an uncontrolled restart loop.
   * @private
   */
  _handleStall() {
    this._clearStallTimer();
    this.telemetry.stallRecoveryCount++;
    console.warn(`[WorkerManager] Worker stalled on frame #${this.inFlightSequence}. Performing recovery.`);

    // Invalidate in-flight frame
    this.isBusy = false;
    this.inFlightSequence = null;
    this.telemetry.inFlightSequence = null;

    // Check if worker needs to be restarted
    const now = performance.now();
    if (now - this._lastRestartMs > this._restartWindowMs) {
      this._restartCount = 0;
    }

    if (this._restartCount < this._maxRestarts && this._cachedConfig) {
      this._restartCount++;
      this._lastRestartMs = now;
      console.warn(`[WorkerManager] Restarting worker (attempt ${this._restartCount}/${this._maxRestarts})...`);
      this.incrementGeneration();

      // Hardware fallback resilience: If worker stalled on GPU, fall back to CPU for recovery
      const restartConfig = { ...this._cachedConfig };
      if (this._restartCount > 1 && restartConfig.delegate === 'GPU') {
        console.warn('[WorkerManager] Repeated stall on GPU delegate; falling back to CPU for recovery.');
        restartConfig.delegate = 'CPU';
      }

      this.init(restartConfig).catch(err => {
        console.error('[WorkerManager] Worker restart failed:', err);
      });
    } else if (this._restartCount >= this._maxRestarts) {
      console.error('[WorkerManager] Maximum restart limit reached. Worker marked as ERROR.');
      this.status = 'ERROR';
      this.telemetry.status = 'ERROR';
    }
  }

  /**
   * Returns recent performance metrics for adaptive scheduling and profiler.
   * @returns {Object}
   */
  getRecentMetrics() {
    return {
      status: this.status,
      isBusy: this.isBusy,
      activeDelegate: this.activeDelegate,
      roundTripMs: this.telemetry.roundTripMs,
      workerComputeMs: this.telemetry.workerComputeMs,
      faceInferMs: this.telemetry.faceInferMs,
      poseInferMs: this.telemetry.poseInferMs,
      handInferMs: this.telemetry.handInferMs,
      lastFaceInferMs: this.telemetry.lastFaceInferMs,
      lastPoseInferMs: this.telemetry.lastPoseInferMs,
      lastHandInferMs: this.telemetry.lastHandInferMs,
      ipcOverheadMs: this.telemetry.ipcOverheadMs,
      bitmapCreationMs: this.telemetry.bitmapCreationMs,
      droppedFramesRatio: this._recentDroppedRatio,
      totalDispatched: this.telemetry.dispatchedFrames,
      totalCompleted: this.telemetry.completedFrames,
      totalDropped: this.telemetry.droppedFrames,
      generationId: this.generationId,
      inFlightSequence: this.inFlightSequence
    };
  }

  /**
   * Dynamically adjusts max tracking capacity in the worker.
   * @param {number} maxPeople
   */
  setMaxPeople(maxPeople) {
    // Remember it, so a stall restart (or a call before READY) keeps the same capacity
    if (maxPeople && this._cachedConfig) this._cachedConfig.maxPeople = maxPeople;
    if (this.worker && this.status === 'READY') {
      this.worker.postMessage({
        type: 'SET_OPTIONS',
        payload: { maxPeople }
      });
    }
  }

  /**
   * Adjusts worker detection capacity based on tracking mode.
   * Single mode reduces to 1 person for efficiency; multi/auto restores configured capacity.
   * @param {string} mode - 'single' | 'multi' | 'auto'
   * @param {number} [maxPeople] - Configured max people for non-single modes
   */
  setTrackingMode(mode, maxPeople = undefined) {
    const capacity = mode === 'single' ? 1 : maxPeople;
    if (capacity && this._cachedConfig) this._cachedConfig.maxPeople = capacity;
    if (this.worker && this.status === 'READY') {
      this.worker.postMessage({
        type: 'SET_OPTIONS',
        payload: { trackingMode: mode, maxPeople: mode !== 'single' ? maxPeople : undefined }
      });
    }
  }

  /**
   * Increments generation token, discarding any pending or in-flight results.
   * Call on camera switch, restart, or tracking mode reset.
   * @returns {number} New generation ID
   */
  incrementGeneration() {
    this.generationId++;
    this.telemetry.generationId = this.generationId;
    this.isBusy = false;
    this.inFlightSequence = null;
    this.telemetry.inFlightSequence = null;
    this._clearStallTimer();
    return this.generationId;
  }

  /**
   * Safely disposes worker and releases all resources.
   */
  dispose() {
    this._clearStallTimer();
    this.status = 'TERMINATED';
    this.telemetry.status = 'TERMINATED';
    this.isBusy = false;

    if (this.worker) {
      try {
        this.worker.postMessage({ type: 'DISPOSE' });
        this.worker.terminate();
      } catch {
        // ignore
      }
      this.worker = null;
    }
  }
}