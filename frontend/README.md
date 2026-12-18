# ReadVerse 前端说明

ReadVerse 前端是面向移动端的智能阅读应用，使用 React + Vite 构建，并通过 Capacitor 支持 Android WebView 调试与离线包运行。当前版本围绕“导入 - 阅读 - 联想 - 问答 - 听读 - 复盘 - 资源治理”展开，重点支持沉浸式 Reader、Inline RAG、AI Insight、单篇伴读播客、思想织锦归档、Insight Tree 和本地缓存治理。

## 核心页面

| 页面 | 文件 | 说明 |
| ---- | ---- | ---- |
| 首页 | `src/pages/Home.tsx` | 多源导入、文章卡片、任务状态、离线缓存回放、快捷入口 |
| Reader | `src/pages/Reader.tsx` | Markdown 阅读、图片/公式渲染、阅读进度、Inline RAG、AI 问答、耳机入口 |
| Player | `src/pages/Player.tsx` | 单篇播客/思想织锦播放、台词高亮、进度同步、原文回跳 |
| Insight Tree | `src/pages/InsightTree.tsx` | 展示知识主题关系图，并支持查看节点证据和打开原文 |
| 思想织锦归档 | `src/pages/MindSyncArchive.tsx` | 周期复盘列表、播放、重试生成、删除和缓存读取 |
| 资源管理 | `src/pages/ResourceManagement.tsx` | 本机文章缓存、已移除文章恢复、端侧 embedding 模型与回填状态 |
| 音频资源管理 | `src/pages/AudioResourceManagement.tsx` | 本地音频缓存与资源清理 |
| 向量恢复中心 | `src/pages/VectorRestoreCenter.tsx` | 本地向量同步、淘汰、恢复和端侧语义向量回填 |
| 设置 | `src/pages/Settings.tsx` | 阅读偏好、主题和演示相关配置 |

## 当前能力

- 多源导入：文本、网页链接、PDF/DOC/DOCX 文件和语音速记。
- 沉浸式阅读：结构化渲染标题、段落、图片、公式和 Markdown 内容。
- Inline RAG：根据当前阅读段落自动触发联想，本地优先，联网时可接入云端增强。
- AI Insight 与文内问答：基于当前段、邻近段和检索片段生成回答，并保留来源信息。
- 听读联动：从 Reader 进入伴读播客，播放时高亮台词，双击台词可回跳原文段落。
- 周期复盘：思想织锦归档展示阶段性复盘音频，支持播放、重试和删除。
- Insight Tree：从全局视角展示阅读内容中的主题关系，并可回查证据文档。
- 本地缓存：文章、音频、阅读进度、问答历史和本地向量均有离线缓存策略。
- 端侧增强：支持浏览器/WebView 内本地 embedding 模型，用于 `on_device_vector` 语义检索。AI 生成问答需要联网。
- 资源治理：支持本地资源清理、已移除文章恢复、向量缓存恢复和端侧向量回填。

## 技术栈

- React 19 + TypeScript
- Vite 6 + Tailwind CSS 4
- Zustand 状态管理
- React Markdown + remark/rehype + KaTeX
- Motion 动效
- Capacitor Android
- Transformers.js / onnxruntime-web 端侧 embedding

## 目录结构

```text
frontend/
├── src/
│   ├── api/            # 后端 API 封装
│   ├── components/     # 通用 UI 组件
│   ├── lib/            # Reader/RAG/导航/偏好/安全 URL 等逻辑
│   ├── offline/        # IndexedDB/localStorage 缓存、本地 RAG、向量同步
│   ├── pages/          # 首页、Reader、Player、归档、资源管理等页面
│   ├── store/          # 全局状态与音频播放状态
│   ├── types/          # 前端类型定义
│   └── utils/          # 设备 UUID 等工具
├── android/            # Capacitor Android 工程
├── scripts/            # RAG 评测、性能测量和数据集构建脚本
├── vite.config.ts      # Vite 代理、构建分包配置
└── capacitor.config.ts # Capacitor 应用配置
```

## 快速启动

确保后端已运行在 `http://localhost:8000`，然后启动前端：

```bash
cd frontend
npm install
cp .env.example .env
npm run dev
```

默认访问：

- Web：`http://localhost:5173`
- API 代理：前端请求 `/api`，Vite 转发到 `http://localhost:8000`

## 环境变量

复制 `frontend/.env.example` 为 `frontend/.env` 后配置。

| 变量 | 默认值 | 说明 |
| ---- | ------ | ---- |
| `VITE_API_BASE_URL` | 空 | 本地开发保持为空，使用同源 `/api` 代理；离线包可改为后端真实地址 |
| `VITE_BACKEND_PROXY_TARGET` | `http://localhost:8000` | Vite dev server 的后端代理目标 |
| `VITE_LOCAL_EMBEDDING_REMOTE_HOST` | `https://modelscope.cn/models/` | 端侧 embedding 模型下载源 |
| `VITE_LOCAL_EMBEDDING_REMOTE_PATH_TEMPLATE` | `{model}/resolve/{revision}/` | 模型文件远程路径模板 |
| `VITE_DEVICE_UUID` | 空 | 可选固定设备 UUID；为空时应用自动生成并持久化 |
| `VITE_SHOW_RAG_TRACE` | `false` | 是否在 Reader 中显示 RAG trace，适合调试和答辩验证 |

生产包可参考 `frontend/.env.production.example`。

## 常用命令

```bash
# Web 开发
npm run dev

# 类型检查
npm run lint

# 构建 Web 产物
npm run build

# 本地预览构建结果
npm run preview
```

## Android 调试

### 模拟器热调试

```bash
cd frontend
npm run cap:sync
npm run android
```

该命令会启动 Vite，并通过 `http://10.0.2.2:5173` 让 Android 模拟器访问开发服务器。后端仍需运行在本机 `8000` 端口。

### USB 真机热调试

```bash
cd frontend
npm run android:usb
```

该命令会执行 `adb reverse tcp:5173 tcp:5173` 和 `adb reverse tcp:8000 tcp:8000`，适合真机连接本机开发服务。

### 连接本地后端的 Android 调试包

```bash
cd frontend
npm run android:offline
```

USB 真机可使用：

```bash
npm run android:offline:usb
```

这些脚本会把 API 地址设为模拟器或 USB 本地后端，适合开发调试，不适合分发给其他设备。

### 构建可安装的 Android APK

将 `READVERSE_RELEASE_API_URL` 设为设备可访问的 HTTPS 后端主机，不含 `/api`，然后执行：

```powershell
cd frontend
$env:READVERSE_RELEASE_API_URL = 'https://<团队提供的后端主机>'
npm run build:android:apk
```

脚本会检查 TypeScript、构建 Web 资源、同步 Capacitor 并运行 Gradle，输出 `android/app/build/outputs/apk/debug/app-debug.apk`。它会清除开发服务器 URL 和构建时固定设备 UUID。Windows 上可以用 `READVERSE_GRADLE_EXECUTABLE` 指定其他 Gradle 可执行文件，用 `READVERSE_JAVA_HOME` 指定 JDK。

正式发布需由团队提供 `android/keystore.properties` 及其引用的签名密钥，再执行 `npm run build:android:release`。签名文件和 APK 均不提交到仓库。

## 本地 RAG 与端侧模型

前端本地检索采用分层策略：

1. 从后端同步文章 chunk 到本地向量缓存。
2. 离线或弱网时优先使用本地 BM25 检索。
3. 端侧 embedding 模型就绪后，对本地 chunk 进行语义向量回填。
4. Reader 触发 Inline RAG 时，可产生 `bm25_local` 或 `on_device_vector` 命中。
5. 联网时继续请求云端 RAG，并将云端结果作为增强候选。

资源管理页可以下载/检查端侧 embedding 模型，并展示运行模式：

- `hybrid_available`：端侧语义检索可用。
- `bm25_only`：仅使用本地关键词检索。

vivo BlueLM 原生插件和对应 AAR 已从应用构建中移除。MiniLM 仍用于本地语义检索；断网时已缓存文章可继续阅读和本地检索，AI 生成问答会提示连接网络。

## 音频与播放状态

前端通过全局 `<audio>` 元素管理播放，`Player` 页面负责展示音浪、台词、进度和回跳。离开播放器时会尽量保存进度：

- 单篇伴读播客：`updateDocumentPodcastProgress`
- 思想织锦复盘：`updateMindSyncProgress`

从单篇播客返回时回到 Reader，从思想织锦播放器返回时回到归档页。

## 离线缓存与资源治理

当前前端使用 IndexedDB/localStorage 维护：

- 文章详情缓存与离线文档列表
- 本地向量 chunk 和端侧 embedding 字段
- 本地音频缓存
- 已移除文章记录
- 阅读进度、Reader 问答历史和偏好设置
- 上传失败后的重放队列

资源管理和向量恢复中心用于清理本地缓存、恢复已移除文档、同步云端向量 chunk，并在端侧模型可用时进行向量回填。

## 评测与调试脚本

```bash
# 本地 RAG baseline
npm run eval:local-rag-baseline

# 端侧 embedding 原型验证
npm run prototype:local-embedding

# 本地 hybrid 检索评测
npm run eval:local-embedding-hybrid
npm run eval:rag:real-local-hybrid

# 浏览器/Android WebView 性能测量
npm run test:rag:browser-performance
npm run test:rag:android-webview-performance

# RAG 用户盲测集构建与评测
npm run build:rag-blind-set:v2
npm run eval:rag-blind-set:v2
```

如果只是日常开发，通常只需要 `npm run dev`、`npm run lint` 和 `npm run build`。

## 联调建议

1. 后端先启动：`uvicorn main:app --reload --port 8000`。
2. 前端 `.env` 中保持 `VITE_API_BASE_URL=`，让 Web 和 Android 调试都走 `/api`。
3. 如需与后端导入脚本共享同一设备沙箱，设置标准 UUID 格式的 `VITE_DEVICE_UUID`。
4. 导入文档后等待 `parse_status=ready`、`rag_status=ready`，再进入 Reader 验证 Inline RAG。
5. 演示 RAG trace 时设置 `VITE_SHOW_RAG_TRACE=true`，普通使用保持 `false`。

## 常见问题

- 页面能打开但接口失败：确认后端在 `8000` 端口运行，并检查 `VITE_BACKEND_PROXY_TARGET`。
- Android 模拟器访问不到后端：模拟器访问宿主机应使用 `10.0.2.2`，热调试脚本已内置该地址。
- USB 真机访问不到本机服务：使用 `npm run android:usb`，确认 ADB 已连接并执行 reverse。
- Reader 没有 Inline RAG：确认本地向量已同步、文档已向量化，或在联网状态下等待云端 RAG 返回。
- 端侧语义检索不可用：在资源管理页下载/检查端侧 embedding 模型，缓存不足时会回退到 BM25-only。
- 播客无法播放：检查后端 TTS/OSS 配置，或使用音频资源管理页清理本地缓存后重新打开。
