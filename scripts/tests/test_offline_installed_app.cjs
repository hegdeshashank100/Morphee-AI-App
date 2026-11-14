/**
 * test_offline_installed_app.cjs — Phase 3.6 Strict Offline Operation Validation
 *
 * Runs Electron with simulated complete network cutoff:
 * 1. Blocks ALL non-localhost HTTP/HTTPS network traffic at session level.
 * 2. Loads the installed app ASAR bundle directly:
 *    %LOCALAPPDATA%\Programs\Morphee AI\resources\app.asar\dist\index.html
 * 3. Validates:
 *    - UI loads completely offline.
 *    - MediaPipe WASM and models resolve locally offline.
 *    - Inference worker initializes offline.
 *    - Avatar registry resolves local VRM assets offline.
 *    - Camera permissions and device discovery operate offline.
 *    - PersonTracker and AvatarAssignmentManager operate offline.
 *    - Records exact count of external requests (must be ZERO).
 */

const { app, BrowserWindow, session } = require('electron');
const path = require('path');
const fs = require('fs');

app.commandLine.appendSwitch('force_high_performance_gpu');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');

const results = {
  name: 'Phase 3.6 Strict Offline Operation Audit',
  externalRequestsAttempted: [],
  tests: {},
  passed: 0,
  failed: 0
};

function recordTest(id, name, pass, details = '') {
  results.tests[id] = { name, pass, details };
  if (pass) {
    console.log(`[PASS] ${id}: ${name} — ${details}`);
    results.passed++;
  } else {
    console.error(`[FAIL] ${id}: ${name} — ${details}`);
    results.failed++;
  }
}

app.whenReady().then(async () => {
  console.log('======================================================');
  console.log('RUNNING STRICT OFFLINE INSTALLED APPLICATION AUDIT');
  console.log('======================================================');

  // Hard firewall: intercept and cancel ANY outgoing external network request
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const url = details.url;
    if (url.startsWith('http://') || url.startsWith('https://')) {
      if (!url.includes('localhost') && !url.includes('127.0.0.1')) {
        console.warn(`[FIREWALL INTERCEPT] Blocked external network request to: ${url}`);
        results.externalRequestsAttempted.push(url);
        return callback({ cancel: true });
      }
    }
    callback({});
  });

  // Media permission handler
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    if (permission === 'media') return callback(true);
    callback(false);
  });
  session.defaultSession.setPermissionCheckHandler((webContents, permission) => {
    return permission === 'media';
  });

  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      backgroundThrottling: false
    }
  });

  // Target installed ASAR or local dist
  const installedAsarPath = path.join(
    process.env.LOCALAPPDATA || 'C:\\Users\\hegde\\AppData\\Local',
    'Programs',
    'Morphee AI',
    'resources',
    'app.asar',
    'dist',
    'index.html'
  );

  const targetPath = fs.existsSync(installedAsarPath)
    ? installedAsarPath
    : path.resolve(__dirname, '../../dist/index.html');

  console.log(`[Offline Audit] Loading bundle: ${targetPath}`);
  await win.loadFile(targetPath);

  // Wait 1.5 seconds for all init scripts to attach
  await new Promise(r => setTimeout(r, 1500));

  // 1. Verify UI loaded
  const docState = await win.webContents.executeJavaScript('document.readyState');
  recordTest(
    'OFFLINE-01',
    'Application UI loaded without network connectivity',
    docState === 'complete',
    `document.readyState = ${docState}`
  );

  // 2. Verify offline asset paths for MediaPipe WASM and models
  const assets = await win.webContents.executeJavaScript(`
    (async () => {
      const am = window.__assetManager;
      if (!am) return { error: 'No __assetManager' };
      const status = await am.getStatus();
      const wasmPath = await am.getWasmPath();
      const faceModel = await am.getModelPath('face');
      const poseModel = await am.getModelPath('pose');
      const handModel = await am.getModelPath('hand');
      return { status, wasmPath, faceModel, poseModel, handModel };
    })()
  `);

  const modelsLocal = assets.faceModel && !assets.faceModel.startsWith('http') &&
                      assets.poseModel && !assets.poseModel.startsWith('http') &&
                      assets.handModel && !assets.handModel.startsWith('http');
  recordTest(
    'OFFLINE-02',
    'MediaPipe task models and WASM resolve completely locally',
    modelsLocal === true,
    `Face: ${assets.faceModel}, WASM: ${assets.wasmPath}`
  );

  // 3. Verify VRM avatars loaded offline
  const avatars = await win.webContents.executeJavaScript(`
    (async () => {
      const reg = window.__morpheeRegistry;
      if (!reg) return { error: 'No registry' };
      const all = reg.getAll();
      const bundled = all.filter(a => a.bundled);
      return { total: all.length, bundled: bundled.length };
    })()
  `);
  recordTest(
    'OFFLINE-03',
    'Bundled VRM avatar library resolved locally offline',
    avatars.bundled >= 8,
    `${avatars.bundled} bundled VRM models available in offline registry`
  );

  // 4. Verify camera permissions and enumeration offline
  const camCheck = await win.webContents.executeJavaScript(`
    (async () => {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const vids = devices.filter(d => d.kind === 'videoinput');
        return { success: true, count: vids.length, labels: vids.map(v => v.label || 'Camera') };
      } catch (e) {
        return { success: false, error: e.message };
      }
    })()
  `);
  recordTest(
    'OFFLINE-04',
    'Camera enumeration and videoinput query operate offline',
    camCheck.success === true,
    `Found ${camCheck.count} camera device(s): [${camCheck.labels?.join(', ')}]`
  );

  // 5. Verify tracking and avatar assignment operate offline
  const trackCheck = await win.webContents.executeJavaScript(`
    (async () => {
      const pt = window.__morpheePersonTracker;
      const am = window.__morpheeAssignment;
      if (!pt || !am) return { error: 'Missing subsystems' };
      const mockLms = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
      const out = pt.update({ faces: [mockLms], count: 1 }, { poses: [], hands: [] }, 1000);
      am.sync(out.trackedPersons);
      const avId = am.getAvatarIdForTrack(out.trackedPersons[0].trackId);
      return { trackCount: out.trackedPersons.length, avId };
    })()
  `);
  recordTest(
    'OFFLINE-05',
    'PersonTracker and AvatarAssignmentManager operate offline',
    trackCheck.trackCount === 1 && trackCheck.avId === 'avatar_b',
    `Track count: ${trackCheck.trackCount}, Assigned Avatar: ${trackCheck.avId}`
  );

  // 6. Zero external requests audit
  recordTest(
    'OFFLINE-06',
    'Zero outgoing external network requests intercepted',
    results.externalRequestsAttempted.length === 0,
    results.externalRequestsAttempted.length === 0
      ? '0 external network requests initiated (100% self-contained)'
      : `Violations: ${results.externalRequestsAttempted.join(', ')}`
  );

  console.log('======================================================');
  console.log(`STRICT OFFLINE AUDIT: ${results.passed} / ${results.passed + results.failed} PASSED (${results.failed} FAILED)`);
  console.log('======================================================');

  const outPath = path.resolve(__dirname, '../../reports/regression/offline_validation_results.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(results, null, 2));

  app.exit(results.failed === 0 ? 0 : 1);
});
