create table if not exists public.learning_memories (
    id uuid primary key default gen_random_uuid(),
    device_uuid text not null,
    memory_type text not null check (memory_type in ('annotation', 'note', 'excerpt', 'confirmed_term', 'association')),
    source_origin text not null default 'user_note' check (source_origin in ('original_doc', 'user_note', 'ai_verified_note')),
    source_doc_id uuid,
    source_anchor_id text,
    source_unarchived boolean not null default false,
    source_provenance jsonb not null default '{}'::jsonb,
    content text not null default '',
    term_left text,
    term_right text,
    domain text,
    status text not null default 'confirmed' check (status in ('draft', 'confirmed', 'revoked')),
    allow_rag_index boolean not null default false,
    client_local_id text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists idx_learning_memories_device_type_status_updated
    on public.learning_memories (device_uuid, memory_type, status, updated_at desc);

create index if not exists idx_learning_memories_device_source_doc
    on public.learning_memories (device_uuid, source_doc_id) where source_doc_id is not null;

create unique index if not exists idx_learning_memories_device_client_local_id
    on public.learning_memories (device_uuid, client_local_id) where client_local_id is not null;

alter table if exists public.learning_memories enable row level security;

drop policy if exists learning_memories_device_select on public.learning_memories;
drop policy if exists learning_memories_device_insert on public.learning_memories;
drop policy if exists learning_memories_device_update on public.learning_memories;
drop policy if exists learning_memories_device_delete on public.learning_memories;

create policy learning_memories_device_select
    on public.learning_memories for select
    using (device_uuid = public.readverse_request_device_uuid());

create policy learning_memories_device_insert
    on public.learning_memories for insert
    with check (device_uuid = public.readverse_request_device_uuid());

create policy learning_memories_device_update
    on public.learning_memories for update
    using (device_uuid = public.readverse_request_device_uuid())
    with check (device_uuid = public.readverse_request_device_uuid());

create policy learning_memories_device_delete
    on public.learning_memories for delete
    using (device_uuid = public.readverse_request_device_uuid());

create table if not exists public.memory_links (
    id uuid primary key default gen_random_uuid(),
    device_uuid text not null,
    from_memory_id uuid not null references public.learning_memories(id) on delete cascade,
    to_memory_id uuid not null references public.learning_memories(id) on delete cascade,
    relation_type text not null default 'related'
        check (relation_type in ('related', 'synonym', 'application', 'contradiction', 'prerequisite')),
    note text,
    status text not null default 'confirmed' check (status in ('confirmed', 'revoked')),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create unique index if not exists idx_memory_links_device_edge
    on public.memory_links (device_uuid, from_memory_id, to_memory_id, relation_type);

alter table if exists public.memory_links enable row level security;

drop policy if exists memory_links_device_select on public.memory_links;
drop policy if exists memory_links_device_insert on public.memory_links;
drop policy if exists memory_links_device_update on public.memory_links;
drop policy if exists memory_links_device_delete on public.memory_links;

create policy memory_links_device_select
    on public.memory_links for select
    using (device_uuid = public.readverse_request_device_uuid());

create policy memory_links_device_insert
    on public.memory_links for insert
    with check (device_uuid = public.readverse_request_device_uuid());

create policy memory_links_device_update
    on public.memory_links for update
    using (device_uuid = public.readverse_request_device_uuid())
    with check (device_uuid = public.readverse_request_device_uuid());

create policy memory_links_device_delete
    on public.memory_links for delete
    using (device_uuid = public.readverse_request_device_uuid());
