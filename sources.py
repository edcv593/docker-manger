"""Read portable single-service fnOS Docker sources mounted by an administrator."""
import re
from pathlib import Path
import yaml


def portable_sources(root):
    result = {}
    for manifest in sorted(root.glob("*/manifest")):
        folder = manifest.parent
        compose = folder / "app/docker/docker-compose.yaml"
        if not compose.is_file() or not re.fullmatch(r"[a-z0-9][a-z0-9-]*", folder.name):
            continue
        try:
            info = dict(line.split("=", 1) for line in manifest.read_text(encoding="utf-8-sig").splitlines()
                        if "=" in line and not line.startswith("#"))
            spec = yaml.safe_load(compose.read_text(encoding="utf-8"))
            if set(spec) - {"name","version","services"} or len(spec["services"]) != 1:
                continue
            service = next(iter(spec["services"].values()))
            if set(service) - {"image","restart","ports","environment","volumes","container_name"}:
                continue
            ports = service.get("ports", [])
            if len(ports) != 1 or not re.fullmatch(r"[0-9]+:[0-9]+", str(ports[0])):
                continue
            if service.get("volumes") or not service.get("image") or "$" in str(service):
                continue
            host, target = str(ports[0]).split(":")
            service["ports"] = ["${APP_PORT}:" + target]
            service.pop("container_name", None)
            key = "fn-" + folder.name
            result[key] = ({"name": info.get("display_name") or folder.name,
                            "description": info.get("desc", ""), "category":"飞牛", "port":int(host)},
                           yaml.safe_dump(spec, allow_unicode=True))
        except (OSError, UnicodeError, ValueError, TypeError, AttributeError, KeyError, yaml.YAMLError):
            continue
    return result
