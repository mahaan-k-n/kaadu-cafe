from playwright.sync_api import sync_playwright
import subprocess, json, re
B='http://localhost:8780'
def sh(c): return subprocess.run(c,shell=True,capture_output=True,text=True).stdout.strip()
def api(path, body=None):
    c=f"curl -s -b /tmp/e2e/cj {B}{path}" + (f" -H 'content-type: application/json' -d '{json.dumps(body)}'" if body is not None else "")
    return json.loads(sh(c))
QR=api('/api/staff/qr'); tok={p['id']:p['token'] for p in QR['places']}
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    ctx=b.new_context(viewport={'width':390,'height':844}, is_mobile=True, has_touch=True); pg=ctx.new_page()
    errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)+' | '+str(getattr(e,'stack',''))[:300]))
    pg.goto(B+'/o/'+tok['T03']); pg.wait_for_timeout(1500)
    pg.click('text=See the menu'); pg.wait_for_timeout(800)
    pg.screenshot(path='/tmp/e2e/g_menu.png')
    # add two dishes through the page's own add function
    pg.evaluate("addItem('idli'); addItem('idli'); addItem('coffee');"); pg.wait_for_timeout(300)
    pg.evaluate("state.phone='9988776655'; document.querySelector('#phone-input') && (document.querySelector('#phone-input').value='9988776655')")
    pg.evaluate("placeOrder()"); pg.wait_for_timeout(2500)
    o=pg.evaluate("JSON.stringify(live() && {token:live().token,status:live().status,total:live().total,eta:KC.etaMin(live())})")
    print('guest live order:', o)
    pg.screenshot(path='/tmp/e2e/g_status1.png')
    # kitchen advances; guest status must follow live
    oid=pg.evaluate("live().id")
    api(f'/api/staff/orders/{oid}/advance', {}); pg.wait_for_timeout(1500)
    print('after cook   :', pg.evaluate("live().status"))
    api(f'/api/staff/orders/{oid}/advance', {}); pg.wait_for_timeout(1500)
    print('after ready  :', pg.evaluate("live().status"))
    api(f'/api/staff/orders/{oid}/advance', {}); pg.wait_for_timeout(1500)
    print('after served :', pg.evaluate("live().status"))
    pg.screenshot(path='/tmp/e2e/g_status2.png')
    out=sh("curl -s -b /tmp/e2e/cj -H 'content-type: application/json' -d '{\"idem\":\"e2e-bill-%s\",\"place\":\"T03\",\"mode\":\"upi\"}' %s/api/staff/bills" % (__import__('time').strftime('%H%M%S'), B))
    bill=json.loads(out)['bill']; print('bill', bill['no'], bill['total'])
    pg.wait_for_timeout(2500)
    print('after paid   :', pg.evaluate("live().status"), 'bill in mirror:', pg.evaluate("!!KC.billByNo(live().billNo)"), 'reward:', pg.evaluate("JSON.stringify(live().reward||null)"))
    pg.wait_for_timeout(800); pg.screenshot(path='/tmp/e2e/g_after.png')
    r=pg.evaluate("KC.submitReview(live().id, 5, 'Lovely idli').then(r=>JSON.stringify(r))"); print('review:', r)
    r=pg.evaluate("KC.sendReceipt(live().id, 'whatsapp', '9988776655').then(r=>JSON.stringify({ok:r.ok,err:r.error}))"); print('receipt:', r)
    print('ERRS', errs)
    b.close()
