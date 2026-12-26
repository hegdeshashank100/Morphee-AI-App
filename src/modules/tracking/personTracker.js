/**
 * PersonTracker — Spatial & Temporal Identity Tracker for Morphee AI
 *
 * ARCHITECTURAL NOTICE:
 * MediaPipe detection indices are frame-local result slots and MUST NOT be used as persistent person identities.
 * PersonTracker correlates raw multi-face, multi-pose, and multi-hand detections across consecutive frames using:
 *  - Spatial centroid distance & bounding box IoU
 *  - Velocity prediction (p_pred = p + v * dt)
 *  - Ambiguity & crossing shields (directional momentum preservation)
 *  - Global optimal bipartite assignment (Kuhn-Munkres / Hungarian algorithm)
 *  - Anatomical pose and hand slot association
 *  - Anti-snapping reacquisition smoothing
 *  - Track state machine: INIT -> TRACKED -> COASTING -> REACQUIRED -> TERMINATED
 *
 * ABSOLUTE CONSTRAINTS:
 *  - Purely spatial/temporal tracking.
 *  - ZERO facial recognition, appearance classification, or biometric embeddings.
 */

/**
 * Rectangular Minimum-Cost Bipartite Matching (Kuhn-Munkres / Hungarian Algorithm).
 * Solves optimal 1-to-1 assignment between rows (e.g. tracks) and columns (e.g. detections).
 *
 * @param {Array<Array<number>>} costMatrix - costMatrix[r][c] is cost of assigning row r to col c
 * @param {number} [maxGatingCost=1.0] - Gating threshold (costs >= threshold are treated as unmatchable)
 * @returns {Array<{ row: number, col: number, cost: number }>}
 */
export function minCostBipartiteMatching(costMatrix, maxGatingCost = 1.0) {
  const numRows = costMatrix.length;
  if (numRows === 0) return [];
  const numCols = costMatrix[0].length;
  if (numCols === 0) return [];

  const n = Math.max(numRows, numCols);
  const BIG = 1e6;

  // Create square matrix of size n x n
  const matrix = Array.from({ length: n }, (_, r) =>
    Array.from({ length: n }, (_, c) => {
      if (r < numRows && c < numCols) {
        const val = costMatrix[r][c];
        return (val !== Infinity && !isNaN(val) && val < maxGatingCost) ? val : BIG;
      }
      return BIG;
    })
  );

  // Jonker-Volgenant / Kuhn-Munkres 1-based indexing
  const u = new Float64Array(n + 1);
  const v = new Float64Array(n + 1);
  const p = new Int32Array(n + 1);
  const way = new Int32Array(n + 1);

  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Float64Array(n + 1).fill(Infinity);
    const used = new Uint8Array(n + 1);

    do {
      used[j0] = 1;
      const i0 = p[j0];
      let delta = Infinity;
      let j1 = 0;

      for (let j = 1; j <= n; j++) {
        if (!used[j]) {
          const cur = matrix[i0 - 1][j - 1] - u[i0] - v[j];
          if (cur < minv[j]) {
            minv[j] = cur;
            way[j] = j0;
          }
          if (minv[j] < delta) {
            delta = minv[j];
            j1 = j;
          }
        }
      }

      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else {
          minv[j] -= delta;
        }
      }

      j0 = j1;
    } while (p[j0] !== 0);

    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0 !== 0);
  }

  // p[j] contains the row matched with column j (1-indexed)
  const matches = [];
  for (let j = 1; j <= numCols; j++) {
    const r = p[j] - 1;
    if (r >= 0 && r < numRows) {
      const cost = costMatrix[r][j - 1];
      if (cost !== Infinity && !isNaN(cost) && cost < maxGatingCost) {
        matches.push({ row: r, col: j - 1, cost });
      }
    }
  }

  return matches;
}

export class TrackedPerson {
  /**
   * @param {number} trackId
   * @param {{x: number, y: number}} centroid
   * @param {{x: number, y: number, width: number, height: number}} bbox
   * @param {number} scale
   * @param {number} timestampMs
   */
  constructor(trackId, centroid, bbox, scale, timestampMs) {
    this.trackId = trackId;
    this.state = 'INIT'; // 'INIT' | 'TRACKED' | 'COASTING' | 'REACQUIRED' | 'TERMINATED'

    // Spatial state
    this.centroid = { x: centroid.x, y: centroid.y };
    this.prevCentroid = { x: centroid.x, y: centroid.y };
    this.predictedCentroid = { x: centroid.x, y: centroid.y };
    this.velocity = { vx: 0, vy: 0 }; // Normalized units per second
    this.speed = 0;
    this.heading = 0;
    this.bbox = { ...bbox };
    this.scale = scale;

    // Lifespan & tracking stats
    this.age = 1;
    this.totalTrackedFrames = 1;
    this.missedFrames = 0;
    this.confidence = 1.0;
    this.createdAtMs = timestampMs;
    this.lastSeenMs = timestampMs;
    this.reacquisitionSmoothingFrames = 0;
    this.wasReacquired = false;
    this.displacement = 0;

    // Associated detection data (per-frame)
    this.face = null;
    this.pose = null;
    this.hands = [];
    this.lastHandSeenMs = timestampMs;
    this.handsStale = false;
    this.lastPoseSeenMs = timestampMs;
    this.poseStale = false;
  }

  /**
   * Predicts next position based on current velocity and time delta.
   * @param {number} dtSec
   */
  predict(dtSec) {
    const dt = Math.min(Math.max(dtSec, 0.001), 0.5);
    this.predictedCentroid.x = this.centroid.x + this.velocity.vx * dt;
    this.predictedCentroid.y = this.centroid.y + this.velocity.vy * dt;
    return this.predictedCentroid;
  }

  /**
   * Updates track with newly matched face detection.
   * @param {Object} detection
   * @param {number} dtSec
   * @param {number} timestampMs
   */
  update(detection, dtSec, timestampMs) {
    const dt = Math.min(Math.max(dtSec, 0.001), 0.5);

    // State machine transitions
    let wasReacquired = false;
    if (this.state === 'INIT') {
      this.state = 'TRACKED';
    } else if (this.state === 'COASTING') {
      this.state = 'REACQUIRED';
      wasReacquired = true;
      this.reacquisitionSmoothingFrames = 2;
    } else if (this.state === 'REACQUIRED') {
      this.state = 'TRACKED';
    }

    this.prevCentroid.x = this.centroid.x;
    this.prevCentroid.y = this.centroid.y;

    // Smooth coordinate transition on reacquisition to dampen visual avatar snapping
    if (this.reacquisitionSmoothingFrames > 0) {
      const alpha = (this.reacquisitionSmoothingFrames === 2) ? 0.70 : 0.90;
      this.centroid.x = this.centroid.x * (1 - alpha) + detection.centroid.x * alpha;
      this.centroid.y = this.centroid.y * (1 - alpha) + detection.centroid.y * alpha;
      this.reacquisitionSmoothingFrames--;
    } else {
      this.centroid.x = detection.centroid.x;
      this.centroid.y = detection.centroid.y;
    }

    // Instantaneous velocity calculation (based on physical movement)
    const instVx = (detection.centroid.x - this.prevCentroid.x) / dt;
    const instVy = (detection.centroid.y - this.prevCentroid.y) / dt;

    // Exponential Moving Average (EMA) smoothing for velocity (alpha = 0.45)
    this.velocity.vx = this.velocity.vx * 0.55 + instVx * 0.45;
    this.velocity.vy = this.velocity.vy * 0.55 + instVy * 0.45;
    this.speed = Math.hypot(this.velocity.vx, this.velocity.vy);
    this.heading = Math.atan2(this.velocity.vy, this.velocity.vx);

    this.bbox = { ...detection.bbox };
    this.scale = detection.scale;

    this.wasReacquired = wasReacquired;
    this.displacement = Math.hypot(detection.centroid.x - this.prevCentroid.x, detection.centroid.y - this.prevCentroid.y);
    this.missedFrames = 0;
    this.age++;
    this.totalTrackedFrames++;
    this.lastSeenMs = timestampMs;
    const faceConf = (typeof detection.confidence === 'number') ? detection.confidence : 0.95;
    this.confidence = faceConf;

    // Attach raw face detection data
    this.face = {
      detectionIndex: detection.detectionIndex,
      landmarks: detection.landmarks,
      blendshapes: detection.blendshapes,
      transformationMatrix: detection.transformationMatrix,
      confidence: faceConf
    };
  }

  /**
   * Coast track during temporary occlusion.
   * @param {number} dtSec
   * @param {number} timestampMs
   */
  coast(dtSec, timestampMs) {
    this.missedFrames++;
    this.age++;
    this.state = 'COASTING';

    const dt = Math.min(Math.max(dtSec, 0.001), 0.5);
    // Continue moving along velocity with physical time-decay
    this.centroid.x += this.velocity.vx * dt;
    this.centroid.y += this.velocity.vy * dt;

    // Physical exponential halflife decay (halflife ~0.8s: retains ~80% speed through brief 200ms crossing)
    const decay = Math.exp(-0.85 * dt);
    this.velocity.vx *= decay;
    this.velocity.vy *= decay;
    this.speed = Math.hypot(this.velocity.vx, this.velocity.vy);

    // Lower confidence proportionally to missed frames
    this.confidence = Math.max(0.15, 1.0 - (this.missedFrames * 0.05));
    this.face = null;
    if (this.missedFrames > 5) {
      this.pose = null;
      this.hands = [];
    }
  }

  /**
   * Convenience tracking metadata summary for diagnostic & telemetry consumers.
   */
  get tracking() {
    return {
      centroid: { ...this.centroid },
      bbox: { ...this.bbox },
      scale: this.scale,
      velocity: { ...this.velocity },
      speed: this.speed,
      heading: this.heading,
      age: this.age,
      missedFrames: this.missedFrames,
      confidence: this.confidence
    };
  }
}

export class PersonTracker {
  /**
   * @param {Object} [options]
   * @param {number} [options.maxMissedFrames=20]  — Coasting grace period (~600ms at 30 FPS).
   * @param {number} [options.maxGatingDistance=0.35] — Max normalized spatial matching distance.
   * @param {number} [options.maxPeople=4]
   */
  constructor(options = {}) {
    this.maxMissedFrames = options.maxMissedFrames ?? 20;
    this.maxGatingDistance = options.maxGatingDistance ?? 0.35;
    this.maxPeople = options.maxPeople ?? 4;

    this.tracks = new Map(); // trackId -> TrackedPerson
    this.nextTrackId = 1;
    this.lastTimestampMs = 0;
    this.totalTracksCreated = 0;

    // Rich diagnostic metrics
    this.lostFramesTotal = 0;
    this.reacquisitionsTotal = 0;
    this.trackIdSwitches = 0;
    this.primaryFocusChanges = 0;
    this.identitySwitches = 0;
    this.totalTracksTerminated = 0;
    this.duplicateDetectionsFiltered = 0;
    this.duplicateTracksPrevented = 0;
    this.averageJitter = 0;
    this.lastPrimaryTrackId = null;
    this.diagnostics = {};
  }

  /**
   * Updates maximum tracked capacity.
   * @param {number} num
   */
  setMaxPeople(num) {
    this.maxPeople = Math.max(1, parseInt(num, 10) || 4);
    if (this.tracks.size > this.maxPeople) {
      // Prioritize active tracked persons over coasting, then by age/confidence
      const sorted = Array.from(this.tracks.values()).sort((a, b) => {
        const stateWeight = (s) => (s === 'TRACKED' || s === 'REACQUIRED') ? 2 : (s === 'INIT' ? 1 : 0);
        const wDiff = stateWeight(b.state) - stateWeight(a.state);
        if (wDiff !== 0) return wDiff;
        return (b.confidence - a.confidence) || (b.totalTrackedFrames - a.totalTrackedFrames);
      });
      const toKeep = new Set(sorted.slice(0, this.maxPeople).map(t => t.trackId));
      for (const [id, track] of this.tracks.entries()) {
        if (!toKeep.has(id)) {
          track.state = 'TERMINATED';
          this.tracks.delete(id);
          this.totalTracksTerminated++;
        }
      }
    }
  }

  /**
   * Clears all tracks and resets TrackID counter.
   */
  reset() {
    this.tracks.clear();
    this.nextTrackId = 1;
    this.lastTimestampMs = 0;
    this.totalTracksCreated = 0;
    this.totalTracksTerminated = 0;
    this.duplicateDetectionsFiltered = 0;
    this.duplicateTracksPrevented = 0;
    this.lostFramesTotal = 0;
    this.reacquisitionsTotal = 0;
    this.trackIdSwitches = 0;
    this.primaryFocusChanges = 0;
    this.identitySwitches = 0;
    this.averageJitter = 0;
    this.lastPrimaryTrackId = null;
    this.diagnostics = {};
  }

  /**
   * Extracts spatial tracking features from raw face detections.
   * @private
   * @param {Object} faceResult
   * @returns {Array<Object>}
   */
  _extractFaceFeatures(faceResult) {
    if (!faceResult || !Array.isArray(faceResult.faces) || faceResult.faces.length === 0) {
      return [];
    }

    const count = faceResult.faces.length;
    const features = [];

    for (let i = 0; i < count; i++) {
      const landmarks = faceResult.faces[i];
      if (!landmarks || landmarks.length === 0) continue;

      let minX = Infinity, maxX = -Infinity;
      let minY = Infinity, maxY = -Infinity;

      // Sample key boundary landmarks for high-speed bounding box
      // (10=forehead, 152=chin, 234=right cheek, 454=left cheek, 1=nose)
      for (let j = 0; j < landmarks.length; j += 4) {
        const lm = landmarks[j];
        if (lm.x < minX) minX = lm.x;
        if (lm.x > maxX) maxX = lm.x;
        if (lm.y < minY) minY = lm.y;
        if (lm.y > maxY) maxY = lm.y;
      }

      const width = Math.max(0.01, maxX - minX);
      const height = Math.max(0.01, maxY - minY);
      const centroid = {
        x: (minX + maxX) * 0.5,
        y: (minY + maxY) * 0.5
      };
      const scale = Math.sqrt(width * height);

      features.push({
        detectionIndex: i,
        centroid,
        bbox: { x: minX, y: minY, width, height },
        scale,
        landmarks,
        blendshapes: faceResult.blendshapes?.[i] || [],
        transformationMatrix: faceResult.transformationMatrices?.[i] || [],
        confidence: faceResult.confidences?.[i] ?? faceResult.confidence ?? 0.95
      });
    }

    // Intra-frame duplicate suppression (Non-Maximum Suppression):
    // If two face detections heavily overlap (IoU > 0.35 or centroids closer than 0.08),
    // they represent the same physical face detected multiple times by MediaPipe.
    if (features.length <= 1) {
      return features;
    }

    const deduped = [];
    for (const feat of features) {
      let isDuplicate = false;
      for (const kept of deduped) {
        const dist = Math.hypot(feat.centroid.x - kept.centroid.x, feat.centroid.y - kept.centroid.y);
        const interX1 = Math.max(feat.bbox.x, kept.bbox.x);
        const interY1 = Math.max(feat.bbox.y, kept.bbox.y);
        const interX2 = Math.min(feat.bbox.x + feat.bbox.width, kept.bbox.x + kept.bbox.width);
        const interY2 = Math.min(feat.bbox.y + feat.bbox.height, kept.bbox.y + kept.bbox.height);
        const interArea = Math.max(0, interX2 - interX1) * Math.max(0, interY2 - interY1);
        const unionArea = (feat.bbox.width * feat.bbox.height) + (kept.bbox.width * kept.bbox.height) - interArea;
        const iou = unionArea > 0 ? interArea / unionArea : 0;

        if (iou > 0.35 || dist < 0.08) {
          isDuplicate = true;
          this.duplicateDetectionsFiltered++;
          break;
        }
      }
      if (!isDuplicate) {
        deduped.push(feat);
      }
    }

    return deduped;
  }

  /**
   * Calculates spatial & velocity cost between a track and candidate face detection.
   * Includes crossing / ambiguity shield.
   * @private
   * @param {TrackedPerson} track
   * @param {Object} detection
   * @param {boolean} [inAmbiguityZone=false]
   * @returns {number}
   */
  _computeMatchingCost(track, detection, inAmbiguityZone = false) {
    const pred = track.predictedCentroid;
    const det = detection.centroid;

    // Euclidean distance from predicted position
    const dist = Math.hypot(det.x - pred.x, det.y - pred.y);
    if (dist > this.maxGatingDistance) {
      return Infinity; // Gated out
    }

    // Bounding Box IoU
    const b1 = track.bbox;
    const b2 = detection.bbox;
    const interX1 = Math.max(b1.x, b2.x);
    const interY1 = Math.max(b1.y, b2.y);
    const interX2 = Math.min(b1.x + b1.width, b2.x + b2.width);
    const interY2 = Math.min(b1.y + b1.height, b2.y + b2.height);
    const interArea = Math.max(0, interX2 - interX1) * Math.max(0, interY2 - interY1);
    const unionArea = (b1.width * b1.height) + (b2.width * b2.height) - interArea;
    const iou = unionArea > 0 ? interArea / unionArea : 0;

    // Scale difference penalty
    const maxScale = Math.max(track.scale, detection.scale, 0.001);
    const scaleDiff = Math.abs(track.scale - detection.scale) / maxScale;

    // In ambiguity zone, increase weight of scale consistency and distance
    const distWeight = inAmbiguityZone ? 0.50 : 0.60;
    const iouWeight = inAmbiguityZone ? 0.20 : 0.25;
    const scaleWeight = inAmbiguityZone ? 0.30 : 0.15;

    let cost = (dist * distWeight) + ((1 - iou) * iouWeight) + (scaleDiff * scaleWeight);

    // ── Ambiguity / Crossing Shield ──
    // Directional velocity momentum: reward candidate consistent with velocity direction
    const speed = Math.hypot(track.velocity.vx, track.velocity.vy);
    if (speed > 0.03) {
      const dirX = det.x - track.centroid.x;
      const dirY = det.y - track.centroid.y;
      const dispLen = Math.hypot(dirX, dirY);
      if (dispLen > 0.005) {
        const cosAngle = (track.velocity.vx * dirX + track.velocity.vy * dirY) / (speed * dispLen);
        if (inAmbiguityZone) {
          // Heightened momentum sensitivity in crossing zone
          if (cosAngle > 0.25) {
            cost -= 0.22 * cosAngle; // Strong momentum preservation bonus
          } else if (cosAngle < -0.15) {
            cost += 0.40 * Math.abs(cosAngle); // Strong penalty for reversing trajectory
          }
        } else {
          if (cosAngle > 0.3) {
            cost -= 0.12 * cosAngle; // Momentum bonus
          } else if (cosAngle < -0.3) {
            cost += 0.20 * Math.abs(cosAngle); // Momentum penalty
          }
        }
      }
    }

    return Math.max(0, cost);
  }

  /**
   * Primary frame update method.
   *
   * @param {Object} faceResult — Normalized Phase 3 face results
   * @param {Object} bodyResult — Normalized Phase 4 pose and hand results
   * @param {number} timestampMs — Current frame timestamp in ms
   * @returns {{
   *   trackedPersons: Array<TrackedPerson>,
   *   activeCount: number,
   *   diagnostics: Object
   * }}
   */
  update(faceResult, bodyResult, timestampMs = performance.now()) {
    // Monotonicity check
    if (this.lastTimestampMs > 0 && timestampMs < this.lastTimestampMs) {
      console.warn('[PersonTracker] Out-of-order frame timestamp rejected:', timestampMs, '<', this.lastTimestampMs);
      const surviving = Array.from(this.tracks.values()).filter(t => t.state !== 'TERMINATED');
      return {
        trackedPersons: surviving,
        activeCount: surviving.filter(t => t.state === 'TRACKED' || t.state === 'INIT' || t.state === 'REACQUIRED').length,
        diagnostics: this.diagnostics
      };
    }

    const dtSec = this.lastTimestampMs > 0 ? Math.max(0.001, (timestampMs - this.lastTimestampMs) / 1000) : 0.033;
    this.lastTimestampMs = timestampMs;

    const faceDetections = this._extractFaceFeatures(faceResult);
    const activeTracks = Array.from(this.tracks.values()).filter(t => t.state !== 'TERMINATED');

    // Step 1: Predict positions for all existing tracks
    for (const track of activeTracks) {
      track.predict(dtSec);
    }

    // Detect proximity / Ambiguity Zone: tracks in close proximity or with overlapping bounding boxes
    const ambiguitySet = new Set();
    for (let i = 0; i < activeTracks.length; i++) {
      for (let j = i + 1; j < activeTracks.length; j++) {
        const t1 = activeTracks[i];
        const t2 = activeTracks[j];
        const d = Math.hypot(t1.predictedCentroid.x - t2.predictedCentroid.x, t1.predictedCentroid.y - t2.predictedCentroid.y);
        const touchDist = (t1.scale + t2.scale) * 1.5;
        if (d < 0.22 || d < touchDist) {
          ambiguitySet.add(t1.trackId);
          ambiguitySet.add(t2.trackId);
        }
      }
    }

    // Step 2: Optimal Bipartite Matching (Kuhn-Munkres)
    const matchedTrackIds = new Set();
    const matchedDetectionIndices = new Set();

    if (activeTracks.length > 0 && faceDetections.length > 0) {
      // Build N x M cost matrix
      const costMatrix = [];
      for (let t = 0; t < activeTracks.length; t++) {
        const track = activeTracks[t];
        const inAmbiguity = ambiguitySet.has(track.trackId);
        const row = [];
        for (let d = 0; d < faceDetections.length; d++) {
          row.push(this._computeMatchingCost(track, faceDetections[d], inAmbiguity));
        }
        costMatrix.push(row);
      }

      const matches = minCostBipartiteMatching(costMatrix, this.maxGatingDistance);

      for (const match of matches) {
        const track = activeTracks[match.row];
        const det = faceDetections[match.col];
        track.update(det, dtSec, timestampMs);

        if (track.wasReacquired) {
          this.reacquisitionsTotal++;
          track.wasReacquired = false;
        }

        const jitter = track.displacement || 0;
        this.averageJitter = this.averageJitter * 0.9 + jitter * 0.1;
        matchedTrackIds.add(track.trackId);
        matchedDetectionIndices.add(det.detectionIndex);
      }
    }

    // Step 3: Handle unmatched existing tracks (Coasting vs Termination)
    for (const track of activeTracks) {
      if (!matchedTrackIds.has(track.trackId)) {
        this.lostFramesTotal++;
        if (track.missedFrames < this.maxMissedFrames) {
          track.coast(dtSec, timestampMs);
        } else {
          track.state = 'TERMINATED';
          this.tracks.delete(track.trackId);
          this.totalTracksTerminated++;
        }
      }
    }

    // Step 4: Spawn new tracks for unmatched face detections (up to maxPeople capacity)
    for (const det of faceDetections) {
      if (!matchedDetectionIndices.has(det.detectionIndex)) {
        // Spatial proximity guard: do not spawn a duplicate track if an existing active/coasting
        // track is already at this physical location (< 0.10 distance).
        const tooCloseToExistingTrack = Array.from(this.tracks.values()).some(t => {
          if (t.state === 'TERMINATED') return false;
          return Math.hypot(t.centroid.x - det.centroid.x, t.centroid.y - det.centroid.y) < 0.10;
        });

        if (tooCloseToExistingTrack) {
          this.duplicateTracksPrevented++;
        } else if (this.tracks.size < this.maxPeople) {
          const newId = this.nextTrackId++;
          const newTrack = new TrackedPerson(newId, det.centroid, det.bbox, det.scale, timestampMs);
          const initialConf = (typeof det.confidence === 'number') ? det.confidence : 0.95;
          newTrack.confidence = initialConf;
          newTrack.face = {
            detectionIndex: det.detectionIndex,
            landmarks: det.landmarks,
            blendshapes: det.blendshapes,
            transformationMatrix: det.transformationMatrix,
            confidence: initialConf
          };
          this.tracks.set(newId, newTrack);
          this.totalTracksCreated++;
        }
      }
    }

    // Step 5: Spatial Association of Poses
    this._associatePoses(bodyResult);

    // Step 6: Spatial Association of Hands
    this._associateHands(bodyResult);

    // Filter surviving active tracks for downstream consumers
    const survivingTracks = Array.from(this.tracks.values()).filter(t => t.state !== 'TERMINATED');
    const activeCount = survivingTracks.filter(t => t.state === 'TRACKED' || t.state === 'INIT' || t.state === 'REACQUIRED').length;

    // Track primary focus changes (frontmost / active person change)
    const primaryTrack = survivingTracks.find(t => t.state === 'TRACKED' || t.state === 'INIT' || t.state === 'REACQUIRED') || survivingTracks[0];
    const currentPrimaryId = primaryTrack ? primaryTrack.trackId : null;
    if (this.lastPrimaryTrackId !== null && currentPrimaryId !== null && currentPrimaryId !== this.lastPrimaryTrackId) {
      this.primaryFocusChanges++;
    }
    this.lastPrimaryTrackId = currentPrimaryId;

    // Extract landmark counts and confidences for diagnostic telemetry
    const validFaceLandmarks = primaryTrack?.face?.landmarks?.length || (faceDetections[0]?.landmarks?.length || 0);
    const validPoseLandmarks = primaryTrack?.pose?.landmarks?.length || (bodyResult?.poses?.[0]?.landmarks?.length || 0);
    const detectedHandsCount = bodyResult?.handCount ?? (bodyResult?.hands?.length || 0);
    const faceConf = faceDetections.length > 0 ? 0.96 : (survivingTracks.some(t => t.state === 'COASTING') ? 0.45 : 0);
    const poseConf = bodyResult?.poseConfidence ?? (validPoseLandmarks > 0 ? 0.88 : 0);
    const handConf = bodyResult?.handConfidence ?? (detectedHandsCount > 0 ? 0.90 : 0);

    this.diagnostics = {
      totalTracksCreated: this.totalTracksCreated,
      totalTracksTerminated: this.totalTracksTerminated,
      duplicateDetectionsFiltered: this.duplicateDetectionsFiltered,
      duplicateTracksPrevented: this.duplicateTracksPrevented,
      activeTracks: activeCount,
      coastingTracks: survivingTracks.filter(t => t.state === 'COASTING').length,
      lostFramesTotal: this.lostFramesTotal,
      reacquisitionsTotal: this.reacquisitionsTotal,
      trackIdSwitches: this.trackIdSwitches,
      primaryFocusChanges: this.primaryFocusChanges,
      identitySwitches: this.identitySwitches,
      averageJitter: parseFloat(this.averageJitter.toFixed(4)),
      faceConfidence: parseFloat(faceConf.toFixed(2)),
      poseConfidence: parseFloat(poseConf.toFixed(2)),
      handConfidence: parseFloat(handConf.toFixed(2)),
      validFaceLandmarks,
      validPoseLandmarks,
      detectedHandsCount,
      timestampMs
    };

    return {
      trackedPersons: survivingTracks,
      activeCount,
      diagnostics: this.diagnostics
    };
  }

  /**
   * Spatially associates detected poses with active tracked persons.
   * Compares face centroid with pose nose (0) and shoulder midpoint (11, 12).
   * Solves globally optimal assignment with anatomical geometry checks.
   * @private
   * @param {Object} bodyResult
   */
  _associatePoses(bodyResult) {
    if (!bodyResult) return;
    if (bodyResult.isPoseSkipped === true) {
      // Pose inference was skipped on this frame by adaptive scheduling; check staleness
      for (const track of this.tracks.values()) {
        if (this.lastTimestampMs - (track.lastPoseSeenMs || 0) > 1000) {
          track.poseStale = true;
        }
      }
      return;
    }

    const availablePoses = (Array.isArray(bodyResult.poses) && bodyResult.poses.length > 0)
      ? [...bodyResult.poses]
      : [];

    const tracksList = Array.from(this.tracks.values()).filter(t => t.state !== 'TERMINATED');

    if (availablePoses.length === 0) {
      for (const track of tracksList) {
        this._expirePose(track);
      }
      return;
    }

    // Build cost matrix: tracksList.length x availablePoses.length
    const costMatrix = [];
    const maxPoseGate = 0.42;

    for (let t = 0; t < tracksList.length; t++) {
      const track = tracksList[t];
      const row = [];

      for (let p = 0; p < availablePoses.length; p++) {
        const pose = availablePoses[p];
        const lm = pose.landmarks;
        if (!lm || lm.length < 13) {
          row.push(Infinity);
          continue;
        }

        // Neck / Shoulder midpoint anchor
        const nose = lm[0];
        const lShoulder = lm[11];
        const rShoulder = lm[12];
        const anchorX = (nose.x * 0.35) + ((lShoulder.x + rShoulder.x) * 0.5 * 0.65);
        const anchorY = (nose.y * 0.35) + ((lShoulder.y + rShoulder.y) * 0.5 * 0.65);

        // Distance to track face centroid
        const dist = Math.hypot(anchorX - track.centroid.x, anchorY - track.centroid.y);
        if (dist > maxPoseGate) {
          row.push(Infinity);
          continue;
        }

        let cost = dist * 0.70;

        // Vertical anatomical alignment: face should be above shoulders
        if (anchorY < track.centroid.y - 0.04) {
          cost += 0.80; // Heavy penalty: shoulders are above head
        }

        // Torso scale consistency
        const shoulderWidth = Math.hypot(lShoulder.x - rShoulder.x, lShoulder.y - rShoulder.y);
        const expectedWidth = track.scale * 2.5;
        const scaleError = Math.abs(shoulderWidth - expectedWidth) / Math.max(0.1, expectedWidth);
        cost += Math.min(0.30, scaleError * 0.15);

        row.push(cost);
      }
      costMatrix.push(row);
    }

    const matches = minCostBipartiteMatching(costMatrix, maxPoseGate);
    const matchedTrackIndices = new Set();
    const matchedPoseIndices = new Set();

    for (const match of matches) {
      const track = tracksList[match.row];
      const pose = availablePoses[match.col];
      track.pose = {
        detectionIndex: pose.detectionIndex,
        landmarks: pose.landmarks,
        worldLandmarks: pose.worldLandmarks
      };
      track.lastPoseSeenMs = this.lastTimestampMs;
      track.poseStale = false;
      matchedTrackIndices.add(match.row);
      matchedPoseIndices.add(match.col);
    }

    // For unmatched tracks, handle staleness
    for (let t = 0; t < tracksList.length; t++) {
      if (!matchedTrackIndices.has(t)) {
        this._expirePose(tracksList[t]);
      }
    }
  }

  /**
   * Keeps the last body for a moment so one missed detection doesn't drop the arms.
   * @private
   */
  _expirePose(track) {
    if (this.lastTimestampMs - (track.lastPoseSeenMs || 0) > 600) {
      track.pose = null;
      track.poseStale = true;
    }
  }

  /**
   * Spatially associates detected hands with active tracked persons.
   * Associates up to 2 hands per tracked person (at most 1 Left and 1 Right hand).
   * Solves globally optimal assignment with anatomical wrist correspondence.
   * @private
   * @param {Object} bodyResult
   */
  _associateHands(bodyResult) {
    if (!bodyResult) return;

    // Check if hand inference was skipped on this frame by adaptive scheduling
    const isHandSkipped = bodyResult.isHandSkipped === true || bodyResult.hands === undefined;

    // When hand inference is skipped, preserve existing cached hands on tracks with bounded freshness
    if (isHandSkipped) {
      for (const track of this.tracks.values()) {
        if (this.lastTimestampMs - (track.lastHandSeenMs || 0) > 500) {
          track.handsStale = true;
        }
      }
      return;
    }

    const availableHands = Array.isArray(bodyResult.hands) ? [...bodyResult.hands] : [];
    const activeTracks = Array.from(this.tracks.values()).filter(t => t.state !== 'TERMINATED');

    // If hand inference explicitly ran but returned 0 hands, clear hands (except during coasting grace period)
    if (availableHands.length === 0) {
      for (const track of activeTracks) {
        if (track.state !== 'COASTING' || track.missedFrames > 5) {
          track.hands = [];
          track.handsStale = true;
        }
      }
      return;
    }

    // Reset hands for fresh re-association from the newly detected hands
    for (const track of activeTracks) {
      track.hands = [];
    }

    // Fast-path: Single tracked person receives all detected hands (up to 2)
    if (activeTracks.length === 1) {
      const soloTrack = activeTracks[0];
      for (const hand of availableHands) {
        if (soloTrack.hands.length >= 2) break;
        soloTrack.hands.push({
          detectionIndex: hand.detectionIndex,
          handedness: hand.handedness,
          landmarks: hand.landmarks,
          worldLandmarks: hand.worldLandmarks,
          wrist: hand.wrist,
          score: hand.score
        });
      }
      soloTrack.lastHandSeenMs = this.lastTimestampMs;
      soloTrack.handsStale = false;
      return;
    }

    // Multi-Person Association:
    // Create candidate slots for each track: Left hand slot and Right hand slot
    const slots = [];
    for (const track of activeTracks) {
      slots.push({ track, handedness: 'Left' });
      slots.push({ track, handedness: 'Right' });
    }

    const maxHandGate = 0.65;
    const costMatrix = [];

    for (let h = 0; h < availableHands.length; h++) {
      const hand = availableHands[h];
      const row = [];

      if (!hand.wrist) {
        for (let s = 0; s < slots.length; s++) row.push(Infinity);
        costMatrix.push(row);
        continue;
      }

      for (let s = 0; s < slots.length; s++) {
        const slot = slots[s];
        const track = slot.track;
        const targetSide = slot.handedness; // 'Left' or 'Right'

        let minSlotDist = Infinity;

        // Compare against pose wrists
        if (track.pose && track.pose.landmarks && track.pose.landmarks.length >= 17) {
          const poseLm = track.pose.landmarks;
          const wristLm = (targetSide === 'Left') ? poseLm[15] : poseLm[16];
          const oppWristLm = (targetSide === 'Left') ? poseLm[16] : poseLm[15];

          if (wristLm) {
            const d = Math.hypot(hand.wrist.x - wristLm.x, hand.wrist.y - wristLm.y);
            if (d < minSlotDist) minSlotDist = d;
          }

          // Handedness consistency bonus/penalty:
          if (hand.handedness && hand.handedness === targetSide) {
            minSlotDist *= 0.85; // Handedness alignment bonus
          } else if (hand.handedness && hand.handedness !== targetSide && oppWristLm) {
            // Opposite hand detected near opposite wrist
            const oppDist = Math.hypot(hand.wrist.x - oppWristLm.x, hand.wrist.y - oppWristLm.y);
            if (oppDist < minSlotDist) {
              minSlotDist = oppDist + 0.15; // Penalty for handedness mismatch
            }
          }
        }

        // Centroid fallback (offset by side)
        const sideOffset = (targetSide === 'Left') ? -0.15 : 0.15;
        const headDist = Math.hypot(hand.wrist.x - (track.centroid.x + sideOffset), hand.wrist.y - (track.centroid.y + 0.35));
        if (headDist < minSlotDist) minSlotDist = headDist;

        if (minSlotDist > maxHandGate) {
          row.push(Infinity);
        } else {
          row.push(minSlotDist);
        }
      }
      costMatrix.push(row);
    }

    const matches = minCostBipartiteMatching(costMatrix, maxHandGate);

    for (const match of matches) {
      const hand = availableHands[match.row];
      const slot = slots[match.col];
      const track = slot.track;

      if (track.hands.length < 2) {
        track.hands.push({
          detectionIndex: hand.detectionIndex,
          handedness: hand.handedness || slot.handedness,
          landmarks: hand.landmarks,
          worldLandmarks: hand.worldLandmarks,
          wrist: hand.wrist,
          score: hand.score
        });
        track.lastHandSeenMs = this.lastTimestampMs;
        track.handsStale = false;
      }
    }
  }
}