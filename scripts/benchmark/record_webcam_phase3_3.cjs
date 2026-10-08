/**
 * record_webcam_phase3_3.cjs — Live Physical Webcam Test & Telemetry Recorder for Phase 3.3
 */

const { app, BrowserWindow, session } = require('electron');
const fs = require('fs');
const path = require('path');

app.commandLine.appendSwitch('force_high_performance_gpu');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('use-fake-ui-for-media-stream'); // Auto-grant camera permission in Chromium

app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    if (permission === 'media') {
      callback(true);
    } else {
      callback(false);
    }
  });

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

  console.log('[Webcam Phase 3.3 Test] Loading http://localhost:5173...');
  await win.loadURL('http://localhost:5173');

  win.webContents.on('console-message', (e, level, msg) => {
    if (msg.includes('[Morphee') || msg.includes('Worker') || msg.includes('GPU')) {
      console.log(`[Browser Console] ${msg}`);
    }
  });

  // Wait for page to initialize
  await new Promise(r => setTimeout(r, 3000));

  // Click start button to start live webcam capture
  console.log('[Webcam Phase 3.3 Test] Starting webcam...');
  await win.webContents.executeJavaScript(`
    (() => {
      const btn = document.getElementById('startBtn');
      if (btn && !btn.disabled) {
        btn.click();
        return true;
      }
      return false;
    })()
  `);

  // Wait for camera to stream and worker to run inference
  console.log('[Webcam Phase 3.3 Test] Streaming webcam & tracking (recording for 12 seconds)...');
  const samples = [];
  const startTime = Date.now();

  const sampleInterval = setInterval(async () => {
    try {
      const metrics = await win.webContents.executeJavaScript(`
        (() => {
          const m = window.__morpheeMetrics || window.__morpheeDiagnostics || {};
          const pt = window.__morpheePersonTracker;
          const wm = window.__morpheeWorkerManager;
          const status = document.getElementById('statusLine')?.textContent || '';
          const fpsPill = document.getElementById('fpsPill')?.textContent || '';
          const facePill = document.getElementById('facePill')?.textContent || '';
          const mRenderFps = document.getElementById('mRenderFps')?.textContent || '';
          const mInfer = document.getElementById('mInfer')?.textContent || '';
          const mBody = document.getElementById('mBody')?.textContent || '';
          const activePersons = window.__morpheeActivePersons || [];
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
            renderFps: m.renderFps || parseFloat(mRenderFps) || 0,
            targetFps: m.targetFps || 60,
            inferenceLatencyMs: m.inferenceLatencyMs || parseFloat(mInfer) || 0,
            breakdown: m.breakdown,
            trackingLostFrames: m.trackingLostFrames || 0,
            reacquisitionCount: m.reacquisitionCount || 0,
            trackIdSwitches: m.trackIdSwitches || 0,
            avatarIdSwitches: m.avatarIdSwitches || 0,
            averageJitter: m.averageJitter || 0,
            activePersonsCount: activePersons.length,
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
    } catch (err) {
      // ignore
    }
  }, 500);

  // Run for 12 seconds
  await new Promise(r => setTimeout(r, 12000));
  clearInterval(sampleInterval);

  console.log(`[Webcam Phase 3.3 Test] Recorded ${samples.length} telemetry samples.`);

  // Stop camera
  await win.webContents.executeJavaScript(`
    (() => {
      const btn = document.getElementById('stopBtn');
      if (btn && !btn.disabled) btn.click();
    })()
  `);

  await new Promise(r => setTimeout(r, 1000));

  // Compute summary stats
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

  const lastSample = samples[samples.length - 1] || {};

  const summary = {
    testDate: new Date().toISOString(),
    totalSamples: samples.length,
    validSamples: validSamples.length,
    workerStatus: lastSample.workerStatus,
    activeDelegate: lastSample.activeDelegate,
    avgRenderFps: parseFloat(avgFps.toFixed(1)),
    avgInferenceLatencyMs: parseFloat(avgInferMs.toFixed(2)),
    avgWorkerComputeMs: parseFloat(avgWorkerComputeMs.toFixed(2)),
    avgWorkerLatencyMs: parseFloat(avgWorkerLatencyMs.toFixed(2)),
    lastTrackingStatus: lastSample.status,
    totalTrackIdSwitches: lastSample.trackIdSwitches || 0,
    totalAvatarIdSwitches: lastSample.avatarIdSwitches || 0,
    averageJitter: lastSample.averageJitter || 0,
    samples
  };

  const outputPath = path.resolve(__dirname, '../../reports/phase3/phase3_3_webcam_metrics.json');
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(summary, null, 2));
  console.log(`[Webcam Phase 3.3 Test] Summary saved to ${outputPath}`);
  console.log('--- WEBCAM TEST SUMMARY ---');
  console.log(`  Worker Status: ${summary.workerStatus}`);
  console.log(`  Active Delegate: ${summary.activeDelegate}`);
  console.log(`  Average Render FPS: ${summary.avgRenderFps}`);
  console.log(`  Average Worker Compute: ${summary.avgWorkerComputeMs} ms`);
  console.log(`  Average Worker Round-Trip: ${summary.avgWorkerLatencyMs} ms`);
  console.log(`  Track ID Switches: ${summary.totalTrackIdSwitches}`);
  console.log(`  Avatar ID Switches: ${summary.totalAvatarIdSwitches}`);
  console.log(`  Average Jitter: ${summary.averageJitter}`);

  win.close();
  app.quit();
});
