# Roadmap

The plan is to keep the browser engine that already works, run it in a desktop shell, and add a native video engine behind it for the cases the browser can't handle.

## Phase 1: Desktop spike (now)

Goal: find out whether the existing engine runs well in Electron on real Windows PCs.

- [x] Engine moved in from the proof of concept, loading as separate scripts
- [x] Electron shell with menus and HEVC platform decoding switched on
- [x] Video support check (Tools menu), including a timed decode of the user's own file
- [x] First Windows PC: AMD Radeon RX 9060 XT, 12 threads, 32 GB (2 Dec 2026). 8K H.265 X5 footage decodes in hardware; full-quality playback is smooth; a 30 s 1080p export took a few seconds. H.264 and H.265 hardware encoding up to 4K; 5.7K and 8K 360 exports blocked by Chromium's encoder limits, not the card
- [ ] More Windows PCs (NVIDIA, Intel, older AMD) and record the results
- [x] `showSaveFilePicker` streaming exports work in Electron
- [ ] Confirm folder opening works in Electron
- [x] Open a full 30-minute, 35 GB 8K X5 recording at full quality
- [ ] Export a multi-part edit with keyframes and a 360 export from 8K source

## Phase 2: A proper desktop app

- [x] Read files through Node by path (the engine's `readBytes` hook), so recents and projects can reopen files without asking again
- [x] Detect a connected camera or memory card (a `DCIM` folder with Insta360 files) and list its recordings
- [x] Recordings list with the camera's own stitched preview picture (trailer record 2: NV12, 1280 × 640 on the X5), date, model, length, parts and size
- [x] Find the other parts and the matching .lrv preview files beside a chosen .insv automatically
- [x] Recent recordings and projects on the start screen and in the File menu
- [x] Save and reopen projects (`.open360` JSON: files with absolute and relative paths, parts, keyframes, lens and stabilization settings, export settings); unsaved-changes warning on close
- [x] Drag and drop files and folders; open `.insv`, `.lrv` and `.open360` files from Explorer (file associations, one running copy)
- [ ] Test on Windows: file dialogs, menus, drag and drop, a camera in USB drive mode, a card reader, file associations from the installer
- [ ] Relink a project's videos when they've moved somewhere the relative path doesn't cover
- [ ] Keep exporting when the window is closed or minimised (export from a hidden window or the main process)
- [ ] Port the checks to Playwright for Electron and run them in GitHub Actions

## Phase 3: FFmpeg engine

First results show export is the priority: hardware decoding already handles 8K on modern GPUs, but Chromium's encoder stops at about 4K wide, so 5.7K and 8K 360 exports need FFmpeg's hardware encoders (AMD AMF, NVIDIA NVENC, Intel Quick Sync).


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
