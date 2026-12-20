"""Edge smoke against a fresh loopback demo. No production URL or credentials."""
import base64
import os
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

BASE = 'http://127.0.0.1:5188'
shots = os.getenv('C3_SCREENSHOTS')
errors = []


def click(text):
    page.get_by_role('button', name=text, exact=True).click()


def check_view(name):
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), name
    if shots:
        Path(shots).mkdir(exist_ok=True, parents=True)
        page.screenshot(path=str(Path(shots)/(name+'.png')), full_page=True)


with sync_playwright() as pw:
    browser = pw.chromium.launch(channel='msedge', headless=True)
    page = browser.new_page(locale='ru-RU', viewport={'width':1360, 'height':920})
    page.set_default_timeout(8000)
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('console', lambda m: errors.append(m.text[:120]) if m.type == 'error' else None)
    page.goto(BASE+'/auth/login')
    if not __debug__ or 'THE ONE VPN · LOCAL DEMO' not in page.locator('body').inner_text():
        raise SystemExit('Use a fresh demo-wsl.sh instance')
    read = lambda: page.request.get(BASE+'/api/branding').json()
    assert read() == {'revision':0,'settings':None}
    page.get_by_role('link', name='Администратор').click()
    click('Оформление портала')
    expect(page.get_by_text('Выбрать PNG', exact=True)).to_have_count(2)
    page.locator('input[name=supportUrl]').fill('https://support.example.org/')
    page.locator('input[name=productName]').fill('Office Demo')
    png = page.evaluate("""() => {
      const c=document.createElement('canvas'); c.width=96; c.height=64;
      const ctx=c.getContext('2d'); ctx.fillStyle='#007566'; ctx.fillRect(0,0,96,64);
      ctx.fillStyle='white'; ctx.font='bold 34px sans-serif'; ctx.fillText('IT',32,44);
      return c.toDataURL().split(',')[1];
    }""")
    for i, key in enumerate(['logoRgba','iconRgba'],1):
        with page.expect_file_chooser() as picker:
            page.locator('.asset-picker').nth(i-1).click()
        picker.value.set_files({
            'name':'office.png','mimeType':'image/png','buffer':base64.b64decode(png)})
        expect(page.locator('.brand-asset img')).to_have_count(i)
    click('Предпросмотр')
    expect(page.locator('output img')).to_have_count(2)
    check_view('preview')
    click('Опубликовать')
    expect(page.get_by_text('Публикация выполнена.',exact=False)).to_be_visible()
    stored = read()
    assert stored['revision'] == 1 and stored['settings']['supportUrl']=='https://support.example.org/'
    assert len(base64.b64decode(stored['settings']['logoRgba'])) == 128*128*4
    assert len(base64.b64decode(stored['settings']['iconRgba'])) == 32*32*4
    page.set_viewport_size({'width':375, 'height':820})
    page.reload()
    expect(page.locator('.brand')).to_contain_text('Office Demo')
    page.wait_for_function("document.querySelector('.brand img')?.naturalWidth===128")
    expect(page.locator('link[rel=icon][href^="data:image/png"]')).to_have_count(1)
    click('Оформление портала')
    expect(page.locator('.brand-asset img')).to_have_count(2)
    check_view('published')
    page.locator('.brand-asset button').first.click()
    click('Предпросмотр')
    expect(page.locator('output img')).to_have_count(0)
    click('Опубликовать')
    expect(page.get_by_text('Публикация выполнена.',exact=False)).to_be_visible()
    changed = read()
    assert changed['revision']==2 and 'logoRgba' not in changed['settings']
    assert changed['settings']['iconRgba']==stored['settings']['iconRgba']
    page.reload()
    click('Оформление портала')
    expect(page.locator('.brand-asset img')).to_have_count(1)
    click('Предпросмотр')
    click('Вернуть из файла')
    assert read()['revision']==2
    click('Подтвердить')
    expect(page.get_by_text('Оформление из файла восстановлено.',exact=False)).to_be_visible()
    assert read()=={'revision':3,'settings':None}
    page.reload()
    expect(page.locator('.brand')).to_contain_text('The One VPN · DEMO')
    expect(page.locator('link[rel=icon]')).to_have_count(0)
    click('Безопасность')
    policy = lambda: page.request.get(BASE+'/api/admin/security').json()
    initial = policy()
    assert initial['limitSeconds'] is None and initial['serverSeconds'] > 900
    field = page.locator('input[name=limitSeconds]')
    field.fill('900')
    click('Проверить изменения')
    expect(page.get_by_role('alertdialog')).to_contain_text('900')
    assert policy() == initial
    check_view('security')
    click('Подтвердить')
    expect(page.get_by_role('button', name='Вернуть лимит сервера')).to_be_visible()
    assert policy()['effectiveSeconds'] == 900
    page.reload()
    click('Безопасность')
    expect(field).to_have_value('900')
    click('Вернуть лимит сервера')
    click('Подтвердить')
    expect(field).to_have_value('')
    assert policy() == {**initial, 'revision':initial['revision'] + 2}
    print('C3.3 OK: confirmation, session limit, reload and reset')
    click('Провайдеры входа')
    expect(page.locator('input[name=paused]').first).to_be_disabled()
    page.locator('input[name=label]').first.fill('Office SSO')
    click('Проверить изменения')
    expect(page.get_by_role('alertdialog')).to_contain_text('Office SSO')
    check_view('idp')
    click('Подтвердить')
    expect(page.get_by_text('Настройки входа сохранены', exact=False)).to_be_visible()
    assert page.request.get(BASE+'/api/providers').json()=={'providers':[{'id':'default','name':'Office SSO'}]}
    click('Выйти')
    expect(page.get_by_role('link', name='Office SSO')).to_be_visible()
    assert page.locator('.sso').first.get_attribute('href').startswith('/auth/login')
    print('C3.2 OK: protected default, label confirmation, public projection and sign-out')
    assert not errors, errors
    print('C3.1 OK: 1360/375, PNG, preview, publication, reload, removal, reset; no console/page errors')
    browser.close()
