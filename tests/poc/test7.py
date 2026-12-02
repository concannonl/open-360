"""Stabilization checks on the pan and tilt clip (H.264 copy with the real Insta360 trailer)."""
import sys, time, base64, subprocess, json
sys.path.insert(0, '/tmp/poc')
from serve import serve
from playwright.sync_api import sync_playwright

s = serve('/home/claude/insv/dist'); PORT = s.server_address[1]
ok = fail = 0
def check(name, cond, extra=''):
    global ok, fail
    ok += bool(cond); fail += (not cond)
    print(('PASS ' if cond else 'FAIL ') + name + (('  ' + str(extra)) if extra else ''))

STUB = """window.showSaveFilePicker = async (o) => { const d = await navigator.storage.getDirectory(); return d.getFileHandle(o.suggestedName, { create: true }); };"""
READ = """async (n) => { const d = await navigator.storage.getDirectory(); const f = await (await d.getFileHandle(n)).getFile();
  const b = new Uint8Array(await f.arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode.apply(null, b.subarray(i, i + 32768)); return btoa(s); }"""

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome')
    pg = b.new_page(viewport={'width': 1400, 'height': 950})
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(f'http://127.0.0.1:{PORT}/jfdi-360-poc.html'); pg.add_script_tag(content=STUB)
    pg.set_input_files('#files', '/tmp/poc/pt.insv')
    pg.wait_for_selector('#ed:not([hidden])', timeout=60000)
    pg.wait_for_function('!document.getElementById("stab-msg").textContent.startsWith("Reading")', timeout=30000)
    msg = pg.inner_text('#stab-msg'); print(msg)
    check('motion data read', 'motion sensor' in msg)
    check('Smooth is on by default', 'on' in pg.get_attribute('[data-stab=smooth]', 'class'))
    m = pg.evaluate('({n: window.__360.motion.times.length, model: window.__360.motion.model})')
    check('an orientation for every frame', m['n'] == 540, m)

    pg.click('[data-mode=flat]')
    for mode in ['off', 'smooth', 'lock']:
        pg.click(f'[data-stab={mode}]')
        for t in [2, 7, 12, 16]:
            pg.evaluate(f'window.__360api.seekTo({t})'); pg.wait_for_function(f'Math.abs(window.__360.t-{t})<0.05')
            pg.wait_for_timeout(200)
            pg.locator('.stage').screenshot(path=f'/tmp/poc/st_{mode}_{t}.png')
    check('smoothness slider shows only for Smooth', not pg.is_visible('#stab-sm-row'))

    # export the whole clip as 360 video, with and without stabilization
    pg.select_option('#x-shape', 'v360'); pg.select_option('#x-size', '1920x960')
    for mode in ['off', 'lock', 'smooth']:
        pg.click(f'[data-stab={mode}]')
        pg.evaluate('window.__lastExport = null'); t0 = time.time()
        pg.click('#b-export'); pg.wait_for_function('window.__lastExport', timeout=600000)
        name = pg.evaluate('window.__lastExport.name')
        open(f'/tmp/poc/st_exp_{mode}.mp4', 'wb').write(base64.b64decode(pg.evaluate(READ, name)))
        pr = subprocess.run(['ffprobe', '-v', 'error', '-count_frames', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', f'/tmp/poc/st_exp_{mode}.mp4'], capture_output=True, text=True)
        print(mode, 'export', round(time.time() - t0, 1), 's, frames', pr.stdout.split())
        check(f'{mode} export has all 540 frames', pr.stdout.split()[0].strip(',') == '540')
    check('no page errors', not errs, errs[:3])
    b.close()
print(f'{ok} passed, {fail} failed')
