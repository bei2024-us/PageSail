-- Migration 026: Podcast & Mind Sync V2 document digests cache and episode preset/review columns
-- Additive and idempotent. Uses initPlan RLS policies and composite device-scoped foreign keys.
-- Depends on Migration 023 (`public.documents_device_uuid_id_unique`) and Migration 024 (`public.podcast_episodes`).
--
-- Rollback SQL (run after rolling back app code; keeps legacy data safe):
--   drop table if exists public.document_digests;
--   alter table if exists public.podcast_episodes drop constraint if exists podcast_episodes_host_mode_check;
--   alter table if exists public.podcast_episodes drop column if exists review_meta;
--   alter table if exists public.podcast_episodes drop column if exists preset_name;
--   alter table if exists public.podcast_episodes drop column if exists preset_id;
--   alter table if exists public.podcast_episodes drop column if exists host_mode;
--   -- Note: before restoring narrower script_engine/status CHECK constraints, verify no rows use new V2 values.

create table if not exists public.document_digests (
    id uuid primary key default gen_random_uuid(),
    device_uuid text not null,
    doc_id uuid not null,
    content_hash text not null,
    digest_version integer not null default 1 check (digest_version >= 1),
    one_liner text not null default '',
    core_claims jsonb not null default '[]'::jsonb,
    key_evidence jsonb not null default '[]'::jsonb,
    tensions jsonb not null default '[]'::jsonb,
    paragraph_refs jsonb not null default '[]'::jsonb,
    token_estimate integer not null default 0 check (token_estimate >= 0),
    model_label text not null default '',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

do $$
begin
    if not exists (
        select 1 from pg_constraint
        where conname = 'document_digests_device_doc_hash_ver_unique'
          and conrelid = 'public.document_digests'::regclass
    ) then
        alter table public.document_digests
            add constraint document_digests_device_doc_hash_ver_unique
            unique (device_uuid, doc_id, content_hash, digest_version);
    end if;

    if not exists (
        select 1 from pg_constraint
        where conname = 'document_digests_device_doc_fk'
          and conrelid = 'public.document_digests'::regclass
    ) then
        alter table public.document_digests
            add constraint document_digests_device_doc_fk
            foreign key (device_uuid, doc_id)
            references public.documents (device_uuid, id)
            on delete cascade;
    end if;
end $$;

create index if not exists idx_document_digests_device_doc_updated
    on public.document_digests (device_uuid, doc_id, updated_at desc);

alter table if exists public.document_digests enable row level security;

drop policy if exists document_digests_device_select on public.document_digests;
drop policy if exists document_digests_device_insert on public.document_digests;
drop policy if exists document_digests_device_update on public.document_digests;
drop policy if exists document_digests_device_delete on public.document_digests;

create policy document_digests_device_select
    on public.document_digests for select
    using (device_uuid = (select public.readverse_request_device_uuid()));

create policy document_digests_device_insert
    on public.document_digests for insert
    with check (device_uuid = (select public.readverse_request_device_uuid()));

create policy document_digests_device_update
    on public.document_digests for update
    using (device_uuid = (select public.readverse_request_device_uuid()))
    with check (device_uuid = (select public.readverse_request_device_uuid()));

create policy document_digests_device_delete
    on public.document_digests for delete
    using (device_uuid = (select public.readverse_request_device_uuid()));

-- Additive extensions on public.podcast_episodes for solo/dual hosts, presets, planning state, and multi-AI review metadata.
alter table if exists public.podcast_episodes
    add column if not exists host_mode text not null default 'solo',
    add column if not exists preset_id text not null default '',
    add column if not exists preset_name text not null default '',
    add column if not exists review_meta jsonb not null default '{}'::jsonb;

do $$
declare
    rec record;
begin
    if to_regclass('public.podcast_episodes') is null then
        return;
    end if;

    if not exists (
        select 1 from pg_constraint
        where conname = 'podcast_episodes_host_mode_check'
          and conrelid = 'public.podcast_episodes'::regclass
    ) then
        alter table public.podcast_episodes
            add constraint podcast_episodes_host_mode_check
            check (host_mode in ('solo', 'dual'));
    end if;

    -- Replace any auto-named or existing CHECK constraints on script_engine.
    for rec in
        select conname
        from pg_constraint
        where conrelid = 'public.podcast_episodes'::regclass
          and contype = 'c'
          and pg_get_constraintdef(oid) like '%script_engine%'
          and conname <> 'podcast_episodes_script_engine_check'
    loop
        execute format('alter table public.podcast_episodes drop constraint %I', rec.conname);
    end loop;

    alter table public.podcast_episodes
        drop constraint if exists podcast_episodes_script_engine_check;
    alter table public.podcast_episodes
        add constraint podcast_episodes_script_engine_check
        check (script_engine in (
            'llm_byok',
            'llm_platform',
            'llm_byok_reviewed',
            'llm_platform_reviewed',
            'deterministic',
            'user_edited'
        ));

    -- Replace any auto-named or existing CHECK constraints on status.
    for rec in
        select conname
        from pg_constraint
        where conrelid = 'public.podcast_episodes'::regclass
          and contype = 'c'
          and pg_get_constraintdef(oid) like '%status%'
          and conname <> 'podcast_episodes_status_check'
    loop
        execute format('alter table public.podcast_episodes drop constraint %I', rec.conname);
    end loop;

    alter table public.podcast_episodes
        drop constraint if exists podcast_episodes_status_check;
    alter table public.podcast_episodes
        add constraint podcast_episodes_status_check
        check (status in ('draft', 'planning', 'synthesizing', 'ready', 'partial_failed', 'failed'));
end $$;
