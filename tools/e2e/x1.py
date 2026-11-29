from playwright.sync_api import sync_playwright
import subprocess, json
B='http://localhost:8780'
def sh(c): return subprocess.run(c,shell=True,capture_output=True,text=True).stdout.strip()
QR=json.loads(sh("curl -s -b /tmp/e2e/cj localhost:8780/api/staff/qr")); tok={p['id']:p['token'] for p in QR['places']}
X='<img src=x onerror=__xss=1>'
def post(body): return sh("curl -s -H 'content-type: application/json' -d '%s' %s/api/orders" % (json.dumps(body).replace("'", "'\\''"), B))[:70]
print(post({'t':tok['P2'],'idem':'xss-bay-0001','mode':'dine','note':X,'car':X,'items':[{'id':'idli','qty':1}]}))
print(post({'t':tok['GRP'],'idem':'xss-grp-0001','mode':'dine','note':X,'items':[{'id':'gs1','qty':10}],'group':{'name':X,'vehicle':'<b>KA</b>','driver':X,'headcount':10}}))
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    for page,tabs in [('kitchen',[]),('staff',['floor','kitchen','groups']),('counter',['floor','orders','groups','bills'])]:
        pg=b.new_page(viewport={'width':1280,'height':900})
        pg.on('dialog', lambda d: (print('DIALOG!', d.message), d.dismiss()))
        pg.goto(B+f'/app/{page}.html'); pg.wait_for_timeout(500)
        pg.fill('#kcr-h','owner'); pg.fill('#kcr-p','482916'); pg.click('#kcr-login button'); pg.wait_for_timeout(2000)
        for t in tabs:
            el=pg.query_selector(f'[data-tab={t}]')
            if el: el.click(); pg.wait_for_timeout(600)
        if page=='counter':
            pg.evaluate("document.querySelector('[data-act=sel][data-p=P2]') && document.querySelector('[data-act=sel][data-p=P2]').click()"); pg.wait_for_timeout(500)
        print(page, 'xss fired:', pg.evaluate("window.__xss||0"), '| raw <img in DOM:', pg.evaluate("document.querySelectorAll('img[src=x]').length"))
        pg.close()
    b.close()
