# Windows 本机临时 TTS

本工具用于历史调试。新版平板部署见[团队业务后端说明](../../deploy/podcast-service/README.md)。

需要 Windows PowerShell 5.1 或 PowerShell 7、PATH 中的 Python 3.11。两个终端均先进入本文件所在的 `tools/local-tts` 目录。服务默认监听 `127.0.0.1:8765`，前台运行，按 **Ctrl+C** 停服。更换端口时两个命令传入相同的 `-Port`。

**终端一**，启动北京测试云资源联调：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\Start-Tts.ps1 -Prompt
```

脚本优先读取环境变量 `DASHSCOPE_API_KEY`、`OSS_BUCKET_NAME`、`OSS_ACCESS_KEY_ID`、`OSS_ACCESS_KEY_SECRET`。缺项在终端提示，密钥隐藏输入。Bucket 填北京私有测试桶名称。使用 STS 临时凭据时同时通过环境提供 `OSS_SECURITY_TOKEN`。使用业务空间专属百炼入口时设置可选的 `DASHSCOPE_WORKSPACE_ID`；默认使用项目已有的北京 DashScope 入口。首次云端启动会在 `%LOCALAPPDATA%\PageSail\local-tts\venv` 安装 `oss2==2.19.1`。

**终端二**，发起一次合成并下载校验：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\Test-Tts.ps1 -Text '窗边的薄荷长出了新叶。'
```

看到 `Mode=cloud`、`Status=OK`、WAV 字节数和 UTC 到期时间即完成本次联调。每个有效请求合成一次，上传至私有桶的 `podcast-test/` 前缀。签名有效期 900 秒，使用 STS 时还受凭据自身有效期限制。链接到期后对象仍保留，可从测试桶按此前缀清理。

**离线验收**：终端一把 `-Prompt` 换成 `-Mock`，终端二使用同一条测试命令。模式显示 `mock`，下载 4,044 字节的静音 WAV。该模式仅依赖 Python 标准库。运行 `python -B -m unittest -v test_service` 可复核 HTTP 入参、上游请求、失败和链接过期。

程序调用 `POST /tts`，请求头为 `Content-Type: application/json`，UTF-8 请求体为 `{"text":"早上好。"}`（1–600 字符）。成功 JSON 中的 `playback_url` 可直接 GET 播放，`expires_at` 是 UTC 到期时间，`expires_in_seconds` 是签名时长。空台词返回 400，错误媒体类型返回 415，云端故障返回 502 和已脱敏的阶段错误码。`GET /health` 返回当前模式。测试脚本只显示验收摘要。

百炼参数依据 [Qwen-TTS HTTP API](https://help.aliyun.com/zh/model-studio/qwen-tts-api)。
遇到上传 403 时，可在同一目录运行 `powershell -NoProfile -ExecutionPolicy Bypass -File .\Start-Tts.ps1 -CheckOss -Prompt`。该命令只需 OSS 凭据，上传一个 4,044 字节的测试 WAV 并通过签名 GET 校验，不调用百炼。若团队授权限于特定对象目录，在诊断和启动服务的终端均设置 `$env:OSS_OBJECT_PREFIX` 为已授权的目录。
