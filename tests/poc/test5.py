import sys
sys.path.insert(0,'/tmp/poc')
from serve import serve
from playwright.sync_api import sync_playwright
s=serve('/home/claude/insv/dist'); PORT=s.server_address[1]
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome')
    pg=b.new_page(viewport={'width':1400,'height':950})
    pg.goto(f'http://127.0.0.1:{PORT}/jfdi-360-poc.html')
    pg.set_input_files('#files',['/tmp/poc/LRV_20261101_080446_01_004.lrv','/mnt/user-data/uploads/360/LRV_20261101_080446_01_003.lrv'])
    pg.wait_for_selector('#ed:not([hidden])',timeout=60000); pg.wait_for_timeout(1000)
    print(pg.inner_text('#info'))
    pg.set_viewport_size({'width':375,'height':800}); pg.wait_for_timeout(500); pg.screenshot(path='/tmp/poc/phone.png',full_page=True)
    print('overflow', pg.evaluate('document.documentElement.scrollWidth'))
    b.close()
