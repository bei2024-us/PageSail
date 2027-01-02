# 技术文档索引

[项目上下文](PROJECT_CONTEXT.md)记录项目来源、比赛目标、职责、初始迁移状态和设计讨论边界。02–04 的源码调查归档于原 ReadVerse 及 PageSail 初始迁移基线语境，引用行号以各报告当时的版本为准。05–06 记录历史云端部署验收及联调安排。候选设计见 `design/`。

| 类别 | 文档 |
| --- | --- |
| 架构 | [02 文档导入与数据生命周期](architecture/02_文档导入与数据生命周期.md) |
| 架构 | [03 自动联想与端云检索](architecture/03_自动联想与端云检索.md) |
| 架构 | [04 后端部署专项调查](architecture/04_后端部署专项调查.md) |
| 部署 | [05 后端部署实施与验收报告](deployment/05_后端部署实施与验收报告.md) |
| 部署 | [06 客户端联调与团队交付说明](deployment/06_客户端联调与团队交付说明.md) |
| 业务后端播客 | [部署、接口兼容与平板验收](../deploy/podcast-service/README.md) |
| 候选设计 | [改造方向](design/改造方向.md) · [补充版](design/改造方向_补充版.md) · [V1.2 任务拆解](design/改造任务拆解_V1.2.md) · [P1-1 迁移与回滚](design/p1_migrations_and_rollback.md) |
| P2 渐进翻译（计划 6） | 后端 PR #28（`document_translations` 复用 Migration 018、`GET/POST batch/DELETE /api/v1/documents/{doc_id}/translations`、`GET /api/v1/translations/search`、`POST /api/v1/translations/ephemeral`）；前端 `ReaderTranslationBar` / `translationCache` / `LibraryLookup` 译文字面检索 / `TempReadingWorkbench` 显式披露临时选区翻译 |
| TextFold V2 语义缩放 | Migration `027`（`document_study_guides` 新增 `paragraph_folds`、`content_hash`、`folds_model_name`、`folds_updated_at` 幂等列）；`POST /api/v1/documents/{doc_id}/study-guide/folds`（按需并发分批、无 120 段上限、基于 `brief_indices` 逐字重建原句、字段级原子更新防并发覆盖、240s 总预算低于 300s 网关超时、`409` 文档变更防写入过期缓存、`503` 缺列提前拦截）；前端 4 级统一正文流（`L1 地图 / L2 主线 / L3 承重句 / L4 原文`）+ 单段就地展开/折叠 + `1–4` 快捷键 |
| 评测与验收 | [V1.2 P0 量化评测报告](../backend/reports/v1.2_p0_eval_report.md) · [V1.2 P0 联合验收报告](qa/v1.2_p0_acceptance_report.md) · [V1.2 P0 审计签核报告](qa/v1.2_p0_audit_signoff.md) · [V1.2 P1 量化评测报告](../backend/reports/v1.2_p1_eval_report.md) · [V1.2 P1 Wave 1–2 验收报告](qa/v1.2_p1_wave1_2_acceptance_report.md) · [V1.2 P1 全量验收报告](qa/v1.2_p1_acceptance_report.md) · [V1.2 P1 审计签核报告](qa/v1.2_p1_audit_signoff.md) · [V1.2 全栈代码审查整改签核报告](qa/v1.2_code_review_remediation_signoff.md) · [2026-12 全栈审计整改签核报告](qa/2026-12_audit_remediation_signoff.md) · [2026-12 Phase B-2 收口签核报告](qa/2026-12_phase_b2_signoff.md) · [2026-12 Phase C Wave 1 收口签核报告](qa/2026-12_phase_c1_signoff.md) · [2026-12 Phase C Wave 2 收口签核报告](qa/2026-12_phase_c2_signoff.md) · [2026-12 Phase C Wave 3 收口签核报告](qa/2026-12_phase_c3_signoff.md) · [2026-12 伴读播客与思想织锦 V2 收口签核报告](qa/2026-12_podcast_mindsync_v2_signoff.md) · [2026-12 体验收口、品牌开屏、动效转场与翻译补全签核报告](qa/2026-12_polish_motion_and_translation_signoff.md) |

| 角色或任务 | 推荐阅读顺序 |
| --- | --- |
| 新成员、设计讨论 | 项目上下文 → 02 与 03 的相关链路 → 改造方向及补充版 |
| Web、Android、端侧模型 | [项目 README](../README.md) → 06 → 03 → 02 中的同步章节 |
| API、检索、文档导入 | 02 → 03 → 04 → 05 中的验收范围 |
| 环境维护 | [部署入口](../deploy/README.md) → 05 → 04 → 06 中的验收与交付约定 |

历史文档保留原技术标识及源码行号。现行部署命令以[部署入口](../deploy/README.md)与仓库配置为准。部分历史评测记录和交接材料留在原工作区，文内提及不表示已经迁入 Git。
