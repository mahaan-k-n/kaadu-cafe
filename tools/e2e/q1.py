from playwright.sync_api import sync_playwright
B='http://localhost:8780'
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    pg=b.new_page(viewport={'width':1100,'height':900})
    errs=[]; pg.on('pageerror',lambda e:errs.append(str(e))); pg.on('console',lambda m: m.type=='error' and errs.append(m.text))
    pg.goto(B+'/app/qr.html'); pg.wait_for_timeout(800)
    print('signed out msg:', pg.inner_text('#msg')[:80])
    pg.goto(B+'/app/counter.html'); pg.wait_for_timeout(500)
    pg.fill('#kcr-h','owner'); pg.fill('#kcr-p','482916'); pg.click('#kcr-login button'); pg.wait_for_timeout(1500)
    pg.goto(B+'/app/qr.html'); pg.wait_for_timeout(1000)
    print('cards:', pg.evaluate("document.querySelectorAll('.card').length"), 'svgs:', pg.evaluate("document.querySelectorAll('.card svg').length"))
    pg.screenshot(path='qr.png'); print('errs',errs)
    b.close()
