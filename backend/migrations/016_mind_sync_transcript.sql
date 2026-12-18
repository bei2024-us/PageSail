-- Historical archives retain their script-only fallback.
alter table public.mind_sync_archives
  add column if not exists transcript jsonb not null default '[]'::jsonb;
