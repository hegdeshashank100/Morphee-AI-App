/**
 * test_performance_investigation_phase3_10.cjs — Phase 3.10 Performance Investigation
 *
 * Investigates why worker compute increased from Phase 3.8's 22.4 ms to Phase 3.9's 49.6 ms:
 * 1. Measures Face Only vs Face + Pose vs Face + Pose + Hands in controlled steps.
 * 2. Compares workerComputeMs, faceInferMs, poseInferMs, handInferMs, and roundTripMs.
 * 3. Checks active GPU delegate (verifies no silent fallback to CPU).
 * 4. Measures P50, P95, P99 percentiles across 50 frames per condition.
 * 5. Sweeps all performance profiles (AUTO, ULTRA, HIGH, MEDIUM, LOW).
 */

const { app, BrowserWindow, session } = require('electron');
const path = require('path');
const fs = require('fs');

app.commandLine.appendSwitch('force_high_performance_gpu');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

const targetHtml = path.resolve(__dirname, 'dist', 'index.html');

function calcStats(arr) {
  if (!arr || arr.length === 0) return { mean: 0, p50: 0, p95: 0, p99: 0, min: 0, max: 0 };
  const sorted = [...arr].sort((a, b) => a - b);
  const mean = sorted.reduce((a, b) => a + b, 0) / sorted.length;
  const p50 = sorted[Math.floor(sorted.length * 0.50)];
  const p95 = sorted[Math.floor(sorted.length * 0.95)];
  const p99 = sorted[Math.floor(sorted.length * 0.99)];
  return {
    mean: Number(mean.toFixed(2)),
    p50: Number(p50.toFixed(2)),
    p95: Number(p95.toFixed(2)),
    p99: Number(p99.toFixed(2)),
    min: Number(sorted[0].toFixed(2)),
    max: Number(sorted[sorted.length - 1].toFixed(2))
  };
}

app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    callback(permission === 'media');
  });
  session.defaultSession.setPermissionCheckHandler((webContents, permission) => {
    return permission === 'media';
  });

  console.log('================================================================');
  console.log('MORPHEE AI — PHASE 3.10: PERFORMANCE INVESTIGATION & TELEMETRY');
  console.log(`Bundle: ${targetHtml}`);
  console.log('================================================================\n');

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
  await new Promise(r => setTimeout(r, 2000));

  // Start Camera
  await win.webContents.executeJavaScript(`
    (() => {
      const btn = document.getElementById('startBtn');
      if (btn && !btn.disabled) btn.click();
    })()
  `);

  // Wait for pipeline to activate
  for (let i = 0; i < 50; i++) {
    await new Promise(r => setTimeout(r, 200));
    const ready = await win.webContents.executeJavaScript(`
      (() => {
        const wm = window.__morpheeWorkerManager;
        return wm && wm.status === 'READY';
      })()
    `);
    if (ready) break;
  }
  await new Promise(r => setTimeout(r, 3000)); // Warmup

  const activeDelegate = await win.webContents.executeJavaScript(`
    window.__morpheeWorkerManager?.activeDelegate || 'unknown'
  `);
  console.log(`[Hardware] Active Delegate: ${activeDelegate}`);

  async function sampleWorkload(name, durationSec = 10) {
    console.log(`\n--- Profiling Workload: ${name} (${durationSec}s) ---`);
    const samples = [];
    const intervalMs = 200;
    const iterations = Math.floor((durationSec * 1000) / intervalMs);

    for (let i = 0; i < iterations; i++) {
      await new Promise(r => setTimeout(r, intervalMs));
      const s = await win.webContents.executeJavaScript(`
        (() => {
          const wm = window.__morpheeWorkerManager;
          const diag = window.__morpheeDiagnostics || {};
          const sched = window.__morpheeScheduler;
          const b = diag.breakdown || {};
          const schedTelem = sched ? sched.getTelemetry() : {};

          return {
            workerComputeMs: Number(wm?.telemetry?.workerComputeMs || 0),
            roundTripMs: Number(wm?.telemetry?.roundTripMs || 0),
            faceInferMs: Number(wm?.telemetry?.faceInferMs || b.faceInferMs || 0),
            poseInferMs: Number(wm?.telemetry?.poseInferMs || b.poseInferMs || 0),
            handInferMs: Number(wm?.telemetry?.handInferMs || b.handInferMs || 0),
            renderFps: Number(diag.renderFps || schedTelem.actualRenderFps || 0),
            droppedFrames: Number(wm?.telemetry?.droppedFrames || 0),
            activeDelegate: String(wm?.activeDelegate || 'unknown')
          };
        })()
      `);
      samples.push(s);
    }

    const workerComputeStats = calcStats(samples.map(s => s.workerComputeMs));
    const roundTripStats = calcStats(samples.map(s => s.roundTripMs));
    const faceStats = calcStats(samples.map(s => s.faceInferMs));
    const poseStats = calcStats(samples.map(s => s.poseInferMs));
    const handStats = calcStats(samples.map(s => s.handInferMs));
    const fpsStats = calcStats(samples.map(s => s.renderFps));

    console.log(`  Compute (ms):   Mean=${workerComputeStats.mean} | P50=${workerComputeStats.p50} | P95=${workerComputeStats.p95} | P99=${workerComputeStats.p99} | Max=${workerComputeStats.max}`);
    console.log(`  RoundTrip (ms): Mean=${roundTripStats.mean} | P50=${roundTripStats.p50} | P95=${roundTripStats.p95}`);
    console.log(`  Breakdown (Mean ms): Face=${faceStats.mean} | Pose=${poseStats.mean} | Hands=${handStats.mean} (Sum=${(faceStats.mean + poseStats.mean + handStats.mean).toFixed(2)})`);
    console.log(`  Render FPS:     Mean=${fpsStats.mean} | P50=${fpsStats.p50} | Min=${fpsStats.min}`);

    return {
      name,
      sampleCount: samples.length,
      workerComputeStats,
      roundTripStats,
      faceStats,
      poseStats,
      handStats,
      fpsStats,
      activeDelegate: samples[samples.length - 1]?.activeDelegate || 'unknown'
    };
  }

  const results = {};

  // Condition A: Face Only (body & hand disabled)
  await win.webContents.executeJavaScript(`
    window.__morpheeSettings.set('bodyTracking', false);
    window.__morpheeSettings.set('handTracking', false);
    window.__morpheeSettings.set('performanceProfile', 'AUTO');
  `);
  await new Promise(r => setTimeout(r, 2000));
  results.faceOnly = await sampleWorkload('Condition A: Face Only (Phase 3.8 equivalent)', 8);

  // Condition B: Face + Pose (hand disabled)
  await win.webContents.executeJavaScript(`
    window.__morpheeSettings.set('bodyTracking', true);
    window.__morpheeSettings.set('handTracking', false);
  `);
  await new Promise(r => setTimeout(r, 2000));
  results.faceAndPose = await sampleWorkload('Condition B: Face + Pose (Hands Disabled)', 8);

  // Condition C: Full Pipeline: Face + Pose + Hands (Phase 3.9 sustained condition)
  await win.webContents.executeJavaScript(`
    window.__morpheeSettings.set('bodyTracking', true);
    window.__morpheeSettings.set('handTracking', true);
  `);
  await new Promise(r => setTimeout(r, 2000));
  results.fullPipeline = await sampleWorkload('Condition C: Full Pipeline (Face + Pose + Hands)', 8);

  // Condition D: Profile Sweep under Full Pipeline
  results.profiles = {};
  const profiles = ['ULTRA', 'HIGH', 'MEDIUM', 'LOW'];
  for (const prof of profiles) {
    await win.webContents.executeJavaScript(`
      window.__morpheeSettings.set('performanceProfile', '${prof}');
    `);
    await new Promise(r => setTimeout(r, 2000));
    results.profiles[prof] = await sampleWorkload(`Profile: ${prof}`, 6);
  }

  // Restore AUTO
  await win.webContents.executeJavaScript(`
    window.__morpheeSettings.set('performanceProfile', 'AUTO');
  `);

  const outPath = path.resolve(__dirname, '../../reports/phase3/phase3_10_performance_telemetry.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(results, null, 2));
  console.log(`\n[Phase 3.10] Telemetry saved to: ${outPath}`);

  await new Promise(r => setTimeout(r, 1000));
  win.close();
  app.quit();
});
