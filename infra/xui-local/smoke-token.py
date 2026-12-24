"""Run from the checkout with python3 infra/xui-local/smoke-token.py.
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
name = 'rotation-' + secrets.token_hex(8)
image = 'portal-test:' + name
version, panel_image = panel_fixture(__doc__, '3.12.0')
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


def mint():
    raw = docker('exec', panel, './x-ui', 'setting', '-getApiToken=true',
                 '-tokenScope=admin', '-tokenName=rotation')
    match = re.search(r'^apiToken: (\S+)', raw, re.M)
    if not match:
        raise RuntimeError('fixture token not issued')
    return match[1]


try:
    docker('build', '-t', image, '-f', 'apps/server/Dockerfile', '.')
    db = start('--network', 'none', '--tmpfs', '/var/lib/postgresql/data',
               '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', 'POSTGRES_DB=rotation', 'postgres:16-alpine')
    network = 'container:' + db
    panel = start('--network', network, '--tmpfs', '/etc/x-ui', '-e', 'XUI_INIT_WEB_BASE_PATH=/',
                  '--entrypoint', 'sh', panel_image, '-ec', '''
      test ! -f /etc/x-ui/x-ui.db
      openssl req -x509 -newkey rsa:2048 -nodes -days 1 -keyout /etc/x-ui/key -out /etc/x-ui/crt \
        -subj /CN=localhost -addext subjectAltName=IP:127.0.0.1
      ./x-ui setting -webCert=/etc/x-ui/crt -webCertKey=/etc/x-ui/key
      exec ./x-ui''')
    for _ in range(60):
        if 'accepting connections' in docker('exec', db, 'pg_isready', '-h', '127.0.0.1', optional=True) and \
                'Verify return code: 0' in docker('exec', panel, 'openssl', 's_client', '-connect',
                    '127.0.0.1:2053', '-CAfile', '/etc/x-ui/crt', optional=True):
            break
        time.sleep(0.5)
    else:
        raise RuntimeError('isolated PostgreSQL/TLS panel not ready')
    cert = docker('exec', panel, 'openssl', 'x509', '-in', '/etc/x-ui/crt')
    fixture = start('--network', network, '--tmpfs', '/tmp', '-e',
                    'DATABASE_URL=postgresql://postgres@127.0.0.1:5432/rotation', image, 'sleep', '240')
    docker('exec', '-i', fixture, 'sh', '-ec', 'umask 077; tee /tmp/ca.pem >/dev/null', data=cert+'\n')
    docker('exec', fixture, '../../node_modules/.bin/prisma', 'migrate', 'deploy')
    script = Path(__file__).with_name('token-check.mjs').read_text(encoding='utf8')
    first = mint()
    # The second CLI call must occur after the portal and watcher have both used the first token.
    proc = subprocess.Popen(['docker','exec','-i','-e','NODE_EXTRA_CA_CERTS=/tmp/ca.pem',fixture,
                             'node','--input-type=module','-e',script,version], cwd=root, text=True,
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    try:
        proc.stdin.write(json.dumps(first)+'\n')
        proc.stdin.flush()
        for step in ('activated','rotated','verified'):
            line = proc.stdout.readline().strip()
            if line != step:
                raise RuntimeError('failed at '+step+': '+(line if re.fullmatch('FAIL [a-z -]{1,60}', line) else 'no confirmation'))
            print('3X-UI', version, 'TLS:', step, flush=True)
            if step == 'activated':
                second = mint()
                if first == second:
                    raise RuntimeError('unchanged fixture credential')
                proc.stdin.write(json.dumps(second)+'\n')
                proc.stdin.flush()
        if proc.wait(timeout=15):
            raise RuntimeError('fixture exit')
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()
finally:
    for cid in reversed(owned):
        docker('rm', '-fv', cid, optional=True)
    docker('image','rm',image,optional=True)
    if any(docker('ps','-aq','--filter','id='+cid) for cid in owned):
        raise RuntimeError('container cleanup failed')