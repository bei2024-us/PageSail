-- Back up documents first. Resolve duplicate link URLs before applying this
-- migration; the preflight deliberately stops instead of deleting user data.
do $$
begin
    if exists (
        select 1 from public.documents
        where document_type = 'link' and source_url is not null
        group by device_uuid, source_url
        having count(*) > 1
    ) then
        raise exception 'Duplicate link documents exist; resolve them before migration 015';
    end if;
end $$;

alter table public.documents
    add column if not exists idempotency_key text;

create unique index if not exists documents_device_idempotency_key
    on public.documents(device_uuid, idempotency_key)
    where idempotency_key is not null;

create unique index if not exists documents_device_link_source_url
    on public.documents(device_uuid, source_url)
    where document_type = 'link' and source_url is not null;
