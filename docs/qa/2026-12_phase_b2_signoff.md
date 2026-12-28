# PageSail 2026-12 Phase B-2 收口签核报告

> **基线**：`origin/main @ 6d99879`（PR #53–#58 合入后）  
> **堆叠分支**：4 个独立可回滚分支（`fix/phase-b2-upload-queue-idb-tx` → `fix/phase-b2-mobile-cls-and-avd-smoke`）  
> **迁移配套**：[p1_migrations_and_rollback.md](../design/p1_migrations_and_rollback.md)（Migration `023_idempotency_fk_and_device_guards.sql`）

## 一、批次与改动清单

| 批次 | 分支 / Commit | 覆盖编号 | 核心改动 |
| --- | --- | --- | --- |
| **PR B2-1** | `fix/phase-b2-upload-queue-idb-tx` (`6337da4`) · [#59](https://github.com/bei2024-us/PageSail/pull/59) | `FE-02` | `uploadQueue.ts` 升级为 IndexedDB v2（保留 `pending-upload-files`，新增 `pending-upload-tasks` 与 `replay-leases`），文件/语音元数据与 Blob 单事务原子写入，增加 `revision` CAS 校验与多标签回放租约、`localStorage` 旧队列一次性迁移及 `BroadcastChannel` 跨标签计数同步。 |
| **PR B2-2** | `feat/migration-023-idempotency-fk-and-device-auth` (`fb9e0f7`) · [#60](https://github.com/bei2024-us/PageSail/pull/60) | `CON-02`, `CON-04`, `BE-09` | 新增幂等 Migration `023`（幂等操作/指纹列、`documents_device_uuid_id_unique`、孤儿清理与 3 张衍生表复合 `ON DELETE CASCADE` 外键）；5 条幂等写入口校验操作+SHA-256 指纹冲突返回 `409`（缺列与旧 `NULL` 行优雅兼容）；`ensure_uuid` 规范化、存量未绑定设备拒绑（`ALLOW_LEGACY_UNBOUND_DEVICE_BIND=false`）及 `APP_ENV=production` 禁关鉴权启动拦截。 |
| **PR B2-3** | `fix/phase-b2-runtime-noise-and-dead-code` (`c5cdd55`) · [#61](https://github.com/bei2024-us/PageSail/pull/61) | `RT-02`, `CON-06`, `DEAD-01` | `GET /api/v1/mind-sync/latest` 空库改为 `200 null`（消除控制台 404）；`client.ts` 支持 `204` 与顶层 `{code,trace_id,message}` 报错；`InsightTree.tsx` 去重并发生成请求并抽离 `insightEvidence.ts` 对齐后端 `KG-01` 词边界/零命中/居中摘要规则；清理零引用死代码（`ReaderModeToolbar.tsx`、`quiet-bay.svg`、死向量中心处理器、死 CSS、`pullVectorSync`）。 |
| **PR B2-4** | `fix/phase-b2-mobile-cls-and-avd-smoke`（当前分支） | `RT-01`, AVD 冒烟, 文档同步 | 慢网冷缓存双视口 CLS 实测与移动端 13 处 `<44px` 热区补齐（`HomeLibraryView` / `HomeFolderShelf` / `HomeDocumentRow`）；`Pixel_9` AVD Debug APK 冷启动冒烟与文档签核。 |

## 二、验证证据汇总

### 1. 慢网冷缓存 CLS 与移动端触控热区（Playwright `vite preview`）
- 条件：Slow 4G（`latency=562.5ms`, `1.6Mbps↓ / 750Kbps↑`）、`Network.setCacheDisabled(true)`、移动端 `CPU 4×`。
- **`before` 实测**：`mobile-390` `loadCls=0`, `flowCls=0`, `httpErrors=[]`, `pageErrors=[]`，但检测到 **13 处** `<40/44px` 触控按钮（`联想记录`、`新建文件夹`、`批量整理`、4 个分类标签、3 行文档的 `移动`/`管理`）。`desktop-1440` `loadCls=0`, `flowCls=0`, `undersizedButtons=[]`。
- **`after` 实测（未改动同一测绘脚本）**：`mobile-390` 与 `desktop-1440` 均为 **`loadCls=0`, `flowCls=0`, `httpErrors=[]`, `pageErrors=[]`, `undersizedButtons=[]`**。
- **路由请求去重实测**：进入首页 + 知识探索页，实测 `{"treeCalls":1,"latestCalls":1,"errs":[]}`。

### 2. Android 模拟器（`Pixel_9` AVD）Debug APK 冒烟
- 构建链：`npx cap sync android` + `verify-android-sync.mjs`（`entry=assets/index-BHtv04xA.js artworks=40 wasm=4 maps=0`）+ `./gradlew assembleDebug --no-daemon`（`BUILD SUCCESSFUL`，产出 `37M app-debug.apk`）。未放宽 `build-android-apk.mjs` 生产 HTTPS 校验。
- 运行环境：无头 `Pixel_9`（Android 15 / SDK 35 / Google WebView `124.0.6367.219`，`-gpu swiftshader_indirect`）。
- 冒烟结果：安装并冷启动 `com.readverse.app/.MainActivity` 成功（`topResumedActivity` 确认），Capacitor 正常加载全部 JS/CSS/WebP 资源，无应用或 WebView 致命崩溃。
- **视觉观察记录（证据分级：实际实测）**：
  - 相同离线深色数据下，Chrome Headless（`390×844`）渲染完全正常（仅 1 条 `当前为离线缓存` 卡片，无重叠）。
  - 在 `Pixel_9` AVD `-gpu swiftshader_indirect` 软件渲染下，冷启动截屏观察到 `StatusCard`（`motion.div` 位移动画）在 `HomeHeroCard` 区域出现一处**合成器残影瓦片**（源码中 `当前为离线缓存` 仅渲染 1 次）；建议后续在硬件 GPU 模拟器或真机上复核。

## 三、离线自动化门禁

当前分支新鲜实测结果（2026-12-28）：
- 后端全量离线 `pytest -q`（`SUPABASE_URL=https://offline.invalid SUPABASE_SERVICE_KEY=dummy-service-key`）：**`842 passed, 1 warning, 79 subtests passed`**（较 `6d99879` 基线 `834` 新增 `8` 条）。
- 前端 `npm run lint`（`tsc --noEmit`）：**`0 errors`**。
- 前端全量单元测试：**`579 passed, 0 failed`**（较 `6d99879` 基线 `572` 新增 `7` 条）。
- 前端构建与同步门禁：`npm run build` 通过、**`0 .map`**、`verify-android-sync.mjs` 通过（`entry=assets/index-BHtv04xA.js artworks=40 wasm=4 maps=0`）。

## 四、真实 Supabase Migration `023` 专项验收（2026-12-28）

使用隔离随机测试设备（尾号 `8c4d8334` / `f0bfc7ff`）与 `/tmp` 临时 Chroma/SQLite（零付费 LLM/Embedding/MinerU/OSS 调用），**12/12 检查全部通过且零残留**：
- `CON-02`：`documents` 与 `document_podcasts` 幂等元信息列存在；同 UUID `X-Idempotency-Key` 同负载返回 `[201, 201]` 且指纹落库，异负载复用返回 `409`（`idempotency_key_conflict`）。
- `CON-04`：孤儿学习指南与跨设备卡片写入均触发 `23503` 拒绝；删父文档自动级联清空 `document_study_guides` / `document_translations` / `handwritten_index_cards` 全部子行。
- `BE-09`：大写带空白 `X-Device-UUID` 规范化为小写 RFC 4122 绑定；已有数据的未绑定 `device_uuid` 被拒返回 `403`（`legacy_device_bind_required`），`device_auth` 未写入。
- `RT-02`：空库调用 `GET /api/v1/mind-sync/latest` 返回 `200 null`。
- 清理归零：`documents`（`18 → 18`）、`document_study_guides`（`2 → 2`）、`document_translations`（`32 → 32`）、`handwritten_index_cards`（`0 → 0`）、`document_podcasts`（`1 → 1`）、`device_auth`（`13 → 13`），`cleanup_errors: []`。

## 五、未覆盖边界

- **真机测试**：按当前计划暂缓真机测试；已使用 `Pixel_9` AVD（Android 15 / WebView `124.0.6367.219`）覆盖模拟器冷启动冒烟。后续可在硬件 GPU 模拟器或真机复核 `-gpu swiftshader_indirect` 下观察到的 `StatusCard` 合成器残影现象。
