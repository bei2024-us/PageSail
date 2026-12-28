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

## Wave J / Migration 021（RLS initPlan、外键/部分/三元组索引与搜索限流）

**正向**：确认 020 完成，备份策略并核对同名索引，在维护窗口用有建扩展权限的角色按事务执行 `backend/migrations/021_rls_initplan_and_query_indexes.sql`。可重复执行：替换函数、按名重建策略，扩展和索引存在则跳过。缺表会跳过对应步骤，补表后重跑；普通建索引期间会阻塞写入。

- `public.readverse_request_device_uuid()` 固定空 `search_path`，显式调用 `pg_catalog.current_setting`。11 表共 43 条策略改用标量子查询以便生成 initPlan；`device_auth` 保留 `device_uuid::text` 和原有三条策略。
- 6 个索引覆盖 `memory_links` 两端外键及设备内反向查询、活跃任务轮询（保留 `idx_background_jobs_worker_poll`）、译文按设备/文档/语言倒序读取及文本 GIN 搜索。新装 `pg_trgm` 优先用 `extensions` schema（`extensions.pg_trgm`），否则用默认 schema；已有扩展按实际位置解析 `gin_trgm_ops`。
- `translations.py` 的 `search_translations` 按更新时间倒序，以 `.limit(min(max(limit * 5, 100), 500))` 取候选，再按文档和锚点去重。重复版本过多时可能不足请求条数。`get_translations` 不加此限制。

**回退**：可独立回退后端。数据库仅移除确认由 021 新建的索引，保留空搜索路径和 `pg_trgm`（其他对象可能依赖）。如需恢复 010、011、012、018、019 的直接调用条件，在确认策略完整后执行下方可选 `DO` 块；仅回退索引时跳过该块。全程保留数据和 RLS。

```sql
begin;
drop index if exists public.idx_memory_links_from_memory_id;
drop index if exists public.idx_memory_links_to_memory_id;
drop index if exists public.idx_memory_links_device_to_memory;
drop index if exists public.idx_background_jobs_active_poll;
drop index if exists public.idx_document_translations_device_doc_lang_updated;
drop index if exists public.idx_document_translations_text_trgm;

do $$
declare
    t text;
    prefix text;
    predicate text;
begin
    foreach t in array array[
        'documents', 'mind_sync_archives', 'document_podcasts', 'device_auth',
        'pending_object_deletions', 'background_jobs', 'document_study_guides',
        'document_translations', 'handwritten_index_cards', 'learning_memories', 'memory_links'
    ] loop
        if to_regclass('public.' || t) is null then continue; end if;
        if t = 'device_auth' then
            prefix := 'device_auth_self_';
            predicate := 'device_uuid::text = public.readverse_request_device_uuid()';
        else
            prefix := t || '_device_';
            predicate := 'device_uuid = public.readverse_request_device_uuid()';
            execute format('alter policy %I on public.%I using (%s)', prefix || 'delete', t, predicate);
        end if;
        execute format('alter policy %I on public.%I using (%s)', prefix || 'select', t, predicate);
        execute format('alter policy %I on public.%I with check (%s)', prefix || 'insert', t, predicate);
        execute format('alter policy %I on public.%I using (%s) with check (%s)',
                       prefix || 'update', t, predicate, predicate);
    end loop;
end $$;
commit;
```

**验证状态**：仓库离线 pytest（`788 passed, 1 warning, 75 subtests passed`）已通过。测试 Supabase（`PageSail`，Postgres `17.12`）已于 2026-12-26 完成实测：连续执行两遍 `021` 确认幂等；`pg_trgm` 安装于 `extensions` schema；`pg_policies` 确认 11 表共 43 条策略全部使用 `( SELECT readverse_request_device_uuid() ...)` initPlan 形式；Security Advisor `0011_function_search_path_mutable` 与 Performance Advisor 2 条 `0001_unindexed_foreign_keys` 均已清零（仅余新空表上的 `0005_unused_index` INFO）；事务内自动回滚实测确认双设备隔离（A/B 各见 1 条、伪造跨设备插入被拒）、`documents` RLS 计划命中 `InitPlan 1`、`enable_seqscan=off` 下 5 条查询分别命中 `idx_document_translations_text_trgm`、`idx_background_jobs_active_poll`、`idx_memory_links_device_to_memory`、`idx_memory_links_from_memory_id`、`idx_memory_links_to_memory_id`；回滚后确认 10 张租户表均为 `0` 行、`device_auth` 保持基线 `6` 行。大规模生产数据下的实际延迟与回退脚本仍待生产维护窗口按需验证。

## Migration 022（跨实例完整性约束、向量代次与事务认领 RPC）

**正向**：确认 021 完成并先核对无重复 `link`/`arxiv_html` 文档及重复活跃 `background_jobs` 后，执行 `backend/migrations/022_integrity_and_worker_guards.sql`。脚本幂等，且前置 `DO` 块在发现重复脏数据时会显式 `RAISE EXCEPTION` 中止（不会静默删数据）。**部署顺序**：须先在目标库应用 `022`，再发布依赖 `active_vector_generation` 与 `claim_background_jobs` 的后端代码；应用层对未执行 `022` 的旧库及离线替身仍保留单进程锁 / 乐观认领优雅降级。

新增对象清单：

| 对象 | 作用与兼容行为 |
| --- | --- |
| `public.documents_device_web_source_url_active` | 覆盖 `document_type in ('link', 'arxiv_html')` 且 `parse_status <> 'deleting'` 的部分唯一索引（保留旧索引名），闭合 `CON-03` 并发导入双写。 |
| `public.idx_background_jobs_one_active_resource` | 约束 `(device_uuid, job_type, resource_id)` 在 `status in ('pending', 'processing')` 且 `resource_id is not null` 时最多 1 条活跃任务（`CON-05`）。 |
| `public.documents.active_vector_generation` | 可空文本列，记录文档当前已发布权威向量代次，支撑多写者发布 fencing（`BE-01`）。旧行均为 `NULL`。 |
| `public.claim_background_jobs(...)` | `SECURITY DEFINER`（固定 `search_path = public`）原子认领 RPC，使用 `FOR UPDATE SKIP LOCKED` 与按设备事务级咨询锁 `pg_advisory_xact_lock`（`BE-02`）。 |

**回退（无数据丢失）**：

```sql
drop function if exists public.claim_background_jobs(text, text[], integer, integer, timestamptz);
drop index if exists public.idx_background_jobs_one_active_resource;
drop index if exists public.documents_device_web_source_url_active;
-- active_vector_generation 为可空增量列，应用回滚期间保留即可，无需 DROP COLUMN
```

**验证状态（2026-12-28 实测）**：已于当前 Supabase 数据库由维护者执行 `022` 并通过隔离测试设备（尾号 `f8a7ff01`）+ `/tmp` 临时 Chroma/SQLite 完成 **20/20** 实测（零付费 API 调用）：
- `documents.active_vector_generation` 列可读写；重复活跃 `arxiv_html` 写入触发 `23505`，首条置为 `deleting` 后同 URL 允许重新插入（`CON-03`）。
- 重复活跃 `background_jobs` 写入触发 `23505`（`idx_background_jobs_one_active_resource`），冲突恢复返回已有活跃 `job_id`（`CON-05`）。
- 双线程并发调用 `claim_next_pending_jobs(..., max_concurrent_per_device=1, limit=5)` 实际命中 `public.claim_background_jobs` RPC（未触发降级告警），同设备两条待处理任务严格仅认领 **1 条**（`status='processing'`, `attempt_count=1`，`BE-02`）。
- 真实 Supabase `active_vector_generation` 联动临时 ChromaDB（本地假向量）：双写者相继写入后 DB 代次与 Chroma 存活分块完全一致；对 `deleting` 文档的陈旧代次认领返回 `deleting_or_missing`（`BE-01`）。
- 本地实时 FastAPI 冒烟：`/health` 200、`/ready` 200（`db_connected: true`）、`/openapi.json` 语音上传含可选 `document_purpose`（`CON-01`）、`deleting` 文档原件签名返回 `404` 且被 `vector-sync/pull-delta` 排除（`BE-04`）、临时 `rate_limit.sqlite3` 为 `wal` 模式（`BE-15`）。
- 清理归零复核：`documents`（`18 → 18`）、`background_jobs`（`7 → 7`）、`device_auth`（`13 → 13`），无清理错误、零残留。

## Migration 023（幂等指纹冲突校验与文档衍生表复合级联外键）

**状态**：已由维护者在 Supabase 执行并完成真库零残留专项验收（2026-12-28）。

**执行前只读孤儿排查 SQL**（在 Supabase SQL Editor 预览是否有无主历史行）：

```sql
select 'document_study_guides' as tbl, count(*) as orphan_count
from public.document_study_guides g
where not exists (select 1 from public.documents d where d.device_uuid = g.device_uuid and d.id = g.doc_id)
union all
select 'document_translations', count(*)
from public.document_translations t
where not exists (select 1 from public.documents d where d.device_uuid = t.device_uuid and d.id = t.doc_id)
union all
select 'handwritten_index_cards', count(*)
from public.handwritten_index_cards c
where not exists (select 1 from public.documents d where d.device_uuid = c.device_uuid and d.id = c.doc_id);
```

**正向**：确认 022 完成并预览上述孤儿计数后，执行 `backend/migrations/023_idempotency_fk_and_device_guards.sql`。脚本幂等，使用 `NOT VALID` + `VALIDATE CONSTRAINT` 缩短表锁时间。应用层对未执行 `023` 的旧库及历史 `NULL` 幂等行保留兼容降级（仅当已存 `idempotency_operation` / `idempotency_fingerprint` 非空且不匹配时返回 `HTTP 409 idempotency_key_conflict`）。

| 对象 | 作用与兼容行为 |
| --- | --- |
| `public.documents.{idempotency_operation,idempotency_fingerprint}` | 记录幂等写入的操作名与规范化参数 SHA-256 指纹（`CON-02`），旧行均为 `NULL`。 |
| `public.document_podcasts.{idempotency_operation,idempotency_fingerprint}` | 同上，覆盖单篇播客生成接口。 |
| `public.documents_device_uuid_id_unique` | `UNIQUE (device_uuid, id)`，作为三张衍生表复合外键前置约束。 |
| `document_study_guides_device_doc_fk` / `document_translations_device_doc_fk` / `handwritten_index_cards_device_doc_fk` | `(device_uuid, doc_id) REFERENCES public.documents(device_uuid, id) ON DELETE CASCADE`（`CON-04`），先清理无主孤儿行再附加校验。 |

**回退（无数据丢失）**：

```sql
alter table if exists public.handwritten_index_cards drop constraint if exists handwritten_index_cards_device_doc_fk;
alter table if exists public.document_translations drop constraint if exists document_translations_device_doc_fk;
alter table if exists public.document_study_guides drop constraint if exists document_study_guides_device_doc_fk;
alter table if exists public.documents drop constraint if exists documents_device_uuid_id_unique;
-- idempotency_operation / idempotency_fingerprint 为可空增量列，应用回滚期间保留即可
```

**验证状态（2026-12-28 实测）**：已于当前 Supabase 数据库完成 **12/12** 真库零残留专项验收（隔离测试设备尾号 `8c4d8334` / `f0bfc7ff` + `/tmp` 临时 Chroma/SQLite，零付费 API 调用）：
- `documents` 与 `document_podcasts` 均存在可查询的 `idempotency_operation` / `idempotency_fingerprint` 列；同 UUID `X-Idempotency-Key` 相同负载重放返回 `201` 且 `doc_id` 相同、指纹落库；不同负载复用同键返回 `409`（`idempotency_key_conflict`，`CON-02`）。
- 孤儿 `document_study_guides` 插入与跨设备 `handwritten_index_cards` 插入均被 Postgres 外键 `23503` 拒绝；删除 `documents` 父行自动级联清除 3 张衍生表全部子行（`CON-04`）。
- 大写带空白 `X-Device-UUID` 规范化为小写 RFC 4122 并写入 `device_auth`；已有文档数据的未绑定 `device_uuid` 首次绑定被拒返回 `403`（`legacy_device_bind_required`，未写 `device_auth`，`BE-09`）。
- 新设备空库调用 `GET /api/v1/mind-sync/latest` 返回 `200` 与 JSON `null`（`RT-02`）。
- 清理归零复核：`documents`（`18 → 18`）、`document_study_guides`（`2 → 2`）、`document_translations`（`32 → 32`）、`handwritten_index_cards`（`0 → 0`）、`document_podcasts`（`1 → 1`）、`device_auth`（`13 → 13`），`cleanup_errors: []`。

### Migration 024：播客可编排与片段级指纹 TTS 缓存（Phase C-1）

对应文件：`backend/migrations/024_podcast_orchestration_and_segment_cache.sql`（幂等可重跑，全表启用 `initPlan` RLS `(select public.readverse_request_device_uuid())`，复合设备作用域外键）。

| 对象 | 作用与约束 |
| --- | --- |
| `public.podcast_episodes` | 统一单篇伴读与 MindSync 多文档播客编排（`scope`、`mode` 6 枚举、`focus_topic`、`target_length`、`density`、`script_engine`、`outline jsonb`、`status` 含 `partial_failed`、`revision` 乐观锁、`options_fingerprint`、`stitched_audio_url`）；含 `unique (device_uuid, id)`。 |
| `public.podcast_audio_assets` | 设备隔离的片段级 WAV 指纹缓存；含 `unique (device_uuid, content_fingerprint)` 与 `unique (device_uuid, id)`。 |
| `public.podcast_segments` | 结构化 JSON 台词唯一权威源；含 `unique (episode_id, position)`、复合外键 `(device_uuid, episode_id) -> podcast_episodes(device_uuid, id) ON DELETE CASCADE` 与 `(device_uuid, audio_asset_id) -> podcast_audio_assets(device_uuid, id) ON DELETE SET NULL`。 |
| `document_podcasts` / `mind_sync_archives` | 仅增量添加可空列 `episode_id uuid`、`options_fingerprint text`，零破坏老表与历史数据。 |

**回退（按逆依赖顺序）**：

```sql
drop table if exists public.podcast_segments;
drop table if exists public.podcast_audio_assets;
drop table if exists public.podcast_episodes;
-- document_podcasts / mind_sync_archives 的新增可空列可保留以便平滑回滚应用
```

**验证状态（2026-12-28 实测）**：已于当前 Supabase 数据库完成 **9/9** 真库零残留专项验收（零付费 API 调用，假 OSS URL 占位）：
- `document_podcasts` 与 `mind_sync_archives` 均存在 `episode_id` / `options_fingerprint` 可空列。
- `podcast_episodes`、`podcast_audio_assets`、`podcast_segments` 写入与指纹缓存检索通过。
- 重复 `(device_uuid, content_fingerprint)` 被 Postgres 唯一约束 `23505`（`podcast_audio_assets_device_fingerprint_unique`）拒绝。
- 跨设备 `episode_id` 与跨设备 `audio_asset_id` 写入均被复合外键 `23503`（`podcast_segments_device_episode_fk` / `podcast_segments_device_asset_fk`）拒绝。
- 删除 `podcast_episodes` 父行自动级联清除 `podcast_segments` 子行（`remaining=0`）。
- 清理归零复核：`podcast_episodes`（`0 → 0`）、`podcast_audio_assets`（`0 → 0`）、`podcast_segments`（`0 → 0`）、`document_podcasts`（`1 → 1`）、`mind_sync_archives`（`1 → 1`）、`documents`（`18 → 18`），`zero_residue_match: true`，`cleanup_errors: []`。

### Migration 025：持久化知识图谱增量表（Phase C-2）

对应文件：`backend/migrations/025_knowledge_graph_tables.sql`（幂等可重跑，依赖 Migration `023` 的 `public.documents_device_uuid_id_unique`，全表启用 `initPlan` RLS `(select public.readverse_request_device_uuid())`，复合设备作用域外键）。

| 对象 | 作用与约束 |
| --- | --- |
| `public.knowledge_nodes` | 持久化知识节点（`node_type`: `concept\|method\|claim\|question\|document`、`source_origin`: `deterministic\|memory\|llm_byok\|user`、`doc_count`/`mention_count`）；含 `unique (device_uuid, id)` 与 `unique (device_uuid, canonical_key)`。 |
| `public.knowledge_aliases` | 节点别名/已确认术语映射；复合外键 `(device_uuid, node_id) -> knowledge_nodes(device_uuid, id) ON DELETE CASCADE`；含 `unique (device_uuid, node_id, normalized_alias)`。 |
| `public.knowledge_mentions` | 节点在文档段落中的锚点提及（对齐 `rvp-*` `paragraph_id`）；复合外键级联至 `knowledge_nodes` 与 `documents`；含 `unique (device_uuid, node_id, doc_id, paragraph_id)`。 |
| `public.knowledge_edges` | 有向语义边（13 种关系含 `contrasts/refutes/contradiction/depends_on/supports/synonym/prerequisite` 等）；防自环 CHECK `source_node_id <> target_node_id`；复合外键级联至 `knowledge_nodes`；含 `unique (device_uuid, source_node_id, target_node_id, relation_type)`。 |
| `public.knowledge_evidence` | 节点或边的可回跳证据锚点（`EvidenceRef`）；CHECK `node_id is not null or edge_id is not null`；复合外键级联至 `knowledge_nodes`/`knowledge_edges`/`documents`；含 `unique (device_uuid, evidence_fingerprint)`。 |

**回退（按逆依赖顺序）**：

```sql
drop table if exists public.knowledge_evidence;
drop table if exists public.knowledge_edges;
drop table if exists public.knowledge_mentions;
drop table if exists public.knowledge_aliases;
drop table if exists public.knowledge_nodes;
```

**验证状态（2026-12-28 实测）**：已于当前 Supabase 数据库由维护者执行 `025` 并完成 **9/9** 真库零残留专项验收（零付费 API 调用）：
- `knowledge_nodes` 写入与 `(device_uuid, canonical_key)` 重复写入触发 Postgres `23505`（`knowledge_nodes_device_canonical_unique`）。
- `knowledge_edges` 自环写入触发 Postgres `23514`（`knowledge_edges_no_self_loop`）。
- 跨设备 `knowledge_mentions` / `knowledge_edges` / `knowledge_evidence` 写入均被复合外键 `23503`（`knowledge_mentions_device_doc_fk`、`knowledge_edges_device_target_fk`、`knowledge_evidence_device_node_fk`）拒绝。
- 多文档删文撤销 `revoke_document_from_knowledge_graph` 实测删除 `doc_1` 仅移除其自身提及（`deleted_mentions=1`）、证据（`deleted_evidence=1`）与文档节点，共享概念节点保留且计数回落（`kept_nodes=1, doc_count=1, mention_count=1`）。
- 清理归零复核：`knowledge_evidence`（`0 → 0`）、`knowledge_edges`（`0 → 0`）、`knowledge_mentions`（`0 → 0`）、`knowledge_aliases`（`0 → 0`）、`knowledge_nodes`（`0 → 0`）、`documents`（`18 → 18`），`zero_residue_match: true`，`cleanup_errors: []`。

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

## Wave P：Compose 部署与探针

1. **旧卷权限**：运行镜像使用 `USER 10001:10001`。若旧 `chroma-data` 卷归 root 所有，先核对 Compose 项目名和 `/data/chroma` 挂载，停止 backend、worker 及其他写入进程，备份卷并记录原属主。用已构建的镜像在同一项目下执行一次：

   ```sh
   docker compose run --rm --no-deps --user 0:0 backend chown -R 10001:10001 /data/chroma
   docker compose run --rm --no-deps backend test -w /data/chroma
   ```

   验证失败时保持停写，核对挂载并按记录恢复权限或还原快照。
2. **存活与就绪**：先单独启动 backend。容器存活探针 `/health` 不访问数据库；生产流量就绪探针用 `/ready`，它实际检查 Supabase 连通性，失败返回 503。启动 worker 前确认 `curl -fsS http://127.0.0.1:8000/ready` 返回 200；Compose 的 `service_healthy` 仅保证存活。
3. **Chroma 单写进程**：`_vectorization_locks` 只在同一 Python 进程内按设备和文档互斥。backend 和 worker 共享卷，`--workers 1` 不能跨容器加锁。启用 `docker compose --profile worker up -d worker` 前，确保只有一个进程写入该卷（包括导入、重建和删除）；`pg_worker` 只将重向量化转入队列。无法隔离其他写入时不要启用该 profile。
