"""Seams: automatic lens angle and color matching between the lenses."""
import sys, time, subprocess, json
sys.path.insert(0, '/tmp/poc')
from serve import serve
from playwright.sync_api import sync_playwright

s = serve('/home/claude/insv/dist'); PORT = s.server_address[1]
ok = fail = 0
def check(name, cond, extra=''):
    global ok, fail
    ok += bool(cond); fail += (not cond)
    print(('PASS ' if cond else 'FAIL ') + name + (('  ' + str(extra)) if extra else ''), flush=True)
def seek(pg, t):
    pg.evaluate(f'window.__360api.seekTo({t})'); pg.wait_for_function(f'Math.abs(window.__360.t-{t})<0.05', timeout=30000)

# How different the two lenses look in the overlap ring, before and after the color gains
DIFF = """() => {
  const r = window.__ren, c = window.__360.clip, R = Math.PI / 180;
  const s = { calib: c.full.calib, lensFov: c.lensFov };
  const g = r.measureGains(s);                     // gains for exactly this picture
  if (!g) return null;
  const W = 96, H = 12, N = 12, half = c.lensFov / 2 * R;
  const down = big => { const o = new Uint8Array(W * H * 4); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let t = [0,0,0], al = 255; for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) { const q = ((y*4+j) * W*4 + x*4+i) * 4; for (let c = 0; c < 3; c++) t[c] += big[q+c]; al = Math.min(al, big[q+3]); } const p = (y*W+x)*4; for (let c = 0; c < 3; c++) o[p+c] = t[c] / 16; o[p+3] = al; } return o; };
  const a = down(r.band(s, 0, W * 4, H * 4, 87 * R, half - 1.5 * R)), b = down(r.band(s, 1, W * 4, H * 4, 87 * R, half - 1.5 * R));
  // average color of each lens in each section of the ring (all pixels), before and after the gains
  const sa = new Float64Array(N * 3), sb = new Float64Array(N * 3), fa = new Float64Array(N * 3), fb = new Float64Array(N * 3), n = new Float64Array(N), mis = new Float64Array(N);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4; if (a[i + 3] < 128) continue;
    if (Math.abs(a[i] + a[i+1] + a[i+2] - b[i] - b[i+1] - b[i+2]) > 120) continue;
    const k = Math.floor(x * N / W); n[k]++; mis[k] += Math.abs(a[i] + a[i+1] + a[i+2] - b[i] - b[i+1] - b[i+2]) / 3;
    for (let ch = 0; ch < 3; ch++) { sa[k*3+ch] += a[i+ch]; sb[k*3+ch] += b[i+ch]; fa[k*3+ch] += a[i+ch] * g.gA[k*3+ch]; fb[k*3+ch] += b[i+ch] * g.gB[k*3+ch]; }
  }
  let raw = 0, fixed = 0, m = 0;
  // (pixels where the lenses see different things are left out, as the matching itself does)
  // only sections where both lenses see the same scenery (a hand right at the seam can't be fixed by color)
  for (let k = 0; k < N; k++) if (n[k] > 20 && mis[k] / n[k] < 14) for (let ch = 0; ch < 3; ch++) { raw += Math.abs(sa[k*3+ch] - sb[k*3+ch]) / n[k]; fixed += Math.abs(fa[k*3+ch] - fb[k*3+ch]) / n[k]; m++; }
  if (!m) return { raw: 0, fixed: 0, gAall: Array.from(g.gAall), gBall: Array.from(g.gBall), sections: 0 };
  return { sections: m / 3, raw: raw / m, fixed: fixed / m, gAall: Array.from(g.gAall), gBall: Array.from(g.gBall) };
}"""

CASES = [('Westminster preview (LRV)', ['/mnt/user-data/uploads/360/LRV_20261101_080446_01_003.lrv'], [30, 120, 200], 196),
         ('pan and tilt (two lens tracks)', ['/tmp/poc/rec2/VID_20261130_135129_00_001.insv'], [3, 9, 15], 196),
         ('Westminster, one lens tinted on purpose (red +14%, green +6%, blue -10%)', ['/tmp/poc/tinted.lrv'], [3, 10, 17], 196)]
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome')
    pg = b.new_page(viewport={'width': 1400, 'height': 950})
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(f'http://127.0.0.1:{PORT}/jfdi-360-poc.html')
    for name, files, times, expect in CASES:
        print('--', name)
        if pg.is_visible('#b-back'): pg.click('#b-back')
        n0 = pg.evaluate('window.__360.clips.length')
        pg.set_input_files('#files', files)
        pg.wait_for_function(f'window.__360.clips.length === {n0 + 1}', timeout=120000)
        pg.wait_for_function('window.__360.clip && window.__360.clip.fitState === "done" || window.__360.clip && window.__360.clip.fitState === "failed"', timeout=120000)
        fi = pg.evaluate('window.__360.clip.fitInfo'); print('  fit', fi, '|', pg.inner_text('#l-fovv'))
        check(f'{name}: lens angle measured', fi and 191 <= fi['best'] <= 200 and 'automatically' in pg.inner_text('#l-fovv'), fi)
        check(f'{name}: fitted angle lines up at least as well as the default', fi['err'] <= fi['base'] + 1e-9, fi)
        if expect: check(f'{name}: close to the camera angle ({expect}°, within 1°)', abs(fi['best'] - expect) <= 1, fi['best'])
        pg.evaluate('window.__ren = null')
        pg.evaluate("document.querySelector('[data-stab=off]').click()")
        pg.click('[data-mode=flat]')
        for t in times:
            seek(pg, t); pg.wait_for_timeout(300)
            pg.evaluate('window.__ren = window.__360api.ren()')
            d = pg.evaluate(DIFF)
            if not d or not d.get('sections'):
                print(f'  t={t}: not enough clean overlap to measure; matching leaves the colors alone'); continue
            print(f'  t={t}: average color difference between the lenses, per section {d["raw"]:.1f} -> {d["fixed"]:.1f} (levels of 255); overall gains A {[round(x,3) for x in d["gAall"]]} B {[round(x,3) for x in d["gBall"]]}')
            if 'tinted' in name: check(f'{name} t={t}: color matching removes most of the difference', d['fixed'] < d['raw'] * 0.25, d)
            else: check(f'{name} t={t}: already-matched lenses stay matched (no more than 3 levels of 255 worse, not visible)', d['fixed'] <= d['raw'] + 3, d)
            for on in [False, True]:
                if pg.is_checked('#l-match') != on: pg.click('#l-match')
                pg.wait_for_timeout(300)
                pg.locator('.stage').screenshot(path=f'/tmp/poc/seam_{name[:4]}_{t}_{"on" if on else "off"}.png')
        # manual override
        pg.fill('#l-fov', '200'); pg.dispatch_event('#l-fov', 'input')
        check(f'{name}: moving the slider switches to set by hand', 'by hand' in pg.inner_text('#l-fovv') and not pg.is_checked('#l-auto'))
        pg.click('#l-auto'); pg.wait_for_timeout(300)
        check(f'{name}: ticking automatic goes back to the measured angle', abs(pg.evaluate('window.__360.clip.lensFov') - fi['best']) < 0.01)
    check('no page errors', not errs, errs[:3])
    b.close()
print(f'{ok} passed, {fail} failed')
