import sys,time,json,subprocess
sys.path.insert(0,'/tmp/poc')
from serve import serve
from playwright.sync_api import sync_playwright
s=serve('/home/claude/insv/dist',8766)
LRV='/mnt/user-data/uploads/360/LRV_20261101_080446_01_003.lrv'
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome')
    pg=b.new_page(viewport={'width':1400,'height':950}, accept_downloads=True)
    logs=[]; pg.on('console',lambda m: logs.append(m.type+': '+m.text)); pg.on('pageerror',lambda e: logs.append('PAGEERR '+str(e)))
    pg.goto('http://127.0.0.1:8766/jfdi-360-poc.html')
    t=time.time(); pg.set_input_files('#files',LRV)
    pg.wait_for_selector('#ed:not([hidden])',timeout=60000)
    pg.wait_for_function('window.__360.t>=0 && document.querySelector("#time").textContent.startsWith("0:00")',timeout=30000)
    pg.wait_for_timeout(1500); print('open',round(time.time()-t,2)); print(pg.inner_text('#info')); print(pg.inner_text('#err') if pg.is_visible('#err') else 'no err')
    print(json.dumps(pg.evaluate('JSON.stringify(window.__360.src.calib)')))
    t=time.time(); pg.evaluate('window.__360api.seekTo(60)'); pg.wait_for_function('Math.abs(window.__360.t-60)<0.1',timeout=30000); print('seek60',round(time.time()-t,2))
    for m in ['look','flat','planet','raw']:
        pg.click(f'[data-mode={m}]'); pg.wait_for_timeout(400); pg.screenshot(path=f'/tmp/poc/ui_{m}.png')
    print('\n'.join(logs[-20:]))
    b.close()
