import { FaceLandmarker, PoseLandmarker, HandLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';

// Custom import loader for Web Worker environment:
// Bypasses Vite dev-server ?import transformation on static /public/wasm assets
if (typeof self !== 'undefined') {
  self.import = async (url) => {
    const cleanUrl = url.toString().replace(/\?.*$/, '');
    const resp = await fetch(cleanUrl);
    const code = await resp.text();
    const mod = { exports: {} };
    const fn = new Function('exports', 'module', 'self', 'globalThis', `
      ${code}
      if (typeof ModuleFactory !== 'undefined') return ModuleFactory;
      if (typeof createVisionWasmModule !== 'undefined') return createVisionWasmModule;
      if (mod && mod.exports && mod.exports.default) return mod.exports.default;
      return null;
    `);
    const factory = fn(mod.exports, mod, self, self);
    if (factory) {
      self.ModuleFactory = factory;
    }
    return mod;
  };
}

let faceLandmarker = null;
let poseLandmarker = null;
let handLandmarker = null;
let activeDelegate = 'GPU';
let isInitialized = false;
let cropPoseLandmarker = null;   // second-look detector for a person the full frame missed
let poseCapacity = 1;
let lastFaces = [];

const noseOnFace = (lm, box) => {
  const n = lm && lm[0];
  return !!n && Math.abs(n.x - box.cx) < box.w * 0.6 && Math.abs(n.y - box.cy) < box.h * 0.6;
};

function faceBox(face) {
  let x0 = 1, x1 = 0, y0 = 1, y1 = 0;
  for (const p of face) {
    x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
  }
  return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0, top: y0 };
}

// For each face without a body, run pose again on just that part of the frame
async function findMissingPoses(bitmap, landmarks, world) {
  if (!cropPoseLandmarker || poseCapacity < 2) return;
  for (const face of lastFaces.slice(0, poseCapacity)) {
    const box = faceBox(face);
    if (landmarks.some((lm) => noseOnFace(lm, box))) continue;

    const W = bitmap.width, H = bitmap.height;
    const sx = Math.max(0, Math.floor((box.cx - box.w * 2) * W));
    const sy = Math.max(0, Math.floor((box.top - box.h * 0.6) * H));
    const sw = Math.min(W - sx, Math.ceil(box.w * 4 * W));
    const sh = H - sy;
    if (sw < 64 || sh < 64) continue;

    const crop = await createImageBitmap(bitmap, sx, sy, sw, sh);
    try {
      const found = cropPoseLandmarker.detect(crop);
      // The neighbour may also be inside the crop, so keep only the body under this face
      const toFrame = (lm) => lm.map((p) => ({
        ...p, x: (sx + p.x * sw) / W, y: (sy + p.y * sh) / H, z: p.z * (sw / W)
      }));
      for (let i = 0; i < (found.landmarks || []).length; i++) {
        const mapped = toFrame(found.landmarks[i]);
        if (noseOnFace(mapped, box)) {
          landmarks.push(mapped);
          world.push(found.worldLandmarks[i]);
          break;
        }
      }
    } finally {
      crop.close();
    }
  }
}

self.onmessage = async (e) => {
  const { type, payload } = e.data;

  if (type === 'INIT') {
    try {
      const { wasmPath, models, delegate = 'GPU', maxPeople = 4 } = payload;
      const tInit0 = performance.now();
      activeDelegate = delegate;

      const tWasm0 = performance.now();
      const fileset = await FilesetResolver.forVisionTasks(wasmPath);
      const wasmInitMs = performance.now() - tWasm0;

      // Helper to initialize a landmarker with GPU fallback to CPU
      async function createLandmarker(creatorFn, options, name) {
        try {
          return await creatorFn(fileset, {
            ...options,
            baseOptions: {
              ...options.baseOptions,
              delegate: activeDelegate
            }
          });
        } catch (gpuErr) {
          console.warn(`[InferenceWorker] ${name} GPU delegate failed: ${gpuErr.message}. Falling back to CPU.`);
          activeDelegate = 'CPU';
          return await creatorFn(fileset, {
            ...options,
            baseOptions: {
              ...options.baseOptions,
              delegate: 'CPU'
            }
          });
        }
      }

      const tFaceInit0 = performance.now();
      faceLandmarker = await createLandmarker(
        FaceLandmarker.createFromOptions,
        {
          baseOptions: { modelAssetPath: models.face },
          outputFaceBlendshapes: true,
          outputFacialTransformationMatrixes: true,
          runningMode: 'VIDEO',
          numFaces: maxPeople
        },
        'FaceLandmarker'
      );
      const faceInitMs = performance.now() - tFaceInit0;

      const tPoseInit0 = performance.now();
      poseLandmarker = await createLandmarker(
        PoseLandmarker.createFromOptions,
        {
          baseOptions: { modelAssetPath: models.pose },
          runningMode: 'VIDEO',
          numPoses: maxPeople,
          // Lower than the 0.5 default so a partly visible second person is still picked up
          minPoseDetectionConfidence: 0.35,
          minPosePresenceConfidence: 0.4,
          minTrackingConfidence: 0.4
        },
        'PoseLandmarker'
      );
      const poseInitMs = performance.now() - tPoseInit0;
      poseCapacity = maxPeople;
      try {
        cropPoseLandmarker = await createLandmarker(
          PoseLandmarker.createFromOptions,
          {
            baseOptions: { modelAssetPath: models.pose },
            runningMode: 'IMAGE',
            numPoses: 2,
            minPoseDetectionConfidence: 0.35,
            minPosePresenceConfidence: 0.4
          },
          'CropPoseLandmarker'
        );
      } catch (cropErr) {
        console.warn('[InferenceWorker] Second-person pose pass unavailable:', cropErr.message);
      }

      const tHandInit0 = performance.now();
      handLandmarker = await createLandmarker(
        HandLandmarker.createFromOptions,
        {
          baseOptions: { modelAssetPath: models.hand },
          runningMode: 'VIDEO',
          numHands: maxPeople * 2,
          minHandDetectionConfidence: 0.4,
          minHandPresenceConfidence: 0.4,
          minTrackingConfidence: 0.4
        },
        'HandLandmarker'
      );
      const handInitMs = performance.now() - tHandInit0;

      // Controlled GPU shader & pipeline warmup sequence:
      // MediaPipe compiles WebGL shaders lazily on the first video frame.
      // Pre-warming here compiles all shader programs before normal camera frames are processed,
      // preventing startup hiccups from tripping watchdog stall timers.
      let warmupMs = 0;
      let faceWarmupMs = 0;
      let poseWarmupMs = 0;
      let handWarmupMs = 0;

      if (activeDelegate === 'GPU') {
        const tWarmup0 = performance.now();
        self.postMessage({
          type: 'STATUS',
          payload: { status: 'GPU_WARMUP' }
        });

        let warmupInput = null;
        let warmupBmp = null;
        try {
          if (typeof OffscreenCanvas !== 'undefined') {
            const canvas = new OffscreenCanvas(256, 256);
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.fillStyle = '#202020';
              ctx.fillRect(0, 0, 256, 256);
              // Draw a human-like silhouette to trigger feature extractors
              ctx.fillStyle = '#ffccaa';
              ctx.beginPath();
              ctx.arc(128, 70, 30, 0, Math.PI * 2);
              ctx.fill();
              ctx.fillStyle = '#4488ee';
              ctx.fillRect(100, 110, 56, 120);
            }
            if (typeof createImageBitmap !== 'undefined') {
              try {
                warmupBmp = await createImageBitmap(canvas);
              } catch (_) { }
            }
            warmupInput = warmupBmp || canvas;
          }
        } catch (canvasErr) {
          console.warn('[InferenceWorker] OffscreenCanvas warmup creation notice:', canvasErr.message);
        }

        if (warmupInput) {
          if (faceLandmarker) {
            const tf0 = performance.now();
            try {
              faceLandmarker.detectForVideo(warmupInput, 1);
            } catch (wErr) {
              console.warn('[InferenceWorker] Face GPU warmup notice:', wErr.message);
            }
            faceWarmupMs = performance.now() - tf0;
          }

          if (poseLandmarker) {
            const tp0 = performance.now();
            try {
              poseLandmarker.detectForVideo(warmupInput, 2);
            } catch (wErr) {
              console.warn('[InferenceWorker] Pose GPU warmup notice:', wErr.message);
            }
            poseWarmupMs = performance.now() - tp0;
          }

          if (handLandmarker) {
            const th0 = performance.now();
            try {
              handLandmarker.detectForVideo(warmupInput, 3);
            } catch (wErr) {
              console.warn('[InferenceWorker] Hand GPU warmup notice:', wErr.message);
            }
            handWarmupMs = performance.now() - th0;
          }

          if (warmupBmp && typeof warmupBmp.close === 'function') {
            warmupBmp.close();
          }

          warmupMs = performance.now() - tWarmup0;
          console.log(`[InferenceWorker] GPU shader warmup completed in ${warmupMs.toFixed(1)}ms (Face: ${faceWarmupMs.toFixed(1)}ms, Pose: ${poseWarmupMs.toFixed(1)}ms, Hand: ${handWarmupMs.toFixed(1)}ms)`);
        }
      }

      const totalInitMs = performance.now() - tInit0;
      isInitialized = true;
      self.postMessage({
        type: 'INIT_SUCCESS',
        payload: {
          delegate: activeDelegate,
          faceReady: !!faceLandmarker,
          poseReady: !!poseLandmarker,
          handReady: !!handLandmarker,
          timing: {
            wasmInitMs,
            faceInitMs,
            poseInitMs,
            handInitMs,
            warmupMs,
            faceWarmupMs,
            poseWarmupMs,
            handWarmupMs,
            totalInitMs
          }
        }
      });
    } catch (err) {
      console.error('[InferenceWorker] Initialization failed:', err);
      self.postMessage({
        type: 'INIT_ERROR',
        payload: { error: err.message, stack: err.stack }
      });
    }
    return;
  }

  if (type === 'DETECT') {
    const { bitmap, timestampMs, sequenceNumber, generationId, runFace, runPose, runHands } = payload;
    const t0 = performance.now();
    let faceInferMs = 0;
    let poseInferMs = 0;
    let handInferMs = 0;

    let faceResult = null;
    let poseResult = null;
    let handResult = null;

    try {
      if (!isInitialized) {
        throw new Error('InferenceWorker not initialized');
      }

      // 1. FaceLandmarker
      if (runFace && faceLandmarker && bitmap) {
        const tf0 = performance.now();
        const rawFace = faceLandmarker.detectForVideo(bitmap, timestampMs);
        faceInferMs = performance.now() - tf0;

        const rawFaces = (rawFace && Array.isArray(rawFace.faceLandmarks)) ? rawFace.faceLandmarks : [];
        const rawBlendshapes = (rawFace && Array.isArray(rawFace.faceBlendshapes)) ? rawFace.faceBlendshapes : [];
        const rawMatrices = (rawFace && Array.isArray(rawFace.facialTransformationMatrixes)) ? rawFace.facialTransformationMatrixes : [];

        lastFaces = rawFaces;
        const faces = [];
        const blendshapes = [];
        const transformationMatrices = [];

        for (let i = 0; i < rawFaces.length; i++) {
          faces.push(rawFaces[i]);
          blendshapes.push(rawBlendshapes[i] ? rawBlendshapes[i].categories : []);
          transformationMatrices.push(rawMatrices[i] ? Array.from(rawMatrices[i].data) : null);
        }

        faceResult = {
          faces,
          blendshapes,
          transformationMatrices,
          count: faces.length,
          faceLandmarks: rawFaces,
          faceBlendshapes: rawBlendshapes,
          facialTransformationMatrixes: rawMatrices
        };
      }

      // 2. PoseLandmarker
      if (runPose && poseLandmarker && bitmap) {
        const tp0 = performance.now();
        const rawPose = poseLandmarker.detectForVideo(bitmap, timestampMs);
        poseInferMs = performance.now() - tp0;

        const rawLandmarks = (rawPose && Array.isArray(rawPose.landmarks)) ? rawPose.landmarks : [];
        const rawWorld = (rawPose && Array.isArray(rawPose.worldLandmarks)) ? rawPose.worldLandmarks : [];
        const poses = [];
        try {
          await findMissingPoses(bitmap, rawLandmarks, rawWorld);
        } catch (cropErr) {
          console.warn('[InferenceWorker] Second-person pose pass failed:', cropErr.message);
        }

        for (let i = 0; i < rawLandmarks.length; i++) {
          poses.push({
            detectionIndex: i,
            landmarks: rawLandmarks[i],
            worldLandmarks: rawWorld[i] || []
          });
        }

        poseResult = {
          poses,
          poseCount: poses.length,
          pose: {
            landmarks: rawLandmarks,
            worldLandmarks: rawWorld
          },
          poseConfidence: poses.length > 0 ? 0.9 : 0
        };
      }

      // 3. HandLandmarker
      if (runHands && handLandmarker && bitmap) {
        const th0 = performance.now();
        const rawHands = handLandmarker.detectForVideo(bitmap, timestampMs);
        handInferMs = performance.now() - th0;

        const rawHandLandmarks = (rawHands && Array.isArray(rawHands.landmarks)) ? rawHands.landmarks : [];
        const rawHandWorld = (rawHands && Array.isArray(rawHands.worldLandmarks)) ? rawHands.worldLandmarks : [];
        const rawHandednesses = (rawHands && Array.isArray(rawHands.handedness)) ? rawHands.handedness : [];

        const hands = [];
        for (let i = 0; i < rawHandLandmarks.length; i++) {
          const handednessInfo = rawHandednesses[i]?.[0];
          const rawCategory = handednessInfo?.categoryName || 'Unknown';
          const score = handednessInfo?.score || 0.8;
          const handedness = (rawCategory === 'Left' || rawCategory === 'Right') ? rawCategory : 'Unknown';
          const wrist = rawHandLandmarks[i]?.[0] ? { ...rawHandLandmarks[i][0] } : null;

          hands.push({
            detectionIndex: i,
            landmarks: rawHandLandmarks[i],
            worldLandmarks: rawHandWorld[i] || [],
            handedness,
            score,
            wrist
          });
        }

        handResult = {
          hands,
          handCount: hands.length,
          handsRaw: rawHands,
          handConfidence: hands.length > 0 ? 0.85 : 0
        };
      }

      const totalWorkerMs = performance.now() - t0;

      self.postMessage({
        type: 'DETECT_RESULT',
        payload: {
          sequenceNumber,
          timestampMs,
          generationId,
          faceResult,
          poseResult,
          handResult,
          timing: {
            faceInferMs,
            poseInferMs,
            handInferMs,
            totalWorkerMs
          }
        }
      });
    } catch (err) {
      console.error('[InferenceWorker] Inference error:', err);
      self.postMessage({
        type: 'DETECT_ERROR',
        payload: {
          sequenceNumber,
          timestampMs,
          generationId,
          error: err.message
        }
      });
    } finally {
      // Close transferable bitmap to free GPU and memory immediately
      if (bitmap && typeof bitmap.close === 'function') {
        try {
          bitmap.close();
        } catch {
          // ignore
        }
      }
    }
    return;
  }

  if (type === 'SET_OPTIONS') {
    const { maxPeople, trackingMode } = payload;
    try {
      // Dynamic capacity reduction for Single tracking mode:
      // When user selects "single", reduce detection capacity to 1 person (and 2 hands)
      // to eliminate unnecessary multi-person inference overhead.
      // In multi/auto modes, restore configured capacity.
      // Avoids frequent model reinitialization by calling setOptions without reloading models.
      if (trackingMode === 'single') poseCapacity = 1;
      else if (maxPeople) poseCapacity = maxPeople;

      if (trackingMode === 'single') {
        if (faceLandmarker && typeof faceLandmarker.setOptions === 'function') {
          faceLandmarker.setOptions({ numFaces: 1 });
        }
        if (poseLandmarker && typeof poseLandmarker.setOptions === 'function') {
          poseLandmarker.setOptions({ numPoses: 1 });
        }
        if (handLandmarker && typeof handLandmarker.setOptions === 'function') {
          handLandmarker.setOptions({ numHands: 2 });
        }
      } else if (maxPeople) {
        if (faceLandmarker && typeof faceLandmarker.setOptions === 'function') {
          faceLandmarker.setOptions({ numFaces: maxPeople });
        }
        if (poseLandmarker && typeof poseLandmarker.setOptions === 'function') {
          poseLandmarker.setOptions({ numPoses: maxPeople });
        }
        if (handLandmarker && typeof handLandmarker.setOptions === 'function') {
          handLandmarker.setOptions({ numHands: maxPeople * 2 });
        }
      }
      self.postMessage({ type: 'OPTIONS_UPDATED', payload: { maxPeople, trackingMode } });
    } catch (err) {
      console.error('[InferenceWorker] setOptions failed:', err);
    }
    return;
  }

  if (type === 'DISPOSE') {
    try {
      if (faceLandmarker && typeof faceLandmarker.close === 'function') faceLandmarker.close();
      if (poseLandmarker && typeof poseLandmarker.close === 'function') poseLandmarker.close();
      if (handLandmarker && typeof handLandmarker.close === 'function') handLandmarker.close();
      if (cropPoseLandmarker && typeof cropPoseLandmarker.close === 'function') cropPoseLandmarker.close();
      cropPoseLandmarker = null;
      lastFaces = [];
      faceLandmarker = null;
      poseLandmarker = null;
      handLandmarker = null;
      isInitialized = false;
      self.postMessage({ type: 'DISPOSED' });
    } catch (err) {
      console.error('[InferenceWorker] dispose error:', err);
    }
  }
};