/* JFDI 360: random-access MP4 / INSV reader.
   Reads only the parts of the file it needs with File.slice, so 30+ GB files are fine. */
(function (G) {
  'use strict';

  async function readBytes(file, start, len) {
    // The desktop app's files read from disk by path (engine/desktop.js)
    if (file.readBytes) return file.readBytes(start, len);
    return new Uint8Array(await file.slice(start, start + len).arrayBuffer());
  }
  const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  const u16 = (b, o) => (b[o] << 8) | b[o + 1];
  const u64 = (b, o) => u32(b, o) * 4294967296 + u32(b, o + 4);
  const s32 = (b, o) => u32(b, o) | 0;
  const type4 = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

  // Walk the boxes inside b[start..end)
  function* boxes(b, start, end) {
    let p = start;
    while (p + 8 <= end) {
      let size = u32(b, p), hdr = 8;
      const type = type4(b, p + 4);
      if (size === 1) { size = u64(b, p + 8); hdr = 16; } else if (size === 0) size = end - p;
      if (size < hdr || p + size > end) break;
      yield { type, start: p, body: p + hdr, end: p + size };
      p += size;
    }
  }
  function child(b, box, type) {
    for (const c of boxes(b, box.body, box.end)) if (c.type === type) return c;
    return null;
  }
  function path(b, box, types) {
    let cur = box;
    for (const t of types) { cur = cur && child(b, cur, t); }
    return cur;
  }

  // Top-level box list without reading the media data
  async function topBoxes(file) {
    const out = []; let p = 0;
    while (p + 8 <= file.size) {
      const h = await readBytes(file, p, 16);
      let size = u32(h, 0), hdr = 8;
      const type = type4(h, 4);
      if (size === 1) { size = u64(h, 8); hdr = 16; } else if (size === 0) size = file.size - p;
      if (size < 8) break;
      if (!/^[\x20-\x7e]{4}$/.test(type)) break; // the Insta360 trailer follows the last box
      out.push({ type, start: p, size, hdr });
      p += size;
    }
    return out;
  }

  function hex2(n) { return n.toString(16).padStart(2, '0'); }

  function avcCodec(prefix, c) { return prefix + '.' + hex2(c[1]) + hex2(c[2]) + hex2(c[3]); }
  function hevcCodec(prefix, c) {
    const ps = c[1] >> 6, tier = (c[1] >> 5) & 1, pidc = c[1] & 31;
    const compat = u32(c, 2);
    let rev = 0;
    for (let i = 0; i < 32; i++) if (compat & (1 << i)) rev |= 1 << (31 - i);
    rev >>>= 0;
    const cons = Array.from(c.subarray(6, 12));
    while (cons.length && cons[cons.length - 1] === 0) cons.pop();
    return prefix + '.' + ['', 'A', 'B', 'C'][ps] + pidc + '.' + rev.toString(16).toUpperCase() + '.' +
      (tier ? 'H' : 'L') + c[12] + cons.map(x => '.' + x.toString(16).toUpperCase()).join('');
  }
  function vpCodec(c) { // vpcC full box
    const prof = c[4], lvl = c[5], depth = c[6] >> 4;
    return 'vp09.' + String(prof).padStart(2, '0') + '.' + String(lvl).padStart(2, '0') + '.' + String(depth).padStart(2, '0');
  }

  // AudioSpecificConfig from an esds box (MPEG-4 descriptors)
  function audioConfig(d) {
    let p = 0;
    const len = () => { let n = 0; for (let i = 0; i < 4; i++) { const x = d[p++]; n = (n << 7) | (x & 127); if (!(x & 128)) break; } return n; };
    while (p < d.length) {
      const tag = d[p++], n = len(), start = p;
      if (tag === 3) { p += 2; const fl = d[p++]; if (fl & 128) p += 2; if (fl & 64) p += 1 + d[p]; if (fl & 32) p += 2; continue; }
      if (tag === 4) { p += 13; continue; }
      if (tag === 5) return d.slice(start, start + n);
      p = start + n;
    }
    return null;
  }

  function parseTrak(b, trak) {
    const mdia = child(b, trak, 'mdia');
    const hdlr = child(b, mdia, 'hdlr');
    const handler = type4(b, hdlr.body + 8);
    const mdhd = child(b, mdia, 'mdhd');
    const v = b[mdhd.body];
    const timescale = v === 1 ? u32(b, mdhd.body + 20) : u32(b, mdhd.body + 12);
    const stbl = path(b, mdia, ['minf', 'stbl']);
    const stsd = child(b, stbl, 'stsd');
    const entry = [...boxes(b, stsd.body + 8, stsd.end)][0];
    const t = { handler, timescale, format: entry.type, stsdRaw: b.slice(stsd.start, stsd.end) };
    if (handler === 'vide') {
      t.width = u16(b, entry.body + 24); t.height = u16(b, entry.body + 26);
      for (const c of boxes(b, entry.body + 78, entry.end)) {
        const body = b.slice(c.body, c.end);
        if (c.type === 'avcC') { t.codec = avcCodec(entry.type, body); t.description = body; }
        else if (c.type === 'hvcC') { t.codec = hevcCodec(entry.type, body); t.description = body; }
        else if (c.type === 'vpcC') { t.codec = vpCodec(body); }
      }
    } else if (handler === 'soun') {
      t.channels = u16(b, entry.body + 16); t.sampleRate = u32(b, entry.body + 24) / 65536;
      for (const c of boxes(b, entry.body + 28, entry.end)) if (c.type === 'esds') {
        const asc = audioConfig(b.subarray(c.body + 4, c.end));
        if (asc && asc.length) { t.description = asc; t.codec = 'mp4a.40.' + (asc[0] >> 3); }
      }
    }
    // sample tables
    const sz = child(b, stbl, 'stsz'), z2 = child(b, stbl, 'stz2');
    let count, sizes;
    if (sz) {
      const fixed = u32(b, sz.body + 4); count = u32(b, sz.body + 8);
      sizes = new Uint32Array(count);
      for (let i = 0; i < count; i++) sizes[i] = fixed || u32(b, sz.body + 12 + i * 4);
    } else {
      const fs = b[z2.body + 7]; count = u32(b, z2.body + 8); sizes = new Uint32Array(count);
      for (let i = 0; i < count; i++) sizes[i] = fs === 16 ? u16(b, z2.body + 12 + i * 2) : b[z2.body + 12 + i];
    }
    // chunk offsets
    const co = child(b, stbl, 'stco'), c64 = child(b, stbl, 'co64');
    const cbox = co || c64, nch = u32(b, cbox.body + 4), chunks = new Float64Array(nch);
    for (let i = 0; i < nch; i++) chunks[i] = co ? u32(b, co.body + 8 + i * 4) : u64(b, c64.body + 8 + i * 8);
    // sample to chunk
    const stsc = child(b, stbl, 'stsc'), nsc = u32(b, stsc.body + 4);
    const offsets = new Float64Array(count);
    let s = 0;
    for (let e = 0; e < nsc; e++) {
      const first = u32(b, stsc.body + 8 + e * 12) - 1, per = u32(b, stsc.body + 12 + e * 12);
      const last = e + 1 < nsc ? u32(b, stsc.body + 8 + (e + 1) * 12) - 1 : nch;
      for (let ch = first; ch < last && s < count; ch++) {
        let off = chunks[ch];
        for (let k = 0; k < per && s < count; k++) { offsets[s] = off; off += sizes[s]; s++; }
      }
    }
    // decode times
    const dts = new Float64Array(count), durs = new Uint32Array(count);
    const stts = child(b, stbl, 'stts');
    let n = u32(b, stts.body + 4), i = 0, tcur = 0;
    for (let e = 0; e < n; e++) {
      const c = u32(b, stts.body + 8 + e * 8), d = u32(b, stts.body + 12 + e * 8);
      for (let k = 0; k < c && i < count; k++) { dts[i] = tcur; durs[i] = d; tcur += d; i++; }
    }
    const cts = Float64Array.from(dts);
    const ctts = child(b, stbl, 'ctts');
    if (ctts) {
      const ver = b[ctts.body]; n = u32(b, ctts.body + 4); i = 0;
      for (let e = 0; e < n; e++) {
        const c = u32(b, ctts.body + 8 + e * 8), o = ver ? s32(b, ctts.body + 12 + e * 8) : u32(b, ctts.body + 12 + e * 8);
        for (let k = 0; k < c && i < count; k++) { cts[i] += o; i++; }
      }
    }
    const key = new Uint8Array(count);
    const stss = child(b, stbl, 'stss');
    if (stss) { n = u32(b, stss.body + 4); for (let e = 0; e < n; e++) key[u32(b, stss.body + 8 + e * 4) - 1] = 1; }
    else key.fill(1);
    // edit list: a simple media-time shift
    let shift = 0;
    const elst = path(b, trak, ['edts', 'elst']);
    if (elst) {
      const ver = b[elst.body], ne = u32(b, elst.body + 4);
      for (let e = 0; e < ne; e++) {
        const mt = ver ? u64(b, elst.body + 8 + e * 20 + 8) : s32(b, elst.body + 8 + e * 12 + 4);
        if (mt >= 0 && mt < 4e15) { shift = mt; break; }
      }
    }
    if (shift) for (let k = 0; k < count; k++) cts[k] -= shift;
    Object.assign(t, { count, sizes, offsets, dts, cts, durs, key });
    t.duration = count ? (cts.reduce((m, x) => Math.max(m, x), 0) + durs[count - 1]) / timescale : 0;
    const sorted = Array.from(durs).sort((a, c) => a - c);
    t.fps = count ? timescale / (sorted[sorted.length >> 1] || 1) : 30;
    return t;
  }

  const MAGIC = '8db42d694ccc418790edff439fe026bf';

  // Insta360 calibration: "2_r_cx_cy_yaw_pitch_roll_r_cx_cy_yaw_pitch_roll_W_H_..."
  function findOffset(text) {
    const re = /(?:^|[^0-9.])(2_[-0-9.]+(?:_[-0-9.]+){13,})/g; let m;
    while ((m = re.exec(text))) {
      const p = m[1].split('_');
      if (p[1].indexOf('.000000') >= 0) continue; // the newer polynomial model; not used
      const v = p.map(Number);
      if (v.slice(0, 15).some(x => !isFinite(x))) continue;
      const W = v[13], H = v[14];
      if (!(W > 100 && H > 100)) continue;
      const lens = i => ({ r: v[1 + i * 6], cx: v[2 + i * 6], cy: v[3 + i * 6], yaw: v[4 + i * 6], pitch: v[5 + i * 6], roll: v[6 + i * 6] });
      return { W, H, lenses: [lens(0), lens(1)], raw: m[1] };
    }
    return null;
  }

  async function readTrailer(file) {
    if (file.size < 100) return null;
    const foot = await readBytes(file, file.size - 78, 78);
    if (String.fromCharCode.apply(null, foot.subarray(46)) !== MAGIC) return null;
    const tlen = (foot[38] | (foot[39] << 8) | (foot[40] << 16) | (foot[41] << 24)) >>> 0;
    const res = { length: tlen };
    const dec = new TextDecoder('latin1');
    const tStart = Math.max(0, file.size - tlen);
    // The calibration record sits near the end; read a little first, then the rest in pieces.
    const first = Math.min(tlen, 1 << 20);
    res.offset = findOffset(dec.decode(await readBytes(file, file.size - first, first)));
    let end = file.size - first + 4096;
    while (!res.offset && end > tStart + 4096) {
      const st = Math.max(tStart, end - (8 << 20));
      res.offset = findOffset(dec.decode(await readBytes(file, st, end - st)));
      end = st + 4096;
    }
    return res;
  }

  async function open(file) {
    const tops = await topBoxes(file);
    const mv = tops.find(t => t.type === 'moov');
    if (!mv) throw new Error('This file has no movie index (moov). It may be incomplete or still copying.');
    const b = await readBytes(file, mv.start, mv.size);
    const moov = { type: 'moov', start: 0, body: mv.hdr, end: mv.size };
    const tracks = [];
    for (const c of boxes(b, moov.body, moov.end)) if (c.type === 'trak') {
      try { tracks.push(parseTrak(b, c)); } catch (e) { console.warn('track skipped', e); }
    }
    const trailer = await readTrailer(file);
    return { file, name: file.name, tracks, trailer };
  }

  // Join the same track from consecutive files (the parts of a long recording) into one timeline.
  // parts: [{file, track}] in recording order.
  function concat(parts) {
    const t0 = parts[0].track, ts = t0.timescale;
    let count = 0; for (const p of parts) count += p.track.count;
    const o = Object.assign({}, t0, {
      files: parts.map(p => p.file), count,
      sizes: new Uint32Array(count), offsets: new Float64Array(count), dts: new Float64Array(count),
      cts: new Float64Array(count), durs: new Uint32Array(count), key: new Uint8Array(count),
      fileIdx: new Uint16Array(count), partStarts: []
    });
    let k = 0, base = 0, same = true;
    parts.forEach((p, fi) => {
      const t = p.track, sc = ts / t.timescale;
      if (fi && t0.description && t.description && t0.description.join() !== t.description.join()) same = false;
      o.partStarts.push(base / ts);
      for (let i = 0; i < t.count; i++, k++) {
        o.sizes[k] = t.sizes[i]; o.offsets[k] = t.offsets[i];
        o.dts[k] = base + t.dts[i] * sc; o.cts[k] = base + t.cts[i] * sc;
        o.durs[k] = Math.round(t.durs[i] * sc); o.key[k] = t.key[i]; o.fileIdx[k] = fi;
      }
      if (t.count) base += (t.dts[t.count - 1] + t.durs[t.count - 1]) * sc;
    });
    o.duration = base / ts;
    o.sameConfig = same;
    o.descs = parts.map(p => p.track.description);
    return o;
  }

  async function readSample(t, i) {
    const f = t.files ? t.files[t.fileIdx[i]] : t.file;
    return readBytes(f, t.offsets[i], t.sizes[i]);
  }

  G.JFDI360Demux = { open, readSample, readBytes, findOffset, concat };
})(typeof self !== 'undefined' ? self : this);
