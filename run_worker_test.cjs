const { app, BrowserWindow } = require('electron');

app.commandLine.appendSwitch('force_high_performance_gpu');

app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 900,
    height: 700,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  const targetUrl = 'http://localhost:5173/test_worker_verification.html';
  console.log(`[Worker Test Runner] Loading ${targetUrl}...`);
  win.loadURL(targetUrl);

  const checkInterval = setInterval(async () => {
    try {
      const state = await win.webContents.executeJavaScript(`window.__TEST_COMPLETE`);
      if (state) {
        clearInterval(checkInterval);
        const logs = await win.webContents.executeJavaScript(`document.getElementById('log').innerText`);
        console.log('--- TEST LOGS ---');
        console.log(logs);
        if (state.pass) {
          console.log('[Worker Test Runner] PASSED! Worker verification complete.');
          app.exit(0);
        } else {
          console.error('[Worker Test Runner] FAILED:', state.error);
          app.exit(1);
        }
      }
    } catch (err) {
      // Still running
    }
  }, 500);

  setTimeout(() => {
    console.error('[Worker Test Runner] Timed out after 45 seconds.');
    app.exit(1);
  }, 45000);
});
