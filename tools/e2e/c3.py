from playwright.sync_api import sync_playwright
import subprocess, json
B='http://localhost:8780'
def api(path): return json.loads(subprocess.run(f"curl -s -b /tmp/e2e/cj {B}{path}",shell=True,capture_output=True,text=True).stdout)
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    pg=b.new_page(viewport={'width':1280,'height':900})
    errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(B+'/app/counter.html'); pg.wait_for_timeout(600)
    pg.fill('#kcr-h','owner'); pg.fill('#kcr-p','482916'); pg.click('#kcr-login button'); pg.wait_for_timeout(2000)
    for t in ['sale','orders','bills','reports','guests','groups','rush','settings']:
        sel=f"[data-tab={t}]"
        if not pg.query_selector(sel): print('no tab',t, [x.get_attribute('data-tab') for x in pg.query_selector_all('[data-tab]')]); break
        pg.click(sel); pg.wait_for_timeout(700)
        print(t, 'ok', len(pg.inner_text('main'))if pg.query_selector('main') else '')
        if t in ('sale','reports','settings','rush'): pg.screenshot(path=f'/tmp/e2e/c_{t}.png')
    pg.click('[data-tab=sale]'); pg.wait_for_timeout(500)
    print('sale acts:', pg.evaluate("[...new Set([...document.querySelectorAll('#panel [data-act]')].map(e=>e.dataset.act))]"))
    print('ERRS', errs)
    b.close()
