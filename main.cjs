const { app, BrowserWindow, session } = require('electron');
const path = require('path');
const fs = require('fs');

// Force hardware acceleration and discrete NVIDIA GPU on dual-GPU laptops
app.commandLine.appendSwitch('force_high_performance_gpu');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('ignore-gpu-blocklist');

/**
 * Validates whether a requesting origin or URL belongs to the trusted application.
 * Accepts:
 * - Local file URLs (packaged app bundle or local dist)
 * - Localhost / 127.0.0.1 on Vite dev port (development mode)
 * Rejects:
 * - Any remote, unverified, or third-party web origin
 */
function isTrustedOrigin(urlOrOrigin) {
  if (!urlOrOrigin || typeof urlOrOrigin !== 'string') return false;
  const trimmed = urlOrOrigin.trim();
  if (trimmed === 'file://' || trimmed.startsWith('file:')) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'file:') {
      return true;
    }
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      const host = parsed.hostname;
      if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') {
        return true;
      }
    }
  } catch {
    if (trimmed.startsWith('file:') || trimmed.startsWith('http://localhost') || trimmed.startsWith('http://127.0.0.1')) {
      return true;
    }
  }
  return false;
}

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
      sandbox: true,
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
  // Hardened media permission handler: webcam access granted ONLY to trusted application origins
  if (session && session.defaultSession) {
    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
      const requestUrl = details?.requestingUrl || (webContents ? webContents.getURL() : '');
      if (permission === 'media' && isTrustedOrigin(requestUrl)) {
        return callback(true);
      }
      console.warn(`[Security] Denied '${permission}' permission request from untrusted origin: '${requestUrl}'`);
      callback(false);
    });

    session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
      const origin = requestingOrigin || details?.requestingUrl || (webContents ? webContents.getURL() : '');
      if (permission === 'media' && isTrustedOrigin(origin)) {
        return true;
      }
      return false;
    });

    // Content Security Policy header validation for origin protection
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            "default-src 'self'; script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: mediastream:; connect-src 'self' data: blob: ws: http://localhost:* http://127.0.0.1:*;"
          ]
        }
      });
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
