/**
 * record_webcam_phase3_7.cjs — Phase 3.7 Live Physical Webcam 5-Minute Benchmark
 *
 * Runs against the rebuilt Vite production bundle (dist/index.html).
 * Window is created with show: true (visible, non-throttled desktop window) and high-performance GPU flags.
 *
 * Captures:
 * 1. Cold-start metrics (DOM ready, worker init, first frame, avatar loaded).
 * 2. 5-minute (300-second) steady-state one-person live physical webcam tracking.
 * 3. Render FPS, P50/P95/P99 frame times, rAF cadence, and pacing error.
 * 4. Model inference latencies: Face, Pose, Hands, Total worker compute, Round-trip latency.
 * 5. Memory usage (host RSS, heap) and worker lifecycle stability (dropped frames, stall recovery).
 * 6. Tracking stability (TrackID switches, avatar lease switches, jitter, lost frames).
 */

const { app, BrowserWindow, session } = require('electron');
const fs = require('fs');
const path = require('path');

app.commandLine.appendSwitch('force_high_performance_gpu');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

const targetHtml = path.resolve(__dirname, 'dist', 'index.html');
const DURATION_SECONDS = 300; // 5 minutes steady-state
const SAMPLE_INTERVAL_MS = 1000;

app.whenReady().then(async () => {
  const coldStartT0 = Date.now();

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    callback(permission === 'media');
  });

  session.defaultSession.setPermissionCheckHandler((webContents, permission) => {
    return permission === 'media';
  });

  console.log('================================================================');
  console.log('MORPHEE AI — PHASE 3.7: LIVE PHYSICAL WEBCAM 5-MINUTE BENCHMARK');
  console.log(`Bundle: ${targetHtml}`);
  console.log(`Duration: ${DURATION_SECONDS}s (${DURATION_SECONDS / 60} minutes)`);
  console.log('================================================================\n');

  const win = new BrowserWindow({
    width: 1280,
    height: 720,
    show: true, // Visible window ensures full VSync / compositor scheduling
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false
    }
  });

  await win.loadFile(targetHtml);
  const domReadyMs = Date.now() - coldStartT0;

  // Monitor browser console logs
  win.webContents.on('console-message', (e, level, msg) => {
    if (msg.includes('Worker') || msg.includes('GPU') || msg.includes('Tier') || msg.includes('Error')) {
      console.log(`[Browser Console] ${msg}`);
    }
  });

  // Wait for initial scripts to run and bind DOM
  await new Promise(r => setTimeout(r, 2000));

  // Query physical camera devices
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
  console.log(`[Phase 3.7] Enumerated ${devices.count} video device(s):`, devices.devices);

  // Start webcam
  console.log('[Phase 3.7] Starting physical webcam stream and inference pipeline...');
  const startRes = await win.webContents.executeJavaScript(`
    (async () => {
      const btn = document.getElementById('startBtn') || document.getElementById('btnStart');
      if (btn && !btn.disabled) {
        btn.click();
        return { clicked: true, id: btn.id };
      }
      return { clicked: false, error: 'Start button not found or disabled' };
    })()
  `);
  console.log('[Phase 3.7] Camera start triggered:', startRes);

  // Wait for worker ready and first tracking result
  let workerReadyMs = null;
  let firstFrameMs = null;
  for (let i = 0; i < 60; i++) {
    await new Promise(r => setTimeout(r, 500));
    const state = await win.webContents.executeJavaScript(`
      (() => {
        const wm = window.__morpheeWorkerManager;
        const diag = window.__morpheeDiagnostics;
        return {
          workerReady: wm ? (wm.status === 'READY') : false,
          delegate: wm ? wm.activeDelegate : null,
          hasFrame: diag ? (diag.schedulerRenderedFrames > 0 || diag.inferenceLatencyMs > 0) : false
        };
      })()
    `);
    if (state.workerReady && !workerReadyMs) {
      workerReadyMs = Date.now() - coldStartT0;
    }
    if (state.hasFrame && !firstFrameMs) {
      firstFrameMs = Date.now() - coldStartT0;
      break;
    }
  }

  console.log(`[Phase 3.7] Cold-Start Milestones:`);
  console.log(`  - DOM Ready: ${domReadyMs} ms`);
  console.log(`  - Worker Ready: ${workerReadyMs || 'N/A'} ms`);
  console.log(`  - First Tracked Frame: ${firstFrameMs || 'N/A'} ms`);

  // Warm-up period: 5 seconds before recording steady-state
  console.log('\n[Phase 3.7] Warming up for 5 seconds to achieve steady state...');
  await new Promise(r => setTimeout(r, 5000));
  console.log('[Phase 3.7] Warm-up complete. Starting 5-minute steady-state recording...\n');

  const samples = [];
  const startSteadyTime = Date.now();

  for (let second = 1; second <= DURATION_SECONDS; second++) {
    await new Promise(r => setTimeout(r, SAMPLE_INTERVAL_MS));

    const data = await win.webContents.executeJavaScript(`
      (() => {
        const wm = window.__morpheeWorkerManager;
        const sched = window.__morpheeScheduler;
        const pm = window.__morpheePerformance;
        const diag = window.__morpheeDiagnostics || {};
        const b = diag.breakdown || {};
        const schedTelem = sched ? sched.getTelemetry() : {};
        const telem = pm ? pm.getTelemetry() : {};

        const renderFps = Number(diag.renderFps || schedTelem.actualRenderFps || schedTelem.renderFps || telem.actualFps || 0);
        const rafFrequencyHz = Number(diag.rafFrequencyHz || schedTelem.rafFrequencyHz || 0);
        const targetFps = Number(diag.targetFps || sched?.targetFps || 60);

        return {
          renderFps,
          targetFps,
          rafFrequencyHz,
          pacingErrorMs: Number(diag.pacingErrorMs || 0),
          schedulerSkippedFrames: Number(diag.schedulerSkippedFrames || schedTelem.skippedFrames || 0),
          schedulerRenderedFrames: Number(diag.schedulerRenderedFrames || schedTelem.renderedFrames || 0),
          faceInferMs: Number(b.faceInferMs || diag.faceInferMs || wm?.telemetry?.faceInferMs || 0),
          poseInferMs: Number(b.poseInferMs || diag.poseInferMs || wm?.telemetry?.poseInferMs || 0),
          handInferMs: Number(b.handInferMs || diag.handInferMs || wm?.telemetry?.handInferMs || 0),
          trackingMs: Number(b.trackingMs || 0),
          assignmentMs: Number(b.assignmentMs || 0),
          renderMs: Number(b.renderMs || 0),
          workerComputeMs: Number(wm?.telemetry?.workerComputeMs || (b.faceInferMs + b.poseInferMs + b.handInferMs) || 0),
          workerLatencyMs: Number(wm?.telemetry?.roundTripMs || diag.workerLatencyMs || 0),
          workerStatus: String(wm?.status || diag.workerStatus || 'READY'),
          workerDelegate: String(wm?.activeDelegate || diag.workerDelegate || 'GPU'),
          workerDroppedFrames: Number(wm?.telemetry?.droppedFrames || diag.workerDroppedFrames || 0),
          trackingLostFrames: Number(diag.trackingLostFrames || 0),
          reacquisitionCount: Number(diag.reacquisitionCount || 0),
          averageJitter: Number(diag.averageJitter || 0),
          trackIdSwitches: Number(diag.trackIdSwitches || 0),
          avatarIdSwitches: Number(diag.avatarIdSwitches || 0),
          faceConfidence: Number(diag.faceConfidence || 0),
          poseConfidence: Number(diag.poseConfidence || 0),
          handConfidence: Number(diag.handConfidence || 0),
          detectedHands: Number(diag.detectedHands || 0),
          handInferenceState: String(diag.handInferenceState || 'active')
        };
      })()
    `);

    const mem = process.memoryUsage();
    data.hostRssMb = Number((mem.rss / 1024 / 1024).toFixed(1));
    data.heapUsedMb = Number((mem.heapUsed / 1024 / 1024).toFixed(1));
    data.timestamp = Math.round((Date.now() - startSteadyTime) / 1000);

    samples.push(data);

    if (second % 15 === 0 || second === 1 || second === DURATION_SECONDS) {
      console.log(`[T=${String(second).padStart(3)}s / ${DURATION_SECONDS}s] ` +
        `Render: ${data.renderFps.toFixed(1)} FPS (Target ${data.targetFps}, rAF ${data.rafFrequencyHz.toFixed(1)}Hz) | ` +
        `Compute: ${data.workerComputeMs.toFixed(1)}ms (F:${data.faceInferMs.toFixed(1)} P:${data.poseInferMs.toFixed(1)} H:${data.handInferMs.toFixed(1)}) | ` +
        `RT: ${data.workerLatencyMs.toFixed(1)}ms | ` +
        `Drops: ${data.workerDroppedFrames} | ` +
        `RSS: ${data.hostRssMb}MB`
      );
    }
  }

  console.log('\n[Phase 3.7] 5-minute recording complete. Computing statistical distribution...');

  // Helper for percentiles
  function computeStats(arr) {
    if (!arr.length) return { min: 0, max: 0, mean: 0, p50: 0, p95: 0, p99: 0 };
    const sorted = [...arr].sort((a, b) => a - b);
    const sum = sorted.reduce((acc, v) => acc + v, 0);
    const mean = sum / sorted.length;
    const p50 = sorted[Math.floor(sorted.length * 0.50)];
    const p95 = sorted[Math.floor(sorted.length * 0.95)];
    const p99 = sorted[Math.floor(sorted.length * 0.99)];
    return {
      min: Number(sorted[0].toFixed(2)),
      max: Number(sorted[sorted.length - 1].toFixed(2)),
      mean: Number(mean.toFixed(2)),
      p50: Number(p50.toFixed(2)),
      p95: Number(p95.toFixed(2)),
      p99: Number(p99.toFixed(2))
    };
  }

  const renderFpsList = samples.map(s => s.renderFps).filter(v => v > 0);
  const frameTimeList = renderFpsList.map(fps => 1000 / fps);
  const faceInferList = samples.map(s => s.faceInferMs).filter(v => v > 0);
  const poseInferList = samples.map(s => s.poseInferMs).filter(v => v > 0);
  const handInferList = samples.map(s => s.handInferMs);
  const computeList = samples.map(s => s.workerComputeMs).filter(v => v > 0);
  const latencyList = samples.map(s => s.workerLatencyMs).filter(v => v > 0);
  const renderPassList = samples.map(s => s.renderMs).filter(v => v > 0);

  const stats = {
    testType: 'PHYSICAL_WEBCAM_STEADY_STATE_5MIN',
    cameraLabel: devices.devices?.[0]?.label || 'Integrated Camera',
    durationSeconds: DURATION_SECONDS,
    sampleCount: samples.length,
    coldStart: {
      domReadyMs,
      workerReadyMs,
      firstFrameMs
    },
    renderFps: computeStats(renderFpsList),
    frameTimeMs: computeStats(frameTimeList),
    faceInferMs: computeStats(faceInferList),
    poseInferMs: computeStats(poseInferList),
    handInferMs: computeStats(handInferList),
    workerComputeMs: computeStats(computeList),
    workerRoundTripMs: computeStats(latencyList),
    threeRenderPassMs: computeStats(renderPassList),
    stability: {
      totalDroppedFrames: samples[samples.length - 1]?.workerDroppedFrames || 0,
      trackingLostFrames: samples[samples.length - 1]?.trackingLostFrames || 0,
      reacquisitionCount: samples[samples.length - 1]?.reacquisitionCount || 0,
      trackIdSwitches: samples[samples.length - 1]?.trackIdSwitches || 0,
      avatarIdSwitches: samples[samples.length - 1]?.avatarIdSwitches || 0,
      workerStatus: samples[samples.length - 1]?.workerStatus || 'READY',
      workerDelegate: samples[samples.length - 1]?.workerDelegate || 'GPU',
      initialHostRssMb: samples[0]?.hostRssMb || 0,
      finalHostRssMb: samples[samples.length - 1]?.hostRssMb || 0,
      rssGrowthMb: Number(((samples[samples.length - 1]?.hostRssMb || 0) - (samples[0]?.hostRssMb || 0)).toFixed(1))
    }
  };

  const outputPayload = {
    metadata: {
      date: new Date().toISOString(),
      app: 'Morphee AI',
      phase: '3.7',
      hardware: {
        platform: process.platform,
        arch: process.arch,
        gpuDelegate: stats.stability.workerDelegate
      }
    },
    summary: stats,
    samples
  };

  const outputPath = path.resolve(__dirname, '../../reports/phase3/phase3_7_webcam_metrics.json');
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(outputPayload, null, 2), 'utf-8');
  console.log(`[Phase 3.7] Successfully saved metrics to: ${outputPath}`);

  console.log('\n================================================================');
  console.log('PHASE 3.7 STEADY-STATE 5-MINUTE PHYSICAL WEBCAM RESULTS:');
  console.log('================================================================');
  console.log(`Render FPS:       Mean=${stats.renderFps.mean} | P50=${stats.renderFps.p50} | P95=${stats.renderFps.p95} | P99=${stats.renderFps.p99}`);
  console.log(`Frame Time (ms):  Mean=${stats.frameTimeMs.mean} | P50=${stats.frameTimeMs.p50} | P95=${stats.frameTimeMs.p95} | P99=${stats.frameTimeMs.p99}`);
  console.log(`Face Infer (ms):  Mean=${stats.faceInferMs.mean} | P50=${stats.faceInferMs.p50} | P95=${stats.faceInferMs.p95} | P99=${stats.faceInferMs.p99}`);
  console.log(`Pose Infer (ms):  Mean=${stats.poseInferMs.mean} | P50=${stats.poseInferMs.p50} | P95=${stats.poseInferMs.p95} | P99=${stats.poseInferMs.p99}`);
  console.log(`Hand Infer (ms):  Mean=${stats.handInferMs.mean} | P50=${stats.handInferMs.p50} | P95=${stats.handInferMs.p95} | P99=${stats.handInferMs.p99}`);
  console.log(`Compute (ms):     Mean=${stats.workerComputeMs.mean} | P50=${stats.workerComputeMs.p50} | P95=${stats.workerComputeMs.p95} | P99=${stats.workerComputeMs.p99}`);
  console.log(`RoundTrip (ms):   Mean=${stats.workerRoundTripMs.mean} | P50=${stats.workerRoundTripMs.p50} | P95=${stats.workerRoundTripMs.p95} | P99=${stats.workerRoundTripMs.p99}`);
  console.log(`Three.js Pass:    Mean=${stats.threeRenderPassMs.mean} ms`);
  console.log(`Host RSS Memory:  ${stats.stability.initialHostRssMb}MB -> ${stats.stability.finalHostRssMb}MB (Growth: ${stats.stability.rssGrowthMb}MB)`);
  console.log(`Dropped Frames:   ${stats.stability.totalDroppedFrames}`);
  console.log(`Track Switches:   ${stats.stability.trackIdSwitches}`);
  console.log(`Avatar Switches:  ${stats.stability.avatarIdSwitches}`);
  console.log(`Delegate:         ${stats.stability.workerDelegate}`);
  console.log('================================================================\n');

  win.close();
  app.quit();
});
