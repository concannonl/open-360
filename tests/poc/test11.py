"""Keyframe extras (easing, editing in place, path displays) and planet / crystal ball views."""
import sys, time, base64, subprocess, json, glob, math
sys.path.insert(0, '/tmp/poc')
from serve import serve
from playwright.sync_api import sync_playwright

s = serve('/home/claude/insv/dist'); PORT = s.server_address[1]
ok = fail = 0
def check(name, cond, extra=''):
    global ok, fail
    ok += bool(cond); fail += (not cond)
    print(('PASS ' if cond else 'FAIL ') + name + (('  ' + str(extra)) if extra else ''), flush=True)
STUB = """window.showSaveFilePicker = async (o) => { const d = await navigator.storage.getDirectory(); return d.getFileHandle(o.suggestedName, { create: true }); };"""
READ = """async (n) => { const d = await navigator.storage.getDirectory(); const f = await (await d.getFileHandle(n)).getFile();
  const b = new Uint8Array(await f.arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode.apply(null, b.subarray(i, i + 32768)); return btoa(s); }"""
def seek(pg, t):
    pg.evaluate(f'window.__360api.seekTo({t})'); pg.wait_for_function(f'Math.abs(window.__360.t-{t})<0.05', timeout=30000)
def drag_picture(pg, dx):
    bb = pg.locator('#cv').bounding_box(); x, y = bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2
    pg.mouse.move(x, y); pg.mouse.down(); pg.mouse.move(x + dx, y, steps=6); pg.mouse.up(); pg.wait_for_timeout(200)
KF = 'window.__360.kfs.map(k => ({t: k.t, yaw: k.yaw, pitch: k.pitch, fov: k.fov, proj: k.proj, ball: k.ball, ease: k.ease}))'

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome')
    pg = b.new_page(viewport={'width': 1400, 'height': 1000})
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(f'http://127.0.0.1:{PORT}/jfdi-360-poc.html'); pg.add_script_tag(content=STUB)
    pg.set_input_files('#files', sorted(glob.glob('/tmp/poc/rec/*20261130_101500*')))
    pg.wait_for_selector('#ed:not([hidden])', timeout=60000)
    pg.wait_for_function('!document.getElementById("stab-msg").textContent.startsWith("Reading")', timeout=30000)

    # views
    check('Tiny planet is a view now, not a separate mode', pg.locator('[data-mode=planet]').count() == 0 and pg.locator('[data-vp=planet]').count() == 1)
    seek(pg, 2)
    pg.click('[data-vp=planet]'); v = pg.evaluate('({p: window.__360.proj, b: window.__360.ball, pitch: window.__360.pitch, fov: window.__360.fov})')
    check('Tiny planet view: full planet effect, looking straight down, wide', v['p'] == 1 and v['b'] == 0 and v['pitch'] == -90 and v['fov'] >= 200, v)
    pg.click('[data-vp=ball]'); v = pg.evaluate('({p: window.__360.proj, b: window.__360.ball, pitch: window.__360.pitch})')
    check('Crystal ball view', v['b'] == 1 and v['p'] == 0 and v['pitch'] == 0, v)
    pg.click('[data-vp=normal]'); v = pg.evaluate('({p: window.__360.proj, b: window.__360.ball})')
    check('Normal view', v['p'] == 0 and v['b'] == 0, v)
    pg.fill('#v-proj', '0.5'); pg.dispatch_event('#v-proj', 'input')
    check('Planet effect slider sets an in-between view', abs(pg.evaluate('window.__360.proj') - 0.5) < 1e-6)
    pg.click('[data-vp=normal]')
    # picture really changes: compare canvas pixels between views
    def stage_png(): return pg.locator('.stage').screenshot()
    a1 = stage_png(); pg.click('[data-vp=planet]'); pg.wait_for_timeout(300); a2 = stage_png(); pg.click('[data-vp=ball]'); pg.wait_for_timeout(300); a3 = stage_png()
    check('each view draws a different picture', a1 != a2 and a2 != a3)
    open('/tmp/poc/k_planet.png', 'wb').write(a2); open('/tmp/poc/k_ball.png', 'wb').write(a3)
    pg.click('[data-vp=normal]')

    # keyframes: normal at 1 s, planet at 4 s, ball at 7 s, normal turned at 10 s
    for t, vp in [(1, 'normal'), (4, 'planet'), (7, 'ball'), (10, 'normal')]:
        seek(pg, t); pg.click(f'[data-vp={vp}]'); pg.click('#b-kf'); pg.wait_for_timeout(150)
    seek(pg, 10); pg.evaluate('window.__360.yaw = 90; window.__360api.viewChanged()')
    K = pg.evaluate(KF)
    check('four keyframes with their views', len(K) == 4 and K[1]['proj'] == 1 and K[2]['ball'] == 1 and abs(K[3]['yaw'] - 90) < 1e-6, [(round(k['t'], 2), k['proj'], k['ball'], round(k['yaw'])) for k in K])
    check('the button says when you are on a keyframe', 'On keyframe 4' in pg.inner_text('#b-kf'))

    # easing between keyframe 1 (t1, proj 0) and 2 (t2, proj 1)
    t1, t2 = K[0]['t'], K[1]['t']
    def proj_at(frac): return pg.evaluate(f'window.__360api.viewAt({t1 + (t2 - t1) * frac}).proj')
    def set_ease(i, e): pg.select_option(f'[data-kease="{i}"]', e)
    set_ease(0, 'smooth'); check('Smooth start and stop: eases in (0.156 at a quarter)', abs(proj_at(0.25) - 0.15625) < 1e-6, proj_at(0.25))
    set_ease(0, 'smoother'); check('Extra smooth: gentler start (0.104 at a quarter)', abs(proj_at(0.25) - 0.103515625) < 1e-6, proj_at(0.25))
    set_ease(0, 'linear'); check('Steady speed: straight line (0.25 at a quarter)', abs(proj_at(0.25) - 0.25) < 1e-6, proj_at(0.25))
    set_ease(0, 'cut'); check('Cut: holds, then jumps at the next keyframe', proj_at(0.99) == 0 and abs(pg.evaluate(f'window.__360api.viewAt({t2}).proj') - 1) < 1e-6)
    # glide: no stop at keyframe 3 when 2->3 and 3->4 glide
    set_ease(0, 'smooth'); set_ease(1, 'glide'); set_ease(2, 'glide')
    t3 = K[2]['t']
    yv = lambda t: pg.evaluate(f'window.__360api.viewAt({t}).fov')
    sl_before = (yv(t3) - yv(t3 - 0.05)) / 0.05; sl_after = (yv(t3 + 0.05) - yv(t3)) / 0.05
    set_ease(1, 'smooth'); set_ease(2, 'smooth')
    sm_before = (yv(t3) - yv(t3 - 0.05)) / 0.05
    print(f'  zoom speed at keyframe 3: glide {sl_before:.1f} / {sl_after:.1f} deg/s, smooth {sm_before:.1f} deg/s')
    check('Glide through keeps moving at a keyframe; Smooth stops there', abs(sl_before) > 5 and abs(sl_after - sl_before) < abs(sl_before) * 0.2 and abs(sm_before) < abs(sl_before) * 0.2)
    set_ease(1, 'glide')
    check('easing shown on each keyframe', pg.evaluate('document.querySelector("[data-kease=\\"1\\"]").value') == 'glide')

    # editing in place
    pg.click('[data-kgo="1"]'); pg.wait_for_function(f'Math.abs(window.__360.t-{t2})<0.05')
    check('clicking a keyframe goes to it and selects it', pg.evaluate('window.__360.kSel') == 1 and 'Editing keyframe 2' in pg.inner_text('#kfstate'), pg.inner_text('#kfstate'))
    before = pg.evaluate(KF)[1]['yaw']; drag_picture(pg, 120); after = pg.evaluate(KF)[1]['yaw']
    check('dragging the picture on a keyframe changes that keyframe', abs(after - before) > 5, (before, after))
    pg.fill('#v-fov', '200'); pg.dispatch_event('#v-fov', 'input')
    check('zoom slider on a keyframe changes that keyframe', abs(pg.evaluate(KF)[1]['fov'] - 200) < 1e-6)
    seek(pg, 5.5); K0 = pg.evaluate(KF); drag_picture(pg, 120)
    check('between keyframes, dragging leaves the keyframes alone', pg.evaluate(KF) == K0 and pg.inner_text('#b-kf') == 'Add keyframe here')
    check('the selected keyframe offers "Move it here"', not pg.is_disabled('#kf-move') and 'Keyframe 2 is at' in pg.inner_text('#kfstate'))
    pg.click('#kf-move')
    check('Move it here moves the keyframe in time', abs(pg.evaluate(KF)[1]['t'] - 5.5) < 0.05, pg.evaluate(KF)[1]['t'])

    # the lane under the timeline
    check('curve lane shows when there are keyframes', pg.is_visible('#kflane') and pg.is_visible('#lanekey'))
    ink = pg.evaluate('(() => { const c = document.getElementById("kflane"), g = c.getContext("2d"), d = g.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 200 || d[i+1] < 200) n++; return n; })()')
    check('curves are drawn', ink > 500, ink)
    lb = pg.locator('#kflane').bounding_box(); d = pg.evaluate('window.__360.src.duration')
    k4 = pg.evaluate(KF)[3]['t']; x = lb['x'] + lb['width'] * k4 / d; y = lb['y'] + lb['height'] / 2
    pg.mouse.move(x, y); pg.mouse.down(); pg.mouse.move(x + lb['width'] * 0.5 / d, y, steps=5); pg.mouse.up(); pg.wait_for_timeout(500)
    k4b = pg.evaluate(KF)[3]['t']
    check('dragging a keyframe in the lane moves it later', 0.3 < k4b - k4 < 0.7, (k4, k4b))
    pg.mouse.click(lb['x'] + lb['width'] * 0.5 / d, y); pg.wait_for_timeout(800)
    check('clicking the lane jumps there', abs(pg.evaluate('window.__360.t') - 0.5) < 0.1, pg.evaluate('window.__360.t'))

    # the path on the Flat 360 view
    check('no path drawn in Look around', not pg.is_visible('#pathov'))
    pg.click('[data-mode=flat]'); seek(pg, 6); pg.wait_for_timeout(300)
    check('path drawn on Flat 360', pg.is_visible('#pathov'))
    pg.locator('.stage').screenshot(path='/tmp/poc/k_path.png')
    pg.click('[data-mode=look]')

    # export the transitions
    pg.select_option('#x-shape', 'wide'); pg.wait_for_timeout(300); pg.select_option('#x-size', '1280x720')
    pg.evaluate('window.__lastExport = null'); pg.click('#b-export'); pg.wait_for_function('window.__lastExport', timeout=900000)
    name = pg.evaluate('window.__lastExport.name'); open('/tmp/poc/k_export.mp4', 'wb').write(base64.b64decode(pg.evaluate(READ, name)))
    dec = subprocess.run(['ffmpeg', '-v', 'error', '-i', '/tmp/poc/k_export.mp4', '-f', 'null', '-'], capture_output=True, text=True)
    check('export with planet and crystal ball keyframes decodes cleanly', not dec.stderr.strip(), dec.stderr[:200])
    K = pg.evaluate(KF)
    times = [K[0]['t'], (K[0]['t'] + K[1]['t']) / 2, K[1]['t'], (K[1]['t'] + K[2]['t']) / 2, K[2]['t'], K[3]['t']]
    sel = '+'.join(f"eq(n\\,{round(t * 30000 / 1001)})" for t in times)
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', '/tmp/poc/k_export.mp4', '-vf', f"select='{sel}',scale=426:240,tile=3x2", '-frames:v', '1', '/tmp/poc/k_export.jpg'])
    check('no page errors', not errs, errs[:3])
    b.close()
print(f'{ok} passed, {fail} failed')
