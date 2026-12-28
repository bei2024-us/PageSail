# PageSail 2026-12 全栈审计整改签核报告

> **审计基线**：`origin/main @ 2a439f7`（合入 PR #51 UI 迁移与 PR #52 多主题 WebP 素材后）  
> **整改分支**：6 个堆叠独立可回滚 PR（`fix/p0-podcast-kg-truthfulness` → `chore/android-sync-and-webview120-verify`）  
> **迁移配套**：[p1_migrations_and_rollback.md](../design/p1_migrations_and_rollback.md)（Migration `022_integrity_and_worker_guards.sql`）

## 一、整改批次与合入记录

| 批次 | 分支 / Commit | PR | 核心范围 | 覆盖编号 |
| --- | --- | :---: | --- | --- |
| **PR 1** | `fix/p0-podcast-kg-truthfulness` (`41b2c7f`) | [#53](https://github.com/bei2024-us/PageSail/pull/53) | 单篇播客取消 12 段截断并去重锚点、MindSync 移除硬编码跨文档连接断言并过滤失败归档冷却、图谱严格词边界/去重计分/零命中拒绝/居中摘录 | `POD-01`, `POD-02`, `POD-03`(部分), `KG-01` |
| **PR 2** | `fix/frontend-offline-integrity-and-isolation` (`a1f1b1c`) | [#54](https://github.com/bei2024-us/PageSail/pull/54) | 上传队列本地存储错误防误删、IDB `onabort` 与关库、音频缓存与上传摘要按设备隔离、向量落盘冻结 UUID 与持久化返回校验、全量/定向同步代次协调、文档缓存 revision 与删文墓碑、术语 `localRevision`、QuickLookup 解锁、SSE `done` 早停与新草稿保留 | `FE-01`, `FE-03`–`FE-09`, `FE-17`, `FE-21` |
| **PR 3** | `fix/build-webview120-mobile-ui` (`64ce0b6`) | [#55](https://github.com/bei2024-us/PageSail/pull/55) | 修复 `@xyflow/` 泄漏至 `vendor-react`、首页 `LazyMathText` 按需加载、`LocalPdfViewer` 懒加载、补齐 `pdfjs/wasm` 与 `destroyOnce()`、挂载前 `localStorage` 异常降级、替换裸 `crypto.randomUUID()`、恢复移动端阅读器目录入口、修复嵌套 `<main>`/双 `<h1>`/反引号/`D-Q8`、移动顶栏右按钮 ≥44px、Hero 卡片 `aspect-[16/10]` 占位 | `BLD-01`–`BLD-04`, `BLD-06`, `BLD-08`, `FE-26`, `UI-01`, `UX-01` |
| **PR 4** | `feat/migration-022-and-contract-integrity` (`5f6107f`) | [#56](https://github.com/bei2024-us/PageSail/pull/56) | 新增幂等迁移 `022_integrity_and_worker_guards.sql`（前置重复检查、`arxiv_html` 唯一索引、活跃任务部分唯一索引、`active_vector_generation` 列、`claim_background_jobs` RPC）、语音上传可选 `document_purpose`、重复入队 `23505` 恢复 | `CON-01`, `CON-03`, `CON-05`, `BE-01`/`BE-02`(DDL) |
| **PR 5** | `fix/backend-concurrency-auth-and-cost-guards` (`3d51165`) | [#57](https://github.com/bei2024-us/PageSail/pull/57) | 标题/正文 chunk 预算解耦与单篇上限、跨进程 `active_vector_generation` fencing（`try/except TypeError` 传递 `client`，零 `inspect` 导入）、`claim_background_jobs` RPC + 优雅降级、墓碑 `deleting` 统一读过滤、漏网付费/Embedding 路由补限流、`ALLOW_FAKE_IP_DNS` 显式开关、上传临时文件 `to_thread`、SQLite WAL、上游诊断与任务报错脱敏 | `BE-01`, `BE-02`, `BE-04`, `BE-05`(开关), `BE-06`–`BE-08`, `BE-10`, `BE-15` |
| **PR 6** | `chore/android-sync-and-webview120-verify` (`07c9762` + 本次收口提交) | 本分支（当前 PR） | 新增 `verify-android-sync.mjs` 与单测并在 `build-android-apk.mjs` 打包前强制校验入口 JS、40 张 WebP、`pdfjs/wasm` 与 0 `.map`；补齐移动顶栏品牌按钮 `min-h-[44px]`、`.env.example` 开关说明与本签核报告 | `BLD-05`, 移动端 44px 热区收口, 文档同步 |

## 二、首页构建产物与 Android 同步前后对比

| 指标 | 基线 (`main @ 2a439f7`) | 整改后 | 变化 |
| --- | --- | --- | --- |
| `dist/index.html` 静态 JS | 9 个 / 1.48 MiB（gzip ~469.5 KiB） | **5 个 / 699,943 B（gzip 219,775 B）** | **-4 JS，体积降约 54%** |
| `dist/index.html` 静态 CSS | 3 个 / 472.4 KiB（gzip ~148.4 KiB） | **1 个 / 438,612 B（gzip 144,547 B）** | **-2 CSS** |
| 首页泄漏懒块 | `vendor-flow`, `vendor-katex`, `vendor-markdown-core` | **0**（含 `vendor-pdfjs` 均已隔离） | 静态与 Playwright 双重验证 |
| `dist/pdfjs/wasm/` | 缺失 | **4 个 `.wasm`**（`jbig2`, `openjpeg`, `qcms_bg`, `quickjs-eval`） | 已同步并纳入打包门禁 |
| Android `assets/public/` | 陈旧（旧入口 + 15 张 WebP） | 与 `dist/` 一致（**40 张 WebP + 4 WASM + 0 `.map`**） | `verify-android-sync.mjs` 校验通过 |

## 三、验证证据汇总

### 1. 离线自动化基线（执行日期：2026-12-28）
- 后端全量离线 `pytest -q`：`834 passed, 1 warning, 79 subtests passed`（较基线 `820` 新增 `14` 条）。
- 后端 RAG 黄金集干跑：`30/30` 通过（`docs_verified=8`, `total_corpus_bytes=86794`）。
- 前端 `npm run lint`（`tsc --noEmit`）：`0 errors`。
- 前端全量单测：`572 passed, 0 failed`（较基线 `564` 新增 `8` 条）。
- 前端构建 + sourcemap 门禁 + `cap:sync` + `verify-android-sync.mjs`：通过（`0 .map`、`artworks=40`、`wasm=4`）。
- 端侧混合检索排序基准 `test:rag:local-hybrid-runtime`：`pass`（1200 块 / 384d / 60 次：`avg 3.501 ms, p95 4.286 ms, max 6.925 ms`；仅排序算术耗时，不含 q8 模型加载与编码）。

### 2. 真实 Supabase `022` 与实时 FastAPI 专项验收（2026-12-28）
- 使用独立随机测试设备（尾号 `f8a7ff01`）与 `/tmp` 隔离 Chroma/SQLite（零付费 LLM/Embedding/MinerU/OSS 调用），**20/20 检查全部通过**：
  - `active_vector_generation` 列可读写；重复活跃 `arxiv_html` 触发 `23505`，首条置 `deleting` 后可重新插入（`CON-03`）。
  - 重复活跃 `background_jobs` 触发 `23505`，冲突恢复返回已有活跃 `job_id`（`CON-05`）。
  - 双线程并发调用 `claim_next_pending_jobs(..., max_concurrent_per_device=1, limit=5)` 真实命中 `public.claim_background_jobs` RPC（未回退），严格仅认领 **1 条**（`BE-02`）。
  - 多写者 `active_vector_generation` fencing 验证 DB 代次与临时 Chroma 存活分块一致；`deleting` 文档被拒认领（`BE-01`）。
  - 实时 FastAPI 冒烟：`/health` 200、`/ready` 200（`db_connected: true`）、语音上传 OpenAPI 含 `document_purpose`（`CON-01`）、`deleting` 文档原件签名 `404` 且被 `vector-sync/pull-delta` 排除（`BE-04`）、SQLite `journal_mode=wal`（`BE-15`）。
  - 清理核对：`documents`（`18 → 18`）、`background_jobs`（`7 → 7`）、`device_auth`（`13 → 13`），零残留。

### 3. 双视口 Playwright 生产包检查（`vite preview` @ `127.0.0.1:4173`）
- Desktop (`1440×900`)：首页加载 0 个禁用懒块、1 个 `<h1>`、1 个 `<main>`；Settings 1 个 `<main>` 且无 `D-Q8`；Resources 与 AudioResourceManagement 各 1 个 `<main>` 且无字面反引号；`pageErrors=[]`。
- Mobile (`390×844`)：1 个 `<h1>`、`pageErrors=[]`、顶栏全部 5 个按钮（含左侧品牌按钮 `min-h-[44px]`）均为 `>=44px` 触控热区。

## 四、未覆盖边界与后续演进

- **Android WebView 120 真机 APK 冒烟**：本机未连接真机/模拟器，后续需在真机或 AVD 上执行冷启动、离线 JPEG2000/JBIG2/ICC PDF 渲染、存储异常降级及跨设备离线队列/音频隔离验收。
- **不在本次范围的后续阶段**：
  - Phase B-2（`FE-02` 上传队列全量迁入 IDB 事务、`CON-02/04` 幂等指纹与孤儿外键、`BE-09` 存量未绑定设备迁移、`RT-02` `/mind-sync/latest` 消除空库 404、`DEAD-01` 死代码清理、慢网移动 CLS 专项录屏）。
  - Phase C（播客可编排大纲 + 分段持久化合成、知识图谱持久化实体表与 Ego-Graph 演进）及巨型模块拆分（`Reader.tsx` / `Home.tsx` / `document_parse_service.py`）。
