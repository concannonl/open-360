// Open 360: preload script. Runs before the page with Node switched off.
// For now it only tells the page it is inside the desktop app and which engine
// versions it has; file access through Node comes in phase 2.
'use strict';
const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('open360', {
  desktop: true,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node
  },
  platform: process.platform
});
