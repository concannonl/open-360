/* JFDI 360: reads the camera's motion sensor (gyro and accelerometer) from the
   Insta360 trailer and works out which way the camera faced at every frame.
   Checked on the Insta360 X5 (axes matched to the picture by tracking features). */
(function (G) {
  'use strict';
  const D = G.JFDI360Demux;
  const MAGIC = '8db42d694ccc418790edff439fe026bf';

  // ---- trailer records ----
  // The 78-byte footer is preceded by an index record (id 0): entries of id u16, size u32, offset u32
  // (offset from the start of the trailer). Little-endian throughout.
  async function records(file) {
    if (file.size < 200) return null;
    const foot = await D.readBytes(file, file.size - 78, 78);
    if (String.fromCharCode.apply(null, foot.subarray(46)) !== MAGIC) return null;
    const dv = new DataView(foot.buffer, foot.byteOffset);
    const tlen = dv.getUint32(38, true), tStart = file.size - tlen;
    const idxId = dv.getUint16(0, true), idxLen = dv.getUint32(2, true);
    if (idxId !== 0 || !idxLen || idxLen % 10 || idxLen > 4096) return null;
    const tab = await D.readBytes(file, file.size - 78 - idxLen, idxLen);
    const tv = new DataView(tab.buffer, tab.byteOffset);
    const out = new Map();
    for (let i = 0; i + 10 <= idxLen; i += 10) {
      const id = tv.getUint16(i, true), size = tv.getUint32(i + 2, true), off = tv.getUint32(i + 6, true);
      if (size && off + size <= tlen) out.set(id, { start: tStart + off, size });
    }
    return out;
  }

  // ---- the camera info record (protobuf), top-level fields only ----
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

  // X5 axes: camera x (right) = sensor z, camera y (down) = sensor x, camera z (forward) = sensor y
  const AXES = [2, 0, 1];

  async function load(file) {
    const rec = await records(file);
    if (!rec || !rec.has(3) || !rec.has(257)) return null;
    const info = protobuf(await D.readBytes(file, rec.get(257).start, rec.get(257).size));
    const model = info[2] ? new TextDecoder().decode(info[2]) : '';
    const first = typeof info[24] === 'number' ? info[24] : null;
    if (first == null) return null;
    let accRange = 32, gyroRange = 2000;
    if (info[65] && info[65].length) { const r = protobuf(info[65]); if (r[1]) accRange = r[1]; if (r[2]) gyroRange = r[2]; }
    const g = rec.get(3);
    if (g.size % 20) return { unsupported: true, model };
    const raw = await D.readBytes(file, g.start, g.size);
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const n = g.size / 20;
    // sanity check: timestamps in microseconds, about 1 ms apart
    if (n < 10) return null;
    const step = dv.getUint32(20, true) - dv.getUint32(0, true);
    if (!(step > 100 && step < 20000)) return { unsupported: true, model };
    const t = new Float64Array(n), acc = new Float32Array(n * 3), gyr = new Float32Array(n * 3);
    const aS = accRange / 32768, gS = gyroRange / 32768 * Math.PI / 180;
    for (let i = 0; i < n; i++) {
      const o = i * 20;
      t[i] = dv.getUint32(o, true) + dv.getUint32(o + 4, true) * 4294967296;
      for (let k = 0; k < 3; k++) {
        acc[i * 3 + k] = (dv.getUint16(o + 8 + AXES[k] * 2, true) - 32768) * aS;
        gyr[i * 3 + k] = (dv.getUint16(o + 14 + AXES[k] * 2, true) - 32768) * gS;
      }
    }
    return { model, first, t, acc, gyr, n };
  }

  // ---- orientation (Mahony filter): camera-to-world quaternions [w,x,y,z], world y = down ----
  function qmul(a, b) {
    return [a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
            a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
            a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
            a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0]];
  }
  function qmat(q) { // row-major 3x3
    const [w, x, y, z] = q;
    return [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
            2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
            2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)];
  }
  function norm(q) { const l = Math.hypot(q[0], q[1], q[2], q[3]); return [q[0] / l, q[1] / l, q[2] / l, q[3] / l]; }

  /* Works part by part so only one part's sensor data is in memory at a time.
     add(m, frames, base): m from load(), frames = Float64Array of frame times in seconds from the part's
     first frame, base = where the part starts on the timeline (seconds). result() -> {times, q} */
  function solver(opt) {
    const kp = (opt && opt.kp) || 0.5;
    const times = [], Q = [];
    let q = null;
    function add(m, ft, base) {
      const n = m.n, t = m.t, a = m.acc, g = m.gyr;
      let i = 0;
      if (!q) {
        // start level: gravity from the first 0.2 s; heading 0 = facing forward
        let dx = 0, dy = 0, dz = 0; const c = Math.min(n, 200);
        for (let j = 0; j < c; j++) { dx -= a[j * 3]; dy -= a[j * 3 + 1]; dz -= a[j * 3 + 2]; }
        const l = Math.hypot(dx, dy, dz) || 1; dx /= l; dy /= l; dz /= l;
        q = 1 + dy < 1e-6 ? [0, 1, 0, 0] : norm([1 + dy, -dz, 0, dx]); // takes body "down" to world (0,1,0)
        const R = qmat(q), h = Math.atan2(R[2], R[8]);
        q = norm(qmul([Math.cos(-h / 2), 0, Math.sin(-h / 2), 0], q));
      } else {
        // later parts carry on from the previous part; skip the sensor data recorded before this part's first frame
        while (i < n && t[i] < m.first) i++;
      }
      let f = 0;
      for (; i < n && f < ft.length; i++) {
        const dt = i ? Math.min(0.02, Math.max(0, (t[i] - t[i - 1]) * 1e-6)) : 0.001;
        let wx = g[i * 3], wy = g[i * 3 + 1], wz = g[i * 3 + 2];
        const ax = a[i * 3], ay = a[i * 3 + 1], az = a[i * 3 + 2], an = Math.hypot(ax, ay, az);
        if (an > 0.85 && an < 1.15) {
          // pull gently toward gravity: predicted down in the body frame is R^T (0,1,0)
          const w = q[0], x = q[1], y = q[2], z = q[3];
          const vx = 2 * (x * y + w * z), vy = 1 - 2 * (x * x + z * z), vz = 2 * (y * z - w * x);
          const mx = -ax / an, my = -ay / an, mz = -az / an;
          wx += kp * (my * vz - mz * vy); wy += kp * (mz * vx - mx * vz); wz += kp * (mx * vy - my * vx);
        }
        const h = dt / 2;
        q = norm(qmul(q, [1, wx * h, wy * h, wz * h]));
        while (f < ft.length && t[i] >= m.first + ft[f] * 1e6) { times.push(base + ft[f]); Q.push(q[0], q[1], q[2], q[3]); f++; }
      }
      for (; f < ft.length; f++) { times.push(base + ft[f]); Q.push(q[0], q[1], q[2], q[3]); }
    }
    function result() { return { times: Float64Array.from(times), q: Float32Array.from(Q) }; }
    return { add, result };
  }

  // Heading (turn about the vertical) of each frame, unwrapped
  function headings(sol) {
    const n = sol.times.length, h = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const R = qmat(Array.from(sol.q.subarray(i * 4, i * 4 + 4)));
      let v = Math.atan2(R[2], R[8]);
      if (i) { while (v - h[i - 1] > Math.PI) v -= 2 * Math.PI; while (v - h[i - 1] < -Math.PI) v += 2 * Math.PI; }
      h[i] = v;
    }
    return h;
  }
  function smooth(h, sigma) { // Gaussian, sigma in samples
    const n = h.length, out = new Float64Array(n), r = Math.ceil(sigma * 3);
    if (sigma < 0.5) { out.set(h); return out; }
    const w = []; for (let j = -r; j <= r; j++) w.push(Math.exp(-j * j / (2 * sigma * sigma)));
    for (let i = 0; i < n; i++) {
      let s = 0, ws = 0;
      for (let j = -r; j <= r; j++) { const x = i + j; if (x < 0 || x >= n) continue; s += h[x] * w[j + r]; ws += w[j + r]; }
      out[i] = s / ws;
    }
    return out;
  }

  G.JFDI360Motion = { load, solver, headings, smooth, qmat, records };
})(typeof self !== 'undefined' ? self : this);
