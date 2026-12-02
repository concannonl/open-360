// Open 360: Electron main process.
// Phase 1 keeps the browser engine (engine/) unchanged and runs it in Electron's own
// Chromium, so every user gets the same WebCodecs and WebGL2 behaviour.
'use strict';
const { app, BrowserWindow, Menu, shell } = require('electron');
const path = require('path');

const ROOT = path.join(__dirname, '..');

// Ask Chromium to use the platform's HEVC (H.265) decoder and encoder. Recent Chromium
// enables these by default; the switches are harmless where that is already the case.
app.commandLine.appendSwitch('enable-features', 'PlatformHEVCDecoderSupport,PlatformHEVCEncoderSupport');
// Some GPUs are on Chromium's blocklist, which turns off hardware video decoding.
// OPEN360_IGNORE_GPU_BLOCKLIST=1 lets you test whether yours works anyway.
if (process.env.OPEN360_IGNORE_GPU_BLOCKLIST === '1') app.commandLine.appendSwitch('ignore-gpu-blocklist');

let mainWin = null;

function newWindow(file, opts = {}) {
  const win = new BrowserWindow({
    width: opts.width || 1500,
    height: opts.height || 1000,
    backgroundColor: '#ffffff',
    title: 'Open 360',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  if (/^[a-z]+:\/\//.test(file)) win.loadURL(file); else win.loadFile(path.join(ROOT, file));
  // Links to websites open in the user's browser, not inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  return win;
}

function openCodecCheck() {
  newWindow('tools/codec-check.html', { width: 1100, height: 900 });
}

function buildMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        { label: 'New window', accelerator: 'CmdOrCtrl+N', click: () => newWindow('engine/index.html') },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    {
      label: 'Tools',
      submenu: [
        { label: 'Check video support on this PC', click: openCodecCheck },
        { label: 'GPU information', click: () => newWindow('chrome://gpu', { width: 1100, height: 900 }) }
      ]
    },
    {
      label: 'Help',
      submenu: [
        { label: 'Open 360 on GitHub', click: () => shell.openExternal('https://github.com/concannonl/open-360') },
        { label: 'Report a problem', click: () => shell.openExternal('https://github.com/concannonl/open-360/issues') },
        { type: 'separator' },
        { label: `Electron ${process.versions.electron}, Chromium ${process.versions.chrome}`, enabled: false }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(() => {
  buildMenu();
  mainWin = newWindow(process.argv.includes('--codec-check') ? 'tools/codec-check.html' : 'engine/index.html');
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) mainWin = newWindow('engine/index.html'); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
