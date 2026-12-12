"""Local Docker inventory. Never pass raw inspect data to the browser."""
import time
import shutil
import discovery
from pathlib import Path
from flask import render_template, request, abort, redirect, flash, jsonify
import docker

pages = dict(dashboard="仪表盘", protection="应用保护", containers="容器", images="镜像",
             volumes="数据卷", networks="网络", ports="端口", cleanup="空间清理")


def resources(data):
    result = {}
    try:
        cpu = list(map(int, Path("/proc/stat").read_text().splitlines()[0].split()[1:9]))
        result["cpu"] = [sum(cpu), cpu[3]+cpu[4]]
        memory = {k: int(v.split()[0])*1024 for k,v in
                  (line.split(":") for line in Path("/proc/meminfo").read_text().splitlines())}
        result["memory"] = [memory["MemTotal"]-memory["MemAvailable"],memory["MemTotal"]]
    except (OSError, ValueError, KeyError, IndexError):
        pass
    try:
        disk = shutil.disk_usage(data)
        result["disk"] = [disk.used,disk.total]
    except OSError:
        pass
    return result


def events(client):
    now = int(time.time())
    stream = client.events(since=now-86400, until=now-1, decode=True,
                           filters={"type":"container","event":["start","stop","die","destroy","create","restart","oom"]})
    try:
        return [(e["time"],e.get("Action"),e.get("Actor",{}).get("Attributes",{}).get("name","—"))
                for e in stream][-30:][::-1]
    finally:
        stream.close()


def candidates(api):
    used = {c["ImageID"] for c in api.containers(all=True)}
    return [i for i in api.images(filters={"dangling":True}) if i["Id"] not in used
            and not any(t != "<none>:<none>" for t in i.get("RepoTags") or [])]


def images(api, db):
    with db() as conn:
        cache = discovery.cache(conn)
    users = {}
    for c in api.containers(all=True):
        name = (c.get("Names") or [c["Id"][:12]])[0].lstrip("/")
        project = (c.get("Labels") or {}).get("com.docker.compose.project") or name
        entry = cache.get(c["Id"])
        result = entry[2] if entry and entry[1] else {}
        kind = result.get("kind")
        status = {"both":"同标签及跨版本","same":"同标签更新","upgrade":"跨版本升级"}.get(kind)
        if not status:
            status = "检查异常" if result.get("failure") or result.get("tag_failure") else result.get("state","未检查")
        users.setdefault(c["ImageID"],[]).append(dict(
            name=name, project=project, state=c["State"], status=status,
            reference=entry[0] if result else c["Image"], checked=stamp(entry[1]) if result else "—",
            update=kind in ("same","upgrade","both") or status=="有更新"))
    records = []
    for image in api.images():
        ident = image["Id"]
        links = users.get(ident,[])
        tags = [tag for tag in image.get("RepoTags") or [] if tag!="<none>:<none>"]
        records.append(dict(id=ident, tags=tags, digests=image.get("RepoDigests") or [],
            size=image["Size"], created=stamp(image["Created"]), links=links,
            update=any(link["update"] for link in links)))
    return records


def inventory(client, page, db):
    api = client.api
    if page == "cleanup":
        return ["镜像 ID","镜像大小","创建时间"], [
            ([i["Id"][7:19],size(i),stamp(i["Created"])],i["Id"]) for i in candidates(api)]
    cs = api.containers(all=True)
    def name(c):
        return (c.get("Names") or [c["Id"][:12]])[0].lstrip("/")
    def project(c):
        return (c.get("Labels") or {}).get("com.docker.compose.project") or name(c)
    if page == "containers":
        return ["容器名称","状态","镜像","项目"], [
            ([name(c),{"running":"运行中","exited":"已停止","paused":"暂停","created":"已创建",
              "restarting":"重启中"}.get(c["State"],c["State"]),c["Image"],project(c)],project(c)) for c in cs]
    if page == "ports":
        return ["宿主机端口","绑定地址","容器端口","容器"], sorted([
            ([p["PublicPort"],p.get("IP","—"),str(p["PrivatePort"])+"/"+p["Type"],name(c)],project(c))
            for c in cs for p in c.get("Ports") or [] if p.get("PublicPort")])
    if page == "protection":
        with db() as conn:
            rows = conn.execute("""SELECT m.project, s.auto, p.hours, count(b.key), max(b.created)
                FROM managed m LEFT JOIN backup_settings s ON s.project=m.project
                LEFT JOIN backup_plans p ON p.project=m.project LEFT JOIN backups b ON b.project=m.project
                GROUP BY m.project ORDER BY m.project""").fetchall()
        return ["托管项目","更新前备份","定时备份","恢复点","最近备份"], [
            ([n,"开启" if auto else "关闭",f"每 {hours} 小时" if hours else "未设置",count,stamp(last)],n)
            for n,auto,hours,count,last in rows]
    if page == "volumes":
        return ["卷名称","驱动","引用容器"], [
            ([v["Name"],v["Driver"],", ".join(name(c) for c in cs if any(
                m.get("Name")==v["Name"] for m in c.get("Mounts",[]))) or "无引用"],None)
            for v in api.volumes().get("Volumes") or []]
    return ["网络名称","驱动","子网","连接容器"], [
        ([n["Name"],n["Driver"],", ".join(ip.get("Subnet","") for ip in (n.get("IPAM") or {}).get("Config") or []) or "—",
          ", ".join(name(c) for c in cs if n["Name"] in c.get("NetworkSettings",{}).get("Networks",{})) or "—"],None)
        for n in api.networks()]


def size(i):
    return f'{i["Size"]/1048576:.1f} MiB'


def stamp(value):
    return time.strftime("%Y-%m-%d %H:%M",time.gmtime(value+28800)) if value else "—"


def register(app, db, data, revision):
    @app.get("/docker/resources")
    def host_metrics():
        return jsonify(resources(data)),200,{"Cache-Control":"no-store"}

    @app.route("/docker/<page>",methods=["GET","POST"])
    def docker_view(page):
        if page not in pages or (request.method=="POST" and page!="cleanup"):
            abort(404)
        context = dict(page=page,title=pages[page],panel_revision=revision)
        client = None
        try:
            client = docker.from_env(timeout=8)
            if request.method=="POST":
                target = request.form.get("image")
                if target not in {i["Id"] for i in candidates(client.api)}:
                    abort(409)
                client.api.remove_image(target,force=False,noprune=True)
                flash("已删除所选悬空镜像。","success")
                return redirect("/docker/cleanup")
            if page=="dashboard":
                api = client.api
                info = api.info()
                cs = api.containers(all=True)
                context.update(host=info.get("Name"),version=info.get("ServerVersion"),cores=info.get("NCPU"),
                    counts=[len(cs),sum(c["State"]=="running" for c in cs),
                    sum(c["State"] in ("exited","dead") for c in cs),len(api.images()),
                    len(api.volumes().get("Volumes") or []),len(api.networks())])
                try:
                    context["events"] = events(client)
                except Exception:
                    context["events"] = None
            else:
                if page=="images":
                    context["images"] = images(client.api,db)
                else:
                    context["columns"],context["rows"] = inventory(client,page,db)
        except (docker.errors.DockerException,OSError,ValueError,KeyError) as exc:
            app.logger.warning("Docker inventory: %s",type(exc).__name__)
            if request.method=="POST":
                flash("未能清理，请刷新后确认镜像是否仍未被引用。","error")
                return redirect("/docker/cleanup")
            context["failed"] = True
        finally:
            if client:
                client.close()
        return render_template("docker.html",**context),200,{"Cache-Control":"no-store"}

