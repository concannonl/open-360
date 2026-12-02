// Open 360: finding and describing Insta360 recordings on disk.
// Plain Node (no Electron), so it can be tested on its own: node tests/library.test.js
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

// Insta360 names: VID_20261101_080446_00_001.insv (lens 00/10, part 001), LRV_20261101_080446_01_001.lrv
const NAME = /(\d{8}_\d{6})_(\d\d)_(\d{3})\.(insv|lrv|mp4)$/i;
const VIDEO = /\.(insv|lrv|mp4)$/i;
const MAGIC = '8db42d694ccc418790edff439fe026bf';

function describe(p) {
  const name = path.basename(p), m = NAME.exec(name);
  const ext = path.extname(name).slice(1).toLowerCase();
  if (!m) return { path: p, name, rec: null, lens: name, part: 0, kind: ext === 'lrv' ? 'lrv' : 'main' };
  return { path: p, name, rec: m[1], lens: m[2], part: +m[3], kind: m[4].toLowerCase() === 'lrv' ? 'lrv' : 'main' };
}

// The date and time in an Insta360 name, as a Date (local time on the camera)
function recDate(key) {
  const m = /^(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)(\d\d)$/.exec(key || '');
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
}

async function stat(p) { try { return await fsp.stat(p); } catch (e) { return null; } }

// Add the other files of the same recordings that sit beside the chosen ones: the other
// parts (_002, _003…), the other lens (X3-style recordings) and the .lrv preview files.
async function withSiblings(paths) {
  const out = new Map();
  for (const p of paths) out.set(path.resolve(p), true);
  const byDir = new Map();
  for (const p of paths) {
    const d = describe(p);
    if (!d.rec) continue;
    const dir = path.dirname(path.resolve(p));
    if (!byDir.has(dir)) byDir.set(dir, new Set());
    byDir.get(dir).add(d.rec);
  }
  for (const [dir, keys] of byDir) {
    let names = [];
    try { names = await fsp.readdir(dir); } catch (e) { continue; }
    for (const n of names) {
      const d = describe(n);
      if (d.rec && keys.has(d.rec) && VIDEO.test(n)) out.set(path.join(dir, n), true);
    }
  }
  return [...out.keys()];
}

// Every video file in a folder and the folders inside it (a camera's DCIM folder, say).
async function scanFolder(dir, opts = {}) {
  const maxDepth = opts.maxDepth == null ? 4 : opts.maxDepth, limit = opts.limit || 5000;
  const found = [];
  async function walk(d, depth) {
    if (found.length >= limit) return;
    let ents = [];
    try { ents = await fsp.readdir(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      if (e.name.startsWith('.') || e.name.startsWith('$')) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < maxDepth && !/^(System Volume Information|node_modules)$/i.test(e.name)) await walk(p, depth + 1); }
      else if (e.isFile() && /\.(insv|lrv)$/i.test(e.name)) found.push(p);
      else if (e.isFile() && /\.mp4$/i.test(e.name) && NAME.test(e.name)) found.push(p);
      if (found.length >= limit) return;
    }
  }
  await walk(dir, 0);
  return found;
}

// Group files into recordings: one per folder and Insta360 date-time key.
// Files with other names each become a recording of their own.
async function group(paths) {
  const recs = new Map();
  for (const p of paths) {
    const d = describe(p), dir = path.dirname(p);
    const key = d.rec ? dir + '|' + d.rec : 'file|' + p;
    if (!recs.has(key)) recs.set(key, { id: key, key: d.rec || 'other', dir, date: recDate(d.rec), main: [], lrv: [] });
    const s = await stat(p);
    recs.get(key)[d.kind].push(Object.assign(d, { size: s ? s.size : 0, mtime: s ? s.mtimeMs : 0 }));
  }
  const list = [...recs.values()];
  for (const r of list) {
    for (const k of ['main', 'lrv']) r[k].sort((a, b) => a.lens.localeCompare(b.lens) || a.part - b.part);
    r.paths = r.main.concat(r.lrv).map(d => d.path);
    r.size = r.main.concat(r.lrv).reduce((n, d) => n + d.size, 0);
    r.parts = new Set(r.main.concat(r.lrv).map(d => d.part)).size;
    r.title = r.date ? null : path.basename(r.paths[0]);
    if (!r.date) { const s = r.main.concat(r.lrv)[0]; r.sortTime = s ? s.mtime : 0; } else r.sortTime = r.date.getTime();
  }
  // newest first, as a camera roll would show them
  return list.sort((a, b) => b.sortTime - a.sortTime);
}

// ---- reading small pieces of a file ----
async function readAt(fh, pos, len) {
  const b = Buffer.alloc(len);
  const { bytesRead } = await fh.read(b, 0, len, pos);
  return bytesRead === len ? b : b.subarray(0, bytesRead);
}

// The Insta360 trailer's record index: id → {start, size} (absolute file positions)
async function trailerRecords(fh, size) {
  if (size < 200) return null;
  const foot = await readAt(fh, size - 78, 78);
  if (foot.length < 78 || foot.subarray(46).toString('latin1') !== MAGIC) return null;
  const tlen = foot.readUInt32LE(38), tStart = size - tlen;
  const idxId = foot.readUInt16LE(0), idxLen = foot.readUInt32LE(2);
  if (idxId !== 0 || !idxLen || idxLen % 10 || idxLen > 4096) return null;
  const tab = await readAt(fh, size - 78 - idxLen, idxLen);
  const out = new Map();
  for (let i = 0; i + 10 <= tab.length; i += 10) {
    const id = tab.readUInt16LE(i), sz = tab.readUInt32LE(i + 2), off = tab.readUInt32LE(i + 6);
    if (sz && off + sz <= tlen) out.set(id, { start: tStart + off, size: sz });
  }
  return out;
}

// Top-level protobuf fields (the camera info record)
function protobuf(b) {
  const f = {}; let p = 0;
  const varint = () => { let n = 0, m = 1, x; do { x = b[p++]; n += (x & 127) * m; m *= 128; } while (x & 128 && p < b.length); return n; };
  while (p < b.length) {
    const key = varint(), fn = Math.floor(key / 8), wt = key & 7;
    if (wt === 0) f[fn] = varint();
    else if (wt === 1) { f[fn] = b.subarray(p, p + 8); p += 8; }
    else if (wt === 5) { f[fn] = b.subarray(p, p + 4); p += 4; }
    else if (wt === 2) { const n = varint(); f[fn] = b.subarray(p, p + n); p += n; }
    else break;
  }
  return f;
}

// Length of the video from the MP4's movie header (mvhd), in seconds
async function mp4Duration(fh, size) {
  let p = 0;
  while (p + 8 <= size) {
    const h = await readAt(fh, p, 16);
    if (h.length < 8) break;
    let bsize = h.readUInt32BE(0), hdr = 8;
    const type = h.toString('latin1', 4, 8);
    if (bsize === 1) { bsize = Number(h.readBigUInt64BE(8)); hdr = 16; } else if (bsize === 0) bsize = size - p;
    if (bsize < 8 || !/^[\x20-\x7e]{4}$/.test(type)) break;
    if (type === 'moov') {
      const b = await readAt(fh, p + hdr, Math.min(bsize - hdr, 4096));
      for (let q = 0; q + 8 <= b.length;) {
        const s = b.readUInt32BE(q), t = b.toString('latin1', q + 4, q + 8);
        if (t === 'mvhd') {
          const v = b[q + 8];
          const ts = v ? b.readUInt32BE(q + 28) : b.readUInt32BE(q + 20);
          const dur = v ? Number(b.readBigUInt64BE(q + 32)) : b.readUInt32BE(q + 24);
          return ts ? dur / ts : null;
        }
        if (s < 8) break; q += s;
      }
      return null;
    }
    p += bsize;
  }
  return null;
}

// The camera's own stitched preview picture (record 2): NV12, 1280 × 640 on the X5,
// after a 40-byte header (width at 16, height at 20). Returned scaled down as BGRA pixels.
async function thumbnail(fh, recs, maxW = 384) {
  const r = recs && recs.get(2);
  if (!r || r.size < 48) return null;
  const head = await readAt(fh, r.start, 40);
  const W = head.readUInt32LE(16), H = head.readUInt32LE(20);
  if (!W || !H || W > 8192 || H > 8192 || 40 + W * H * 1.5 !== r.size) return null;
  const d = await readAt(fh, r.start + 40, r.size - 40);
  const s = Math.max(1, Math.ceil(W / maxW)), w = Math.floor(W / s), h = Math.floor(H / s);
  const out = Buffer.alloc(w * h * 4), uv = W * H;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sx = x * s, sy = y * s;
    const Y = d[sy * W + sx], ci = uv + (sy >> 1) * W + (sx & ~1);
    const U = d[ci] - 128, V = d[ci + 1] - 128, o = (y * w + x) * 4;
    out[o] = clamp(Y + 1.772 * U); out[o + 1] = clamp(Y - 0.344 * U - 0.714 * V); out[o + 2] = clamp(Y + 1.402 * V); out[o + 3] = 255;
  }
  return { width: w, height: h, bgra: out };
}
const clamp = v => v < 0 ? 0 : v > 255 ? 255 : Math.round(v);

// What the recordings list shows: length, camera model and the preview picture.
async function recordingInfo(rec, opts = {}) {
  const info = { duration: 0, model: '', thumb: null };
  const files = rec.main.length ? rec.main : rec.lrv;
  // one lens's parts give the length
  const lens0 = files.filter(d => d.lens === files[0].lens);
  for (const [i, d] of lens0.entries()) {
    let fh;
    try {
      fh = await fsp.open(d.path, 'r');
      const size = (await fh.stat()).size;
      const dur = await mp4Duration(fh, size);
      if (dur) info.duration += dur;
      if (i === 0) {
        const recs = await trailerRecords(fh, size);
        if (recs && recs.has(257)) {
          const r = recs.get(257), pb = protobuf(await readAt(fh, r.start, Math.min(r.size, 65536)));
          if (pb[2] && pb[2].length) info.model = Buffer.from(pb[2]).toString('utf8');
        }
        if (opts.thumb !== false) info.thumb = await thumbnail(fh, recs, opts.thumbWidth);
      }
    } catch (e) { /* unreadable part: show what we have */ } finally { if (fh) await fh.close(); }
  }
  return info;
}

// Removable drives and mounted cards that look like a camera (a DCIM folder with Insta360 files)
async function cameraRoots(platform = process.platform) {
  const cands = [];
  if (platform === 'win32') {
    const sys = (process.env.SystemDrive || 'C:').toUpperCase()[0];
    for (let c = 68; c <= 90; c++) { const L = String.fromCharCode(c); if (L !== sys) cands.push(L + ':\\'); }
  } else if (platform === 'darwin') {
    try { for (const n of await fsp.readdir('/Volumes')) cands.push(path.join('/Volumes', n)); } catch (e) {}
  } else {
    const user = process.env.USER || '';
    for (const base of ['/media/' + user, '/run/media/' + user, '/media', '/mnt']) {
      try { for (const n of await fsp.readdir(base)) cands.push(path.join(base, n)); } catch (e) {}
    }
  }
  const out = [];
  await Promise.all(cands.map(async root => {
    const dcim = path.join(root, 'DCIM');
    const s = await stat(dcim);
    if (!s || !s.isDirectory()) return;
    const files = await scanFolder(dcim, { maxDepth: 2, limit: 2000 });
    if (files.length) out.push({ root, dcim, count: files.length });
  }));
  return out.sort((a, b) => a.root.localeCompare(b.root));
}

module.exports = { NAME, describe, recDate, withSiblings, scanFolder, group, recordingInfo, trailerRecords, thumbnail, mp4Duration, cameraRoots, protobuf };
