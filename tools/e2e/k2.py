from playwright.sync_api import sync_playwright
import subprocess, json
B='http://localhost:8780'
def sh(c): return subprocess.run(c,shell=True,capture_output=True,text=True).stdout.strip()
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    ctx=b.new_context(viewport={'width':1280,'height':800}); pg=ctx.new_page()
    errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(B+'/app/kitchen.html'); pg.wait_for_timeout(600)
    pg.fill('#kcr-h','owner'); pg.fill('#kcr-p','482916'); pg.click('#kcr-login button'); pg.wait_for_timeout(1800)
    st=lambda: pg.evaluate("KC.db().orders.map(o=>o.token+':'+o.status).join(' ')")
    print('before', st())
    pg.click('[data-act=adv][data-id]'); pg.wait_for_timeout(1500)
    print('after click', st())
    # someone else (a waiter's phone) advances order 2: the kitchen screen must follow without a reload
    oid=json.loads(sh("curl -s -b /tmp/e2e/cj localhost:8780/api/staff/orders"))['orders'][1]['id']
    sh(f"curl -s -b /tmp/e2e/cj -H 'content-type: application/json' -d '{{}}' localhost:8780/api/staff/orders/{oid}/advance")
    pg.wait_for_timeout(1500)
    print('after remote change', st())
    # stale tap: screen thinks 'new' but server moved on -> must be refused, not skipped
    pg.evaluate("KC.db()"); 
    r=pg.evaluate("""async()=>{ const o=KC.db().orders.find(x=>x.token===2); const r1=await KC.remote.act('POST','/api/staff/orders/'+o.id+'/advance',{from:'new'}); return JSON.stringify(r1).slice(0,160) }""")
    print('stale advance ->', r)
    pg.screenshot(path='/tmp/e2e/k_board2.png')
    print('ERRS', errs)
    b.close()
