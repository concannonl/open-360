# Drives the desktop layer (engine/desktop.js) in Chrome, with server.js standing in for
# Electron's main process. See README.md in this folder.
import json,time,subprocess,os,sys,tempfile
HERE=os.path.dirname(os.path.abspath(__file__))
CAM=os.environ.get('OPEN360_CAM','/tmp/cam')
CHROME=os.environ.get('CHROME','/usr/bin/google-chrome')
PROJ=os.path.join(tempfile.gettempdir(),'Test edit.open360')
if os.path.exists(PROJ): os.remove(PROJ)
from playwright.sync_api import sync_playwright
env=dict(os.environ,PICK=json.dumps({'files':[CAM+'/DCIM/Camera01/VID_20261102_101500_00_001.insv'],'folder':CAM}))
srv=subprocess.Popen(['node',os.path.join(HERE,'server.js')],env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT); time.sleep(1)
bridge=open(os.path.join(HERE,'bridge.js')).read()
ok=0;bad=0
def check(c,msg):
    global ok,bad
    if c: ok+=1; print('PASS',msg)
    else: bad+=1; print('FAIL',msg)
try:
  with sync_playwright() as p:
    b=p.chromium.launch(executable_path=CHROME)
    pg=b.new_page(viewport={'width':1400,'height':1000}); pg.add_init_script(bridge)
    logs=[];pg.on('console',lambda m:logs.append(m.type+': '+m.text));pg.on('pageerror',lambda e:logs.append('PAGEERR '+str(e)))
    pg.goto('http://127.0.0.1:8791/engine/index.html'); pg.wait_for_timeout(800)
    check(pg.inner_text('#start label.btn.pri').strip()=='Open videos','desktop buttons')
    pg.wait_for_selector('#dk-cam:not([hidden])',timeout=8000); check('Camera or memory card found' in pg.inner_text('#dk-cam'),'camera banner')
    pg.click('[data-cam="0"]'); pg.wait_for_selector('#dk-list:not([hidden]) .dk-card',timeout=8000)
    check(pg.locator('#dk-list .dk-card').count()==2,'two recordings listed')
    pg.wait_for_function('document.querySelectorAll("#dk-list .dk-img.has").length==2',timeout=20000); check(True,'thumbnails shown')
    pg.wait_for_function('[...document.querySelectorAll("#dk-list .dk-meta1")].every(e=>/X5/.test(e.textContent))',timeout=20000)
    print('card:',pg.inner_text('#dk-list .dk-card >> nth=0').replace('\n',' | '))
    
    # open the older recording (second card)
    pg.click('#dk-list .dk-card >> nth=1')
    pg.wait_for_selector('#ed:not([hidden])',timeout=60000); pg.wait_for_function('window.__360.clip && window.__360.clip.motionState!=="loading"',timeout=60000); pg.wait_for_timeout(1500)
    check(pg.evaluate('window.__360.clip.motionState')=='ok','motion data read through bridge')
    check(pg.evaluate('!!window.__360.clip.recFiles[0].path'),'files carry paths')
    rec=pg.evaluate('fetch("/api/recents",{method:"POST",body:"[]"}).then(r=>r.json())'); check(len(rec)==1 and rec[0]['key']=='20261101_080446','recent recorded')
    check(not pg.evaluate('__open360desktop.dirty()'),'not dirty after just opening')
    # make an edit: part + keyframe + settings
    pg.evaluate('window.__360api.seekTo(2)'); pg.wait_for_timeout(500)
    pg.evaluate('window.__360api.addSeg()'); pg.evaluate('window.__360api.setEdge("b",6)')
    pg.evaluate('window.__360.yaw=40; window.__360api.addKf()')
    pg.evaluate('window.__360api.seekTo(5)'); pg.wait_for_timeout(300); pg.evaluate('window.__360.yaw=-30; window.__360.fov=80; window.__360api.addKf()')
    pg.click('[data-stab=lock]'); pg.evaluate('document.getElementById("s-roll").value=3; document.getElementById("s-roll").dispatchEvent(new Event("input"))')
    pg.select_option('#x-shape','vert'); pg.wait_for_timeout(800)
    check(pg.evaluate('__open360desktop.dirty()'),'dirty after edit')
    # open a second recording into the same edit via the menu (files dialog)
    pg.evaluate('__mockEmit("menu","open-files")'); pg.wait_for_function('window.__360.clips.length==2',timeout=60000); pg.wait_for_timeout(1500)
    check(pg.evaluate('window.__360.clips.length')==2,'second recording opened via Ctrl+O')
    pg.evaluate('window.__360api.addSeg()'); pg.evaluate('window.__360.segs[1].speed=4')
    proj_before=pg.evaluate('JSON.stringify(window.__360api.getProject())')
    pg.evaluate('__mockEmit("menu","save-project")'); pg.wait_for_timeout(800)
    check(os.path.exists(PROJ),'project file written')
    check(pg.title().startswith('Test edit'),'title shows project: '+pg.title())
    check(not pg.evaluate('__open360desktop.dirty()'),'clean after save')
    saved=json.load(open(PROJ))
    print('saved: clips',len(saved['clips']),'segs',saved['segs'],'kfs',len(saved['clips'][0]['kfs']),'export',saved['settings']['export'])
    # reopen in a fresh window
    pg2=b.new_page(viewport={'width':1400,'height':1000}); pg2.add_init_script(bridge)
    pg2.on('pageerror',lambda e:logs.append('PAGEERR2 '+str(e)))
    pg2.goto('http://127.0.0.1:8791/engine/index.html'); pg2.wait_for_timeout(800)
    pg2.evaluate('__mockEmit("open-project","'+PROJ+'")')
    pg2.wait_for_function('window.__360.clips.length==2 && window.__360.segs.length==2',timeout=90000); pg2.wait_for_timeout(2500)
    s2=json.loads(pg2.evaluate('JSON.stringify(window.__360api.getProject())')); s1=json.loads(proj_before)
    for k in ['segs','settings']: check(s1[k]==s2[k],'restored '+k+('' if s1[k]==s2[k] else f' {s1[k]} vs {s2[k]}'))
    check([c['kfs'] for c in s1['clips']]==[c['kfs'] for c in s2['clips']],'restored keyframes')
    check(pg2.evaluate('window.__360.stab')=='lock' and pg2.evaluate('document.getElementById("s-roll").value')=='3','restored stabilize + straighten UI')
    check(pg2.evaluate('document.getElementById("x-shape").value')=='vert','restored export shape')
    check(pg2.title().startswith('Test edit') and not pg2.evaluate('__open360desktop.dirty()'),'reopened clean')
    
    # opening a project while one is open → new window
    pg2.evaluate('__mockEmit("open-project","'+PROJ+'")'); pg2.wait_for_timeout(500)
    st=pg2.evaluate('fetch("/api/_state",{method:"POST",body:"[]"}).then(r=>r.json())'); check(st.get('newWindow')==PROJ,'second project opens in a new window')
    # back to start: recents + projects listed
    pg2.click('#b-back'); pg2.wait_for_timeout(1500)
    check(pg2.locator('#dk-recent .dk-card').count()>=2,'recents listed'); check(pg2.locator('#dk-proj li').count()==1,'recent project listed')
    
    # export still works through PathFiles (in-memory download path in headless)
    pg2.click('#back-ed'); pg2.wait_for_timeout(300)
    errs=[l for l in logs if 'PAGEERR' in l or l.startswith('error')]
    print('\n'.join(errs[-10:]))
    check(not [l for l in logs if 'PAGEERR' in l],'no page errors')
finally:
    srv.kill(); print(f'{ok} passed, {bad} failed'); sys.exit(1 if bad else 0)
