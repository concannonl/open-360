import sys,time,subprocess
sys.path.insert(0,'/tmp/poc')
from serve import serve
from playwright.sync_api import sync_playwright
s=serve('/home/claude/insv/dist'); PORT=s.server_address[1]
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome')
    pg=b.new_page(viewport={'width':1400,'height':950}, accept_downloads=True)
    logs=[]; pg.on('pageerror',lambda e: logs.append('PAGEERR '+str(e)))
    pg.goto(f'http://127.0.0.1:{PORT}/jfdi-360-poc.html')
    t=time.time(); pg.set_input_files('#files','/mnt/user-data/uploads/360/small sample.insv')
    pg.wait_for_selector('#openerr:not([hidden])',timeout=30000); print('real INSV ->',round(time.time()-t,2),'s:',pg.inner_text('#openerr'))
    print(pg.evaluate('''async()=>{const f=document.getElementById('files').files[0]; const o=await JFDI360Demux.open(f); return o.tracks.map(t=>[t.handler,t.codec,t.width,t.height,t.count,t.fps.toFixed(3)]).concat([o.trailer.offset? 'calib ok':'no calib'])}'''))
    pg.set_input_files('#files','/tmp/poc/twotrack_h264.mp4')
    pg.wait_for_selector('#ed:not([hidden])',timeout=30000); pg.wait_for_timeout(1500)
    print(pg.inner_text('#info'))
    pg.evaluate('window.__360api.seekTo(4)'); pg.wait_for_function('Math.abs(window.__360.t-4)<0.1')
    for m in ['look','flat','raw']:
        pg.click(f'[data-mode={m}]'); pg.wait_for_timeout(400); pg.locator('.stage').screenshot(path=f'/tmp/poc/two_{m}.png')
    pg.select_option('#x-preset','360-4k')
    pg.evaluate('window.__360api.seekTo(1)'); pg.wait_for_function('Math.abs(window.__360.t-1)<0.1'); pg.click('#b-in')
    pg.evaluate('window.__360api.seekTo(2.5)'); pg.wait_for_function('Math.abs(window.__360.t-2.5)<0.1'); pg.click('#b-out')
    t=time.time()
    with pg.expect_download(timeout=300000) as dl: pg.click('#b-export')
    dl.value.save_as('/tmp/poc/two_360.mp4'); print('export',round(time.time()-t,1),pg.inner_text('#xtext'))
    print(subprocess.run(['ffprobe','-v','error','-show_entries','stream=codec_name,profile,level,width,height,nb_frames','-of','compact','/tmp/poc/two_360.mp4'],capture_output=True,text=True).stdout)
    print(logs)
    b.close()
