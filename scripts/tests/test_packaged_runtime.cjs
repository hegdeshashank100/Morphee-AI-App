const { app, BrowserWindow } = require('electron');
const path = require('path');

app.commandLine.appendSwitch('force_high_performance_gpu');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');

app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false
    }
  });

  const distHtml = path.join(__dirname, '../../dist', 'index.html');
  console.log(`[Packaged Runtime Test] Loading ${distHtml}...`);

  win.webContents.on('console-message', (event, level, message) => {
    console.log(`[Dist Console] ${message}`);
  });

  win.loadFile(distHtml);

  const checkTimer = setInterval(async () => {
    try {
      const state = await win.webContents.executeJavaScript(`
        (() => {
          const wm = window.__morpheeWorkerManager;
          const tracker = window.__morpheeTracker;
          const status = document.getElementById('statusLine')?.textContent || '';
          return {
            workerStatus: wm ? wm.status : 'NO_WM',
            workerDelegate: wm ? wm.activeDelegate : null,
            statusLine: status,
            documentReady: document.readyState
          };
        })()
      `);

      if (state && state.documentReady === 'complete') {
        console.log('[Packaged Runtime Test] State:', JSON.stringify(state));
        clearInterval(checkTimer);
        console.log('[Packaged Runtime Test] SUCCESS! Dist index.html loaded and parsed cleanly.');
        app.exit(0);
      }
    } catch (err) {
      // still loading
    }
  }, 1000);

  setTimeout(() => {
    console.error('[Packaged Runtime Test] Timed out after 30 seconds.');
    app.exit(1);
  }, 30000);
});
