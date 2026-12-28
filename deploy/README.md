# 后端部署入口

部署资产以腾讯云实际导出包为基线。历史服务器 build、上线、冒烟测试及证书模拟续期见 [05 实施与验收报告](../docs/deployment/05_后端部署实施与验收报告.md)。本次仓库整理对配置、路径和授权 SQL 做离线静态核对。

播客功能的模型、私有桶和第 016 号迁移配置见[播客部署说明](podcast-service/README.md)。

## 构建和启动容器

1. 新环境应对团队指定的 Supabase 项目按顺序应用 [001–016 迁移](../backend/migrations/)，再由数据库维护者核对并视实际权限执行 [service_role 授权 SQL](supabase/grant-service-role.sql)。`017–022`（含跨实例唯一约束、`active_vector_generation` 与 `claim_background_jobs` RPC）的前置检查、执行顺序、实测状态与回滚 SQL 见 [P1 迁移与回滚说明](../docs/design/p1_migrations_and_rollback.md)。已有环境先核对迁移历史、权限和数据备份。服务端高权限 Key 只供后端。
2. 在仓库根创建 Docker 专用环境文件。通过授权渠道填入 Supabase URL、服务端 Key 及所需供应商凭据。生产环境保持 `ALLOW_FAKE_IP_DNS=false`（仅本地开发环境使用 fake-IP 代理 DNS 时按需开启）。
3. 使用 Docker Compose v2 从源码构建镜像。在已有部署上，先确认原 Compose 项目名和数据卷，规划好变更窗口。

```sh
cp .env.example .env
chmod 600 .env
# 编辑 .env，再执行：
docker compose config --quiet
docker compose build backend
docker compose up -d --pull never
curl -fsS http://127.0.0.1:8000/api/health
```

[Compose](../docker-compose.yml) 和 [Dockerfile](../backend/Dockerfile) 使用镜像标签 `readverse-backend:0.1`、容器名 `readverse-backend`、Python 3.12 和单 Uvicorn worker。单独构建的等价命令是 `docker build -t readverse-backend:0.1 ./backend`。pip 使用历史验证的腾讯云镜像，Supabase SDK 约束是 `>=2.16.0,<3.0.0`，传递依赖仍可能随构建时间变化。

Compose 将 `chroma-data` 挂载到 `/data/chroma`，对应根环境文件的 `CHROMA_PERSIST_PATH`。Docker 卷通常带 Compose 项目前缀，切换目录前通过 `docker compose ls`、`docker volume ls` 及容器挂载信息确认现有项目和卷。项目名不同可能创建空卷。后端只有回环发布端口 `127.0.0.1:8000`。Docker json-file 日志每份最多 10 MB、保留 3 份。修改真实环境文件后，以 `docker compose up -d --force-recreate --pull never backend` 重新注入变量。

## Nginx、证书和续期

- [ACME 站点](nginx/acme-challenge.conf)以端口 80 从 `/var/www/letsencrypt` 提供 HTTP-01 文件，其他路径返回 404。安装前检查主机已有的 `default_server`，以免重复监听配置。
- [HTTPS 站点](nginx/readverse.conf)的 `192.0.2.10` 是文档示例。安装前在主机配置副本中用团队确认的证书标识替换。历史 IP 证书路径使用 `/etc/letsencrypt/live/readverse-ip/`，以实际 Certbot lineage 校对。先配置 80，完成证书签发后启用 443。历史 IP 证书命令见 [05 报告](../docs/deployment/05_后端部署实施与验收报告.md)。
- 443 仅将 `/api/` 原样转发给 `http://127.0.0.1:8000`。入口限流为每 IP 5r/s、burst 20、超限 429。Nginx 请求体上限 30m，源码中文档上传限制是 25 MiB。连接超时 10s，代理读写超时 300s，关闭响应缓冲和 gzip。
- [续期脚本](scripts/reload-nginx.sh)应装到 Certbot deploy hooks。确认主机的可执行文件路径和 systemd timer，一次部署示例为 `sudo install -m 0755 deploy/scripts/reload-nginx.sh /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh`。修改主机配置后先 `sudo nginx -t` 再 reload。续期验证由部署维护者在授权窗口进行。

## 验证边界

应用限流的历史覆盖是每设备每分钟 20、每日 200、全局每日 1000。源码每 IP 每分钟 60、信任转发地址关闭，这两项未在历史环境输出中显式核对。设备认证开启，文本主模型与回退均为 `qwen-flash`。Embedding 和重排沿用源码基线，既有 Chroma 集合需保持模型、维度和集合名一致。OSS 与 Jina 在历史环境未接入。

导出包的 Compose 只引用预建镜像，本仓库增加 `build`。导出 HTTPS 配置明确写有 TLSv1.2 和 TLSv1.3，历史报告仍把实际 TLS 协商、主配置和当前入口开放范围列为未独立验证。另需由维护者核对生产环境变量、卷、证书实际续期及恢复流程。历史冒烟结论不覆盖新镜像重建、真实限流触发或全量 Android 联调。
