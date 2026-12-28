-- Migration 022: Cross-instance integrity guards and atomic worker claim RPC
-- Additive and idempotent. Preflight stops cleanly if duplicates exist instead
-- of silently deleting user data.
--
-- Rollback SQL (no data loss; keep nullable active_vector_generation column on app rollback):
--   drop function if exists public.claim_background_jobs(text, text[], integer, integer, timestamptz);
--   drop index if exists public.idx_background_jobs_one_active_resource;
--   drop index if exists public.documents_device_web_source_url_active;

do $$
begin
    if to_regclass('public.documents') is not null and exists (
        select 1 from public.documents
        where document_type in ('link', 'arxiv_html')
          and source_url is not null
          and parse_status <> 'deleting'
        group by device_uuid, source_url
        having count(*) > 1
    ) then
        raise exception 'Duplicate link/arxiv_html documents exist; resolve before migration 022';
    end if;

    if to_regclass('public.background_jobs') is not null and exists (
        select 1 from public.background_jobs
        where status in ('pending', 'processing')
          and resource_id is not null
        group by device_uuid, job_type, resource_id
        having count(*) > 1
    ) then
        raise exception 'Duplicate active background_jobs exist; drain or cancel duplicates before migration 022';
    end if;
end $$;

-- CON-03: extend link URL uniqueness to cover arxiv_html while retaining legacy index name.
create unique index if not exists documents_device_web_source_url_active
    on public.documents (device_uuid, source_url)
    where document_type in ('link', 'arxiv_html')
      and source_url is not null
      and parse_status <> 'deleting';

-- CON-05: enforce at most one active background job per (device_uuid, job_type, resource_id).
create unique index if not exists idx_background_jobs_one_active_resource
    on public.background_jobs (device_uuid, job_type, resource_id)
    where status in ('pending', 'processing') and resource_id is not null;

-- BE-01: authoritative published vector generation pointer for multi-writer fencing.
alter table if exists public.documents
    add column if not exists active_vector_generation text;

-- BE-02: atomic worker claim RPC with SKIP LOCKED and per-device advisory lock.
create or replace function public.claim_background_jobs(
    p_worker_id text,
    p_job_types text[] default null,
    p_max_concurrent_per_device integer default 2,
    p_limit integer default 5,
    p_now timestamptz default now()
)
returns setof public.background_jobs
language plpgsql
security definer
set search_path = public
as $$
declare
    rec public.background_jobs%rowtype;
    active_cnt integer;
    claimed_cnt integer := 0;
begin
    if p_limit <= 0 or p_max_concurrent_per_device <= 0 then
        return;
    end if;

    for rec in
        select *
        from public.background_jobs
        where status = 'pending'
          and (next_run_at is null or next_run_at <= p_now)
          and (p_job_types is null or job_type = any(p_job_types))
        order by created_at asc
        for update skip locked
    loop
        perform pg_advisory_xact_lock(hashtext('bg_job_dev:' || rec.device_uuid::text));

        select count(*) into active_cnt
        from public.background_jobs
        where device_uuid = rec.device_uuid
          and status = 'processing'
          and (p_job_types is null or job_type = any(p_job_types));

        if active_cnt >= p_max_concurrent_per_device then
            continue;
        end if;

        update public.background_jobs
        set status = 'processing',
            worker_id = p_worker_id,
            attempt_count = coalesce(attempt_count, 0) + 1,
            started_at = p_now,
            heartbeat_at = p_now,
            updated_at = p_now,
            next_run_at = null
        where id = rec.id
          and status = 'pending'
        returning * into rec;

        if found then
            return next rec;
            claimed_cnt := claimed_cnt + 1;
            exit when claimed_cnt >= p_limit;
        end if;
    end loop;
end;
$$;
