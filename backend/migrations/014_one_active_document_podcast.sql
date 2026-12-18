-- Back up document_podcasts before running this migration. If the preflight
-- raises, inspect duplicate pending/processing rows and resolve them first.
do $$
begin
    if exists (
        select 1 from public.document_podcasts
        where status in ('pending', 'processing')
        group by device_uuid, doc_id
        having count(*) > 1
    ) then
        raise exception 'Duplicate active document podcasts exist; resolve them before migration 014';
    end if;
end $$;

alter table public.document_podcasts
    add column if not exists idempotency_key text;

create unique index if not exists document_podcasts_device_idempotency_key
    on public.document_podcasts(device_uuid, idempotency_key)
    where idempotency_key is not null;

create unique index if not exists document_podcasts_one_active_per_document
    on public.document_podcasts(device_uuid, doc_id)
    where status in ('pending', 'processing');
