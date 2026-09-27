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

export class InferenceScheduler {
  /**
   * @param {Object} [options]
   * @param {number} [options.targetFps=60]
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

    // Cadence configurations (in milliseconds)
    this.faceCadenceMs = options.faceCadenceMs ?? 0;
    this.poseCadenceMs = options.poseCadenceMs ?? 33.3;
    this.handCadenceMs = options.handCadenceMs ?? 45.0;
    this.handProbeIntervalMs = options.handProbeIntervalMs ?? 350.0;
    this.handGracePeriodMs = options.handGracePeriodMs ?? 700.0;

    // Staleness limits (in milliseconds)
    this.staleHandThresholdMs = options.staleHandThresholdMs ?? 500.0;
    this.stalePoseThresholdMs = options.stalePoseThresholdMs ?? 1000.0;
    this.staleFaceThresholdMs = options.staleFaceThresholdMs ?? 1000.0;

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

    // Rate calculations (rolling 1-second buckets)
    this._lastRateCalcTime = 0;
    this._faceRate = 0;
    this._poseRate = 0;
    this._handRate = 0;
    this._secFaceCalls = 0;
    this._secPoseCalls = 0;
    this._secHandCalls = 0;

    // Cycle index for frame-to-frame interleaving
    this._cycleIndex = 0;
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
      if (person.state === 'TERMINATED') continue;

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

    // 2. Determine target intervals
    const faceInterval = this.faceCadenceMs;
    const poseInterval = this.poseCadenceMs;

    let handInterval = this.handCadenceMs;
    if (handPresence === HAND_PRESENCE_STATE.ABSENT) {
      // Reduced-frequency verification probe when hands are outside camera view
      handInterval = this.handProbeIntervalMs;
    } else if (handPresence === HAND_PRESENCE_STATE.OCCLUDED) {
      // Slightly accelerated probe when wrists are on screen looking for hands
      handInterval = Math.max(33.3, this.handCadenceMs * 0.85);
    }

    // 3. Cadence checks
    const elapsedFace = timestampMs - this._lastFaceTime;
    const elapsedPose = timestampMs - this._lastPoseTime;
    const elapsedHands = timestampMs - this._lastHandsTime;

    const dueFace = this._lastFaceTime === 0 || (elapsedFace >= faceInterval - 2.0);
    const duePose = bodyTracking && (this._lastPoseTime === 0 || (elapsedPose >= poseInterval - 2.0));
    const dueHands = handTracking && (this._lastHandsTime === 0 || (elapsedHands >= handInterval - 2.0));

    // 4. Staggered Interleaving Policy:
    // To prevent 42ms synchronous main-thread stalls, heavy models (Pose ~7ms + Hands ~12ms)
    // are interleaved so Face + Pose + Hands NEVER all execute in the exact same frame!
    let runFace = dueFace;
    let runPose = duePose;
    let runHands = dueHands;

    // If both heavy models (Pose and Hands) are due together with Face on the same frame:
    // Prioritize Face (expressive avatar) + Pose (kinematic root), defer Hands to next frame.
    // When hands are actively present, alternate:
    // Even cycle: Face + Pose (Hands deferred)
    // Odd cycle: Face + Hands (Pose deferred)
    if (runFace && runPose && runHands) {
      if (this._cycleIndex % 2 === 0) {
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
      this._secFaceCalls = 0;
      this._secPoseCalls = 0;
      this._secHandCalls = 0;
      this._lastRateCalcTime = now;
    }

    return {
      faceCadenceHz: this._faceRate,
      poseCadenceHz: this._poseRate,
      handCadenceHz: this._handRate,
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
      concurrencyDropCount: this._concurrencyDropCount
    };
  }
}

export const inferenceScheduler = new InferenceScheduler();
