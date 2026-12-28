# 2026-12 Phase C Wave 2（C-2 知识图谱演进）收口签核报告

- **日期**：2026-12-28
- **基线提交**：`main @ 83684db`（Phase A + B-1 + B-2 + Phase C Wave 1 已全量合入）
- **交付范围**：2 个堆叠 PR（`#66`、`#67`）+ 数据库 Migration `025` + 零残留真库验收 + 慢网冷缓存 CLS + `Pixel_9` AVD Debug APK 冷启冒烟

## 1. PR 与改动总览

| PR | 分支 | 核心内容 |
| --- | --- | --- |
| **#66** | `feat/phase-c2-1-knowledge-graph-backend` | 新增幂等 `backend/migrations/025_knowledge_graph_tables.sql`（5 表：`knowledge_nodes`、`knowledge_aliases`、`knowledge_mentions`、`knowledge_edges`、`knowledge_evidence` + `initPlan` RLS + 复合设备外键 + 防自环 CHECK）；新增 `knowledge_graph_service.py`（放宽标题命中硬门槛、段落共现抽 `contrasts/depends_on/related`、消费已确认 `learning_memories` & `memory_links`、删文保留跨文档概念、可选 BYOK LLM 语义增强与严格 `EvidenceRef` 校验降级）；新增 `/api/v1/knowledge-graph` 路由（加入 `_DEVICE_SCOPED_PATHS`）；保持 `/api/v1/insight-tree/*` 与 `documents.py` 17 路由契约向后兼容 |
| **#67** | `feat/phase-c2-2-knowledge-graph-ui` | 新增 `knowledgeGraph.ts` 类型/API、静态确定性 1 跳布局 `egoGraphLayout.ts`（移动端 12 / 桌面 20 节点上限、冲突优先、播客桥接模式自动选择）、IndexedDB `GraphSnapshotV2`（保留 V1 读取与回退）、`KnowledgeEvidenceInspector.tsx` 与 `KnowledgeEgoGraphPanel.tsx`；升级 `InsightTree.tsx` 为 `L1 知识总览` ↔ `L2 局部聚焦` + 单行关系筛选 + 语义面包屑 + L3 `EvidenceRef` 回跳阅读器 + 懒加载 `PodcastStudioDrawer`（`initialMode`/`initialFocusTopic` 可选预置）桥接；同步迁移/验收/索引文档 |

## 2. 自动化与实测验证证据（零付费 API）

### 2.1 离线单测与构建
- **后端全量离线 `pytest`**（`SUPABASE_URL=https://offline.invalid SUPABASE_SERVICE_KEY=dummy-service-key`）：**`865 passed, 1 warning, 79 subtests passed`**（含新增 `test_knowledge_graph.py` 7 项、`test_documents_modularization_contract.py` 与全部旧版 `insight_tree` 测试）。
- **前端类型与 CI 单测**：`tsc --noEmit` **`0` errors**；`node --import tsx --test` **`590 passed, 0 failed`**（含新增 `egoGraphLayout.test.ts`、`knowledgeGraph.test.ts` 及扩展的 `insightSnapshot.test.ts`）。
- **生产构建与 Android 资源同步**：`PodcastStudioDrawer-YOEInRmo.js` 为 `26.15 kB` / `7.56 kB` gzip（懒加载独立 chunk）；`vendor-flow` 保持隔离（`181.14 kB` / `59.00 kB` gzip）；`InsightTree` 为 `34.82 kB` / `11.59 kB` gzip；`npx cap sync android && node scripts/verify-android-sync.mjs` 输出 `entry=assets/index-rfVFBio5.js artworks=40 wasm=4 maps=0`。

### 2.2 Supabase Migration `025` 真库零残留验收
- **脚本**：`scratch/verify_025_live_supabase.py`（隔离随机设备 UUID，零付费 API 调用）
- **结果**：**`9/9` 通过，`zero_residue_match: true`，`cleanup_errors: []`**
  - 验证项：`insert_synthetic_docs`、`insert_knowledge_nodes`、`node_canonical_unique_23505`、`insert_graph_relations_and_evidence`、`edge_no_self_loop_23514`、`cross_device_mention_fk_23503`、`cross_device_edge_fk_23503`、`cross_device_evidence_fk_23503`、`multi_doc_revoke_preserves_shared_concept`（`deleted_mentions=1, deleted_evidence=1, kept_nodes=1, doc_count=1, mention_count=1`）
  - 清理前后行数一致：`knowledge_evidence 0→0`、`knowledge_edges 0→0`、`knowledge_mentions 0→0`、`knowledge_aliases 0→0`、`knowledge_nodes 0→0`、`documents 18→18`。

### 2.3 慢网冷缓存 CLS 与移动端热区
- **条件**：Slow 4G、`cacheDisabled: true`、移动端 `CPU 4×`
- **`mobile-390`**：`loadCls=0`、`flowCls=0`、`interactiveShifts=0`、`httpErrors=[]`、`pageErrors=[]`；直探移动端 390px 知识图谱确认真实进入 L1 → L2 Ego-Graph（面包屑 `L1 总览RAG`）、`MOBILE_KG_CLS: 0`，本次新增交互控件全部 `>= 44px`（共享 `SectionSubNav` 既有标签 `知识图谱`/`思想织锦` 实测 `52×36`，按最小改动原则留作后续统一优化）。
- **`desktop-1440`**：`loadCls=0`、`flowCls=0`、`interactiveShifts=0`、`httpErrors=[]`、`pageErrors=[]`。

### 2.4 `Pixel_9` AVD Debug APK 冷启冒烟
- **构建**：`./gradlew assembleDebug --no-daemon`（6s，`37M app-debug.apk`）
- **运行**：冷启 `com.readverse.app/.MainActivity` `TotalTime=788 ms`（`WaitTime=790 ms`），`topResumedActivity` 正常，logcat 0 致命应用/WebView 崩溃；测后模拟器已执行 `adb emu kill` 关闭。

## 3. 未覆盖范围与后续波次
- **未执行真实付费 BYOK LLM 在线抽取联调**：语义增强端点 `/api/v1/knowledge-graph/enhance` 全程使用离线桩验证严格 `EvidenceRef` 校验、幻觉丢弃与优雅降级；如需小样本真实模型联调需单独授权。
- **Android 实体真机**：本轮仅验证 `Pixel_9` AVD 模拟器，未覆盖实体机硬件 GPU 与分享链路。
- **后续计划**：**Wave 3（Phase C-3 巨型模块纯等价拆分，无迁移）**——`rag_cache.py` 解除反向依赖、`document_parse_service.py` / `mind_sync.py` / `insight_tree.py` 与 `Home.tsx` / `Reader.tsx` 增量拆分。
