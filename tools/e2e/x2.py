from playwright.sync_api import sync_playwright
B='http://localhost:8780'
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    pg=b.new_page(viewport={'width':1280,'height':900})
    pg.goto(B+'/app/kitchen.html'); pg.wait_for_timeout(500)
    pg.fill('#kcr-h','owner'); pg.fill('#kcr-p','482916'); pg.click('#kcr-login button'); pg.wait_for_timeout(2000)
    t=pg.inner_text('body'); print('kitchen shows payload as plain text:', '<img src=x' in t)
    r=pg.evaluate("fetch('/app/kitchen.html').then(r=>r.headers.get('content-security-policy')).then(x=>x&&x.slice(0,60))"); print('CSP:', r)
    b.close()
