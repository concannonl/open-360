> These notes were written while building the browser proof of concept (JFDI 360, November 2026), before it became Open 360. File names like `src/` and `build.py` refer to that version: the same code now lives in `engine/`.

# 360 video editor: proof of concept notes (30 Nov 2026, updated after step 1, stabilization, parts and speeds, seams, export options, and keyframe extras with planet and crystal ball views)

Standalone page: dist/jfdi-360-poc.html (built by build.py from src/). Not part of the JFDI site build yet. When it moves into the site, split the inline script into separate files (the site's CSP bans inline scripts), add a tool folder, .htaccess, help page, hub entry, nav and web tests, as section 6 of the handbook lists.

## What Insta360 X5 files look like (from the owner's camera)

- INSV: an ordinary MP4 (ftyp, wide, mdat, moov) followed by Insta360's trailer, which begins with an `inst` box header and ends with a 78-byte footer: the trailer length (uint32 little-endian) at footer offset 38, a version at 42, and the 32-character magic `8db42d694ccc418790edff439fe026bf` at the end.
- 8K X5 INSV: two HEVC video tracks (hvc1, Main, 3840 × 3840, 29.97 fps), one per lens, plus AAC stereo. Codec string from hvcC: hvc1.1.6.L183.80. Long recordings are split into parts of about 30 minutes (_001, _002, _003; 35 GB each).
- LRV (proxy): one H.264 track, 1664 × 832, both lenses side by side, plus AAC. Same trailer and calibration.
- moov is mostly udta (a 1.2 MB thumbnail and ~2 MB of free space); the sample tables are small, so even 35 GB files open in about a second.
- Keyframe every 30 frames, no B-frame reordering in practice (ctts present but zero).

## Lens calibration

The trailer holds an ASCII "offset" string, for example:
`2_2655.473_2686.460_2692.110_0.304_-0.184_89.205_2643.123_8058.610_2691.140_0.036_-0.244_89.768_10752_5376_11378`
= lens count, then per lens radius, cx, cy, yaw, pitch, roll (degrees), then the sensor layout width and height (both lenses side by side, 10752 × 5376). Strings starting `2_2.000000_…` are a newer model (a unified/omnidirectional model with xi = 2 and distortion terms); our reading of it gave worse seams, so it isn't used.

Model that works: equidistant fisheye, image radius = r × θ / (lensFov / 2), with lensFov = 195.5° (fitted by minimizing the seam difference on two LRV frames; 195–196 is the minimum). Rotation per lens: M = Rz(−roll)·Rx(pitch)·Ry(yaw) · F · G, where F = diag(1, −1, −1) for the back lens and G = Rz(round(roll₀/90)·90). Blend linearly between 87° and lensFov/2 − 1°. With two tracks, each track is half the sensor layout (lens 1's cx minus W/2).

## Architecture (src/)

- demux.js: reads top-level boxes and moov with File.slice (64-bit sizes and co64 tested with a sparse 5 GB file), builds per-sample offset, size, dts, cts, key tables, codec strings for avc1/hvc1/hev1/vp09, and reads the trailer calibration.
- demux.js `concat(parts)`: joins the same track from consecutive files into one timeline (per-sample file index; decoder set up again at a part boundary if the codec description changes).
- reader.js: WebCodecs VideoDecoder per lens track, starting at the keyframe before the wanted time, frames before it dropped; FrameReader pairs frames across tracks.
- render.js: WebGL2 shader for Look around (perspective), Flat 360 (equirectangular), Tiny planet (stereographic) and Both lenses (raw).
- mux.js: MP4 writer for one H.264 track plus copied AAC (stsd box copied as is), with Spherical Video V2 boxes (st3d, sv3d/proj/equi) for 360 exports. ffprobe reads them as equirectangular.
- audio.js: plays AAC with WebCodecs AudioDecoder and Web Audio; while playing, its clock drives the video (late frames are skipped, up to 4 in a row).
- app.js: recording grouping, UI, seeking, playback, start/end, keyframed view (smoothstep, shortest turn), Straighten, lens angle, export presets (1920 × 1080, 1080 × 1920, 1080 × 1080, 3840 × 1920 and 1920 × 960 360).

## Opening recordings (step 1)

- Files are grouped by recording from Insta360 names: `<prefix>_YYYYMMDD_HHMMSS_<lens>_<part>.<ext>`. .insv = full quality, .lrv = preview. Lens codes split X3-style one-file-per-lens recordings; parts are joined in order. Files with other names go into one "Other files" group, one lens per file.
- "Choose a folder" (webkitdirectory) or several files with more than one recording shows a picker.
- When both are present: preview from the LRV ("Fast", default), switchable to "Full quality"; exports always from the INSV. If the browser can't decode the INSV (H.265), exports fall back to the LRV with a note.
- Exports: in Chrome/Edge, `showSaveFilePicker` first, then the MP4 is written straight to that file (positioned writes, mdat size patched at the end, `abort()` on cancel or error). Elsewhere it's built in memory and downloaded.

## Motion data and stabilization

- Trailer index: just before the 78-byte footer sits record id 0 whose 6-byte header (id u16, length u32, little-endian) starts the footer; its data is a table of 10-byte entries: id u16, size u32, offset u32 (from the start of the trailer). Records seen on the X5: 2 (thumbnail), 3 (motion sensor), 4 and 12 (per-frame exposure with timestamps, one per lens), 9, 10, 11, 22 (8 MB, unknown), 27, 28, 29, 257 (camera info, protobuf).
- Record 257 (protobuf, top level): 1 serial, 2 model ("Insta360 X5"), 3 firmware, 5 and 17 offset strings, 24 first video frame time in sensor microseconds, 65 {1: accelerometer range 32 g, 2: gyro range 2000 °/s}, 98 {1 first frame time, 2 last, 5 frame count}.
- Record 3 on the X5: 20-byte entries at 1 kHz: u64 time (µs), then accelerometer x, y, z and gyro x, y, z as uint16 offset by 32768 (value − 32768) × range / 32768. Starts about 0.8 s before the first frame. The sensor clock carries on across the parts of a recording.
- Axes (fitted by least squares against rotation measured from tracked features in the pan and tilt clip, scale came out 1.0): camera x (right) = sensor z, camera y (down) = sensor x, camera z (forward, lens 0) = sensor y. Best time offset: 0 (searched ±60 ms).
- motion.js: Mahony filter (kp 0.5, gravity correction only when |a| is 0.85–1.15 g), started level from the first 0.2 s, one orientation per video frame; later parts continue from the previous part. JS and the Python prototype agree within 0.03°.
- Rendering: pre-rotation = Rᵀ(frame) · Ry(heading), heading = Gaussian-smoothed (Smooth, 0.2–4 s, default 1 s) or 0 (Lock direction). Applied to preview, flat and 360 exports; Straighten adds on top.
- Results on pan and tilt (360 exports, features tracked in the output): shake (frame-to-frame change in rotation) 0.31–0.44 °/frame off vs 0.05 Smooth; roll movement 1.27 → 0.10 °/frame. Lock direction keeps the end of the garden centered with the horizon level while walking; per-frame numbers there are dominated by the walk and the holder's hand, which move with the camera.
- Not done: other cameras (older Insta360 models use 56-byte records with doubles and maybe other axes; the page says it can't read them), rolling-shutter correction, horizon-only mode, motion blur.

## Parts, speeds and several recordings

- Each opened recording is a clip (`st.clips`) with its own keyframes, start/end, position, view, preview choice and motion data; `switchClip` saves and restores them. Stabilize mode, Straighten and lens angle are shared.
- The edit is `st.segs` = [{clip, a, b, speed}], speeds 0.25× to 32×. With no parts, Export saves the whole current recording.
- Interface (reworked 30 Nov after feedback that the first version was confusing): a "Your video" storyboard under the player with one card per part (picture, number, length, speed badge, recording name when several are open) and an "Add a part" card (5 s from the playhead, inserted after the selected part). Clicking a card selects it and jumps there; the selected part shows orange drag handles on the timeline (other parts of the same recording are green bars) and an editor below the cards: Start here / End here, length, speed chips (¼× slow … 32× fast), Move earlier / Move later, Delete part. Cards can be dragged to reorder. Keys: I = start here (or add a part), O = end here, Delete removes the selected part. The old Set start / Set end / Whole video buttons are gone.
- Card pictures are rendered one at a time in the background (Renderer on a 292 × 164 OffscreenCanvas, from the preview file, with the clip's view and stabilization) and redone when a part's start or the Stabilize mode changes.
- `runEdit(segs, {r, F, pick, frame, stop})` walks output frames at the first part's frame rate: for output frame k of a part, the source time is a + k·speed/F, and the latest decoded frame at or before it is shown (timelapse skips frames but still decodes them all; slow motion repeats frames, with no in-between frames made up). Used by both export and "Play your video" (preview files, no sound, late frames skipped).
- Sound: AAC packets copied for 1× parts; faster or slower parts get silent AAC-LC frames (stereo 21 10 04 60 8C 1C, mono 01 18 20 07, taken from ffmpeg's encoder). After each part the sound is topped up or stopped so it stays level with the video. If the parts' sound tracks differ (different stsd), the export has no sound and says so.
- test8.py (28 checks, rewritten for the storyboard: empty state, Add a part, dragging the end handle, Start here, card pictures, drag-to-reorder, Move earlier/later, Delete part; then the same edit and export checks as before): three parts at 1×, 4× and 0.5×, reordering, speed change, a second recording with its own keyframes and Lock direction, Play your video, a 4-part export with the exact frame count, and a one-recording export whose 1× part has sound and whose other parts are silent (RMS 318 vs 0).

## Seams

- Renderer mode 4 unrolls the overlap ring around lens 0's axis (x = angle around it, y = 87° to the lens edge) and outputs one lens's color, with alpha marking where both lenses see it; `band()` renders it into a small framebuffer and reads it back.
- Color matching (`measureGains`, on by default, "Match the two lenses' colors"): the ring is rendered 4× finer and averaged to 96 × 12; per section (12 around the ring) the median log color ratio between the lenses per channel; a section's trust drops with how much that ratio wanders inside it (median distance 0.08–0.16), so a hand or selfie stick near the seam doesn't count; overall ratio = median of trusted sections (needs 3); gains split the difference (lens A × e^(−r/2), lens B × e^(r/2)), limited to ±25%, softened between neighbors. In the shader each lens's gain eases from the overall value (lens middle) to the section value (55°–88° from its axis). Measured once per new picture, eased over time (30% per frame) while playing, reset after a jump of over 1 s.
- Automatic lens angle (`fitLens`, per recording, "Set the lens angle automatically"): 5 moments (12–88% of the recording) from the preview file, each lens scaled to at most 1600 px; `seamError` = median over sections of the mean brightness difference in the overlap (capped at 150 per pixel, after evening out overall brightness); search 191–199.5° in 0.5° steps, then ±0.4° in 0.1° steps, with a 2% per degree preference for 195.5°. Moving the slider switches that recording to "set by hand"; ticking the box goes back to the measured angle.
- Results (test9.py, 25 checks): Westminster LRV fitted 196.3° (median seam difference 5.99 → 5.21); pan and tilt stays at 195.5° (fingers at the seam; without the preference and median it was pulled to 184.7–198.2°); one lens of Westminster tinted on purpose (red +14%, green +6%, blue −10%): per-section color difference 14.6–14.8 → 1.4–1.5 levels of 255; real X5 footage was already within 2–4 levels and stays there (changes of about 1 level either way, not visible). Card pictures and exports use the same settings.
- Not done: seams that move around close objects (optical flow), blending in a narrower band where objects are close, per-frame lens-angle changes.

## Export options

- Shape: Normal video 16:9 (720p, 1080p, 1440p, 4K), Vertical 9:16 (720p, 1080p, 4K), Square (1080, 2160), Portrait 4:5 (1080 × 1350, 2160 × 2700), 360 video (2K 1920 × 960, 4K 3840 × 1920, 5.7K 5760 × 2880, 8K 7680 × 3840).
- Quality: Standard / High / Maximum = 0.06 / 0.11 / 0.2 bits per pixel per frame (H.265 × 0.6), capped at 160 Mbps (H.264) or 120 Mbps (H.265).
- Frame rate: same as the camera, 24, 25, 30, and 50/60 when the camera recorded at 50 fps or more. `runEdit` already picks frames by time, so other rates just pick or repeat frames.
- Video format: H.264 or H.265. The codec string's level is worked out from the picture size and frame rate (H.264 4.0 → 6.2, H.265 4.1 → 6.2) and the lowest one the browser accepts is used (hardware preferred). mux.js writes `hvc1` + `hvcC` for H.265 (checked by re-muxing an x265 stream: identical frames, hvc1 tag, 360 metadata).
- The menus check `VideoEncoder.isConfigSupported` and grey out what the browser can't make, saying why. In the sandbox's Chrome (software encoder): H.264 up to 4K works; 5.7K and 8K 360 and H.265 are greyed out. On computers with hardware encoders these may be available; not tested here.
- A line under the menus shows size, frame rate, bitrate, length and an estimated file size. File names say what they are: `VID_..._-reframed-1080p.mp4`, `-vertical-4k`, `-square-2160`, `-portrait-1080`, `-360-4k`, with `-edit` for several parts and `-h265` for H.265.
- test10.py (21 checks).

## Keyframes and views

- A view is {yaw, pitch, fov, proj, ball}. `proj` blends a normal (rectilinear) view into a tiny planet (stereographic): rays leave from a point `proj` behind the sphere's center; screen radius r → angle θ = atan(k) + asin(k·proj/√(1+k²)), k = r/(proj+1) (proj 0 = atan r, proj 1 = 2·atan(r/2)). `Renderer.rmax(fov, proj)` turns the vertical field of view into the picture's half-height (angle capped below acos(−proj)); zoom range 20° to 170° + 150°·proj (max 300°). Tiny planet preset: proj 1, pitch −90°, fov 230°. The old separate Tiny planet mode was removed; it's a view now, so it can be keyframed and blended.
- Crystal ball (`ball` 0–1): a ball of radius 0.9·ball (of the picture's half-height) showing the whole sphere (azimuthal equidistant from straight down: ground in the middle, sky round the rim, ahead at the top), with rim darkening, a highlight and a soft edge, over the normal view desaturated and darkened by the same amount. Uses its own matrix B = stabilization · straighten · turn (no tilt).
- Keyframes store the view plus `ease` (how the view moves on to the next one): Smooth start and stop (smoothstep, default), Extra smooth (smootherstep), Steady speed (linear), Glide through (Hermite curve with time-aware slopes from the neighbors, so it doesn't stop at keyframes), Cut (hold, then jump at the next keyframe). Turns are unwrapped so the view takes the short way round.
- Editing in place: when the playhead is on a keyframe (within half a frame), dragging the picture, zooming, the sliders and the view buttons change that keyframe; the panel says "Editing keyframe n". Clicking a keyframe in the list goes to it; "Move it here" retimes the selected one; between keyframes the view can be explored without changing them. The Add button says "On keyframe n" when on one.
- Path displays: a lane under the timeline (canvas) with turn, tilt and zoom curves, the planet/ball amount shaded, keyframe diamonds (drag to retime, click empty space to jump) and the playhead. In Flat 360 an overlay draws the view's path across the 360 picture with numbered keyframe dots and a ring at the current view. Samples are cached until the keyframes change.
- test11.py (28 checks): views, slider, distinct pictures, four keyframes, each easing's exact value at a quarter of the way, Cut jumping exactly at the next keyframe, Glide keeping speed through a keyframe (−21 °/s vs −2 for Smooth), editing in place by dragging and by the zoom slider, no changes between keyframes, Move it here, lane curves, dragging a diamond, clicking the lane, the Flat 360 path, and an export through planet and ball keyframes.

## Limits found

- H.265 decoding needs hardware support (Chrome/Edge with a supporting GPU, or Safari). Headless test Chrome can't decode it, so the 8K path was tested by transcoding the real sample's two tracks to H.264 with the trailer kept.
- No gyro stabilization or horizon lock yet (the gyro data is in the trailer).
- Exports are kept in memory in browsers without showSaveFilePicker (Firefox, Safari).
- Tests for step 1 used made-up fixtures: the real sample cut into two parts and re-encoded to H.264 (two 1920 × 1920 lens tracks), plus matching side-by-side LRV parts, each with the real trailer appended (test6.py, 17 checks).
