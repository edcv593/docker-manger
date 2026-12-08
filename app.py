import hmac
import json
import os
import sqlite3
import subprocess
from pathlib import Path
from urllib.parse import urlsplit

import docker
from flask import Flask, abort, redirect, render_template, request, session

app = Flask(__name__)
data = Path("/data")
data.mkdir(exist_ok=True)
app.secret_key = os.urandom(32)
app.config["SESSION_COOKIE_SAMESITE"] = "Strict"
password = os.environ["ADMIN_PASSWORD"]
if not password:
    raise RuntimeError("ADMIN_PASSWORD is required")
catalog = Path("/app/catalog")


def db():
    conn = sqlite3.connect(data / "center.sqlite")
    conn.execute("CREATE TABLE IF NOT EXISTS links (name TEXT PRIMARY KEY, lan TEXT, wan TEXT)")
    return conn


@app.before_request
def authenticate():
    auth = request.authorization
    if not auth or auth.username != "admin" or not hmac.compare_digest(
        (auth.password or "").encode(), password.encode()
    ):
        return "Login required", 401, {"WWW-Authenticate": 'Basic realm="Docker Manger"'}
    if request.method == "POST" and not hmac.compare_digest(
        request.form.get("csrf", ""), session.get("csrf") or "!"
    ):
        abort(403)
    session.setdefault("csrf", os.urandom(32).hex())


def safe_link(value):
    if not value:
        return ""
    url = urlsplit(value)
    if url.scheme not in {"http", "https"} or not url.hostname or url.username or "\\" in value:
        abort(400)
    return value


@app.get("/")
def home():
    lan_host = os.environ["LAN_HOST"]
    local = urlsplit(request.host_url).hostname == lan_host
    with db() as conn:
        links = {n: (l, w) for n, l, w in conn.execute("SELECT * FROM links")}
    client = docker.from_env()
    rows = []
    try:
        for c in client.containers.list(all=True):
            ports = c.attrs["NetworkSettings"].get("Ports") or {}
            web = [v[0]["HostPort"] for k, v in ports.items() if v and k in {"80/tcp","8080/tcp","8096/tcp","3000/tcp"}]
            lan, wan = links.get(c.name, ("", ""))
            lan = lan or (f"http://{lan_host}:{web[0]}" if len(web) == 1 else "")
            rows.append((c.name, c.status, lan, wan, lan if local else wan))
    finally:
        client.close()
    apps = [(p.parent.name, json.loads(p.read_text())) for p in sorted(catalog.glob("*/app.json"))]
    return render_template("index.html", rows=sorted(rows), apps=apps)


@app.post("/links")
def save_links():
    name = request.form["name"]
    with db() as conn:
        conn.execute("INSERT OR REPLACE INTO links VALUES(?,?,?)",
                     (name, safe_link(request.form["lan"]), safe_link(request.form["wan"])))
    return redirect("/")


@app.post("/install/<key>")
def install(key):
    folder = catalog / key
    if folder.parent != catalog or key.startswith(".") or not (folder / "app.json").is_file():
        abort(404)
    port = request.form["port"]
    if not port.isascii() or not port.isdigit() or not 1 <= int(port) <= 65535:
        abort(400)
    result = subprocess.run(["docker","compose","-p","center-"+key,"-f",str(folder/"compose.yaml"),"up","-d"],
                            env={**os.environ, "APP_PORT": port}, capture_output=True, text=True, timeout=300)
    if result.returncode:
        return result.stderr[-2000:], 502, {"Content-Type":"text/plain; charset=utf-8"}
    return redirect("/")
