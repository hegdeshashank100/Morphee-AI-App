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

self.onmessage = async (e) => {
  const { type, payload } = e.data;

  if (type === 'INIT') {
    try {
      const { wasmPath, models, delegate = 'GPU', maxPeople = 4 } = payload;
      activeDelegate = delegate;

      const fileset = await FilesetResolver.forVisionTasks(wasmPath);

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

      poseLandmarker = await createLandmarker(
        PoseLandmarker.createFromOptions,
        {
          baseOptions: { modelAssetPath: models.pose },
          runningMode: 'VIDEO',
          numPoses: maxPeople,
          minPoseDetectionConfidence: 0.5,
          minPosePresenceConfidence: 0.5,
          minTrackingConfidence: 0.5
        },
        'PoseLandmarker'
      );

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

      isInitialized = true;
      self.postMessage({
        type: 'INIT_SUCCESS',
        payload: {
          delegate: activeDelegate,
          faceReady: !!faceLandmarker,
          poseReady: !!poseLandmarker,
          handReady: !!handLandmarker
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
    const { maxPeople } = payload;
    try {
      if (maxPeople) {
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
      self.postMessage({ type: 'OPTIONS_UPDATED', payload: { maxPeople } });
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
