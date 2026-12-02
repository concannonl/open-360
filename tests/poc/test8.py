"""Parts and speeds: building an edit from several parts and recordings, playing it, exporting it."""
import sys, time, base64, subprocess, json, glob
import numpy as np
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
def part(pg, a, b, speed):
    seek(pg, a); pg.click('#b-addseg'); seek(pg, b); pg.click('#sel-setb')
    pg.click(f'#sel-speed [data-sp="{speed}"]')
def export(pg, out):
    pg.evaluate('window.__lastExport = null'); t0 = time.time()
    pg.click('#b-export'); pg.wait_for_function('window.__lastExport', timeout=900000)
    le = pg.evaluate('({name: window.__lastExport.name, frames: window.__lastExport.frames, audio: window.__lastExport.audio})')
    open(out, 'wb').write(base64.b64decode(pg.evaluate(READ, le['name'])))
    print('  export', le, round(time.time() - t0), 's |', pg.inner_text('#xtext'), flush=True)
    return le
def probe(fn):
    pr = subprocess.run(['ffprobe', '-v', 'error', '-count_frames', '-show_entries', 'stream=codec_type,nb_read_frames,duration', '-of', 'json', fn], capture_output=True, text=True)
    return json.loads(pr.stdout)['streams']

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome')
    pg = b.new_page(viewport={'width': 1400, 'height': 1000})
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(f'http://127.0.0.1:{PORT}/jfdi-360-poc.html'); pg.add_script_tag(content=STUB)
    pg.set_input_files('#files', sorted(glob.glob('/tmp/poc/rec/*20261130_101500*')))
    pg.wait_for_selector('#ed:not([hidden])', timeout=60000)
    pg.wait_for_function('!document.getElementById("stab-msg").textContent.startsWith("Reading")', timeout=30000)

    check('empty storyboard explains what to do', 'Your video is empty' in pg.inner_text('#cards'))
    check('export button says it exports the whole recording', 'whole recording' in pg.inner_text('#b-export'), pg.inner_text('#b-export'))
    seek(pg, 2); pg.click('#b-addseg')
    g = pg.evaluate('window.__360.segs.map(g => [g.a, g.b, g.speed])')
    check('Add a part makes a 5-second part at the playhead and selects it', len(g) == 1 and abs(g[0][1] - g[0][0] - 5) < 0.01 and pg.is_visible('#segedit'), g)
    check('a tip explains the handles', 'orange handles' in pg.inner_text('#toast'))
    # drag the end handle on the timeline to about 3 s
    box = pg.locator('#seek').bounding_box(); hb = pg.locator('#hB').bounding_box(); d = pg.evaluate('window.__360.src.duration')
    pg.mouse.move(hb['x'] + hb['width'] / 2, hb['y'] + hb['height'] / 2); pg.mouse.down()
    pg.mouse.move(box['x'] + box['width'] * 3 / d, hb['y'] + 5, steps=8); pg.mouse.up(); pg.wait_for_timeout(500)
    g = pg.evaluate('window.__360.segs[0]')
    check('dragging the end handle sets where the part ends', abs(g['b'] - 3) < 0.2, (g['a'], g['b']))
    pg.click('#sel-seta') if False else None
    seek(pg, 1); pg.click('#sel-seta')
    check('Start here moves the start', abs(pg.evaluate('window.__360.segs[0].a') - 1) < 0.05)
    part(pg, 4, 10, 4); part(pg, 8, 9, 0.5)
    pg.wait_for_function('document.querySelectorAll("#cards .card img").length === 3', timeout=60000)
    check('each part card gets a picture', True)
    items = pg.locator('#cards .card[data-i]').all_inner_texts()
    check('three part cards', len(items) == 3, [i.replace('\n', ' ') for i in items])
    check('total length 5.5 s (2 + 6/4 + 1/0.5)', '0:05.5' in pg.inner_text('#segtotal'), pg.inner_text('#segtotal'))
    check('export button counts the parts', '3 parts' in pg.inner_text('#b-export'), pg.inner_text('#b-export'))
    check('speed shown on the card', '4×' in items[1] and '½×' in items[2], items)
    # drag card 3 onto card 2 to reorder
    pg.locator('.card[data-i="2"]').drag_to(pg.locator('.card[data-i="1"]')); pg.wait_for_timeout(300)
    order = [round(x) for x in pg.evaluate('window.__360.segs.map(g => g.a)')]
    check('dragging a card reorders the parts', order == [1, 8, 4], order)
    pg.click('.card[data-i="2"]'); pg.wait_for_timeout(800)
    pg.click('#sel-left'); order = [round(x) for x in pg.evaluate('window.__360.segs.map(g => g.a)')]
    check('Move earlier works', order == [1, 4, 8], order)
    pg.click('#sel-right'); order = [round(x) for x in pg.evaluate('window.__360.segs.map(g => g.a)')]
    check('Move later works', order == [1, 8, 4], order)
    check('selected part shown with handles, the others as green bars', pg.is_visible('#selr') and pg.locator('#segmarks b').count() == 2)

    # a keyframe on this recording
    seek(pg, 1); pg.evaluate('Object.assign(window.__360,{yaw:0,pitch:0,fov:90}); window.__360api.addKf()')
    seek(pg, 3); pg.evaluate('Object.assign(window.__360,{yaw:90,pitch:0,fov:90}); window.__360api.addKf()')

    # open a second recording
    pg.click('#b-back'); check('"Back to the editor" offered', pg.is_visible('#back-ed'))
    pg.set_input_files('#files', '/tmp/poc/rec2/VID_20261130_135129_00_001.insv')
    pg.wait_for_function('window.__360.clips.length === 2', timeout=60000)
    pg.wait_for_function('!document.getElementById("stab-msg").textContent.startsWith("Reading")', timeout=30000)
    check('recording switcher shows both', pg.is_visible('#clipbar') and pg.locator('#clipsel option').count() == 2)
    check('new recording starts without keyframes', pg.evaluate('window.__360.kfs.length') == 0)
    pg.click('[data-stab=lock]')
    part(pg, 5, 8, 1)
    check('part from the second recording added, with its name on the card', pg.locator('#cards .card[data-i]').count() == 4 and 'Nov 30' in pg.inner_text('.card[data-i="3"]'))
    # back to the first: its keyframes come back
    pg.select_option('#clipsel', index=0); pg.wait_for_timeout(1500)
    check('switching back restores that recording\'s keyframes', pg.evaluate('window.__360.kfs.length') == 2)

    # play the edit
    pg.click('#b-segplay'); pg.wait_for_timeout(2500)
    lab = pg.inner_text('#time'); pg.click('#b-segplay'); pg.wait_for_timeout(800)
    check('Play your video plays the parts', lab.startswith('Your video') and 'of 4' in lab, lab)

    # export all four parts (two recordings with different sound setups -> no sound)
    pg.select_option('#x-shape', 'wide'); pg.select_option('#x-size', '1920x1080')
    le = export(pg, '/tmp/poc/ed_all.mp4')
    st = probe('/tmp/poc/ed_all.mp4'); v = [x for x in st if x['codec_type'] == 'video'][0]
    expect = sum(max(1, round((g[1] - g[0]) / g[2] * 30000 / 1001)) for g in pg.evaluate('window.__360.segs.map(g => [g.a, g.b, g.speed])'))
    check(f'4-part export has {expect} frames', int(v['nb_read_frames']) == expect, v)
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', '/tmp/poc/ed_all.mp4', '-vf', "select='not(mod(n\\,30))',scale=384:216,tile=3x3", '-frames:v', '1', '/tmp/poc/ed_all.jpg'])

    # just the first recording's parts: sound copied for 1x, silence for the rest
    pg.click('.card[data-i="3"]'); pg.wait_for_timeout(1500); pg.click('#sel-del')
    check('Delete part removes it', pg.locator('#cards .card[data-i]').count() == 3)
    le = export(pg, '/tmp/poc/ed_one.mp4')
    st = probe('/tmp/poc/ed_one.mp4'); print('  ', st)
    a = [x for x in st if x['codec_type'] == 'audio']
    check('one-recording export has sound', le['audio'] and a, st)
    if a:
        check('sound as long as the video (5.5 s)', abs(float(a[0]['duration']) - 5.5) < 0.1, a[0]['duration'])
        pcm = np.frombuffer(subprocess.run(['ffmpeg', '-v', 'error', '-i', '/tmp/poc/ed_one.mp4', '-ac', '1', '-ar', '8000', '-f', 's16le', '-'], capture_output=True).stdout, np.int16).astype(float)
        rms = lambda x0, x1: float(np.sqrt(np.mean(pcm[int(x0 * 8000):int(x1 * 8000)] ** 2)))
        print('   rms 0-2s', round(rms(0.1, 1.9), 1), ' 2.1-5.4s', round(rms(2.1, 5.4), 1))
        check('normal-speed part has sound, slow and fast parts are silent', rms(0.1, 1.9) > 20 and rms(2.1, 5.4) < 1)
    dec = subprocess.run(['ffmpeg', '-v', 'error', '-i', '/tmp/poc/ed_one.mp4', '-f', 'null', '-'], capture_output=True, text=True)
    check('export decodes without errors', not dec.stderr.strip(), dec.stderr[:300])
    check('no page errors', not errs, errs[:3])
    b.close()
print(f'{ok} passed, {fail} failed')
