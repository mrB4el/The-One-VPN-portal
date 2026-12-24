"""Disposable 3X-UI 3.12.0 / 3.13.0 isolation probe for B2.8.

Answers two questions with long-lived (persistent) client sessions, not reconnect
probes:
  1. Does `clients/bulkDel` terminate the *removed* client's already-open stream,
     or only deny new connections?
  2. Does it disrupt an unrelated client's open stream (isolation gate)?

The panel's `restartXrayOnClientDisable` setting decides whether removal schedules
a full core restart. Run both values to contrast hot-apply vs forced-restart:

  docker run --rm -i --network none --tmpfs /etc/x-ui -e XUI_INIT_WEB_BASE_PATH=/ \
    --entrypoint python3 ghcr.io/mhsanaei/3x-ui:v3.13.0 - true 3.13.0 < infra/xui-local/smoke-revoke.py

Exit 0 means the run completed and the isolation result is printed; the caller
decides the gate. Never target a configured DB or IdP; this is loopback/tmpfs only.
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
import sys
import threading
import time
import urllib.request as http
import uuid
from pathlib import Path

HOST = "127.0.0.1"
PANEL = "http://127.0.0.1:2053/panel/api/"
DB = Path("/etc/x-ui/x-ui.db")
VERSION = sys.argv[2] if len(sys.argv) > 2 else "3.12.0"
if VERSION not in ("3.12.0", "3.13.0"):
    raise ValueError("unsupported fixture version")
RESTART_ON_DISABLE = sys.argv[1] if len(sys.argv) > 1 else "false"


def check(ok, label):
    if not ok:
        raise RuntimeError(label)


class Echo(socketserver.BaseRequestHandler):
    def handle(self):
        while data := self.request.recv(1024):
            self.request.sendall(data)


def ping_persistent(sock):
    """One round-trip on an already-open socket; False on EOF, timeout or reset."""
    try:
        sock.settimeout(1)
        sock.sendall(b"X")
        return sock.recv(1) == b"X"
    except socket.timeout as exc:
        raise RuntimeError("persistent stream stalled; termination unproven") from exc
    except (BrokenPipeError, ConnectionResetError):
        return False


def fresh(port):
    try:
        with socket.create_connection((HOST, port), timeout=1) as stream:
            stream.settimeout(1)
            stream.sendall(b"X")
            return stream.recv(1) == b"X"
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
        # The knob that decides whether removal schedules a full core restart.
        db.execute("INSERT INTO settings (key,value) VALUES (?,?)",
                   ("restartXrayOnClientDisable", RESTART_ON_DISABLE))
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
                fields = dict(re.findall(r"(origin|reason|hot_apply|old_pid|new_pid)=([a-z0-9_]+)", line))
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
            return api("server/status")["panelVersion"] == VERSION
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
            "address": HOST, "port": 18443, "id": cid, "encryption": "none"}})
        configs["routing"]["rules"].append({"type": "field", "inboundTag": [name], "outboundTag": name})
    binary = next(Path("/app/bin").glob("xray-linux-*"))
    agent = sp.Popen([str(binary), "run", "-c", "stdin:"], stdin=sp.PIPE, stdout=sp.DEVNULL, stderr=sp.DEVNULL)
    if agent.stdin is None:
        raise RuntimeError("no client config pipe")
    agent.stdin.write(json.dumps(configs).encode())
    agent.stdin.close()
    eventually(lambda: fresh(18081) and fresh(18082), "subject and control connected")
    time.sleep(32)
    eventually(lambda: fresh(18081) and fresh(18082), "baseline after first restart cycle")
    baseline = len(restarts)

    # Open one persistent socket per client: a long-lived session, not a reconnect.
    subject = socket.create_connection((HOST, 18081))
    control = socket.create_connection((HOST, 18082))
    check(ping_persistent(subject) and ping_persistent(control), "persistent streams not up before delete")

    # Prove both sockets carry traffic beyond the initial handshake window.
    for _ in range(24):
        time.sleep(0.25)
        check(ping_persistent(subject) and ping_persistent(control), "unstable baseline")

    def rows():
        return {c["email"]: c for c in api("inbounds/list")[0]["settings"]["clients"]}

    check("subject" in rows() and "control" in rows(), "clients missing before delete")
    api("clients/bulkDel", {"emails": ["subject"], "keepTraffic": False})
    after = rows()
    check("subject" not in after and "control" in after, "panel state wrong after delete")
    print("panel state after delete: subject absent, control present", flush=True)
    del_baseline = len(restarts)

    # Denial of a NEW subject connection should be near-immediate.
    denial = None
    start = time.monotonic()
    while time.monotonic() - start < 33:
        if not fresh(18081):
            denial = round(time.monotonic() - start, 2)
            break
        time.sleep(0.5)
    print("subject new-connection denied after (s):", denial, flush=True)

    # At most one outstanding byte per stream. A stalled read is NOT a close.
    def observe(sock, label):
        pending = False
        stalled = False
        while time.monotonic() - start < 35:
            try:
                sock.settimeout(1)
                if not pending:
                    sock.sendall(b"X")
                    pending = True
                if sock.recv(1) != b"X":
                    return round(time.monotonic() - start, 2)
                pending = False
                time.sleep(0.25)
            except socket.timeout:
                if not stalled:
                    print(label, "stalled (not EOF)", flush=True)
                    stalled = True
            except (BrokenPipeError, ConnectionResetError):
                return round(time.monotonic() - start, 2)
        return "stalled" if pending or stalled else None

    from concurrent.futures import ThreadPoolExecutor
    start = time.monotonic()
    with ThreadPoolExecutor(max_workers=2) as pool:
        subject_loss, control_loss = pool.map(observe, [subject, control], ["subject", "control"])
    print("subject persistent-session loss (s):", subject_loss, flush=True)
    print("control persistent-session loss (s):", control_loss, flush=True)
    print("restarts_after_delete:", len(restarts) - del_baseline, flush=True)

    control_alive = fresh(18082)
    print("control reconnectable after window:", control_alive, flush=True)

    check(denial is not None and not fresh(18081) and control_alive, "reconnect gate failed")
    subject.close()
    control.close()
    check(panel.poll() is None and agent.poll() is None, "unexpected process exit")
    print("setting restartXrayOnClientDisable:", RESTART_ON_DISABLE, flush=True)
    print("ISOLATION:", "PASS" if control_loss is None and len(restarts) - del_baseline == 0 else "FAIL", flush=True)
    print("TERMINATION:", "terminated" if isinstance(subject_loss, float) else subject_loss or "persisted", flush=True)


if __name__ == "__main__":
    main()