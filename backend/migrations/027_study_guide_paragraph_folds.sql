-- Migration 027: TextFold V2 per-paragraph semantic zoom cache columns on document_study_guides
-- Additive and idempotent. Depends on Migration 018 (`public.document_study_guides`).
-- Existing initPlan RLS policies (Migration 021) and document delete cleanup cover these columns.
--
-- Rollback SQL (run after rolling back app code; preserves existing study guide rows):
--   alter table if exists public.document_study_guides drop column if exists folds_updated_at;
--   alter table if exists public.document_study_guides drop column if exists folds_model_name;
--   alter table if exists public.document_study_guides drop column if exists content_hash;
--   alter table if exists public.document_study_guides drop column if exists paragraph_folds;

alter table if exists public.document_study_guides
    add column if not exists paragraph_folds jsonb not null default '[]'::jsonb,
    add column if not exists content_hash text not null default '',
    add column if not exists folds_model_name text,
    add column if not exists folds_updated_at timestamptz;
