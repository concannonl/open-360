/* JFDI 360: WebGL2 stitcher. Turns two fisheye images into a look-around view,
   a flat 360 (equirectangular) picture, a tiny planet, or shows the raw lenses.
   Seams: the two lenses' colors are matched around the overlap ring (12 sections),
   and the lens angle can be fitted by measuring how well the overlap lines up. */
(function (G) {
  'use strict';
  const NSEC = 12;
  const VS = `#version 300 es
in vec2 a; out vec2 vp;
void main(){ vp=a; gl_Position=vec4(a,0.,1.); }`;
  const FS = `#version 300 es
precision highp float;
in vec2 vp; out vec4 o;
uniform sampler2D t0, t1;
uniform int mode, which; uniform bool two, match;
uniform mat3 A, B, M0, M1;
uniform vec2 c0, c1, k0, k1;
uniform float hi, lo, edge, rmax, proj, ball, px, aspect, bandLo, bandHi;
uniform vec3 gA[${NSEC}], gB[${NSEC}];
uniform vec3 gAall, gBall;
const float PI = 3.14159265358979;
vec4 lens(sampler2D t, mat3 M, vec2 c, vec2 k, vec3 d, out float w, out float th){
  vec3 v = M * d;
  th = acos(clamp(v.z, -1., 1.));
  float ph = atan(v.y, v.x);
  w = clamp((hi - th) / (hi - lo), 0., 1.);
  return texture(t, c + th * k * vec2(cos(ph), sin(ph)));
}
// per-section color gain, eased in toward the seam so the middle of each lens is only evened out overall
vec3 gain(vec3 g[${NSEC}], vec3 all, float ph, float th){
  float s = fract(ph / (2. * PI) + 1.) * ${NSEC}.;
  int i = int(floor(s)); float f = s - float(i);
  vec3 local = mix(g[i % ${NSEC}], g[(i + 1) % ${NSEC}], f);
  return mix(all, local, smoothstep(radians(55.), radians(88.), th));
}
// the stitched 360 picture in direction d (camera frame)
vec3 stitched(vec3 d){
  float wa, wb, tha, thb;
  vec4 ca = lens(t0, M0, c0, k0, d, wa, tha);
  vec4 cb = two ? lens(t1, M1, c1, k1, d, wb, thb) : lens(t0, M1, c1, k1, d, wb, thb);
  if (match) {
    vec3 v0 = M0 * d; float ph0 = atan(v0.y, v0.x);
    ca.rgb *= gain(gA, gAall, ph0, tha);
    cb.rgb *= gain(gB, gBall, ph0, thb);
  }
  float s = wa + wb;
  return s > 0. ? (ca.rgb * wa + cb.rgb * wb) / s : vec3(0.);
}
void main(){
  if (mode == 3) {
    vec2 uv = vec2(vp.x * .5 + .5, .5 - vp.y * .5);
    if (two) o = uv.x < .5 ? texture(t0, vec2(uv.x * 2., uv.y)) : texture(t1, vec2(uv.x * 2. - 1., uv.y));
    else o = texture(t0, uv);
    return;
  }
  if (mode == 4) {
    // the overlap ring, unrolled: x = angle around lens 0's axis, y = angle from it
    float ph = (vp.x * .5 + .5) * 2. * PI, th = mix(bandLo, bandHi, vp.y * .5 + .5);
    vec3 d = transpose(M0) * vec3(sin(th) * cos(ph), sin(th) * sin(ph), cos(th));
    float wa, wb, tha, thb;
    vec4 ca = lens(t0, M0, c0, k0, d, wa, tha);
    vec4 cb = two ? lens(t1, M1, c1, k1, d, wb, thb) : lens(t0, M1, c1, k1, d, wb, thb);
    o = vec4(which == 0 ? ca.rgb : cb.rgb, (tha < edge && thb < edge) ? 1. : 0.);
    return;
  }
  if (mode == 1) {
    float lon = vp.x * PI, lat = vp.y * PI * .5;
    o = vec4(stitched(A * vec3(cos(lat) * sin(lon), -sin(lat), cos(lat) * cos(lon))), 1.);
    return;
  }
  // Look around. proj blends a normal (rectilinear, 0) view into a tiny planet (stereographic, 1):
  // rays leave from a point proj behind the middle of the sphere.
  vec2 sc = vec2(vp.x * aspect, vp.y);
  vec2 q = sc * rmax; float r = length(q);
  float k = r / (proj + 1.);
  float th = atan(k) + asin(clamp(k * proj / sqrt(1. + k * k), -1., 1.));
  vec2 n = r > 0. ? q / r : vec2(0.);
  vec3 col = stitched(A * vec3(sin(th) * n.x, -sin(th) * n.y, cos(th)));
  if (ball > .001) {
    // crystal ball: the whole sphere inside a glass ball (ground in the middle, sky round the rim),
    // over a darker, quieter version of the view
    col = mix(col, vec3(dot(col, vec3(.299, .587, .114))), .45 * ball) * mix(1., .45, ball);
    float R = ball * .9, rr = length(sc) / R;
    if (rr < 1.) {
      vec2 u = sc / R; float tb = rr * PI; vec2 m = rr > 0. ? u / rr : vec2(0.);
      vec3 c = stitched(B * vec3(sin(tb) * m.x, cos(tb), sin(tb) * m.y));
      vec3 nrm = vec3(u.x, u.y, sqrt(max(0., 1. - rr * rr)));
      c *= mix(1., .7, pow(rr, 5.));
      c += .4 * pow(max(0., dot(nrm, normalize(vec3(-.45, .55, .7)))), 48.);
      c += .12 * pow(rr, 8.);
      col = mix(col, clamp(c, 0., 1.), 1. - smoothstep(1. - 1.5 * px / R, 1., rr));
    }
  }
  o = vec4(col, 1.);
}`;

  const R = Math.PI / 180;
  function mul(a, b) {
    const o = new Array(9);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
    return o;
  }
  const Ry = d => { const c = Math.cos(d * R), s = Math.sin(d * R); return [c, 0, s, 0, 1, 0, -s, 0, c]; };
  const Rx = d => { const c = Math.cos(d * R), s = Math.sin(d * R); return [1, 0, 0, 0, c, -s, 0, s, c]; };
  const Rz = d => { const c = Math.cos(d * R), s = Math.sin(d * R); return [c, -s, 0, s, c, 0, 0, 0, 1]; };
  const rot = (yaw, pitch, roll) => mul(Rz(roll), mul(Rx(pitch), Ry(yaw)));
  const colMajor = m => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
  const ONES = new Float32Array(NSEC * 3).fill(1);
  const BW = 96, BH = 12; // overlap ring readback size (color matching)

  class Renderer {
    constructor(canvas) {
      this.canvas = canvas;
      const gl = this.gl = canvas.getContext('webgl2', { antialias: false, premultipliedAlpha: false, preserveDrawingBuffer: false });
      if (!gl) throw new Error('WebGL 2 is not available in this browser.');
      const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
      const p = this.p = gl.createProgram();
      gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      gl.useProgram(p);
      const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(p, 'a'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      this.u = {};
      for (const n of ['t0', 't1', 'mode', 'which', 'two', 'match', 'A', 'B', 'M0', 'M1', 'c0', 'c1', 'k0', 'k1', 'hi', 'lo', 'edge', 'rmax', 'proj', 'ball', 'px', 'aspect', 'bandLo', 'bandHi', 'gA', 'gB', 'gAall', 'gBall'])
        this.u[n] = gl.getUniformLocation(p, n);
      this.tex = [0, 1].map(i => {
        const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
        return t;
      });
      gl.uniform1i(this.u.t0, 0); gl.uniform1i(this.u.t1, 1);
      this.count = 0; this.has = false;
      this.fresh = false; this.gains = null; this.gainKey = null; this.gainT = null;
    }
    upload(frames) {
      const gl = this.gl;
      frames.slice(0, 2).forEach((f, i) => {
        gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, this.tex[i]);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, f);
      });
      this.count = frames.length; this.has = true; this.fresh = true;
    }
    // lens matrices, texture centers and scales
    setLenses(s) {
      const gl = this.gl, u = this.u, c = s.calib, half = s.lensFov / 2 * R, two = this.count > 1;
      const g = Rz(Math.round(c.lenses[0].roll / 90) * 90);
      [0, 1].forEach(li => {
        const L = c.lenses[li];
        let M = rot(L.yaw, L.pitch, -L.roll);
        if (li === 1) M = mul(M, [1, 0, 0, 0, -1, 0, 0, 0, -1]);
        M = mul(M, g);
        const tw = two ? c.W / 2 : c.W, ox = two ? li * c.W / 2 : 0;
        gl.uniformMatrix3fv(u['M' + li], false, colMajor(M));
        gl.uniform2f(u['c' + li], (L.cx - ox) / tw, L.cy / c.H);
        gl.uniform2f(u['k' + li], L.r / half / tw, L.r / half / c.H);
      });
      gl.uniform1i(u.two, two ? 1 : 0);
      gl.uniform1f(u.hi, half - 1 * R); gl.uniform1f(u.lo, 87 * R); gl.uniform1f(u.edge, half - 0.3 * R);
      return half;
    }
    // Render the overlap ring as seen by one lens into a small framebuffer and read it back
    band(s, which, w, h, lo, hi) {
      const gl = this.gl, u = this.u;
      if (!this.fb || this.fbW !== w || this.fbH !== h) {
        if (this.fb) { gl.deleteFramebuffer(this.fb); gl.deleteTexture(this.fbT); }
        this.fbT = gl.createTexture(); gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.fbT);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        this.fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.fbT, 0);
        this.fbW = w; this.fbH = h; this.px = new Uint8Array(w * h * 4);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
      gl.viewport(0, 0, w, h);
      this.setLenses(s);
      gl.uniform1i(u.mode, 4); gl.uniform1i(u.which, which); gl.uniform1i(u.match, 0);
      gl.uniform1f(u.bandLo, lo); gl.uniform1f(u.bandHi, hi);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      const out = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return out;
    }
    // Color gains for each lens in each of the 12 sections of the ring, so both lenses agree at the seam
    measureGains(s) {
      const half = s.lensFov / 2 * R;
      // render the ring 4x finer and average 4x4 blocks, so each value is a proper average, not one sample
      const down = (big) => {
        const o = new Uint8Array(BW * BH * 4), W4 = BW * 4;
        for (let y = 0; y < BH; y++) for (let x = 0; x < BW; x++) {
          let r = 0, g = 0, bl = 0, al = 255;
          for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) { const q = ((y * 4 + j) * W4 + x * 4 + i) * 4; r += big[q]; g += big[q + 1]; bl += big[q + 2]; al = Math.min(al, big[q + 3]); }
          const p = (y * BW + x) * 4; o[p] = r / 16; o[p + 1] = g / 16; o[p + 2] = bl / 16; o[p + 3] = al;
        }
        return o;
      };
      const a = down(this.band(s, 0, BW * 4, BH * 4, 87 * R, half - 1.5 * R)), b = down(this.band(s, 1, BW * 4, BH * 4, 87 * R, half - 1.5 * R));
      // Per section, the typical (median) color ratio between the lenses. A median ignores the minority of
      // spots where the lenses see different things (a hand or the selfie stick close to the camera).
      const lr = [], spread = new Float64Array(NSEC), cnt = new Float64Array(NSEC);
      const med = v => { if (!v.length) return 0; const w = v.slice().sort((x, y) => x - y); return w[w.length >> 1]; };
      for (let k = 0; k < NSEC; k++) lr.push([[], [], []]);
      for (let y = 0; y < BH; y++) for (let x = 0; x < BW; x++) {
        const i = (y * BW + x) * 4;
        if (a[i + 3] < 128) continue;
        let skip = false;
        for (let c = 0; c < 3; c++) { const u = a[i + c], v = b[i + c]; if (u < 8 || v < 8 || u > 245 || v > 245) skip = true; }
        if (skip) continue;
        const k = Math.floor(x * NSEC / BW);
        for (let c = 0; c < 3; c++) lr[k][c].push(Math.log((a[i + c] + 4) / (b[i + c] + 4)));
        cnt[k]++;
      }
      const sec = [], full = BW * BH / NSEC, wk = new Float64Array(NSEC);
      for (let k = 0; k < NSEC; k++) {
        const m = [0, 1, 2].map(c => med(lr[k][c]));
        // how much the ratio wanders inside the section (median distance from its median)
        const L = lr[k][1].map(v => Math.abs(v - m[1]));
        spread[k] = L.length ? med(L) : 9;
        sec.push(m);
        wk[k] = Math.min(1, cnt[k] / (full * 0.4)) * Math.max(0, Math.min(1, (0.16 - spread[k]) / 0.08));
      }
      // overall ratio: median of the trusted sections
      const trusted = []; for (let k = 0; k < NSEC; k++) if (wk[k] > 0.25) trusted.push(k);
      if (trusted.length < 3) return null;
      const all = [0, 1, 2].map(c => med(trusted.map(k => sec[k][c])));
      const lim = Math.log(1.25), cl = v => Math.max(-lim, Math.min(lim, v));
      const gAall = all.map(v => Math.exp(-cl(v) / 2)), gBall = all.map(v => Math.exp(cl(v) / 2));
      const gA = new Float32Array(NSEC * 3), gB = new Float32Array(NSEC * 3);
      for (let k = 0; k < NSEC; k++) for (let c = 0; c < 3; c++) {
        const v = cl(all[c] + (sec[k][c] - all[c]) * wk[k]);
        gA[k * 3 + c] = Math.exp(-v / 2); gB[k * 3 + c] = Math.exp(v / 2);
      }
      // soften between neighboring sections
      const soft = g => { const o = new Float32Array(g.length); for (let k = 0; k < NSEC; k++) for (let c = 0; c < 3; c++) o[k * 3 + c] = (g[((k + NSEC - 1) % NSEC) * 3 + c] + 2 * g[k * 3 + c] + g[((k + 1) % NSEC) * 3 + c]) / 4; return o; };
      this.lastTrust = wk;
      return { gA: soft(gA), gB: soft(gB), gAall: Float32Array.from(gAall), gBall: Float32Array.from(gBall) };
    }
    // How badly the two lenses disagree in the overlap at a given lens angle (lower is better)
    seamError(s, lensFov) {
      const t = Object.assign({}, s, { lensFov }), half = lensFov / 2 * R;
      const w = 360, h = 16, a = this.band(t, 0, w, h, 86 * R, half - 1 * R), b = this.band(t, 1, w, h, 86 * R, half - 1 * R);
      let ma = 0, mb = 0, n = 0;
      for (let i = 0; i < w * h * 4; i += 4) if (a[i + 3] > 128) { ma += a[i] + a[i + 1] + a[i + 2]; mb += b[i] + b[i + 1] + b[i + 2]; n++; }
      if (n < w) return null;
      const ga = (ma + mb) / 2 / ma, gb = (ma + mb) / 2 / mb;
      // error per section of the ring; the median ignores sections where something close to the camera
      // (a hand, the selfie stick) looks different to each lens
      const es = new Float64Array(NSEC), ns = new Float64Array(NSEC);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4; if (a[i + 3] <= 128) continue;
        const k = Math.floor(x * NSEC / w);
        es[k] += Math.min(150, Math.abs((a[i] + a[i + 1] + a[i + 2]) * ga - (b[i] + b[i + 1] + b[i + 2]) * gb)); ns[k]++;
      }
      const v = []; for (let k = 0; k < NSEC; k++) if (ns[k] > 20) v.push(es[k] / ns[k] / 3);
      if (!v.length) return null;
      v.sort((x, y) => x - y);
      return v[Math.floor((v.length - 1) / 2)];
    }
    /* s: {mode: 'look'|'flat'|'planet'|'raw', yaw, pitch, fov, straighten:{turn,tilt,roll},
           calib:{W,H,lenses:[{r,cx,cy,yaw,pitch,roll}]}, lensFov, pre, colorMatch, tsec, key} */
    draw(s) {
      const gl = this.gl, u = this.u, cv = this.canvas;
      const mode = { look: 0, flat: 1, planet: 0, raw: 3 }[s.mode];
      // even out the lenses' colors (once per new picture; eased over time while playing)
      let useMatch = false;
      if (s.colorMatch && mode !== 3 && this.has) {
        if (this.fresh || this.gainKey !== s.key) {
          const g = this.measureGains(s);
          const cont = this.gains && this.gainKey === s.key && s.tsec != null && this.gainT != null && Math.abs(s.tsec - this.gainT) < 1;
          if (g && cont) { const k = 0.3; for (const n of ['gA', 'gB', 'gAall', 'gBall']) for (let i = 0; i < g[n].length; i++) g[n][i] = this.gains[n][i] * (1 - k) + g[n][i] * k; }
          this.gains = g || (cont ? this.gains : null);
          this.gainKey = s.key; this.gainT = s.tsec; this.fresh = false;
        }
        useMatch = !!this.gains;
      }
      gl.useProgram(this.p);
      // flat and raw pictures are 2:1; fit them inside the canvas
      let vw = cv.width, vh = cv.height;
      if (mode === 1 || mode === 3) { if (vw / vh > 2) vw = Math.round(vh * 2); else vh = Math.round(vw / 2); }
      if (vw !== cv.width || vh !== cv.height) { gl.viewport(0, 0, cv.width, cv.height); gl.clearColor(0.07, 0.07, 0.07, 1); gl.clear(gl.COLOR_BUFFER_BIT); }
      gl.viewport((cv.width - vw) >> 1, (cv.height - vh) >> 1, vw, vh);
      gl.uniform1i(u.mode, mode);
      const proj = Math.max(0, Math.min(1, s.proj || 0));
      const st = s.straighten || { turn: 0, tilt: 0, roll: 0 };
      const S = mul(Ry(st.turn), mul(Rx(st.tilt), Rz(st.roll)));
      let A = S, B = mul(S, Ry(s.yaw || 0));
      if (mode === 0) A = mul(S, mul(Ry(s.yaw), Rx(s.pitch)));
      if (s.pre) { A = mul(s.pre, A); B = mul(s.pre, B); } // stabilization: world view -> camera at this frame
      gl.uniformMatrix3fv(u.A, false, colMajor(A)); gl.uniformMatrix3fv(u.B, false, colMajor(B));
      this.setLenses(s);
      gl.uniform1i(u.match, useMatch ? 1 : 0);
      const g = useMatch ? this.gains : null;
      gl.uniform3fv(u.gA, g ? g.gA : ONES); gl.uniform3fv(u.gB, g ? g.gB : ONES);
      gl.uniform3fv(u.gAall, g ? g.gAall : [1, 1, 1]); gl.uniform3fv(u.gBall, g ? g.gBall : [1, 1, 1]);
      gl.uniform1f(u.proj, proj); gl.uniform1f(u.ball, Math.max(0, Math.min(1, s.ball || 0)));
      gl.uniform1f(u.rmax, Renderer.rmax(s.fov, proj));
      gl.uniform1f(u.px, 2 / vh);
      gl.uniform1f(u.aspect, vw / vh);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  }
  // half-height of the picture in projection units, for a vertical field of view (degrees) and blend proj
  Renderer.rmax = (fov, proj) => {
    const th = Math.min(fov / 2 * R, Math.acos(-proj) - 1 * R);
    return (proj + 1) * Math.sin(th) / (proj + Math.cos(th));
  };
  Renderer.maxFov = proj => Math.min(300, 170 + 150 * proj);
  Renderer.Ry = Ry; Renderer.mul = mul;
  G.JFDI360Renderer = Renderer;
})(typeof self !== 'undefined' ? self : this);
