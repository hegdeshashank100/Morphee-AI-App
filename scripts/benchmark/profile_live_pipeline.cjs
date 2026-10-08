/**
 * profile_live_pipeline.cjs — Phase 3.7 Deep Pipeline Profiler
 *
 * Runs against the actual packaged ASAR / local dist bundle:
 * Measures each individual stage of the pipeline with high resolution:
 * - Camera frame capture & createImageBitmap duration
 * - Worker dispatch & transferable image transfer
 * - MediaPipe FaceLandmarker duration
 * - MediaPipe PoseLandmarker duration
 * - MediaPipe HandLandmarker duration
 * - Worker round-trip message IPC duration
 * - PersonTracker update & Hungarian matching duration
 * - AvatarAssignmentManager sync duration
 * - Three.js avatar update & blendshape retargeting duration
 * - Three.js WebGL render pass & spring-bone physics duration
 * - rAF cadence & render scheduler FPS
 */

const { app, BrowserWindow, session } = require('electron');
const path = require('path');
const fs = require('fs');

app.commandLine.appendSwitch('force_high_performance_gpu');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');

const installedAsarPath = path.join(
  process.env.LOCALAPPDATA || 'C:\\Users\\hegde\\AppData\\Local',
  'Programs',
  'Morphee AI',
  'resources',
  'app.asar',
  'dist',
  'index.html'
);

const targetHtml = fs.existsSync(installedAsarPath)
  ? installedAsarPath
  : path.resolve(__dirname, 'dist', 'index.html');

app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    callback(permission === 'media');
  });
  session.defaultSession.setPermissionCheckHandler((webContents, permission) => {
    return permission === 'media';
  });

  console.log('======================================================');
  console.log('PHASE 3.7: LIVE PIPELINE BOTTLENECK INVESTIGATION');
  console.log(`Target Bundle: ${targetHtml}`);
  console.log('======================================================');

  // Test with show: true (visible window to prevent Chromium background rAF clamp)
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    show: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false
    }
  });

  await win.loadFile(targetHtml);

  // Monitor browser logs
  win.webContents.on('console-message', (e, level, msg) => {
    if (msg.includes('Worker') || msg.includes('GPU') || msg.includes('Tier') || msg.includes('FPS')) {
      console.log(`[Browser Console] ${msg}`);
    }
  });

  // Wait 2.5s for page init
  await new Promise(r => setTimeout(r, 2500));

  console.log('[Profiler] Starting camera...');
  await win.webContents.executeJavaScript(`
    (() => {
      const btn = document.getElementById('startBtn');
      if (btn && !btn.disabled) btn.click();
    })()
  `);

  console.log('[Profiler] Camera started. Profiling cold-start (5s)...');
  await new Promise(r => setTimeout(r, 5000));

  console.log('[Profiler] Recording steady-state breakdown for 15s...');
  const samples = [];
  const startTime = Date.now();

  const interval = setInterval(async () => {
    try {
      const data = await win.webContents.executeJavaScript(`
        (() => {
          const wm = window.__morpheeWorkerManager;
          const prof = window.__morpheeProfiler;
          const sched = window.__morpheeScheduler;
          const infer = window.__morpheeInferenceScheduler;
          const pm = window.__morpheePerformance;
          const diag = window.__morpheeDiagnostics || {};
          const bd = diag.breakdown || {};
          const telem = pm ? pm.getTelemetry() : {};
          const schedTelem = sched ? sched.getTelemetry() : {};
          const inferTelem = infer ? infer.getTelemetry() : {};

          return {
            renderFps: schedTelem.renderFps || telem.actualFps || 0,
            rafFrequencyHz: schedTelem.rafFrequencyHz || 0,
            targetFps: sched ? sched.targetFps : 60,
            workerStatus: wm ? wm.status : 'UNKNOWN',
            delegate: wm ? wm.activeDelegate : 'UNKNOWN',
            workerComputeMs: wm ? wm.telemetry.workerComputeMs : 0,
            roundTripMs: wm ? wm.telemetry.roundTripMs : 0,
            faceInferMs: bd.faceInferMs || 0,
            poseInferMs: bd.poseInferMs || 0,
            handInferMs: bd.handInferMs || 0,
            trackingMs: bd.trackingMs || 0,
            assignmentMs: bd.assignmentMs || 0,
            avatarUpdateMs: bd.avatarUpdateMs || 0,
            renderMs: bd.renderMs || 0,
            stressFactor: inferTelem.stressFactor || 1.0,
            profile: inferTelem.profile || 'AUTO',
            effectiveFaceCadenceMs: inferTelem.effectiveFaceCadenceMs || 0,
            effectivePoseCadenceMs: inferTelem.effectivePoseCadenceMs || 0,
            effectiveHandCadenceMs: inferTelem.effectiveHandCadenceMs || 0
          };
        })()
      `);
      if (data && data.renderFps > 0) {
        samples.push({ t: Date.now() - startTime, ...data });
      }
    } catch {
      // ignore
    }
  }, 250);

  await new Promise(r => setTimeout(r, 15000));
  clearInterval(interval);

  // Stop camera
  await win.webContents.executeJavaScript(`
    (() => {
      const btn = document.getElementById('stopBtn');
      if (btn && !btn.disabled) btn.click();
    })()
  `);

  console.log(`[Profiler] Captured ${samples.length} breakdown samples.`);

  // Compute averages
  function avg(arr, key) {
    if (!arr.length) return 0;
    return arr.reduce((a, b) => a + (b[key] || 0), 0) / arr.length;
  }

  const analysis = {
    testDate: new Date().toISOString(),
    totalSamples: samples.length,
    avgRenderFps: avg(samples, 'renderFps'),
    avgRafFrequencyHz: avg(samples, 'rafFrequencyHz'),
    avgWorkerComputeMs: avg(samples, 'workerComputeMs'),
    avgRoundTripMs: avg(samples, 'roundTripMs'),
    avgFaceInferMs: avg(samples, 'faceInferMs'),
    avgPoseInferMs: avg(samples, 'poseInferMs'),
    avgHandInferMs: avg(samples, 'handInferMs'),
    avgTrackingMs: avg(samples, 'trackingMs'),
    avgAssignmentMs: avg(samples, 'assignmentMs'),
    avgAvatarUpdateMs: avg(samples, 'avatarUpdateMs'),
    avgRenderMs: avg(samples, 'renderMs'),
    avgStressFactor: avg(samples, 'stressFactor'),
    samples
  };

  const outFile = path.resolve(__dirname, '../../reports/performance/pipeline_profile_breakdown.json');
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(analysis, null, 2));

  console.log('\n======================================================');
  console.log('LIVE PIPELINE BOTTLENECK BREAKDOWN:');
  console.log('======================================================');
  console.log(`  Render FPS: ${analysis.avgRenderFps.toFixed(1)} FPS (RAF Frequency: ${analysis.avgRafFrequencyHz.toFixed(1)} Hz)`);
  console.log(`  Worker Compute: ${analysis.avgWorkerComputeMs.toFixed(2)} ms (Round-Trip: ${analysis.avgRoundTripMs.toFixed(2)} ms)`);
  console.log(`  -- Face Inference: ${analysis.avgFaceInferMs.toFixed(2)} ms`);
  console.log(`  -- Pose Inference: ${analysis.avgPoseInferMs.toFixed(2)} ms`);
  console.log(`  -- Hand Inference: ${analysis.avgHandInferMs.toFixed(2)} ms`);
  console.log(`  Main-Thread Tracking: ${analysis.avgTrackingMs.toFixed(2)} ms`);
  console.log(`  Main-Thread Avatar Assignment: ${analysis.avgAssignmentMs.toFixed(2)} ms`);
  console.log(`  Main-Thread VRM Retargeting: ${analysis.avgAvatarUpdateMs.toFixed(2)} ms`);
  console.log(`  Main-Thread Three.js Render Pass: ${analysis.avgRenderMs.toFixed(2)} ms`);
  console.log(`  Adaptive Stress Factor: ${analysis.avgStressFactor.toFixed(2)}`);
  console.log('======================================================\n');

  win.close();
  app.quit();
});
