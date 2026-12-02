"""Step 1 checks: joined parts, preview/full switch, sound, saving to a file."""
import sys, time, base64, subprocess, json
sys.path.insert(0, '/tmp/poc')
from serve import serve
from playwright.sync_api import sync_playwright

s = serve('/home/claude/insv/dist'); PORT = s.server_address[1]
ok = fail = 0
def check(name, cond, extra=''):
    global ok, fail
    if cond: ok += 1
    else: fail += 1
    print(('PASS ' if cond else 'FAIL ') + name + (('  ' + str(extra)) if extra else ''))

STUB = """
window.showSaveFilePicker = async (o) => {
  window.__pickerAsked = o.suggestedName;
  const dir = await navigator.storage.getDirectory();
  return await dir.getFileHandle('export.mp4', { create: true });
};"""

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--autoplay-policy=no-user-gesture-required'])
    pg = b.new_page(viewport={'width': 1400, 'height': 950}, accept_downloads=True)
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'favicon' not in m.text and '404' not in m.text else None)
    pg.goto(f'http://127.0.0.1:{PORT}/jfdi-360-poc.html')
    pg.add_script_tag(content=STUB)

    # folder with two recordings
    try:
        pg.set_input_files('#folder', '/tmp/poc/rec')
    except Exception as e:
        print('folder input not supported by this Playwright, using the file list', e)
        import glob
        pg.set_input_files('#files', sorted(glob.glob('/tmp/poc/rec/*')))
    pg.wait_for_selector('#recs:not([hidden])', timeout=20000)
    items = pg.locator('#reclist li').all_inner_texts()
    check('recording picker lists 2 recordings', len(items) == 2, items)
    pg.click('#reclist button >> nth=1')
    pg.wait_for_selector('#ed:not([hidden])', timeout=60000); pg.wait_for_timeout(800)
    info = pg.inner_text('#info'); print(info)
    check('full quality joined from 2 parts', 'Full quality: 2 parts' in info)
    check('preview joined from 2 parts', 'Preview: 2 parts' in info)
    check('preview switch shown, Fast selected', pg.is_visible('#pv') and 'on' in (pg.get_attribute('#pv-fast', 'class') or ''))
    dur = pg.evaluate('[window.__360.src.duration, window.__360.full.duration]')
    check('timeline covers both parts (~11.4 s)', 11.0 < min(dur) < 11.6, dur)

    # seek across the part boundary on both sources
    for src in ['fast', 'full']:
        pg.click('#pv-' + src); pg.wait_for_timeout(500)
        for t in [5.9, 6.05, 9.0]:
            pg.evaluate(f'window.__360api.seekTo({t})')
            pg.wait_for_function(f'Math.abs(window.__360.t-{t})<0.05', timeout=20000)
        pg.click('[data-mode=flat]'); pg.wait_for_timeout(300)
        pg.locator('.stage').screenshot(path=f'/tmp/poc/s1_{src}_9s.png')
        check(f'{src}: seeks across the part boundary', True)
    pg.click('#pv-fast'); pg.wait_for_timeout(300)

    # play over the boundary with sound
    pg.evaluate('window.__360api.seekTo(4.5)'); pg.wait_for_function('Math.abs(window.__360.t-4.5)<0.05')
    pg.click('#b-play'); pg.wait_for_timeout(1500)
    a = pg.evaluate('window.__360.aud ? {decoded: window.__360.aud.decoded, state: window.__360.aud.ctx && window.__360.aud.ctx.state, err: String(window.__360.aud.err||"")} : null')
    pg.wait_for_timeout(3500)
    t = pg.evaluate('window.__360.t'); pg.click('#b-play'); pg.wait_for_timeout(300)
    check('sound decoded and scheduled while playing', bool(a) and a['decoded'] > 20 and not a['err'], a)
    check('playback crossed into part 2', t > 6.2, t)
    pg.click('#b-sound'); check('sound button toggles', pg.inner_text('#b-sound') == 'Sound off'); pg.click('#b-sound')

    # export 4 s across the boundary, saved through the file picker
    pg.evaluate('window.__360api.seekTo(4)'); pg.wait_for_function('Math.abs(window.__360.t-4)<0.05'); pg.click('#b-addseg')
    pg.evaluate('window.__360api.seekTo(8)'); pg.wait_for_function('Math.abs(window.__360.t-8)<0.05'); pg.click('#sel-setb')
    pg.select_option('#x-shape', 'v360'); pg.select_option('#x-size', '1920x960')
    t0 = time.time(); pg.click('#b-export')
    pg.wait_for_function('window.__lastExport', timeout=300000)
    le = pg.evaluate('({name: window.__lastExport.name, frames: window.__lastExport.frames, toFile: window.__lastExport.toFile, asked: window.__pickerAsked})')
    print('export', round(time.time() - t0, 1), 's', le, pg.inner_text('#xtext'))
    check('export went to the chosen file', le['toFile'] and le['asked'] == 'VID_20261130_101500-360-2k.mp4', le)
    data = pg.evaluate('''async () => { const d = await navigator.storage.getDirectory(); const f = await (await d.getFileHandle('export.mp4')).getFile();
      const b = new Uint8Array(await f.arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode.apply(null, b.subarray(i, i + 32768)); return btoa(s); }''')
    open('/tmp/poc/s1_export.mp4', 'wb').write(base64.b64decode(data))
    pr = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'stream=codec_name,width,height,nb_frames,duration', '-of', 'json', '/tmp/poc/s1_export.mp4'], capture_output=True, text=True)
    st = json.loads(pr.stdout)['streams']; print(st)
    check('file export: H.264 1920x960 with 120 frames', st[0]['codec_name'] == 'h264' and st[0]['width'] == 1920 and int(st[0]['nb_frames']) == 120, st[0])
    check('file export: has sound of the same length', len(st) > 1 and abs(float(st[1]['duration']) - 4.0) < 0.1, st[1:] )
    dec = subprocess.run(['ffmpeg', '-v', 'error', '-i', '/tmp/poc/s1_export.mp4', '-f', 'null', '-'], capture_output=True, text=True)
    check('file export decodes without errors', dec.returncode == 0 and not dec.stderr.strip(), dec.stderr[:300])
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', '/tmp/poc/s1_export.mp4', '-vf', "select='between(n,57,62)',scale=480:-1,tile=2x3", '-frames:v', '1', '/tmp/poc/s1_boundary.jpg'])

    # export without the save window (Firefox/Safari path): download from memory
    pg.evaluate('delete window.showSaveFilePicker; window.__lastExport = null')
    pg.select_option('#x-shape', 'wide'); pg.select_option('#x-size', '1920x1080')
    with pg.expect_download(timeout=300000) as dl: pg.click('#b-export')
    dl.value.save_as('/tmp/poc/s1_dl.mp4')
    pr = subprocess.run(['ffprobe', '-v', 'error', '-count_frames', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', '/tmp/poc/s1_dl.mp4'], capture_output=True, text=True)
    check('download fallback still works', pr.stdout.split()[0] == '120', pr.stdout)

    # a single LRV file still opens on its own
    pg.click('#b-back')
    pg.set_input_files('#files', '/mnt/user-data/uploads/360/LRV_20261101_080446_01_003.lrv')
    pg.wait_for_selector('#ed:not([hidden])', timeout=60000); pg.wait_for_timeout(800)
    info = pg.inner_text('#info')
    check('single LRV opens, no preview switch', 'Preview: both lenses' in info and not pg.is_visible('#pv'), info.splitlines()[:3])
    check('no page errors', not errs, errs[:5])
    b.close()
print(f'{ok} passed, {fail} failed')
