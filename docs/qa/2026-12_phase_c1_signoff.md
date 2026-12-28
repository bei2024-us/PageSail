# 2026-12 Phase C Wave 1（C-0 + C-1）收口签核报告

- **日期**：2026-12-28
- **基线提交**：`main @ 4acb71e`（Phase A + B-1 + B-2 已全量合入）
- **交付范围**：3 个堆叠 PR（`#63`、`#64`、`#65`）+ 数据库 Migration `024` + 零残留真库验收 + 慢网冷缓存 CLS + `Pixel_9` AVD Debug APK 冷启冒烟

## 1. PR 与改动总览

| PR | 分支 | 核心内容 |
| --- | --- | --- |
| **#63** | `feat/phase-c0-paragraph-anchors-and-evidence-ref` | 统一 3 套后端段落分段与稳定锚点为 `backend/app/services/paragraph_anchors.py`（与 `frontend/src/lib/readerAnchor.ts` 逐位一致，含代码块/`$$`/HTML 块保护与 LaTeX 公式内部保护）；新增跨端 `EvidenceRef` 契约（`backend/app/schemas/evidence.py`、`frontend/src/types/evidence.ts`）与黄金夹具单测 |
| **#64** | `feat/phase-c1-migration-024-and-podcast-orchestrator` | 新增幂等 `backend/migrations/024_podcast_orchestration_and_segment_cache.sql`（`podcast_episodes` / `podcast_audio_assets` / `podcast_segments` + `initPlan` RLS + 复合设备外键）；新增混合双引擎播客编排器 `podcast_planner_service.py`（BYOK LLM 可选 + 6 模式确定性降级）；新增分段指纹 TTS 缓存与单段重试 `podcast_segment_tts_service.py`（平铺 OSS key `podcasts/{device_uuid}/seg-{fp[:24]}.wav`）；新增独立 `/api/v1/podcasts` 路由（加入 `_DEVICE_SCOPED_PATHS` 强制 `private, no-store`）；向后兼容扩展旧 `document_podcast` / `mind_sync` 接口，守住 `documents.py` 17 路由快照 |
| **#65** | `feat/phase-c1-podcast-studio-ui-and-avd-verify` | 新增 `podcastStudio.ts`、`api/podcasts.ts`、`usePodcastStudio.ts` 与懒加载 `PodcastStudioDrawer.tsx`（`7.53 kB` gzip 独立 chunk）；在 `Reader.tsx` 与 `MindSyncArchive.tsx` 保留一键快速生成并旁置“自定义编排”双入口；补齐 API/Hook 单测与文档同步 |

## 2. 自动化与实测验证证据（零付费 API）

### 2.1 离线单测与构建
- **后端全量离线 `pytest`**（`SUPABASE_URL=https://offline.invalid SUPABASE_SERVICE_KEY=dummy-service-key`）：**`858 passed, 1 warning, 79 subtests passed`**（含 `test_paragraph_anchors_golden.py`、`test_podcast_orchestration.py` 与 `test_documents_modularization_contract.py`）。
- **前端类型与 CI 单测**：`tsc --noEmit` **`0` errors**；`node --import tsx --test` **`586 passed, 0 failed`**（含 `podcasts.test.ts` 与 `usePodcastStudio.test.ts`）。
- **生产构建与 Android 资源同步**：`PodcastStudioDrawer-BZZw7ksX.js` 为 `26.03 kB` / `7.53 kB` gzip（懒加载独立 chunk）；`vendor-flow` 保持隔离（`181.14 kB` / `59.00 kB` gzip）；`verify-android-sync.mjs` 输出 `entry=assets/index-BwWzbSs2.js artworks=40 wasm=4 maps=0`。

### 2.2 Supabase Migration `024` 真库零残留验收
- **脚本**：`scratch/verify_024_live_supabase.py`（隔离测试设备 UUID + 假 OSS URL，零付费 API 调用）
- **结果**：**`9/9` 通过，`zero_residue_match: true`，`cleanup_errors: []`**
  - 验证项：`legacy_nullable_columns_present`、`insert_podcast_episode`、`insert_podcast_audio_asset`、`asset_fingerprint_unique_23505`、`insert_podcast_segment`、`cross_device_episode_fk_23503`、`cross_device_asset_fk_23503`、`episode_delete_cascades_segments`、`asset_cache_lookup`
  - 清理前后行数一致：`podcast_episodes 0→0`、`podcast_audio_assets 0→0`、`podcast_segments 0→0`、`document_podcasts 1→1`、`mind_sync_archives 1→1`、`documents 18→18`。

### 2.3 慢网冷缓存 CLS 与移动端热区
- **条件**：Slow 4G、`cacheDisabled: true`、移动端 `CPU 4×`
- **`mobile-390`**：`loadCls=0`、`flowCls=0`、`interactiveShifts=0`、`undersizedButtons=[]`、`httpErrors=[]`、`pageErrors=[]`
- **`desktop-1440`**：`loadCls=0`、`flowCls=0`、`interactiveShifts=0`、`undersizedButtons=[]`、`httpErrors=[]`、`pageErrors=[]`

### 2.4 `Pixel_9` AVD Debug APK 冷启冒烟
- **构建**：`./gradlew assembleDebug --no-daemon`（5s，`37M app-debug.apk`）
- **运行**：冷启 `com.readverse.app/.MainActivity` `TotalTime=1360 ms`，`topResumedActivity` 正常，logcat 0 致命应用/WebView 崩溃；测后模拟器已优雅关闭（`adb devices` 为空）。

## 3. 未覆盖范围与后续波次
- **未执行真实付费 TTS / BYOK LLM / OSS 在线联调**：本波次全程使用离线替身验证编排、降级、指纹缓存命中与单段重试；如需小样本真实音频联调需单独授权。
- **Android 实体真机**：本轮仅验证 `Pixel_9` AVD 模拟器，未覆盖实体机硬件 GPU 渲染与微信/QQ 分享链路。
- **后续计划**：**Wave 2（Phase C-2 知识图谱持久化增量表 + Migration `025` + `L1/L2 Ego-Graph/L3`）** → **Wave 3（Phase C-3 巨型模块纯等价拆分）**。
