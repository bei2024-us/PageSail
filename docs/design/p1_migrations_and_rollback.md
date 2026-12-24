# PageSail V1.2 P1-1：数据库迁移与 Chroma 回滚

基线 `2710c7c`，分支 `feat/p1-migrations-and-contracts`。**017–020 尚未在真实 PostgreSQL / Supabase 上执行**。本阶段仅有 SQL 静态检查、作用域客户端替身测试和离线 Chroma 演练。`chroma_use_v2_cosine_collection` 默认仍为 `False`，团队确认前不启用。数据库迁移和集合切换可独立发布与回退。

## 正向执行

1. 团队确认维护窗口并暂停相关写入，备份 schema、数据和策略，先在隔离副本验证恢复。核实 001–016、`public.documents`、`public.background_jobs`、`gen_random_uuid()` 和 010 的 `public.readverse_request_device_uuid()` 已就绪。缺表保护会跳过部分步骤，不能仅凭执行成功验收。检查同名对象定义，`IF NOT EXISTS` 不会修正已存在的不同结构。
2. 先运行下方查询并保存原约束。020 会替换所有提到 `job_type` 的 CHECK，包括复合条件；如有超出 012 的自定义约束，暂停并评审。建索引与校验约束可能阻塞写入。
3. 在 `backend/migrations/` 按 **017 -> 018 -> 019 -> 020** 逐文件执行，每份包在独立事务中，遇错回滚当前事务并停止。隔离库再执行一轮验证幂等。核对旧行、索引、默认值、非法枚举拒绝及旧代码读写后再开放写入。

```sql
select conname, pg_get_constraintdef(oid)
from pg_constraint
where conrelid = 'public.background_jobs'::regclass and contype = 'c';
select job_type, count(*) from public.background_jobs group by job_type;
```

| 文件 | 新增结构与兼容行为 |
| --- | --- |
| `017_add_documents_p1_columns.sql` | `documents` 增加 `document_purpose`（study/record）、`indexability_level`（recommended/caution/blocked）、`indexability_override`（默认 false）、`source_object_key`、`source_mime_type`、`source_sha256`、`parser_provider`、`structured_blocks_meta`。除 override 外旧行均为 NULL，不回填。仅对非空哈希按设备建索引，不强制去重。 |
| `018_create_study_guides_and_handwritten_cards.sql` | `document_study_guides` 按设备、文档、版本唯一，存模型、骨架、难点、先修概念和状态。`document_translations` 为 P2 计划 6 预留，按设备、文档、锚点、语言、模型版本唯一。`handwritten_index_cards` 按设备和文档索引，存标题、关键词、摘要、来源；确认与 RAG 授权默认关闭。 |
| `019_create_learning_memories.sql` | `learning_memories` 存类型、来源和溯源、正文、术语对、领域、状态及 RAG 授权（默认关闭）；未归档摘录允许 `source_doc_id` 为空。按设备及类型/状态/更新时间、非空来源文档检索，非空 `client_local_id` 在设备内唯一。`memory_links` 按设备、起点、终点、关系唯一，含备注与状态，任一端删除时级联删除边。 |
| `020_extend_background_jobs_for_worker.sql` | 保留 `document_parse`、`document_podcast`、`mind_sync`，增加 `document_vectorize`、`study_guide`、`handwritten_card`。`worker_id` 和 `next_run_at` 可空，`attempt_count`/`max_attempts` 默认 0/3；轮询索引按 `status, next_run_at, created_at`。不启动 Worker。 |

018/019 五表均有 UUID 主键、`device_uuid`、创建及更新时间（默认 now，后续更新由写方维护）。RLS 的 SELECT/DELETE 用 USING，INSERT 用 WITH CHECK，UPDATE 同时校验旧行和新行，条件均为 `device_uuid = public.readverse_request_device_uuid()`。用两个设备和不绕过 RLS 的角色验证跨设备读、改、删不可见及伪造设备写入失败。能绕过 RLS 的服务角色仍须使用 `scoped_client`。两条记忆外键仅验证 ID 存在，**不验证端点所属设备**；开放写入前必须按当前设备验证两个端点及文档归属，并测试跨设备关联拒绝。

## Wave 3 后端修订（018/019，无新迁移）

`POST /api/v1/memories` 按 `client_local_id` 重放和 `PATCH /api/v1/memories/{memory_id}` 可传 `expected_updated_at`，使用上次读取的 `updated_at`。按 UTC 微秒比较，冲突返回 409，重新读取后再编辑。省略时兼容原请求；该字段不入库、不回传。回退旧后端将失去此检查。

检索时复核设备、确认状态和授权；新向量还需匹配 `memory_updated_at`。旧向量缺少该字段时只能核验当前授权。删文会尝试清理学习指南、解除笔记关联并关闭其索引。运行 `backend/tests/test_learning_memories_and_rag_feedback.py` 和 `backend/tests/test_arxiv_and_study_guides.py` 验证离线行为。索引锁仅覆盖同一进程，跨进程并发及真实数据库与 Chroma 联动仍需隔离环境验证。

## 数据库回退（020 → 019 → 018 → 017）

先停新任务生产者、Worker 及新表写入。优先保留新增表、列、RLS 和数据，回退应用。若已有新类型任务，先隔离队列，确认旧消费者不会处理它们。仅在原约束确认为 012 基线、且无任何新类型记录（包括终态）时执行以下可选 SQL；否则保留扩展约束，不删除或改写任务。异常时执行 `ROLLBACK`。以下不删数据，移除的索引可重跑对应迁移恢复。

```sql
begin;
lock table public.background_jobs in access exclusive mode;
do $$
begin
    if exists (select 1 from public.background_jobs
               where job_type not in ('document_parse', 'document_podcast', 'mind_sync')) then
        raise exception 'P1 job rows remain; keep the expanded CHECK';
    end if;
    alter table public.background_jobs drop constraint if exists background_jobs_job_type_check;
    alter table public.background_jobs add constraint background_jobs_job_type_check
        check (job_type in ('document_parse', 'document_podcast', 'mind_sync'));
end $$;
drop index if exists public.idx_background_jobs_worker_poll;
drop index if exists public.idx_documents_device_source_sha256;
commit;
```

若必须物理还原，另行审批并验证备份和依赖后，依次移除 020 的四个 Worker 列、019 的 `memory_links` 再 `learning_memories`、018 的 `handwritten_index_cards`、`document_translations`、`document_study_guides`，最后移除 017 的两项 CHECK 与八列。禁止用 `CASCADE` 扩大删除范围。回退后验证旧任务入队、文档读写与设备隔离。

## Chroma v2 演练、切换和回退

在 `backend/` 运行。第一条只在临时目录生成两个模拟设备的归一化向量；第二条是以后使用已停写、完整复制的隔离快照的示例。两者都直接复制向量，不调用嵌入服务。

```sh
.venv/bin/python scripts/rehearse_chroma_v2_cutover.py --dry-run
.venv/bin/python scripts/rehearse_chroma_v2_cutover.py \
  --source-path /tmp/pagesail-snapshot --source-collection readverse_chunks_qwen_v4_2048 \
  --target-path /tmp/pagesail-rehearsal --target-collection readverse_chunks_qwen_v4_2048_cosine_v2
```

- [ ] 源集合非空，目标为新集合或空 cosine 集合。持久化客户端打开目录也可能修改文件，所以使用快照。默认保护以 `backend/` 和当前目录解析的配置路径及 `chroma_data`；`--allow-inplace` 可解除目录保护，不能绕过同路径同名拒绝。失败后保留现场，重试使用全新目标。
- [ ] 要求退出码 0、JSON `passed` 和 `rollback_intact` 为 true、`target_space` 为 cosine。核对数量、ID、逐 ID 元数据、正文和向量，以及单位向量查询前 3 名（不足 3 条取全部）的有序 ID。未归一化、并列或近似检索可能导致差异；一次探针不代表真实召回质量。另用代表性查询验证设备和文档范围、召回与延迟。
- [ ] 团队签字后，暂停写入，记录原路径、集合名、开关和快照，补齐增量并复验。核实应用实际持久化路径内有已验收的 v2 集合；仅切开关不会指向另一目录。切换配置、重启并验证读写，保留旧集合和写入变更记录。
- [ ] 回退时停写，将切换后的新增、更新及删除同步回旧集合并核对，恢复原路径和旧集合名，将 `chroma_use_v2_cosine_collection` 设回 `False`，重启后核对数量、ID、设备过滤及样例查询，再恢复写入。保留 v2 供排查。
