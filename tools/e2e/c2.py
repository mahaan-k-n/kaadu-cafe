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
    # serve token 1 (table T02)
    pg.evaluate("""async()=>{ const o=KC.db().orders.find(x=>x.token===1); for(let i=0;i<3;i++) await KC.advance(o.id); }""")
    pg.wait_for_timeout(800)
    print('status', pg.evaluate("KC.db().orders.map(o=>o.token+':'+o.status).join(' ')"))
    pg.click('[data-act=sel][data-p=T02]'); pg.wait_for_timeout(900)
    pg.screenshot(path='/tmp/e2e/c_table.png')
    print('settle btn:', pg.is_visible('[data-act=settle]'))
    pg.click('[data-act=settle]'); pg.wait_for_timeout(1800)
    pg.screenshot(path='/tmp/e2e/c_invoice.png')
    print('bills via api:', [(x['no'],x['total'],x['payments'][0]['mode']) for x in api('/api/staff/bills')['bills']])
    print('T02 state after:', pg.evaluate("KC.placeState('T02').s"))
    print('ERRS', errs)
    b.close()
