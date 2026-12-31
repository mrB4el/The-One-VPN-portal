"""Run once on a fresh scripts/demo-wsl.sh instance. Never target a real portal."""
import os
import subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

BASE = 'http://127.0.0.1:5188'
ids = subprocess.check_output(['docker','ps','--filter','label=portal.demo=disposable',
                               '--filter','ancestor=postgres:16-alpine','--format','{{.ID}}'], text=True).split()
if len(ids) != 1 or not __debug__:
    raise SystemExit('Require one fresh, disposable local demo and assertions enabled')


def sql(statement):
    return subprocess.check_output(['docker','exec','-i',ids[0],'psql','-XAtq','-v','ON_ERROR_STOP=1',
                                    '-U','portal_test','-d','portal_test'],input=statement,encoding='utf-8').strip()


assert sql('SELECT count(*) FROM "User"') == '0', 'Restart the demo before running this smoke test'
assert sql('SELECT "credentialsRef" FROM "Backend"') == 'xui:demo'
errors = []
shots = os.getenv('C2_SCREENSHOTS')


def login(role, width):
    page = browser.new_page(locale='ru-RU',viewport={'width':width,'height':920})
    page.set_default_timeout(8000)
    page.on('pageerror',lambda e: errors.append(str(e)))
    page.on('console',lambda msg: errors.append(msg.text[:100]) if msg.type == 'error' else None)
    page.goto(BASE+'/auth/login')
    page.get_by_role('link',name=role).click()
    page.wait_for_url(BASE+'/#/**')
    page.locator('main').first.wait_for()
    return page


def snapshot(name):
    assert admin.evaluate('document.documentElement.scrollWidth <= innerWidth'), name
    if admin.viewport_size['width'] > 980:
        assert admin.locator('.grid-wrap td').evaluate_all("""cells => cells.every(cell => {
          if (!['ADMIN','Ошибка','Детали'].includes(cell.innerText.trim())) return true;
          const range = document.createRange();
          range.selectNodeContents(cell.querySelector('button') || cell);
          return range.getBoundingClientRect().height <= parseFloat(getComputedStyle(cell).fontSize) * 1.9;
        })"""), name
    if shots:
        Path(shots).mkdir(exist_ok=True,parents=True)
        admin.screenshot(path=str(Path(shots)/(name+'.png')),full_page=True)


def click(text):
    admin.get_by_role('button',name=text,exact=True).click()


def batch(action):
    for name in ['Employee Two','Сотрудник Демо']:
        admin.get_by_role('checkbox',name=name).check()
    click(action)
    dialog = admin.get_by_role('alertdialog')
    expect(dialog).to_contain_text('Employee Two')
    expect(dialog).to_contain_text('Сотрудник Демо')
    snapshot('batch-'+str(admin.viewport_size['width']))
    click('Подтвердить')
    expect(admin.locator('.notice li')).to_have_count(2)
    expect(admin.locator('.notice li').filter(has_text='Добавлено задач')).to_have_count(2)
    click('Закрыть результаты')
    print(action, 'OK')


with sync_playwright() as pw:
    browser = pw.chromium.launch(channel='msedge',headless=True)
    owner = login('Сотрудник',375)
    assert owner.request.get(BASE+'/api/me').status == 200
    # Second eligible employee has not logged in since the panel was registered.
    sql("""BEGIN;
      INSERT INTO "User" (issuer,subject,"displayName",status,"enabledByPolicy","policyRevision","updatedAt")
        SELECT issuer,'employee-two','Employee Two',status,"enabledByPolicy","policyRevision",now()
        FROM "User" WHERE subject='employee' AND issuer='https://demo.invalid';
      INSERT INTO "ExternalIdentity" (issuer,subject,"userId")
        SELECT issuer,subject,id FROM "User" WHERE subject='employee-two';
      INSERT INTO "UserGroup" ("userId","groupId","updatedAt")
        SELECT u.id,g.id,now() FROM "User" u,"Group" g WHERE u.subject='employee-two' AND g.name='employees';
      COMMIT;""")
    admin = login('Администратор',1360)
    try:
        expect(admin.locator('.rail [aria-current=page]')).to_have_text('Обзор')
        expect(admin.locator('.overview')).to_contain_text('Тестовая панель')
        expect(admin.locator('.overview section:last-child li').first).to_be_visible()
        click('Мониторинг')
        expect(admin.locator('.monitor')).to_contain_text('API доступен')
        click('Остановить мониторинг')
        expect(admin.locator('.monitor')).to_have_count(0)
        click('Пользователи')
        admin.locator('tr').filter(has_text='Employee Two').get_by_role('button',name='Детали').click()
        click('Назначить панель')
        click('Тестовая панель · employees')
        expect(admin.get_by_role('alertdialog')).to_contain_text('Strict')
        snapshot('assignment')
        click('Подтвердить')
        expect(admin.get_by_text('Заявка на назначение создана',exact=False)).to_be_visible()
        batch('Синхронизировать выбранных')
        assert sql("SELECT count(*) FROM \"SyncJob\" WHERE action='resync'") == '2'
        # Fixture only: demo has no worker. Exercise actual retry API against a terminal row.
        sql("""BEGIN;
          UPDATE "User" SET status='ACTIVE',"updatedAt"=now() WHERE subject='employee';
          UPDATE "BackendUser" SET "lastSyncedAt"=now(),"confirmedStatus"='enabled',"externalResourceId"='demo-existing'
            WHERE "userId"=(SELECT id FROM "User" WHERE subject='employee');
          INSERT INTO "VpnDevice" ("userId","backendId","backendResourceId",protocol,title,"confirmedStatus","updatedAt")
            SELECT "userId","backendId","externalResourceId",'VLESS','Fixture','enabled',now()
            FROM "BackendUser" WHERE "externalResourceId"='demo-existing';
          UPDATE "SyncJob" SET status='FAILED',attempts=5,"completedAt"=now(),"lastError"='XUI_SUB_UNVERIFIED'
            WHERE action='resync' AND "userId"=(SELECT id FROM "User" WHERE subject='employee');
          COMMIT;""")
        click('Обновить')
        click('Обзор')
        admin.locator('[data-panel-issues]').first.click()
        expect(admin.locator('input[name=backendId]')).to_have_value(sql('SELECT id FROM "Backend"'))
        expect(admin.locator('.admin-panel select').first).to_have_value('issues')
        admin.set_viewport_size({'width':375,'height':820})
        snapshot('queue-mobile')
        admin.set_viewport_size({'width':1360,'height':920})
        click('Сбросить фильтры')
        click('Повторить задачу')
        click('Подтвердить')
        expect(admin.get_by_text('В очередь поставлена задача',exact=False)).to_be_visible()
        expect(admin.get_by_role('button',name='Повторить задачу')).to_have_count(0)
        snapshot('jobs')
        admin.set_viewport_size({'width':375,'height':820})
        click('Пользователи')
        batch('Заблокировать выбранных')
        assert owner.request.get(BASE+'/api/me').status == 401
        batch('Снять блок с выбранных')
        assert owner.request.get(BASE+'/api/me').status == 401
        assert sql("""SELECT count(*) FROM "User" WHERE status='DISABLED' AND NOT "adminBlocked"
                       AND NOT "enabledByPolicy" AND "disabledReason"='REAUTH_REQUIRED'""") == '2'
        assert sql("""SELECT count(*) FROM "SyncJob" WHERE action='resume'""") == '0'
        # Both assignments are disabled, but only the first employee has an issued device.
        assert sql("""SELECT count(*) FROM "BackendUser" WHERE "desiredStatus"='disabled'
                      AND "userId" IN (SELECT id FROM "User" WHERE subject IN ('employee','employee-two'))""") == '2'
        assert sql("""SELECT count(*) FROM "SyncJob" WHERE action='suspend'""") == '1'
        assert sql("""SELECT count(*) FROM "SyncJob" j
                      JOIN "VpnDevice" d ON d.id=(j."payloadJson"->>'deviceId')::int
                        AND d."userId"=j."userId" AND d."backendId"=j."backendId"
                      JOIN "BackendUser" a ON a.id=(j."payloadJson"->>'assignmentId')::int
                        AND a."userId"=j."userId" AND a."backendId"=j."backendId"
                        AND a.version=(j."payloadJson"->>'version')::int
                      WHERE j.action='suspend' AND j.status='PENDING'
                        AND d."backendResourceId"='demo-existing'""") == '1'
        click('Аудит')
        expect(admin.get_by_text('admin.job.retry',exact=True)).to_be_visible()
        snapshot('audit')
        assert not errors, errors
        print('C2 OK: assignment, resync, retry fixture, holds, sessions, audit, no page/console errors')
    except Exception:
        print(admin.locator('body').inner_text()[:1300], errors)
        if shots:
            Path(shots).mkdir(exist_ok=True,parents=True)
            admin.screenshot(path=str(Path(shots)/'error.png'),full_page=True)
        raise
    finally:
        browser.close()
