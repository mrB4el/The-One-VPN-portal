"""Disposable 3X-UI 3.12.0 test only. Run via Docker as described in PROGRESS §8."""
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


def main():
    check(os.listdir("/sys/class/net") == ["lo"] and not DB.exists() and
          " /etc/x-ui tmpfs " in Path("/proc/mounts").read_text(), "requires fresh tmpfs and --network none")
    out = sp.check_output(["./x-ui", "setting", "-getApiToken=true", "-tokenName=test",
                           "-tokenScope=node-sync"], stderr=sp.DEVNULL, text=True)
    match = re.search(r"^apiToken: (\S+)", out, re.M)
    if not match:
        raise RuntimeError("could not issue fixture token")
    token = match[1]
    # Dedicated fixture: the ONLY data destination is this container's echo server.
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
                # Never dump raw panel logs: they contain bootstrap credentials.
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
        check(data.get("success") is True, path.split("/")[0] + " operation rejected")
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
    clients = []
    subject_id = str(uuid.uuid4())
    for i, name in enumerate(["subject", "control"]):
        client = {"email": name, "id": subject_id if i == 0 else str(uuid.uuid4()), "subId": secrets.token_hex(16), "enable": True}
        clients.append(client)
        api("clients/add", {"client": client, "inboundIds": [inbound]})
        configs["inbounds"].append({"tag": name, "listen": HOST, "port": 18081 + i, "protocol": "tunnel",
                                    "settings": {"rewriteAddress": HOST, "port": 18080, "network": "tcp"}})
        configs["outbounds"].append({"tag": name, "protocol": "vless", "settings": {
            "vnext": [{"address": HOST, "port": 18443, "users": [{"id": client["id"], "encryption": "none"}]}]}})
        configs["routing"]["rules"].append({"type": "field", "inboundTag": [name], "outboundTag": name})
    binary = next(Path("/app/bin").glob("xray-linux-*"))
    agent = sp.Popen([str(binary), "run", "-c", "stdin:"], stdin=sp.PIPE, stdout=sp.DEVNULL, stderr=sp.DEVNULL)
    if agent.stdin is None:
        raise RuntimeError("no client config pipe")
    agent.stdin.write(json.dumps(configs).encode())
    agent.stdin.close()
    eventually(lambda: fresh(18081) and fresh(18082), "both clients connected")

    with sqlite3.connect("file:/etc/x-ui/x-ui.db?mode=ro", uri=True) as db:
        path = db.execute("SELECT value FROM settings WHERE key='subPath'").fetchone()[0]
    db.close()
    link = "http://127.0.0.1:2096" + path + clients[0]["subId"]

    def subscription():
        try:
            with opener.open(link, timeout=3) as response:
                config = base64.b64decode(response.read(16384)).decode()
                return subject_id in config
        except (OSError, ValueError):
            return False

    check(subscription(), "initial subscription missing")

    def change(enable):
        api(f"clients/update/subject?inboundIds={inbound}", {"enable": enable})
        rows = api("inbounds/list")[0]["settings"]["clients"]
        for original in clients:
            current = next(c for c in rows if c["email"] == original["email"])
            check(current["enable"] == (enable or original["email"] == "control"), "incorrect panel state")
            check(all(current[k] == original[k] for k in ("id", "subId")), "changed credentials")

    # Let the 30s pending-restart job process initial provisioning before measurement.
    time.sleep(32)
    eventually(lambda: fresh(18081) and fresh(18082), "baseline after first restart cycle")
    baseline = len(restarts)
    with socket.create_connection((HOST, 18081)) as subject, socket.create_connection((HOST, 18082)) as control:
        check(ping(subject) and ping(control), "initial streams")
        change(False)
        print("immediate existing subject/control:", ping(subject), ping(control), flush=True)
        eventually(lambda: not fresh(18081) and fresh(18082), "subject reconnect denied while control connects")
        start = time.monotonic()
        probes = 0
        first_loss = control_loss = None
        while time.monotonic() - start < 33:
            time.sleep(1)
            check(not fresh(18081), "subject unexpectedly reconnected")
            if not ping(control) and control_loss is None:
                control_loss = round(time.monotonic() - start, 2)
            if not ping(subject) and first_loss is None:
                first_loss = round(time.monotonic() - start, 2)
            probes += 1
        print("denial checks:", probes, "window (s):", round(time.monotonic() - start, 2),
              "first existing stream loss (s):", first_loss, flush=True)
        print("control loss (s):", control_loss, "restarts after block:", len(restarts) - baseline, flush=True)
        check(fresh(18082), "control cannot reconnect")
        print("old subscription still returns original UUID:", subscription(), flush=True)
        print("existing after denial subject/control:", ping(subject), ping(control), flush=True)
        change(True)
        eventually(lambda: fresh(18081) and fresh(18082), "same credentials reconnect after resume")
    check(subscription(), "resumed subscription missing")
    check(panel.poll() is None and agent.poll() is None, "unexpected process exit")
    print("PASS panel state + reconnect; existing streams evaluated separately", flush=True)
    check(control_loss is None, "unrelated active stream disrupted")
    check(first_loss is not None, "subject active stream survived suspension")


if __name__ == "__main__":
    main()
