# Desktop layer check

`test_desktop.py` runs the editor page in Chrome with `bridge.js` and `server.js` standing in for Electron's preload and main process, so the desktop features can be checked without Electron: the camera banner, the recordings list with thumbnails, recents, opening with Ctrl+O, project save and reopen (parts, keyframes, stabilization, straightening and export settings), the unsaved-changes check, and opening a second project in a new window.

It needs Python with Playwright, Chrome, and a test camera folder whose videos this Chrome can decode (H.264), for example an X5 clip re-encoded to H.264 with its Insta360 trailer copied onto the end:

```
OPEN360_CAM/DCIM/Camera01/VID_20261101_080446_00_001.insv
OPEN360_CAM/DCIM/Camera01/VID_20261102_101500_00_001.insv
```

```
OPEN360_CAM=/path/to/cam CHROME=/path/to/chrome python tests/desktop/test_desktop.py
```

What it can't check: Electron's own parts (file dialogs, menus, IPC, file associations). Those need a run of the real app.
