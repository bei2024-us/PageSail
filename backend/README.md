# ReadVerse 后端说明

ReadVerse 后端是智能阅读系统的服务层，负责内容入库、文档解析、向量化、Inline RAG 检索、Reader 文内问答、语音速记、伴读播客、思想织锦复盘和知识图谱证据查询。当前版本以 FastAPI 为 API 框架，使用 Supabase 保存文档与任务元数据，使用 ChromaDB 保存语义向量，并通过对象存储托管生成音频和解析图片等资源。

## 核心能力

- 多源内容入库：支持纯文本、网页链接、文件上传和语音速记上传。
- 文档解析与结构化：网页内容清洗，PDF/DOC/DOCX 通过 MinerU 解析为 Markdown，并保留图片、公式、表格等结构信息。
- 分段向量化：将 Markdown 内容切分为 chunk，生成 embedding，写入 ChromaDB，供 RAG 检索使用。
- Inline RAG：根据 Reader 当前段落召回相关知识片段，并可接入 rerank 提升结果相关性。
- 文内 AI 问答：基于当前段、邻近段和 RAG 命中片段构造 Prompt，流式返回回答。
- 语音速记：对录音进行 ASR 转写，并生成适合阅读与检索的摘要。
- 单篇伴读播客：为当前文章生成音频梳理版本，支持进度保存与续播。
- 思想织锦复盘：基于近期阅读内容生成周期性回顾音频，并维护归档、重试、删除与播放进度。
- Insight Tree：生成阅读主题关系图，并支持从节点回查证据文档。
- 资源与安全治理：设备沙箱、付费接口限流、上传大小限制、对象删除队列、向量同步与恢复接口。

## 技术栈

- Web 框架：FastAPI + Uvicorn
- 数据库：Supabase/PostgreSQL
- 向量库：ChromaDB
- 大模型接入：兼容 OpenAI SDK 的文本生成、Embedding、Rerank、ASR、TTS 接口
- 文档解析：Jina Reader、MinerU
- 对象存储：阿里云 OSS 兼容接口
- 其他：Pydantic Settings、httpx、python-multipart

## 目录结构

```text
backend/
├── main.py                     # FastAPI 入口，注册路由与中间件
├── app/
│   ├── api/v1/                 # 文档、RAG、问答、复盘、知识图谱接口
│   ├── core/                   # 配置、数据库、限流、安全、错误处理
│   ├── schemas/                # Pydantic 请求/响应模型
│   ├── services/               # 解析、向量化、TTS、ASR、问答等业务服务
│   └── utils/                  # Chroma 与 OSS 客户端
├── migrations/                 # Supabase 数据表与安全策略迁移
├── scripts/                    # 测试、导入、评测、演示数据脚本
├── services/                   # 可独立运行的解析/向量化/播客验证脚本
├── reports/                    # RAG 评测结果与报告
└── tests/                      # 后端单元测试与回归测试
```

## 快速启动

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
uvicorn main:app --reload --port 8000
```

启动后访问：

- 健康检查：`http://localhost:8000/health`
- Swagger 文档：`http://localhost:8000/docs`

大多数业务接口需要请求头：

```http
X-Device-UUID: test-device-uuid
```

`DEVICE_SECRET_AUTH_REQUIRED` 默认开启，因此还需要同时传入 `X-Device-Secret` 请求头；后端会将密钥与设备 UUID 绑定。已有数据库须先执行迁移 010 并完成设备身份联调。

## 环境变量

复制 `backend/.env.example` 为 `backend/.env` 后配置。常用变量如下：

| 分类 | 变量 | 说明 |
| ---- | ---- | ---- |
| 数据库 | `SUPABASE_URL`、`SUPABASE_SERVICE_KEY` | Supabase 项目地址与 service key |
| 对象存储 | `OSS_ACCESS_KEY_ID`、`OSS_ACCESS_KEY_SECRET`、`OSS_BUCKET`、`OSS_ENDPOINT` | 生成音频、图片资源上传所需配置 |
| 向量库 | `CHROMA_PERSIST_PATH`、`CHROMA_COLLECTION_NAME` | Chroma 本地持久化路径与集合名，集合名需与 embedding 维度匹配 |
| 大模型 | `AI_PROVIDER`、`LLM_PROVIDER`、`EMBEDDING_PROVIDER`、`TTS_PROVIDER`、`QWEN_API_KEY` | 文本生成、向量化、重排序、ASR、TTS 的主链路配置 |
| RAG | `RAG_RERANK_ENABLED`、`RAG_RERANK_TOP_N`、`RAG_MIN_EMBEDDING_SCORE` | 控制 Inline RAG 的重排序和最低相关度过滤 |
| 文档解析 | `JINA_API_KEY`、`MINERU_API_KEY`、`MINERU_BASE_URL` | 网页清洗与文件解析增强配置 |
| 限流 | `RATE_LIMIT_ENABLED`、`RATE_LIMIT_PER_DEVICE_PER_MIN`、`RATE_LIMIT_GLOBAL_PER_DAY`、`RATE_LIMIT_DB_PATH` | 同机多进程共享 SQLite 计数；多台服务器仍需共享存储与供应商预算保护 |
| 安全边界 | `OUTBOUND_HTTP_ALLOWED_HOSTS`、`DOCUMENT_UPLOAD_MAX_BYTES`、`VOICE_NOTE_UPLOAD_MAX_BYTES` | 外链导入与上传资源限制 |

本地开发时，至少需要配置 Supabase；如需完整体验向量化、问答、TTS/ASR 和文件解析，需要补齐对应大模型、OSS 和 MinerU 配置。

## 数据库迁移

`backend/migrations/` 中包含当前需要的 Supabase 表结构和策略：

```text
001_create_documents.sql
002_create_mind_sync_archives.sql
003_add_mind_sync_error_message.sql
004_add_mind_sync_error_code.sql
005_create_document_podcasts.sql
006_add_document_podcasts_transcript.sql
007_add_documents_parse_metadata.sql
008_add_documents_image_assets.sql
009_add_documents_quality_metadata.sql
010_device_auth_and_rls.sql
011_create_pending_object_deletions.sql
012_create_background_jobs.sql
013_add_documents_preview_columns.sql
014_one_active_document_podcast.sql
015_document_import_idempotency.sql
```

首次部署时按编号顺序执行。已有环境先备份相关表并核对 010、014、015；014/015 检测到历史重复记录会主动停止，需由维护者核实后处理，不能自动删除资料。新客户端的创建请求会发送持久幂等键，必须在服务端应用 015 后再认定“响应丢失重试不重复创建”已完成真实验收。014 限制同一文档的并行播客任务；真正的多进程、长文索引、删除竞争和对象存储清理仍需在隔离环境联调。推送源码不会自动执行数据库迁移。

## 主要接口

| 模块 | 方法与路径 | 说明 |
| ---- | ---------- | ---- |
| 系统 | `GET /health`、`GET /api/health` | 服务和数据库健康检查 |
| 文档 | `POST /api/v1/documents/` | 创建文本/Markdown 文档并触发向量化 |
| 文档 | `POST /api/v1/documents/import-link` | 导入网页链接，清洗正文并入库 |
| 文档 | `POST /api/v1/documents/upload` | 上传 PDF/DOC/DOCX，异步解析并向量化 |
| 文档 | `POST /api/v1/documents/voice-notes/upload` | 上传语音速记，ASR 转写并生成摘要 |
| 文档 | `GET /api/v1/documents/`、`GET /api/v1/documents/{doc_id}` | 文档列表与详情 |
| 文档 | `PATCH /api/v1/documents/{doc_id}/title` | 修改标题并刷新向量标题上下文 |
| 文档 | `DELETE /api/v1/documents/{doc_id}` | 删除文档、向量和相关云端资源 |
| 单篇播客 | `GET /api/v1/documents/{doc_id}/podcast/latest` | 获取单篇伴读播客 |
| 单篇播客 | `POST /api/v1/documents/{doc_id}/podcast/generate` | 生成当前文章伴读音频 |
| 学习记忆 | `GET /api/v1/memories`、`POST /api/v1/memories` | 按设备筛选、创建或按非空 `client_local_id` 整条更新 |
| 学习记忆 | `PATCH /api/v1/memories/{memory_id}`、`DELETE /api/v1/memories/{memory_id}` | 局部编辑、撤权或删除；`clear_source_doc_id=true` 解除文档关联 |
| 记忆关联 | `GET /api/v1/memories/links`、`POST /api/v1/memories/links`、`DELETE /api/v1/memories/links/{link_id}` | 查询、按两端与关系类型更新或创建、删除有向关联 |
| RAG | `POST /api/v1/rag/inline` | 根据当前阅读段落召回相关片段 |
| 向量同步 | `GET /api/v1/rag/vector-sync/status` | 查询云端向量版本与数量 |
| 向量同步 | `POST /api/v1/rag/vector-sync/pull-delta` | 分页拉取本地向量缓存所需 chunk |
| Reader QA | `POST /api/v1/reader/qa/stream` | 基于当前段与 RAG 片段流式问答 |
| 思想织锦 | `POST /api/v1/mind-sync/trigger` | 手动触发阶段性复盘生成 |
| 思想织锦 | `POST /api/v1/mind-sync/auto-trigger-if-needed` | 按条件自动触发周期复盘 |
| 思想织锦 | `GET /api/v1/mind-sync/archives` | 获取复盘归档列表 |
| Insight Tree | `POST /api/v1/insight-tree/generate` | 生成知识主题图 |
| Insight Tree | `POST /api/v1/insight-tree/evidence` | 查询节点相关证据文档 |

完整请求体可在 Swagger 中查看。

V1.2 P1-9 依赖迁移 019。只有 `status=confirmed` 且 `allow_rag_index=true` 的记忆进入索引。无关联文档时，向量使用 `memory:<记忆 UUID>` 作为 `doc_id`。Inline 命中和增量同步片段新增可空的 `source_origin`，旧向量无需迁移。

遇到 409 请重新读取记忆；索引失败返回 503 时记忆已保存，索引授权已关闭。删除向量失败时，`pending_object_deletions` 记录补偿任务，重试前检查是否重新授权。补偿完成前旧向量可能仍能被召回。

离线验证：在 `backend/` 执行 `SUPABASE_URL=https://offline.invalid SUPABASE_SERVICE_KEY=offline .venv/bin/pytest -q tests/test_learning_memories_and_rag_feedback.py tests/test_tenant_isolation_guard.py`。实际 Supabase 迁移状态、并发写入及持久化 Chroma 删除重试需在隔离环境联调。

## 常用开发脚本

### 检查 OSS 与 Chroma

```bash
cd backend
python scripts/test_oss.py
python scripts/test_chroma.py
```

### 批量导入 RAG 测试文档

```bash
cd backend
python scripts/import_rag_test_docs.py --device-uuid test-device-uuid
```

macOS/Linux 也可以使用：

```bash
DEVICE_UUID=test-device-uuid bash ./scripts/import_rag_test_docs.sh
```

### 单独验证网页解析、向量化和 TTS

```bash
cd backend
python services/parser.py "https://example.com/article"
python services/vectorize.py ./tmp_article.md --device-uuid test-device-uuid --doc-id demo-doc
python services/tts_podcast.py --device-uuid test-device-uuid
```

### 验证 MinerU 文件解析与图片上传

```bash
cd backend
python services/mineru_parser.py ./samples/demo.pdf
python services/mineru_image_inspect.py ./samples/demo.pdf
python services/mineru_image_upload.py ./samples/demo.pdf
```

### RAG 质量评测

```bash
cd backend
python scripts/seed_rag_eval_docs.py --device-uuid test-device-uuid
python scripts/eval_rag.py --device-uuid test-device-uuid
```

## 本地联调建议

1. 后端先启动在 `http://localhost:8000`。
2. 前端通过 Vite 代理访问 `/api`，默认代理到后端 `8000` 端口。
3. 使用固定 `X-Device-UUID` 或前端 `.env` 中的 `VITE_DEVICE_UUID`，便于导入脚本、Reader 和 RAG 查询落在同一设备沙箱。
4. 导入文档后确认：文档状态为 ready，Chroma 中存在对应 chunk，Reader 才能稳定触发 Inline RAG。

## 排障提示

- `db_connected=false`：检查 Supabase URL、service key 和本地网络。
- 向量维度不匹配：更换新的 `CHROMA_COLLECTION_NAME`，确保集合名与 embedding 维度一致。
- TTS 请求失败或文本被截断：检查 `QWEN_TTS_MAX_INPUT_LENGTH`，当前服务会对长文本分段合成并拼接。
- 文件上传长期 pending：检查 MinerU 配置、后台任务日志和 Supabase `background_jobs` 表。
- Inline RAG 命中弱：确认文档已完成向量化，检查 `RAG_RERANK_ENABLED`、最低分阈值和导入语料质量。
- 频繁 429：调整限流参数，或在演示环境降低请求频率。
