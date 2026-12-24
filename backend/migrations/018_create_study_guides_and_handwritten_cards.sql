create table if not exists public.document_study_guides (
    id uuid primary key default gen_random_uuid(),
    device_uuid text not null,
    doc_id uuid not null,
    guide_version text not null default 'v1',
    model_name text,
    skeleton jsonb not null default '[]'::jsonb,
    difficulty_items jsonb not null default '[]'::jsonb,
    prerequisite_concepts jsonb not null default '[]'::jsonb,
    status text not null default 'ready' check (status in ('pending', 'processing', 'ready', 'failed')),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create unique index if not exists idx_document_study_guides_device_doc_ver
    on public.document_study_guides (device_uuid, doc_id, guide_version);

alter table if exists public.document_study_guides enable row level security;

drop policy if exists document_study_guides_device_select on public.document_study_guides;
drop policy if exists document_study_guides_device_insert on public.document_study_guides;
drop policy if exists document_study_guides_device_update on public.document_study_guides;
drop policy if exists document_study_guides_device_delete on public.document_study_guides;

create policy document_study_guides_device_select
    on public.document_study_guides for select
    using (device_uuid = public.readverse_request_device_uuid());

create policy document_study_guides_device_insert
    on public.document_study_guides for insert
    with check (device_uuid = public.readverse_request_device_uuid());

create policy document_study_guides_device_update
    on public.document_study_guides for update
    using (device_uuid = public.readverse_request_device_uuid())
    with check (device_uuid = public.readverse_request_device_uuid());

create policy document_study_guides_device_delete
    on public.document_study_guides for delete
    using (device_uuid = public.readverse_request_device_uuid());

-- Reserved for P2 Plan 6.
create table if not exists public.document_translations (
    id uuid primary key default gen_random_uuid(),
    device_uuid text not null,
    doc_id uuid not null,
    anchor_id text not null,
    target_lang text not null,
    model_version text not null default '',
    translated_text text not null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create unique index if not exists idx_document_translations_device_doc_anchor_lang_ver
    on public.document_translations (device_uuid, doc_id, anchor_id, target_lang, model_version);

alter table if exists public.document_translations enable row level security;

drop policy if exists document_translations_device_select on public.document_translations;
drop policy if exists document_translations_device_insert on public.document_translations;
drop policy if exists document_translations_device_update on public.document_translations;
drop policy if exists document_translations_device_delete on public.document_translations;

create policy document_translations_device_select
    on public.document_translations for select
    using (device_uuid = public.readverse_request_device_uuid());

create policy document_translations_device_insert
    on public.document_translations for insert
    with check (device_uuid = public.readverse_request_device_uuid());

create policy document_translations_device_update
    on public.document_translations for update
    using (device_uuid = public.readverse_request_device_uuid())
    with check (device_uuid = public.readverse_request_device_uuid());

create policy document_translations_device_delete
    on public.document_translations for delete
    using (device_uuid = public.readverse_request_device_uuid());

create table if not exists public.handwritten_index_cards (
    id uuid primary key default gen_random_uuid(),
    device_uuid text not null,
    doc_id uuid not null,
    title text not null,
    keywords text[] not null default '{}'::text[],
    summary text not null default '',
    source_origin text not null default 'user_note' check (source_origin in ('user_note', 'ai_verified_note')),
    confirmed boolean not null default false,
    allow_rag_index boolean not null default false,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists idx_handwritten_index_cards_device_doc
    on public.handwritten_index_cards (device_uuid, doc_id);

alter table if exists public.handwritten_index_cards enable row level security;

drop policy if exists handwritten_index_cards_device_select on public.handwritten_index_cards;
drop policy if exists handwritten_index_cards_device_insert on public.handwritten_index_cards;
drop policy if exists handwritten_index_cards_device_update on public.handwritten_index_cards;
drop policy if exists handwritten_index_cards_device_delete on public.handwritten_index_cards;

create policy handwritten_index_cards_device_select
    on public.handwritten_index_cards for select
    using (device_uuid = public.readverse_request_device_uuid());

create policy handwritten_index_cards_device_insert
    on public.handwritten_index_cards for insert
    with check (device_uuid = public.readverse_request_device_uuid());

create policy handwritten_index_cards_device_update
    on public.handwritten_index_cards for update
    using (device_uuid = public.readverse_request_device_uuid())
    with check (device_uuid = public.readverse_request_device_uuid());

create policy handwritten_index_cards_device_delete
    on public.handwritten_index_cards for delete
    using (device_uuid = public.readverse_request_device_uuid());
