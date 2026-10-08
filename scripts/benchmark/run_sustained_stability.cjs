const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

// CLI args parsing
const args = process.argv.slice(2);
function getArg(name, defaultVal) {
  const idx = args.indexOf(name);
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1];
  return defaultVal;
}
const hasFlag = (name) => args.includes(name);

const scenario = getArg('--scenario', '4P_STRESS');
const durationSec = parseInt(getArg('--duration', '60'), 10);
const targetFps = parseInt(getArg('--fps', '60'), 10);
const people = parseInt(getArg('--people', '4'), 10);
const isLiveWebcam = hasFlag('--liveWebcam');
const outFile = getArg('--outFile', path.resolve(__dirname, '../../reports/performance', `sustained_${scenario.toLowerCase()}_results.json`));

app.commandLine.appendSwitch('force_high_performance_gpu');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');

app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    show: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false
    }
  });

  const queryParams = new URLSearchParams({
    scenario,
    durationSec: durationSec.toString(),
    targetFps: targetFps.toString(),
    people: people.toString(),
    liveWebcam: isLiveWebcam ? 'true' : 'false'
  });

  const targetUrl = `http://localhost:5173/test_sustained_stability.html?${queryParams.toString()}`;
  console.log(`[Sustained Runner] Launching scenario: ${scenario} (${people}P, ${targetFps} FPS, ${durationSec}s)`);
  console.log(`[Sustained Runner] Loading ${targetUrl}...`);

  win.webContents.on('console-message', (event, level, message) => {
    if (message.includes('[SustainedHarness]')) {
      console.log(message);
    }
  });

  win.loadURL(targetUrl);

  const checkInterval = setInterval(async () => {
    try {
      const results = await win.webContents.executeJavaScript('window.__sustainedResults || null');
      if (results) {
        clearInterval(checkInterval);
        console.log(`\n======================================================`);
        console.log(`SUSTAINED TEST COMPLETED: ${results.scenario}`);
        console.log(`======================================================`);
        console.log(`Duration: ${results.durationSec}s | Target: ${results.targetFps} FPS`);
        console.log(`Achieved Render FPS: ${results.achievedRenderFps} FPS`);
        console.log(`Inference FPS: Face ${results.achievedFaceInferenceFps} | Pose ${results.achievedPoseInferenceFps} | Hand ${results.achievedHandInferenceFps}`);
        console.log(`Frame Latency: Median ${results.frameLatencyMs.median}ms | P95 ${results.frameLatencyMs.p95}ms | P99 ${results.frameLatencyMs.p99}ms`);
        console.log(`Frame Interval: Avg ${results.frameIntervalMs.avg}ms | P95 ${results.frameIntervalMs.p95}ms`);
        console.log(`Memory: Start ${results.memory.initialMb}MB -> End ${results.memory.finalMb}MB (Growth: ${results.memory.growthMb}MB, Rate: ${results.memory.growthRateMbPerMin} MB/min)`);
        console.log(`Invariant Violations: ${results.trackingIntegrity.invariantViolations}`);
        console.log(`Status: ${results.status}`);
        console.log(`======================================================\n`);

        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        fs.writeFileSync(outFile, JSON.stringify(results, null, 2));
        console.log(`[Sustained Runner] Results saved to ${outFile}`);
        app.exit(results.status === 'PASS' ? 0 : 1);
      }
    } catch (err) {
      // Still running
    }
  }, 1000);

  // Set timeout with buffer
  const timeoutMs = (durationSec + 90) * 1000;
  setTimeout(() => {
    console.error(`[Sustained Runner] Test timed out after ${timeoutMs / 1000} seconds.`);
    app.exit(1);
  }, timeoutMs);
});
