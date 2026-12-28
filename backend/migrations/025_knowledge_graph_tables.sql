-- Migration 025: Persistent knowledge graph tables (nodes, aliases, mentions, edges, evidence)
-- Additive and idempotent. Uses initPlan RLS policies and composite device-scoped foreign keys.
-- Depends on Migration 023 (`public.documents_device_uuid_id_unique`).
--
-- Rollback SQL (run in reverse dependency order):
--   drop table if exists public.knowledge_evidence;
--   drop table if exists public.knowledge_edges;
--   drop table if exists public.knowledge_mentions;
--   drop table if exists public.knowledge_aliases;
--   drop table if exists public.knowledge_nodes;

create table if not exists public.knowledge_nodes (
    id uuid primary key default gen_random_uuid(),
    device_uuid text not null,
    canonical_key text not null,
    label text not null,
    node_type text not null default 'concept'
        check (node_type in ('concept', 'method', 'claim', 'question', 'document')),
    summary text not null default '',
    source_origin text not null default 'deterministic'
        check (source_origin in ('deterministic', 'memory', 'llm_byok', 'user')),
    confidence double precision not null default 1.0
        check (confidence >= 0.0 and confidence <= 1.0),
    doc_count integer not null default 0 check (doc_count >= 0),
    mention_count integer not null default 0 check (mention_count >= 0),
    metadata jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

do $$
begin
    if not exists (
        select 1 from pg_constraint
        where conname = 'knowledge_nodes_device_uuid_id_unique'
          and conrelid = 'public.knowledge_nodes'::regclass
    ) then
        alter table public.knowledge_nodes
            add constraint knowledge_nodes_device_uuid_id_unique unique (device_uuid, id);
    end if;

    if not exists (
        select 1 from pg_constraint
        where conname = 'knowledge_nodes_device_canonical_unique'
          and conrelid = 'public.knowledge_nodes'::regclass
    ) then
        alter table public.knowledge_nodes
            add constraint knowledge_nodes_device_canonical_unique unique (device_uuid, canonical_key);
    end if;
end $$;

create index if not exists idx_knowledge_nodes_device_type_updated
    on public.knowledge_nodes (device_uuid, node_type, updated_at desc);

alter table if exists public.knowledge_nodes enable row level security;

drop policy if exists knowledge_nodes_device_select on public.knowledge_nodes;
drop policy if exists knowledge_nodes_device_insert on public.knowledge_nodes;
drop policy if exists knowledge_nodes_device_update on public.knowledge_nodes;
drop policy if exists knowledge_nodes_device_delete on public.knowledge_nodes;

create policy knowledge_nodes_device_select
    on public.knowledge_nodes for select
    using (device_uuid = (select public.readverse_request_device_uuid()));

create policy knowledge_nodes_device_insert
    on public.knowledge_nodes for insert
    with check (device_uuid = (select public.readverse_request_device_uuid()));

create policy knowledge_nodes_device_update
    on public.knowledge_nodes for update
    using (device_uuid = (select public.readverse_request_device_uuid()))
    with check (device_uuid = (select public.readverse_request_device_uuid()));

create policy knowledge_nodes_device_delete
    on public.knowledge_nodes for delete
    using (device_uuid = (select public.readverse_request_device_uuid()));

create table if not exists public.knowledge_aliases (
    id uuid primary key default gen_random_uuid(),
    device_uuid text not null,
    node_id uuid not null,
    alias text not null,
    normalized_alias text not null,
    source_origin text not null default 'deterministic'
        check (source_origin in ('deterministic', 'memory', 'llm_byok', 'user')),
    created_at timestamptz not null default now()
);

do $$
begin
    if not exists (
        select 1 from pg_constraint
        where conname = 'knowledge_aliases_device_node_fk'
          and conrelid = 'public.knowledge_aliases'::regclass
    ) then
        alter table public.knowledge_aliases
            add constraint knowledge_aliases_device_node_fk
            foreign key (device_uuid, node_id)
            references public.knowledge_nodes (device_uuid, id)
            on delete cascade;
    end if;

    if not exists (
        select 1 from pg_constraint
        where conname = 'knowledge_aliases_device_node_norm_unique'
          and conrelid = 'public.knowledge_aliases'::regclass
    ) then
        alter table public.knowledge_aliases
            add constraint knowledge_aliases_device_node_norm_unique
            unique (device_uuid, node_id, normalized_alias);
    end if;
end $$;

create index if not exists idx_knowledge_aliases_device_node
    on public.knowledge_aliases (device_uuid, node_id);

create index if not exists idx_knowledge_aliases_device_norm
    on public.knowledge_aliases (device_uuid, normalized_alias);

alter table if exists public.knowledge_aliases enable row level security;

drop policy if exists knowledge_aliases_device_select on public.knowledge_aliases;
drop policy if exists knowledge_aliases_device_insert on public.knowledge_aliases;
drop policy if exists knowledge_aliases_device_update on public.knowledge_aliases;
drop policy if exists knowledge_aliases_device_delete on public.knowledge_aliases;

create policy knowledge_aliases_device_select
    on public.knowledge_aliases for select
    using (device_uuid = (select public.readverse_request_device_uuid()));

create policy knowledge_aliases_device_insert
    on public.knowledge_aliases for insert
    with check (device_uuid = (select public.readverse_request_device_uuid()));

create policy knowledge_aliases_device_update
    on public.knowledge_aliases for update
    using (device_uuid = (select public.readverse_request_device_uuid()))
    with check (device_uuid = (select public.readverse_request_device_uuid()));

create policy knowledge_aliases_device_delete
    on public.knowledge_aliases for delete
    using (device_uuid = (select public.readverse_request_device_uuid()));

create table if not exists public.knowledge_mentions (
    id uuid primary key default gen_random_uuid(),
    device_uuid text not null,
    node_id uuid not null,
    doc_id uuid not null,
    paragraph_id text not null default '',
    paragraph_index integer check (paragraph_index is null or paragraph_index >= 0),
    snippet text not null default '',
    relevance text not null default '正文命中',
    score double precision not null default 1.0 check (score >= 0.0),
    source_origin text not null default 'deterministic'
        check (source_origin in ('deterministic', 'memory', 'llm_byok', 'user')),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

do $$
begin
    if not exists (
        select 1 from pg_constraint
        where conname = 'knowledge_mentions_device_node_fk'
          and conrelid = 'public.knowledge_mentions'::regclass
    ) then
        alter table public.knowledge_mentions
            add constraint knowledge_mentions_device_node_fk
            foreign key (device_uuid, node_id)
            references public.knowledge_nodes (device_uuid, id)
            on delete cascade;
    end if;

    if not exists (
        select 1 from pg_constraint
        where conname = 'knowledge_mentions_device_doc_fk'
          and conrelid = 'public.knowledge_mentions'::regclass
    ) then
        alter table public.knowledge_mentions
            add constraint knowledge_mentions_device_doc_fk
            foreign key (device_uuid, doc_id)
            references public.documents (device_uuid, id)
            on delete cascade;
    end if;

    if not exists (
        select 1 from pg_constraint
        where conname = 'knowledge_mentions_device_node_doc_para_unique'
          and conrelid = 'public.knowledge_mentions'::regclass
    ) then
        alter table public.knowledge_mentions
            add constraint knowledge_mentions_device_node_doc_para_unique
            unique (device_uuid, node_id, doc_id, paragraph_id);
    end if;
end $$;

create index if not exists idx_knowledge_mentions_device_doc
    on public.knowledge_mentions (device_uuid, doc_id);

create index if not exists idx_knowledge_mentions_device_node
    on public.knowledge_mentions (device_uuid, node_id);

alter table if exists public.knowledge_mentions enable row level security;

drop policy if exists knowledge_mentions_device_select on public.knowledge_mentions;
drop policy if exists knowledge_mentions_device_insert on public.knowledge_mentions;
drop policy if exists knowledge_mentions_device_update on public.knowledge_mentions;
drop policy if exists knowledge_mentions_device_delete on public.knowledge_mentions;

create policy knowledge_mentions_device_select
    on public.knowledge_mentions for select
    using (device_uuid = (select public.readverse_request_device_uuid()));

create policy knowledge_mentions_device_insert
    on public.knowledge_mentions for insert
    with check (device_uuid = (select public.readverse_request_device_uuid()));

create policy knowledge_mentions_device_update
    on public.knowledge_mentions for update
    using (device_uuid = (select public.readverse_request_device_uuid()))
    with check (device_uuid = (select public.readverse_request_device_uuid()));

create policy knowledge_mentions_device_delete
    on public.knowledge_mentions for delete
    using (device_uuid = (select public.readverse_request_device_uuid()));

create table if not exists public.knowledge_edges (
    id uuid primary key default gen_random_uuid(),
    device_uuid text not null,
    source_node_id uuid not null,
    target_node_id uuid not null,
    relation_type text not null default 'related'
        check (relation_type in (
            'describes', 'depends_on', 'supports', 'refutes', 'contrasts',
            'evolves', 'cites', 'answers', 'related', 'synonym',
            'application', 'contradiction', 'prerequisite'
        )),
    weight double precision not null default 0.5
        check (weight >= 0.0 and weight <= 1.0),
    confidence double precision not null default 1.0
        check (confidence >= 0.0 and confidence <= 1.0),
    source_origin text not null default 'deterministic'
        check (source_origin in ('deterministic', 'memory', 'llm_byok', 'user')),
    rationale text not null default '',
    metadata jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

do $$
begin
    if not exists (
        select 1 from pg_constraint
        where conname = 'knowledge_edges_no_self_loop'
          and conrelid = 'public.knowledge_edges'::regclass
    ) then
        alter table public.knowledge_edges
            add constraint knowledge_edges_no_self_loop
            check (source_node_id <> target_node_id);
    end if;

    if not exists (
        select 1 from pg_constraint
        where conname = 'knowledge_edges_device_uuid_id_unique'
          and conrelid = 'public.knowledge_edges'::regclass
    ) then
        alter table public.knowledge_edges
            add constraint knowledge_edges_device_uuid_id_unique unique (device_uuid, id);
    end if;

    if not exists (
        select 1 from pg_constraint
        where conname = 'knowledge_edges_device_triple_unique'
          and conrelid = 'public.knowledge_edges'::regclass
    ) then
        alter table public.knowledge_edges
            add constraint knowledge_edges_device_triple_unique
            unique (device_uuid, source_node_id, target_node_id, relation_type);
    end if;

    if not exists (
        select 1 from pg_constraint
        where conname = 'knowledge_edges_device_source_fk'
          and conrelid = 'public.knowledge_edges'::regclass
    ) then
        alter table public.knowledge_edges
            add constraint knowledge_edges_device_source_fk
            foreign key (device_uuid, source_node_id)
            references public.knowledge_nodes (device_uuid, id)
            on delete cascade;
    end if;

    if not exists (
        select 1 from pg_constraint
        where conname = 'knowledge_edges_device_target_fk'
          and conrelid = 'public.knowledge_edges'::regclass
    ) then
        alter table public.knowledge_edges
            add constraint knowledge_edges_device_target_fk
            foreign key (device_uuid, target_node_id)
            references public.knowledge_nodes (device_uuid, id)
            on delete cascade;
    end if;
end $$;

create index if not exists idx_knowledge_edges_device_source
    on public.knowledge_edges (device_uuid, source_node_id);

create index if not exists idx_knowledge_edges_device_target
    on public.knowledge_edges (device_uuid, target_node_id);

create index if not exists idx_knowledge_edges_device_relation
    on public.knowledge_edges (device_uuid, relation_type);

alter table if exists public.knowledge_edges enable row level security;

drop policy if exists knowledge_edges_device_select on public.knowledge_edges;
drop policy if exists knowledge_edges_device_insert on public.knowledge_edges;
drop policy if exists knowledge_edges_device_update on public.knowledge_edges;
drop policy if exists knowledge_edges_device_delete on public.knowledge_edges;

create policy knowledge_edges_device_select
    on public.knowledge_edges for select
    using (device_uuid = (select public.readverse_request_device_uuid()));

create policy knowledge_edges_device_insert
    on public.knowledge_edges for insert
    with check (device_uuid = (select public.readverse_request_device_uuid()));

create policy knowledge_edges_device_update
    on public.knowledge_edges for update
    using (device_uuid = (select public.readverse_request_device_uuid()))
    with check (device_uuid = (select public.readverse_request_device_uuid()));

create policy knowledge_edges_device_delete
    on public.knowledge_edges for delete
    using (device_uuid = (select public.readverse_request_device_uuid()));

create table if not exists public.knowledge_evidence (
    id uuid primary key default gen_random_uuid(),
    device_uuid text not null,
    node_id uuid,
    edge_id uuid,
    doc_id uuid,
    source_kind text not null default 'document'
        check (source_kind in ('document', 'memory', 'translation', 'handwritten_card')),
    doc_title text not null default '',
    paragraph_id text,
    paragraph_index integer check (paragraph_index is null or paragraph_index >= 0),
    snippet text not null default '',
    confidence double precision not null default 1.0
        check (confidence >= 0.0 and confidence <= 1.0),
    evidence_fingerprint text not null,
    created_at timestamptz not null default now()
);

do $$
begin
    if not exists (
        select 1 from pg_constraint
        where conname = 'knowledge_evidence_target_present'
          and conrelid = 'public.knowledge_evidence'::regclass
    ) then
        alter table public.knowledge_evidence
            add constraint knowledge_evidence_target_present
            check (node_id is not null or edge_id is not null);
    end if;

    if not exists (
        select 1 from pg_constraint
        where conname = 'knowledge_evidence_device_node_fk'
          and conrelid = 'public.knowledge_evidence'::regclass
    ) then
        alter table public.knowledge_evidence
            add constraint knowledge_evidence_device_node_fk
            foreign key (device_uuid, node_id)
            references public.knowledge_nodes (device_uuid, id)
            on delete cascade;
    end if;

    if not exists (
        select 1 from pg_constraint
        where conname = 'knowledge_evidence_device_edge_fk'
          and conrelid = 'public.knowledge_evidence'::regclass
    ) then
        alter table public.knowledge_evidence
            add constraint knowledge_evidence_device_edge_fk
            foreign key (device_uuid, edge_id)
            references public.knowledge_edges (device_uuid, id)
            on delete cascade;
    end if;

    if not exists (
        select 1 from pg_constraint
        where conname = 'knowledge_evidence_device_doc_fk'
          and conrelid = 'public.knowledge_evidence'::regclass
    ) then
        alter table public.knowledge_evidence
            add constraint knowledge_evidence_device_doc_fk
            foreign key (device_uuid, doc_id)
            references public.documents (device_uuid, id)
            on delete cascade;
    end if;

    if not exists (
        select 1 from pg_constraint
        where conname = 'knowledge_evidence_device_fp_unique'
          and conrelid = 'public.knowledge_evidence'::regclass
    ) then
        alter table public.knowledge_evidence
            add constraint knowledge_evidence_device_fp_unique
            unique (device_uuid, evidence_fingerprint);
    end if;
end $$;

create index if not exists idx_knowledge_evidence_device_node
    on public.knowledge_evidence (device_uuid, node_id)
    where node_id is not null;

create index if not exists idx_knowledge_evidence_device_edge
    on public.knowledge_evidence (device_uuid, edge_id)
    where edge_id is not null;

create index if not exists idx_knowledge_evidence_device_doc
    on public.knowledge_evidence (device_uuid, doc_id)
    where doc_id is not null;

alter table if exists public.knowledge_evidence enable row level security;

drop policy if exists knowledge_evidence_device_select on public.knowledge_evidence;
drop policy if exists knowledge_evidence_device_insert on public.knowledge_evidence;
drop policy if exists knowledge_evidence_device_update on public.knowledge_evidence;
drop policy if exists knowledge_evidence_device_delete on public.knowledge_evidence;

create policy knowledge_evidence_device_select
    on public.knowledge_evidence for select
    using (device_uuid = (select public.readverse_request_device_uuid()));

create policy knowledge_evidence_device_insert
    on public.knowledge_evidence for insert
    with check (device_uuid = (select public.readverse_request_device_uuid()));

create policy knowledge_evidence_device_update
    on public.knowledge_evidence for update
    using (device_uuid = (select public.readverse_request_device_uuid()))
    with check (device_uuid = (select public.readverse_request_device_uuid()));

create policy knowledge_evidence_device_delete
    on public.knowledge_evidence for delete
    using (device_uuid = (select public.readverse_request_device_uuid()));
