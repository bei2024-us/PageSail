# 2026-12 体验收口、品牌开屏、动效转场与翻译补全签核报告

> **基线**：`main @ cea213a`（PR `#80` 合入后）→ 本轮收口共 **8 个 PR**（`#81–#88`，含真实 DNS 标题修复、手测 QA 缺陷修复、翻译补全与同语种防护、3s 品牌开屏与全站动效、Android 资源同步与全栈签核）。  
> **数据库变更**：**零新 SQL 迁移**（保持 Migration `026` 基线不变）。  
> **安全边界**：报告不含任何真实密钥、令牌、设备密钥或签名 URL；`DEVICE_SECRET_AUTH_REQUIRED=true`、`ALLOW_FAKE_IP_DNS=false` 全程保持默认严格配置。

---

## 1. PR 与提交清单

| PR | 合并提交 | 主题 | CI 状态 |
| --- | --- | --- | :---: |
| [#81](https://github.com/bei2024-us/PageSail/pull/81) | `8857b24` | 保留网页标题连字符、恢复 arXiv HTML 标题、修复 HeroCard 长 URL 裁切、批量优化 KG 撤回（`DELETE` 提速约 7×） | 3/3 绿 |
| [#82](https://github.com/bei2024-us/PageSail/pull/82) | `c0f12b2` | 修复 `PodcastQuickGenerateModal` 状态重置及 `202` 发起后无反馈/不自动关闭 | 3/3 绿 |
| [#83](https://github.com/bei2024-us/PageSail/pull/83) | `92fb661` | 解锁 `Player` 逐字稿桌面自由滚动并新增回跳当前段落浮钮；修复 `SkyModeWhisperCard` 与思跃侧栏 `<sup>` 泄露与 2 行截断 | 3/3 绿 |
| [#84](https://github.com/bei2024-us/PageSail/pull/84) | `27ef29f` | 恢复单篇播客与思想织锦 V2 原文回跳（`snake_case → camelCase` 映射 + 删文提示）与 `arxiv_html` 来源卡 | 3/3 绿 |
| [#85](https://github.com/bei2024-us/PageSail/pull/85) | `b9e9bd2` | 译文同语种自动识别/二次确认/前后端段落级跳过 + 侧边栏 `文章目录` 译文同步 | 3/3 绿 |
| [#86](https://github.com/bei2024-us/PageSail/pull/86) | `65089ef` | 零迁移 H1 主标题翻译（源码指纹锚点 `__doc_title__:<16-hex>`）、目录优先分批、划词自动语种与 `fabricated_persona` 审稿强制修订 | 3/3 绿 |
| [#87](https://github.com/bei2024-us/PageSail/pull/87) | `6e61dc8` | 3.0s 品牌开屏动画（原生 `<dialog>.showModal()`）、`nav-forward/back/lateral` 转场与 WebView 120 降级、全站 `layoutId` 指示条、持久弹窗宿主退出动画、移动端 `SectionSubNav` `44px` 热区 | 3/3 绿 |
| PR `#88` | 本 PR | Android 资源同步（`cap sync` + `verify-android-sync`）、Debug APK 与模拟器冷启冒烟、Slow 4G CLS 审计、1 次真实思想织锦 V2 提示词实测与签核归档 | 待 CI |

---

## 2. Codex 只读审查闭环记录（PR `#86–#87`）

- **PR `#86`（`cx-bdc4ec38`，`gpt-6.3-astra`）**：检出 `1 P1 + 5 P2 + 3 Nit`，合并前全部修复：
  1. 固定 `__doc_title__` 改名后残留旧译文 → 升级为确定性源码指纹锚点 `__doc_title__:<16-hex>`；
  2. 译文检索命中标题锚点 → `Reader.tsx` 识别 `isDocTitleTranslationAnchorId` 后平滑滚回页顶；
  3. 超过 `8,000` 字标题直传触发 `422` → 统一走 `getEligibleTitleForTranslation` 资格过滤；
  4. 仅含单个标题块的文档重复翻译 → `findMatchingSingleHeadingBlock` 复用唯一标题块译文；
  5. 划词语种检测与提交前缀不一致 → 统一基于 `.trim().slice(0, 3000)`；
  6. Critic 标 `fabricated_persona` 却返回 `approved: true` → 程序层强制改写 `review.approved = False` 触发修订，并补单元测试；
  7. 清理无用 `userPickedEphemeralLangRef`、引入 `activeParagraphIndexRef` 消除旧视口闭包、扩展回归单测。
- **PR `#87`（`cx-76880613`，`gpt-6.3-astra`）**：检出 `2 P1 + 4 P2 + 3 Nit`，核心阻断项合并前全部修复：
  1. `PodcastQuickGenerateModal` 在 3 个父组件关闭时直接卸载导致退出动画失效 → 改为首次打开后保留宿主、退出动画禁用交互（`pointerEvents: 'none'`）；
  2. `LaunchSplash` 缺少焦点隔离 → 升级为原生 `<dialog>.showModal()` 顶层模态（SSR 仅在无 `window` 时带 `open`，避免浏览器抛 `InvalidStateError`）、屏蔽开屏期 `Cmd/Ctrl+K`、外部分享/临时阅读覆盖层打开时自动让位；
  3. WebView 120 降级检测过宽 → 增加 `CSS.supports('view-transition-class', 'pagesail')` 与 `globalThis.ViewTransition.prototype.types` 能力检测，fallback 限定 `:not(dialog)`；
  4. 补齐 Tailwind `motion-safe:` 缩放控制与卡片合成层 hover（移除 `border-color`/`box-shadow` 动画）；
  5. 补充 `sessionStorage` 异常降级单测。

---

## 3. 实际执行的验证结果

### 3.1 自动化测试与构建

| 校验项 | 结果 |
| --- | --- |
| 后端定向离线 `pytest`（PR `#86`：`test_podcasts_v2_multi_ai.py`、`test_translations.py`、`test_migration_021_and_translation_limits.py`） | **`81 passed, 1 warning in 1.08s`** |
| 前端 `tsc --noEmit`（PR `#87` 修复后） | **0 错误** |
| 前端全量 CI 单元测试（PR `#87` 审查前全量基线；修复后定向复跑 7/7 通过且 PR `#87` CI 前端门禁全绿） | **`608/608 passed, 0 failed`** |
| 前端生产构建 + Android 同步（`npm run build` + `cap sync android` + `verify-android-sync.mjs`） | **`[Android Sync OK] entry=assets/index-C9UGFrgf.js artworks=40 wasm=4 (jbig2.wasm, openjpeg.wasm, qcms_bg.wasm, quickjs-eval.wasm) maps=0`** |
| Android Debug APK（`./gradlew assembleDebug --no-daemon`） | **`BUILD SUCCESSFUL in 5s`**（`37M app-debug.apk`） |

### 3.2 弱网冷缓存双视口 CLS 审计（Slow 4G + 禁用缓存 + 移动端 `CPU 4×`）

使用 `vite preview --host 127.0.0.1 --port 4173` 对首页与「知识探索（`SectionSubNav`）」实测（审计结束后服务已退出）：

| 视口 | `loadCls` | `flowCls` | `shiftCount` | `undersizedButtons` | `pageErrors` | `httpErrors` |
| --- | ---: | ---: | ---: | --- | --- | --- |
| `mobile-390` | **`0`** | **`0`** | **`0`** | **`[]`**（`SectionSubNav` 实测 `44px`） | `[]` | `[]` |
| `desktop-1440` | `0.0183`（优于 `0.1` 阈值） | **`0`** | `2` | 桌面鼠标端紧凑筛选 tab（`全部/文本/链接/文件` `34×36px`，移动端已 `>= 44px`） | `[]` | `[]` |

### 3.3 Playwright 实时交互验证（零付费 mock）

- **3s 品牌开屏**：首进可见并截获中帧动画，自动淡出关闭，同标签刷新不重播，`?splash=1` 可强制重播且点击「跳过」即时关闭；`reducedMotion: 'reduce'` 下 `1795ms` 完成柔和淡出。
- **H1 主标题与目录优先翻译**：英文 arXiv 论文（SAGE）开启「译文」后，第 1 批首项即 `__doc_title__:2975639a7470ac9b`，顶部栏与 `<h1>` 同步变为中文译文，左侧目录完成 `1 引言 / 2 相关工作 / 3 方法 / 4 实验 / 5 结论`；「双语」模式主标题下方渲染译文副标题；`pageErrors: []`、`httpErrors: []`。
- **移动端 `SectionSubNav` 热区**：`知识图谱` 与 `思想织锦` 实测均为 **`44px`**。

### 3.4 Android 模拟器冷启动冒烟（`PageSail_Tablet_API35`）

- 执行 `adb install -r` → `am start -W -S -n com.readverse.app/.MainActivity`：
  - `Status: ok`、`LaunchState: COLD`、`TotalTime: 1956 ms`、`WaitTime: 2067 ms`
  - `topResumedActivity=ActivityRecord{81ff95e u0 com.readverse.app/.MainActivity t41}`
  - `logcat '*:E'` 过滤 `AndroidRuntime|FATAL|chromium`：**0 条 `AndroidRuntime` / `FATAL` 崩溃**（仅见首次建库常规 Chromium 缓存提示）；截图画面清晰完整，无残影。结束后已执行 `adb emu kill` 并确认 `adb devices` 为空。

### 3.5 真实思想织锦 V2 单次生成验收（固定测试账号，已授权）

在重启本地 `:8000` 加载 PR `#86` 提示词后，使用 Qwen `qwen-flash` BYOK 针对固定测试账号 3 篇当前论文（`MemEvolve`、`Evo-Memory`、`TextGrad`）触发 **1 次** `POST /api/v1/podcasts/episodes/generate`（`mode="compare"`, `host_mode="dual"`）：

- **受理与规划结果**：HTTP `202`（`3.01s`），生成剧集 `ea2862ee-91d3-4736-93ee-a2de2b942e2d`，主题 **`记忆与技能自进化：从经验优化到架构元演化的核心差异`**，`script_engine="llm_byok_reviewed"`。
- **审稿拦截与重写实证**：`review_meta.revised=true, approved=false, critic_score=6, issue_count=6`，Critic 真实捕获初稿中的第一人称越界开场并触发重写（`global_feedback`: “整体结构符合主题框架，但存在多处越界开场（第一人称）、机械重复、思想织锦缺失及未经证实的推论。需彻底重写主持人角色为中立叙述者……”）。
- **最终脚本与引用核对**：共 `8` 段双人对话，**`forbidden_persona_hits: []`**（零“上周我写/我最近写/我的论文”等虚构开场），**`distinct_ref_docs: 3`**、**`all_refs_current: true`**（每段均挂接 2 条当前有效 `evidence_refs`）。
- **实测阻塞项记录**：合成阶段向阿里云 OSS（`pagesail-tts-test-123456.oss-cn-beijing.aliyuncs.com`）上传分段音频时遇到 `oss2.exceptions.RequestError: Read timed out (read timeout=5)`，观察时该期剧集处于 `synthesizing` 状态（`SEGMENTS_WITH_AUDIO: 0`；按源码 `podcast_segment_tts_service.py` 正常失败路径会转为 `failed`/`partial_failed`，本次未持续轮询至终态）。因本 PR 聚焦资源同步与签核，未改动 `oss_client.py` 超时配置；建议后续单开后端小 PR 放宽 OSS 上传读超时并增加退避重试。

---

## 4. 未覆盖范围与后续建议

1. **OSS 上传读超时调优**：`backend/app/utils/oss_client.py` 需考虑增大 `read timeout` 与瞬时超时重试，避免长音频上传偶发超时中断。
2. **Android 实体真机验证与正式云端部署**：当前覆盖为 Web 生产构建、Slow 4G CLS 审计与 API 35 模拟器冒烟；物理真机联调、HTTPS 正式环境部署与赛前材料封版可按后续里程碑独立推进。
3. **本机开发配额提示**：`backend/app/core/config.py` 中平台免费额度开关名为 `BYOK_PLATFORM_FREE_DAILY_QUOTA`（默认 `0` = 强制 BYOK）；本地无 BYOK 头联调时需显式配置该变量且同时提供 `QWEN_API_KEY`（否则 `byok.py` 返回 HTTP `503`），或直接传递 BYOK 请求头。
