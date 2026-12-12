"""One pull at a time for the single-worker panel. Docker SDK reads DOCKER_CONFIG."""
import re
import time
import threading
import docker
import image_actions
from flask import jsonify, request
from registries import parse_registry_host


def validate(repo, tag):
    parts = repo.split("/")
    if len(parts)>1 and ("." in parts[0] or ":" in parts[0] or parts[0]=="localhost"):
        host = parts.pop(0)
        if parse_registry_host(host) != host or ".." in host:
            raise ValueError
    if len(repo)>255 or not all(re.fullmatch(r"[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*", p) for p in parts):
        raise ValueError
    if not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}",tag):
        raise ValueError
    return repo+":"+tag


def failure(error):
    text = str(error).lower()
    for patterns,message in [
        (("429","toomanyrequests","too many requests","rate limit"),"仓库限流，请稍后重试或在全局设置配置认证。"),
        (("401","403","denied","unauthorized","authentication"),"访问被拒绝，请核对仓库名称、账号和令牌权限。"),
        (("404","manifest unknown","not found"),"找不到镜像，请检查仓库路径和标签。"),
        (("no matching manifest","no match for platform"),"该镜像没有匹配当前主机架构的版本。"),
        (("timeout","timed out","connection","lookup","tls","no such host"),"网络连接失败，请检查 Docker 的 DNS、代理和证书。")]:
        if any(p in text for p in patterns):
            return message,60 if "429" in patterns else 0
    return "拉取未完成，请检查 Docker 服务和仓库状态。",0


class Pull:
    def __init__(self):
        self.lock = threading.Lock()
        self.job = {"state":"idle"}
        self.cooldowns = {}

    def snapshot(self):
        with self.lock:
            return dict(self.job,retry=max(0,int(self.job.get("until",0)-time.monotonic()+0.99)))

    def start(self,repo,tag):
        ref = validate(repo,tag)
        with self.lock:
            if self.job["state"]=="running":
                return False
            self.cooldowns = {k:v for k,v in self.cooldowns.items() if v>time.monotonic()}
            if ref in self.cooldowns:
                self.job = dict(state="error",ref=ref,message="仓库限流，请稍后重试。",until=self.cooldowns[ref])
                return False
            self.job = dict(state="running",ref=ref,message="正在连接仓库…",layers={})
            threading.Thread(target=self.run,args=(repo,tag),daemon=True).start()
            return True

    def run(self,repo,tag):
        ref = repo+":"+tag
        layers = {}
        try:
            with_client = docker.from_env(timeout=30)
            try:
                complete = False
                for event in with_client.api.pull(repo,tag=tag,stream=True,decode=True):
                    if event.get("error") or event.get("errorDetail"):
                        raise RuntimeError(event.get("error") or event["errorDetail"])
                    status = event.get("status","")
                    if status.startswith(("Status: Downloaded newer image","Status: Image is up to date","Digest: sha256:")):
                        complete = True
                    key = event.get("id","")
                    if re.fullmatch("[a-f0-9]{6,64}",key):
                        progress = event.get("progressDetail") or {}
                        label = {"Downloading":"下载中","Extracting":"解压中","Pull complete":"完成",
                                 "Already exists":"已存在","Waiting":"等待中","Verifying Checksum":"校验中",
                                 "Download complete":"下载完成"}.get(status,"准备中")
                        layers[key] = dict(label=label,current=progress.get("current",0),total=progress.get("total",0))
                        with self.lock:
                            self.job.update(message="正在拉取镜像",layers=layers.copy())
                if not complete:
                    raise RuntimeError("incomplete stream")
                ident = with_client.api.inspect_image(ref)["Id"]
            finally:
                with_client.close()
            with self.lock:
                self.job.update(state="done",message="已拉取并核对本地镜像 · "+ident.removeprefix("sha256:")[:12])
        except Exception as exc:
            message,delay = failure(exc)
            with self.lock:
                until = time.monotonic()+delay
                if delay:
                    self.cooldowns[ref] = until
                self.job.update(state="error",message=message,until=until)


def register(app):
    pull = Pull()
    image_actions.register(app, pull, validate)

    @app.route("/docker/images/pull",methods=["GET","POST"])
    def image_pull():
        code = 200
        if request.method=="POST":
            try:
                code = 202 if pull.start(request.form.get("repo","").strip(),request.form.get("tag","").strip()) else 409
            except ValueError:
                return jsonify(state="error",message="仓库路径和标签请分开填写，不要包含协议、空格或摘要。"),400
        return jsonify(pull.snapshot()),code,{"Cache-Control":"no-store"}

    return pull
