# 2026-12 伴读播客与思想织锦 V2 收口签核报告

> 基线：`main @ 10f57ed`（Phase C Wave 3 收口）→ 本专项共 5 个 PR（`#72` / `#73` / `#74` / `#75` / 本收口文档 PR）。  
> 数据库迁移：`backend/migrations/026_podcast_v2_digests_and_presets.sql`（已在真库 Supabase 执行并通过零残留验证）。  
> 安全边界：报告内不含任何真实密钥、令牌或带签名查询参数的 URL；所有真库/真模型联调均使用隔离随机 `device_uuid` 并在结束后清理至零残留。

## 1. PR 与提交清单

| 阶段 | PR | 合并提交 | 目标 | 状态 |
| --- | --- | --- | --- | --- |
| PR-1 | [#72](https://github.com/bei2024-us/PageSail/pull/72) | `0faa216` | Migration `026`、`document_digests` 懒摘要缓存、`podcast_llm_adapter`（Fail-Loud）、`mind_sync_context_service`、`scoped_db` `TENANT_TABLES` 同步 | 3/3 CI 全绿，已合入 |
| PR-2 | [#73](https://github.com/bei2024-us/PageSail/pull/73) | `3a0d563` | 多 AI `Writer → Critic → Reviser`（最多 1 轮修订）规划器、单/双主持模式、统一 V2 `/api/v1/podcasts/episodes*` API、旧生成路由退场返回 `410 Gone` | 3/3 CI 全绿，已合入 |
| PR-3 | [#74](https://github.com/bei2024-us/PageSail/pull/74) | `acccb08` | 设置页 3 套自定义播客预设中心（出厂默认单人领读）、`PodcastQuickGenerateModal` 一键生成弹窗、前端全面切换至 V2 `podcast_episodes` 并删除 16 个旧死规则文件 | 3/3 CI 全绿，已合入 |
| PR-3.5 | [#75](https://github.com/bei2024-us/PageSail/pull/75) | `11e217c` | 修复真实 AI 联调暴露的 `prompt_safety.py` 中文技术文本误报（`llm_unsafe_text`），补充无敏感内容拒绝日志与异常模块日志、17 条攻防回归单测 | 3/3 CI 全绿，已合入 |
| PR-4 | 本 PR | 待合入 | 汇总真实 AI 端到端联调、真机模拟器冒烟与收口签核报告并登记至 `docs/README.md` | 待 CI/合入 |

## 2. 已锁定的 5 项产品与架构决策（源码事实）

1. **Fail-Loud 模型路由（彻底取消死规则回退）**：`app/services/podcast_llm_adapter.py` 复用 `resolve_generative_llm_access`，优先使用用户 BYOK，缺失且平台额度允许时回退至平台 Qwen；若均不可用则返回结构化错误（自动触发接口静默跳过 `reason="llm_unavailable"`），不再回退至固定模板脚本。
2. **3 套自定义预设配置中心 + 出厂默认单人领读**：前端 `frontend/src/lib/podcastPresets.ts` 与 `Settings.tsx` 管理 `preset-1` / `preset-2` / `preset-3` 与默认槽位。出厂默认 `preset-1` 为 `host_mode="solo"`、单一音色 `Cherry`、`target_length="medium"`、`mode="overview"`；另预置 `preset-2`（双人精讲，`dual`）与 `preset-3`（观点辩论，`dual`），支持在生成弹窗中一键切换。
3. **一键生成交互 + 多 AI 编辑闭环**：移除终端用户手动逐段编辑脚本抽屉，改为 `PodcastQuickGenerateModal` 一键触发；后端 `podcast_planner_service.py` 执行有界 `Writer → Critic → Reviser`（最多 1 轮修订），本地重建全部 `EvidenceRef`（绝不信任模型提供的文档/段落 ID），记录 `review_meta` 与 `script_engine`（`llm_byok_reviewed` / `llm_platform_reviewed`）。
4. **思想织锦 Map-Reduce 懒摘要缓存 + 个人上下文**：`document_digest_service.py` 先用零成本规则预压缩（`study_guide_service` + `paragraph_anchors`，上限 `3,500` 字符），再按 `(device_uuid, doc_id, content_hash, digest_version)` 永久缓存结构化摘要至 `public.document_digests`；`mind_sync_context_service.py` 采用“串行 DB 读写 + 有界并发纯 LLM HTTP 调用”，聚合摘要缓存、跨文档知识图谱关系（`knowledge_nodes`/`knowledge_edges`/`knowledge_mentions`）与已确认学习记忆（`learning_memories`）。
5. **硬切换至 `podcast_episodes` 与旧接口安全退场**：前端仅读写 `/api/v1/podcasts/episodes*`；旧生成路由返回 HTTP `410 Gone`（`legacy_podcast_retired`）：
   - `POST /api/v1/documents/{doc_id}/podcast/generate`
   - `POST /api/v1/mind-sync/trigger`
   - `POST /api/v1/mind-sync/auto-trigger-if-needed`
   旧数据库表（`document_podcasts`、`mind_sync_archives`）保留不删以保护历史数据安全。

## 3. 核心变更摘要（源码事实）

- **数据库 Migration `026`**：新增 `public.document_digests` 表（`(device_uuid, doc_id, content_hash, digest_version)` 唯一约束、`documents(device_uuid, id)` 复合外键级联删除、`initPlan` RLS）；在 `public.podcast_episodes` 增补 `host_mode`、`preset_id`、`preset_name`、`review_meta` 并扩展 `script_engine`/`status` CHECK 约束。
- **前端清理与瘦身（PR `#74`）**：共 `35 files changed, 1934 insertions(+), 2867 deletions(-)`（净减 `933` 行），删除 16 个旧死规则文件：`api/documentPodcast.ts`、`api/mindSync.ts`、`components/PodcastStudioDrawer.tsx`、`hooks/usePodcastStudio.{ts,test.ts}`、`lib/documentPodcastScript.{ts,test.ts}`、`lib/mindSyncPolling.{ts,test.ts}`、`lib/mindSyncScript.{ts,test.ts}`、`lib/podcastBackend.ts`、`offline/desktopMindSync.ts`、`offline/localPodcast.ts`、`types/documentPodcast.ts`、`types/mindSync.ts`。
- **真实联调发现并修复的问题（PR `#75`）**：首轮小样本真实 AI 联调中，Case 2B 触发 HTTP `502 llm_unsafe_text`，排查为 `prompt_safety.py` 的中文提示注入正则过宽（如裸 `token`、泛化的“忽略…前面/提示”和“扮演…角色”），误伤正常技术文章讨论。PR `#75` 收紧中英文注入正则、增加无内容泄露的 `field`/`len` 拒绝日志与异常模块名日志，并新增 17 条攻防对照单测。

## 4. 实际执行的验证记录

### 4.1 离线自动化测试与构建

| 检查项 | 执行命令 / 环境 | 结果 |
| --- | --- | --- |
| 后端全量离线 `pytest`（PR `#75` 修复后） | `SUPABASE_URL=https://offline.invalid SUPABASE_SERVICE_KEY=dummy-service-key backend/.venv/bin/python -m pytest -q backend/tests` | **`911 passed, 1 warning, 84 subtests passed in 188.59s`**（PR `#72–#73` 阶段为 `894 passed`，PR `#75` 新增 17 条回归测试） |
| 后端定向安全与播客测试（PR `#75`） | `test_prompt_injection_defense.py` 等 5 个测试文件 | **`90 passed, 1 warning, 3 subtests passed in 1.05s`** |
| 前端类型检查（PR `#74`） | `cd frontend && npm run lint`（`tsc --noEmit`） | **0 错误** |
| 前端全量 CI 单元测试（PR `#74`） | `TSX_DISABLE_CACHE=1 NODE_DISABLE_COMPILE_CACHE=1 node --import tsx --test ...` | **`593/593 passed, 0 failed`** |
| 前端生产构建（PR `#74`） | `cd frontend && npm run build` | **`built in 3.94s`**（`PodcastQuickGenerateModal` `4.00 kB` gzip 对比旧 `PodcastStudioDrawer` `7.56 kB` gzip；`Reader` `58.83 kB` gzip） |
| Android Web 资源同步校验（PR-4 复核） | `node frontend/scripts/verify-android-sync.mjs` | **`[Android Sync OK] entry=assets/index-BM-YhMlZ.js artworks=40 wasm=4 (jbig2.wasm, openjpeg.wasm, qcms_bg.wasm, quickjs-eval.wasm) maps=0`** |
| 弱网冷缓存 CLS 审计（PR `#74`） | Slow 4G、禁用缓存、`mobile-390`（CPU `4×`）与 `desktop-1440` | 双视口均为 **`loadCls=0, flowCls=0, interactiveShifts=0, httpErrors=[], pageErrors=[], undersizedButtons=[]`** |

### 4.2 真库 Migration `026` 零残留验证（零付费 API）

通过隔离脚本验证（PR-1 合入前执行，随机 `device_uuid` 并在 `finally` 清理）：**`9/9` 通过、`zero_residue_match: true`、`cleanup_errors: []`**，涵盖 `document_digests` 唯一约束 `23505`、跨设备复合外键拦截 `23503`、删文档级联删摘要、`podcast_episodes` 新列与 `host_mode`/`script_engine`/`status` 非法值 `23514` 拦截；验证前后表行数完全一致（`document_digests: 0`、`podcast_episodes: 0`、`documents: 18`）。

### 4.3 小样本真实 AI 端到端联调（`main @ 11e217c`，零残留）

使用本机运行时 `.env`（`qwen-flash` + `qwen3-tts-flash` + 真库 Supabase + 阿里云 OSS，`BYOK_PLATFORM_FREE_DAILY_QUOTA=-1`，不落库/不打印密钥，通过 `TestClient` + 已绑定 `device_auth` 的隔离随机 `device_uuid`）执行：

- **首轮联调（修复 `#75` 前）**：暴露 2 个现象——Case 2B 命中 `prompt_safety.py` 误报返回 `502 llm_unsafe_text`；后台流水线日志记录过 1 次 `ConnectTimeout`（原因未复现，推断为瞬时网络抖动）。结束后独立复查 11 张表均无残留。
- **修复后正式联调（`tag=1ab83bed`，总耗时 `5m11s`，exit `0`）**：
  - **Case 1 · 伴读播客出厂默认「单人领读」（`preset-1`）**：HTTP `202`（`sync=true`），耗时 `105.73s`，`status="ready"`，`host_mode="solo"`，`script_engine="llm_platform_reviewed"`，`review_meta={reviewed: true, revised: true, critic_score: 6, issue_count: 5}`；共 `6` 段，全部 `speaker="主持人A"` & `voice="Cherry"` & `status="ready"` & 实测 `start_ms/end_ms`，含 `doc_1` 段落 `evidence_refs`，总时长 **`230s`**，口语自然无旧模板句式。
  - **Case 2A · 思想织锦 V2 冷启动（2 篇短文档 + 1 条 KG 边 + 1 条已确认记忆，`dual`）**：HTTP `202`（`sync=true`），耗时 `132.77s`，`status="ready"`，`script_engine="llm_platform_reviewed"`，`review_meta={reviewed: true, revised: true, critic_score: 6, issue_count: 8}`；共 `8` 段，含 `主持人A` 与 `主持人B`，总时长 **`250s`**；`document_digests` 落库 **`2`** 条（`digest_llm_calls=2, cache_hits=0, cache_misses=2, kg_count=1, mem_count=1`）。
  - **Case 2B · 思想织锦 V2 热缓存（同 2 篇文档，`POST /episodes/plan` 仅规划不耗 TTS）**：HTTP `201`，耗时 `38.73s`，`script_engine="llm_platform_reviewed"`，`review_meta={reviewed: true, revised: true, critic_score: 6, issue_count: 5}`；**`digest_llm_calls=0, cache_hits=2, cache_misses=0`**，`document_digests` 维持 `2` 条（100% 命中缓存，零重复摘要调用）。
  - **Case 3 · 旧生成路由退场校验**：3 条旧路由全部返回 HTTP **`410`** + `legacy_podcast_retired`。
  - **清理与零残留核对**：发现并删除 OSS 对象 **`16/16`**，11 张 Supabase 表前后行数精确一致（`documents: 18`, `device_auth: 13`, 其余 9 张表均为 `0`），**`zero_residue_match: true`**，**`cleanup_errors: []`**。
- **质量观察（非阻塞）**：在 Case 2A 抽查首段台词中，小模型 `qwen-flash` 偶发第一人称引入语（如“上周我写一篇关于‘注意力经济’的文章”），后续若升级写作提示词或使用更强模型可进一步收敛第一人称虚构开场。

### 4.4 `Pixel_9` AVD Debug APK 冷启动冒烟

- `cd frontend/android && ./gradlew assembleDebug --no-daemon`：**`BUILD SUCCESSFUL in 5s`**（APK 体积 `37M`）。
- 无头启动 `Pixel_9` AVD 安装并冷启动 `com.readverse.app/.MainActivity`：
  - `Status: ok`、`LaunchState: COLD`、`TotalTime: 667 ms`、`WaitTime: 702 ms`（安装后首次冷启动 `TotalTime: 895 ms`）
  - `topResumedActivity=ActivityRecord{8c0757b u0 com.readverse.app/.MainActivity t50}`
  - 严格引用 `'*:E'` 过滤 `AndroidRuntime|FATAL`：**`NO_FATAL_ERRORS`**（仅见模拟器 WebView 常规 `first_image_paint` 提示）。
  - 结束后已执行 `adb emu kill`，`adb devices` 为空。

## 5. 回滚说明与未覆盖范围

- **回滚方案**：若需回退 V2 行为，先回退应用代码至 `10f57ed`；数据库 `026` 为纯增量迁移且保留旧表，回滚 SQL 见 `backend/migrations/026_podcast_v2_digests_and_presets.sql` 头部注释（回滚前须先确认无业务行依赖新 CHECK 值）。
- **未覆盖范围**：
  - 未在物理 Android 真机上执行端到端播客在线生成与后台播放验证（当前覆盖为 Web 生产构建、Slow 4G CLS 与 `Pixel_9` AVD 冷启动冒烟）。
  - 3 套播客预设当前保存在端侧状态/本地存储，尚未提供跨设备云端同步。
  - 首轮真实联调中偶发的 1 次 `ConnectTimeout` 未在正式重跑复现；后续如线上偶现，建议按 `podcasts._run_episode_generation_pipeline` 日志新增的 `module.type` 指标排查上游网络超时与重试策略。
