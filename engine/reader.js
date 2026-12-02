/* JFDI 360: decodes video tracks from a time onward with WebCodecs and hands
   back matching frames (one per lens track). */
(function (G) {
  'use strict';
  const D = G.JFDI360Demux;

  class TrackReader {
    constructor(t, startUs, endUs) {
      this.t = t; this.startUs = startUs; this.endUs = endUs;
      this.queue = []; this.waiters = []; this.closed = false; this.done = false; this.err = null;
      this.pre = new Map();
      const ts = t.timescale;
      // target sample: the last one shown at or before the start time
      const target = Math.round(startUs * ts / 1e6);
      let idx = 0;
      for (let i = 0; i < t.count; i++) if (t.cts[i] <= target + 1) idx = i; else if (t.dts[i] > target) break;
      let k = idx; while (k > 0 && !t.key[k]) k--;
      this.next = k;
      this.minShowUs = Math.round(t.cts[idx] * 1e6 / ts) - 1;
    }
    wake() { const w = this.waiters; this.waiters = []; w.forEach(f => f()); }
    wait() { return new Promise(r => this.waiters.push(r)); }
    async start() {
      const t = this.t;
      this.dec = new VideoDecoder({
        output: f => {
          if (this.closed || f.timestamp < this.minShowUs) { f.close(); return; }
          this.queue.push(f); this.wake();
        },
        error: e => { this.err = e; this.wake(); }
      });
      this.dec.addEventListener('dequeue', () => this.wake());
      this.cfg = { codec: t.codec, codedWidth: t.width, codedHeight: t.height, optimizeForLatency: true };
      this.part = t.fileIdx ? t.fileIdx[this.next] : 0;
      const desc = t.descs ? t.descs[this.part] : t.description;
      if (desc) this.cfg.description = desc;
      this.dec.configure(this.cfg);
      this.pump();
    }
    fetch(i) {
      if (!this.pre.has(i)) this.pre.set(i, D.readSample(this.t, i));
      const p = this.pre.get(i); this.pre.delete(i);
      for (let j = i + 1; j < Math.min(this.t.count, i + 6); j++) if (!this.pre.has(j)) this.pre.set(j, D.readSample(this.t, j));
      return p;
    }
    async pump() {
      const t = this.t, ts = t.timescale, MAX = 6;
      try {
        while (!this.closed && this.next < t.count) {
          if (this.queue.length + this.dec.decodeQueueSize >= MAX) { await this.wait(); continue; }
          const i = this.next++;
          const us = Math.round(t.cts[i] * 1e6 / ts);
          if (this.endUs != null && Math.round(t.dts[i] * 1e6 / ts) > this.endUs + 1e6) break;
          const data = await this.fetch(i);
          if (this.closed) return;
          // a new part whose decoder setup differs from the last one: set the decoder up again
          if (t.fileIdx && t.fileIdx[i] !== this.part) {
            const prev = t.descs[this.part], nd = t.descs[t.fileIdx[i]];
            this.part = t.fileIdx[i];
            if (nd && (!prev || prev.join() !== nd.join())) { await this.dec.flush(); this.dec.configure(Object.assign({}, this.cfg, { description: nd })); }
          }
          this.dec.decode(new EncodedVideoChunk({ type: t.key[i] ? 'key' : 'delta', timestamp: us, duration: Math.round(t.durs[i] * 1e6 / ts), data }));
        }
        if (!this.closed) await this.dec.flush();
      } catch (e) { if (!this.closed) this.err = e; }
      this.done = true; this.wake();
    }
    async read() {
      for (;;) {
        if (this.queue.length) { const f = this.queue.shift(); this.wake(); return f; }
        if (this.err) throw this.err;
        if (this.done || this.closed) return null;
        await this.wait();
      }
    }
    close() {
      this.closed = true;
      this.queue.forEach(f => f.close()); this.queue = [];
      try { if (this.dec && this.dec.state !== 'closed') this.dec.close(); } catch (e) {}
      this.wake();
    }
  }

  // Reads all lens tracks together. src.video: [track] (joined tracks from demux.concat)
  class FrameReader {
    constructor(src, startSec, endSec) {
      this.tr = src.video.map(v => new TrackReader(v, Math.round(startSec * 1e6), endSec == null ? null : Math.round(endSec * 1e6)));
      this.tr.forEach(r => r.start());
      this.half = 5e5 / (src.fps || 30);
    }
    async next() {
      const fr = [];
      for (const r of this.tr) { const f = await r.read(); if (!f) { fr.forEach(x => x.close()); return null; } fr.push(f); }
      // line the tracks up if one got ahead
      for (let guard = 0; guard < 100 && fr.length > 1; guard++) {
        const tmax = Math.max(...fr.map(f => f.timestamp));
        let moved = false;
        for (let i = 0; i < fr.length; i++) if (fr[i].timestamp < tmax - this.half) {
          fr[i].close(); const f = await this.tr[i].read();
          if (!f) { fr.forEach((x, j) => j !== i && x.close()); return null; }
          fr[i] = f; moved = true;
        }
        if (!moved) break;
      }
      return { ts: fr[0].timestamp, frames: fr };
    }
    close() { this.tr.forEach(r => r.close()); }
  }

  G.JFDI360Reader = FrameReader;
})(typeof self !== 'undefined' ? self : this);
