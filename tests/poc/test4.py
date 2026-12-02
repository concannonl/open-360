import sys,time
sys.path.insert(0,'/tmp/poc')
from serve import serve
from playwright.sync_api import sync_playwright
s=serve('/home/claude/insv/dist'); PORT=s.server_address[1]
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome')
    pg=b.new_page(viewport={'width':1400,'height':950})
    pg.goto(f'http://127.0.0.1:{PORT}/jfdi-360-poc.html')
    t=time.time(); pg.set_input_files('#files','/tmp/poc/big_sparse.mp4')
    pg.wait_for_selector('#ed:not([hidden])',timeout=60000); pg.wait_for_timeout(1000)
    print('opened 5 GB file in',round(time.time()-t,2),'s'); print(pg.inner_text('#info'))
    pg.evaluate('window.__360api.seekTo(4.5)'); pg.wait_for_function('Math.abs(window.__360.t-4.5)<0.1',timeout=20000)
    pg.click('[data-mode=flat]'); pg.wait_for_timeout(300); pg.locator('.stage').screenshot(path='/tmp/poc/big_flat.png'); print('seek ok, t=',pg.evaluate('window.__360.t'))
    b.close()
