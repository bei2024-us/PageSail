-- Migration 024: Configurable podcast orchestration and segment-level TTS audio cache
-- Additive and idempotent. Uses initPlan RLS policies and composite device-scoped foreign keys.
--
-- Rollback SQL (run in reverse dependency order; nullable legacy columns can stay for rolling rollback):
--   drop table if exists public.podcast_segments;
--   drop table if exists public.podcast_audio_assets;
--   drop table if exists public.podcast_episodes;
--   -- Optional column cleanup after rolling back app code:
--   -- alter table if exists public.document_podcasts drop column if exists episode_id, drop column if exists options_fingerprint;
--   -- alter table if exists public.mind_sync_archives drop column if exists episode_id, drop column if exists options_fingerprint;

create table if not exists public.podcast_episodes (
    id uuid primary key default gen_random_uuid(),
    device_uuid text not null,
    scope text not null check (scope in ('single_doc', 'mind_sync')),
    source_doc_ids jsonb not null default '[]'::jsonb,
    legacy_document_podcast_id uuid,
    legacy_mind_sync_archive_id uuid,
    mode text not null default 'overview'
        check (mode in ('overview', 'deep_dive', 'debate', 'qa', 'review', 'compare')),
    focus_topic text not null default '',
    target_length text not null default 'medium'
        check (target_length in ('short', 'medium', 'long')),
    density text not null default 'balanced'
        check (density in ('relaxed', 'balanced', 'dense')),
    host_a text not null default 'Cherry',
    host_b text not null default 'Ethan',
    speech_rate text not null default 'normal'
        check (speech_rate in ('slow', 'normal', 'fast')),
    script_engine text not null default 'deterministic'
        check (script_engine in ('llm_byok', 'deterministic', 'user_edited')),
    fallback_reason text,
    theme text not null default '',
    outline jsonb not null default '[]'::jsonb,
    status text not null default 'draft'
        check (status in ('draft', 'synthesizing', 'ready', 'partial_failed', 'failed')),
    revision integer not null default 1 check (revision >= 1),
    options_fingerprint text not null default '',
    stitched_audio_url text not null default '',
    duration_sec integer not null default 0 check (duration_sec >= 0),
    progress_sec integer not null default 0 check (progress_sec >= 0),
    error_code text,
    error_message text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

do $$
begin
    if not exists (
        select 1 from pg_constraint
        where conname = 'podcast_episodes_device_uuid_id_unique'
          and conrelid = 'public.podcast_episodes'::regclass
    ) then
        alter table public.podcast_episodes
            add constraint podcast_episodes_device_uuid_id_unique unique (device_uuid, id);
    end if;
end $$;

create index if not exists idx_podcast_episodes_device_scope_updated
    on public.podcast_episodes (device_uuid, scope, updated_at desc);

create index if not exists idx_podcast_episodes_device_options_fp
    on public.podcast_episodes (device_uuid, options_fingerprint);

create index if not exists idx_podcast_episodes_device_legacy_doc_podcast
    on public.podcast_episodes (device_uuid, legacy_document_podcast_id)
    where legacy_document_podcast_id is not null;

create index if not exists idx_podcast_episodes_device_legacy_mind_sync
    on public.podcast_episodes (device_uuid, legacy_mind_sync_archive_id)
    where legacy_mind_sync_archive_id is not null;

alter table if exists public.podcast_episodes enable row level security;

drop policy if exists podcast_episodes_device_select on public.podcast_episodes;
drop policy if exists podcast_episodes_device_insert on public.podcast_episodes;
drop policy if exists podcast_episodes_device_update on public.podcast_episodes;
drop policy if exists podcast_episodes_device_delete on public.podcast_episodes;

create policy podcast_episodes_device_select
    on public.podcast_episodes for select
    using (device_uuid = (select public.readverse_request_device_uuid()));

create policy podcast_episodes_device_insert
    on public.podcast_episodes for insert
    with check (device_uuid = (select public.readverse_request_device_uuid()));

create policy podcast_episodes_device_update
    on public.podcast_episodes for update
    using (device_uuid = (select public.readverse_request_device_uuid()))
    with check (device_uuid = (select public.readverse_request_device_uuid()));

create policy podcast_episodes_device_delete
    on public.podcast_episodes for delete
    using (device_uuid = (select public.readverse_request_device_uuid()));

create table if not exists public.podcast_audio_assets (
    id uuid primary key default gen_random_uuid(),
    device_uuid text not null,
    content_fingerprint text not null,
    voice text not null,
    speech_rate text not null default 'normal'
        check (speech_rate in ('slow', 'normal', 'fast')),
    audio_url text not null,
    duration_ms integer not null default 0 check (duration_ms >= 0),
    byte_size integer not null default 0 check (byte_size >= 0),
    created_at timestamptz not null default now(),
    last_used_at timestamptz not null default now()
);

do $$
begin
    if not exists (
        select 1 from pg_constraint
        where conname = 'podcast_audio_assets_device_fingerprint_unique'
          and conrelid = 'public.podcast_audio_assets'::regclass
    ) then
        alter table public.podcast_audio_assets
            add constraint podcast_audio_assets_device_fingerprint_unique unique (device_uuid, content_fingerprint);
    end if;

    if not exists (
        select 1 from pg_constraint
        where conname = 'podcast_audio_assets_device_uuid_id_unique'
          and conrelid = 'public.podcast_audio_assets'::regclass
    ) then
        alter table public.podcast_audio_assets
            add constraint podcast_audio_assets_device_uuid_id_unique unique (device_uuid, id);
    end if;
end $$;

alter table if exists public.podcast_audio_assets enable row level security;

drop policy if exists podcast_audio_assets_device_select on public.podcast_audio_assets;
drop policy if exists podcast_audio_assets_device_insert on public.podcast_audio_assets;
drop policy if exists podcast_audio_assets_device_update on public.podcast_audio_assets;
drop policy if exists podcast_audio_assets_device_delete on public.podcast_audio_assets;

create policy podcast_audio_assets_device_select
    on public.podcast_audio_assets for select
    using (device_uuid = (select public.readverse_request_device_uuid()));

create policy podcast_audio_assets_device_insert
    on public.podcast_audio_assets for insert
    with check (device_uuid = (select public.readverse_request_device_uuid()));

create policy podcast_audio_assets_device_update
    on public.podcast_audio_assets for update
    using (device_uuid = (select public.readverse_request_device_uuid()))
    with check (device_uuid = (select public.readverse_request_device_uuid()));

create policy podcast_audio_assets_device_delete
    on public.podcast_audio_assets for delete
    using (device_uuid = (select public.readverse_request_device_uuid()));

create table if not exists public.podcast_segments (
    id uuid primary key default gen_random_uuid(),
    episode_id uuid not null,
    device_uuid text not null,
    position integer not null check (position >= 0),
    section_title text not null default '',
    speaker text not null check (speaker in ('主持人A', '主持人B')),
    voice text not null,
    speech_rate text not null default 'normal'
        check (speech_rate in ('slow', 'normal', 'fast')),
    text text not null,
    evidence_refs jsonb not null default '[]'::jsonb,
    content_fingerprint text not null,
    status text not null default 'pending'
        check (status in ('pending', 'synthesizing', 'ready', 'failed')),
    audio_asset_id uuid,
    duration_ms integer not null default 0 check (duration_ms >= 0),
    start_ms integer,
    end_ms integer,
    error_code text,
    error_message text,
    updated_at timestamptz not null default now()
);

do $$
begin
    if not exists (
        select 1 from pg_constraint
        where conname = 'podcast_segments_device_episode_fk'
          and conrelid = 'public.podcast_segments'::regclass
    ) then
        alter table public.podcast_segments
            add constraint podcast_segments_device_episode_fk
            foreign key (device_uuid, episode_id)
            references public.podcast_episodes (device_uuid, id)
            on delete cascade;
    end if;

    if not exists (
        select 1 from pg_constraint
        where conname = 'podcast_segments_device_asset_fk'
          and conrelid = 'public.podcast_segments'::regclass
    ) then
        alter table public.podcast_segments
            add constraint podcast_segments_device_asset_fk
            foreign key (device_uuid, audio_asset_id)
            references public.podcast_audio_assets (device_uuid, id)
            on delete set null;
    end if;
end $$;

create unique index if not exists idx_podcast_segments_episode_position
    on public.podcast_segments (episode_id, position);

create index if not exists idx_podcast_segments_device_episode_status
    on public.podcast_segments (device_uuid, episode_id, status);

create index if not exists idx_podcast_segments_device_audio_asset
    on public.podcast_segments (device_uuid, audio_asset_id)
    where audio_asset_id is not null;

alter table if exists public.podcast_segments enable row level security;

drop policy if exists podcast_segments_device_select on public.podcast_segments;
drop policy if exists podcast_segments_device_insert on public.podcast_segments;
drop policy if exists podcast_segments_device_update on public.podcast_segments;
drop policy if exists podcast_segments_device_delete on public.podcast_segments;

create policy podcast_segments_device_select
    on public.podcast_segments for select
    using (device_uuid = (select public.readverse_request_device_uuid()));

create policy podcast_segments_device_insert
    on public.podcast_segments for insert
    with check (device_uuid = (select public.readverse_request_device_uuid()));

create policy podcast_segments_device_update
    on public.podcast_segments for update
    using (device_uuid = (select public.readverse_request_device_uuid()))
    with check (device_uuid = (select public.readverse_request_device_uuid()));

create policy podcast_segments_device_delete
    on public.podcast_segments for delete
    using (device_uuid = (select public.readverse_request_device_uuid()));

-- Additive nullable columns on legacy tables for seamless dual-path linkage and options fingerprint checks.
alter table if exists public.document_podcasts
    add column if not exists episode_id uuid,
    add column if not exists options_fingerprint text;

alter table if exists public.mind_sync_archives
    add column if not exists episode_id uuid,
    add column if not exists options_fingerprint text;
