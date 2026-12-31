"""Local Docker only. Build disposable images; never load the checkout's .env."""
import json
import os
import re
import secrets
import subprocess
import tempfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
name = 'portalcheck' + secrets.token_hex(6)
images = ['ghcr.io/mrb4el/the-one-vpn-portal' + suffix + ':' + name for suffix in ('', '-web', '-db-init')]
env = {k: v for k, v in os.environ.items() if k in ('PATH','HOME','USERPROFILE','SystemRoot','LOCALAPPDATA','APPDATA','TEMP','TMP','ProgramFiles')}
env.update(COMPOSE_PROFILES='xui', IMAGE_TAG=name, PUBLIC_URL='https://portal.invalid', OIDC_ISSUER_URL='https://issuer.invalid',
           OIDC_CLIENT_ID='smoke', XUI_PROFILES=json.dumps([dict(id='primary', base='https://panel.invalid',
           subBase='https://sub.invalid/links/', guid='11111111-1111-4111-8111-111111111111')]))
for key in ('POSTGRES_PASSWORD','RUNTIME_PASSWORD','MIGRATOR_PASSWORD','SUBSCRIPTION_KEY_HEX','XUI_PRIMARY_KEY','XUI_PRIMARY_TOKEN'):
    env[key] = secrets.token_hex(32)

def docker(*args, data=None, check=True):
    p = subprocess.run(['docker', *args], cwd=root, env=env, input=data, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if check and p.returncode:
        text = p.stdout
        for k, v in env.items():
            if k.endswith(('PASSWORD','KEY','HEX','TOKEN')):
                text = text.replace(v, '[redacted]')
        print('\n'.join(line for line in text.splitlines() if line.startswith('INSERT INTO'))[-900:])
        raise SystemExit(text[-1200:])
    return p.stdout.strip()

# Deploy only the Compose file, as on a host without a Git checkout.
work = tempfile.TemporaryDirectory(prefix=name)
compose = Path(work.name) / 'docker-compose.coolify.yml'
compose.write_bytes((root / compose.name).read_bytes())

def dc(*args, **kw):
    return docker('compose','--env-file',os.devnull,'-p',name,'-f',str(compose),*args,**kw)

env.pop('OIDC_ISSUER_URL')
env.pop('OIDC_CLIENT_ID')
env['BOOTSTRAP_ADMIN_PASSWORD'] = secrets.token_hex(24)
env.update(OIDC_GROUPS_CLAIM='teams', OIDC_SCOPES='openid profile groups')
env['SERVICE_FQDN_WEB_8080'] = 'coolify.invalid'
env['SERVICE_URL_WEB_8080'] = 'https://coolify.invalid'
override = env.pop('PUBLIC_URL')
for value in (None, '', override):
    if value is not None:
        env['PUBLIC_URL'] = value
    expected = value or env['SERVICE_URL_WEB_8080']
    config = json.loads(dc('config','--format','json'))['services']
    assert config['api']['environment']['PUBLIC_URL'] == expected
    assert config['api']['environment']['CORS_ORIGIN'] == expected
    assert config['worker']['environment']['PUBLIC_URL'] == expected
env.pop('SERVICE_URL_WEB_8080')
print('Coolify URL fallback and explicit override OK', flush=True)
for key in ('OIDC_GROUPS_CLAIM','OIDC_SCOPES','VPN_ALLOWED_GROUPS','GROUP_ROLE_MAP'):
    assert config['api']['environment'][key] == config['worker']['environment'][key], key
for service in ('db-init', 'migrate'):
    assert not config[service].get('volumes'), f'{service} requires host files'
    assert config[service].get('restart') == 'no', f'{service} must be one-shot'
services = dc('config','--services').splitlines()
assert {'web','worker','api','postgres','migrate','db-init'} <= set(services), services
try:
    for app, tag in zip(('server','web','db-init'), images, strict=True):
        docker('build','-f',f'apps/{app}/Dockerfile','-t',tag,'.')
        print(app, 'built', flush=True)
    dc('up','--pull','never','-d','--wait','--wait-timeout','100')
    assert 'worker' in dc('ps','--services','--status','running').splitlines()
    def fetch(path):
        return dc('exec','-T','web','wget','-qO-','http://127.0.0.1:8080'+path)
    expected_version = json.loads((root / 'apps/server/package.json').read_text(encoding='utf8'))['version']

    def check_health():
        health = json.loads(fetch('/healthz'))
        assert health['status'] == 'ok' and health['version'] == expected_version
        assert type(health['uptimeSeconds']) is int and health['uptimeSeconds'] >= 0
        print('Gateway health version:', expected_version, flush=True)

    html = fetch('/me')
    assert '<div id="root">' in html and fetch('/') == html
    assert fetch(re.search(r'src="(/assets/[^" ]+.js)"', html)[1])
    assert json.loads(fetch('/api/providers')) == {'providers': []}
    dc('exec','-T','api','node','--input-type=module',data="""
import { randomBytes } from 'node:crypto';
const base = 'http://127.0.0.1:8080';
const headers = {origin:process.env.PUBLIC_URL,'content-type':'application/json'};
const post = (path, data) => fetch(base+path,{method:'POST',headers,body:JSON.stringify(data)});
const login = await post('/auth/local',{username:'admin',password:process.env.BOOTSTRAP_ADMIN_PASSWORD});
if (!login.ok) throw Error('local login '+login.status);
headers.cookie = login.headers.get('set-cookie').split(';')[0];
const me = await (await fetch(base+'/api/me',{headers})).json();
if (me.user?.role !== 'ADMIN') throw Error('not admin');
headers['x-csrf-token'] = me.csrfToken;
const path = '/api/admin/oidc';
const clientSecret = randomBytes(24).toString('hex');
const saved = await post(path,{revision:0,clientSecret,settings:{issuer:'https://issuer.invalid',clientId:'smoke',
  groupsClaim:'teams',scopes:'openid profile',allowedGroups:'vpn',roleMap:''}});
if (!saved.ok) throw Error('save '+saved.status);
const read = await (await fetch(base+path,{headers})).json();
if (!read.pending || !read.hasSecret || JSON.stringify(read).includes(clientSecret)) throw Error('settings read');
const newPassword = randomBytes(24).toString('hex');
const changed = await post('/api/admin/password',{currentPassword:process.env.BOOTSTRAP_ADMIN_PASSWORD,newPassword});
if (changed.status !== 204) throw Error('password change '+changed.status);
if ((await fetch(base+'/api/me',{headers})).status !== 401) throw Error('stale session');
if (!(await post('/auth/local',{username:'admin',password:newPassword})).ok) throw Error('new login');
""")
    print('Local admin, password rotation, session revocation and confidential OIDC setup OK', flush=True)
    check_health()
    for path, code in [('/api/me',401),('/auth/callback',404),('/assets/missing.js',404)]:
        result = dc('exec','-T','web','wget','-SO-','http://127.0.0.1:8080'+path,check=False)
        assert str(code) in result.split('HTTP/')[-1][:12], (path,result[:100])
    print('SPA, assets, API and auth routing OK', flush=True)
    dc('exec','-T','api','node','--input-type=module',data="""
import { PrismaClient } from '@prisma/client';
const db = new PrismaClient({log:[{emit:'event',level:'query'}]});
db.$on('query', e => console.log(e.query));
const [row] = await db.$queryRaw`SELECT current_user AS role`;
if (row.role !== 'portal_runtime') throw Error('wrong role');
const tokenRow = await db.xuiToken.create({data:{id:'fixture',revision:crypto.randomUUID(),secret:'test-only'}});
await db.xuiToken.update({where:{id:tokenRow.id},data:{revision:crypto.randomUUID(),secret:'rotated'}});
const u = await db.user.create({data:{issuer:'https://issuer.invalid',subject:'test',displayName:'test'}});
const b = await db.backend.create({data:{kind:'3xui',name:'test',baseUrl:'https://panel.invalid',credentialsRef:'xui:primary',enabled:false}});
await db.backend.update({where:{id:b.id},data:{name:'renamed'}});
const pair = {userId:u.id,backendId:b.id};
const a = await db.backendUser.create({data:pair});
const d = await db.vpnDevice.create({data:{...pair,title:'test',protocol:'VLESS',policy:'xui-slot:test',desiredStatus:'requested'}});
await db.backendUser.update({where:{id:a.id},data:{confirmedStatus:'enabled',lastSyncedAt:new Date(),lastError:null}});
await db.vpnDevice.update({where:{id:d.id},data:{confirmedStatus:'enabled',backendResourceId:'fixture',desiredStatus:'enabled',policy:'test',subscriptionCiphertext:'fixture'}});
await db.vpnDevice.update({where:{id:d.id},data:{confirmedStatus:'disabled'}});
await db.vpnDevice.delete({where:{id:d.id}});
const rev = crypto.randomUUID();
const unused = await db.backend.create({data:{kind:'3xui',name:'unused',baseUrl:'https://panel.invalid',credentialsRef:'xui:test',enabled:false,capabilitiesJson:{profile:'test',revision:rev}}});
const [gone] = await db.$queryRaw`SELECT public.remove_unused_xui(${unused.id}::integer,${rev}::uuid) AS ok`;
if (!gone.ok || await db.backend.findUnique({where:{id:unused.id}})) throw Error('unused panel not deleted');
const used = await db.backend.create({data:{kind:'3xui',name:'used',baseUrl:'https://panel.invalid',credentialsRef:'xui:used',enabled:false,capabilitiesJson:{profile:'used',revision:rev}}});
const kept = await db.backendUser.create({data:{userId:u.id,backendId:used.id}});
const [archived] = await db.$queryRaw`SELECT public.retire_xui_panel(${used.id}::integer,${rev}::uuid,false) AS n`;
if (archived.n !== 0 || !(await db.backend.findUnique({where:{id:used.id}})).retiredAt ||
    !await db.backendUser.findUnique({where:{id:kept.id}})) throw Error('used panel not archived');
const [rights] = await db.$queryRaw`SELECT
  has_table_privilege(current_user, '"XuiToken"','DELETE') OR
  has_column_privilege(current_user, '"XuiToken"','id','UPDATE') OR
  has_table_privilege(current_user, '"Backend"','DELETE') OR
  has_table_privilege(current_user, '"AuditEvent"','UPDATE') OR
  has_table_privilege(current_user, '_prisma_migrations','SELECT') OR
  has_column_privilege(current_user, '"VpnDevice"','userId','UPDATE') OR
  has_schema_privilege(current_user, 'public','CREATE') AS denied`;
if (rights.denied) throw Error('excess runtime privileges');
await db.$disconnect();
""")
    worker = dc('ps','-q','worker')
    assert docker('inspect','--format','{{.State.Running}}:{{.RestartCount}}',worker) == 'true:0'
    print('Runtime DML and permission checks OK; worker running, no restarts', flush=True)
    dc('down','--timeout','5')
    env.pop('XUI_PROFILES')
    env['XUI_PORTAL_PROFILES'] = 'true'
    dc('up','--pull','never','-d','--wait','--wait-timeout','100')
    check_health()
    assert 'worker' in dc('ps','--services','--status','running').splitlines()
    dc('exec','-T','worker','node','--input-type=module',data="""
import { PrismaClient } from '@prisma/client';
import { runtimeConfig } from './dist/services/setup.js';
import { panelWorkers } from './dist/providers/panels/workers.js';
const db = new PrismaClient();
const config = await runtimeConfig(db);
if (!config.xuiPortal || config.xuiProfiles.length || !panelWorkers(db,config).length) throw Error('registration disabled');
await db.$disconnect();
""")
    print('Portal-only registration enabled without static profiles', flush=True)
    dc('down','--timeout','5')
    env.pop('XUI_PORTAL_PROFILES')
    env.pop('COMPOSE_PROFILES')
    env.pop('BOOTSTRAP_ADMIN_PASSWORD')
    dc('up','--pull','never','-d','--wait','--wait-timeout','100')
    assert json.loads(fetch('/api/providers'))['providers'][0]['id'] == 'default'
    assert 'worker' not in dc('ps','--services').splitlines()
    check_health()
    assert dc('exec','-T','postgres','psql','-U','portal','-Atc',
              """SELECT has_any_column_privilege('portal_runtime','"Backend"','INSERT') OR
                 has_function_privilege('portal_runtime','public.remove_unused_xui(integer,uuid)','EXECUTE') OR
                 has_function_privilege('portal_runtime','public.retire_xui_panel(integer,uuid,boolean)','EXECUTE') OR
                 has_any_column_privilege('portal_runtime','"XuiToken"','SELECT,INSERT,UPDATE')""") == 'f'
    print('Redeploy without XUI: baseline permissions restored')
finally:
    env['COMPOSE_PROFILES'] = 'xui'
    dc('down','-v','--timeout','5')
    docker('image','rm',*images,check=False)
    work.cleanup()
