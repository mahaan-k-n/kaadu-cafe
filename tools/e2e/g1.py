from playwright.sync_api import sync_playwright
import subprocess, json
B='http://localhost:8780'
def sh(c): return subprocess.run(c,shell=True,capture_output=True,text=True).stdout.strip()
QR=json.loads(sh("curl -s -b /tmp/e2e/cj localhost:8780/api/staff/qr"))
tok={p['id']:p['token'] for p in QR['places']}
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    ctx=b.new_context(viewport={'width':390,'height':844}, is_mobile=True, has_touch=True); pg=ctx.new_page()
    errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)+' | '+str(getattr(e,'stack',''))[:300]))
    pg.goto(B+'/o/'+tok['T03']); pg.wait_for_timeout(2500)
    pg.screenshot(path='/tmp/e2e/g_open.png')
    print('PLACE ok:', pg.evaluate("document.body.innerText.includes('T03')||document.body.innerText.includes('Table 03')||document.body.innerText.includes('3')"))
    print('menu items:', pg.evaluate("KC.MENU.length"), 'ERRS', errs)
    b.close()
