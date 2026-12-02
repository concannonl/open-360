// Open 360: preload script. Runs before the page with Node switched off and gives the page a
// small, fixed set of desktop abilities (window.open360). File reads only work for files the
// main process has been given (see allow() in main.js).
'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const EVENTS = ['menu', 'open-paths', 'open-project'];

contextBridge.exposeInMainWorld('open360', {
  desktop: true,
  versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node },
  platform: process.platform,

  read: (path, start, len) => ipcRenderer.invoke('read', path, start, len),
  files: paths => ipcRenderer.invoke('files', paths),
  pickFiles: () => ipcRenderer.invoke('pick-files'),
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  scan: dir => ipcRenderer.invoke('scan', dir),
  expand: paths => ipcRenderer.invoke('expand', paths),
  recInfo: paths => ipcRenderer.invoke('rec-info', paths),
  cameras: () => ipcRenderer.invoke('cameras'),
  recents: () => ipcRenderer.invoke('recents'),
  addRecent: r => ipcRenderer.invoke('recent-add', r),
  removeRecent: id => ipcRenderer.invoke('recent-remove', id),
  projects: () => ipcRenderer.invoke('projects'),
  saveProject: (json, current, saveAs, suggested) => ipcRenderer.invoke('project-save', json, current, saveAs, suggested),
  openProject: path => ipcRenderer.invoke('project-open', path),
  openProjectInNewWindow: path => ipcRenderer.invoke('project-new-window', path),
  // The path of a file dropped on the window
  pathForFile: file => { try { return webUtils.getPathForFile(file) || null; } catch (e) { return null; } },

  on: (event, cb) => {
    if (!EVENTS.includes(event)) throw new Error('Unknown event ' + event);
    ipcRenderer.on(event, (e, ...args) => cb(...args));
  }
});
