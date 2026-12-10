"""Back up application mounts and explicitly selected MySQL databases."""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import uuid

from project_updates import service_containers

MYSQL = r'''
set -eu
password=${MYSQL_ROOT_PASSWORD:-${MARIADB_ROOT_PASSWORD:-}}
file=${MYSQL_ROOT_PASSWORD_FILE:-${MARIADB_ROOT_PASSWORD_FILE:-}}
if [ -n "$file" ]; then password=$(cat "$file"); fi
export MYSQL_PWD="$password"
if [ "$1" = dump ]; then
    client=$(command -v mysqldump || command -v mariadb-dump)
    exec "$client" -uroot --single-transaction --quick --routines --events --triggers --add-drop-database --databases "$2"
else
    client=$(command -v mysql || command -v mariadb)
    exec "$client" -uroot
fi
'''
ARCHIVE = r'''
set -eu
if [ "$1" = dump ]; then
    exec tar -czf - -C /payload .
fi
tmp=$(mktemp -d /payload/.docker-manger-restore.XXXXXXXX)
trap 'rm -rf -- "$tmp"' EXIT
python -c '
import sys, tarfile
def safe_member(member, target):
    checked = tarfile.data_filter(member, target)
    return checked.replace(uid=member.uid, gid=member.gid)
with tarfile.open(fileobj=sys.stdin.buffer, mode="r|gz") as archive:
    archive.extractall(sys.argv[1], filter=safe_member, numeric_owner=True)
' "$tmp"
for item in /payload/* /payload/.[!.]* /payload/..?*; do
    [ "$item" = "$tmp" ] && continue
    if [ -e "$item" ] || [ -L "$item" ]; then rm -rf -- "$item"; fi
done
for item in "$tmp"/* "$tmp"/.[!.]* "$tmp"/..?*; do
    if [ -e "$item" ] || [ -L "$item" ]; then mv -- "$item" /payload/; fi
done
'''


def verify_database(name):
    if not re.fullmatch(r"[A-Za-z0-9_]{1,64}", name) or name.lower() in {
        "mysql", "sys", "performance_schema", "information_schema"
    }:
        raise ValueError("请输入普通 MySQL 数据库名")


def target_key(mount):
    return (mount["Type"], mount["Name"] if mount["Type"] == "volume" else mount["Source"])


def backup_targets(engine, project, spec, db_container, database):
    containers = service_containers(engine, project, spec)
    database_container = None
    if db_container or database:
        verify_database(database)
        if not db_container:
            raise ValueError("请选择 MySQL 容器")
        database_container = engine.containers.get(db_container)
        if database_container.status != "running":
            raise ValueError("MySQL 容器需要运行")
    excluded = set()
    if database_container:
        excluded = {target_key(m) for m in database_container.attrs.get("Mounts", [])
                    if m.get("Type") in {"volume", "bind"}}
    targets = {}
    for container in containers.values():
        for mount in container.attrs.get("Mounts", []):
            if mount.get("Type") not in {"bind", "volume"} or not mount.get("RW"):
                continue
            key = target_key(mount)
            if key not in excluded:
                if "," in key[1] or key[1] == "/":
                    raise ValueError("无法安全归档此挂载来源")
                targets[key] = {"type": key[0], "source": key[1]}
    return containers, database_container, [targets[k] for k in sorted(targets)]


@contextmanager
def quiesce(containers, database):
    stopped = []
    try:
        for container in containers.values():
            if container.status == "running" and (database is None or container.id != database.id):
                container.stop(timeout=15)
                stopped.append(container)
        yield
    finally:
        failures = []
        for container in reversed(stopped):
            try:
                container.start()
            except Exception:
                failures.append(container.name)
        if failures:
            raise RuntimeError("部分服务无法重新启动")


def helper_args(engine, target, mode):
    image = os.getenv("BACKUP_HELPER_IMAGE") or engine.containers.get(socket.gethostname()).image.id
    read_only = ",readonly" if mode == "dump" else ""
    mount = f"type={target['type']},source={target['source']},target=/payload{read_only}"
    return ["run", "--rm", "-i", "--network", "none", "--mount", mount, "--entrypoint", "sh",
            image, "-c", ARCHIVE, "backup", mode]


def mysql_args(container, mode, name):
    return ["exec", "-i", container.id, "sh", "-c", MYSQL, "backup", mode, name]


def transfer(args, path, write):
    with path.open("wb" if write else "rb") as archive:
        result = subprocess.run(["docker", *args], stdin=subprocess.DEVNULL if write else archive,
                                stdout=archive if write else subprocess.DEVNULL,
                                stderr=subprocess.PIPE, timeout=240)
    if result.returncode or (write and path.stat().st_size == 0):
        raise RuntimeError("数据库导出或卷归档操作失败")
    if write:
        path.chmod(0o600)


def checksum(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def write_snapshot(engine, root, targets, db, name):
    import shutil
    key = uuid.uuid4().hex
    draft = root / (key + ".partial")
    draft.mkdir(mode=0o700, parents=True)
    try:
        records = []
        for i, target in enumerate(targets):
            filename = f"mount-{i}.tar.gz"
            transfer(helper_args(engine, target, "dump"), draft / filename, True)
            records.append({**target, "file": filename, "sha256": checksum(draft / filename)})
        database = None
        if db:
            filename = "database.sql"
            transfer(mysql_args(db, "dump", name), draft / filename, True)
            database = {"name": name, "container": db.name, "file": filename,
                        "sha256": checksum(draft / filename)}
        if not records and not database:
            raise ValueError("没有可备份的挂载或数据库")
        (draft / "manifest.json").write_text(json.dumps({"mounts": records, "database": database}), encoding="utf-8")
        draft.rename(root / key)
        return key
    except Exception:
        shutil.rmtree(draft)
        raise


def validated_snapshot(root, key, targets, db, name):
    if not re.fullmatch(r"[a-f0-9]{32}", key):
        raise ValueError("快照编号无效")
    folder = root / key
    meta = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    expected = [(m["type"], m["source"]) for m in targets]
    actual = [(m["type"], m["source"]) for m in meta["mounts"]]
    database = meta["database"]
    if actual != expected or (database and (not db or database["name"] != name or database["container"] != db.name)):
        raise ValueError("备份与当前挂载或数据库配置不匹配")
    for item in meta["mounts"] + ([database] if database else []):
        filename = item["file"]
        if not re.fullmatch(r"(mount-[0-9]+\.tar\.gz|database\.sql)", filename):
            raise ValueError("归档文件名无效")
        if checksum(folder / filename) != item["sha256"]:
            raise ValueError("备份校验失败")
    return folder, meta


def apply_snapshot(engine, folder, meta, db):
    for target in meta["mounts"]:
        transfer(helper_args(engine, target, "restore"), folder / target["file"], False)
    database = meta["database"]
    if database:
        transfer(mysql_args(db, "restore", database["name"]), folder / database["file"], False)
