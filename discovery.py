"""Read-only background discovery, separate from the policy-driven deployment loop."""
import json
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import yaml
from flask import jsonify
import delivery
import dockerhub
import random

interval = max(900,int(os.getenv("VERSION_SCAN_SECONDS","21600")))
active = threading.Lock()
wake = threading.Event()
manual_locks = [threading.Lock() for _ in range(16)]


def host_for(ref):
    return "docker.io" if dockerhub.repository(ref) else ref.split("/")[0]


def invalidate(conn,host):
    for cid,(ref,_,_,_) in cache(conn).items():
        if host_for(ref)==host:
            conn.execute("UPDATE version_cache SET stamp=0 WHERE cid=?",(cid,))


def period(conn):
    conn.execute("CREATE TABLE IF NOT EXISTS scan_preferences(id INTEGER PRIMARY KEY,hours INTEGER)")
    row=conn.execute("SELECT hours FROM scan_preferences WHERE id=1").fetchone()
    return row[0]*3600 if row else interval


def ttl(result,base):
    if result.get("failed"):
        return min(86400,900*2**min(6,result.get("attempt",1)-1))
    return base



def cache(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS version_cache(
        cid TEXT PRIMARY KEY,ref TEXT NOT NULL,stamp INTEGER,result TEXT,notified TEXT)""")
    return {cid:(ref,stamp,json.loads(result),notified) for cid,ref,stamp,result,notified in
            conn.execute("SELECT * FROM version_cache")}


def resolve(m,c,ref,registries):
    if ref.startswith(("docker-manger-local:","docker-manger-rollback/")):
        return dict(state="本地镜像",tags=[],note="本地构建，不查询公共仓库")
    failed=False
    try:
        state,_ = m.check(c,ref)
    except Exception as error:
        state=m.check_error(error)
        failed=True
    try:
        tags,note=m.version_tags(ref,c.image.attrs,registries)
    except Exception as error:
        tags,note=[],m.check_error(error)
        failed=True
    return dict(state=state,tags=tags,note=note,failed=failed)


def save(m,c,ref,result,notify=False):
    with m.status_db() as conn:
        previous=cache(conn).get(c.id)
        last=previous[3] if previous and previous[0]==ref else ""
        if result.get("failed"):
            old=previous[2] if previous and previous[0]==ref else {}
            result["attempt"]=old.get("attempt",0)+1
            if not result["tags"] and old.get("tags") and result["note"] and not result["note"].startswith("未找到"):
                result["tags"]=old["tags"]
                result["stale"]=True
        result["next"]=int(time.time())+ttl(result,period(conn))
        # Establish a baseline on first discovery, without flooding existing channels.
        if not previous and result["tags"]:
            last=result["tags"][0]
        conn.execute("INSERT OR REPLACE INTO version_cache VALUES(?,?,?,?,?)",
                     (c.id,ref,int(time.time()),json.dumps(result),last))
    tags=result["tags"]
    if notify and not result.get("stale") and tags and last!=tags[0]:
        sent=delivery.send(m,"available",f"容器  {c.name}\n当前  {ref}\n最新候选  {tags[0]}\n可选版本  "+", ".join(tags[:5])+"\n请在更新中心预览后选择版本")
        if any(sent.values()):
            with m.status_db() as conn:
                conn.execute("UPDATE version_cache SET notified=? WHERE cid=? AND ref=?",(tags[0],c.id,ref))


def sweep(m):
    if not active.acquire(False):
        return
    engine=None
    try:
        engine=m.docker.from_env()
        with m.status_db() as conn:
            regs=dict(conn.execute("SELECT host,token_host FROM registry_settings"))
            specs={p:yaml.safe_load(spec)["services"] for p,spec in conn.execute("SELECT project,spec FROM managed")}
            adopted=dict(conn.execute("SELECT cid,ref FROM adopted"))
            cached=cache(conn)
            base=period(conn)
            conn.execute("DELETE FROM version_cache WHERE stamp<?",(time.time()-max(base*3,604800),))
        def scan(c):
            try:
                p=c.labels.get("com.docker.compose.project")
                s=c.labels.get("com.docker.compose.service")
                ref=specs.get(p,{}).get(s,{}).get("image") or adopted.get(c.id) or c.attrs["Config"]["Image"]
                old=cached.get(c.id)
                if old and "next" in old[2] and old[0]==ref and time.time()-old[1]<ttl(old[2],base):
                    return
                save(m,c,ref,resolve(m,c,ref,regs),True)
            except Exception:
                m.app.logger.warning("镜像检查未完成 %s",c.id[:12])
        with ThreadPoolExecutor(max_workers=3) as pool:
            list(pool.map(scan,engine.containers.list(all=True)))
    finally:
        active.release()
        if engine:
            engine.close()


def register(m):
    @m.app.get("/update-center/results")
    def results():
        with m.status_db() as conn:
            entries=cache(conn)
            base=period(conn)
        return jsonify(active=active.locked(),interval=base,cooldown=int(dockerhub.cooldown),
                       rows={k:dict(dict(v[2],next=v[1]+ttl(v[2],base)),ref=v[0],stamp=v[1]) for k,v in entries.items()})

    @m.app.post("/update-center/frequency")
    def frequency():
        hours=m.request.form.get("hours")
        if hours not in ("1","3","6","12","24"):
            m.abort(400)
        with m.status_db() as conn:
            period(conn)
            conn.execute("INSERT OR REPLACE INTO scan_preferences VALUES(1,?)",(int(hours),))
        wake.set()
        return jsonify(message="检测周期已保存")

    def worker():
        while True:
            try:
                sweep(m)
            except Exception:
                m.app.logger.warning("自动检测暂不可用，将重试")
            wake.wait(random.randint(90,140))
            wake.clear()
    if "gunicorn" in m.sys.modules:
        threading.Thread(target=worker,daemon=True).start()
    else:
        m.app.config["discovery_worker"]=worker
