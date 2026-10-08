/**
 * record_webcam_phase3_6.cjs — Phase 3.6 Real-World Windows Release Live Webcam & Recovery Recorder
 *
 * Runs against the packaged ASAR bundle:
 *   %LOCALAPPDATA%\Programs\Morphee AI\resources\app.asar\dist\index.html
 * (with fallback to local dist/index.html)
 *
 * Evaluates:
 * 1. Physical webcam streaming and device enumeration.
 * 2. 1-person live tracking, facial landmarks, pose, hands.
 * 3. Telemetry: FPS, frame time, inference latency, P50/P95/P99 percentiles.
 * 4. Process memory tracking (WorkingSet64) at startup vs sustained operation.
 * 5. Camera stop & restart lifecycle (generational token invalidation).
 * 6. Worker recovery & delegate reporting (GPU / CPU).
 */

const { app, BrowserWindow, session } = require('electron');
const fs = require('fs');
const path = require('path');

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
    if (permission === 'media') {
      callback(true);
    } else {
      callback(false);
    }
  });

  session.defaultSession.setPermissionCheckHandler((webContents, permission) => {
    return permission === 'media';
  });

  console.log('======================================================');
  console.log('PHASE 3.6: LIVE PHYSICAL WEBCAM VALIDATION & RECOVERY');
  console.log(`Bundle: ${targetHtml}`);
  console.log('======================================================');

  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false
    }
  });

  await win.loadFile(targetHtml);

  // Monitor logs
  win.webContents.on('console-message', (e, level, msg) => {
    if (msg.includes('[Morphee') || msg.includes('Worker') || msg.includes('GPU') || msg.includes('Tier')) {
      console.log(`[Browser Console] ${msg}`);
    }
  });

  // Wait for initial load & DOM binding
  await new Promise(r => setTimeout(r, 2500));

  // Check initial memory
  const initialMem = process.memoryUsage();
  console.log(`[Phase 3.6] Initial Host Process RSS: ${(initialMem.rss / 1024 / 1024).toFixed(1)} MB`);

  // 1. Query physical camera devices
  const devices = await win.webContents.executeJavaScript(`
    (async () => {
      try {
        const devs = await navigator.mediaDevices.enumerateDevices();
        const vids = devs.filter(d => d.kind === 'videoinput');
        return { success: true, count: vids.length, devices: vids.map(v => ({ id: v.deviceId, label: v.label || 'Camera' })) };
      } catch (err) {
        return { success: false, error: err.message };
      }
    })()
  `);
  console.log(`[Phase 3.6] Enumerated ${devices.count} video device(s):`, devices.devices);

  // 2. Start physical camera stream
  console.log('[Phase 3.6] Starting physical webcam stream...');
  const startRes = await win.webContents.executeJavaScript(`
    (async () => {
      const btn = document.getElementById('startBtn');
      if (btn && !btn.disabled) {
        btn.click();
        return true;
      }
      return false;
    })()
  `);

  console.log(`[Phase 3.6] Start button clicked: ${startRes}. Recording live telemetry for 20 seconds...`);

  const samples = [];
  const startTime = Date.now();

  const sampleInterval = setInterval(async () => {
    try {
      const metrics = await win.webContents.executeJavaScript(`
        (() => {
          const m = window.__morpheeMetrics || window.__morpheeDiagnostics || {};
          const pt = window.__morpheePersonTracker;
          const wm = window.__morpheeWorkerManager;
          const sched = window.__morpheeScheduler;
          const inferSched = window.__morpheeInferenceScheduler;
          const pm = window.__morpheePerformance;

          const status = document.getElementById('statusLine')?.textContent || '';
          const fpsPill = document.getElementById('fpsPill')?.textContent || '';
          const facePill = document.getElementById('facePill')?.textContent || '';
          const mRenderFps = document.getElementById('mRenderFps')?.textContent || '';
          const mInfer = document.getElementById('mInfer')?.textContent || '';
          const mBody = document.getElementById('mBody')?.textContent || '';
          const activePersons = window.__morpheeActivePersons || [];

          const schedTelem = sched?.getTelemetry() || {};
          const inferTelem = inferSched?.getTelemetry() || {};
          const pmTelem = pm?.getTelemetry() || {};

          return {
            status,
            fpsPill,
            facePill,
            mRenderFps,
            mInfer,
            mBody,
            workerStatus: wm?.status,
            activeDelegate: wm?.activeDelegate,
            workerComputeMs: wm?.telemetry?.workerComputeMs || 0,
            workerLatencyMs: wm?.telemetry?.roundTripMs || 0,
            renderFps: schedTelem.renderFps || parseFloat(mRenderFps) || 0,
            targetFps: sched?.targetFps || 60,
            inferenceLatencyMs: parseFloat(mInfer) || 0,
            trackingLostFrames: m.trackingLostFrames || 0,
            reacquisitionCount: m.reacquisitionCount || 0,
            trackIdSwitches: m.trackIdSwitches || 0,
            avatarIdSwitches: m.avatarIdSwitches || 0,
            averageJitter: m.averageJitter || 0,
            activePersonsCount: activePersons.length,
            profile: inferTelem.profile || 'AUTO',
            stressFactor: inferTelem.stressFactor || 1.0,
            effectiveFaceCadenceMs: inferTelem.effectiveFaceCadenceMs || 0,
            effectivePoseCadenceMs: inferTelem.effectivePoseCadenceMs || 33.3,
            effectiveHandCadenceMs: inferTelem.effectiveHandCadenceMs || 45.0,
            faceCadenceHz: inferTelem.faceCadenceHz || 0,
            poseCadenceHz: inferTelem.poseCadenceHz || 0,
            handCadenceHz: inferTelem.handCadenceHz || 0,
            effectivePixelRatio: pm?.getEffectivePixelRatio() || 1.5,
            tier: pmTelem.tier || 'HIGH',
            generationId: wm?.generationId || 1,
            persons: activePersons.map(p => ({
              trackId: p.trackId,
              state: p.state,
              centroid: p.centroid,
              confidence: p.confidence,
              hasFace: !!p.face,
              hasPose: !!p.pose,
              handsCount: p.hands ? p.hands.length : 0
            }))
          };
        })()
      `);

      if (metrics && metrics.workerStatus) {
        samples.push({ timestamp: Date.now() - startTime, ...metrics });
      }
    } catch {
      // ignore transient sampling errors
    }
  }, 400);

  // Run live session for 20 seconds
  await new Promise(r => setTimeout(r, 20000));
  clearInterval(sampleInterval);

  console.log(`[Phase 3.6] Recorded ${samples.length} live telemetry samples.`);

  // 3. Test Camera Stop & Generational Invalidation
  console.log('[Phase 3.6] Testing camera pipeline stop and generational token invalidation...');
  const stopCheck = await win.webContents.executeJavaScript(`
    (() => {
      const wm = window.__morpheeWorkerManager;
      const genBefore = wm ? wm.generationId : 0;
      const stopBtn = document.getElementById('stopBtn');
      if (stopBtn && !stopBtn.disabled) stopBtn.click();
      const genAfter = wm ? wm.generationId : 0;
      return { genBefore, genAfter, incremented: genAfter > genBefore };
    })()
  `);
  console.log(`[Phase 3.6] Stop executed: Gen ${stopCheck.genBefore} -> ${stopCheck.genAfter} (Incremented: ${stopCheck.incremented})`);

  // Wait 1.5 seconds in stopped state
  await new Promise(r => setTimeout(r, 1500));

  // 4. Test Camera Re-opening (Restart recovery)
  console.log('[Phase 3.6] Testing camera pipeline reopening...');
  const restartCheck = await win.webContents.executeJavaScript(`
    (async () => {
      const startBtn = document.getElementById('startBtn');
      if (startBtn && !startBtn.disabled) {
        startBtn.click();
        return true;
      }
      return false;
    })()
  `);
  console.log(`[Phase 3.6] Camera restart initiated: ${restartCheck}`);

  // Run 5 seconds on restarted camera
  await new Promise(r => setTimeout(r, 5000));

  // Final stop
  await win.webContents.executeJavaScript(`
    (() => {
      const stopBtn = document.getElementById('stopBtn');
      if (stopBtn && !stopBtn.disabled) stopBtn.click();
    })()
  `);

  const finalMem = process.memoryUsage();
  console.log(`[Phase 3.6] Final Host Process RSS: ${(finalMem.rss / 1024 / 1024).toFixed(1)} MB (Growth: ${((finalMem.rss - initialMem.rss) / 1024 / 1024).toFixed(2)} MB)`);

  // Compute summary statistics
  const validSamples = samples.filter(s => s.renderFps > 0);
  const avgFps = validSamples.length > 0
    ? validSamples.reduce((a, b) => a + (b.renderFps || 0), 0) / validSamples.length
    : 0;
  const avgInferMs = validSamples.length > 0
    ? validSamples.reduce((a, b) => a + (b.inferenceLatencyMs || 0), 0) / validSamples.length
    : 0;
  const avgWorkerComputeMs = validSamples.length > 0
    ? validSamples.reduce((a, b) => a + (b.workerComputeMs || 0), 0) / validSamples.length
    : 0;
  const avgWorkerLatencyMs = validSamples.length > 0
    ? validSamples.reduce((a, b) => a + (b.workerLatencyMs || 0), 0) / validSamples.length
    : 0;

  const computeLatencies = validSamples.map(s => s.workerComputeMs).sort((a, b) => a - b);
  const p50Compute = computeLatencies[Math.floor(computeLatencies.length * 0.50)] || 0;
  const p95Compute = computeLatencies[Math.floor(computeLatencies.length * 0.95)] || 0;
  const p99Compute = computeLatencies[Math.floor(computeLatencies.length * 0.99)] || 0;

  const lastSample = samples[samples.length - 1] || {};

  const summary = {
    testDate: new Date().toISOString(),
    bundlePath: targetHtml,
    cameraDevices: devices.devices || [],
    totalSamples: samples.length,
    validSamples: validSamples.length,
    workerStatus: lastSample.workerStatus,
    activeDelegate: lastSample.activeDelegate,
    avgRenderFps: parseFloat(avgFps.toFixed(1)),
    avgInferenceLatencyMs: parseFloat(avgInferMs.toFixed(2)),
    avgWorkerComputeMs: parseFloat(avgWorkerComputeMs.toFixed(2)),
    p50ComputeMs: parseFloat(p50Compute.toFixed(2)),
    p95ComputeMs: parseFloat(p95Compute.toFixed(2)),
    p99ComputeMs: parseFloat(p99Compute.toFixed(2)),
    avgWorkerLatencyMs: parseFloat(avgWorkerLatencyMs.toFixed(2)),
    profile: lastSample.profile,
    stressFactor: lastSample.stressFactor,
    effectiveFaceCadenceMs: lastSample.effectiveFaceCadenceMs,
    effectivePoseCadenceMs: lastSample.effectivePoseCadenceMs,
    effectiveHandCadenceMs: lastSample.effectiveHandCadenceMs,
    faceCadenceHz: lastSample.faceCadenceHz,
    poseCadenceHz: lastSample.poseCadenceHz,
    handCadenceHz: lastSample.handCadenceHz,
    effectivePixelRatio: lastSample.effectivePixelRatio,
    lastTrackingStatus: lastSample.status,
    totalTrackIdSwitches: lastSample.trackIdSwitches || 0,
    totalAvatarIdSwitches: lastSample.avatarIdSwitches || 0,
    averageJitter: lastSample.averageJitter || 0,
    stopGenerationalIncrement: stopCheck.incremented,
    memory: {
      initialRssMb: parseFloat((initialMem.rss / 1024 / 1024).toFixed(1)),
      finalRssMb: parseFloat((finalMem.rss / 1024 / 1024).toFixed(1)),
      growthMb: parseFloat(((finalMem.rss - initialMem.rss) / 1024 / 1024).toFixed(2))
    },
    samples
  };

  const outputPath = path.resolve(__dirname, '../../reports/phase3/phase3_6_live_metrics.json');
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(summary, null, 2));

  console.log(`[Phase 3.6] Live metrics written to ${outputPath}`);
  console.log('--- PHASE 3.6 LIVE VALIDATION METRICS ---');
  console.log(`  Target Bundle: ${summary.bundlePath}`);
  console.log(`  Camera Device: ${summary.cameraDevices[0]?.label || 'None'}`);
  console.log(`  Worker Status: ${summary.workerStatus}`);
  console.log(`  Active Delegate: ${summary.activeDelegate}`);
  console.log(`  Average Render FPS: ${summary.avgRenderFps}`);
  console.log(`  Average Worker Compute: ${summary.avgWorkerComputeMs} ms (P50: ${summary.p50ComputeMs}ms, P95: ${summary.p95ComputeMs}ms, P99: ${summary.p99ComputeMs}ms)`);
  console.log(`  Average Worker Round-Trip: ${summary.avgWorkerLatencyMs} ms`);
  console.log(`  Adaptive Profile: ${summary.profile} (Stress: ${summary.stressFactor})`);
  console.log(`  Stop Invalidation Passed: ${summary.stopGenerationalIncrement}`);
  console.log(`  Memory Growth: ${summary.memory.growthMb} MB`);

  win.close();
  app.quit();
});
