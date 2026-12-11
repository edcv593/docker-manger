"""Check platform-specific image config digests without pulling layers."""
import json
import os
import re
from urllib.parse import urlencode
from urllib.request import urlopen
import subprocess


def cli(args, *, port=None, timeout=90):
    env = {k: v for k, v in os.environ.items() if k in {
        "APP_BIND_IP", "PATH", "HOME", "DOCKER_CONFIG", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY",
        "https_proxy", "http_proxy", "no_proxy", "SSL_CERT_FILE", "SystemRoot"
    }}
    if port is not None:
        env["APP_PORT"] = str(port)
    result = subprocess.run(["docker", *args], capture_output=True, text=True,
                            timeout=timeout, env=env)
    if result.returncode:
        raise RuntimeError(result.stderr.strip()[-500:] or "Docker command failed")
    return result.stdout


def config_digest(manifest, image):
    entries = manifest if isinstance(manifest, list) else [manifest]
    matches = set()
    for entry in entries:
        platform = entry.get("Descriptor", {}).get("platform", {})
        if platform.get("os") != image["Os"] or platform.get("architecture") != image["Architecture"]:
            continue
        if image.get("Variant") and platform.get("variant") != image["Variant"]:
            continue
        for key in ("SchemaV2Manifest", "OCIManifest"):
            digest = (entry.get(key) or {}).get("config", {}).get("digest")
            if digest:
                matches.add(digest)
    if len(matches) != 1:
        raise ValueError("仓库未返回唯一匹配平台的镜像")
    return matches.pop()


def check(container, reference=None):
    ref = reference or container.attrs["Config"]["Image"]
    if ref.startswith("sha256:") or "@" in ref:
        return "固定摘要", ""
    image = container.image
    remote = config_digest(json.loads(cli(["manifest", "inspect", "--verbose", ref], timeout=20)), image.attrs)
    local = image.id
    descriptor = image.attrs.get("Descriptor") or {}
    if descriptor.get("digest") == local and descriptor.get("mediaType") in {
        "application/vnd.oci.image.index.v1+json",
        "application/vnd.docker.distribution.manifest.list.v2+json",
        "application/vnd.oci.image.manifest.v1+json",
        "application/vnd.docker.distribution.manifest.v2+json",
    }:
        repository = ref.rsplit(":", 1)[0] if ":" in ref.rsplit("/", 1)[-1] else ref
        installed = json.loads(cli(["manifest", "inspect", "--verbose", repository + "@" + local], timeout=20))
        local = config_digest(installed, image.attrs)
    return ("已是当前版本" if local == remote else "有更新"), remote

def check_error(error):
    """Summarize registry errors without exposing credential or proxy details."""
    message = str(error).lower()
    if isinstance(error, (TimeoutError, subprocess.TimeoutExpired)) or "timeout" in message or "timed out" in message:
        return "查询镜像仓库超时"
    if any(word in message for word in ("429", "toomanyrequests", "rate limit")):
        return "镜像仓库限制请求频率"
    if any(word in message for word in ("unauthorized", "denied", "forbidden", "authentication")):
        return "镜像仓库拒绝访问，请检查仓库认证"
    if any(word in message for word in ("manifest unknown", "not found", "no such manifest")):
        return "镜像或标签不存在"
    if isinstance(error, ValueError) and "匹配平台" in str(error):
        return str(error)
    return "无法查询镜像仓库"
VERSION_TAG = re.compile(r"^([^0-9]*?)([0-9]+(?:\.[0-9]+){1,3})([-_][A-Za-z0-9_.-]+)?$")


def version_tags(reference, platform):
    if "@" in reference or ":" not in reference.rsplit("/", 1)[-1]:
        return [], "固定摘要或无数字版本标签，请手动核对。"
    repo, current = reference.rsplit(":", 1)
    version = VERSION_TAG.fullmatch(current)
    if not version:
        return [], "当前标签没有可比较的数字版本，可手动选择目标标签。"
    components = repo.split("/")
    if components[0] in ("docker.io", "index.docker.io", "registry-1.docker.io"):
        components.pop(0)
    if len(components) == 1:
        components.insert(0, "library")
    if len(components) != 2 or any(not re.fullmatch(r"[a-z0-9]+(?:[._-][a-z0-9]+)*", part) for part in components):
        return [], "此仓库暂不支持列出标签，可手动输入目标标签。"

    prefix, number, suffix = version.groups()
    suffix = suffix or ""
    current_version = tuple(map(int, number.split(".")))
    endpoint = "https://hub.docker.com/v2/namespaces/{}/repositories/{}/tags".format(*components)
    candidates = {}
    for page in range(1, 4):
        query = urlencode({"page":page, "page_size":100, **({"name":prefix} if prefix else {})})
        with urlopen(endpoint+"?"+query, timeout=8) as response:
            data = json.load(response)
        for entry in data.get("results", []):
            tag = entry.get("name", "")
            match = VERSION_TAG.fullmatch(tag)
            if not match or match[1] != prefix or (match[3] or "") != suffix:
                continue
            parsed = tuple(map(int, match[2].split(".")))
            if parsed <= current_version or len(parsed) != len(current_version):
                continue
            images = entry.get("images") or []
            platform_images = [image for image in images if image.get("architecture") not in (None, "unknown")]
            if platform_images and not any(image.get("os") == platform.get("Os")
                                           and image.get("architecture") == platform.get("Architecture")
                                           for image in platform_images):
                continue
            candidates[tag] = parsed
        if not data.get("next"):
            break
    result = sorted(candidates, key=candidates.get, reverse=True)[:20]
    return result, "" if result else "未找到同类型的更高版本标签。"