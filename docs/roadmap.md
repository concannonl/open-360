# Roadmap

The plan is to keep the browser engine that already works, run it in a desktop shell, and add a native video engine behind it for the cases the browser can't handle.

## Phase 1: Desktop spike (now)

Goal: find out whether the existing engine runs well in Electron on real Windows PCs.

- [x] Engine moved in from the proof of concept, loading as separate scripts
- [x] Electron shell with menus and HEVC platform decoding switched on
- [x] Video support check (Tools menu), including a timed decode of the user's own file
- [ ] Run on a few Windows PCs (NVIDIA, AMD, Intel) and record the results
- [ ] Confirm `showSaveFilePicker` streaming exports and folder opening work in Electron
- [ ] Open, edit and export a full 8K X5 recording end to end

## Phase 2: A proper desktop app

- Open files and folders through Node instead of the browser's file pickers; remember recent recordings
- Detect a connected camera or memory card (DCIM folder) and list its recordings
- Save and reopen projects (the parts, keyframes and settings as a `.open360` JSON file)
- Write exports straight to disk from the main process; keep exporting when the window is closed or minimised
- Open `.insv` files from Explorer (file associations)
- Port the proof of concept's checks to Playwright for Electron and run them in GitHub Actions

## Phase 3: FFmpeg engine

- Bundle an LGPL build of FFmpeg (keeps the project MIT-compatible: no x264 or x265 inside)
- Decode with FFmpeg when WebCodecs can't (H.265 on PCs without hardware support, unusual formats)
- Hardware encoders with full control: NVIDIA NVENC, Intel Quick Sync, AMD AMF
- More export formats: ProRes and high-bitrate masters for further editing
- Start with FFmpeg as a separate process passing raw frames; move to a native module only if that is too slow

## Phase 4: More cameras and better results

- Read motion data from other X-series cameras (older models use a different record layout; Gyroflow's `telemetry-parser` documents many of them, check its licence before reusing code)
- Rolling-shutter correction, horizon-only levelling
- Seams that adapt to close objects (optical flow)
- Shared engine package used by both this app and the JFDI website version

## Phase 5: Releases

- GitHub Releases with auto-update (electron-updater)
- Code signing so Windows doesn't show SmartScreen warnings (look at SignPath's free signing for open-source projects)
- Publish to winget
- macOS and Linux builds (Electron makes this mostly a packaging job)
