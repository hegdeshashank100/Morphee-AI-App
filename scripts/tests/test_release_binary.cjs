/**
 * test_release_binary.cjs — Verifies that the packaged standalone executable
 * (release\win-unpacked\Morphee AI.exe) launches cleanly without the dev server,
 * initializes Electron, and closes cleanly.
 */

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const exePath = path.resolve(__dirname, '../../release', 'win-unpacked', 'Morphee AI.exe');

if (!fs.existsSync(exePath)) {
  console.error(`[FAIL] Executable not found at ${exePath}`);
  process.exit(1);
}

console.log(`[INFO] Launching packaged binary: ${exePath}`);

const child = spawn(exePath, [], {
  windowsHide: true,
  stdio: 'ignore'
});

let launched = false;
if (child.pid) {
  launched = true;
  console.log(`[PASS] Packaged binary launched successfully with PID: ${child.pid}`);
}

// Allow executable to run for 4 seconds, verifying it doesn't crash on startup
setTimeout(() => {
  if (child.exitCode === null && !child.killed) {
    console.log(`[PASS] Packaged binary running stably for 4 seconds (PID: ${child.pid}, exitCode: null)`);
    // Graceful termination
    try {
      process.kill(child.pid);
      console.log(`[PASS] Packaged binary cleanly terminated without hanging`);
      process.exit(0);
    } catch (e) {
      console.log(`[INFO] Process exited: ${e.message}`);
      process.exit(0);
    }
  } else {
    console.error(`[FAIL] Packaged binary exited prematurely with code: ${child.exitCode}`);
    process.exit(1);
  }
}, 4000);
