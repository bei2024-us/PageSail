alter table if exists public.background_jobs add column if not exists worker_id text;
alter table if exists public.background_jobs add column if not exists attempt_count integer not null default 0;
alter table if exists public.background_jobs add column if not exists max_attempts integer not null default 3;
alter table if exists public.background_jobs add column if not exists next_run_at timestamptz;

do $$
declare
    c record;
begin
    if to_regclass('public.background_jobs') is not null then
        for c in
            select conname from pg_constraint
            where conrelid = to_regclass('public.background_jobs')
              and contype = 'c'
              and (conname = 'background_jobs_job_type_check'
                   or pg_get_constraintdef(oid) ~ '\mjob_type\M')
        loop
            execute format('alter table public.background_jobs drop constraint if exists %I', c.conname);
        end loop;

        alter table public.background_jobs add constraint background_jobs_job_type_check
            check (job_type in ('document_parse', 'document_podcast', 'mind_sync',
                                'document_vectorize', 'study_guide', 'handwritten_card'));

        create index if not exists idx_background_jobs_worker_poll
            on public.background_jobs (status, next_run_at, created_at);
    end if;
end $$;
