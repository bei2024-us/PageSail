# 部署团队业务后端的播客功能

单篇伴读和思想织锦由现有 FastAPI 业务后端接收、鉴权、限流并执行后台生成任务。从本仓库构建后端，使用根目录的 backend、docker-compose.yml 和 .env.example。平板使用原业务 API 地址和设备身份。

## 配置与部署

1. 使用团队已有的 Supabase 项目、设备认证配置和 HTTPS 业务域名，备份数据库及原后端镜像。全新数据库按 backend/migrations 编号执行 001–016。已部署 001–015 的环境执行 016_mind_sync_transcript.sql。它为思想织锦归档增加默认空数组的 transcript 列。单篇复用 006 的 transcript 列。已有音频、字幕和进度可继续读取。
2. 保留团队实际根目录 .env，在其中按 .env.example 增补播客字段。仅首次部署从模板复制。QWEN_API_KEY 为百炼 Key；TTS_PROVIDER=qwen，QWEN_TTS_MODEL=qwen3-tts-flash，QWEN_TTS_ENDPOINT 填模型所在地域的完整 HTTPS 生成地址（模板是北京）。同一后端其他 AI 功能也使用 QWEN_API_KEY，部署者需确认该 Key 的业务授权。OSS_BUCKET、OSS_ENDPOINT、OSS_REGION 填私有桶名、可从后端访问的外网 HTTPS Endpoint 和对应签名地域；OSS_ACCESS_KEY_ID、OSS_ACCESS_KEY_SECRET 及可选 OSS_SECURITY_TOKEN 只在服务器设置。授予 podcasts/ 下的 PutObject、GetObject 权限，若支持归档删除还需 DeleteObject。启用出站白名单时须允许桶域名；保留其他功能原有白名单。
3. 在项目根目录使用原 Compose 项目名、已有数据卷和同一套反向代理部署。

```sh
docker compose config --quiet
docker compose build backend
docker compose up -d backend
curl -fsS http://127.0.0.1:8000/api/health
```

健康响应应含 db_connected=true 和 podcast_protocol="measured-v1"。由团队原 HTTPS 入口转发 /api/。升级前保留原镜像标签；回滚时恢复旧镜像与环境配置并重启 backend，可保留新增字幕列。使用旧后端时新版平板会在新合成前提示版本不足。

## 百炼与 OSS 填写示例（北京地域）

在 Compose 所在目录的实际 `.env` 中配置以下字段。用部署者自己的值替换尖括号内容。

```dotenv
TTS_PROVIDER=qwen
QWEN_API_KEY=<百炼北京地域的 API Key>
QWEN_TTS_MODEL=qwen3-tts-flash
QWEN_TTS_ENDPOINT=https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation
QWEN_TTS_VOICE_A=Cherry
QWEN_TTS_VOICE_B=Neil
OSS_BUCKET=<私有 Bucket 名称>
OSS_ENDPOINT=https://oss-cn-beijing.aliyuncs.com
OSS_REGION=cn-beijing
OSS_ACCESS_KEY_ID=<RAM 身份的 AccessKey ID>
OSS_ACCESS_KEY_SECRET=<对应的 AccessKey Secret>
OSS_SECURITY_TOKEN=
```

百炼控制台中选择与 API Key 对应的地域，确认该账号可调用模板中的语音合成模型。主持人 A 默认 Cherry，B 默认 Neil，平板选定的主持人随请求传入。换模型前，先验证它支持当前请求格式、两种音色和可供后端拼接的 WAV 输出。

在 OSS 控制台打开目标 Bucket，按其实际地域复制外网 Endpoint。`OSS_BUCKET` 单填桶名，`OSS_ENDPOINT` 填地域服务地址，`OSS_REGION` 填地域标识。北京示例仅适用于北京桶。保持 Bucket 私有，RAM 权限限定在该桶的 `podcasts/*` 对象。使用长期 RAM AccessKey 时留空 token；使用 STS 临时凭据时三项须来自同一次签发，并在过期前一起更新。真实凭据仅保存在服务器环境中。

修改环境后运行 `docker compose up -d --force-recreate backend` 使新值生效。健康接口用于确认业务后端版本和数据库连接。获得云调用授权后，用新测试文档生成一条播客，确认桶中出现新音频，平板能播放两位主持人的声音并跟随字幕。合成失败先核对百炼地域、Key 和模型权限；上传或读取返回 403 时核对 RAM 对象权限、桶地域及临时凭据有效期。

## 接口与兼容

- 现有单篇 generate/latest 和思想织锦 trigger/auto-trigger-if-needed/archives/retry/progress 接口沿用 X-Device-UUID、X-Device-Secret。新请求附加 host_a、host_b；未提供这两个字段的旧调用保留原 tts_voice 行为。新版不会用全局音色覆盖选定的两位主持人。
- 沿用原台词和原文锚点。按台词实测 WAV 帧数，拼接的整期文件上传至私有桶 podcasts/<device_uuid>/。归档和后台任务保存稳定对象位置。读取私有播客时按设备路径校验，并签发 15 分钟有效的 GET；音频代理每次读取会重新签名。已完成的本机缓存可离线重播。
- 旧归档缺少逐句时间时保留原播放器兼容逻辑。旧平板工具生成的本地记录在升级后可读取；真机验收应选择从未生成的测试文档以排除缓存。旧服务地址和访问码不参与路由。独立调试工具仍位于 tools/local-tts，仅供隔离实验。

## 平板验收

安装同签名、指向团队业务域名的 APK。在「偏好设置 → 朗读与播客」选两种不同主持人，进入已同步文档点耳机生成；播放后双击第二句，核对跳转段落。在「思想织锦」用空状态或列表末尾入口生成，再打开本期播放。断开业务后端，重开应用，验证两种已播放的音频都能重播。生产部署、真实云调用与数据库迁移由有权限的团队成员执行。
