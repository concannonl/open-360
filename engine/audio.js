/* JFDI 360: plays the sound track (AAC) with WebCodecs and Web Audio.
   Its clock is the master clock while playing. */
(function (G) {
  'use strict';
  const D = G.JFDI360Demux;
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  class AudioPlayer {
    constructor(track) { this.t = track; this.ctx = null; this.sources = new Set(); this.running = false; }
    static supported(track) {
      if (!track || !track.codec || typeof AudioDecoder === 'undefined') return Promise.resolve(false);
      return AudioDecoder.isConfigSupported({ codec: track.codec, sampleRate: track.sampleRate, numberOfChannels: track.channels, description: track.description })
        .then(r => r.supported, () => false);
    }
    // Starts playing from fromSec. Resolves once the clock is set; media time = now()
    async start(fromSec, volume) {
      const t = this.t, ts = t.timescale;
      this.ctx = new (G.AudioContext || G.webkitAudioContext)({ latencyHint: 'playback', sampleRate: t.sampleRate });
      if (this.ctx.state !== 'running') { try { await this.ctx.resume(); } catch (e) {} }
      this.gain = this.ctx.createGain(); this.gain.gain.value = volume == null ? 1 : volume; this.gain.connect(this.ctx.destination);
      this.m0 = fromSec; this.t0 = this.ctx.currentTime + 0.3; this.until = this.t0; this.running = true; this.decoded = 0;
      this.dec = new AudioDecoder({ output: d => this.schedule(d), error: e => { this.err = e; } });
      this.dec.configure({ codec: t.codec, sampleRate: t.sampleRate, numberOfChannels: t.channels, description: t.description });
      const target = (fromSec - 0.1) * ts;
      let i = 0; while (i < t.count && t.cts[i] < target) i++;
      this.i = i;
      this.pump();
    }
    now() { return this.ctx ? this.m0 + (this.ctx.currentTime - this.t0) : this.m0; }
    ctxTimeFor(sec) { return this.t0 + (sec - this.m0); }
    schedule(d) {
      if (!this.running) { d.close(); return; }
      const when = this.t0 + (d.timestamp / 1e6 - this.m0), n = d.numberOfFrames, ch = d.numberOfChannels;
      const dur = n / d.sampleRate;
      if (when + dur <= this.ctx.currentTime + 0.01) { d.close(); return; }
      const buf = this.ctx.createBuffer(ch, n, d.sampleRate);
      for (let c = 0; c < ch; c++) {
        const a = new Float32Array(n);
        d.copyTo(a, { planeIndex: c, format: 'f32-planar' });
        buf.copyToChannel(a, c);
      }
      d.close();
      const src = this.ctx.createBufferSource(); src.buffer = buf; src.connect(this.gain);
      const now = this.ctx.currentTime;
      if (when >= now) src.start(when); else src.start(now, now - when);
      this.sources.add(src); src.onended = () => this.sources.delete(src);
      this.until = Math.max(this.until, when + dur); this.decoded++;
    }
    async pump() {
      const t = this.t, ts = t.timescale;
      try {
        while (this.running && this.i < t.count) {
          if (this.until - this.ctx.currentTime > 2 || this.dec.decodeQueueSize > 16) { await sleep(60); continue; }
          const i = this.i++;
          const data = await D.readSample(t, i);
          if (!this.running) return;
          this.dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(t.cts[i] * 1e6 / ts), duration: Math.round(t.durs[i] * 1e6 / ts), data }));
        }
      } catch (e) { this.err = e; }
    }
    setVolume(v) { if (this.gain) this.gain.gain.value = v; }
    stop() {
      this.running = false;
      this.sources.forEach(s => { try { s.stop(); } catch (e) {} }); this.sources.clear();
      try { if (this.dec && this.dec.state !== 'closed') this.dec.close(); } catch (e) {}
      if (this.ctx) { this.ctx.close().catch(() => {}); }
      this.ctx = null;
    }
  }
  G.JFDI360Audio = AudioPlayer;
})(typeof self !== 'undefined' ? self : this);
