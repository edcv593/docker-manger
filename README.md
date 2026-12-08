# Docker Manger
面向 Docker 主机 的首个可构建原型。使用 Docker Engine SDK 枚举实例，使用 Docker Compose 插件部署本地受信模板。入口依据访问面板的主机名与 LAN_HOST 是否相同选择，外网入口按实例配置。首次登录用户名 admin。

## 部署
在 compose.yaml 同目录创建 .env，设置 ADMIN_PASSWORD、LAN_HOST 和 BIND_IP（默认仅回环，可指定 NAS 局域网 IP），然后运行 docker compose up -d --build。通过受信 HTTPS 反向代理提供远程访问。Docker socket 具有宿主机管理权限。只将自己审查过的模板放入 catalog。持久数据位于 ./data。

## 镜像
推送 main 或 v 开头的标签会触发 Actions 构建 AMD64、ARM64 镜像并发布到 GHCR。仓库需启用 Actions 并允许写入 Packages。main 分支镜像标签为 main。使用预构建镜像时将 compose.yaml 的 build 改为 image: ghcr.io/edcv593/docker-manger:main，并保留 catalog 目录。

## 当前范围
包含实例发现、地址维护和本地模板部署。商店通过 catalog/<id>/app.json 和 compose.yaml 维护。模板中的绑定路径必须由 Docker 宿主机提供。尚未实现飞牛模板导入、更新检测、通知及自动升级。
