# 2026-12 Phase C Wave 3（C-3 巨型模块纯等价拆分）收口签核报告

> 基线：`main @ 73f23a4`（Wave 2 收口）→ 本波次 4 个 PR（`#68` / `#69` / `#70` / C3-4）。
> 边界：纯行为等价结构拆分；**零数据库迁移**、**零 UX/API 变更**、**零付费 API 调用**、**未迁移后台任务至独立 worker 进程**。

## 1. PR 与提交清单

| 阶段 | PR | 合并提交 | 目标 | 状态 |
| --- | --- | --- | --- | --- |
| C3-1 | [#68](https://github.com/bei2024-us/PageSail/pull/68) | `f6755e6` | 提取 `rag_cache.py`，解除 `services → api.v1.rag` 反向依赖并建立 AST 边界测试 | 3/3 CI 全绿，已合入 |
| C3-2 | [#69](https://github.com/bei2024-us/PageSail/pull/69) | `5747cab` | 拆分 `document_parse_service.py`、`mind_sync.py`、`insight_tree.py` | 3/3 CI 全绿，已合入 |
| C3-3 | [#70](https://github.com/bei2024-us/PageSail/pull/70) | `b4f78c3` | 拆分 `Home.tsx` 并提取应用级 `UploadQueueBridge` | 3/3 CI 全绿，已合入 |
| C3-4 | 本 PR | 待合入 | 拆分 `Reader.tsx` 并完成 Wave 3 全量回归验证与签核文档 | 验证通过，待 CI/合入 |

## 2. 模块拆分前后行数对比（源码事实）

### 后端

| 模块 | 拆分前 | 拆分后 | 拆出模块 |
| --- | ---: | ---: | --- |
| `backend/app/api/v1/rag.py` | 835L | 762L | `backend/app/services/rag_cache.py`（174L） |
| `backend/app/services/document_parse_service.py` | 2,246L | 784L | `document_vector_pipeline.py`（452L）、`document_task_store.py`（544L）、`document_parse_tasks.py`（509L） |
| `backend/app/api/v1/mind_sync.py` | 1,247L | 575L | `mind_sync_script_service.py`（331L）、`mind_sync_service.py`（501L） |
| `backend/app/api/v1/insight_tree.py` | 705L | 66L | `insight_tree_service.py`（674L） |

- `backend/tests/test_service_layer_boundaries.py`：AST 断言 `backend/app/services/*.py` **零** `app.api` / `app.api.*` 导入；锁定 `document_parse_service.py < 850L`、`mind_sync.py < 650L`、`insight_tree.py < 200L` 与 `mind_sync` / `insight_tree` 路由快照。
- `backend/tests/test_documents_modularization_contract.py` 与 `backend/tests/test_tenant_isolation_guard.py` 全绿；`insight_tree.py` 保持单层 `scoped_client(get_supabase_client(), device_uuid)` 包裹。
- `rag.py` 转发 `time_module`、`get_supabase_client_fn`、`authorized_memory_ids_fn`、`get_authorized_handwritten_card_ids_fn`、`get_authorized_ready_doc_ids` 至 `rag_cache`，保证既有测试 monkeypatch 完全兼容。

### 前端

| 模块 | 拆分前 | 拆分后 | 拆出模块 |
| --- | ---: | ---: | --- |
| `frontend/src/pages/Home.tsx` | 3,120L | 1,044L | `offline/uploadReplayRunner.ts`（626L + `test` 87L）、`components/UploadQueueBridge.tsx`（134L，挂载于 `App.tsx`）、`hooks/useHomeVoiceRecorder.ts`（392L）、`hooks/useHomeDocumentActions.ts`（291L）、`components/home/HomeCaptureModal.tsx`（611L）、`components/home/HomeArticleManageModal.tsx`（178L） |
| `frontend/src/pages/Reader.tsx` | 4,545L | 3,524L | `lib/readerHelpers.ts`（173L + `test` 48L）、`hooks/useReaderTranslations.ts`（279L）、`hooks/useReaderAnnotations.ts`（230L）、`hooks/useReaderPodcast.ts`（334L）、`components/reader/ReaderOverlays.tsx`（441L） |

> 说明：`Reader.tsx` 剩余 3,524L 为高度耦合的渐进式 RAG / 视口滚动焦点 / QA / Markdown 渲染状态机。为守住纯行为等价与零回归红线，本次刻意未强行拆散该核心状态机。

- `UploadQueueBridge` 挂载于 `frontend/src/App.tsx`（紧邻 `GlobalAudioBridge`），遵循 `isPassiveCloudBlocked()` 与 `isNonLibrarySessionActive()` 守卫；回放完成的文档立即调用 `queuePendingVectorSync(docIds)`，即使 `Home` 未挂载也不丢失向量同步排队。

## 3. 本轮实际执行的验证（零付费 API 调用）

### 自动化测试

- 后端全量离线 `pytest`（`SUPABASE_URL=https://offline.invalid SUPABASE_SERVICE_KEY=dummy-service-key backend/.venv/bin/python -m pytest -q backend/tests`）：
  - **`869 passed, 1 warning, 79 subtests passed in 183.56s (0:03:03)`**。
- 前端静态类型检查（`cd frontend && npm run lint`，即 `tsc --noEmit`）：
  - **0 错误**。
- 前端全量 CI 单元测试（`TSX_DISABLE_CACHE=1 NODE_DISABLE_COMPILE_CACHE=1 node --import tsx --test $(find src scripts -name "*.test.ts" -o -name "*.test.tsx" | sort)`）：
  - **`597/597 passed, 0 failed`**（含新增 `uploadReplayRunner.test.ts` 与 `readerHelpers.test.ts`）。

### 构建与 Android 资源同步

- `cd frontend && npm run build`：**`built in 3.94s`**，无包体积回归，懒加载与隔离保持完好：
  - `assets/index-C7PLMCPq.js`: `309.20 kB`（gzip `99.97 kB`）
  - `assets/Reader-DySUaoev.js`: `193.01 kB`（gzip `62.25 kB`，懒加载）
  - `assets/vendor-flow-DTnrNqK8.js`: `181.14 kB`（gzip `59.00 kB`，独立隔离）
  - `assets/InsightTree-DMRbhX24.js`: `34.82 kB`（gzip `11.59 kB`，懒加载）
  - `assets/PodcastStudioDrawer-gIX26-Ej.js`: `26.15 kB`（gzip `7.56 kB`，懒加载）
- `npx cap sync android && node scripts/verify-android-sync.mjs`：
  - **`[Android Sync OK] entry=assets/index-C7PLMCPq.js artworks=40 wasm=4 (jbig2.wasm, openjpeg.wasm, qcms_bg.wasm, quickjs-eval.wasm) maps=0`**。

### 弱网冷缓存 CLS 审计

对 `vite preview --host 127.0.0.1 --port 4173` 运行 Slow 4G、禁用缓存、移动端 `CPU 4×` 双视口实测（审计结束后已关闭 preview 服务）：

| 视口 | `loadCls` | `flowCls` | `interactiveShifts` | `httpErrors` | `pageErrors` | `undersizedButtons` |
| --- | ---: | ---: | ---: | --- | --- | --- |
| `mobile-390` | `0` | `0` | `0` | `[]` | `[]` | `[]` |
| `desktop-1440` | `0` | `0` | `0` | `[]` | `[]` | `[]` |

### `Pixel_9` AVD Debug APK 冒烟

- `cd frontend/android && ./gradlew assembleDebug --no-daemon`：**`BUILD SUCCESSFUL in 5s`**（APK 体积 `37M`）。
- 无头启动 `Pixel_9` AVD，安装并冷启动 `com.readverse.app/.MainActivity`：
  - `Status: ok`、`LaunchState: COLD`、`TotalTime: 2702 ms`、`WaitTime: 2783 ms`
  - `topResumedActivity=ActivityRecord{bac2ccd u0 com.readverse.app/.MainActivity t49}`
  - 0 个 `AndroidRuntime:E` / `FATAL:E` 崩溃日志（仅见模拟器 WebView 常规 `Disk cache backend fake index file` 与 `first_image_paint` 提示）。
  - 结束后已执行 `adb emu kill`，`adb devices` 为空。

## 4. 未覆盖范围与后续建议

- 未执行真实付费 API 联调（遵循本波次零付费 API 授权约束）及真机 Android 实测（优先 `Pixel_9` AVD 与 Web）。
- 既有共享组件 `SectionSubNav` 移动端 `52×36` 触控高度问题不在 C-3 纯等价拆分范围内，未做改动。
- 后台任务迁至独立 worker 进程未在本波次捆绑，如需推进可单独排期立项。
