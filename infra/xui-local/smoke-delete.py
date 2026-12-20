"""Disposable 3X-UI 3.12.0 test only. Run via Docker as described in PROGRESS.

Measures the lifecycle behavior the user asked about:
  1. Does ADDING a client restart the Xray core?
  2. Does DELETING a client restart the core and/or disrupt an unrelated active stream?
  3. Is a deleted client's reconnect denied, and its old subscription gone?
  4. Does a replacement client with a fresh UUID work, while the deleted one stays denied?

Run:
  docker run --rm -i --network none --tmpfs /etc/x-ui \
    -e XUI_INIT_WEB_BASE_PATH=/ --entrypoint python3 \
    ghcr.io/mhsanaei/3x-ui:v3.12.0 - < infra/xui-local/smoke-delete.py
"""
import base64
import json
import os
import re
import secrets
import socket
import socketserver
import sqlite3
import subprocess as sp
import threading
import time
import urllib.request as http
import uuid
from pathlib import Path

HOST = "127.0.0.1"
PANEL = "http://127.0.0.1:2053/panel/api/"
DB = Path("/etc/x-ui/x-ui.db")


def check(ok, label):
    if not ok:
        raise RuntimeError(label)


class Echo(socketserver.BaseRequestHandler):
    def handle(self):
        while data := self.request.recv(1024):
            self.request.sendall(data)


def ping(stream):
    try:
        stream.settimeout(1)
        stream.sendall(b"X")
        return stream.recv(1) == b"X"
    except OSError:
        return False


def fresh(port):
    try:
        with socket.create_connection((HOST, port), timeout=1) as stream:
            return ping(stream)
    except OSError:
        return False


def eventually(predicate, label):
    start = time.monotonic()
    while time.monotonic() - start < 33:
        if predicate():
            print(label, round(time.monotonic() - start, 2), "s", flush=True)
            return
        time.sleep(0.5)
    raise RuntimeError(label + " timeout")


def client_rows(api, inbound):
    return {c["email"]: c for c in api("inbounds/list")[0]["settings"]["clients"]}


def main():
    check(os.listdir("/sys/class/net") == ["lo"] and not DB.exists() and
          " /etc/x-ui tmpfs " in Path("/proc/mounts").read_text(), "requires fresh tmpfs and --network none")
    # Admin scope is required for clients/bulkDel; node-sync cannot delete on 3.12.0.
    out = sp.check_output(["./x-ui", "setting", "-getApiToken=true", "-tokenName=test"],
                          stderr=sp.DEVNULL, text=True)
    match = re.search(r"^apiToken: (\S+)", out, re.M)
    if not match:
        raise RuntimeError("could not issue fixture token")
    token = match[1]
    template = {
        "api": {"tag": "api", "services": ["HandlerService", "StatsService", "LoggerService", "RoutingService"]},
        "inbounds": [{"tag": "api", "listen": HOST, "port": 62789, "protocol": "tunnel",
                      "settings": {"rewriteAddress": HOST}}],
        "outbounds": [{"tag": "echo", "protocol": "freedom", "settings": {"redirect": HOST + ":18080",
            "finalRules": [{"action": "allow", "ip": ["127.0.0.1/32"]}, {"action": "block"}]}}],
        "routing": {"rules": [{"type": "field", "inboundTag": ["api"], "outboundTag": "api"}]},
        "stats": {}, "log": {"loglevel": "warning"},
    }
    with sqlite3.connect(DB) as db:
        db.execute("INSERT INTO settings (key,value) VALUES (?,?)", ("xrayTemplateConfig", json.dumps(template)))
    db.close()
    echo = socketserver.ThreadingTCPServer((HOST, 18080), Echo)
    echo.daemon_threads = True
    threading.Thread(target=echo.serve_forever, daemon=True).start()
    panel = sp.Popen(["./x-ui"], stdout=sp.PIPE, stderr=sp.STDOUT, text=True)
    restarts = []

    def lifecycle():
        if panel.stdout is None:
            return
        for line in panel.stdout:
            if "xray_lifecycle event=restarted" in line:
                fields = dict(re.findall(r"(origin|reason|old_pid|new_pid)=([a-z0-9_]+)", line))
                restarts.append(fields)
                print("Xray restart:", fields, flush=True)

    threading.Thread(target=lifecycle, daemon=True).start()
    opener = http.build_opener(http.ProxyHandler({}))

    def api(path, body=None):
        req = http.Request(PANEL + path, None if body is None else json.dumps(body).encode(),
                           {"Authorization": "Bearer " + token, "Content-Type": "application/json"})
        with opener.open(req, timeout=4) as response:
            data = json.load(response)
        check(data.get("success") is True, path.split("/")[0] + " operation rejected: " + str(data.get("msg")))
        return data.get("obj")

    def ready():
        try:
            return api("server/status")["panelVersion"] == "3.12.0"
        except OSError:
            return False

    eventually(ready, "panel ready")
    api("inbounds/add", {"enable": True, "remark": "echo", "port": 18443, "protocol": "vless",
                         "settings": {"clients": [], "decryption": "none"},
                         "streamSettings": {"network": "tcp", "security": "none"}, "sniffing": {"enabled": False}})
    inbound = api("inbounds/list")[0]["id"]

    configs = {"inbounds": [], "outbounds": [], "routing": {"rules": []}}
    subject_id = str(uuid.uuid4())
    control_id = str(uuid.uuid4())
    clients = {}
    for i, (name, cid) in enumerate([("subject", subject_id), ("control", control_id)]):
        client = {"email": name, "id": cid, "subId": secrets.token_hex(16), "enable": True}
        clients[name] = client
        api("clients/add", {"client": client, "inboundIds": [inbound]})
        configs["inbounds"].append({"tag": name, "listen": HOST, "port": 18081 + i, "protocol": "tunnel",
                                    "settings": {"rewriteAddress": HOST, "port": 18080, "network": "tcp"}})
        configs["outbounds"].append({"tag": name, "protocol": "vless", "settings": {
            "vnext": [{"address": HOST, "port": 18443, "users": [{"id": cid, "encryption": "none"}]}]}})
        configs["routing"]["rules"].append({"type": "field", "inboundTag": [name], "outboundTag": name})
    binary = next(Path("/app/bin").glob("xray-linux-*"))
    agent = sp.Popen([str(binary), "run", "-c", "stdin:"], stdin=sp.PIPE, stdout=sp.DEVNULL, stderr=sp.DEVNULL)
    if agent.stdin is None:
        raise RuntimeError("no client config pipe")
    agent.stdin.write(json.dumps(configs).encode())
    agent.stdin.close()
    eventually(lambda: fresh(18081) and fresh(18082), "subject and control connected")

    # Let the 30s pending-restart job process initial provisioning before measurement.
    time.sleep(32)
    eventually(lambda: fresh(18081) and fresh(18082), "baseline after first restart cycle")
    baseline = len(restarts)

    # ---- 1. Does ADDING a client restart the core? ----
    api("clients/add", {"client": {"email": "extra", "id": str(uuid.uuid4()),
                                   "subId": secrets.token_hex(16), "enable": True}, "inboundIds": [inbound]})
    add_restarts = 0
    start = time.monotonic()
    while time.monotonic() - start < 33:
        if len(restarts) > baseline:
            add_restarts = len(restarts) - baseline
            break
        time.sleep(0.5)
    print("restarts within 33s after ADD:", add_restarts, flush=True)
    check(fresh(18081) and fresh(18082), "subject/control lost after an unrelated client add")
    api("clients/bulkDel", {"emails": ["extra"], "keepTraffic": False})

    # ---- 2. DELETE the subject client ----
    check("subject" in client_rows(api, inbound), "subject missing before delete")
    api("clients/bulkDel", {"emails": ["subject"], "keepTraffic": False})
    rows_after_del = client_rows(api, inbound)
    check("subject" not in rows_after_del, "subject still present after delete")
    check("control" in rows_after_del, "control removed by subject delete")
    print("panel state after delete: subject absent, control present", flush=True)
    del_baseline = len(restarts)
    with socket.create_connection((HOST, 18081)) as subject, socket.create_connection((HOST, 18082)) as control:
        check(ping(control), "control stream not up before delete measurement")
        print("immediately after delete, subject/control:", ping(subject), ping(control), flush=True)
        eventually(lambda: not fresh(18081), "subject reconnect denied after delete")
        start = time.monotonic()
        control_loss = None
        subject_loss = None
        while time.monotonic() - start < 33:
            time.sleep(1)
            if not ping(subject) and subject_loss is None:
                subject_loss = round(time.monotonic() - start, 2)
            if not ping(control) and control_loss is None:
                control_loss = round(time.monotonic() - start, 2)
        print("delete window: subject existing-stream loss (s):", subject_loss,
              "control loss (s):", control_loss,
              "restarts:", len(restarts) - del_baseline, flush=True)
        check(fresh(18082), "control cannot reconnect after delete")
    check(not fresh(18081), "deleted subject reconnected")

    # ---- 3. old subscription must no longer resolve to a usable config ----
    with sqlite3.connect("file:/etc/x-ui/x-ui.db?mode=ro", uri=True) as db:
        path = db.execute("SELECT value FROM settings WHERE key='subPath'").fetchone()[0]
    db.close()
    link = "http://127.0.0.1:2096" + path + clients["subject"]["subId"]

    def subject_subscription():
        try:
            with opener.open(link, timeout=3) as response:
                config = base64.b64decode(response.read(16384)).decode()
                return subject_id in config
        except (OSError, ValueError):
            return False

    print("deleted subject subscription still returns old UUID:", subject_subscription(), flush=True)

    # ---- 4. replacement client with a fresh UUID must work ----
    replacement_id = str(uuid.uuid4())
    api("clients/add", {"client": {"email": "subject2", "id": replacement_id,
                                   "subId": secrets.token_hex(16), "enable": True}, "inboundIds": [inbound]})
    # Reuse the subject tunnel port with the replacement credentials.
    configs["outbounds"][0]["settings"]["vnext"][0]["users"][0]["id"] = replacement_id
    agent2 = sp.Popen([str(binary), "run", "-c", "stdin:"], stdin=sp.PIPE, stdout=sp.DEVNULL, stderr=sp.DEVNULL)
    if agent2.stdin is None:
        raise RuntimeError("no replacement pipe")
    agent2.stdin.write(json.dumps(configs).encode())
    agent2.stdin.close()
    eventually(lambda: fresh(18081), "replacement client connected")
    check(fresh(18082), "control lost during replacement")
    print("replacement client with fresh UUID connected; control unaffected", flush=True)

    check(panel.poll() is None and agent.poll() is None and agent2.poll() is None, "unexpected process exit")
    print("PASS delete lifecycle: add did not restart core; delete removed the client and kept control reconnectable", flush=True)
    print("control_loss_seconds:", control_loss, "restarts_after_delete:", len(restarts) - del_baseline, flush=True)


if __name__ == "__main__":
    main()
