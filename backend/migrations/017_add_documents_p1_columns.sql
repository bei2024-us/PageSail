alter table if exists public.documents add column if not exists document_purpose text;
alter table if exists public.documents add column if not exists indexability_level text;
alter table if exists public.documents add column if not exists indexability_override boolean not null default false;
alter table if exists public.documents add column if not exists source_object_key text;
alter table if exists public.documents add column if not exists source_mime_type text;
alter table if exists public.documents add column if not exists source_sha256 text;
alter table if exists public.documents add column if not exists parser_provider text;
alter table if exists public.documents add column if not exists structured_blocks_meta jsonb;

do $$
begin
    if to_regclass('public.documents') is not null then
        if not exists (
            select 1 from pg_constraint
            where conrelid = to_regclass('public.documents')
              and conname = 'documents_document_purpose_check'
        ) then
            alter table public.documents add constraint documents_document_purpose_check
                check (document_purpose is null or document_purpose in ('study', 'record'));
        end if;

        if not exists (
            select 1 from pg_constraint
            where conrelid = to_regclass('public.documents')
              and conname = 'documents_indexability_level_check'
        ) then
            alter table public.documents add constraint documents_indexability_level_check
                check (indexability_level is null or indexability_level in ('recommended', 'caution', 'blocked'));
        end if;

        create index if not exists idx_documents_device_source_sha256
            on public.documents (device_uuid, source_sha256) where source_sha256 is not null;
    end if;
end $$;
