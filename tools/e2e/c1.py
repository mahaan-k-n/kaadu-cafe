from playwright.sync_api import sync_playwright
B='http://localhost:8780'
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    pg=b.new_page(viewport={'width':1280,'height':860})
    errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(B+'/app/counter.html'); pg.wait_for_timeout(600)
    pg.fill('#kcr-h','owner'); pg.fill('#kcr-p','482916'); pg.click('#kcr-login button'); pg.wait_for_timeout(2500)
    pg.screenshot(path='/tmp/e2e/c_home.png')
    print('tabs:', pg.evaluate("[...document.querySelectorAll('[data-tab]')].map(b=>b.textContent.trim())"))
    print('ERRS', errs)
    b.close()
