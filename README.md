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

- **Opens camera files directly:** a folder, a memory card or single files. Long recordings split into `_001`, `_002`… are joined into one timeline. `.lrv` preview files are used for smooth playback, and the full-quality `.insv` files for export.
- **Stitches the two lenses** using the calibration stored in each file, and evens out colour differences at the seam.
- **Stabilizes and levels the horizon** from the gyro and accelerometer data in the file (Smooth, Lock direction or Off).
- **Cuts and reorders parts** with slow motion and timelapse speeds (¼× to 32×). Normal-speed parts keep their sound.
- **Steers the camera with keyframes:** look direction, zoom, tiny planet and crystal ball, with several easing styles.
- **Exports** 16:9, 9:16, 1:1, 4:5 and full 360 (up to 8K, with 360 metadata for YouTube), in H.264 or H.265.

## How it works

| Folder | What's in it |
|---|---|
| `engine/` | The editor itself: plain JavaScript using WebCodecs (video decoding and encoding) and WebGL 2 (stitching and projection). No dependencies. |
| `app/` | The Electron shell: window, menus, Chromium settings. |
| `tools/` | The video support check. |
| `docs/` | [How Insta360 files are laid out and how the stitching and stabilization work](docs/poc-notes.md), and the [roadmap](docs/roadmap.md). |
| `tests/poc/` | The proof of concept's original browser checks, kept for reference. |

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
