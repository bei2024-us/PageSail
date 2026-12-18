# PageSail 独立播客服务

本文命令的起始目录是解压包内的 `tools/local-tts`。App 负责编排单篇或多篇脚本、按句选择主持人、字幕计时与本机存储；此服务接受短台词、合成并上传本次音频，返回 15 分钟有效的签名 GET 地址。运行依赖 Python 3.11、oss2 2.19.1 及可访问对应地域的百炼和私有 OSS。访问码和用量存在本地 SQLite。

## 配置

复制 `service.env.example` 为 `service.env`。每行采用 KEY=value 原文，不加引号。启动进程已有的同名环境变量优先。云端部署填写以下配置。

| 配置 | 用途 |
| --- | --- |
| DASHSCOPE_API_KEY、PODCAST_TTS_MODEL | 模型访问密钥及支持所选六种音色、返回 PCM WAV 的中文模型。当前搭配为 qwen3-tts-flash。 |
| DASHSCOPE_REGION、DASHSCOPE_WORKSPACE_ID、DASHSCOPE_ENDPOINT | 默认北京公共入口。专属空间可填空间 ID 和地域；其他地域公共入口填该区域的完整 HTTPS multimodal-generation/generation URL。 |
| OSS_BUCKET_NAME、OSS_REGION、OSS_ENDPOINT、OSS_OBJECT_PREFIX | 已创建的私有桶、实际签名地域和对象前缀。Endpoint 留空按地域使用外网 HTTPS；需能从平板下载。授权 RAM 身份对该前缀 PutObject 和 GetObject，按需要设置对象生命周期。 |
| OSS_ACCESS_KEY_ID、OSS_ACCESS_KEY_SECRET、OSS_SECURITY_TOKEN | 服务端 OSS 凭据；临时凭据需填写 Token，更新后重启。 |
| TTS_ACCESS_DB、TTS_INSTANCE、TTS_PORT、TTS_PROVIDER | 持久数据库路径、平板显示的名称、环回端口和 cloud/mock。mock 仅供本机调试。 |

## Linux 服务与 HTTPS

适用 Linux/systemd、python3-venv、可安装 Python 依赖及 Nginx。发布标识每次使用新值。

```sh
sudo sh install-release.sh v1
sudoedit /etc/pagesail-tts/service.env
sudo systemctl enable --now pagesail-tts
curl -fsS http://127.0.0.1:8765/health
```

维护者提供可从平板访问的域名、DNS 和受信任证书。在 Nginx 的 http 配置中引入 `nginx.example.conf`，替换域名、证书路径，运行 `sudo nginx -t && sudo systemctl reload nginx`。将公网 443 指向代理。服务只监听环回，代理须连接带 TTS_ACCESS_DB 的独立实例；USB 旧开发入口可无授权码运行，只用于本机。若改端口，同步修改 upstream。部署后检查外网 `GET /health` 的 requires_access 为 true，未授权 `GET /access` 返回 401。代理与客户端都应避免记录 Authorization、台词及签名音频链接。运维应限制配置、数据库、备份以及访问码文件的权限。

```sh
sudo -u pagesail-tts /opt/pagesail-tts/current/.venv/bin/python /opt/pagesail-tts/current/access.py /var/lib/pagesail-tts/access.sqlite3 issue tablet-01 --days 7 --out /var/lib/pagesail-tts/tablet-01.code
# 通过团队授权渠道将文件内的访问码交给该平板的使用者
sudo -u pagesail-tts /opt/pagesail-tts/current/.venv/bin/python /opt/pagesail-tts/current/access.py /var/lib/pagesail-tts/access.sqlite3 revoke tablet-01
```

撤销命令在需要停权时执行。签发时用唯一标签和新文件名。访问码最长 90 天，库内仅存摘要。每码每分钟 20 次、滚动 24 小时 200 次，全服务滚动 24 小时 1000 次；每句单独计数，每个有效合成尝试在云调用前计数。触限返回 429。单实例部署并备份访问库以保留撤销和用量状态。停服用 `sudo systemctl stop pagesail-tts`。升级前备份配置及 SQLite（停服后复制），用新版本目录执行安装脚本，再 restart。回滚用 `sudo ln -sfn /opt/pagesail-tts/v1 /opt/pagesail-tts/current && sudo systemctl restart pagesail-tts`；配置和数据库独立于发行目录。

## Windows 独立实例或 USB 开发

```powershell
Copy-Item service.env.example service.env
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
# 编辑 service.env，访问码数据库路径与下行一致
.\.venv\Scripts\python.exe access.py access.sqlite3 issue tablet-01 --out tablet-01.code
.\.venv\Scripts\python.exe run.py --config service.env
```

按 Ctrl+C 停止。`TTS_PROVIDER=mock` 时可直接用系统 Python 运行 access.py 和 run.py，无需安装 oss2。原有 `Start-Tts.ps1 -Prompt`、`-Mock`、`-CheckOss` 入口继续可用。本机请求脚本 `Test-Tts.ps1 -Port 8765` 兼容旧服务；受保护的调试实例可在该终端用 `$env:PAGESAIL_TTS_ACCESS_CODE=(Get-Content -Raw .\tablet-01.code).Trim()` 配置测试授权，仅发送到合成接口。调试 APK 通过 `adb reverse tcp:8765 tcp:8765` 连接环回 HTTP，远程部署使用 HTTPS。

## 当前平板版本

本工具用于历史联调。当前 App 使用原业务 API，部署见[团队后端说明](../../deploy/podcast-service/README.md)。
