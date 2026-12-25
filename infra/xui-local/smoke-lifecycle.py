"""Run from the checkout with python3 infra/xui-local/smoke-lifecycle.py.

Real-panel device-lifecycle E2E: provision / remove / block / lost-result recovery
(worker writes the client, loses the response or crashes, then recovers via readback).
Only disposable Docker containers sharing a loopback namespace. No host ports.
"""
import json
import re
import secrets
import subprocess
import time
from pathlib import Path

from panel_fixture import panel_fixture

root = Path(__file__).resolve().parents[2]
name = 'lifecycle-' + secrets.token_hex(8)
image = 'portal-test:' + name
version, panel_image = panel_fixture(__doc__, '3.13.0')
owned = []


def docker(*args, data=None, optional=False):
    p = subprocess.run(['docker', *args], cwd=root, input=data, text=True,
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=360)
    if p.returncode and not optional:
        # Never include panel output, tokens or node source in failures.
        raise RuntimeError('docker ' + args[0] + ' failed: ' + str(p.returncode))
    return p.stdout.strip()


def start(*args):
    cid = docker('run', '-d', '--log-driver=none', *args)
    if not re.fullmatch('[a-f0-9]{64}', cid):
        raise RuntimeError('unexpected container id')
    owned.append(cid)
    return cid


def mint(panel):
    raw = docker('exec', panel, './x-ui', 'setting', '-getApiToken=true',
                 '-tokenScope=admin', '-tokenName=lifecycle')
    match = re.search(r'^apiToken: (\S+)', raw, re.M)
    if not match:
        raise RuntimeError('fixture token not issued')
    return match[1]


try:
    docker('build', '-t', image, '-f', 'apps/server/Dockerfile', '.')
    db = start('--network', 'none', '--tmpfs', '/var/lib/postgresql/data',
               '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', 'POSTGRES_DB=lifecycle', 'postgres:16-alpine')
    network = 'container:' + db
    def start_panel(web_port, sub_port):
        return start('--network', network, '--tmpfs', '/etc/x-ui', '-e', 'XUI_INIT_WEB_BASE_PATH=/',
                  '--entrypoint', 'sh', panel_image, '-ec', '''
      test ! -f /etc/x-ui/x-ui.db
      openssl req -x509 -newkey rsa:2048 -nodes -days 1 -keyout /etc/x-ui/key -out /etc/x-ui/crt \
        -subj /CN=localhost -addext subjectAltName=IP:127.0.0.1
      ./x-ui setting -webCert=/etc/x-ui/crt -webCertKey=/etc/x-ui/key
      python3 - <<'PY'
import sqlite3
with sqlite3.connect('/etc/x-ui/x-ui.db') as db:
    for key, value in [('webPort', 'WEB_PORT'), ('subPort', 'SUB_PORT'), ('subCertFile', '/etc/x-ui/crt'), ('subKeyFile', '/etc/x-ui/key'), ('subPath', '/links/')]:
        db.execute('DELETE FROM settings WHERE key=?', (key,))
        db.execute('INSERT INTO settings (key,value) VALUES (?,?)', (key, value))
PY
      exec ./x-ui'''.replace('WEB_PORT', str(web_port)).replace('SUB_PORT', str(sub_port)))
    panel = start_panel(2053, 2096)
    second = start_panel(2054, 2097)
    for _ in range(60):
        if 'accepting connections' in docker('exec', db, 'pg_isready', '-h', '127.0.0.1', optional=True) and \
                'Verify return code: 0' in docker('exec', panel, 'openssl', 's_client', '-connect',
                    '127.0.0.1:2053', '-CAfile', '/etc/x-ui/crt', optional=True) and \
                'Verify return code: 0' in docker('exec', second, 'openssl', 's_client', '-connect',
                    '127.0.0.1:2054', '-CAfile', '/etc/x-ui/crt', optional=True):
            break
        time.sleep(0.5)
    else:
        raise RuntimeError('isolated PostgreSQL/TLS panel not ready')
    cert = '\n'.join(docker('exec', cid, 'openssl', 'x509', '-in', '/etc/x-ui/crt') for cid in (panel, second))
    fixture = start('--network', network, '--tmpfs', '/tmp', '-e',
                    'DATABASE_URL=postgresql://postgres@127.0.0.1:5432/lifecycle', image, 'sleep', '240')
    docker('exec', '-i', fixture, 'sh', '-ec', 'umask 077; tee /tmp/ca.pem >/dev/null', data=cert + '\n')
    docker('exec', fixture, '../../node_modules/.bin/prisma', 'migrate', 'deploy')
    script = Path(__file__).with_name('lifecycle-check.mjs').read_text(encoding='utf8')
    first = [mint(panel), mint(second)]
    steps = ['probe', 'provision', 'rotate', 'remove', 'block', 'lost-result', 'lost-lease', 'multi-panel', 'PASS']
    try:
        proc = subprocess.run(['docker', 'exec', '-i', '-e', 'NODE_EXTRA_CA_CERTS=/tmp/ca.pem', fixture,
                               'node', '--input-type=module', '-e', script, version], cwd=root, text=True,
                              input=json.dumps(first) + '\n', stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, timeout=150)
    except subprocess.TimeoutExpired:
        raise RuntimeError('lifecycle fixture timed out') from None
    lines = proc.stdout.splitlines()
    for index, step in enumerate(steps):
        if lines[index:index+1] != [step]:
            raise RuntimeError('no confirmation at ' + step)
        print('3X-UI', version, 'E2E:', step, flush=True)
    if proc.returncode or lines != steps:
        raise RuntimeError('unexpected fixture exit or output')
finally:
    for cid in reversed(owned):
        docker('rm', '-fv', cid, optional=True)
    docker('image', 'rm', image, optional=True)
    if any(docker('ps', '-aq', '--filter', 'id=' + cid) for cid in owned):
        raise RuntimeError('container cleanup failed')