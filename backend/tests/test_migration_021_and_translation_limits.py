import re
from pathlib import Path
from uuid import uuid4

import pytest

from tests.test_translations import DOC, PATH, SEARCH, TABLE, TranslationQuery, env, row

MIGRATION = Path(__file__).parents[1] / 'migrations' / '021_rls_initplan_and_query_indexes.sql'
SQL = re.sub(r'--[^\n]*|/\*.*?\*/', '', MIGRATION.read_text(encoding='utf-8').lower(), flags=re.S)
NORMALIZED = ' '.join(SQL.split())
TENANTS = (
    'documents', 'mind_sync_archives', 'document_podcasts', 'pending_object_deletions',
    'background_jobs', 'document_study_guides', 'document_translations',
    'handwritten_index_cards', 'learning_memories', 'memory_links',
)


def guarded_sql(table):
    # Match the outer END IF at the guard's indentation, including nested extension checks.
    blocks = re.findall(
        rf"^([ \t]*)if to_regclass\('public\.{table}'\) is not null then(.*?)^\1end if;",
        SQL, re.M | re.S,
    )
    assert blocks, table
    return ' '.join(' '.join(body.split()) for _, body in blocks)


def test_claim_function():
    assert (
        "create or replace function public.readverse_request_device_uuid() returns text language sql "
        "stable set search_path = '' as $$ select nullif(pg_catalog.current_setting('request.jwt.claims', true), "
        "'')::jsonb ->> 'device_uuid' $$;"
    ) in NORMALIZED


def test_policy_contract():
    assert NORMALIZED.count('create policy ') == NORMALIZED.count('drop policy ') == 43
    for table in (*TENANTS, 'device_auth'):
        block = guarded_sql(table)
        auth = table == 'device_auth'
        column = 'device_uuid::text' if auth else 'device_uuid'
        predicate = f'({column} = (select public.readverse_request_device_uuid()))'
        clauses = {
            'select': f'using {predicate}',
            'insert': f'with check {predicate}',
            'update': f'using {predicate} with check {predicate}',
        }
        if not auth:
            clauses['delete'] = f'using {predicate}'
        for action, clause in clauses.items():
            target = f"{table}_{'self' if auth else 'device'}_{action} on public.{table}"
            assert f'drop policy if exists {target}; create policy {target} for {action} {clause};' in block


def test_query_indexes():
    assert NORMALIZED.count('create index if not exists ') == 6
    assert 'idx_background_jobs_worker_poll' not in NORMALIZED
    for table, suffix, definition in (
        ('memory_links', 'from_memory_id', '(from_memory_id)'),
        ('memory_links', 'to_memory_id', '(to_memory_id)'),
        ('memory_links', 'device_to_memory', '(device_uuid, to_memory_id)'),
        ('background_jobs', 'active_poll', "(status, next_run_at, created_at) where status in ('pending', 'processing')"),
        (TABLE, 'device_doc_lang_updated', '(device_uuid, doc_id, target_lang, updated_at desc)'),
    ):
        assert f'create index if not exists idx_{table}_{suffix} on public.{table} {definition};' in guarded_sql(table)

    block = guarded_sql(TABLE)
    assert ("if exists (select 1 from pg_namespace where nspname = 'extensions') then "
            "create extension if not exists pg_trgm with schema extensions; "
            "else create extension if not exists pg_trgm; end if;") in block
    assert re.search(r"extnamespace::regnamespace::text[^;]*into (?:strict )?trgm_schema "
                     r"from pg_extension where extname = 'pg_trgm';", block)
    assert ("execute format( 'create index if not exists idx_document_translations_text_trgm "
            "on public.document_translations using gin (translated_text %i.gin_trgm_ops)', trgm_schema );") in block


def test_no_destructive_statements():
    without_policy_actions = re.sub(r'\bfor (update|delete)\b', '', NORMALIZED)
    assert not re.search(r'\b(update|delete|truncate|drop table|drop index)\b', without_policy_actions)


@pytest.fixture
def translation_limits(monkeypatch):
    calls = []
    original = TranslationQuery.limit

    def record(query, count):
        if query._table == TABLE:
            calls.append((query._order, query._order_desc, count))
        return original(query, count)

    monkeypatch.setattr(TranslationQuery, 'limit', record)
    return calls


@pytest.mark.parametrize('limit,expected', [(1, 100), (20, 100), (30, 150), (50, 250)])
def test_search_fetch_limit(env, translation_limits, limit, expected):
    env.tables[TABLE].append(row())
    response = env.http.get(SEARCH, params={'q': 'Result', 'limit': limit})
    assert response.status_code == 200
    assert translation_limits == [('updated_at', True, expected)]


def test_search_deduplicates_newest_first(env):
    other = str(uuid4())
    env.tables['documents'].append(env.doc | {'id': other})
    env.tables[TABLE].extend([
        row(anchor_id='c'),
        row(anchor_id='b', updated_at='2026-01-02'),
        row(model_version='older', updated_at='2026-01-04'),
        row(doc_id=other, updated_at='2026-01-03'),
        row(model_version='newest', updated_at='2026-01-05'),
    ])
    hits = env.http.get(SEARCH, params={'q': 'Result', 'limit': 3}).json()['hits']
    assert [(h['doc_id'], h['anchor_id'], h['model_version']) for h in hits] == [
        (DOC, 'a', 'newest'), (other, 'a', 'model-a'), (DOC, 'b', 'model-a'),
    ]


def test_search_paginates_after_duplicate_versions_saturate_first_page(env):
    env.tables[TABLE].extend(
        row(anchor_id="duplicate", model_version=f"duplicate-{index}", updated_at="2026-12-01")
        for index in range(100)
    )
    env.tables[TABLE].extend(
        row(anchor_id=f"unique-{index}", model_version="model-a", updated_at="2026-01-01")
        for index in range(20)
    )

    hits = env.http.get(SEARCH, params={"q": "Result", "limit": 20}).json()["hits"]

    assert len(hits) == 20
    assert [hit["anchor_id"] for hit in hits] == ["duplicate", *[f"unique-{index}" for index in range(19)]]


def test_get_translations_unbounded(env, translation_limits):
    env.tables[TABLE].extend(row(anchor_id=str(i)) for i in range(101))
    assert len(env.http.get(PATH).json()['items']) == 101
    assert translation_limits == []
