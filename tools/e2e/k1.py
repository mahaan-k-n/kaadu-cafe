from playwright.sync_api import sync_playwright
import sys
B='http://localhost:8780'
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    pg=b.new_page(viewport={'width':1280,'height':800})
    errs=[]; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append('console:'+m.text) if m.type=='error' else None)
    pg.goto(B+'/app/kitchen.html'); pg.wait_for_timeout(800)
    print('login shown:', pg.is_visible('#kcr-login'))
    pg.screenshot(path='/tmp/e2e/k_login.png')
    pg.fill('#kcr-h','owner'); pg.fill('#kcr-p','482916'); pg.click('#kcr-login button'); pg.wait_for_timeout(2500)
    print('login gone:', not pg.is_visible('#kcr-login'))
    pg.screenshot(path='/tmp/e2e/k_board.png')
    print('tickets:', pg.evaluate("document.querySelectorAll('[data-tid]').length"))
    print('orders in mirror:', pg.evaluate("KC.db().orders.map(o=>[o.token,o.status,o.total,o.items.length].join(':'))"))
    print('ERRS', errs[:8])
    b.close()
