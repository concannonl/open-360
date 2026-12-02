"""Export options: shapes, sizes, quality, frame rate, video format, sound."""
import sys, time, base64, subprocess, json, glob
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
def probe(fn):
    pr = subprocess.run(['ffprobe', '-v', 'error', '-count_frames', '-show_entries', 'stream=codec_type,codec_name,width,height,nb_read_frames,r_frame_rate,avg_frame_rate,level,bit_rate:stream_side_data=projection', '-of', 'json', fn], capture_output=True, text=True)
    return json.loads(pr.stdout)['streams']
def export(pg, shape, size, quality='high', fps='source', sound=True):
    pg.select_option('#x-shape', shape); pg.wait_for_timeout(300); pg.select_option('#x-size', size)
    pg.select_option('#x-quality', quality); pg.select_option('#x-fps', fps)
    if pg.is_checked('#x-audio') != sound: pg.click('#x-audio')
    pg.wait_for_timeout(300)
    est = pg.inner_text('#x-est')
    pg.evaluate('window.__lastExport = null'); t0 = time.time()
    pg.click('#b-export'); pg.wait_for_function('window.__lastExport || document.getElementById("err").textContent', timeout=900000)
    if not pg.evaluate('window.__lastExport'): return None, pg.inner_text('#err'), est
    name = pg.evaluate('window.__lastExport.name'); out = '/tmp/poc/x_' + name
    open(out, 'wb').write(base64.b64decode(pg.evaluate(READ, name)))
    st = probe(out); v = [x for x in st if x['codec_type'] == 'video'][0]; a = [x for x in st if x['codec_type'] == 'audio']
    import os
    print(f'  {name}: {v["width"]}x{v["height"]} {v["avg_frame_rate"]} frames={v["nb_read_frames"]} level={v.get("level")} size={os.path.getsize(out)/1e6:.2f} MB sound={bool(a)} ({round(time.time()-t0)} s) | estimate: {est}', flush=True)
    return dict(name=name, v=v, a=a, size=os.path.getsize(out), est=est, st=st), None, est

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome')
    pg = b.new_page(viewport={'width': 1400, 'height': 1000})
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(f'http://127.0.0.1:{PORT}/jfdi-360-poc.html'); pg.add_script_tag(content=STUB)
    pg.set_input_files('#files', sorted(glob.glob('/tmp/poc/rec/*20261130_101500*')))
    pg.wait_for_selector('#ed:not([hidden])', timeout=60000)
    pg.wait_for_function('!document.getElementById("stab-msg").textContent.startsWith("Reading")', timeout=30000)
    shapes = pg.locator('#x-shape option').all_inner_texts()
    check('five shapes offered', len(shapes) == 5, shapes)
    pg.select_option('#x-shape', 'v360'); pg.wait_for_timeout(1500)
    sizes = pg.locator('#x-size option').all_inner_texts()
    print('  360 sizes:', sizes)
    check('360 sizes from 2K to 8K listed', len(sizes) == 4 and '8K' in sizes[-1])
    dis = pg.evaluate('[...document.querySelectorAll("#x-size option")].map(o => o.disabled)')
    check('sizes this browser cannot encode are greyed out and say why (5.7K and 8K here)', dis == [False, False, True, True] and 'too big' in sizes[2], dis)
    hev = pg.evaluate('(() => { const o = document.querySelector("#x-codec [value=hevc]"); return [o.disabled, o.textContent]; })()')
    check('H.265 greyed out where the browser has no H.265 encoder', hev[0] and 'not available' in hev[1], hev)
    fps = pg.locator('#x-fps option').all_inner_texts()
    check('frame rates: camera, 24, 25, 30 (no 50/60 for a 30 fps camera)', len(fps) == 4 and '29.97' in fps[0], fps)
    pg.select_option('#x-shape', 'wide'); pg.wait_for_timeout(800); pg.select_option('#x-size', '1920x1080')
    ests = []
    for q in ['standard', 'high', 'max']:
        pg.select_option('#x-quality', q); pg.wait_for_timeout(100); ests.append(pg.inner_text('#x-est'))
    print('  estimates:', ests)
    mbps = [float(e.split(' Mbps')[0].split(', ')[-1]) for e in ests]
    check('quality changes the bitrate (standard < high < maximum)', mbps[0] < mbps[1] < mbps[2], mbps)

    # a 2-second part to export in different ways
    seek(pg, 3); pg.click('#b-addseg'); seek(pg, 5); pg.click('#sel-setb'); pg.wait_for_timeout(300)

    r, e, est = export(pg, 'wide', '1280x720', 'standard', '24')
    check('720p at 24 fps: right size, frame rate and about 48 frames', r and r['v']['width'] == 1280 and r['v']['height'] == 720 and r['v']['avg_frame_rate'] == '24/1' and abs(int(r['v']['nb_read_frames']) - 48) <= 1, r and r['v'])
    check('file name says what it is', r and r['name'] == 'VID_20261130_101500-reframed-720p.mp4', r and r['name'])
    r2, e, est = export(pg, 'wide', '1920x1080', 'max', 'source')
    r1, e, est1 = export(pg, 'wide', '1920x1080', 'standard', 'source')
    check('Maximum quality makes a clearly bigger file than Standard', r1 and r2 and r2['size'] > r1['size'] * 1.6, (r1 and r1['size'], r2 and r2['size']))
    est_mb = float(est1.split('about ')[1].split(' MB')[0].replace('under 1', '0.5'))
    check('size estimate is in the right range (within a factor of 2.5)', r1 and r1['size'] / 1e6 / 2.5 < est_mb < r1['size'] / 1e6 * 2.5, (est_mb, r1 and r1['size'] / 1e6))
    r, e, est = export(pg, 'wide', '3840x2160', 'high', 'source')
    check('4K normal video (3840 × 2160)', r and r['v']['width'] == 3840 and r['v']['height'] == 2160 and int(r['v']['nb_read_frames']) == 60, r and r['v'])
    r, e, est = export(pg, 'vert', '2160x3840', 'standard', 'source')
    check('4K vertical video (2160 × 3840)', r and r['v']['width'] == 2160 and r['v']['height'] == 3840, r and r['v'])
    r, e, est = export(pg, 'portrait', '1080x1350', 'high', '25')
    check('estimate follows the chosen frame rate', '25 fps' in est, est)
    check('portrait file name', r and r['name'] == 'VID_20261130_101500-portrait-1080.mp4', r and r['name'])
    check('portrait 4:5 at 25 fps', r and r['v']['width'] == 1080 and r['v']['height'] == 1350 and r['v']['avg_frame_rate'] == '25/1', r and r['v'])
    r, e, est = export(pg, 'square', '2160x2160', 'high', '30', sound=False)
    check('square 2160 at 30 fps without sound', r and r['v']['width'] == 2160 and r['v']['avg_frame_rate'] == '30/1' and not r['a'], r and (r['v'], r['a']))
    r, e, est = export(pg, 'v360', '3840x1920', 'max', 'source')
    proj = r and [sd.get('projection') for sd in r['v'].get('side_data_list', [])]
    check('4K 360 video, tagged as 360, with sound', r and r['v']['width'] == 3840 and 'equirectangular' in (proj or []) and r['a'], (r and r['v'], proj))
    for f in ['x_VID_20261130_101500-reframed-720p.mp4', 'x_VID_20261130_101500-reframed-4k.mp4', 'x_VID_20261130_101500-360-4k.mp4']:
        dec = subprocess.run(['ffmpeg', '-v', 'error', '-i', '/tmp/poc/' + f, '-f', 'null', '-'], capture_output=True, text=True)
        check(f'{f[2:]} decodes without errors', not dec.stderr.strip(), dec.stderr[:200])
    check('no page errors', not errs, errs[:3])
    b.close()
print(f'{ok} passed, {fail} failed')
