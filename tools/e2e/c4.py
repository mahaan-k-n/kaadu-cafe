from playwright.sync_api import sync_playwright
import subprocess, json
B='http://localhost:8780'
def api(path): return json.loads(subprocess.run(f"curl -s -b /tmp/e2e/cj {B}{path}",shell=True,capture_output=True,text=True).stdout)
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    pg=b.new_page(viewport={'width':1280,'height':900})
    errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)+' | '+str(getattr(e,'stack',''))[:400]))
    pg.goto(B+'/app/counter.html'); pg.wait_for_timeout(600)
    pg.fill('#kcr-h','owner'); pg.fill('#kcr-p','482916'); pg.click('#kcr-login button'); pg.wait_for_timeout(2000)
    pg.click('[data-tab=sale]'); pg.wait_for_timeout(500)
    adds=pg.query_selector_all('[data-act=sadd]'); print('add buttons', len(adds))
    adds[0].click(); adds[0].click(); pg.wait_for_timeout(300)
    pg.fill('#sph','9123456780')
    pg.click('[data-act=charge]'); pg.wait_for_timeout(2000)
    print('toast:', pg.inner_text('#toast') if pg.query_selector('#toast') else '')
    pg.screenshot(path='/tmp/e2e/c_sale_done.png')
    bills=api('/api/staff/bills')['bills']; print('bills', [(x['no'],x['total'],x['kinds']) for x in bills])
    o=api('/api/staff/orders')['orders']; print('orders', [(x['token'],x['kind'],x['status']) for x in o])
    # group bus
    pg.click('[data-act=dlgclose]'); pg.wait_for_timeout(300)
    pg.click('[data-tab=groups]'); pg.wait_for_timeout(500)
    pg.fill('#bs-n','Sri Ganesh Travels'); pg.fill('#bs-v','ka09 4412'); pg.fill('#bs-d','Ramesh'); pg.fill('#bs-p','38'); pg.fill('#bs-e','15')
    pg.evaluate("document.querySelector('#bs-s').selectedIndex=1")
    pg.click('form[data-act=busadd] button[type=submit], form[data-act=busadd] button'); pg.wait_for_timeout(1500)
    print('bus msg:', pg.inner_text('#bs-msg'))
    print('buses api', [(x['name'],x['status'],x['mins']) for x in api('/api/staff/buses')['buses']])
    bid=api('/api/staff/buses')['buses'][0]['id']
    pg.evaluate(f"KC.busArrive('{bid}')"); pg.wait_for_timeout(1500)
    print('after arrive:', [(x['token'],x['kind'],x['status'],x['total']) for x in api('/api/staff/orders')['orders'] if x['kind']=='group'])
    pg.screenshot(path='/tmp/e2e/c_groups.png')
    print('ERRS', errs)
    b.close()
