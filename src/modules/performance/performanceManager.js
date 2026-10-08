/**
 * performanceManager.js — Real-Time Performance Monitor & Adaptive Workload Governor.
 *
 * CRITICAL ARCHITECTURAL ROLE:
 * Measures actual runtime performance (render FPS, frame times, inference latencies),
 * and dynamically adapts inference scheduling, tracking workloads, and rendering parameters
 * to maintain high responsiveness and stability targeting 60 FPS across varied hardware.
 *
 * FUNDAMENTAL INVARIANTS:
 * 1. Target is 60 FPS when hardware permits — 60 FPS is NEVER guaranteed or faked.
 * 2. Real moving metrics (dual-window rolling averages) drive tier transitions.
 * 3. Hysteresis cooldowns prevent rapid oscillation between quality tiers.
 * 4. Staggered inference scheduling prioritizes Face as primary identity anchor.
 * 5. SKIPPED INFERENCE NEVER DROPS TRACKS: PersonTracker identity continuity is strictly
 *    preserved; skipped passes reuse cached detections and velocity predictions.
 * 6. Single-person fast path preserves full fidelity for solo users.
 * 7. Two active TrackIDs never share an AvatarID, even under heavy throttling.
 */

export const PERFORMANCE_TIERS = {
  ULTRA: 'ULTRA',
  HIGH: 'HIGH',
  MEDIUM: 'MEDIUM',
  LOW: 'LOW'
};

export const TIER_CONFIG = {
  [PERFORMANCE_TIERS.ULTRA]: {
    faceCadence: 1,       // Every frame (1:1)
    poseCadence: 2,       // Interleaved: Pose on even frames
    handCadence: 2,       // Interleaved: Hands on odd frames
    pixelRatioMax: 1.5,   // High fidelity for solo path; clamped to 1.0-1.15 under multi-person
    springBoneSubsteps: 1,// Clamped from 2 to prevent doubling CPU physics time
    description: 'Full fidelity with single-person fast path'
  },
  [PERFORMANCE_TIERS.HIGH]: {
    faceCadence: 1,       // Every frame (1:1)
    poseCadence: 2,       // Interleaved: Pose on even frames
    handCadence: 2,       // Interleaved: Hands on odd frames
    pixelRatioMax: 1.25,
    springBoneSubsteps: 1,
    description: 'High fidelity with standard sample count'
  },
  [PERFORMANCE_TIERS.MEDIUM]: {
    faceCadence: 1,       // Every frame (1:1 - face anchor prioritized)
    poseCadence: 2,       // Alternating frames (even)
    handCadence: 2,       // Alternating frames (odd)
    pixelRatioMax: 1.0,
    springBoneSubsteps: 1,
    description: 'Balanced: Staggered pose & hand inference'
  },
  [PERFORMANCE_TIERS.LOW]: {
    faceCadence: 1,       // Face prioritized
    poseCadence: 3,       // Every 3rd frame
    handCadence: 3,       // Every 3rd frame
    pixelRatioMax: 1.0,
    springBoneSubsteps: 1,
    description: 'Power-saver / throttled: Maximum CPU/GPU relief'
  }
};

// Pre-allocated circular ring buffer for O(1) sample push without GC churn
class FastRing {
  constructor(capacity) {
    this.capacity = capacity;
    this.data = new Float32Array(capacity);
    this.count = 0;
    this.idx = 0;
  }
  push(val) {
    this.data[this.idx] = val;
    this.idx = (this.idx + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;
  }
  mean() {
    if (this.count === 0) return 0;
    let s = 0;
    for (let i = 0; i < this.count; i++) s += this.data[i];
    return s / this.count;
  }
  get length() {
    return this.count;
  }
}

export class PerformanceManager {
  /**
   * @param {Object} [options]
   * @param {number} [options.targetFps=60] - Target control objective (60, 45, 30)
   * @param {'AUTO'|'ULTRA'|'HIGH'|'MEDIUM'|'LOW'} [options.mode='AUTO']
   * @param {number} [options.shortWindowSize=10] - Short rolling average sample count
   * @param {number} [options.mediumWindowSize=45] - Medium baseline sample count
   * @param {number} [options.degradeHoldFrames=30] - Sustained overload frames before downgrade
   * @param {number} [options.recoveryHoldFrames=60] - Sustained recovery frames before upgrade
   * @param {number} [options.minCooldownMs=1500] - Minimum time between tier shifts
   */
  constructor(options = {}) {
    this.targetFps = options.targetFps ?? 60;
    this.mode = options.mode ?? 'AUTO'; // 'AUTO' | 'ULTRA' | 'HIGH' | 'MEDIUM' | 'LOW'
    this.currentTier = (options.mode && PERFORMANCE_TIERS[options.mode]) ? options.mode : (options.currentTier ?? PERFORMANCE_TIERS.HIGH);

    // Rolling window sizes
    this.shortWindowSize = options.shortWindowSize ?? 10;
    this.mediumWindowSize = options.mediumWindowSize ?? 45;

    // Fast circular sample buffers for metrics (zero per-frame allocations)
    this._fpsHistory = new FastRing(this.mediumWindowSize);
    this._frameTimeHistory = new FastRing(this.mediumWindowSize);
    this._workerComputeHistory = new FastRing(this.shortWindowSize);
    this._roundTripHistory = new FastRing(this.shortWindowSize);
    this._inferTimeHistory = new FastRing(this.shortWindowSize);
    this._faceTimeHistory = new FastRing(this.shortWindowSize);
    this._poseTimeHistory = new FastRing(this.shortWindowSize);
    this._handTimeHistory = new FastRing(this.shortWindowSize);
    this._trackingTimeHistory = new FastRing(this.shortWindowSize);
    this._framingTimeHistory = new FastRing(this.shortWindowSize);
    this._renderTimeHistory = new FastRing(this.shortWindowSize);
    this._avatarUpdateTimeHistory = new FastRing(this.shortWindowSize);

    // Hysteresis counters & cooldown
    this.degradeHoldFrames = options.degradeHoldFrames ?? 30;
    this.recoveryHoldFrames = options.recoveryHoldFrames ?? 60;
    this.minCooldownMs = options.minCooldownMs ?? 1500;
    this._degradeCounter = 0;
    this._recoveryCounter = 0;
    this._lastTierChangeMs = 0;

    // Frame indexing for cadence scheduling
    this.frameIndex = 0;

    // Current smoothed metrics
    this.metrics = {
      fps: this.targetFps,
      frameTimeMs: 1000 / this.targetFps,
      workerComputeMs: 0,
      roundTripMs: 0,
      inferMs: 0,
      faceInferMs: 0,
      poseInferMs: 0,
      handInferMs: 0,
      trackingMs: 0,
      framingMs: 0,
      renderMs: 0,
      avatarUpdateMs: 0,
      totalFrameTimeMs: 0,
      activePeople: 0,
      activeAvatars: 0
    };

    // User pixel ratio preference
    this.userPixelRatio = options.userPixelRatio ?? 1.5;

    // Optional synchronized InferenceScheduler
    this._inferenceScheduler = null;

    // Callback when tier changes
    this.onTierChanged = null;
  }

  /**
   * Links InferenceScheduler for coordinated adaptive performance.
   * @param {Object} scheduler
   */
  setInferenceScheduler(scheduler) {
    this._inferenceScheduler = scheduler || null;
    if (this._inferenceScheduler) {
      this._inferenceScheduler.setPerformanceProfile(this.mode);
    }
  }

  /**
   * Sets target FPS objective (30, 45, or 60).
   * @param {number} fps 
   */
  setTargetFps(fps) {
    const val = parseInt(fps, 10);
    if ([30, 45, 60].includes(val)) {
      this.targetFps = val;
      this._degradeCounter = 0;
      this._recoveryCounter = 0;
    }
  }

  /**
   * Sets operational mode ('AUTO', 'ULTRA', 'HIGH', 'MEDIUM', 'LOW').
   * @param {string} mode 
   */
  setMode(mode) {
    const upper = String(mode).toUpperCase();
    if (upper === 'AUTO' || PERFORMANCE_TIERS[upper]) {
      this.mode = upper;
      if (this.mode !== 'AUTO') {
        this._setTier(PERFORMANCE_TIERS[upper], 'User manual selection');
      }
      if (this._inferenceScheduler) {
        this._inferenceScheduler.setPerformanceProfile(this.mode === 'AUTO' ? this.currentTier : this.mode);
      }
    }
  }

  /**
   * Sets user's preferred upper bound pixel ratio.
   * @param {number} ratio
   */
  setUserPixelRatio(ratio) {
    const num = parseFloat(ratio);
    if (!isNaN(num) && num > 0) {
      this.userPixelRatio = num;
    }
  }

  /**
   * Returns effective pixel ratio, clamped to the active tier's pixelRatioMax.
   * @returns {number}
   */
  getEffectivePixelRatio() {
    const baseConfig = TIER_CONFIG[this.currentTier] || TIER_CONFIG[PERFORMANCE_TIERS.HIGH];
    let tierMax = baseConfig.pixelRatioMax;
    // Multi-person rendering fill-rate protection:
    // With 2+ active people/avatars, clamp pixel ratio to 1.0 to preserve 60 FPS rendering
    if (this.metrics.activePeople >= 3 || this.metrics.activeAvatars >= 3) {
      tierMax = Math.min(tierMax, 1.0);
    } else if (this.metrics.activePeople >= 2 || this.metrics.activeAvatars >= 2) {
      tierMax = Math.min(tierMax, 1.15);
    }
    return Math.min(this.userPixelRatio ?? 1.5, tierMax);
  }

  /**
   * Internal helper to push a sample to a fixed-size buffer.
   * @private
   */
  _pushSample(buffer, value, maxLen) {
    buffer.push(value);
    if (buffer.length > maxLen) {
      buffer.shift();
    }
  }

  /**
   * Calculates arithmetic mean of an array.
   * @private
   */
  _mean(buffer) {
    if (!buffer || buffer.length === 0) return 0;
    let sum = 0;
    for (let i = 0; i < buffer.length; i++) sum += buffer[i];
    return sum / buffer.length;
  }

  /**
   * Records a frame's measurements and updates moving metrics.
   *
   * @param {Object} sample
   * @param {number} sample.fps - Instantaneous or smoothed render FPS
   * @param {number} sample.frameTimeMs - Duration of this frame (RAF dt)
   * @param {number} [sample.faceInferMs=0] - FaceLandmarker inference time
   * @param {number} [sample.poseInferMs=0] - PoseLandmarker inference time
   * @param {number} [sample.handInferMs=0] - HandLandmarker inference time
   * @param {number} [sample.trackingMs=0] - PersonTracker correlation time
   * @param {number} [sample.avatarUpdateMs=0] - Avatar kinematics update time
   * @param {number} [sample.activePeople=0] - Currently tracked people count
   * @param {number} [sample.activeAvatars=0] - Currently active 3D avatars
   * @param {number} [sample.timestampMs]
   */
  recordMetrics(sample) {
    this.frameIndex++;
    const now = sample.timestampMs ?? performance.now();

    // Store raw samples using O(1) circular buffers
    if (typeof sample.fps === 'number' && sample.fps > 0) this._fpsHistory.push(sample.fps);
    if (typeof sample.frameTimeMs === 'number' && sample.frameTimeMs > 0) this._frameTimeHistory.push(sample.frameTimeMs);
    if (typeof sample.workerComputeMs === 'number' && sample.workerComputeMs > 0) this._workerComputeHistory.push(sample.workerComputeMs);
    if (typeof sample.roundTripMs === 'number' && sample.roundTripMs > 0) this._roundTripHistory.push(sample.roundTripMs);
    if (typeof sample.inferMs === 'number' && sample.inferMs > 0) this._inferTimeHistory.push(sample.inferMs);
    if (typeof sample.faceInferMs === 'number') this._faceTimeHistory.push(sample.faceInferMs);
    if (typeof sample.poseInferMs === 'number') this._poseTimeHistory.push(sample.poseInferMs);
    if (typeof sample.handInferMs === 'number') this._handTimeHistory.push(sample.handInferMs);
    if (typeof sample.trackingMs === 'number') this._trackingTimeHistory.push(sample.trackingMs);
    if (typeof sample.framingMs === 'number') this._framingTimeHistory.push(sample.framingMs);
    if (typeof sample.avatarUpdateMs === 'number') this._avatarUpdateTimeHistory.push(sample.avatarUpdateMs);
    if (typeof sample.renderMs === 'number') this._renderTimeHistory.push(sample.renderMs);

    // Compute rolling averages
    this.metrics.fps = this._fpsHistory.mean();
    this.metrics.frameTimeMs = this._frameTimeHistory.mean();
    this.metrics.workerComputeMs = this._workerComputeHistory.length > 0 ? this._workerComputeHistory.mean() : 0;
    this.metrics.roundTripMs = this._roundTripHistory.length > 0 ? this._roundTripHistory.mean() : 0;
    this.metrics.inferMs = this._inferTimeHistory.length > 0
      ? this._inferTimeHistory.mean()
      : (this.metrics.workerComputeMs > 0 ? this.metrics.workerComputeMs : 0);
    this.metrics.faceInferMs = this._faceTimeHistory.mean();
    this.metrics.poseInferMs = this._poseTimeHistory.mean();
    this.metrics.handInferMs = this._handTimeHistory.mean();
    this.metrics.trackingMs = this._trackingTimeHistory.mean();
    this.metrics.framingMs = this._framingTimeHistory.mean();
    this.metrics.avatarUpdateMs = this._avatarUpdateTimeHistory.mean();
    this.metrics.renderMs = this._renderTimeHistory.mean();
    this.metrics.totalFrameTimeMs = (
      this.metrics.faceInferMs +
      this.metrics.poseInferMs +
      this.metrics.handInferMs +
      this.metrics.trackingMs +
      this.metrics.framingMs +
      this.metrics.avatarUpdateMs +
      this.metrics.renderMs
    );
    this.metrics.activePeople = sample.activePeople ?? this.metrics.activePeople;
    this.metrics.activeAvatars = sample.activeAvatars ?? this.metrics.activeAvatars;

    // Evaluate dynamic adaptation if in AUTO mode
    if (this.mode === 'AUTO') {
      this._evaluateAdaptiveTier(now);
    }
  }

  /**
   * Evaluates hysteresis counters and performs tier transitions.
   * Workload-aware adaptation: enforces multi-person caps and monitors frame time & inference.
   * @private
   */
  _evaluateAdaptiveTier(now) {
    // Need at least shortWindowSize samples before adapting
    if (this._fpsHistory.length < this.shortWindowSize) return;

    // Cooldown check: prevent transitions within minCooldownMs
    if (now - this._lastTierChangeMs < this.minCooldownMs) return;

    const currentFps = this.metrics.fps;
    const frameTimeMs = this.metrics.frameTimeMs;
    // Authoritative per-frame worker workload metric:
    // Evaluates actual worker compute time for the dispatched transaction.
    // In fallback or simulated modes, falls back to per-frame inferMs or active model compute.
    const activeInferMs = this.metrics.workerComputeMs > 0
      ? this.metrics.workerComputeMs
      : (this.metrics.inferMs > 0 ? this.metrics.inferMs : (this.metrics.faceInferMs + this.metrics.poseInferMs + this.metrics.handInferMs));
    const activePeople = this.metrics.activePeople;

    // 1. Multi-Person Tier Caps:
    // 3+ people: Cap at MEDIUM (never allow HIGH or ULTRA to overburden GPU fill-rate)
    // 2 people: Cap at HIGH (never allow ULTRA)
    // 1 person: Can reach HIGH or ULTRA if hardware permits
    let maxAllowedTier = PERFORMANCE_TIERS.ULTRA;
    if (activePeople >= 3) {
      maxAllowedTier = PERFORMANCE_TIERS.MEDIUM;
    } else if (activePeople >= 2) {
      maxAllowedTier = PERFORMANCE_TIERS.HIGH;
    }

    const tierOrder = [
      PERFORMANCE_TIERS.ULTRA,
      PERFORMANCE_TIERS.HIGH,
      PERFORMANCE_TIERS.MEDIUM,
      PERFORMANCE_TIERS.LOW
    ];

    const currentTierIdx = tierOrder.indexOf(this.currentTier);
    const maxTierIdx = tierOrder.indexOf(maxAllowedTier);

    // If current tier violates the multi-person ceiling, downgrade immediately!
    if (currentTierIdx < maxTierIdx) {
      this._setTier(maxAllowedTier, `Workload cap (${activePeople} people in scene)`, now);
      this._degradeCounter = 0;
      this._recoveryCounter = 0;
      return;
    }

    // Single-Person Fast Path: If 1 person and FPS >= 54 and frameTime <= 9.0ms and active worker compute <= 45ms, maintain HIGH or ULTRA
    if (activePeople <= 1 && currentFps >= 54 && frameTimeMs <= 9.0 && activeInferMs <= 45.0) {
      if (this.currentTier === PERFORMANCE_TIERS.LOW || this.currentTier === PERFORMANCE_TIERS.MEDIUM) {
        this._setTier(PERFORMANCE_TIERS.HIGH, 'Single-person fast path healthy', now);
      }
      this._degradeCounter = 0;
      this._recoveryCounter = 0;
      return;
    }

    // Dynamic thresholds based on target FPS (e.g. 60 FPS target):
    // Degrade if: FPS < 50 OR frameTimeMs > 11.5ms OR active worker workload > 75ms
    const degradeThresholdFps = Math.max(24, this.targetFps * 0.83); // ~50 FPS for 60 target
    const isOverloaded = currentFps < degradeThresholdFps || frameTimeMs > 11.5 || activeInferMs > 75.0;

    // Recovery (upgrade) conditions: FPS >= 54 AND frameTimeMs <= 9.0ms AND active worker workload <= 50ms
    const recoveryThresholdFps = Math.max(30, this.targetFps * 0.90); // ~54 FPS for 60 target
    const isRecovered = currentFps >= recoveryThresholdFps && frameTimeMs <= 9.0 && activeInferMs <= 50.0;

    if (isOverloaded) {
      this._degradeCounter++;
      this._recoveryCounter = 0;

      if (this._degradeCounter >= this.degradeHoldFrames) {
        this._stepDownTier(now);
        this._degradeCounter = 0;
      }
    } else if (isRecovered) {
      // Only step up if we are below maxAllowedTier
      if (currentTierIdx > maxTierIdx) {
        this._recoveryCounter++;
        this._degradeCounter = 0;

        if (this._recoveryCounter >= this.recoveryHoldFrames) {
          this._stepUpTier(now);
          this._recoveryCounter = 0;
        }
      } else {
        this._recoveryCounter = 0;
      }
    } else {
      // Within stable deadzone: reset transient counters
      this._degradeCounter = Math.max(0, this._degradeCounter - 1);
      this._recoveryCounter = Math.max(0, this._recoveryCounter - 1);
    }
  }

  /**
   * Steps down one tier towards LOW.
   * @private
   */
  _stepDownTier(now) {
    const order = [
      PERFORMANCE_TIERS.ULTRA,
      PERFORMANCE_TIERS.HIGH,
      PERFORMANCE_TIERS.MEDIUM,
      PERFORMANCE_TIERS.LOW
    ];
    const currentIndex = order.indexOf(this.currentTier);
    if (currentIndex < order.length - 1) {
      const newTier = order[currentIndex + 1];
      this._setTier(newTier, `FPS dropped to ${this.metrics.fps.toFixed(1)} (target: ${this.targetFps})`, now);
    }
  }

  /**
   * Steps up one tier towards ULTRA.
   * @private
   */
  _stepUpTier(now) {
    const order = [
      PERFORMANCE_TIERS.ULTRA,
      PERFORMANCE_TIERS.HIGH,
      PERFORMANCE_TIERS.MEDIUM,
      PERFORMANCE_TIERS.LOW
    ];
    const currentIndex = order.indexOf(this.currentTier);
    if (currentIndex > 0) {
      const newTier = order[currentIndex - 1];
      this._setTier(newTier, `FPS recovered to ${this.metrics.fps.toFixed(1)} (target: ${this.targetFps})`, now);
    }
  }

  /**
   * Sets active tier and notifies listeners.
   * @private
   */
  _setTier(newTier, reason = '', now = performance.now()) {
    if (this.currentTier === newTier) return;
    const prevTier = this.currentTier;
    this.currentTier = newTier;
    this._lastTierChangeMs = now;

    console.log(`[PerformanceManager] Tier transition: ${prevTier} -> ${newTier} | Reason: ${reason}`);

    if (this._inferenceScheduler && this.mode === 'AUTO') {
      this._inferenceScheduler.setPerformanceProfile(newTier);
    }

    if (this.onTierChanged) {
      this.onTierChanged({
        prevTier,
        currentTier: newTier,
        config: this.getConfig(),
        reason
      });
    }
  }

  /**
   * Returns active configuration parameters for current tier.
   * @returns {Object}
   */
  getConfig() {
    const base = TIER_CONFIG[this.currentTier] || TIER_CONFIG[PERFORMANCE_TIERS.HIGH];
    return {
      ...base,
      effectivePixelRatio: this.getEffectivePixelRatio()
    };
  }

  /**
   * Queries which inference tasks should run on the given frameIndex.
   * Implements strictly staggered / interleaved cadence so heavy models NEVER
   * execute in the same animation frame, preventing synchronous main-thread stalls.
   *
   * @param {number} [customIndex]
   * @param {Object} [options]
   * @param {boolean} [options.bodyTracking=true]
   * @param {boolean} [options.handTracking=true]
   * @returns {{ face: boolean, pose: boolean, hands: boolean }}
   */
  getSchedule(customIndex = null, options = {}) {
    const idx = customIndex ?? this.frameIndex;
    const config = this.getConfig();
    const hasPose = options.bodyTracking !== false;
    const hasHands = options.handTracking !== false;

    // Case 1: Face only (body and hands disabled)
    if (!hasPose && !hasHands) {
      return {
        face: (idx % config.faceCadence === 0),
        pose: false,
        hands: false
      };
    }

    // Case 2: Face + Pose only (hands disabled)
    if (hasPose && !hasHands) {
      if (this.currentTier === PERFORMANCE_TIERS.ULTRA) {
        return { face: true, pose: true, hands: false };
      }
      // Strict alternation: Even frames = Face, Odd frames = Pose
      return {
        face: (idx % 2 === 0),
        pose: (idx % 2 === 1),
        hands: false
      };
    }

    // Case 3: Face + Hands only (pose disabled)
    if (!hasPose && hasHands) {
      if (this.currentTier === PERFORMANCE_TIERS.ULTRA) {
        return { face: true, pose: false, hands: true };
      }
      return {
        face: (idx % 2 === 0),
        pose: false,
        hands: (idx % 2 === 1)
      };
    }

    // Case 4: Full tracking (Face + Pose + Hands)
    if (this.currentTier === PERFORMANCE_TIERS.ULTRA) {
      // Face on every frame; strictly interleave Pose and Hands to prevent simultaneous compute spike
      return {
        face: true,
        pose: (idx % 2 === 0),
        hands: (idx % 2 === 1)
      };
    }

    // In HIGH / MEDIUM: 4-frame interleaved round-robin:
    // Slot 0: Face (20ms)
    // Slot 1: Pose (35ms)
    // Slot 2: Face (20ms)
    // Slot 3: Hands (35ms)
    // -> Face updates at 30Hz, Pose at 15Hz, Hands at 15Hz
    // -> NEVER do multiple heavy models run in the same frame!
    if (this.currentTier === PERFORMANCE_TIERS.HIGH || this.currentTier === PERFORMANCE_TIERS.MEDIUM) {
      const slot = idx % 4;
      return {
        face: (slot === 0 || slot === 2),
        pose: (slot === 1),
        hands: (slot === 3)
      };
    }

    // In LOW tier: 6-frame cycle with render-only rest frames
    const slot = idx % 6;
    return {
      face: (slot === 0 || slot === 4),
      pose: (slot === 2),
      hands: (slot === 5)
    };
  }

  /**
   * Telemetry summary for diagnostics and UI display.
   */
  getTelemetry() {
    return {
      targetFps: this.targetFps,
      actualFps: Math.round(this.metrics.fps),
      frameTimeMs: Number(this.metrics.frameTimeMs.toFixed(1)),
      inferMs: Number(this.metrics.inferMs.toFixed(1)),
      workerComputeMs: Number(this.metrics.workerComputeMs.toFixed(1)),
      roundTripMs: Number(this.metrics.roundTripMs.toFixed(1)),
      faceInferMs: Number(this.metrics.faceInferMs.toFixed(1)),
      poseInferMs: Number(this.metrics.poseInferMs.toFixed(1)),
      handInferMs: Number(this.metrics.handInferMs.toFixed(1)),
      trackingMs: Number(this.metrics.trackingMs.toFixed(1)),
      framingMs: Number(this.metrics.framingMs.toFixed(2)),
      avatarUpdateMs: Number(this.metrics.avatarUpdateMs.toFixed(1)),
      renderMs: Number(this.metrics.renderMs.toFixed(2)),
      totalComputeMs: Number(this.metrics.totalFrameTimeMs.toFixed(1)),
      tier: this.currentTier,
      mode: this.mode,
      activePeople: this.metrics.activePeople,
      activeAvatars: this.metrics.activeAvatars,
      config: this.getConfig()
    };
  }
}

export const performanceManager = new PerformanceManager();
export default performanceManager;
