/* JFDI 360 video editor, proof of concept: wiring for the page. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const D = window.JFDI360Demux, Reader = window.JFDI360Reader, Renderer = window.JFDI360Renderer, Writer = window.JFDI360Mp4Writer, AudioPlayer = window.JFDI360Audio, Motion = window.JFDI360Motion;
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  const st = {
    colorMatch: true, clips: [], clip: null, segs: [], src: null, full: null, preview: null, usePreview: false, sound: true, aud: null, motion: null, stab: 'smooth', stabSmooth: 1, mode: 'look', proj: 0, ball: 0, kSel: null, yaw: 0, pitch: 0, fov: 100,
    straighten: { turn: 0, tilt: 0, roll: 0 }, lensFov: 195.5, swap: false,
    t: 0, sel: null, kfs: [], playing: false, exporting: false
  };
  let ren = null;
  window.__360 = st; // for tests

  function fmt(s) {
    if (!isFinite(s)) s = 0;
    s = Math.round(s * 10) / 10;
    const m = Math.floor(s / 60), r = s - m * 60;
    return m + ':' + (r < 10 ? '0' : '') + r.toFixed(1);
  }
  function showErr(el, msg) { el.textContent = msg; el.hidden = !msg; }

  // ---------- recordings ----------
  // Insta360 names: VID_20261101_080446_00_001.insv (lens 00/10, part 001), LRV_20261101_080446_01_001.lrv
  const NAME = /(\d{8}_\d{6})_(\d\d)_(\d{3})\.(insv|lrv|mp4)$/i;
  function describe(f) {
    const m = NAME.exec(f.name), ext = (f.name.split('.').pop() || '').toLowerCase();
    if (!m) return { file: f, rec: 'other', lens: f.name, part: 0, kind: ext === 'lrv' ? 'lrv' : 'main' };
    return { file: f, rec: m[1], lens: m[2], part: +m[3], kind: m[4].toLowerCase() === 'lrv' ? 'lrv' : 'main' };
  }
  function groupRecordings(list) {
    const recs = new Map();
    for (const f of list) {
      if (!/\.(insv|lrv|mp4)$/i.test(f.name)) continue;
      const d = describe(f);
      if (!recs.has(d.rec)) recs.set(d.rec, { key: d.rec, main: [], lrv: [] });
      recs.get(d.rec)[d.kind].push(d);
    }
    return [...recs.values()].sort((a, b) => a.key.localeCompare(b.key));
  }
  // one list of files (in part order) for each lens
  function lensGroups(items) {
    const by = new Map();
    for (const d of items) { if (!by.has(d.lens)) by.set(d.lens, []); by.get(d.lens).push(d); }
    return [...by.keys()].sort().map(k => by.get(k).sort((a, b) => a.part - b.part || a.file.name.localeCompare(b.file.name)).map(d => d.file));
  }
  function recLabel(r) {
    const m = /^(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)(\d\d)$/.exec(r.key);
    if (!m) return 'Other files';
    return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'medium' });
  }
  const gb = n => (n / 1e9).toFixed(n < 1e10 ? 2 : 1) + ' GB';

  async function buildSource(groups) {
    const opened = [];
    for (const g of groups) { const arr = []; for (const f of g) arr.push(await D.open(f)); opened.push(arr); }
    const vids = o => o.tracks.filter(t => t.handler === 'vide' && t.codec);
    const auds = o => o.tracks.filter(t => t.handler === 'soun' && t.codec);
    const first = opened[0];
    if (!vids(first[0]).length) throw new Error('No video found in ' + first[0].name + '.');
    for (const g of opened) for (const o of g) if (!vids(o).length) throw new Error('No video found in ' + o.name + '.');
    let video;
    if (vids(first[0]).length > 1) {
      for (const o of first) if (vids(o).length < 2) throw new Error(o.name + ' has only one lens track, unlike the other parts.');
      video = [0, 1].map(k => D.concat(first.map(o => ({ file: o.file, track: vids(o)[k] }))));
    } else video = opened.slice(0, 2).map(g => D.concat(g.map(o => ({ file: o.file, track: vids(o)[0] }))));
    let audio = null;
    for (const g of opened) if (g.every(o => auds(o).length)) { audio = D.concat(g.map(o => ({ file: o.file, track: auds(o)[0] }))); break; }
    let calib = null;
    for (const g of opened) for (const o of g) if (!calib && o.trailer && o.trailer.offset) calib = o.trailer.offset;
    const v0 = video[0];
    return { video, audio, calib, v0, fps: v0.fps, duration: Math.min(...video.map(v => v.duration)), parts: first.length,
      files: opened.flat().map(o => o.file), two: video.length > 1 };
  }
  async function canDecode(src) {
    const v = src.v0, cfg = { codec: v.codec, codedWidth: v.width, codedHeight: v.height };
    if (v.description) cfg.description = v.description;
    try { return (await VideoDecoder.isConfigSupported(cfg)).supported; } catch (e) { return false; }
  }
  function decodeError(src) {
    const v = src.v0;
    return new Error(/^(hvc1|hev1)/.test(v.codec)
      ? `This browser can't decode the H.265 video in this file (${v.width} × ${v.height}). Try Chrome or Edge on a computer with H.265 hardware decoding, or Safari on a Mac. You can also open the .lrv preview files, which use H.264.`
      : `This browser can't decode this video (${v.codec}, ${v.width} × ${v.height}).`);
  }
  function guessCalib(src) {
    const v = src.v0, W = src.two ? v.width * 2 : v.width, H = v.height;
    return { W, H, guessed: true, lenses: [0, 1].map(i => ({ r: H * 0.494, cx: W / 4 + i * W / 2, cy: H / 2, yaw: 0, pitch: 0, roll: 90 })) };
  }
  function srcLine(label, s) {
    const v = s.v0;
    return `${label}: ${s.parts > 1 ? s.parts + ' parts, ' : ''}${s.two ? 'two lens tracks' : 'both lenses in one track'}, ${v.width} × ${v.height}, ${v.codec}, ${v.fps.toFixed(2)} fps, ${fmt(s.duration)}, ${gb(s.files.reduce((n, f) => n + f.size, 0))}`;
  }

  let recs = [];
  async function openFiles(list) {
    showErr($('openerr'), '');
    recs = groupRecordings(Array.from(list));
    if (!recs.length) { showErr($('openerr'), 'None of those are Insta360 video files (.insv, .lrv or .mp4).'); return; }
    if (recs.length === 1) return openRecording(recs[0]);
    $('recs').hidden = false;
    $('reclist').innerHTML = recs.map((r, i) => {
      const parts = new Set(r.main.concat(r.lrv).map(d => d.part)).size;
      const size = r.main.concat(r.lrv).reduce((n, d) => n + d.file.size, 0);
      const kinds = [r.main.length ? 'full quality' : '', r.lrv.length ? 'preview' : ''].filter(Boolean).join(' and ');
      return `<li><button data-rec="${i}">${recLabel(r)}</button> <span class="small">${parts > 1 ? parts + ' parts · ' : ''}${gb(size)} · ${kinds} files</span></li>`;
    }).join('');
  }

  // Each opened recording is a "clip"; the editor shows one at a time and keeps each clip's settings.
  let clipSeq = 0;
  async function openRecording(rec) {
    showErr($('openerr'), ''); $('recs').hidden = true;
    pause(); while (st.playing) await sleep(10);
    const have = st.clips.find(c => c.key === rec.key && rec.key !== 'other');
    if (have) { $('start').hidden = true; $('ed').hidden = false; $('b-back').hidden = false; return switchClip(have); }
    try {
      const notes = [];
      const main = rec.main.length ? await buildSource(lensGroups(rec.main)) : null;
      const prev = rec.lrv.length ? await buildSource(lensGroups(rec.lrv)) : null;
      const mainOk = !!main && await canDecode(main), prevOk = !!prev && await canDecode(prev);
      if (!mainOk && !prevOk) throw decodeError(main || prev);
      const calib = (main && main.calib) || (prev && prev.calib);
      for (const s of [main, prev]) if (s) s.calib = calib || guessCalib(s);
      if (!calib) notes.push('No lens calibration found in the files, so the stitch uses typical values.');
      const full = mainOk ? main : prev, preview = prevOk && prev !== full ? prev : null;
      if (main && !mainOk) notes.push("This browser can't decode the full-quality H.265 video, so exports use the smaller preview files.");
      else if (!main) notes.push('Only preview (.lrv) files were chosen, so exports are low resolution. Choose the .insv files too for full quality.');
      else if (!prev) notes.push('Tip: choose the matching .lrv files as well, for faster previews.');
      if (full.parts > 1) notes.push(`The ${full.parts} parts of this recording are joined into one ${fmt(full.duration)} timeline.`);
      const aud = full.audio || (preview && preview.audio);
      let label = rec.key === 'other' ? full.files[0].name : recLabel(rec);
      if (st.clips.some(c => c.label === label)) label += ' (' + (st.clips.length + 1) + ')';
      const clip = {
        id: ++clipSeq, key: rec.key, label, full, preview, usePreview: !!preview, recFiles: rec.main.concat(rec.lrv).map(d => d.file),
        kfs: [], t: 0, lensFov: 195.5, lensAuto: true, fitState: 'waiting', motion: null, motionState: 'loading', motionModel: '',
        info: [label, main ? srcLine('Full quality', main) : '', prev ? srcLine('Preview', prev) : '',
          aud ? `Sound: ${aud.codec || aud.format}, ${aud.channels} channels, ${aud.sampleRate} Hz` : 'No sound track',
          calib ? `Lens calibration: found in the file (${calib.W} × ${calib.H} sensor layout)` : ''].concat(notes).filter(Boolean).join('\n')
      };
      st.clips.push(clip);
      $('start').hidden = true; $('ed').hidden = false; $('b-back').hidden = false;
      if (!ren) ren = new Renderer($('cv'));
      startMotion(clip);
      await switchClip(clip);
      fitLens(clip);
      document.dispatchEvent(new CustomEvent('open360:opened', { detail: { key: rec.key, label, files: clip.recFiles } }));
    } catch (e) {
      console.error(e);
      if (!st.clip) { $('start').hidden = false; $('ed').hidden = true; }
      showErr($('openerr'), e.message || String(e));
    }
  }
  function saveClip() {
    const c = st.clip; if (!c) return;
    c.kfs = st.kfs; c.t = st.t; c.usePreview = st.usePreview;
    c.view = curView();
  }
  async function switchClip(c) {
    pause(); while (st.playing) await sleep(10);
    if (st.clip && st.clip !== c) saveClip();
    st.clip = c; st.full = c.full; st.preview = c.preview; st.motion = c.motion;
    st.kfs = c.kfs; st.t = c.t;
    if (st.sel != null && st.segs[st.sel] && st.segs[st.sel].clip !== c) st.sel = null;
    setView(c.view || VIEW0); st.kSel = null;
    $('info').textContent = c.info;
    $('pv').hidden = !c.preview;
    setPreview(c.usePreview, true);
    stabUi(c.motionState, c.motionModel);
    lensUi();
    resize(); updateMarks(); updateClips(); updateStory(); updateExportUi(false);
    await seekTo(c.t);
  }
  function updateClips() {
    const sel = $('clipsel');
    sel.innerHTML = st.clips.map(c => `<option value="${c.id}">${esc(c.label)}</option>`).join('');
    sel.value = st.clip ? st.clip.id : '';
    $('clipbar').hidden = st.clips.length < 2;
    $('b-back').textContent = st.clips.length ? 'Open another recording' : 'Open a video';
  }
  const esc = x => String(x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  function timelineEnd() { return Math.min(st.src.duration, st.full.duration); }
  function setPreview(on, quiet) {
    st.usePreview = !!(on && st.preview);
    st.src = st.usePreview ? st.preview : st.full;
    $('pv-fast').classList.toggle('on', st.usePreview); $('pv-full').classList.toggle('on', !st.usePreview);
    $('seek').max = timelineEnd(); $('seek').step = 1 / st.src.fps;
    if (!quiet) { pause(); seekTo(st.t); }
  }

  // ---------- seams: automatic lens angle ----------
  let fitR = null;
  async function fitLens(c) {
    if (!c.lensAuto) return;
    c.fitState = 'running'; lensUi();
    try {
      const src = c.preview || c.full, d = src.duration, frames = [];
      const times = d < 2 ? [d / 2] : [0.12, 0.3, 0.5, 0.7, 0.88].map(x => x * d);
      if (!fitR) fitR = new Renderer(new OffscreenCanvas(16, 16));
      const errs = new Map();
      // try a list of angles on every sampled moment (each picture uploaded once per list)
      const tryList = (list) => {
        const sum = new Map(), cnt = new Map();
        for (const fr of frames) {
          fitR.upload(fr);
          for (const v of list) { const e = fitR.seamError({ calib: c.full.calib }, v); if (e != null) { sum.set(v, (sum.get(v) || 0) + e); cnt.set(v, (cnt.get(v) || 0) + 1); } }
        }
        // a gentle preference for the usual angle (2% per degree), so things close to the camera can't pull it far
        for (const v of list) errs.set(v.toFixed(2), cnt.get(v) ? sum.get(v) / cnt.get(v) * (1 + 0.02 * Math.abs(v - 195.5)) : Infinity);
      };
      for (const t of times) {
        while (st.exporting || editPlaying) await sleep(300);
        const r = new Reader(src, t);
        let f = null;
        try { f = await r.next(); } catch (e) { f = null; } finally { r.close(); }
        if (!f) continue;
        // keep a small copy of each lens picture to try the angles on
        const keep = [];
        for (const vf of (st.swap && f.frames.length > 1 ? [f.frames[1], f.frames[0]] : f.frames)) {
          const sc = Math.min(1, 1600 / Math.max(vf.displayWidth, vf.displayHeight));
          const cnv = new OffscreenCanvas(Math.round(vf.displayWidth * sc), Math.round(vf.displayHeight * sc));
          cnv.getContext('2d').drawImage(vf, 0, 0, cnv.width, cnv.height); keep.push(cnv);
        }
        f.frames.forEach(x => x.close());
        frames.push(keep);
        await sleep(0);
      }
      if (!frames.length) throw new Error('no frames');
      // coarse search, then finer around the best
      const range = (c0, step, n) => { const o = []; for (let i = -n; i <= n; i++) o.push(Math.round((c0 + i * step) * 100) / 100); return o; };
      const pick = () => { let bv = 195.5, be = Infinity; for (const [k, e] of errs) if (e < be) { be = e; bv = +k; } return [bv, be]; };
      // Insta360 dual-lens cameras sit close to 195.5°; search a few degrees either side
      tryList(range(195.5, 0.5, 9));
      let [best] = pick();
      tryList(range(best, 0.1, 4)); let be; [best, be] = pick();
      const tryFov = v => errs.get(v.toFixed(2));
      const base = tryFov(195.5);
      c.fitInfo = { best: Math.round(best * 10) / 10, err: be, base };
      if (c.lensAuto) c.lensFov = c.fitInfo.best;
      c.fitState = 'done';
    } catch (e) { console.warn('lens fit', e); c.fitState = 'failed'; }
    lensUi();
    if (st.clip === c) { redraw(); st.segs.filter(g => g.clip === c).forEach(wantThumb); }
  }
  function lensUi() {
    const c = st.clip; if (!c) return;
    $('l-fov').value = c.lensFov;
    $('l-fovv').textContent = c.lensFov.toFixed(1) + '°' + (c.lensAuto ? (c.fitState === 'done' ? ' (set automatically)' : c.fitState === 'running' || c.fitState === 'waiting' ? ' (measuring…)' : '') : ' (set by hand)');
    $('l-auto').checked = c.lensAuto;
  }

  // ---------- stabilization ----------
  let motionJob = 0;
  async function loadMotion(src) {
    const v = src.video[0], ts = v.timescale, sv = Motion.solver();
    let model = '';
    for (let p = 0; p < v.files.length; p++) {
      const m = await Motion.load(v.files[p]);
      if (!m) return null;
      if (m.unsupported) return { unsupported: true, model: m.model };
      model = m.model;
      const fr = [];
      for (let i = 0; i < v.count; i++) if (v.fileIdx[i] === p) fr.push(v.cts[i] / ts - v.partStarts[p]);
      sv.add(m, Float64Array.from(fr).sort(), v.partStarts[p]);
    }
    const r = sv.result();
    r.model = model; r.heads = Motion.headings(r);
    return r;
  }
  async function startMotion(c) {
    let r = null;
    for (const src of [c.full, c.preview]) {
      if (!src) continue;
      try { r = await loadMotion(src); } catch (e) { console.warn('motion data', e); r = null; }
      if (r) break;
    }
    c.motion = r && !r.unsupported ? r : null;
    c.motionState = !r ? 'none' : r.unsupported ? 'unsupported' : 'ok';
    c.motionModel = r && r.model;
    if (st.clip === c) { st.motion = c.motion; stabUi(c.motionState, c.motionModel); redraw(); }
  }
  function smoothedHeads(m) {
    if (!m.cache || m.cache.s !== st.stabSmooth) {
      const fps = m.times.length > 1 ? (m.times.length - 1) / (m.times[m.times.length - 1] - m.times[0] || 1) : 30;
      m.cache = { s: st.stabSmooth, h: Motion.smooth(m.heads, st.stabSmooth * fps) };
    }
    return m.cache.h;
  }
  // Rotation from the level, steady view to the camera at time tsec (null when off)
  function stabAt(tsec, motion) {
    const m = motion === undefined ? st.motion : motion;
    if (!m || st.stab === 'off' || tsec == null) return null;
    const T = m.times; let lo = 0, hi = T.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (T[mid] < tsec - 1e-4) lo = mid + 1; else hi = mid; }
    if (lo > 0 && Math.abs(T[lo - 1] - tsec) < Math.abs(T[lo] - tsec)) lo--;
    const R = Motion.qmat(Array.from(m.q.subarray(lo * 4, lo * 4 + 4)));
    const Rt = [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]];
    const h = st.stab === 'lock' ? 0 : smoothedHeads(m)[lo];
    return Renderer.mul(Rt, Renderer.Ry(h * 180 / Math.PI));
  }
  function stabUi(state, model) {
    const msg = {
      loading: "Reading the camera's motion data…",
      ok: "Uses the camera's motion sensor: the horizon stays level and shake is removed. Smooth follows your turns; Lock direction keeps facing the same way.",
      unsupported: `The motion data from ${model || 'this camera'} can't be read yet (this was built and checked with the Insta360 X5). Use Straighten to level the horizon by hand.`,
      none: 'No motion data was found in these files. Use Straighten to level the horizon by hand.'
    }[state];
    $('stab-msg').textContent = msg;
    document.querySelectorAll('[data-stab]').forEach(b => { b.disabled = state !== 'ok'; b.classList.toggle('on', state === 'ok' && b.dataset.stab === st.stab); });
    $('stab-sm-row').hidden = state !== 'ok' || st.stab !== 'smooth';
  }

  // ---------- view ----------
  const VF = ['yaw', 'pitch', 'fov', 'proj', 'ball'];
  const VIEW0 = { yaw: 0, pitch: 0, fov: 100, proj: 0, ball: 0 };
  const curView = () => ({ yaw: st.yaw, pitch: st.pitch, fov: st.fov, proj: st.proj, ball: st.ball });
  const pickView = k => { const o = {}; for (const f of VF) o[f] = k[f] != null ? k[f] : VIEW0[f]; return o; };
  function setView(v) { for (const f of VF) if (v[f] != null) st[f] = v[f]; }
  const EASES = [['smooth', 'Smooth start and stop'], ['smoother', 'Extra smooth'], ['linear', 'Steady speed'], ['glide', 'Glide through (no stop)'], ['cut', 'Cut (jump at the next keyframe)']];
  function easeX(e, x) {
    if (e === 'linear') return x;
    if (e === 'smoother') return x * x * x * (x * (x * 6 - 15) + 10);
    if (e === 'cut') return 0;
    return x * x * (3 - 2 * x);
  }
  // the view at time t from keyframes: each keyframe sets how the view moves on to the next one
  function viewAt(t, kfs) {
    const k = kfs || st.kfs;
    if (!k.length) return curView();
    if (t <= k[0].t) return pickView(k[0]);
    if (t >= k[k.length - 1].t) return pickView(k[k.length - 1]);
    let i = 0; while (k[i + 1].t < t) i++;
    const a = k[i], b = k[i + 1], x = (t - a.t) / (b.t - a.t), ease = a.ease || 'smooth';
    if (x >= 1) return pickView(b);
    // turn values unwrapped around keyframe i, so the view takes the short way round
    const near = [i - 1, i, i + 1, i + 2].map(j => k[Math.max(0, Math.min(k.length - 1, j))]);
    const yaws = [a.yaw]; for (let j = 2; j < 4; j++) { const prev = yaws[yaws.length - 1], raw = near[j].yaw; yaws.push(prev + ((raw - prev) % 360 + 540) % 360 - 180); }
    const y0 = a.yaw - (((a.yaw - near[0].yaw) % 360 + 540) % 360 - 180);
    const val = (f, kf, j) => f === 'yaw' ? [y0, yaws[0], yaws[1], yaws[2]][j] : pickView(kf)[f];
    const o = {};
    for (const f of VF) {
      const p1 = val(f, a, 1), p2 = val(f, b, 2);
      if (ease === 'glide') {
        // Hermite curve with time-aware slopes: passes through keyframes without stopping
        const p0 = val(f, near[0], 0), p3 = val(f, near[3], 3);
        const t0 = i > 0 ? k[i - 1].t : a.t, t3 = i + 2 < k.length ? k[i + 2].t : b.t;
        const m1 = i > 0 ? (p2 - p0) / (b.t - t0) : (p2 - p1) / (b.t - a.t);
        const m2 = i + 2 < k.length ? (p3 - p1) / (t3 - a.t) : (p2 - p1) / (b.t - a.t);
        const h = b.t - a.t, x2 = x * x, x3 = x2 * x;
        o[f] = (2 * x3 - 3 * x2 + 1) * p1 + (x3 - 2 * x2 + x) * h * m1 + (-2 * x3 + 3 * x2) * p2 + (x3 - x2) * h * m2;
      } else o[f] = p1 + (p2 - p1) * easeX(ease, x);
    }
    o.proj = Math.max(0, Math.min(1, o.proj)); o.ball = Math.max(0, Math.min(1, o.ball)); o.fov = Math.max(20, o.fov);
    return o;
  }
  function drawState(r, mode, view, clip, tsec) {
    r.draw({ mode, yaw: view.yaw, pitch: view.pitch, fov: view.fov, proj: view.proj || 0, ball: view.ball || 0, straighten: st.straighten, calib: clip.full.calib, lensFov: clip.lensFov,
      pre: stabAt(tsec, clip.motion), colorMatch: st.colorMatch, tsec, key: clip.id + ':' + clip.lensFov });
  }
  let rafPending = false;
  function redraw() {
    if (rafPending) return; rafPending = true;
    requestAnimationFrame(() => { rafPending = false; if (ren && ren.has) drawState(ren, st.mode, curView(), st.clip, st.t); drawPath(); syncViewUi(); });
  }
  function resize() {
    const cv = $('cv'), r = cv.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = Math.max(2, Math.round(r.width * dpr)); cv.height = Math.max(2, Math.round(r.height * dpr));
    redraw();
  }
  window.addEventListener('resize', () => { resize(); drawLane(); });

  function showFrames(f) {
    const frames = st.swap && f.frames.length > 1 ? [f.frames[1], f.frames[0]] : f.frames;
    ren.upload(frames);
    f.frames.forEach(x => x.close());
    st.t = f.ts / 1e6;
    if (st.kfs.length) setView(viewAt(st.t));
    updateKfState();
    $('seek').value = st.t;
    const ad = $('add-at'); if (ad) ad.textContent = 'starting at ' + fmt(st.t);
    $('time').textContent = fmt(st.t) + ' / ' + fmt(timelineEnd());
    redraw();
  }

  // ---------- seeking and playing ----------
  let seekBusy = false, seekWant = null;
  async function seekTo(t) {
    if (!st.src) return;
    t = Math.max(0, Math.min(timelineEnd() - 0.5 / st.src.fps, t));
    seekWant = t;
    if (seekBusy) return;
    seekBusy = true;
    try {
      while (seekWant != null) {
        const tt = seekWant; seekWant = null;
        const r = new Reader(st.src, tt);
        try { const f = await r.next(); if (f) showFrames(f); }
        catch (e) { showErr($('err'), 'Could not decode the video here: ' + (e.message || e)); }
        finally { r.close(); }
      }
    } finally { seekBusy = false; }
  }
  async function play() {
    if (st.playing || !st.src) return;
    while (seekBusy) await sleep(10);
    st.playing = true; $('b-play').textContent = 'Pause';
    const end = timelineEnd();
    let from = st.t; if (from >= end - 0.1) from = 0;
    const r = new Reader(st.src, from);
    const atrack = st.src.audio || st.full.audio;
    let aud = null;
    if (atrack && await AudioPlayer.supported(atrack)) {
      aud = new AudioPlayer(atrack);
      try { await aud.start(from, st.sound ? 1 : 0); } catch (e) { console.warn(e); aud.stop(); aud = null; }
    }
    st.aud = aud;
    let t0 = 0, m0 = null, dropped = 0;
    try {
      while (st.playing) {
        const f = await r.next();
        if (!f) break;
        let wait;
        if (aud) wait = (aud.ctxTimeFor(f.ts / 1e6) - aud.ctx.currentTime) * 1000;
        else {
          if (m0 == null) { m0 = f.ts; t0 = performance.now(); }
          wait = t0 + (f.ts - m0) / 1000 - performance.now();
          if (wait < -400) { t0 -= wait; wait = 0; }
        }
        if (wait > 0) await sleep(wait);
        if (!st.playing) { f.frames.forEach(x => x.close()); break; }
        // with sound as the clock, skip drawing late frames (a few at a time) to catch up
        if (aud && wait < -80 && dropped < 4) { dropped++; f.frames.forEach(x => x.close()); continue; }
        dropped = 0;
        showFrames(f);
        if (st.t >= end) break;
      }
    } catch (e) { showErr($('err'), 'Playback stopped: ' + (e.message || e)); }
    r.close();
    if (aud) aud.stop();
    st.aud = null;
    st.playing = false; $('b-play').textContent = 'Play';
  }
  function pause() { st.playing = false; }

  // ---------- keyframes, in and out ----------
  function updateMarks() {
    const d = st.src ? timelineEnd() : 1;
    const g = st.sel != null ? st.segs[st.sel] : null, el = $('selr');
    el.hidden = !(g && g.clip === st.clip);
    if (!el.hidden) { el.style.left = (g.a / d * 100) + '%'; el.style.width = ((g.b - g.a) / d * 100) + '%'; }
    $('segmarks').innerHTML = st.segs.filter((q, i) => q.clip === st.clip && i !== st.sel).map(q => `<b style="left:${q.a / d * 100}%;width:${(q.b - q.a) / d * 100}%"></b>`).join('');
    updateKfUi();
  }
  // ---------- keyframes ----------
  const vName = v => v.ball > 0.5 ? 'Crystal ball' : v.proj > 0.5 ? 'Tiny planet' : v.ball > 0.02 || v.proj > 0.02 ? 'In between' : 'Normal';
  // the keyframe the playhead is on (within half a frame), if any
  function kfAtPlayhead() {
    const tol = 0.5 / (st.src ? st.src.fps : 30) + 1e-3;
    let best = null, bd = 1e9;
    st.kfs.forEach((k, i) => { const d = Math.abs(k.t - st.t); if (d < tol && d < bd) { bd = d; best = i; } });
    return best;
  }
  function updateKfUi() {
    const K = st.kfs, at = kfAtPlayhead();
    if (st.kSel != null && !K[st.kSel]) st.kSel = null;
    $('kflist').innerHTML = K.map((k, i) => `<li class="${i === st.kSel ? 'sel' : ''}">
      <button class="lnk" data-kgo="${i}" title="Go to this keyframe">${i + 1} · ${fmt(k.t)}</button>
      <span class="small">${vName(pickView(k))}, turn ${Math.round(((k.yaw % 360) + 540) % 360 - 180)}°</span>
      <select data-kease="${i}" title="How the view moves on to the next keyframe"${i === K.length - 1 ? ' disabled' : ''}>${EASES.map(e => `<option value="${e[0]}"${(k.ease || 'smooth') === e[0] ? ' selected' : ''}>${e[1]}</option>`).join('')}</select>
      <button data-kdel="${i}" title="Delete this keyframe">Delete</button></li>`).join('') ||
      '<li class="small">No keyframes yet. The export uses the current view.</li>';
    updateKfState();
  }
  // the parts that depend on where the playhead is (refreshed every frame)
  function updateKfState() {
    const K = st.kfs, at = kfAtPlayhead();
    const sel = st.kSel != null ? K[st.kSel] : null;
    $('kfedit').hidden = !sel;
    if (sel) {
      $('kfstate').textContent = at === st.kSel
        ? `Editing keyframe ${st.kSel + 1}: drag the picture, zoom or pick a view, and the keyframe changes with it.`
        : `Keyframe ${st.kSel + 1} is at ${fmt(sel.t)}. Go to it to change its view, or move it to ${fmt(st.t)}.`;
      $('kf-move').disabled = at === st.kSel;
    }
    $('b-kf').textContent = at != null ? `On keyframe ${at + 1}` : 'Add keyframe here';
    $('b-kf').disabled = at != null;
    drawLane();
  }
  // after the view is changed by hand: if the playhead is on a keyframe, that keyframe takes the new view
  function viewChanged() {
    const i = kfAtPlayhead();
    if (i != null) { Object.assign(st.kfs[i], curView()); st.kSel = i; segThumbsFor(st.clip); }
    updateKfUi(); redraw();
  }
  function segThumbsFor(c) { clearTimeout(segThumbsFor.t); segThumbsFor.t = setTimeout(() => st.segs.filter(g => g.clip === c).forEach(wantThumb), 400); }
  function addKf() {
    const at = kfAtPlayhead();
    if (at != null) { st.kSel = at; updateKfUi(); return; }
    const k = Object.assign({ t: st.t, ease: 'smooth' }, curView());
    st.kfs = st.kfs.concat([k]).sort((a, b) => a.t - b.t);
    st.kSel = st.kfs.indexOf(k);
    updateMarks(); segThumbsFor(st.clip);
  }
  function selectKf(i) { st.kSel = i; seekTo(st.kfs[i].t).then(updateKfUi); updateKfUi(); }
  function moveKf(i, t) {
    const K = st.kfs, lo = i > 0 ? K[i - 1].t + 0.05 : 0, hi = i < K.length - 1 ? K[i + 1].t - 0.05 : timelineEnd();
    K[i].t = Math.max(lo, Math.min(hi, t));
    updateKfUi(); segThumbsFor(st.clip);
  }
  function applyPreset(name) {
    if (st.mode !== 'look') $$mode('look');
    if (name === 'planet') setView({ proj: 1, ball: 0, pitch: -90, fov: 230 });
    else if (name === 'ball') setView({ proj: 0, ball: 1, pitch: st.pitch < -60 ? 0 : st.pitch, fov: Math.min(st.fov, 120) });
    else setView({ proj: 0, ball: 0, pitch: st.pitch < -60 ? 0 : st.pitch, fov: Math.min(st.fov, 110) });
    viewChanged();
  }
  function syncViewUi() {
    const set = (id, v) => { const el = $(id); if (document.activeElement !== el) el.value = v; };
    set('v-proj', st.proj); set('v-ball', st.ball);
    $('v-fov').max = Renderer.maxFov(st.proj); set('v-fov', st.fov);
    const n = vName(curView());
    document.querySelectorAll('[data-vp]').forEach(b => b.classList.toggle('on', st.mode === 'look' && ((b.dataset.vp === 'planet' && n === 'Tiny planet') || (b.dataset.vp === 'ball' && n === 'Crystal ball') || (b.dataset.vp === 'normal' && n === 'Normal'))));
  }

  // ---------- the camera's path: curves under the timeline, and a line on the Flat 360 view ----------
  let sampCache = { key: '' };
  function samples(N) {
    const d = timelineEnd(), key = JSON.stringify(st.kfs) + '|' + N + '|' + d;
    if (sampCache.key === key) return sampCache.out;
    const out = [];
    let prev = null;
    for (let i = 0; i < N; i++) {
      const t = i / (N - 1) * d, v = viewAt(t);
      if (prev != null) v.yaw = prev + ((v.yaw - prev) % 360 + 540) % 360 - 180;
      prev = v.yaw; out.push(Object.assign({ t }, v));
    }
    sampCache = { key, out };
    return out;
  }
  function drawLane() {
    const cv = $('kflane'), K = st.kfs;
    cv.hidden = !K.length || !st.src;
    $('lanekey').hidden = cv.hidden;
    if (cv.hidden) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1), W = Math.max(10, Math.round(cv.clientWidth * dpr)), H = Math.round(44 * dpr);
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const g = cv.getContext('2d'), d = timelineEnd(), X = t => t / d * W;
    g.clearRect(0, 0, W, H); g.fillStyle = '#f4f4f7'; g.fillRect(0, 0, W, H);
    const S = samples(Math.min(600, Math.max(60, Math.round(W / 2))));
    let ymin = Math.min(...S.map(v => v.yaw)), ymax = Math.max(...S.map(v => v.yaw));
    if (ymax - ymin < 60) { const m = (ymax + ymin) / 2; ymin = m - 30; ymax = m + 30; }
    const pad = 4 * dpr, Y = (v, lo, hi) => H - pad - (v - lo) / (hi - lo) * (H - 2 * pad);
    // planet / crystal ball amount, shaded along the bottom
    g.fillStyle = 'rgba(150, 90, 220, .18)'; g.beginPath(); g.moveTo(0, H);
    S.forEach(v => g.lineTo(X(v.t), H - Math.max(v.proj, v.ball) * (H - 2 * pad))); g.lineTo(W, H); g.fill();
    const line = (col, f) => { g.strokeStyle = col; g.lineWidth = 1.5 * dpr; g.beginPath(); S.forEach((v, i) => { const y = f(v); i ? g.lineTo(X(v.t), y) : g.moveTo(X(v.t), y); }); g.stroke(); };
    line('#2a6cf0', v => Y(v.yaw, ymin, ymax));
    line('#2a9d5c', v => Y(v.pitch, -90, 90));
    line('#e08a00', v => Y(v.fov, 20, 300));
    K.forEach((k, i) => {
      const x = X(k.t), y = H / 2, r = (i === st.kSel ? 6 : 4.5) * dpr;
      g.fillStyle = i === st.kSel ? '#ff5a36' : '#1d1d1f'; g.strokeStyle = '#fff'; g.lineWidth = 1.5 * dpr;
      g.beginPath(); g.moveTo(x, y - r); g.lineTo(x + r, y); g.lineTo(x, y + r); g.lineTo(x - r, y); g.closePath(); g.fill(); g.stroke();
    });
    g.fillStyle = '#ff5a36'; g.fillRect(X(st.t) - dpr / 2, 0, dpr, H);
  }
  function drawPath() {
    const cv = $('pathov'), show = st.mode === 'flat' && st.kfs.length > 0 && !!st.src;
    cv.hidden = !show; if (!show) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1), W = Math.round(cv.clientWidth * dpr), H = Math.round(cv.clientHeight * dpr);
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const g = cv.getContext('2d'); g.clearRect(0, 0, W, H);
    let w = W, h = H; if (w / h > 2) w = h * 2; else h = w / 2;
    const x0 = (W - w) / 2, y0 = (H - h) / 2;
    const P = v => [x0 + (((v.yaw / 360 + 0.5) % 1) + 1) % 1 * w, y0 + (0.5 - v.pitch / 180) * h];
    const S = samples(400);
    g.lineWidth = 3 * dpr; g.strokeStyle = 'rgba(255, 90, 54, .9)'; g.shadowColor = 'rgba(0,0,0,.6)'; g.shadowBlur = 3 * dpr;
    g.beginPath(); let last = null;
    for (const v of S) { const [x, y] = P(v); if (last && Math.abs(x - last[0]) > w / 2) g.moveTo(x, y); else if (last) g.lineTo(x, y); else g.moveTo(x, y); last = [x, y]; }
    g.stroke(); g.shadowBlur = 0;
    g.font = `${11 * dpr}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
    st.kfs.forEach((k, i) => {
      const [x, y] = P(pickView(k));
      g.fillStyle = i === st.kSel ? '#ff5a36' : '#fff'; g.beginPath(); g.arc(x, y, 9 * dpr, 0, 7); g.fill();
      g.fillStyle = i === st.kSel ? '#fff' : '#1d1d1f'; g.fillText(String(i + 1), x, y + 0.5 * dpr);
    });
    const [cx, cy] = P(viewAt(st.t));
    g.strokeStyle = '#fff'; g.lineWidth = 2 * dpr; g.beginPath(); g.arc(cx, cy, 14 * dpr, 0, 7); g.stroke();
  }

  // ---------- export ----------
  const SHAPES = {
    wide: { name: 'Normal video (16:9)', mode: 'look', tag: 'reframed', def: 1, sizes: [[1280, 720, '720p'], [1920, 1080, '1080p'], [2560, 1440, '1440p'], [3840, 2160, '4K']] },
    vert: { name: 'Vertical video (9:16)', mode: 'look', tag: 'vertical', def: 1, sizes: [[720, 1280, '720p'], [1080, 1920, '1080p'], [2160, 3840, '4K']] },
    square: { name: 'Square (1:1)', mode: 'look', tag: 'square', def: 0, sizes: [[1080, 1080, '1080'], [2160, 2160, '2160']] },
    portrait: { name: 'Portrait (4:5)', mode: 'look', tag: 'portrait', def: 0, sizes: [[1080, 1350, '1080'], [2160, 2700, '2160']] },
    v360: { name: '360 video', mode: 'flat', tag: '360', def: 1, sizes: [[1920, 960, '2K'], [3840, 1920, '4K'], [5760, 2880, '5.7K'], [7680, 3840, '8K']] }
  };
  const QUALITY = { standard: 0.06, high: 0.11, max: 0.2 }; // bits per pixel per frame
  function sourceFps() { const g = st.segs[0]; return (g ? g.clip : st.clip) ? (g ? g.clip : st.clip).full.fps : 30; }
  function exportSettings() {
    const sh = SHAPES[$('x-shape').value], [w, h, label] = $('x-size').value.split('x').map(Number).concat([]);
    const size = sh.sizes.find(z => z[0] === w && z[1] === h) || sh.sizes[sh.def];
    const fv = $('x-fps').value, fps = fv === 'source' ? sourceFps() : +fv;
    const codec = $('x-codec').value;
    const rate = Math.round(Math.min(codec === 'hevc' ? 120e6 : 160e6, QUALITY[$('x-quality').value] * size[0] * size[1] * fps * (codec === 'hevc' ? 0.6 : 1)));
    return { w: size[0], h: size[1], label: size[2], mode: sh.mode, tag: sh.tag, fps, codec, rate };
  }
  // H.264 and H.265 profile/level strings from the picture size and frame rate, lowest level first
  function codecStrings(kind, w, h, fps) {
    if (kind === 'hevc') {
      const ps = w * h, sr = ps * fps;
      const L = [[123, 2228224, 133693440], [150, 8912896, 267386880], [153, 8912896, 534773760], [156, 8912896, 1069547520], [180, 35651584, 1069547520], [183, 35651584, 2139095040], [186, 35651584, 4278190080]];
      return L.filter(l => ps <= l[1] && sr <= l[2]).map(l => 'hvc1.1.6.L' + l[0] + '.B0');
    }
    const mbs = Math.ceil(w / 16) * Math.ceil(h / 16), mbps = mbs * fps;
    const L = [[0x28, 8192, 245760], [0x2a, 8704, 522240], [0x32, 22080, 589824], [0x33, 36864, 983040], [0x34, 36864, 2073600], [0x3c, 139264, 4177920], [0x3d, 139264, 8355840], [0x3e, 139264, 16711680]];
    return L.filter(l => mbs <= l[1] && mbps <= l[2]).map(l => 'avc1.6400' + l[0].toString(16).padStart(2, '0'));
  }
  async function pickEncoder(p) {
    for (const codec of codecStrings(p.codec, p.w, p.h, p.fps)) for (const hw of ['prefer-hardware', 'no-preference']) {
      const cfg = { codec, width: p.w, height: p.h, bitrate: p.rate, framerate: p.fps, hardwareAcceleration: hw, latencyMode: 'quality' };
      if (p.codec === 'hevc') cfg.hevc = { format: 'hevc' }; else cfg.avc = { format: 'avc' };
      try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return cfg; } catch (e) {}
    }
    return null;
  }
  // Which sizes this browser can make, so the menus can say so up front
  const canCache = new Map();
  async function canMake(kind, w, h, fps) {
    const k = [kind, w, h, Math.round(fps)].join(':');
    if (!canCache.has(k)) canCache.set(k, pickEncoder({ codec: kind, w, h, fps, rate: 0.11 * w * h * fps }).then(c => !!c));
    return canCache.get(k);
  }
  let exportUiJob = 0;
  async function updateExportUi(rebuild) {
    const job = ++exportUiJob, shape = $('x-shape').value, sh = SHAPES[shape];
    if (rebuild) {
      $('x-size').innerHTML = sh.sizes.map((z, i) => `<option value="${z[0]}x${z[1]}"${i === sh.def ? ' selected' : ''}>${z[2]} (${z[0]} × ${z[1]})</option>`).join('');
    }
    const sf = sourceFps(), fsel = $('x-fps'), fv = fsel.value;
    const opts = [['source', `Same as the camera (${sf.toFixed(sf % 1 ? 2 : 0)} fps)`], ['24', '24 fps (film look)'], ['25', '25 fps'], ['30', '30 fps']].concat(sf >= 49 ? [['50', '50 fps'], ['60', '60 fps']] : []);
    fsel.innerHTML = opts.map(o => `<option value="${o[0]}"${o[0] === fv ? ' selected' : ''}>${o[1]}</option>`).join('');
    if (!fsel.value) fsel.value = 'source';
    const p0 = exportSettings();
    estimate();
    // grey out what this browser can't make
    const hevcOk = await canMake('hevc', 1920, 1080, 30);
    if (job !== exportUiJob) return;
    const hev = $('x-codec').querySelector('[value=hevc]');
    hev.disabled = !hevcOk; hev.textContent = 'H.265 (about 40% smaller; newer devices)' + (hevcOk ? '' : ' – not available in this browser');
    if (!hevcOk && $('x-codec').value === 'hevc') $('x-codec').value = 'avc';
    const kind = $('x-codec').value;
    for (const o of $('x-size').options) {
      const [w, h] = o.value.split('x').map(Number), z = sh.sizes.find(q => q[0] === w && q[1] === h);
      const ok = await canMake(kind, w, h, p0.fps);
      if (job !== exportUiJob) return;
      o.disabled = !ok; o.textContent = `${z[2]} (${w} × ${h})` + (ok ? '' : ' – too big for this browser');
    }
    if ($('x-size').selectedOptions[0] && $('x-size').selectedOptions[0].disabled) {
      const ok = [...$('x-size').options].filter(o => !o.disabled); if (ok.length) $('x-size').value = ok[ok.length - 1].value;
    }
    estimate();
  }
  function estimate() {
    if (!st.clip) { $('x-est').textContent = ''; return; }
    const p = exportSettings();
    const segs = st.segs.length ? st.segs : [{ a: 0, b: timelineEnd(), speed: 1 }];
    const dur = segs.reduce((n, g) => n + (g.b - g.a) / g.speed, 0);
    const mb = dur * (p.rate + ($('x-audio').checked ? 192e3 : 0)) / 8 / 1e6;
    $('x-est').textContent = `${p.w} × ${p.h}, ${+p.fps.toFixed(2)} fps, ${(p.rate / 1e6).toFixed(p.rate < 1e7 ? 1 : 0)} Mbps · ${fmt(dur)} long, about ${mb < 1 ? 'under 1 MB' : mb < 1000 ? Math.round(mb) + ' MB' : (mb / 1000).toFixed(1) + ' GB'}`;
  }

  // ---------- your video: parts and speeds ----------
  const SPEEDS = [0.25, 0.5, 1, 2, 4, 8, 16, 32];
  const spName = v => v === 1 ? 'Normal' : v === 0.25 ? '¼× slow' : v === 0.5 ? '½× slow' : v + '× fast';
  const spBadge = v => v === 0.25 ? '¼×' : v === 0.5 ? '½×' : v + '×';
  const MINPART = 0.2;
  function segDur(g) { return (g.b - g.a) / g.speed; }
  function curSeg() { const g = st.sel != null ? st.segs[st.sel] : null; return g || null; }
  function addSeg() {
    if (!st.clip) return;
    saveClip();
    const end = timelineEnd();
    let a = st.t, b = Math.min(end, a + 5);
    if (b - a < 1) { b = end; a = Math.max(0, b - 5); }
    const g = { clip: st.clip, a, b, speed: 1 };
    const at = st.sel != null ? st.sel + 1 : st.segs.length;
    st.segs.splice(at, 0, g);
    st.sel = at;
    refreshParts(g);
    toast('Part added. Drag the orange handles on the timeline, or use Start here and End here, to choose where it starts and ends.');
  }
  function selectSeg(i) {
    st.sel = i;
    const g = st.segs[i];
    (async () => { if (g.clip !== st.clip) await switchClip(g.clip); updateStory(); updateMarks(); seekTo(g.a); })();
  }
  function setEdge(which, t) {
    const g = curSeg(); if (!g || g.clip !== st.clip) return;
    const end = timelineEnd(), len = g.b - g.a;
    t = Math.max(0, Math.min(end, t));
    if (which === 'a') { g.a = t; if (g.b - g.a < MINPART) g.b = Math.min(end, g.a + Math.max(len, MINPART)); if (g.b - g.a < MINPART) g.a = Math.max(0, g.b - MINPART); }
    else { g.b = t; if (g.b - g.a < MINPART) g.a = Math.max(0, g.b - Math.max(len, MINPART)); if (g.b - g.a < MINPART) g.b = Math.min(end, g.a + MINPART); }
    refreshParts(g);
  }
  function moveSeg(from, to) {
    const L = st.segs; if (to < 0 || to >= L.length || from === to) return;
    const [g] = L.splice(from, 1); L.splice(to, 0, g);
    st.sel = to; refreshParts();
  }
  function deleteSeg(i) {
    st.segs.splice(i, 1);
    st.sel = st.segs.length ? Math.min(i, st.segs.length - 1) : null;
    if (st.sel != null && st.segs[st.sel].clip !== st.clip) st.sel = null;
    refreshParts();
  }
  function refreshParts(thumbFor) { updateStory(); updateMarks(); if (thumbFor) wantThumb(thumbFor); }
  function updateStory() {
    const L = st.segs, multi = st.clips.length > 1;
    const total = L.reduce((n, g) => n + segDur(g), 0);
    const cards = L.map((g, i) => `<button class="card${i === st.sel ? ' sel' : ''}" draggable="true" data-i="${i}" title="Part ${i + 1}. Click to change it, drag to move it.">` +
      (g.thumb ? `<img src="${g.thumb}" alt="">` : '<span class="ph"></span>') +
      `<span class="num">${i + 1}</span>${g.speed !== 1 ? `<span class="badge">${spBadge(g.speed)}</span>` : ''}` +
      `<span class="meta"><b>${fmt(segDur(g))}</b>${multi ? `<span class="rec">${esc(g.clip.label)}</span>` : ''}<span class="rec">${fmt(g.a)} to ${fmt(g.b)}</span></span></button>`).join('');
    const empty = L.length ? '' : '<div class="empty">Your video is empty. Find a moment you like and click <b>Add a part</b>. Until you add parts, Export saves the whole recording.</div>';
    $('cards').innerHTML = empty + cards +
      `<button class="card add" id="b-addseg" title="Add a 5-second part starting where the video is now (I)"><b>+</b>Add a part<span class="small" id="add-at">starting at ${fmt(st.t)}</span></button>`;
    $('segtotal').textContent = L.length ? `${L.length} part${L.length > 1 ? 's' : ''} · ${fmt(total)}` : '';
    $('b-segplay').hidden = !L.length;
    const g = curSeg();
    $('segedit').hidden = !g;
    if (g) {
      const i = st.sel;
      $('sel-title').textContent = `Part ${i + 1} of ${L.length}` + (multi ? ` · ${g.clip.label}` : '');
      $('sel-a').textContent = fmt(g.a); $('sel-b').textContent = fmt(g.b);
      $('sel-len').textContent = fmt(g.b - g.a) + (g.speed !== 1 ? ` → ${fmt(segDur(g))} at ${spBadge(g.speed)}` : '');
      $('sel-speed').innerHTML = SPEEDS.map(v => `<button data-sp="${v}" class="${v === g.speed ? 'on' : ''}" title="${v === 1 ? 'Normal speed' : v < 1 ? 'Slow motion' : 'Faster (timelapse)'}">${spName(v)}</button>`).join('');
      $('sel-left').disabled = i === 0; $('sel-right').disabled = i === L.length - 1;
      const here = g.clip === st.clip;
      $('sel-seta').disabled = $('sel-setb').disabled = !here;
    }
    estimate();
    $('b-export').textContent = L.length ? `Export your video (${L.length} part${L.length > 1 ? 's' : ''}, ${fmt(total)})` : (st.full ? `Export the whole recording (${fmt(timelineEnd())})` : 'Export MP4');
  }
  let toastT = 0;
  function toast(msg) { const el = $('toast'); el.textContent = msg; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { el.hidden = true; }, 6000); }

  // Small pictures for the part cards, made one at a time in the background
  const thumbQ = []; let thumbBusy = false, thumbR = null;
  function wantThumb(g) { if (!thumbQ.includes(g)) thumbQ.push(g); runThumbs(); }
  async function runThumbs() {
    if (thumbBusy) return; thumbBusy = true;
    try {
      while (thumbQ.length) {
        if (st.exporting || editPlaying || st.playing) { await sleep(400); continue; }
        await sleep(150); // let a drag settle
        const g = thumbQ.shift();
        if (!st.segs.includes(g)) continue;
        const key = [g.clip.id, g.a.toFixed(2), st.stab, g.clip.lensFov, st.colorMatch].join(':');
        if (g.thumbKey === key) continue;
        if (!thumbR) thumbR = new Renderer(new OffscreenCanvas(292, 164));
        const r = new Reader(g.clip.preview || g.clip.full, g.a);
        let f = null;
        try { f = await r.next(); } catch (e) { f = null; } finally { r.close(); }
        if (!f) continue;
        thumbR.upload(st.swap && f.frames.length > 1 ? [f.frames[1], f.frames[0]] : f.frames); f.frames.forEach(x => x.close());
        drawState(thumbR, 'look', clipView(g.clip, g.a), g.clip, f.ts / 1e6);
        const blob = await thumbR.canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
        if (g.thumb) URL.revokeObjectURL(g.thumb);
        g.thumb = URL.createObjectURL(blob); g.thumbKey = key;
        updateStory();
      }
    } finally { thumbBusy = false; }
  }
  function exportSegs() {
    saveClip();
    if (st.segs.length) return st.segs.slice();
    return [{ clip: st.clip, a: 0, b: Math.min(st.full.duration, timelineEnd()), speed: 1 }];
  }

  /* Walks the output frames of a list of parts. For each output frame it makes sure the right source frame
     is in renderer r, then calls frame(seg, sourceSeconds, outIndex). Faster parts skip source frames,
     slow motion shows each source frame for longer. */
  async function runEdit(segs, o) {
    let out = 0;
    for (const seg of segs) {
      const src = o.pick(seg.clip), sp = seg.speed;
      const n = Math.max(1, Math.round((seg.b - seg.a) / sp * o.F));
      const reader = new Reader(src, seg.a, seg.b + 1);
      let held = null, next = null, up = null;
      const close = f => { if (f && f.frames) { f.frames.forEach(x => x.close()); f.frames = null; } };
      try {
        next = await reader.next();
        for (let k = 0; k < n; k++) {
          if (o.stop && o.stop()) return out;
          const target = seg.a + k * sp / o.F;
          while (next && next.ts / 1e6 <= target + 0.25 / src.fps) { close(held); held = next; next = await reader.next(); }
          if (!held) { if (!next) break; held = next; next = await reader.next(); }
          if (up !== held) {
            const fr = st.swap && held.frames.length > 1 ? [held.frames[1], held.frames[0]] : held.frames;
            o.r.upload(fr); close(held); up = held;
          }
          await o.frame(seg, held.ts / 1e6, out); out++;
        }
      } finally { reader.close(); close(held); close(next); }
    }
    return out;
  }

  function clipView(c, t) {
    if (c.kfs.length) return viewAt(t, c.kfs);
    return c === st.clip ? curView() : pickView(c.view || VIEW0);
  }
  // ---------- play your video (preview of all the parts) ----------
  let editPlaying = false;
  async function playEdit() {
    if (editPlaying) { editPlaying = false; return; }
    if (!st.segs.length) return;
    pause(); while (st.playing || seekBusy) await sleep(10);
    saveClip();
    editPlaying = true; st.playing = true; $('b-segplay').textContent = 'Stop';
    const F = st.segs[0].clip.full.fps, t0 = performance.now(), total = st.segs.reduce((n, g) => n + segDur(g), 0);
    let skipped = 0;
    try {
      await runEdit(st.segs, {
        r: ren, F, stop: () => !editPlaying,
        pick: c => (c.preview && c.usePreview) ? c.preview : c.full,
        frame: async (seg, srcSec, k) => {
          const due = t0 + k * 1000 / F, wait = due - performance.now();
          if (wait > 0) await sleep(wait);
          else if (wait < -60 && skipped < 8) { skipped++; return; }
          skipped = 0;
          const v = clipView(seg.clip, srcSec);
          drawState(ren, st.mode === 'raw' ? 'look' : st.mode, v, seg.clip, srcSec);
          $('time').textContent = `Your video ${fmt(k / F)} / ${fmt(total)} · part ${st.segs.indexOf(seg) + 1} of ${st.segs.length}${seg.speed !== 1 ? ' · ' + seg.speed + '×' : ''}`;
        }
      });
    } catch (e) { showErr($('err'), 'Playback stopped: ' + (e.message || e)); }
    editPlaying = false; st.playing = false; $('b-segplay').textContent = 'Play your video';
    seekTo(st.t);
  }

  // ---------- export ----------
  let cancelExport = false;
  function exportName(p, segs) {
    const f = segs[0].clip.full.files[0].name;
    const base = f.replace(/_\d\d_\d{3}\.[a-z0-9]+$/i, '').replace(/\.[a-z0-9]+$/i, '');
    return base + (segs.length > 1 ? '-edit' : '') + '-' + p.tag + '-' + p.label.replace(/[^0-9a-z]+/gi, '').toLowerCase() + (p.codec === 'hevc' ? '-h265' : '') + '.mp4';
  }
  // Silent AAC-LC frames (1024 samples), for faster or slower parts
  const SILENT = { 1: Uint8Array.from([0x01, 0x18, 0x20, 0x07]), 2: Uint8Array.from([0x21, 0x10, 0x04, 0x60, 0x8c, 0x1c]) };
  function audioPlan(segs) {
    // Sound is copied as it is, so every part's sound must be the same kind (it is, from one camera)
    const tracks = segs.map(g => g.clip.full.audio);
    const t0 = tracks.find(Boolean);
    if (!t0 || !/^mp4a/.test(t0.format) || !SILENT[t0.channels]) return null;
    const key = x => x ? Array.from(x.stsdRaw).join() : '';
    if (tracks.some(t => t && key(t) !== key(t0))) return null;
    if (tracks.some(t => !t) && !SILENT[t0.channels]) return null;
    return t0;
  }
  async function doExport() {
    if (st.exporting || !st.src) return;
    const segs = exportSegs();
    const p = exportSettings(), F = p.fps;
    const name = exportName(p, segs);
    const cfg = await pickEncoder(p);
    if (!cfg) { showErr($('err'), `This browser can't make an ${p.codec === 'hevc' ? 'H.265' : 'H.264'} video at ${p.w} × ${p.h}${p.fps > 31 ? ' and ' + Math.round(p.fps) + ' fps' : ''}. Try a smaller size${p.codec === 'hevc' ? ' or H.264' : ''}.`); return; }
    // Save straight to a file where the browser allows it (Chrome, Edge), so long exports don't fill memory
    let writable = null;
    if (window.showSaveFilePicker) {
      try {
        const h = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: 'MP4 video', accept: { 'video/mp4': ['.mp4'] } }] });
        writable = await h.createWritable();
      } catch (e) {
        if (e && e.name === 'AbortError') return; // the visitor closed the save window
        console.warn('Saving to a file is not available here; keeping the export in memory.', e); writable = null;
      }
    }
    pause(); editPlaying = false; while (seekBusy || st.playing) await sleep(20);
    st.exporting = true; cancelExport = false;
    $('xprog').hidden = false; $('b-export').disabled = true; showErr($('err'), '');
    const atrack = $('x-audio').checked ? audioPlan(segs) : null;
    const sink = writable ? { write: (bytes, position) => writable.write({ type: 'write', position, data: bytes }), close: () => writable.close() } : null;
    const writer = new Writer({ width: p.w, height: p.h, fps: F, spherical: p.mode === 'flat', codec: p.codec,
      audio: atrack ? { stsdRaw: atrack.stsdRaw, timescale: atrack.timescale } : null }, sink);
    let encErr = null;
    const encoder = new VideoEncoder({ output: (c, m) => writer.addVideo(c, m), error: e => { encErr = e; } });
    encoder.configure(cfg);
    const off = new OffscreenCanvas(p.w, p.h);
    const r2 = new Renderer(off);
    const total = segs.reduce((n, g) => n + Math.max(1, Math.round(segDur(g) * F)), 0);
    const started = performance.now();
    let n = 0, done = false;
    try {
      n = await runEdit(segs, {
        r: r2, F, pick: c => c.full, stop: () => cancelExport,
        frame: async (seg, srcSec, k) => {
          if (encErr) throw encErr;
          drawState(r2, p.mode, p.mode === 'look' ? clipView(seg.clip, srcSec) : { yaw: 0, pitch: 0, fov: 90 }, seg.clip, srcSec);
          const vf = new VideoFrame(off, { timestamp: Math.round(k * 1e6 / F), duration: Math.round(1e6 / F) });
          while (encoder.encodeQueueSize > 3) await new Promise(res => encoder.addEventListener('dequeue', res, { once: true }));
          encoder.encode(vf, { keyFrame: k % Math.max(1, Math.round(F * 2)) === 0 });
          vf.close();
          await writer.drain();
          if (k % 5 === 4) {
            const el = (performance.now() - started) / 1000, pct = Math.min(1, (k + 1) / total);
            $('xbar').style.width = (pct * 100).toFixed(1) + '%';
            $('xtext').textContent = `Frame ${k + 1} of ${total} · ${((k + 1) / el).toFixed(1)} frames a second` + (pct > 0.02 ? ` · about ${fmt(el / pct - el)} left` : '');
          }
        }
      });
      if (cancelExport) throw new Error('cancel');
      await encoder.flush();
      if (encErr) throw encErr;
      if (atrack) {
        // Sound for each part: copied for normal-speed parts, silence for faster or slower ones,
        // kept level with the video at the end of every part.
        const sil = SILENT[atrack.channels];
        let vT = 0, aT = 0;
        for (const seg of segs) {
          vT += Math.max(1, Math.round(segDur(seg) * F)) / F;
          const t = seg.clip.full.audio;
          if (seg.speed === 1 && t) {
            const ts = t.timescale;
            let i = 0; while (i < t.count && t.cts[i] + t.durs[i] / 2 < seg.a * ts) i++;
            while (aT < vT - 512 / atrack.sampleRate) {
              if (cancelExport) throw new Error('cancel');
              if (i < t.count) { writer.addAudio(await D.readSample(t, i), t.durs[i]); aT += t.durs[i] / ts; i++; }
              else { writer.addAudio(sil, 1024); aT += 1024 / atrack.timescale; }
              if (i % 200 === 0) await writer.drain();
            }
          } else {
            while (aT < vT - 512 / atrack.sampleRate) { writer.addAudio(sil, 1024); aT += 1024 / atrack.timescale; }
          }
        }
      }
      const blob = await writer.finish();
      done = true;
      const secs = (performance.now() - started) / 1000;
      if (blob) {
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a'); link.href = url; link.download = name; document.body.appendChild(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      }
      window.__lastExport = { blob, name, frames: n, seconds: secs, bytes: writer.pos, toFile: !blob, audio: !!atrack };
      $('xtext').textContent = `${blob ? 'Downloaded' : 'Saved'} ${name}: ${fmt(n / F)}, ${(writer.pos / 1e6).toFixed(1)} MB, in ${fmt(secs)}.` +
        (!atrack && $('x-audio').checked ? ' (No sound: these parts have no sound track the export can copy.)' : '');
      $('xbar').style.width = '100%';
    } catch (e) {
      if (e.message === 'cancel') $('xtext').textContent = 'Export canceled.';
      else { console.error(e); showErr($('err'), 'Export stopped: ' + (e.message || e)); $('xtext').textContent = ''; }
    } finally {
      try { if (encoder.state !== 'closed') encoder.close(); } catch (e) {}
      if (writable && !done) { try { await writable.abort(); } catch (e) {} }
      st.exporting = false; $('b-export').disabled = false;
      const lose = r2.gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext();
    }
  }

  // ---------- projects (used by the desktop app: engine/desktop.js) ----------
  // A project is the edit as plain JSON: each recording's files, keyframes and lens settings,
  // the parts, and the shared settings. Files are given as {path, name} (path in the desktop app).
  function getProject() {
    saveClip();
    const fileRef = f => ({ path: f.path || null, name: f.name, size: f.size });
    return {
      app: 'Open 360', version: 1,
      clips: st.clips.map(c => ({
        key: c.key, label: c.label, files: (c.recFiles || []).map(fileRef),
        kfs: c.kfs.map(k => Object.assign({}, k)), t: c.t, usePreview: c.usePreview, view: c.view || null,
        lensFov: c.lensFov, lensAuto: c.lensAuto
      })),
      current: st.clips.indexOf(st.clip),
      segs: st.segs.map(g => ({ clip: st.clips.indexOf(g.clip), a: g.a, b: g.b, speed: g.speed })),
      settings: {
        stab: st.stab, stabSmooth: st.stabSmooth, straighten: Object.assign({}, st.straighten), colorMatch: st.colorMatch,
        swap: st.swap, mode: st.mode, sound: st.sound,
        export: { shape: $('x-shape').value, size: $('x-size').value, quality: $('x-quality').value, fps: $('x-fps').value, codec: $('x-codec').value, audio: $('x-audio').checked }
      }
    };
  }
  // filesFor(clip) gives the File-like objects for a saved clip. Returns a list of problems.
  async function loadProject(p, filesFor) {
    const problems = [], clips = [];
    for (const c of p.clips) {
      const files = filesFor(c);
      const found = groupRecordings(files);
      const rec = found.find(r => r.key === c.key) || found[0];
      if (!rec) { problems.push(`${c.label}: its video files weren't found.`); clips.push(null); continue; }
      const n = st.clips.length;
      await openRecording(rec);
      if (st.clips.length === n) { problems.push(`${c.label}: ${$('openerr').textContent || "couldn't be opened."}`); clips.push(null); continue; }
      const clip = st.clips[n];
      clip.kfs = (c.kfs || []).map(k => Object.assign({}, k));
      clip.t = c.t || 0; clip.view = c.view || null; clip.usePreview = !!(c.usePreview && clip.preview);
      if (c.lensAuto === false) { clip.lensAuto = false; clip.lensFov = c.lensFov; }
      await switchClip(clip);
      clips.push(clip);
    }
    const s = p.settings || {};
    if (s.stab) st.stab = s.stab;
    if (s.stabSmooth) { st.stabSmooth = s.stabSmooth; $('stab-sm').value = s.stabSmooth; }
    if (s.straighten) for (const k of ['turn', 'tilt', 'roll']) { st.straighten[k] = +s.straighten[k] || 0; $('s-' + k).value = st.straighten[k]; }
    if (s.colorMatch != null) { st.colorMatch = !!s.colorMatch; $('l-match').checked = st.colorMatch; }
    if (s.swap != null) { st.swap = !!s.swap; $('l-swap').checked = st.swap; }
    if (s.sound != null) { st.sound = !!s.sound; soundLabel(); if (st.aud) st.aud.setVolume(st.sound ? 1 : 0); }
    if (s.mode) $$mode(s.mode);
    st.segs = (p.segs || []).filter(g => clips[g.clip]).map(g => ({ clip: clips[g.clip], a: g.a, b: g.b, speed: g.speed || 1 }));
    st.sel = null;
    const x = s.export;
    if (x && SHAPES[x.shape]) {
      $('x-shape').value = x.shape; await updateExportUi(true);
      if ([...$('x-size').options].some(o => o.value === x.size)) $('x-size').value = x.size;
      for (const [id, v] of [['x-quality', x.quality], ['x-fps', x.fps], ['x-codec', x.codec]]) if (v != null && [...$(id).options].some(o => o.value === v)) $(id).value = v;
      $('x-audio').checked = x.audio !== false;
      await updateExportUi(false);
    }
    const cur = clips[p.current] || clips.find(Boolean);
    if (cur) await switchClip(cur);
    if (st.clip) stabUi(st.clip.motionState, st.clip.motionModel);
    refreshParts(); st.segs.forEach(wantThumb); redraw();
    return problems;
  }

  // ---------- events ----------
  $('files').addEventListener('change', e => { openFiles(e.target.files); e.target.value = ''; });
  $('folder').addEventListener('change', e => { openFiles(e.target.files); e.target.value = ''; });
  $('reclist').addEventListener('click', e => { const i = e.target.dataset.rec; if (i != null) openRecording(recs[+i]); });
  $('b-back').onclick = () => { pause(); editPlaying = false; saveClip(); $('ed').hidden = true; $('start').hidden = false; $('b-back').hidden = true; $('back-ed').hidden = !st.clip; };
  $('back-ed').onclick = () => { $('start').hidden = true; $('ed').hidden = false; $('b-back').hidden = false; };
  $('pv-fast').onclick = () => setPreview(true);
  $('pv-full').onclick = () => setPreview(false);
  const soundLabel = () => { $('b-sound').textContent = st.sound ? 'Sound on' : 'Sound off'; $('b-sound').classList.toggle('on', !st.sound); };
  $('b-sound').onclick = () => { st.sound = !st.sound; soundLabel(); if (st.aud) st.aud.setVolume(st.sound ? 1 : 0); };
  document.addEventListener('dragover', e => e.preventDefault());
  document.addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer.files.length) openFiles(e.dataTransfer.files); });
  $('b-play').onclick = () => st.playing ? pause() : play();
  const step = d => { pause(); seekTo(st.t + d / st.src.fps); };
  $('b-prev').onclick = () => step(-1);
  $('b-next').onclick = () => step(1);
  $('seek').addEventListener('input', e => { pause(); seekTo(+e.target.value); });
  function $$mode(m) { const b = document.querySelector(`[data-mode=${m}]`); if (b) b.click(); }
  document.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => {
    st.mode = b.dataset.mode;
    document.querySelectorAll('[data-mode]').forEach(x => x.classList.toggle('on', x === b));
    $('hint').textContent = { look: 'Drag to look around. Scroll to zoom.', flat: 'The whole 360 view, as a 360 export will look.', planet: 'Drag to spin the planet. Scroll to zoom.', raw: 'The two lenses as the camera recorded them.' }[st.mode];
    redraw();
  });
  $('b-kf').onclick = addKf;
  $('b-segplay').onclick = playEdit;
  $('clipsel').addEventListener('change', e => { const c = st.clips.find(x => x.id === +e.target.value); if (c) switchClip(c); });
  $('cards').addEventListener('click', e => {
    const c = e.target.closest('.card'); if (!c) return;
    if (c.id === 'b-addseg') addSeg(); else selectSeg(+c.dataset.i);
  });
  let dragFrom = null;
  $('cards').addEventListener('dragstart', e => { const c = e.target.closest('.card[data-i]'); if (!c) return; dragFrom = +c.dataset.i; c.classList.add('drag'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(dragFrom)); });
  $('cards').addEventListener('dragover', e => { const c = e.target.closest('.card[data-i]'); if (dragFrom == null || !c) return; e.preventDefault(); document.querySelectorAll('.card.over').forEach(x => x.classList.remove('over')); c.classList.add('over'); });
  $('cards').addEventListener('drop', e => { const c = e.target.closest('.card[data-i]'); if (dragFrom == null || !c) return; e.preventDefault(); const f = dragFrom; dragFrom = null; moveSeg(f, +c.dataset.i); });
  $('cards').addEventListener('dragend', () => { dragFrom = null; updateStory(); });
  $('sel-seta').onclick = () => setEdge('a', st.t);
  $('sel-setb').onclick = () => setEdge('b', st.t);
  $('sel-left').onclick = () => moveSeg(st.sel, st.sel - 1);
  $('sel-right').onclick = () => moveSeg(st.sel, st.sel + 1);
  $('sel-del').onclick = () => { if (st.sel != null) deleteSeg(st.sel); };
  $('sel-speed').addEventListener('click', e => { const v = e.target.dataset.sp; const g = curSeg(); if (v != null && g) { g.speed = +v; refreshParts(); } });
  // drag the part's ends on the timeline
  for (const [id, which] of [['hA', 'a'], ['hB', 'b']]) {
    const h = $(id);
    h.addEventListener('pointerdown', e => {
      e.preventDefault(); e.stopPropagation(); h.setPointerCapture(e.pointerId); pause();
      const box = $('seek').getBoundingClientRect(), d = timelineEnd();
      const move = ev => { const t = (ev.clientX - box.left) / box.width * d; setEdge(which, t); const g = curSeg(); if (g) seekTo(which === 'a' ? g.a : Math.max(g.a, g.b - 0.5 / st.src.fps)); };
      const up = () => { h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up); const g = curSeg(); if (g) wantThumb(g); };
      h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
    });
  }
  updateStory();
  $('kflist').addEventListener('click', e => {
    const d = e.target.dataset;
    if (d.kgo != null) selectKf(+d.kgo);
    else if (d.kdel != null) { st.kfs.splice(+d.kdel, 1); if (st.kSel === +d.kdel) st.kSel = null; else if (st.kSel > +d.kdel) st.kSel--; updateMarks(); segThumbsFor(st.clip); redraw(); }
  });
  $('kflist').addEventListener('change', e => { const i = e.target.dataset.kease; if (i != null) { st.kfs[+i].ease = e.target.value; updateKfUi(); segThumbsFor(st.clip); } });
  $('kf-move').onclick = () => { if (st.kSel != null) { moveKf(st.kSel, st.t); setView(viewAt(st.t)); redraw(); } };
  $('kf-go').onclick = () => { if (st.kSel != null) selectKf(st.kSel); };
  document.querySelectorAll('[data-vp]').forEach(b => b.onclick = () => applyPreset(b.dataset.vp));
  $('v-proj').addEventListener('input', e => { if (st.mode !== 'look') $$mode('look'); st.proj = +e.target.value; st.fov = Math.min(st.fov, Renderer.maxFov(st.proj)); viewChanged(); });
  $('v-ball').addEventListener('input', e => { if (st.mode !== 'look') $$mode('look'); st.ball = +e.target.value; viewChanged(); });
  $('v-fov').addEventListener('input', e => { st.fov = +e.target.value; viewChanged(); });
  // the curve lane: click to jump, drag a diamond to move that keyframe in time
  $('kflane').addEventListener('pointerdown', e => {
    const cv = $('kflane'), box = cv.getBoundingClientRect(), d = timelineEnd();
    const tAt = x => Math.max(0, Math.min(d, (x - box.left) / box.width * d));
    let hit = -1, best = 9;
    st.kfs.forEach((k, i) => { const dx = Math.abs(box.left + k.t / d * box.width - e.clientX); if (dx < best) { best = dx; hit = i; } });
    pause();
    if (hit < 0) { seekTo(tAt(e.clientX)); return; }
    st.kSel = hit; cv.setPointerCapture(e.pointerId);
    const x0 = e.clientX; let moved = false;
    const move = ev => { if (Math.abs(ev.clientX - x0) > 3) moved = true; if (moved) { moveKf(hit, tAt(ev.clientX)); redraw(); } };
    const up = () => { cv.removeEventListener('pointermove', move); cv.removeEventListener('pointerup', up); seekTo(st.kfs[hit].t).then(updateKfUi); };
    cv.addEventListener('pointermove', move); cv.addEventListener('pointerup', up);
    updateKfUi();
  });
  for (const k of ['turn', 'tilt', 'roll']) $('s-' + k).addEventListener('input', e => { st.straighten[k] = +e.target.value; redraw(); });
  $('b-level').onclick = () => { for (const k of ['turn', 'tilt', 'roll']) { st.straighten[k] = 0; $('s-' + k).value = 0; } redraw(); };
  $('l-fov').addEventListener('input', e => { const c = st.clip; if (!c) return; c.lensFov = +e.target.value; c.lensAuto = false; lensUi(); redraw(); });
  $('l-fov').addEventListener('change', () => st.segs.filter(g => g.clip === st.clip).forEach(wantThumb));
  $('l-auto').addEventListener('change', e => { const c = st.clip; if (!c) return; c.lensAuto = e.target.checked; if (c.lensAuto) { if (c.fitInfo) { c.lensFov = c.fitInfo.best; lensUi(); redraw(); } else fitLens(c); } else lensUi(); });
  $('l-match').addEventListener('change', e => { st.colorMatch = e.target.checked; redraw(); st.segs.forEach(wantThumb); });
  $('l-swap').addEventListener('change', e => { st.swap = e.target.checked; seekTo(st.t); });
  $('b-export').onclick = doExport;
  $('x-shape').innerHTML = Object.entries(SHAPES).map(([k, v]) => `<option value="${k}">${v.name}</option>`).join('');
  $('x-shape').addEventListener('change', () => updateExportUi(true));
  $('x-codec').addEventListener('change', () => updateExportUi(false));
  $('x-fps').addEventListener('change', () => updateExportUi(false));
  for (const id of ['x-size', 'x-quality', 'x-audio']) $(id).addEventListener('change', estimate);
  updateExportUi(true);
  document.querySelectorAll('[data-stab]').forEach(b => b.onclick = () => { st.stab = b.dataset.stab; stabUi('ok'); redraw(); st.segs.forEach(wantThumb); });
  $('stab-sm').addEventListener('input', e => { st.stabSmooth = +e.target.value; $('stab-sm').title = 'Follows your turns over about ' + st.stabSmooth.toFixed(1) + ' seconds'; redraw(); });
  $('b-cancel').onclick = () => { cancelExport = true; };

  // drag to look
  const cv = $('cv'); let drag = null;
  cv.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, yaw: st.yaw, pitch: st.pitch }; cv.setPointerCapture(e.pointerId); });
  cv.addEventListener('pointermove', e => {
    if (!drag) return;
    const k = st.fov / cv.getBoundingClientRect().height;
    if (st.proj > 0.5 || st.ball > 0.5) { st.yaw = drag.yaw - (e.clientX - drag.x) * 0.3; st.pitch = Math.max(-90, Math.min(90, drag.pitch + (e.clientY - drag.y) * 0.2)); }
    else { st.yaw = drag.yaw - (e.clientX - drag.x) * Math.min(k, 0.3); st.pitch = Math.max(-90, Math.min(90, drag.pitch + (e.clientY - drag.y) * Math.min(k, 0.3))); }
    viewChanged();
  });
  cv.addEventListener('pointerup', () => { drag = null; });
  cv.addEventListener('wheel', e => { e.preventDefault(); st.fov = Math.max(20, Math.min(Renderer.maxFov(st.proj), st.fov * Math.exp(e.deltaY * 0.001))); viewChanged(); }, { passive: false });
  document.addEventListener('keydown', e => {
    if (!st.src || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && e.target.type !== 'range') return;
    if (e.key === ' ') { e.preventDefault(); st.playing ? pause() : play(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
    else if (e.key === 'i' || e.key === 'I') { const g = curSeg(); if (g && g.clip === st.clip) setEdge('a', st.t); else addSeg(); }
    else if (e.key === 'o' || e.key === 'O') { const g = curSeg(); if (g && g.clip === st.clip) setEdge('b', st.t); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && curSeg() && e.target.tagName !== 'INPUT') deleteSeg(st.sel);
    else if (e.key === 'k' || e.key === 'K') addKf();
    else if (e.key === 'm' || e.key === 'M') $('b-sound').click();
  });
  window.__360api = { viewAt, selectKf, moveKf, applyPreset, viewChanged, ren: () => ren, fitLens, addSeg, selectSeg, setEdge, moveSeg, deleteSeg, playEdit, switchClip, stabAt, openFiles, openRecording, getProject, loadProject, seekTo, play, pause, doExport, addKf, redraw, setPreview };
})();
