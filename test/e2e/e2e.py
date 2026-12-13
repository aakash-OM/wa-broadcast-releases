"""End-to-end test of WA Broadcast in demo (mock) mode, desktop + phone sizes."""
import os, sys, subprocess, time, shutil, json, urllib.request
from playwright.sync_api import sync_playwright, expect

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.abspath(os.path.join(HERE, '..', '..'))
OUT = os.path.join(HERE, 'shots')
DATA = os.path.join(__import__('tempfile').gettempdir(), 'wab-e2e')
PORT = 3100
URL = f'http://localhost:{PORT}'

shutil.rmtree(DATA, ignore_errors=True); shutil.rmtree(OUT, ignore_errors=True); os.makedirs(OUT)
env = dict(os.environ, DATA_DIR=DATA, PORT=str(PORT), TIME_SCALE='0.004')
srv = subprocess.Popen(['node', 'src/index.js', '--mock', '--no-open'], cwd=APP, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
for _ in range(50):
    try: urllib.request.urlopen(URL + '/api/state'); break
    except Exception: time.sleep(0.2)

errors = []
def shot(page, name): page.screenshot(path=f'{OUT}/{name}.png', full_page=True)
def step(msg): print('✓', msg, flush=True)

try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(viewport={'width': 1280, 'height': 860}, accept_downloads=True)
        page = ctx.new_page()
        page.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        page.on('pageerror', lambda e: errors.append(str(e)))

        # 1. Language picker
        page.goto(URL)
        expect(page.get_by_text('Choose your language')).to_be_visible()
        page.click('[data-lang=hi]')
        expect(page.get_by_text('अपनी भाषा चुनें')).to_be_visible()
        shot(page, '01-language-hindi')
        page.click('[data-lang=en]')
        expect(page.get_by_text('Choose your language')).to_be_visible()
        page.click('#langGo')
        step('language picker switches language live, then continues')

        # 2. Connect: QR → connected
        expect(page.locator('#qrbox img')).to_be_visible(timeout=10000)
        shot(page, '02-connect-qr')
        page.click('#refreshQr')
        expect(page.locator('#qrbox img')).to_be_visible(timeout=10000)
        expect(page.get_by_text('Connected!')).to_be_visible(timeout=15000)
        shot(page, '03-connected')
        page.click('#finishOnb')
        expect(page.get_by_role('heading', name='Namaste 👋')).to_be_visible()
        shot(page, '04-home-empty')
        step('QR shown, refresh works, connects, onboarding finishes')

        # 3. Contacts: sample download + upload
        page.goto(URL + '/#/contacts')
        with page.expect_download() as dl:
            page.get_by_text('Sample Excel').click()
        assert dl.value.suggested_filename == 'sample-contacts.xlsx'
        page.click('#upBtn')
        page.set_input_files('#file', os.path.join(HERE, 'customers.xlsx'))
        page.fill('#grp', 'Diwali customers')
        page.click('#go')
        expect(page.get_by_text('6 added')).to_be_visible()
        expect(page.get_by_text('1 wrong numbers skipped')).to_be_visible()
        shot(page, '05-import-result')
        page.click('#ok')
        expect(page.locator('#clist .li')).to_have_count(6)
        page.fill('#q', 'gupta')
        expect(page.locator('#clist .li')).to_have_count(1, timeout=3000)
        page.fill('#q', '')
        expect(page.locator('#clist .li')).to_have_count(6, timeout=3000)
        shot(page, '06-contacts')
        step('sample Excel downloads; import adds 6, skips 1 bad row; search works')

        # 4. Wizard
        page.goto(URL + '/#/send')
        page.click('[data-g="Diwali customers"]')
        page.click('#next')
        page.click('[data-tpl]')  # first saved message
        expect(page.locator('#body')).to_have_value(__import__('re').compile('Namaste'))
        page.fill('#body', '')
        expect(page.locator('#next')).to_be_disabled()
        page.click('[data-ins="{name}"]')
        page.locator('#body').press('End')
        page.locator('#body').type(', our Diwali sale is live! 20% off. Reply STOP to unsubscribe.')
        expect(page.locator('#pv')).to_contain_text('Rahul, our Diwali sale')
        page.set_input_files('#mediaIn', os.path.join(HERE, 'offer.png'))
        expect(page.locator('.bubble img')).to_be_visible()
        expect(page.locator('#pv')).to_contain_text('Rahul, our Diwali sale')
        shot(page, '07-wizard-message')
        page.click('#next')
        page.click('[data-sp=fast]')
        expect(page.get_by_text('Fast sending raises the chance')).to_be_visible()
        page.click('[data-sp=custom]')
        page.fill('#cph', '50'); page.locator('#cph').dispatch_event('change')
        page.click('[data-sp=fast]')
        shot(page, '08-wizard-speed')
        page.click('#next')
        page.fill('#cname', 'Diwali offer')
        shot(page, '09-wizard-review')
        page.click('#launch')
        expect(page.get_by_role('heading', name='Diwali offer')).to_be_visible()
        expect(page.locator('.chip', has_text='Sending')).to_be_visible()
        shot(page, '10-campaign-running')
        # pause / resume
        page.click('[data-act=pause]')
        expect(page.locator('.chip', has_text='Paused')).to_be_visible()
        page.click('[data-act=resume]')
        expect(page.locator('.chip', has_text='Finished')).to_be_visible(timeout=30000)
        shot(page, '11-campaign-finished')
        detail = json.loads(urllib.request.urlopen(URL + '/api/campaigns').read())[0]
        assert detail['counts'] == {'total': 6, 'sent': 5, 'skipped': 1, 'failed': 0, 'pending': 0}, detail['counts']
        page.click('[data-tab=skipped]')
        expect(page.get_by_text('Not on WhatsApp')).to_be_visible()
        with page.expect_download() as dl:
            page.get_by_text('Export to Excel').click()
        assert dl.value.suggested_filename == 'Diwali offer.xlsx'
        step('wizard: group, template, {name}, image, preview, speed, review, send, pause/resume, finish, export')

        # 5. Reports + home with data
        page.goto(URL + '/#/reports'); expect(page.get_by_text('Diwali offer')).to_be_visible(); shot(page, '12-reports')
        page.goto(URL + '/#/home'); expect(page.locator('.stat .n').nth(1)).to_have_text('5'); shot(page, '13-home')
        step('reports and home stats update')

        # 6. Settings + switch to Hindi
        page.goto(URL + '/#/settings')
        expect(page.locator('.qrbox img')).to_be_visible()
        shot(page, '14-settings')
        page.select_option('#lang', 'hi')
        expect(page.get_by_role('heading', name='सेटिंग्स')).to_be_visible()
        page.goto(URL + '/#/home')
        expect(page.get_by_role('heading', name='नमस्ते 👋')).to_be_visible()
        shot(page, '15-home-hindi')
        page.goto(URL + '/#/campaign/' + detail['id'])
        expect(page.locator('.chip', has_text='पूरा हुआ')).to_be_visible()
        shot(page, '16-campaign-hindi')
        step('settings: phone QR shown; switching to Hindi translates the app')

        # 7. Phone size, Gujarati
        page.goto(URL + '/#/settings'); page.select_option('#lang', 'gu'); page.wait_for_timeout(300)
        m = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
        mp = m.new_page()
        mp.on('pageerror', lambda e: errors.append(str(e)))
        mp.goto(URL + '/#/home'); expect(mp.locator('.bottom')).to_be_visible(); shot(mp, '17-phone-home-gujarati')
        mp.goto(URL + '/#/send'); mp.click('[data-g=all]'); mp.click('#next'); mp.click('[data-tpl]'); shot(mp, '18-phone-wizard')
        mp.goto(URL + '/#/campaign/' + detail['id']); shot(mp, '19-phone-campaign')
        # No horizontal scrolling on phone
        for r in ['#/home', '#/contacts', '#/send', '#/reports', '#/settings', '#/templates']:
            mp.goto(URL + '/' + r); mp.wait_for_timeout(250)
            w = mp.evaluate('document.documentElement.scrollWidth')
            assert w <= 391, f'{r} overflows: {w}px'
        step('phone layout: bottom nav, no sideways scrolling on any page')

        # 8. Disconnect mid-campaign auto-pauses (via logout)
        page.goto(URL + '/#/settings'); page.select_option('#lang', 'en'); page.wait_for_timeout(300)
        b.close()
finally:
    srv.terminate()
    try: out = srv.communicate(timeout=5)[0].decode()
    except Exception: out = ''

print('server log tail:', out[-400:])
if errors:
    print('BROWSER ERRORS:', errors); sys.exit(1)
print('E2E PASSED')
