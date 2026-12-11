"""Check platform-specific image config digests without pulling layers."""
import json
import os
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