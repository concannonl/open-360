// Open 360: Electron main process.
// The editor itself (engine/) is the browser version, unchanged. This file gives it what a
// desktop app has and a web page doesn't: reading files by path, folder scanning, camera and
// memory card detection, recent recordings, project files and opening files from Explorer.
'use strict';
const { app, BrowserWindow, Menu, shell, dialog, ipcMain, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const lib = require('./library');

const ROOT = path.join(__dirname, '..');
const VIDEO = /\.(insv|lrv|mp4)$/i;
const PROJECT_EXT = 'open360';

// Ask Chromium to use the platform's HEVC (H.265) decoder and encoder. Recent Chromium
// enables these by default; the switches are harmless where that is already the case.
app.commandLine.appendSwitch('enable-features', 'PlatformHEVCDecoderSupport,PlatformHEVCEncoderSupport');
// Some GPUs are on Chromium's blocklist, which turns off hardware video decoding.
// OPEN360_IGNORE_GPU_BLOCKLIST=1 lets you test whether yours works anyway.
if (process.env.OPEN360_IGNORE_GPU_BLOCKLIST === '1') app.commandLine.appendSwitch('ignore-gpu-blocklist');

// One copy of the app: opening another file from Explorer goes to the running one.
const firstInstance = app.requestSingleInstanceLock();
if (!firstInstance) app.quit();

// ---------- which files the page may read ----------
// The page can only read video files the user chose or dropped, those found in a folder or
// on a camera they opened, and those listed in their recents and project files.
const norm = p => process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
const allowed = new Set();
function allow(paths) { for (const p of paths) if (VIDEO.test(p)) allowed.add(norm(p)); return paths; }

// Open file handles, kept for quick repeated reads (the editor reads a few MB at a time)
const handles = new Map();
async function handle(p) {
  const k = norm(p);
  let h = handles.get(k);
  if (!h) {
    h = { fh: fsp.open(p, 'r'), used: 0 };
    handles.set(k, h);
    if (handles.size > 48) {
      const old = [...handles.entries()].sort((a, b) => a[1].used - b[1].used)[0];
      handles.delete(old[0]); old[1].fh.then(f => f.close()).catch(() => {});
    }
  }
  h.used = Date.now();
  try { return await h.fh; } catch (e) { handles.delete(k); throw e; }
}

ipcMain.handle('read', async (e, p, start, len) => {
  if (!allowed.has(norm(p))) throw new Error('Open 360 has not been given this file: ' + p);
  const fh = await handle(p);
  const b = Buffer.allocUnsafe(len);
  const { bytesRead } = await fh.read(b, 0, len, start);
  return bytesRead === len ? b : b.subarray(0, bytesRead);
});

// Sizes and dates of files the page has been given (to make File-like objects)
ipcMain.handle('files', async (e, paths) => {
  const out = [];
  for (const p of paths || []) {
    if (!allowed.has(norm(p))) continue;
    const s = await fsp.stat(p).catch(() => null);
    if (s && s.isFile()) out.push({ path: p, name: path.basename(p), size: s.size, mtime: s.mtimeMs });
  }
  return out;
});

// ---------- saved state: recent recordings and projects ----------
const statePath = () => path.join(app.getPath('userData'), 'state.json');
let state = { recents: [], projects: [] };
function loadState() {
  try { state = Object.assign(state, JSON.parse(fs.readFileSync(statePath(), 'utf8'))); } catch (e) {}
  for (const r of state.recents) allow(r.paths || []);
}
let saveT = null;
function saveState() {
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    fsp.mkdir(path.dirname(statePath()), { recursive: true })
      .then(() => fsp.writeFile(statePath(), JSON.stringify(state, null, 1)))
      .catch(e => console.warn('state', e));
  }, 200);
  buildMenu();
}

// ---------- recordings ----------
const plainRec = r => ({
  id: r.id, key: r.key, dir: r.dir, date: r.date ? r.date.toISOString() : null, title: r.title,
  paths: r.paths, size: r.size, parts: r.parts, hasMain: r.main.length > 0, hasLrv: r.lrv.length > 0
});
async function recordingsIn(dir) {
  const files = allow(await lib.scanFolder(dir));
  return (await lib.group(files)).map(plainRec);
}

const infoCache = new Map();
ipcMain.handle('rec-info', async (e, paths) => {
  const [r] = await lib.group(paths.filter(p => allowed.has(norm(p))));
  if (!r) return null;
  const k = r.paths.join('|') + '|' + r.size;
  if (!infoCache.has(k)) {
    infoCache.set(k, lib.recordingInfo(r).then(info => {
      let thumb = null;
      if (info.thumb) {
        const img = nativeImage.createFromBitmap(info.thumb.bgra, { width: info.thumb.width, height: info.thumb.height });
        thumb = 'data:image/jpeg;base64,' + img.toJPEG(82).toString('base64');
      }
      return { duration: info.duration, model: info.model, thumb };
    }).catch(() => ({ duration: 0, model: '', thumb: null })));
  }
  return infoCache.get(k);
});

ipcMain.handle('pick-files', async e => {
  const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
    title: 'Open Insta360 videos',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Insta360 videos', extensions: ['insv', 'lrv', 'mp4'] }, { name: 'All files', extensions: ['*'] }]
  });
  if (r.canceled || !r.filePaths.length) return null;
  return allow(await lib.withSiblings(r.filePaths));
});

ipcMain.handle('pick-folder', async e => {
  const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
    title: 'Open a folder of Insta360 videos', properties: ['openDirectory']
  });
  if (r.canceled || !r.filePaths.length) return null;
  return { dir: r.filePaths[0], recordings: await recordingsIn(r.filePaths[0]) };
});

// A folder the user dropped on the window, or a camera the app found
ipcMain.handle('scan', async (e, dir) => ({ dir, recordings: await recordingsIn(dir) }));

// Files dropped on the window or opened from Explorer: add the rest of each recording
ipcMain.handle('expand', async (e, paths) => {
  const files = [], dirs = [];
  for (const p of paths) {
    const s = await fsp.stat(p).catch(() => null);
    if (!s) continue;
    if (s.isDirectory()) dirs.push(p); else if (VIDEO.test(p)) files.push(p);
  }
  return { files: allow(await lib.withSiblings(files)), dirs };
});

let camCache = { t: 0, v: [] };
ipcMain.handle('cameras', async () => {
  if (Date.now() - camCache.t > 2500) camCache = { t: Date.now(), v: await lib.cameraRoots().catch(() => []) };
  return camCache.v;
});

ipcMain.handle('recents', async () => {
  const out = [];
  for (const r of state.recents) {
    const ok = await Promise.all(r.paths.map(p => fsp.access(p).then(() => true, () => false)));
    out.push(Object.assign({}, r, { missing: ok.some(x => !x), available: r.paths.filter((p, i) => ok[i]) }));
  }
  return out;
});
ipcMain.handle('recent-add', (e, r) => {
  if (!r || !Array.isArray(r.paths) || !r.paths.length) return;
  const id = norm(r.paths[0]);
  state.recents = [{ id, key: r.key, title: r.title, paths: r.paths, openedAt: Date.now() }].concat(state.recents.filter(x => x.id !== id)).slice(0, 12);
  allow(r.paths);
  saveState();
});
ipcMain.handle('recent-remove', (e, id) => { state.recents = state.recents.filter(x => x.id !== id); saveState(); });

// ---------- projects ----------
function rememberProject(p) {
  state.projects = [p].concat(state.projects.filter(x => norm(x) !== norm(p))).slice(0, 10);
  saveState();
  app.addRecentDocument(p);
}
ipcMain.handle('project-save', async (e, json, current, saveAs, suggested) => {
  let file = current;
  if (!file || saveAs) {
    const r = await dialog.showSaveDialog(BrowserWindow.fromWebContents(e.sender), {
      title: 'Save project',
      defaultPath: current || path.join(app.getPath('videos'), (suggested || 'My 360 video') + '.' + PROJECT_EXT),
      filters: [{ name: 'Open 360 project', extensions: [PROJECT_EXT] }]
    });
    if (r.canceled || !r.filePath) return null;
    file = r.filePath;
  }
  // Store each video's path relative to the project as well, so a project and its videos
  // can be moved together (to another drive, say)
  const data = JSON.parse(json);
  for (const c of data.clips || []) for (const f of c.files || []) {
    if (f.path) { const rel = path.relative(path.dirname(file), f.path); f.rel = path.isAbsolute(rel) ? null : rel; }
  }
  const tmp = file + '.saving';
  await fsp.writeFile(tmp, JSON.stringify(data, null, 1));
  await fsp.rename(tmp, file);
  rememberProject(file);
  return file;
});

async function readProject(file) {
  const data = JSON.parse(await fsp.readFile(file, 'utf8'));
  if (!data || data.app !== 'Open 360' || !Array.isArray(data.clips)) throw new Error("This isn't an Open 360 project file.");
  const missing = [];
  for (const c of data.clips) {
    const found = [];
    for (const f of c.files || []) {
      const tries = [f.path, f.rel && path.resolve(path.dirname(file), f.rel)].filter(Boolean);
      let hit = null;
      for (const t of tries) if (await fsp.access(t).then(() => true, () => false)) { hit = t; break; }
      if (hit) found.push(hit); else missing.push(f.path || f.rel);
    }
    c.paths = allow(found);
  }
  rememberProject(file);
  return { path: file, project: data, missing };
}
ipcMain.handle('project-open', async (e, file) => {
  if (!file) {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
      title: 'Open project', properties: ['openFile'], filters: [{ name: 'Open 360 project', extensions: [PROJECT_EXT] }]
    });
    if (r.canceled || !r.filePaths.length) return null;
    file = r.filePaths[0];
  }
  return readProject(file);
});
ipcMain.handle('project-new-window', (e, file) => { newWindow({ project: file }); });
ipcMain.handle('projects', () => state.projects);

// ---------- windows ----------
function newWindow(open = {}) {
  const win = new BrowserWindow({
    width: 1500, height: 1000, backgroundColor: '#f6f6f8', title: 'Open 360',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  win.loadFile(path.join(ROOT, 'engine', 'index.html'));
  win.webContents.once('did-finish-load', () => {
    if (open.project) win.webContents.send('open-project', open.project);
    if (open.videos && open.videos.length) win.webContents.send('open-paths', open.videos);
  });
  // Links to websites open in the user's browser, not inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  // The page asks before closing when there are unsaved changes (beforeunload)
  win.webContents.on('will-prevent-unload', ev => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question', buttons: ['Close without saving', 'Cancel'], defaultId: 1, cancelId: 1,
      title: 'Unsaved changes', message: 'Your edit has changes that aren’t saved in a project.',
      detail: 'To keep your parts, keyframes and settings, choose Cancel, then File → Save project.'
    });
    if (choice === 0) ev.preventDefault();
  });
  return win;
}

function utilWindow(target) {
  const win = new BrowserWindow({
    width: 1100, height: 900, title: 'Open 360',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  if (/^[a-z]+:\/\//.test(target)) win.loadURL(target); else win.loadFile(path.join(ROOT, target));
}

// Paths from the command line (a double-click on an .insv or .open360 file in Explorer)
function argPaths(argv) {
  return argv.slice(1).filter(a => {
    if (!a || a.startsWith('-') || a === '.') return false;
    if (path.resolve(a) === path.resolve(ROOT)) return false;
    try {
      const s = fs.statSync(a);
      return s.isDirectory() || VIDEO.test(a) || a.toLowerCase().endsWith('.' + PROJECT_EXT);
    } catch (e) { return false; }
  });
}
function openArgs(argv) {
  const ps = argPaths(argv);
  if (!ps.length) return false;
  const project = ps.find(p => p.toLowerCase().endsWith('.' + PROJECT_EXT));
  const videos = ps.filter(p => !p.toLowerCase().endsWith('.' + PROJECT_EXT));
  if (project) newWindow({ project });
  if (videos.length) newWindow({ videos });
  return true;
}

app.on('second-instance', (e, argv) => {
  if (!openArgs(argv)) {
    const w = BrowserWindow.getAllWindows()[0];
    if (w) { if (w.isMinimized()) w.restore(); w.focus(); } else newWindow();
  }
});

// ---------- menu ----------
const send = (action, arg) => {
  const w = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
  if (w) w.webContents.send('menu', action, arg); else newWindow();
};
function buildMenu() {
  const recentRecs = state.recents.slice(0, 8).map(r => ({ label: r.title || path.basename(r.paths[0]), click: () => send('open-recent', r.id) }));
  const recentProjects = state.projects.slice(0, 8).map(p => ({ label: path.basename(p), click: () => send('open-project-path', p) }));
  const template = [
    {
      label: 'File',
      submenu: [
        { label: 'Open videos…', accelerator: 'CmdOrCtrl+O', click: () => send('open-files') },
        { label: 'Open a folder or memory card…', accelerator: 'CmdOrCtrl+Shift+O', click: () => send('open-folder') },
        { label: 'Recent recordings', submenu: recentRecs.length ? recentRecs : [{ label: 'None yet', enabled: false }] },
        { type: 'separator' },
        { label: 'Open project…', accelerator: 'CmdOrCtrl+Alt+O', click: () => send('open-project') },
        { label: 'Recent projects', submenu: recentProjects.length ? recentProjects : [{ label: 'None yet', enabled: false }] },
        { label: 'Save project', accelerator: 'CmdOrCtrl+S', click: () => send('save-project') },
        { label: 'Save project as…', accelerator: 'CmdOrCtrl+Shift+S', click: () => send('save-project-as') },
        { type: 'separator' },
        { label: 'New window', accelerator: 'CmdOrCtrl+N', click: () => newWindow() },
        { role: 'close' },
        { role: 'quit' }
      ]
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' }, { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
        { type: 'separator' }, { role: 'togglefullscreen' }
      ]
    },
    {
      label: 'Tools',
      submenu: [
        { label: 'Check video support on this PC', click: () => utilWindow('tools/codec-check.html') },
        { label: 'GPU information', click: () => utilWindow('chrome://gpu') }
      ]
    },
    {
      label: 'Help',
      submenu: [
        { label: 'Open 360 on GitHub', click: () => shell.openExternal('https://github.com/concannonl/open-360') },
        { label: 'Report a problem', click: () => shell.openExternal('https://github.com/concannonl/open-360/issues') },
        { type: 'separator' },
        { label: `Open 360 ${app.getVersion()} · Electron ${process.versions.electron}`, enabled: false }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

if (firstInstance) {
  app.whenReady().then(() => {
    loadState();
    buildMenu();
    if (process.argv.includes('--codec-check')) { utilWindow('tools/codec-check.html'); return; }
    if (!openArgs(process.argv)) newWindow();
    app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) newWindow(); });
  });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
}
