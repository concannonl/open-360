import sys,time,json,subprocess
sys.path.insert(0,'/tmp/poc')
from serve import serve
from playwright.sync_api import sync_playwright
s=serve('/home/claude/insv/dist'); PORT=s.server_address[1]
LRV='/mnt/user-data/uploads/360/LRV_20261101_080446_01_003.lrv'
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome')
    pg=b.new_page(viewport={'width':1400,'height':950}, accept_downloads=True)
    logs=[]; pg.on('console',lambda m: logs.append(m.type+': '+m.text) if m.type=='error' else None); pg.on('pageerror',lambda e: logs.append('PAGEERR '+str(e)))
    pg.goto('http://127.0.0.1:'+str(PORT)+'/jfdi-360-poc.html')
    pg.set_input_files('#files',LRV)
    pg.wait_for_selector('#ed:not([hidden])',timeout=60000); pg.wait_for_timeout(1500)
    pg.click('[data-mode=flat]'); pg.wait_for_timeout(300); pg.screenshot(path='/tmp/poc/ui_flat2.png')
    pg.click('[data-mode=raw]'); pg.wait_for_timeout(300); pg.screenshot(path='/tmp/poc/ui_raw.png')
    pg.click('[data-mode=look]')
    # playback rate
    pg.evaluate('window.__360api.seekTo(100)'); pg.wait_for_function('Math.abs(window.__360.t-100)<0.1')
    pg.click('#b-play'); pg.wait_for_timeout(4000); t=pg.evaluate('window.__360.t'); pg.click('#b-play'); print('played 4s ->',round(t-100,2),'s of video')
    # keyframes + trim
    pg.evaluate('window.__360api.seekTo(60)'); pg.wait_for_function('Math.abs(window.__360.t-60)<0.1'); pg.click('#b-in')
    pg.evaluate('Object.assign(window.__360,{yaw:0,pitch:0,fov:80}); window.__360api.addKf()')
    pg.evaluate('window.__360api.seekTo(64)'); pg.wait_for_function('Math.abs(window.__360.t-64)<0.1'); pg.click('#b-out')
    pg.evaluate('Object.assign(window.__360,{yaw:150,pitch:-10,fov:70}); window.__360api.addKf()')
    pg.screenshot(path='/tmp/poc/ui_kf.png')
    for preset in ['flat-16x9','360-2k','flat-9x16']:
        pg.select_option('#x-preset',preset)
        t=time.time()
        with pg.expect_download(timeout=300000) as dl: pg.click('#b-export')
        d=dl.value; out=f'/tmp/poc/out_{preset}.mp4'; d.save_as(out)
        print(preset,round(time.time()-t,1),'s', pg.inner_text('#xtext'))
        print(subprocess.run(['ffprobe','-v','error','-show_entries','stream=codec_name,width,height,nb_frames,duration:stream_side_data','-of','compact',out],capture_output=True,text=True).stdout)
    print('\n'.join(logs[-20:]))
    b.close()
