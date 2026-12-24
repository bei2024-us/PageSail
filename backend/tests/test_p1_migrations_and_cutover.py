"""Offline schema contract checks; these do not execute PostgreSQL."""

import json
import os
import re
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

import pytest

BACKEND = Path(__file__).resolve().parents[1]
SCRIPT = BACKEND / 'scripts/rehearse_chroma_v2_cutover.py'


def sql(filename):
    text = (BACKEND / 'migrations' / filename).read_text(encoding='utf-8')
    return ' '.join(re.sub(r'--.*', '', text).split())


def test_documents_contract():
    migration = sql('017_add_documents_p1_columns.sql')
    assert "if to_regclass('public.documents') is not null" in migration
    for column in (
        'document_purpose text', 'indexability_level text',
        'indexability_override boolean not null default false', 'source_object_key text',
        'source_mime_type text', 'source_sha256 text', 'parser_provider text',
        'structured_blocks_meta jsonb',
    ):
        assert f'alter table if exists public.documents add column if not exists {column};' in migration
    for field, choices in [('document_purpose', "'study', 'record'"),
                           ('indexability_level', "'recommended', 'caution', 'blocked'")]:
        name = f'documents_{field}_check'
        assert f"and conname = '{name}'" in migration
        assert f'add constraint {name} check ({field} is null or {field} in ({choices}))' in migration
    assert ('create index if not exists idx_documents_device_source_sha256 '
            'on public.documents (device_uuid, source_sha256) where source_sha256 is not null;') in migration
    assert not re.search(r'\b(update|delete|truncate)\b', migration)


GUIDES = '018_create_study_guides_and_handwritten_cards.sql'
MEMORIES = '019_create_learning_memories.sql'


@pytest.mark.parametrize('filename,table,fields,indexes', [
    (GUIDES, 'document_study_guides', [
        'doc_id uuid not null', "guide_version text not null default 'v1'", 'model_name text',
        "skeleton jsonb not null default '[]'::jsonb", "difficulty_items jsonb not null default '[]'::jsonb",
        "prerequisite_concepts jsonb not null default '[]'::jsonb",
        "status text not null default 'ready' check (status in ('pending', 'processing', 'ready', 'failed'))",
    ], [('unique ', 'device_doc_ver', '(device_uuid, doc_id, guide_version)')]),
    (GUIDES, 'document_translations', [
        'doc_id uuid not null', 'anchor_id text not null', 'target_lang text not null',
        "model_version text not null default ''", 'translated_text text not null',
    ], [('unique ', 'device_doc_anchor_lang_ver', '(device_uuid, doc_id, anchor_id, target_lang, model_version)')]),
    (GUIDES, 'handwritten_index_cards', [
        'doc_id uuid not null', 'title text not null', "keywords text[] not null default '{}'::text[]",
        "summary text not null default ''",
        "source_origin text not null default 'user_note' check (source_origin in ('user_note', 'ai_verified_note'))",
        'confirmed boolean not null default false', 'allow_rag_index boolean not null default false',
    ], [('', 'device_doc', '(device_uuid, doc_id)')]),
    (MEMORIES, 'learning_memories', [
        "memory_type text not null check (memory_type in ('annotation', 'note', 'excerpt', 'confirmed_term', 'association'))",
        "source_origin text not null default 'user_note' check (source_origin in ('original_doc', 'user_note', 'ai_verified_note'))",
        'source_doc_id uuid', 'source_anchor_id text', 'source_unarchived boolean not null default false',
        "source_provenance jsonb not null default '{}'::jsonb", "content text not null default ''",
        'term_left text', 'term_right text', 'domain text',
        "status text not null default 'confirmed' check (status in ('draft', 'confirmed', 'revoked'))",
        'allow_rag_index boolean not null default false', 'client_local_id text',
    ], [('', 'device_type_status_updated', '(device_uuid, memory_type, status, updated_at desc)'),
        ('', 'device_source_doc', '(device_uuid, source_doc_id) where source_doc_id is not null'),
        ('unique ', 'device_client_local_id', '(device_uuid, client_local_id) where client_local_id is not null')]),
    (MEMORIES, 'memory_links', [
        'from_memory_id uuid not null references public.learning_memories(id) on delete cascade',
        'to_memory_id uuid not null references public.learning_memories(id) on delete cascade',
        "relation_type text not null default 'related' check (relation_type in ('related', 'synonym', 'application', 'contradiction', 'prerequisite'))",
        'note text', "status text not null default 'confirmed' check (status in ('confirmed', 'revoked'))",
    ], [('unique ', 'device_edge', '(device_uuid, from_memory_id, to_memory_id, relation_type)')]),
])
def test_tenant_schema_and_policies(filename, table, fields, indexes):
    migration = sql(filename)
    body = migration.split(f'create table if not exists public.{table} (', 1)[1].split(');', 1)[0]
    for field in [*fields, 'id uuid primary key default gen_random_uuid()', 'device_uuid text not null',
                  'created_at timestamptz not null default now()', 'updated_at timestamptz not null default now()']:
        assert f', {field},' in f', {body.strip()},'
    for unique, suffix, columns in indexes:
        assert (f'create {unique}index if not exists idx_{table}_{suffix} '
                f'on public.{table} {columns};') in migration
    assert f'alter table if exists public.{table} enable row level security;' in migration
    match = '(device_uuid = public.readverse_request_device_uuid())'
    for op, clauses in {
        'select': f'using {match}', 'insert': f'with check {match}',
        'update': f'using {match} with check {match}', 'delete': f'using {match}',
    }.items():
        policy = f'{table}_device_{op}'
        assert f'drop policy if exists {policy} on public.{table};' in migration
        assert f'create policy {policy} on public.{table} for {op} {clauses};' in migration


def test_worker_contract():
    migration = sql('020_extend_background_jobs_for_worker.sql')
    for column in ('worker_id text', 'attempt_count integer not null default 0',
                   'max_attempts integer not null default 3', 'next_run_at timestamptz'):
        assert f'alter table if exists public.background_jobs add column if not exists {column};' in migration
    for clause in (
        'do $$', "if to_regclass('public.background_jobs') is not null", 'from pg_constraint',
        "conrelid = to_regclass('public.background_jobs')", "contype = 'c'",
        r"pg_get_constraintdef(oid) ~ '\mjob_type\M'",
        "format('alter table public.background_jobs drop constraint if exists %I', c.conname)",
        "add constraint background_jobs_job_type_check check (job_type in ('document_parse', "
        "'document_podcast', 'mind_sync', 'document_vectorize', 'study_guide', 'handwritten_card'))",
        'create index if not exists idx_background_jobs_worker_poll '
        'on public.background_jobs (status, next_run_at, created_at);',
    ):
        assert clause in migration


def test_v2_default_is_off(monkeypatch):
    monkeypatch.setenv('SUPABASE_URL', 'https://offline.invalid')
    monkeypatch.setenv('SUPABASE_SERVICE_KEY', 'offline')
    from app.core.config import Settings

    assert Settings.model_fields['chroma_use_v2_cosine_collection'].default is False


def run_cli(directory, *args):
    result = subprocess.run(
        [sys.executable, str(SCRIPT), *args], cwd=directory, capture_output=True, text=True,
        env={**os.environ, 'TMPDIR': str(directory), 'CHROMA_PERSIST_PATH': './chroma_data'},
        timeout=45,
    )
    assert result.stdout, result.stderr
    return result.returncode, json.loads(result.stdout)


def test_offline_cutover():
    with TemporaryDirectory() as directory:
        code, summary = run_cli(directory, '--dry-run')
        assert code == 0, summary
        assert summary['mode'] == 'dry-run'
        assert summary['target_space'] == 'cosine'
        assert summary['default_flag_chroma_use_v2_cosine_collection'] is False
        assert summary['source_count'] == summary['target_count'] == 4
        for check in ('passed', 'count_parity', 'id_parity', 'metadata_parity', 'query_parity',
                      'document_parity', 'embedding_parity', 'rollback_intact'):
            assert summary[check] is True
        assert not (Path(directory) / 'chroma_data').exists()


@pytest.mark.parametrize('target', ['chroma_data', BACKEND / 'chroma_data'])
def test_refuse_default_path_before_opening_source(tmp_path, target):
    code, summary = run_cli(tmp_path, '--source-path', 'missing', '--target-path', target)
    assert code != 0 and summary['passed'] is False
    assert 'Protected Chroma path' in summary['error']
    assert not (tmp_path / 'chroma_data').exists()


def test_refuse_self_copy_even_with_override(tmp_path):
    code, summary = run_cli(tmp_path, '--source-path', 'snapshot', '--source-collection', 'legacy',
                            '--target-path', 'nested/../snapshot', '--target-collection', 'legacy',
                            '--allow-inplace')
    assert code != 0 and summary['passed'] is False
    assert 'same collection' in summary['error']
    assert not (tmp_path / 'snapshot').exists()
