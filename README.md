# Docker Manger
面向 Docker 主机 的首个可构建原型。使用 Docker Engine SDK 枚举实例，使用 Docker Compose 插件部署本地受信模板。入口依据访问面板的主机名与 LAN_HOST 是否相同选择，外网入口按实例配置。首次登录用户名 admin。

## 部署
在 compose.yaml 同目录创建 .env，设置 ADMIN_PASSWORD、LAN_HOST 和 BIND_IP（默认仅回环，可指定 NAS 局域网 IP），然后运行 docker compose up -d --build。通过受信 HTTPS 反向代理提供远程访问。Docker socket 具有宿主机管理权限。只将自己审查过的模板放入 catalog。持久数据位于 ./data。

## 镜像
推送 main 或 v 开头的标签会触发 Actions 构建 AMD64、ARM64 镜像并发布到 GHCR。仓库需启用 Actions 并允许写入 Packages。main 分支镜像标签为 main。使用预构建镜像时将 compose.yaml 的 build 改为 image: ghcr.io/edcv593/docker-manger:main，并保留 catalog 目录。

## 更新和通知
每个实例可以手动检查其当前镜像标签。仅面板部署并保存 Compose 配置的项目可重建，默认手动更新。选择自动后，定时检查发现新版会先拉取再重建，使用 compose up --wait 检查启动。锁定模式禁止升级。固定标签不会自动跨版本。通知通过 Compose 环境变量 UPDATE_WEBHOOK 或 TELEGRAM_TOKEN 与 TELEGRAM_CHAT_ID 配置。定时线程从首次访问面板后开始，默认间隔一天，CHECK_INTERVAL_SECONDS 最低 900 秒。当前使用单 Gunicorn worker。一次更新会重建整个受管项目，首版建议仅启用单服务模板。

## 飞牛来源
将受信的应用源码放到 fn-sources/<id>/，目录需包含 manifest 和 app/docker/docker-compose.yaml。当前支持可移植、单服务、单端口且无绑定卷的模板，供初次部署验证。原生 FPK、系统脚本和平台专用路径不在这一版的导入范围内。自有模板仍放 catalog/；持久化宿主机挂载需使用绝对路径。内置应用目录含 Whoami、IT Tools 和 Excalidraw。后两者默认绑定宿主机回环地址。在面板容器环境中设置 APP_BIND_IP，可指定它们监听的宿主机内网 IP。

本地 CasaOS 模板可放在 `fn-sources/<id>/docker-compose.yml`，需包含 `x-casaos`。与飞牛模板一样，目前支持单服务、单个 TCP 端口和无挂载卷的可移植模板。安装弹窗预览镜像、端口与数据挂载数量。

## 多服务项目更新
工作台为面板部署的多服务项目提供手动、自动和锁定策略。更新前保留各服务的实际运行镜像，手动更新可覆盖单个服务的镜像标签。自动检查只跟踪现有标签。更新后 Compose 等待各服务启动和健康检查，失败时尝试恢复原镜像。成功回滚后策略切回手动，避免下一轮定时检查再次应用更新。回滚处理镜像与 Compose 配置，卷和数据库内容应独立备份。

## 项目数据备份
在工作台的受管项目中展开「数据备份与恢复」。可手动备份，也可启用更新前备份。归档覆盖项目中可写的目录挂载和命名卷。可指定一个正在运行的 MySQL 或 MariaDB 容器和一个普通数据库，使用其已有的 root 认证配置执行逻辑备份，并跳过该数据库容器的原始挂载。项目其余运行服务会在备份或恢复时短暂停止。选中恢复点并确认覆盖后，系统先创建一份恢复前备份。快照存放在面板持久数据目录下的 backups/。

备份计划支持每隔指定小时运行、保留最近指定份数，以及通过面板已配置的 Webhook 或 Telegram 发送失败通知。项目备份可以下载为签名 TAR 包。重新上传后先进入恢复点列表，确认覆盖才恢复。导入要求原面板数据目录中的 backup-bundle.key 和同一项目身份。应连同面板持久数据保护该密钥。默认导入上限为 1 GiB，可通过 BACKUP_UPLOAD_LIMIT_BYTES 调整。
