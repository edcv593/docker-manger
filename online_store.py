"""Import portable templates from the official online catalogs."""
import ipaddress
import re
from pathlib import PurePosixPath
from urllib.request import urlopen

import yaml

REPOSITORIES = {
    "1panel": ("1Panel-dev/appstore", r"apps/([a-z0-9-]+)/[A-Za-z0-9._-]+/docker-compose.yml"),
    "casaos": ("IceWhaleTech/CasaOS-AppStore", r"Apps/([A-Za-z0-9_-]+)/docker-compose.yml"),
}
VARIABLE = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-[^}]*)?\}|\$([A-Za-z_][A-Za-z0-9_]*)")


def fetch_template(source, path):
    if source not in REPOSITORIES:
        raise ValueError("请选择商店来源")
    repo, pattern = REPOSITORIES[source]
    match = re.fullmatch(pattern, path.strip())
    if not match:
        raise ValueError("模板路径格式不正确")
    url = f"https://raw.githubusercontent.com/{repo}/main/{match[0]}"
    with urlopen(url, timeout=15) as response:
        text = response.read(131073)
    if len(text) > 131072:
        raise ValueError("模板超过 128 KiB")
    return normalize(source, match[1], yaml.safe_load(text))


def normalize(source, name, spec):
    services = spec.get("services") if isinstance(spec, dict) else None
    if not isinstance(services, dict) or len(services) != 1:
        raise ValueError("目前在线导入支持单服务模板")
    if source == "1panel" and spec.get("networks") == {"1panel-network": {"external": True}}:
        spec = dict(spec)
        spec.pop("networks")
        name_key, original = next(iter(services.items()))
        if isinstance(original, dict) and original.get("networks") == ["1panel-network"]:
            service_copy = dict(original)
            service_copy.pop("networks")
            services = {name_key: service_copy}
    if set(spec) - {"services", "name", "version", "x-casaos"}:
        raise ValueError("模板依赖额外的 Compose 资源")
    service = next(iter(services.values()))
    allowed = {"image", "ports", "volumes", "environment", "restart", "container_name", "labels", "command", "user", "deploy", "x-casaos"}
    if not isinstance(service, dict) or set(service) - allowed:
        raise ValueError("模板包含当前尚不支持的服务配置")
    image = service.get("image", "")
    if not isinstance(image, str) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9./_:@-]*", image):
        raise ValueError("模板需要明确指定镜像")
    ports = service.get("ports") or []
    if len(ports) != 1:
        raise ValueError("请选择仅发布一个 TCP 端口的模板")
    port = ports[0]
    if isinstance(port, dict) and port.get("protocol", "tcp") == "tcp":
        published, target = str(port.get("published", "")), str(port.get("target", ""))
    elif isinstance(port, str):
        port = re.sub(r"\$\{[^}]+\}", "18084", port)
        parts = port.removesuffix("/tcp").split(":")
        published, target = parts[-2:] if len(parts) in (2, 3) else ("", "")
    else:
        published, target = "", ""
    if not target.isascii() or not target.isdecimal() or not 1 <= int(target) <= 65535:
        raise ValueError("无法识别模板的容器端口")
    default_port = int(published) if published.isascii() and published.isdecimal() else 18084
    mounts = []
    for item in service.get("volumes") or []:
        if isinstance(item, dict) and item.get("type") == "bind":
            dest, read_only = item.get("target"), bool(item.get("read_only"))
        elif isinstance(item, str) and len(item.split(":")) in (2, 3) and not item.split(":")[0].startswith("/var/run"):
            parts = item.split(":")
            dest, read_only = parts[1], len(parts) == 3 and parts[2] == "ro"
        else:
            raise ValueError("模板含不受支持的挂载")
        if not isinstance(dest, str) or not dest.startswith("/") or "$" in dest or ".." in PurePosixPath(dest).parts:
            raise ValueError("模板挂载目标无效")
        mounts.append({"target": dest, "read_only": read_only})
    env = service.get("environment") or {}
    if isinstance(env, list):
        env = dict((part.partition("=")[0], part.partition("=")[2]) for part in env)
    if not isinstance(env, dict) or any(not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", str(k)) for k in env):
        raise ValueError("模板环境变量格式无效")
    defaults = {k: ("" if v is None or VARIABLE.search(str(v)) else str(v)) for k,v in env.items()}
    meta = {"name": name, "category": "在线模板", "description": image, "port": default_port,
            "target": int(target), "mounts": mounts, "env": defaults}
    result = {"image": image, "restart": "unless-stopped"}
    for key in ("command", "user", "deploy"):
        if key in service:
            if "$" in str(service[key]):
                raise ValueError("模板命令或运行配置依赖额外环境变量")
            result[key] = service[key]
    return meta, result


def configured_spec(meta, service, form, port, bind_ip):
    service = dict(service)
    host = ipaddress.ip_address(bind_ip)
    address = f"[{host}]" if host.version == 6 else str(host)
    service["ports"] = [f"{address}:{port}:{meta['target']}"]
    service["environment"] = {
        key: form.get("env_" + key, default).replace("$", "$$")
        for key, default in meta["env"].items()
    }
    volumes = []
    for index, mount in enumerate(meta["mounts"]):
        source = form.get(f"mount_{index}", "").strip()
        path = PurePosixPath(source)
        if not path.is_absolute() or ".." in path.parts or "$" in source or path == PurePosixPath("/"):
            raise ValueError("数据目录必须是 Docker 主机上的绝对路径")
        volumes.append({"type": "bind", "source": str(path), **mount})
    if volumes:
        service["volumes"] = volumes
    return yaml.safe_dump({"services": {"web": service}}, sort_keys=False)
