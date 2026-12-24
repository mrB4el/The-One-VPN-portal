"""Read-only MCP comparison. Run inside a fresh isolated 3X-UI 3.13.0 container only."""
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess as sp
import time
import urllib.error
import urllib.request as http

DB = Path('/etc/x-ui/x-ui.db')
BASE = 'http://127.0.0.1:2053/panel/api/'


def check(ok, label):
    if not ok:
        raise RuntimeError(label)


def mint(scope):
    raw = sp.check_output(['./x-ui', 'setting', '-getApiToken=true', '-tokenName=probe-' + scope,
                           '-tokenScope=' + scope], stderr=sp.DEVNULL, text=True)
    return re.search(r'^apiToken: (\S+)', raw, re.M)[1]


def request(token, method=None, params=None, *, settings=False):
    data = None if not method else json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': method,
                                               'params': params or {}}).encode()
    route = 'mcp' if method else 'server/status'
    if settings:
        route, data = 'setting/all', b'{}'
    req = http.Request(BASE + route, data, headers={
        'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json',
        'Accept': 'application/json, text/event-stream'})
    try:
        with http.build_opener(http.ProxyHandler({})).open(req, timeout=5) as res:
            raw = res.read(1048576).decode()
            if res.headers.get_content_type() == 'text/event-stream':
                raw = next(line[5:] for line in raw.splitlines() if line.startswith('data:'))
            return res.status, json.loads(raw)
    except urllib.error.HTTPError as error:
        return error.code, {}


def probe(admin, enabled):
    panel = sp.Popen(['./x-ui'], stdout=sp.DEVNULL, stderr=sp.DEVNULL)
    try:
        for _ in range(60):
            try:
                status, rest = request(admin)
                if status == 200:
                    break
            except urllib.error.URLError:
                pass
            time.sleep(0.25)
        else:
            raise RuntimeError('REST not ready')
        check(rest['obj']['panelVersion'] == '3.13.0', 'wrong version')
        status, settings = request(admin, settings=True)
        check(status == 200 and settings['success'] and settings['obj']['mcpEnable'] is enabled,
              'REST MCP setting mismatch')
        if not enabled:
            check(request(admin, 'tools/list')[0] == 404, 'expected MCP disabled')
            print('REST 200; MCP disabled 404', flush=True)
            return
        monitor = mint('monitor')
        check(request(monitor)[0] == 200, 'monitor REST')
        check(request(monitor, settings=True)[0] == 403, 'monitor settings scope')
        check(request(monitor, 'tools/list')[0] == 403, 'monitor scope')
        check(request('invalid', 'tools/list')[0] == 401, 'invalid credential')
        print('monitor REST 200; MCP monitor 403, invalid 401', flush=True)
        code, reply = request(admin, 'tools/list')
        check(code == 200, 'tools/list HTTP ' + str(code))
        names = {tool['name'] for tool in reply['result']['tools']}
        check({'get_server_status', 'save_client', 'delete_clients', 'manage_xray'} <= names, 'catalog')
        code, reply = request(admin, 'tools/call', {'name': 'get_server_status', 'arguments': {}})
        result = reply.get('result', {})
        check(code == 200 and not result.get('isError') and rest['obj']['panelGuid'] in json.dumps(result),
              'status mismatch')
        print('MCP admin: tools', len(names), 'status GUID matches REST; no tools mutated state')
    finally:
        panel.terminate()
        panel.wait(timeout=10)


if __name__ == '__main__':
    check(os.listdir('/sys/class/net') == ['lo'] and not DB.exists() and
          ' /etc/x-ui tmpfs ' in Path('/proc/mounts').read_text(), 'fresh isolated tmpfs required')
    admin = mint('admin')
    probe(admin, False)
    with sqlite3.connect(DB) as db:
        db.execute("DELETE FROM settings WHERE key='mcpEnable'")
        db.execute("INSERT INTO settings (key,value) VALUES ('mcpEnable','true')")
    probe(admin, True)
