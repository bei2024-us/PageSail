-- Migration 023: Idempotency fingerprint metadata and composite cascade foreign keys
-- Additive and idempotent. Uses NOT VALID + VALIDATE CONSTRAINT to keep table locks short.
--
-- Read-only preflight check (run BEFORE executing this migration if you want to preview orphan rows):
--   select 'document_study_guides' as tbl, count(*) as orphan_count
--   from public.document_study_guides g
--   where not exists (select 1 from public.documents d where d.device_uuid = g.device_uuid and d.id = g.doc_id)
--   union all
--   select 'document_translations', count(*)
--   from public.document_translations t
--   where not exists (select 1 from public.documents d where d.device_uuid = t.device_uuid and d.id = t.doc_id)
--   union all
--   select 'handwritten_index_cards', count(*)
--   from public.handwritten_index_cards c
--   where not exists (select 1 from public.documents d where d.device_uuid = c.device_uuid and d.id = c.doc_id);
--
-- Rollback SQL (no data loss; keep nullable idempotency metadata columns for rolling app rollback):
--   alter table if exists public.handwritten_index_cards drop constraint if exists handwritten_index_cards_device_doc_fk;
--   alter table if exists public.document_translations drop constraint if exists document_translations_device_doc_fk;
--   alter table if exists public.document_study_guides drop constraint if exists document_study_guides_device_doc_fk;
--   alter table if exists public.documents drop constraint if exists documents_device_uuid_id_unique;

-- CON-02: persist operation and canonical payload fingerprint alongside idempotency keys.
alter table if exists public.documents
    add column if not exists idempotency_operation text,
    add column if not exists idempotency_fingerprint text;

alter table if exists public.document_podcasts
    add column if not exists idempotency_operation text,
    add column if not exists idempotency_fingerprint text;

-- CON-04: prerequisite composite unique key on public.documents(device_uuid, id).
do $$
begin
    if to_regclass('public.documents') is not null and not exists (
        select 1
        from pg_constraint
        where conname = 'documents_device_uuid_id_unique'
          and conrelid = 'public.documents'::regclass
    ) then
        alter table public.documents
            add constraint documents_device_uuid_id_unique unique (device_uuid, id);
    end if;
end $$;

-- CON-04: delete true orphan rows (no matching (device_uuid, id) in public.documents),
-- then attach composite ON DELETE CASCADE foreign keys with NOT VALID + VALIDATE CONSTRAINT.
do $$
declare
    deleted_guides integer := 0;
    deleted_translations integer := 0;
    deleted_cards integer := 0;
begin
    if to_regclass('public.documents') is null then
        return;
    end if;

    if to_regclass('public.document_study_guides') is not null then
        delete from public.document_study_guides g
        where not exists (
            select 1 from public.documents d
            where d.device_uuid = g.device_uuid and d.id = g.doc_id
        );
        get diagnostics deleted_guides = row_count;
        if deleted_guides > 0 then
            raise notice 'Migration 023 removed % orphan rows from document_study_guides', deleted_guides;
        end if;

        if not exists (
            select 1 from pg_constraint
            where conname = 'document_study_guides_device_doc_fk'
              and conrelid = 'public.document_study_guides'::regclass
        ) then
            alter table public.document_study_guides
                add constraint document_study_guides_device_doc_fk
                foreign key (device_uuid, doc_id)
                references public.documents (device_uuid, id)
                on delete cascade
                not valid;
            alter table public.document_study_guides
                validate constraint document_study_guides_device_doc_fk;
        end if;
    end if;

    if to_regclass('public.document_translations') is not null then
        delete from public.document_translations t
        where not exists (
            select 1 from public.documents d
            where d.device_uuid = t.device_uuid and d.id = t.doc_id
        );
        get diagnostics deleted_translations = row_count;
        if deleted_translations > 0 then
            raise notice 'Migration 023 removed % orphan rows from document_translations', deleted_translations;
        end if;

        if not exists (
            select 1 from pg_constraint
            where conname = 'document_translations_device_doc_fk'
              and conrelid = 'public.document_translations'::regclass
        ) then
            alter table public.document_translations
                add constraint document_translations_device_doc_fk
                foreign key (device_uuid, doc_id)
                references public.documents (device_uuid, id)
                on delete cascade
                not valid;
            alter table public.document_translations
                validate constraint document_translations_device_doc_fk;
        end if;
    end if;

    if to_regclass('public.handwritten_index_cards') is not null then
        delete from public.handwritten_index_cards c
        where not exists (
            select 1 from public.documents d
            where d.device_uuid = c.device_uuid and d.id = c.doc_id
        );
        get diagnostics deleted_cards = row_count;
        if deleted_cards > 0 then
            raise notice 'Migration 023 removed % orphan rows from handwritten_index_cards', deleted_cards;
        end if;

        if not exists (
            select 1 from pg_constraint
            where conname = 'handwritten_index_cards_device_doc_fk'
              and conrelid = 'public.handwritten_index_cards'::regclass
        ) then
            alter table public.handwritten_index_cards
                add constraint handwritten_index_cards_device_doc_fk
                foreign key (device_uuid, doc_id)
                references public.documents (device_uuid, id)
                on delete cascade
                not valid;
            alter table public.handwritten_index_cards
                validate constraint handwritten_index_cards_device_doc_fk;
        end if;
    end if;
end $$;
