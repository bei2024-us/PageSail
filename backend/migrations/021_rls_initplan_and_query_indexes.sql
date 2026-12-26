-- Wave J: keep the claim lookup independent of the caller's search path.
create or replace function public.readverse_request_device_uuid()
returns text
language sql
stable
set search_path = ''
as $$
    select nullif(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb ->> 'device_uuid'
$$;

-- Scalar subqueries allow PostgreSQL to evaluate the claim once per initPlan.
do $$
begin
    if to_regclass('public.documents') is not null then
        drop policy if exists documents_device_select on public.documents;
        create policy documents_device_select on public.documents for select
            using (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists documents_device_insert on public.documents;
        create policy documents_device_insert on public.documents for insert
            with check (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists documents_device_update on public.documents;
        create policy documents_device_update on public.documents for update
            using (device_uuid = (select public.readverse_request_device_uuid()))
            with check (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists documents_device_delete on public.documents;
        create policy documents_device_delete on public.documents for delete
            using (device_uuid = (select public.readverse_request_device_uuid()));
    end if;

    if to_regclass('public.mind_sync_archives') is not null then
        drop policy if exists mind_sync_archives_device_select on public.mind_sync_archives;
        create policy mind_sync_archives_device_select on public.mind_sync_archives for select
            using (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists mind_sync_archives_device_insert on public.mind_sync_archives;
        create policy mind_sync_archives_device_insert on public.mind_sync_archives for insert
            with check (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists mind_sync_archives_device_update on public.mind_sync_archives;
        create policy mind_sync_archives_device_update on public.mind_sync_archives for update
            using (device_uuid = (select public.readverse_request_device_uuid()))
            with check (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists mind_sync_archives_device_delete on public.mind_sync_archives;
        create policy mind_sync_archives_device_delete on public.mind_sync_archives for delete
            using (device_uuid = (select public.readverse_request_device_uuid()));
    end if;

    if to_regclass('public.document_podcasts') is not null then
        drop policy if exists document_podcasts_device_select on public.document_podcasts;
        create policy document_podcasts_device_select on public.document_podcasts for select
            using (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists document_podcasts_device_insert on public.document_podcasts;
        create policy document_podcasts_device_insert on public.document_podcasts for insert
            with check (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists document_podcasts_device_update on public.document_podcasts;
        create policy document_podcasts_device_update on public.document_podcasts for update
            using (device_uuid = (select public.readverse_request_device_uuid()))
            with check (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists document_podcasts_device_delete on public.document_podcasts;
        create policy document_podcasts_device_delete on public.document_podcasts for delete
            using (device_uuid = (select public.readverse_request_device_uuid()));
    end if;

    if to_regclass('public.device_auth') is not null then
        drop policy if exists device_auth_self_select on public.device_auth;
        create policy device_auth_self_select on public.device_auth for select
            using (device_uuid::text = (select public.readverse_request_device_uuid()));

        drop policy if exists device_auth_self_insert on public.device_auth;
        create policy device_auth_self_insert on public.device_auth for insert
            with check (device_uuid::text = (select public.readverse_request_device_uuid()));

        drop policy if exists device_auth_self_update on public.device_auth;
        create policy device_auth_self_update on public.device_auth for update
            using (device_uuid::text = (select public.readverse_request_device_uuid()))
            with check (device_uuid::text = (select public.readverse_request_device_uuid()));
    end if;

    if to_regclass('public.pending_object_deletions') is not null then
        drop policy if exists pending_object_deletions_device_select on public.pending_object_deletions;
        create policy pending_object_deletions_device_select on public.pending_object_deletions for select
            using (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists pending_object_deletions_device_insert on public.pending_object_deletions;
        create policy pending_object_deletions_device_insert on public.pending_object_deletions for insert
            with check (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists pending_object_deletions_device_update on public.pending_object_deletions;
        create policy pending_object_deletions_device_update on public.pending_object_deletions for update
            using (device_uuid = (select public.readverse_request_device_uuid()))
            with check (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists pending_object_deletions_device_delete on public.pending_object_deletions;
        create policy pending_object_deletions_device_delete on public.pending_object_deletions for delete
            using (device_uuid = (select public.readverse_request_device_uuid()));
    end if;

    if to_regclass('public.background_jobs') is not null then
        drop policy if exists background_jobs_device_select on public.background_jobs;
        create policy background_jobs_device_select on public.background_jobs for select
            using (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists background_jobs_device_insert on public.background_jobs;
        create policy background_jobs_device_insert on public.background_jobs for insert
            with check (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists background_jobs_device_update on public.background_jobs;
        create policy background_jobs_device_update on public.background_jobs for update
            using (device_uuid = (select public.readverse_request_device_uuid()))
            with check (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists background_jobs_device_delete on public.background_jobs;
        create policy background_jobs_device_delete on public.background_jobs for delete
            using (device_uuid = (select public.readverse_request_device_uuid()));
    end if;

    if to_regclass('public.document_study_guides') is not null then
        drop policy if exists document_study_guides_device_select on public.document_study_guides;
        create policy document_study_guides_device_select on public.document_study_guides for select
            using (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists document_study_guides_device_insert on public.document_study_guides;
        create policy document_study_guides_device_insert on public.document_study_guides for insert
            with check (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists document_study_guides_device_update on public.document_study_guides;
        create policy document_study_guides_device_update on public.document_study_guides for update
            using (device_uuid = (select public.readverse_request_device_uuid()))
            with check (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists document_study_guides_device_delete on public.document_study_guides;
        create policy document_study_guides_device_delete on public.document_study_guides for delete
            using (device_uuid = (select public.readverse_request_device_uuid()));
    end if;

    if to_regclass('public.document_translations') is not null then
        drop policy if exists document_translations_device_select on public.document_translations;
        create policy document_translations_device_select on public.document_translations for select
            using (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists document_translations_device_insert on public.document_translations;
        create policy document_translations_device_insert on public.document_translations for insert
            with check (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists document_translations_device_update on public.document_translations;
        create policy document_translations_device_update on public.document_translations for update
            using (device_uuid = (select public.readverse_request_device_uuid()))
            with check (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists document_translations_device_delete on public.document_translations;
        create policy document_translations_device_delete on public.document_translations for delete
            using (device_uuid = (select public.readverse_request_device_uuid()));
    end if;

    if to_regclass('public.handwritten_index_cards') is not null then
        drop policy if exists handwritten_index_cards_device_select on public.handwritten_index_cards;
        create policy handwritten_index_cards_device_select on public.handwritten_index_cards for select
            using (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists handwritten_index_cards_device_insert on public.handwritten_index_cards;
        create policy handwritten_index_cards_device_insert on public.handwritten_index_cards for insert
            with check (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists handwritten_index_cards_device_update on public.handwritten_index_cards;
        create policy handwritten_index_cards_device_update on public.handwritten_index_cards for update
            using (device_uuid = (select public.readverse_request_device_uuid()))
            with check (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists handwritten_index_cards_device_delete on public.handwritten_index_cards;
        create policy handwritten_index_cards_device_delete on public.handwritten_index_cards for delete
            using (device_uuid = (select public.readverse_request_device_uuid()));
    end if;

    if to_regclass('public.learning_memories') is not null then
        drop policy if exists learning_memories_device_select on public.learning_memories;
        create policy learning_memories_device_select on public.learning_memories for select
            using (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists learning_memories_device_insert on public.learning_memories;
        create policy learning_memories_device_insert on public.learning_memories for insert
            with check (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists learning_memories_device_update on public.learning_memories;
        create policy learning_memories_device_update on public.learning_memories for update
            using (device_uuid = (select public.readverse_request_device_uuid()))
            with check (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists learning_memories_device_delete on public.learning_memories;
        create policy learning_memories_device_delete on public.learning_memories for delete
            using (device_uuid = (select public.readverse_request_device_uuid()));
    end if;

    if to_regclass('public.memory_links') is not null then
        drop policy if exists memory_links_device_select on public.memory_links;
        create policy memory_links_device_select on public.memory_links for select
            using (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists memory_links_device_insert on public.memory_links;
        create policy memory_links_device_insert on public.memory_links for insert
            with check (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists memory_links_device_update on public.memory_links;
        create policy memory_links_device_update on public.memory_links for update
            using (device_uuid = (select public.readverse_request_device_uuid()))
            with check (device_uuid = (select public.readverse_request_device_uuid()));

        drop policy if exists memory_links_device_delete on public.memory_links;
        create policy memory_links_device_delete on public.memory_links for delete
            using (device_uuid = (select public.readverse_request_device_uuid()));
    end if;
end $$;

do $$
declare
    trgm_schema text;
begin
    if to_regclass('public.memory_links') is not null then
        create index if not exists idx_memory_links_from_memory_id
            on public.memory_links (from_memory_id);
        create index if not exists idx_memory_links_to_memory_id
            on public.memory_links (to_memory_id);
        create index if not exists idx_memory_links_device_to_memory
            on public.memory_links (device_uuid, to_memory_id);
    end if;

    if to_regclass('public.background_jobs') is not null then
        create index if not exists idx_background_jobs_active_poll
            on public.background_jobs (status, next_run_at, created_at)
            where status in ('pending', 'processing');
    end if;

    if to_regclass('public.document_translations') is not null then
        create index if not exists idx_document_translations_device_doc_lang_updated
            on public.document_translations (device_uuid, doc_id, target_lang, updated_at desc);

        if exists (select 1 from pg_namespace where nspname = 'extensions') then
            create extension if not exists pg_trgm with schema extensions;
        else
            create extension if not exists pg_trgm;
        end if;

        -- regnamespace may already quote the name; pass a raw identifier to %I.
        select (parse_ident(extnamespace::regnamespace::text))[1] into strict trgm_schema
        from pg_extension where extname = 'pg_trgm';
        execute format(
            'create index if not exists idx_document_translations_text_trgm on public.document_translations using gin (translated_text %I.gin_trgm_ops)',
            trgm_schema
        );
    end if;
end $$;
