const { app, BrowserWindow, session } = require('electron');
const path = require('path');
const fs = require('fs');

// Force hardware acceleration and discrete NVIDIA GPU on dual-GPU laptops
app.commandLine.appendSwitch('force_high_performance_gpu');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('ignore-gpu-blocklist');

function createWindow() {
  const iconPath = path.join(__dirname, 'src-tauri', 'icons', 'icon.ico');
  const hasIcon = fs.existsSync(iconPath);

  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    title: 'Morphee AI',
    icon: hasIcon ? iconPath : undefined,
    autoHideMenuBar: true,
    backgroundColor: '#08090c',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      backgroundThrottling: false
    }
  });

  // Security: Deny creation of unexpected child/popup windows
  win.webContents.setWindowOpenHandler(() => {
    return { action: 'deny' };
  });

  // Security: Prevent navigation away from local application bundle
  win.webContents.on('will-navigate', (event, navigationUrl) => {
    try {
      const parsed = new URL(navigationUrl);
      if (parsed.protocol !== 'file:' && !navigationUrl.startsWith('http://localhost') && !navigationUrl.startsWith('http://127.0.0.1')) {
        event.preventDefault();
      }
    } catch {
      event.preventDefault();
    }
  });

  const distIndexPath = path.join(__dirname, 'dist', 'index.html');

  if (app.isPackaged) {
    win.loadFile(distIndexPath);
  } else {
    // Development or local direct launch:
    // If dev server URL is provided or reachable, use it; otherwise fallback to local dist/index.html
    const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173';
    win.loadURL(devUrl).catch((err) => {
      console.warn(`[Main] Dev server not reachable at ${devUrl} (${err.code}). Loading local dist bundle.`);
      if (fs.existsSync(distIndexPath)) {
        win.loadFile(distIndexPath);
      } else {
        console.error(`[Main] Neither dev server nor ${distIndexPath} was found.`);
      }
    });
  }
}

app.whenReady().then(() => {
  // Explicit media permission handler for webcam access
  if (session && session.defaultSession) {
    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
      if (permission === 'media') {
        return callback(true);
      }
      callback(false);
    });

    session.defaultSession.setPermissionCheckHandler((webContents, permission) => {
      if (permission === 'media') {
        return true;
      }
      return false;
    });
  }

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
