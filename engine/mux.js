/* JFDI 360: a small MP4 writer for one H.264 video track and an optional
   copied audio track. Optional spherical (equirectangular) metadata, Spherical Video V2. */
(function (G) {
  'use strict';
  const enc = new TextEncoder();
  function u8(n) { return [n & 255]; }
  function u16(n) { return [(n >> 8) & 255, n & 255]; }
  function u32(n) { n = Math.max(0, Math.round(n)) >>> 0; return [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  function s32(n) { return u32((n | 0) >>> 0); }
  function u64(n) { const hi = Math.floor(n / 4294967296); return u32(hi).concat(u32(n - hi * 4294967296)); }
  function str(s) { return Array.from(enc.encode(s)); }
  function cat(parts) {
    let len = 0; for (const p of parts) len += p.length;
    const out = new Uint8Array(len); let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  function box(type, ...parts) {
    const body = cat(parts.map(p => p instanceof Uint8Array ? p : Uint8Array.from(p)));
    return cat([Uint8Array.from(u32(body.length + 8)), Uint8Array.from(str(type)), body]);
  }
  function full(type, v, flags, ...parts) { return box(type, [v, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255], ...parts); }
  const MATRIX = [].concat(u32(0x10000), u32(0), u32(0), u32(0), u32(0x10000), u32(0), u32(0), u32(0), u32(0x40000000));

  class Mp4Writer {
    constructor(o, sink) {
      // o: {width, height, fps, spherical, audio: {stsdRaw, timescale}}
      // sink (optional): {write(bytes, position) -> Promise, close() -> Promise}. Without one the file is kept in memory.
      this.o = o; this.sink = sink || null;
      this.q = Promise.resolve(); this.pending = 0; this.werr = null;
      this.parts = [];
      this.pos = 0;
      this.v = []; // {off, size, pts, key}
      this.a = []; // {off, size, dur}
      this.desc = null;
      const ftyp = box('ftyp', str('isom'), u32(512), str('isom'), str('iso2'), str(o.codec === 'hevc' ? 'hvc1' : 'avc1'), str('mp41'));
      this.push(ftyp);
      // mdat with a 64-bit size, patched at the end
      this.mdatAt = this.pos;
      this.push(Uint8Array.from([0, 0, 0, 1].concat(str('mdat'), u64(0))));
    }
    push(b) {
      if (this.sink) {
        const at = this.pos, n = b.length;
        this.pending += n;
        this.q = this.q.then(() => this.werr ? null : this.sink.write(b, at)).then(() => { this.pending -= n; }, e => { this.werr = this.werr || e; this.pending -= n; });
        if (at === this.mdatAt || this.parts.length < 2) this.parts.push(b); // keep the headers
      } else this.parts.push(b);
      this.pos += b.length;
    }
    // Wait while too much is waiting to be written to disk
    async drain(limit) {
      while (this.sink && this.pending > (limit || 64e6)) await this.q;
      if (this.werr) throw this.werr;
    }
    addVideo(chunk, meta) {
      if (meta && meta.decoderConfig && meta.decoderConfig.description && !this.desc)
        { const d = meta.decoderConfig.description; this.desc = d instanceof ArrayBuffer ? new Uint8Array(d.slice(0)) : new Uint8Array(d.buffer, d.byteOffset, d.byteLength).slice(); }
      const b = new Uint8Array(chunk.byteLength); chunk.copyTo(b);
      this.v.push({ off: this.pos, size: b.length, pts: chunk.timestamp, key: chunk.type === 'key' });
      this.push(b);
    }
    addAudio(bytes, dur) {
      this.a.push({ off: this.pos, size: bytes.length, dur });
      this.push(bytes);
    }
    async finish() {
      const mdatSize = this.pos - this.mdatAt;
      const hdr = this.parts[1];
      hdr.set(u64(mdatSize), 8);
      const mdatHdr = hdr.slice();
      const o = this.o, VTS = 90000;
      // video timing: decode order as written; pts in microseconds
      const n = this.v.length;
      const pts = this.v.map(s => Math.round(s.pts * VTS / 1e6));
      const dts = pts.slice().sort((a, b) => a - b);
      const frameDur = Math.round(VTS / o.fps);
      const durs = dts.map((d, i) => i + 1 < n ? dts[i + 1] - d : frameDur);
      const vDur = n ? dts[n - 1] - dts[0] + frameDur : 0;
      const needCtts = pts.some((p, i) => p !== dts[i]);
      const runs = (arr) => { const r = []; for (const x of arr) { if (r.length && r[r.length - 1][1] === x) r[r.length - 1][0]++; else r.push([1, x]); } return r; };
      const big = this.pos > 4294967295;
      const co = (list) => big ? full('co64', 0, 0, u32(list.length), list.map(s => u64(s.off)).flat())
        : full('stco', 0, 0, u32(list.length), list.map(s => u32(s.off)).flat());
      const stsz = (list) => full('stsz', 0, 0, u32(0), u32(list.length), list.map(s => u32(s.size)).flat());
      const stsc = full('stsc', 0, 0, u32(1), u32(1), u32(1), u32(1));
      const dref = box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1)));

      let entry = [].concat(u32(0), u16(0), u16(1), u16(0), u16(0), u32(0), u32(0), u32(0),
        u16(o.width), u16(o.height), u32(0x480000), u32(0x480000), u32(0), u16(1), new Array(32).fill(0), u16(0x18), u16(0xffff));
      const hevc = o.codec === 'hevc';
      const extra = [box(hevc ? 'hvcC' : 'avcC', this.desc || new Uint8Array(0))];
      if (o.spherical) {
        extra.push(full('st3d', 0, 0, u8(0)));
        extra.push(box('sv3d', full('svhd', 0, 0, str('JFDI'), u8(0)),
          box('proj', full('prhd', 0, 0, u32(0), u32(0), u32(0)), full('equi', 0, 0, u32(0), u32(0), u32(0), u32(0)))));
      }
      const avc1 = box(hevc ? 'hvc1' : 'avc1', entry, ...extra);
      const vStbl = box('stbl', full('stsd', 0, 0, u32(1), avc1),
        full('stts', 0, 0, u32(runs(durs).length), [].concat(...runs(durs).map(r => u32(r[0]).concat(u32(r[1]))))),
        needCtts ? (() => { const c = runs(pts.map((p, i) => p - dts[i])); return full('ctts', 1, 0, u32(c.length), [].concat(...c.map(r => u32(r[0]).concat(s32(r[1]))))); })() : new Uint8Array(0),
        full('stss', 0, 0, u32(this.v.filter(s => s.key).length), this.v.map((s, i) => s.key ? u32(i + 1) : []).flat()),
        stsz(this.v), stsc, co(this.v));
      const mvDur = vDur / VTS * 1000;
      const vTrak = box('trak',
        full('tkhd', 0, 3, u32(0), u32(0), u32(1), u32(0), u32(Math.round(mvDur)), u32(0), u32(0), u16(0), u16(0), u16(0), u16(0), MATRIX, u32(o.width * 65536), u32(o.height * 65536)),
        box('mdia', full('mdhd', 0, 0, u32(0), u32(0), u32(VTS), u32(vDur), u16(0x55c4), u16(0)),
          full('hdlr', 0, 0, u32(0), str('vide'), u32(0), u32(0), u32(0), str('VideoHandler'), u8(0)),
          box('minf', full('vmhd', 0, 1, u16(0), u16(0), u16(0), u16(0)), dref, vStbl)));
      const traks = [vTrak];
      if (o.audio && this.a.length) {
        const A = o.audio, aDur = this.a.reduce((s, x) => s + x.dur, 0);
        const ad = runs(this.a.map(x => x.dur));
        const aStbl = box('stbl', o.audio.stsdRaw,
          full('stts', 0, 0, u32(ad.length), [].concat(...ad.map(r => u32(r[0]).concat(u32(r[1]))))),
          stsz(this.a), stsc, co(this.a));
        traks.push(box('trak',
          full('tkhd', 0, 3, u32(0), u32(0), u32(2), u32(0), u32(Math.round(aDur / A.timescale * 1000)), u32(0), u32(0), u16(0), u16(1), u16(0x100), u16(0), MATRIX, u32(0), u32(0)),
          box('mdia', full('mdhd', 0, 0, u32(0), u32(0), u32(A.timescale), u32(aDur), u16(0x55c4), u16(0)),
            full('hdlr', 0, 0, u32(0), str('soun'), u32(0), u32(0), u32(0), str('SoundHandler'), u8(0)),
            box('minf', full('smhd', 0, 0, u16(0), u16(0)), dref, aStbl))));
      }
      const mvhd = full('mvhd', 0, 0, u32(0), u32(0), u32(1000), u32(Math.round(mvDur)), u32(0x10000), u16(0x100), u16(0), u32(0), u32(0), MATRIX, new Array(24).fill(0), u32(traks.length + 1));
      this.push(box('moov', mvhd, ...traks));
      if (this.sink) {
        await this.q;
        if (this.werr) throw this.werr;
        await this.sink.write(mdatHdr, this.mdatAt);
        await this.sink.close();
        return null;
      }
      return new Blob(this.parts, { type: 'video/mp4' });
    }
  }
  G.JFDI360Mp4Writer = Mp4Writer;
})(typeof self !== 'undefined' ? self : this);
