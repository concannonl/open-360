# Open 360

A free, open-source Windows desktop editor for Insta360 360° videos.

Open your camera's `.insv` and `.lrv` files and the editor stitches the two lenses, keeps the horizon level using the camera's own motion sensor, lets you cut and reorder parts at different speeds, steer the view with keyframes (including tiny planets and crystal balls), and exports a normal, vertical, square or full 360 video. Everything happens on your own computer.

> **Status: early preview.** This is the browser proof of concept running inside a desktop window. It has been built and checked with the Insta360 X5. See the [roadmap](docs/roadmap.md) for what comes next.

## Try it

You need [Node.js](https://nodejs.org/) 20 or newer and Git.

```
git clone https://github.com/concannonl/open-360.git
cd open-360
npm install
npm start
```

To see what your PC can decode and encode, choose **Tools → Check video support on this PC**, or run `npm run codec-check`. If you open an issue about a file that won't load, please paste that page's **Copy results** output into it.

If your graphics chip is on Chromium's blocklist, hardware video decoding is switched off. To test whether it works anyway:

```
set OPEN360_IGNORE_GPU_BLOCKLIST=1
npm start
```

### Build an installer

```
npm run dist
```

This writes a Windows installer to `release/`. It isn't code-signed yet, so Windows SmartScreen will warn when it runs.

### Run it in a browser instead

`npm run build:web` makes `dist/open-360.html`, a single file you can open in Chrome or Edge.

## What it does

- **Finds your recordings:** plug in the camera (USB drive mode) or put its memory card in a reader and Open 360 offers to show what's on it, with the camera's own preview picture, date, model and length for each recording. Recent recordings are listed on the start screen too.
- **Saves projects:** File → Save project (Ctrl+S) keeps your parts, keyframes and settings in an `.open360` file. Reopen it later, or double-click it in Explorer.
- **Opens camera files directly:** a folder, a memory card or single files, or drag them onto the window. Pick any one file of a recording and the rest is found for you: the other parts (`_002`, `_003`…), which are joined into one timeline, and the `.lrv` preview files, used for smooth playback while the full-quality `.insv` files are used for export.
- **Stitches the two lenses** using the calibration stored in each file, and evens out colour differences at the seam.
- **Stabilizes and levels the horizon** from the gyro and accelerometer data in the file (Smooth, Lock direction or Off).
- **Cuts and reorders parts** with slow motion and timelapse speeds (¼× to 32×). Normal-speed parts keep their sound.
- **Steers the camera with keyframes:** look direction, zoom, tiny planet and crystal ball, with several easing styles.
- **Exports** 16:9, 9:16, 1:1, 4:5 and full 360 (up to 8K, with 360 metadata for YouTube), in H.264 or H.265.

## How it works

| Folder | What's in it |
|---|---|
| `engine/` | The editor itself: plain JavaScript using WebCodecs (video decoding and encoding) and WebGL 2 (stitching and projection). No dependencies. `desktop.js` adds the desktop features and does nothing in a browser. |
| `app/` | The Electron shell: window, menus, file access, recordings and camera detection (`library.js`), recents and projects. |
| `tools/` | The video support check. |
| `docs/` | [How Insta360 files are laid out and how the stitching and stabilization work](docs/poc-notes.md), and the [roadmap](docs/roadmap.md). |
| `tests/` | `npm test` checks `app/library.js`; `tests/desktop/` checks the desktop layer in Chrome; `tests/poc/` holds the proof of concept's original checks. |

The Insta360 file format isn't documented. Everything here was worked out from real camera files: the lens calibration string, the motion sensor records and the trailer layout are described in [docs/poc-notes.md](docs/poc-notes.md). Open 360 doesn't use or include Insta360's SDK.

## Cameras

| Camera | Status |
|---|---|
| Insta360 X5 | Built and checked with this camera |
| Other X-series (X3, X4, ONE X2…) | Should open; stabilization not yet checked. Sample files are very welcome |

8K files from the X4 and X5 use H.265. Opening them at full quality needs a graphics chip that can decode H.265; on other PCs you can edit from the `.lrv` previews. A built-in FFmpeg decoder for this case is planned.

## Contributing

Bug reports, sample clips from other cameras and pull requests are all welcome. Please open an issue before starting anything large so we can agree on the approach.

## Licence

[MIT](LICENSE). Insta360 is a trademark of Arashi Vision Inc. This project isn't affiliated with or endorsed by Insta360.
