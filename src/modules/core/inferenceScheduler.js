/**
 * inferenceScheduler.js — Intelligent Real-Time Inference Scheduling & Hand-Presence Gating.
 *
 * ARCHITECTURAL ROLE:
 * Decouples camera capture, computer vision inference, tracking, and rendering cadences.
 * Eliminates synchronous main-thread stalls by staggering model execution across animation
 * frames while enforcing strict hand-presence gating to eliminate redundant HandLandmarker runs.
 *
 * INVARIANTS:
 * 1. Independent cadences: Face (expressive priority), Pose (kinematic root), Hands (extremities).
 * 2. Hand-presence state machine: Distinguishes PRESENT, OCCLUDED, and ABSENT per-track and globally.
 * 3. Bounded freshness: Stale results (>500ms) transition smoothly to neutral rest pose.
 * 4. Zero unbounded queues: At most one synchronous inference job on the main thread.
 * 5. Generation tokens: Invalidates in-flight or cached state across camera restarts & mode shifts.
 * 6. Completely decoupled from Phase 2 RenderScheduler.
 */

export const HAND_PRESENCE_STATE = {
  PRESENT: 'PRESENT',     // Wrists visible in frame or hands actively detected
  OCCLUDED: 'OCCLUDED',   // Wrists visible but hands occluded; active grace period
  ABSENT: 'ABSENT'        // Wrists outside camera frame & no hands detected in grace period
};

export const INFERENCE_PROFILES = {
  AUTO: 'AUTO',
  ULTRA: 'ULTRA',
  HIGH: 'HIGH',
  MEDIUM: 'MEDIUM',
  LOW: 'LOW'
};

export const PROFILE_CONFIGS = {
  [INFERENCE_PROFILES.ULTRA]: {
    faceCadenceMs: 0,
    poseCadenceMs: 16.6,
    handCadenceMs: 33.3,
    handProbeIntervalMs: 250,
    description: 'Full unconstrained fidelity'
  },
  [INFERENCE_PROFILES.HIGH]: {
    faceCadenceMs: 0,
    poseCadenceMs: 33.3,
    handCadenceMs: 45.0,
    handProbeIntervalMs: 350,
    description: 'High fidelity with standard sample count'
  },
  [INFERENCE_PROFILES.MEDIUM]: {
    faceCadenceMs: 16.6,
    poseCadenceMs: 50.0,
    handCadenceMs: 66.6,
    handProbeIntervalMs: 450,
    description: 'Balanced: Staggered pose & hand inference'
  },
  [INFERENCE_PROFILES.LOW]: {
    faceCadenceMs: 33.3,
    poseCadenceMs: 80.0,
    handCadenceMs: 100.0,
    handProbeIntervalMs: 600,
    description: 'Power-saver / throttled: Maximum CPU/GPU relief'
  }
};

export class InferenceScheduler {
  /**
   * @param {Object} [options]
   * @param {number} [options.targetFps=60]
   * @param {string} [options.profile='AUTO']           - Operational profile (AUTO, ULTRA, HIGH, MEDIUM, LOW)
   * @param {number} [options.faceCadenceMs=0]          - Min ms between face inference (0 = every camera frame)
   * @param {number} [options.poseCadenceMs=33.3]       - Min ms between pose inference (~30Hz)
   * @param {number} [options.handCadenceMs=45.0]       - Min ms between active hand inference (~22Hz)
   * @param {number} [options.handProbeIntervalMs=350]  - Periodic verification probe interval when hands ABSENT (~2.8Hz)
   * @param {number} [options.handGracePeriodMs=700]    - Hysteresis grace duration after hands lost (ms)
   * @param {number} [options.staleHandThresholdMs=500] - Expiration threshold for cached hand landmarks (ms)
   * @param {number} [options.stalePoseThresholdMs=1000]- Expiration threshold for cached pose landmarks (ms)
   * @param {number} [options.staleFaceThresholdMs=1000]- Expiration threshold for cached face landmarks (ms)
   */
  constructor(options = {}) {
    this._targetFps = options.targetFps ?? 60;
    this.profile = (options.profile && INFERENCE_PROFILES[String(options.profile).toUpperCase()])
      ? String(options.profile).toUpperCase()
      : INFERENCE_PROFILES.AUTO;

    // Baseline configuration defaults
    this._baseFaceCadenceMs = options.faceCadenceMs ?? 0;
    this._basePoseCadenceMs = options.poseCadenceMs ?? 33.3;
    this._baseHandCadenceMs = options.handCadenceMs ?? 45.0;
    this._baseHandProbeIntervalMs = options.handProbeIntervalMs ?? 350.0;
    this.handGracePeriodMs = options.handGracePeriodMs ?? 700.0;

    // Effective adaptive cadences (dynamically governed)
    this._effectiveFaceCadenceMs = this._baseFaceCadenceMs;
    this._effectivePoseCadenceMs = this._basePoseCadenceMs;
    this._effectiveHandCadenceMs = this._baseHandCadenceMs;
    this._effectiveHandProbeIntervalMs = this._baseHandProbeIntervalMs;

    // Staleness limits (in milliseconds)
    this.staleHandThresholdMs = options.staleHandThresholdMs ?? 500.0;
    this.stalePoseThresholdMs = options.stalePoseThresholdMs ?? 1000.0;
    this.staleFaceThresholdMs = options.staleFaceThresholdMs ?? 1000.0;

    // Adaptive Governor State
    this._activeTrackCount = 1;
    this._measuredWorkerLatencyMs = 14.0;
    this._droppedFramesRatio = 0.0;
    this._stressFactor = 1.0;
    this._lastAdaptationMs = 0;
    this._adaptationCooldownMs = 1200; // Anti-oscillation hysteresis hold (ms)

    // Inference-time-based adaptive throttling (Part 2)
    this._inferenceThrottleTier = 'FAST';  // 'FAST' | 'MODERATE' | 'HEAVY' | 'CRITICAL'
    this._inferenceSkipCounter = 0;  // Frames skipped due to inference throttling
    this._inferenceMinIntervalMs = 0; // Dynamic floor: minimum ms between inference dispatches
    this._lastInferenceDispatchMs = 0;

    // Execution tracking timestamps (performance.now monotonic clock)
    this._lastFaceTime = 0;
    this._lastPoseTime = 0;
    this._lastHandsTime = 0;

    // Observation timestamps (when camera frame was captured)
    this._faceObsTime = 0;
    this._poseObsTime = 0;
    this._handsObsTime = 0;

    // In-flight concurrency guard
    this._isBusy = false;
    this._generation = 1;

    // Per-track hand presence state maps: trackId -> { state, lastSeenMs, reason }
    this._trackHandPresence = new Map();
    this._globalHandPresence = HAND_PRESENCE_STATE.ABSENT;
    this._lastGlobalHandDetectionMs = 0;
    this._handGatingReason = 'initial_probe';

    // Telemetry counters
    this._faceCallCount = 0;
    this._poseCallCount = 0;
    this._handCallCount = 0;
    this._skippedHandCount = 0;
    this._staleHandRejectionCount = 0;
    this._concurrencyDropCount = 0;
    this._throttleSkipCount = 0;  // Frames skipped due to adaptive inference throttle
    this._secThrottleSkips = 0;
    this._secConcurrencyDrops = 0;
    this._skipsPerSec = 0;

    // Rate calculations (rolling 1-second buckets)
    this._lastRateCalcTime = 0;
    this._faceRate = 0;
    this._poseRate = 0;
    this._handRate = 0;
    this._inferenceRate = 0; // Overall inference dispatches per second
    this._secFaceCalls = 0;
    this._secPoseCalls = 0;
    this._secHandCalls = 0;
    this._secInferenceDispatches = 0;

    // Cycle index for frame-to-frame interleaving
    this._cycleIndex = 0;

    // Initialize with profile if non-AUTO specified
    if (this.profile !== INFERENCE_PROFILES.AUTO) {
      this.setPerformanceProfile(this.profile);
    }
  }

  get faceCadenceMs() {
    return this._effectiveFaceCadenceMs;
  }
  set faceCadenceMs(v) {
    this._baseFaceCadenceMs = v;
    this._effectiveFaceCadenceMs = v;
  }

  get poseCadenceMs() {
    return this._effectivePoseCadenceMs;
  }
  set poseCadenceMs(v) {
    this._basePoseCadenceMs = v;
    this._effectivePoseCadenceMs = v;
  }

  get handCadenceMs() {
    return this._effectiveHandCadenceMs;
  }
  set handCadenceMs(v) {
    this._baseHandCadenceMs = v;
    this._effectiveHandCadenceMs = v;
  }

  get handProbeIntervalMs() {
    return this._effectiveHandProbeIntervalMs;
  }
  set handProbeIntervalMs(v) {
    this._baseHandProbeIntervalMs = v;
    this._effectiveHandProbeIntervalMs = v;
  }

  get generation() {
    return this._generation;
  }

  get globalHandPresence() {
    return this._globalHandPresence;
  }

  get handGatingReason() {
    return this._handGatingReason;
  }

  get stressFactor() {
    return this._stressFactor;
  }

  /**
   * Updates target FPS objective without resetting state machines.
   * @param {number} fps
   */
  setTargetFps(fps) {
    const val = parseInt(fps, 10);
    if (![30, 45, 60].includes(val)) return false;
    this._targetFps = val;
    return true;
  }

  /**
   * Sets the operational performance profile ('AUTO', 'ULTRA', 'HIGH', 'MEDIUM', 'LOW').
   * @param {string} profile
   * @returns {boolean} True if accepted
   */
  setPerformanceProfile(profile) {
    const upper = String(profile).toUpperCase();
    if (upper === INFERENCE_PROFILES.AUTO) {
      this.profile = INFERENCE_PROFILES.AUTO;
      this._applyStressToCadences(this._stressFactor);
      return true;
    }
    if (PROFILE_CONFIGS[upper]) {
      this.profile = upper;
      const cfg = PROFILE_CONFIGS[upper];
      this._effectiveFaceCadenceMs = cfg.faceCadenceMs;
      this._effectivePoseCadenceMs = cfg.poseCadenceMs;
      this._effectiveHandCadenceMs = cfg.handCadenceMs;
      this._effectiveHandProbeIntervalMs = cfg.handProbeIntervalMs;
      return true;
    }
    return false;
  }

  /**
   * Updates runtime performance metrics for dynamic adaptive scheduling.
   *
   * @param {Object} metrics
   * @param {number} [metrics.activeTracks=1]
   * @param {number} [metrics.workerLatencyMs=0]
   * @param {number} [metrics.droppedFramesRatio=0]
   * @param {number} [metrics.now]
   */
  updateMetrics({ activeTracks = 1, workerLatencyMs = 0, droppedFramesRatio = 0, now = performance.now() } = {}) {
    this._activeTrackCount = Math.max(1, activeTracks);
    if (typeof workerLatencyMs === 'number' && workerLatencyMs > 0) {
      // Rapid response to rising latency spikes (alpha = 0.55), smooth descent when recovering (alpha = 0.25)
      const alpha = workerLatencyMs > this._measuredWorkerLatencyMs ? 0.55 : 0.25;
      this._measuredWorkerLatencyMs = (this._measuredWorkerLatencyMs * (1 - alpha)) + (workerLatencyMs * alpha);
    }
    if (typeof droppedFramesRatio === 'number') {
      const dropAlpha = droppedFramesRatio > this._droppedFramesRatio ? 0.60 : 0.20;
      this._droppedFramesRatio = (this._droppedFramesRatio * (1 - dropAlpha)) + (droppedFramesRatio * dropAlpha);
    }

    // Inference-time-based adaptive throttling (Part 2)
    this._updateInferenceThrottle(now);

    if (this.profile === INFERENCE_PROFILES.AUTO) {
      this._evaluateAutoAdaptation(now);
    }
  }

  /**
   * Adaptive inference throttling based on measured inference latency.
   * Determines minimum interval between inference dispatches to prevent
   * rendering stalls when inference is slow.
   * @private
   */
  _updateInferenceThrottle(now) {
    const lat = this._measuredWorkerLatencyMs;

    if (lat < 25) {
      // Fast hardware: allow high inference rate (up to ~40 Hz)
      this._inferenceThrottleTier = 'FAST';
      this._inferenceMinIntervalMs = 0;
    } else if (lat < 60) {
      // Moderate: target ~20-25 inference FPS
      this._inferenceThrottleTier = 'MODERATE';
      this._inferenceMinIntervalMs = Math.max(33.3, lat * 1.1);
    } else if (lat < 100) {
      // Heavy: target ~12-15 inference FPS, prioritize render smoothness
      this._inferenceThrottleTier = 'HEAVY';
      this._inferenceMinIntervalMs = Math.max(66.6, lat * 1.2);
    } else {
      // Critical (>100ms): aggressively skip, target ~8-10 inference FPS
      this._inferenceThrottleTier = 'CRITICAL';
      this._inferenceMinIntervalMs = Math.max(100, lat * 1.3);
    }
  }

  /**
   * Checks if inference dispatch should be throttled based on adaptive scheduling.
   * Call this BEFORE dispatching inference. Returns true if dispatch is allowed.
   * @param {number} now - Current timestamp
   * @returns {boolean}
   */
  shouldDispatchInference(now = performance.now()) {
    if (this._inferenceMinIntervalMs <= 0) return true;
    if (this._lastInferenceDispatchMs === 0) return true;
    const elapsed = now - this._lastInferenceDispatchMs;
    if (elapsed >= this._inferenceMinIntervalMs - 2.0) {
      return true;
    }
    this._throttleSkipCount++;
    this._secThrottleSkips++;
    return false;
  }

  /**
   * Records that an inference dispatch occurred.
   * @param {number} now
   */
  recordInferenceDispatch(now = performance.now()) {
    this._lastInferenceDispatchMs = now;
    this._secInferenceDispatches++;
  }

  /**
   * Evaluates system stress and adjusts cadences with hysteresis dampening.
   * @private
   */
  _evaluateAutoAdaptation(now) {
    // 1. Person track load factor
    let trackFactor = 1.0;
    if (this._activeTrackCount === 2) trackFactor = 1.20;
    else if (this._activeTrackCount >= 3 && this._activeTrackCount <= 5) trackFactor = 1.50;
    else if (this._activeTrackCount > 5) trackFactor = 2.20;

    // 2. Latency stress: above 28ms starts scaling
    let latencyFactor = 1.0;
    if (this._measuredWorkerLatencyMs > 28.0) {
      latencyFactor = 1.0 + Math.min(1.5, (this._measuredWorkerLatencyMs - 28.0) / 20.0);
    }

    // 3. Drop rate stress: above 10% dropped frames starts scaling
    let dropFactor = 1.0;
    if (this._droppedFramesRatio > 0.10) {
      dropFactor = 1.0 + Math.min(1.5, this._droppedFramesRatio * 2.0);
    }

    // Dropped frames are normal with one-frame-in-flight (camera faster than inference),
    // so they only count as stress when latency is also high.
    const loadFactor = latencyFactor > 1.0 ? latencyFactor * dropFactor : 1.0;
    const targetStress = Math.max(trackFactor, loadFactor);

    // Hysteresis logic:
    // Degrade quickly (< 150ms) to relieve worker backlog and protect render pacing.
    // Recover slowly (require at least _adaptationCooldownMs) to avoid oscillating.
    const isDegrading = targetStress > (this._stressFactor + 0.10);
    const isRecovering = targetStress < (this._stressFactor - 0.10);

    if (isDegrading || (isRecovering && (now - this._lastAdaptationMs >= this._adaptationCooldownMs))) {
      this._stressFactor = targetStress;
      this._lastAdaptationMs = now;
      this._applyStressToCadences(this._stressFactor);
    }
  }

  /**
   * Applies stress factor to derive bounded effective cadences.
   * Invariant: Face never exceeds 45ms, Pose never exceeds 100ms, Hands never exceed 125ms.
   * @private
   */
  _applyStressToCadences(stress) {
    if (stress <= 1.05) {
      // 1-Person healthy fast path
      this._effectiveFaceCadenceMs = 0;
      this._effectivePoseCadenceMs = 33.3;
      this._effectiveHandCadenceMs = 45.0;
      this._effectiveHandProbeIntervalMs = 350.0;
    } else if (stress <= 1.35) {
      // 2 People or mild latency
      this._effectiveFaceCadenceMs = 0;
      this._effectivePoseCadenceMs = 40.0;
      this._effectiveHandCadenceMs = 55.0;
      this._effectiveHandProbeIntervalMs = 380.0;
    } else if (stress <= 1.85) {
      // 4 People or moderate worker latency (>35ms)
      this._effectiveFaceCadenceMs = 16.6;
      this._effectivePoseCadenceMs = 55.0;
      this._effectiveHandCadenceMs = 75.0;
      this._effectiveHandProbeIntervalMs = 420.0;
    } else {
      // 8 People or heavy worker latency (>45ms) / frame drops
      this._effectiveFaceCadenceMs = 33.3; // Clamped: face never slower than ~30Hz
      this._effectivePoseCadenceMs = 75.0; // Clamped: pose never slower than ~13Hz
      this._effectiveHandCadenceMs = 95.0; // Clamped: hands never slower than ~10Hz
      this._effectiveHandProbeIntervalMs = 500.0;
    }
  }

  /**
   * Resets scheduler state machines on camera restart, mode change, or pause/resume.
   */
  reset() {
    this._generation++;
    this._isBusy = false;
    this._lastFaceTime = 0;
    this._lastPoseTime = 0;
    this._lastHandsTime = 0;
    this._faceObsTime = 0;
    this._poseObsTime = 0;
    this._handsObsTime = 0;
    this._trackHandPresence.clear();
    this._globalHandPresence = HAND_PRESENCE_STATE.ABSENT;
    this._lastGlobalHandDetectionMs = 0;
    this._handGatingReason = 'reset';
    this._cycleIndex = 0;
    this._lastAdaptationMs = 0;
    this._stressFactor = 1.0;
    this._inferenceThrottleTier = 'FAST';
    this._inferenceMinIntervalMs = 0;
    this._lastInferenceDispatchMs = 0;
    this._secThrottleSkips = 0;
    this._secConcurrencyDrops = 0;
    this._skipsPerSec = 0;
    if (this.profile === INFERENCE_PROFILES.AUTO) {
      this._applyStressToCadences(1.0);
    }
  }

  /**
   * Evaluates hand presence for active person tracks based on wrist landmarks,
   * camera normalized bounding boxes, and recent hand detection history.
   *
   * @param {Array<Object>} trackedPersons - Active tracks from PersonTracker
   * @param {number} now - High-resolution timestamp
   * @returns {string} Global hand presence state: PRESENT | OCCLUDED | ABSENT
   */
  evaluateHandPresence(trackedPersons = [], now = performance.now()) {
    if (!Array.isArray(trackedPersons) || trackedPersons.length === 0) {
      // No tracked people in scene
      const elapsedSinceDetection = now - this._lastGlobalHandDetectionMs;
      if (elapsedSinceDetection < this.handGracePeriodMs) {
        this._globalHandPresence = HAND_PRESENCE_STATE.OCCLUDED;
        this._handGatingReason = 'scene_coasting_grace';
      } else {
        this._globalHandPresence = HAND_PRESENCE_STATE.ABSENT;
        this._handGatingReason = 'no_active_people';
      }
      return this._globalHandPresence;
    }

    let anyTrackPresent = false;
    let anyTrackOccluded = false;

    // Clean up dead tracks from map
    const activeTrackIds = new Set(trackedPersons.map(p => p.trackId));
    for (const id of this._trackHandPresence.keys()) {
      if (!activeTrackIds.has(id)) {
        this._trackHandPresence.delete(id);
      }
    }

    for (const person of trackedPersons) {
      // Ignore terminated or coasting/occluded tracks (coasting tracks must not force heavy hand inference)
      if (person.state === 'TERMINATED' || person.state === 'COASTING') continue;

      let trackPresence = this._trackHandPresence.get(person.trackId);
      if (!trackPresence) {
        trackPresence = {
          state: HAND_PRESENCE_STATE.ABSENT,
          lastDetectedMs: 0,
          lastWristVisibleMs: 0,
          reason: 'track_init'
        };
        this._trackHandPresence.set(person.trackId, trackPresence);
      }

      // 1. Check if person has hands actively detected
      const hasDetectedHands = Array.isArray(person.hands) && person.hands.length > 0;
      if (hasDetectedHands) {
        trackPresence.lastDetectedMs = now;
        this._lastGlobalHandDetectionMs = now;
      }

      // 2. Evaluate wrist presence from pose landmarks (MediaPipe landmark 15 = Left Wrist, 16 = Right Wrist)
      let wristsVisible = false;
      const poseLm = person.pose?.landmarks;
      if (Array.isArray(poseLm) && poseLm.length >= 17) {
        const leftWrist = poseLm[15];
        const rightWrist = poseLm[16];

        const isWristValid = (w) => {
          if (!w) return false;
          const vis = typeof w.visibility === 'number' ? w.visibility : 1.0;
          // Coordinates must be inside camera viewport (with 3% margin for entering hands)
          const inBoundsX = w.x >= -0.03 && w.x <= 1.03;
          const inBoundsY = w.y >= -0.03 && w.y <= 1.05;
          return inBoundsX && inBoundsY && vis >= 0.35;
        };

        wristsVisible = isWristValid(leftWrist) || isWristValid(rightWrist);
        if (wristsVisible) {
          trackPresence.lastWristVisibleMs = now;
        }
      }

      // 3. State machine transitions for this track
      const msSinceDetect = now - trackPresence.lastDetectedMs;
      const msSinceWrist = now - trackPresence.lastWristVisibleMs;

      if (hasDetectedHands || msSinceDetect < this.handGracePeriodMs) {
        trackPresence.state = HAND_PRESENCE_STATE.PRESENT;
        trackPresence.reason = hasDetectedHands ? 'hands_actively_detected' : 'active_detection_grace';
        anyTrackPresent = true;
      } else if (wristsVisible || msSinceWrist < 400) {
        // Wrists are visible on screen, but HandLandmarker hasn't resolved finger joints yet
        trackPresence.state = HAND_PRESENCE_STATE.OCCLUDED;
        trackPresence.reason = 'wrists_visible_probing_hands';
        anyTrackOccluded = true;
      } else {
        trackPresence.state = HAND_PRESENCE_STATE.ABSENT;
        trackPresence.reason = 'wrists_off_camera';
      }
    }

    // Determine global presence state
    if (anyTrackPresent) {
      this._globalHandPresence = HAND_PRESENCE_STATE.PRESENT;
      this._handGatingReason = 'tracks_hands_present';
    } else if (anyTrackOccluded) {
      this._globalHandPresence = HAND_PRESENCE_STATE.OCCLUDED;
      this._handGatingReason = 'wrists_visible_probing';
    } else {
      this._globalHandPresence = HAND_PRESENCE_STATE.ABSENT;
      this._handGatingReason = 'all_wrists_absent';
    }

    return this._globalHandPresence;
  }

  /**
   * Evaluates which computer vision inference jobs should run on the current frame.
   *
   * @param {number} timestampMs - Current frame monotonic timestamp
   * @param {Object} [options]
   * @param {boolean} [options.bodyTracking=true]
   * @param {boolean} [options.handTracking=true]
   * @param {boolean} [options.isNewCameraFrame=true]
   * @param {Array<Object>} [options.trackedPersons=[]]
   * @returns {{
   *   face: boolean,
   *   pose: boolean,
   *   hands: boolean,
   *   handPresence: string,
   *   isHandSkipped: boolean,
   *   isPoseSkipped: boolean,
   *   reason: string
   * }}
   */
  getSchedule(timestampMs = performance.now(), options = {}) {
    const isNewCameraFrame = options.isNewCameraFrame !== false;
    const bodyTracking = options.bodyTracking !== false;
    const handTracking = options.handTracking !== false;
    const trackedPersons = options.trackedPersons || [];

    // If camera hasn't delivered a new physical frame, skip all inference
    if (!isNewCameraFrame) {
      return {
        face: false,
        pose: false,
        hands: false,
        handPresence: this._globalHandPresence,
        isHandSkipped: true,
        isPoseSkipped: true,
        reason: 'no_new_camera_frame'
      };
    }

    // Concurrency guard: drop frame if previous synchronous inference is still active
    if (this._isBusy) {
      this._concurrencyDropCount++;
      this._secConcurrencyDrops++;
      return {
        face: false,
        pose: false,
        hands: false,
        handPresence: this._globalHandPresence,
        isHandSkipped: true,
        isPoseSkipped: true,
        reason: 'inference_busy'
      };
    }

    // 1. Evaluate hand presence
    const handPresence = this.evaluateHandPresence(trackedPersons, timestampMs);

    // 2. Determine target intervals from effective adaptive cadences
    const faceInterval = this._effectiveFaceCadenceMs;
    const poseInterval = this._effectivePoseCadenceMs;

    let handInterval = this._effectiveHandCadenceMs;
    if (handPresence === HAND_PRESENCE_STATE.ABSENT) {
      // Reduced-frequency verification probe when hands are outside camera view
      handInterval = this._effectiveHandProbeIntervalMs;
    } else if (handPresence === HAND_PRESENCE_STATE.OCCLUDED) {
      // Slightly accelerated probe when wrists are on screen looking for hands
      handInterval = Math.max(33.3, this._effectiveHandCadenceMs * 0.85);
    }

    // 3. Cadence checks
    const elapsedFace = timestampMs - this._lastFaceTime;
    const elapsedPose = timestampMs - this._lastPoseTime;
    const elapsedHands = timestampMs - this._lastHandsTime;

    let dueFace = this._lastFaceTime === 0 || (elapsedFace >= faceInterval - 2.0);
    let duePose = bodyTracking && (this._lastPoseTime === 0 || (elapsedPose >= poseInterval - 2.0));
    let dueHands = handTracking && (this._lastHandsTime === 0 || (elapsedHands >= handInterval - 2.0));

    // 4. ANTI-STARVATION FAIRNESS GUARANTEES:
    // If a modality is due or has exceeded its starvation threshold, force it!
    const poseStarvationThreshold = Math.max(poseInterval * 1.6, 90.0);
    const handStarvationThreshold = Math.max(handInterval * 1.6, 110.0);

    const poseStarved = bodyTracking && this._lastPoseTime > 0 && (elapsedPose >= poseStarvationThreshold);
    const handStarved = handTracking && handPresence === HAND_PRESENCE_STATE.PRESENT && this._lastHandsTime > 0 && (elapsedHands >= handStarvationThreshold);

    if (poseStarved) duePose = true;
    if (handStarved) dueHands = true;

    // 5. Staggered Interleaving Policy:
    // Heavy models (Pose and Hands) MUST NEVER both run in the exact same frame!
    let runFace = dueFace;
    let runPose = duePose;
    let runHands = dueHands;

    if (runPose && runHands) {
      if (handStarved && !poseStarved) {
        runPose = false;
      } else if (poseStarved && !handStarved) {
        runHands = false;
      } else if (this._cycleIndex % 2 === 0) {
        runHands = false; // Defer hands to next cycle
      } else {
        runPose = false;  // Defer pose to next cycle
      }
    }
    this._cycleIndex++;

    if (!runHands && handTracking && dueHands) {
      this._skippedHandCount++;
    }

    return {
      face: runFace,
      pose: runPose,
      hands: runHands,
      handPresence: this._globalHandPresence,
      isHandSkipped: !runHands,
      isPoseSkipped: !runPose,
      reason: runHands ? 'hand_cadence_due' : (handPresence === HAND_PRESENCE_STATE.ABSENT ? 'hands_absent_gated' : 'cadence_interleaved')
    };
  }

  /**
   * Marks inference pipeline busy/idle to prevent queue accumulation.
   * @param {boolean} busy
   */
  setBusy(busy) {
    this._isBusy = !!busy;
  }

  get isBusy() {
    return this._isBusy;
  }

  /**
   * Callback invoked immediately after FaceLandmarker completes.
   */
  recordFaceResult(timestampMs, result, durationMs = 0) {
    this._lastFaceTime = timestampMs;
    this._faceObsTime = timestampMs;
    this._faceCallCount++;
    this._secFaceCalls++;
  }

  /**
   * Callback invoked immediately after PoseLandmarker completes.
   */
  recordPoseResult(timestampMs, result, durationMs = 0) {
    this._lastPoseTime = timestampMs;
    this._poseObsTime = timestampMs;
    this._poseCallCount++;
    this._secPoseCalls++;
  }

  /**
   * Callback invoked immediately after HandLandmarker completes.
   */
  recordHandResult(timestampMs, result, durationMs = 0) {
    this._lastHandsTime = timestampMs;
    this._handsObsTime = timestampMs;
    this._handCallCount++;
    this._secHandCalls++;

    const hasHands = result && Array.isArray(result.landmarks) && result.landmarks.length > 0;
    if (hasHands) {
      this._lastGlobalHandDetectionMs = timestampMs;
    }
  }

  /**
   * Checks whether cached hand landmarks have exceeded the freshness threshold.
   * @param {number} now
   * @returns {boolean}
   */
  isHandStale(now = performance.now()) {
    if (this._handsObsTime === 0) return true;
    return (now - this._handsObsTime) > this.staleHandThresholdMs;
  }

  /**
   * Checks whether cached pose landmarks have exceeded the freshness threshold.
   * @param {number} now
   * @returns {boolean}
   */
  isPoseStale(now = performance.now()) {
    if (this._poseObsTime === 0) return true;
    return (now - this._poseObsTime) > this.stalePoseThresholdMs;
  }

  /**
   * Checks whether cached face landmarks have exceeded the freshness threshold.
   * @param {number} now
   * @returns {boolean}
   */
  isFaceStale(now = performance.now()) {
    if (this._faceObsTime === 0) return true;
    return (now - this._faceObsTime) > this.staleFaceThresholdMs;
  }

  /**
   * Returns high-resolution inference scheduler telemetry.
   * @param {number} now
   */
  getTelemetry(now = performance.now()) {
    // Compute rolling 1-second rates
    if (this._lastRateCalcTime === 0 || (now - this._lastRateCalcTime >= 1000)) {
      const dtSec = this._lastRateCalcTime > 0 ? (now - this._lastRateCalcTime) / 1000 : 1.0;
      this._faceRate = Number((this._secFaceCalls / dtSec).toFixed(1));
      this._poseRate = Number((this._secPoseCalls / dtSec).toFixed(1));
      this._handRate = Number((this._secHandCalls / dtSec).toFixed(1));
      this._inferenceRate = Number((this._secInferenceDispatches / dtSec).toFixed(1));
      this._skipsPerSec = Math.round((this._secThrottleSkips + this._secConcurrencyDrops) / dtSec);
      this._secFaceCalls = 0;
      this._secPoseCalls = 0;
      this._secHandCalls = 0;
      this._secInferenceDispatches = 0;
      this._secThrottleSkips = 0;
      this._secConcurrencyDrops = 0;
      this._lastRateCalcTime = now;
    }

    return {
      profile: this.profile,
      stressFactor: Number(this._stressFactor.toFixed(2)),
      effectiveFaceCadenceMs: this._effectiveFaceCadenceMs,
      effectivePoseCadenceMs: this._effectivePoseCadenceMs,
      effectiveHandCadenceMs: this._effectiveHandCadenceMs,
      measuredWorkerLatencyMs: Number(this._measuredWorkerLatencyMs.toFixed(1)),
      droppedFramesRatio: Number(this._droppedFramesRatio.toFixed(3)),
      activeTrackCount: this._activeTrackCount,
      faceCadenceHz: this._faceRate,
      poseCadenceHz: this._poseRate,
      handCadenceHz: this._handRate,
      inferenceFps: this._inferenceRate,
      skipsPerSec: this._skipsPerSec || 0,
      totalSkipped: this._throttleSkipCount + this._concurrencyDropCount,
      inferenceThrottleTier: this._inferenceThrottleTier,
      inferenceMinIntervalMs: Number(this._inferenceMinIntervalMs.toFixed(1)),
      faceAgeMs: this._faceObsTime > 0 ? Number((now - this._faceObsTime).toFixed(1)) : 0,
      poseAgeMs: this._poseObsTime > 0 ? Number((now - this._poseObsTime).toFixed(1)) : 0,
      handAgeMs: this._handsObsTime > 0 ? Number((now - this._handsObsTime).toFixed(1)) : 0,
      isFaceStale: this.isFaceStale(now),
      isPoseStale: this.isPoseStale(now),
      isHandStale: this.isHandStale(now),
      globalHandPresence: this._globalHandPresence,
      handGatingReason: this._handGatingReason,
      totalFaceCalls: this._faceCallCount,
      totalPoseCalls: this._poseCallCount,
      totalHandCalls: this._handCallCount,
      skippedHandCount: this._skippedHandCount,
      concurrencyDropCount: this._concurrencyDropCount,
      throttleSkipCount: this._throttleSkipCount
    };
  }
}

export const inferenceScheduler = new InferenceScheduler();