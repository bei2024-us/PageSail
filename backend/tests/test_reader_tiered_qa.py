"""Offline scope, routing, evidence and streaming contracts for Reader QA."""

import json
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import UUID

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest
from pydantic import ValidationError

from app.api.v1 import reader_qa as api
from app.schemas.reader_qa import ReaderQaRequest, ReaderQaResponse
from app.services import reader_qa_service as qa

DEVICE, CURRENT, A, B, C = (str(UUID(int=i)) for i in range(1, 6))
URL = '/api/v1/reader/qa/stream'
BASE = dict(question='缓存', current_doc_id=CURRENT, current_paragraph_id='p1',
            current_paragraph_text='离线阅读', neighbor_paragraphs=['邻近正文'])


@pytest.fixture
def store(monkeypatch):
    rows = {}
    lookup = Mock()
    monkeypatch.setattr(qa, 'get_or_create_collection', lookup)
    titles = {doc: f'资料{i}' for i, doc in enumerate([CURRENT, A, B, C])}

    def fetch(client, device_uuid, doc_ids):
        assert device_uuid == DEVICE
        return {doc: titles[doc] for doc in doc_ids if doc in titles}

    def get(*, include, ids=None, where=None, where_document=None, limit=None):
        if ids is None:
            assert where and limit
            ids = list(rows)[:limit]
        return dict(ids=ids, documents=[rows[key][0] for key in ids],
                    metadatas=[rows[key][1] for key in ids])

    def hit(doc, text='缓存', score=0.0, **metadata):
        key = f'chunk-{len(rows)}'
        rows[key] = (text, {'device_uuid': DEVICE, 'rag_status': 'ready', 'doc_id': doc, **metadata})
        return dict(doc_id=doc, chunk_id=key, content='伪造正文', score=score)

    lookup.return_value.get.side_effect = get
    monkeypatch.setattr(qa, '_fetch_doc_title_map', fetch)
    return SimpleNamespace(hit=hit, lookup=lookup, titles=titles)


def build(hits, **options):
    payload = ReaderQaRequest(**{**BASE, 'rag_hits': hits, **options})
    return qa.build_reader_qa_context(client=None, device_uuid=DEVICE, payload=payload)


@pytest.mark.parametrize('scope,question,tier', [
    ('selection', '比较', 'tier1_selection'),
    ('document', '缓存', 'tier2_hybrid'),
    ('document', '比较' * 20, 'tier2_hybrid'),
    ('library', '  ' + '问' * 27, 'tier2_hybrid'),
    ('folder', '问' * 28, 'tier3_rcs'),
    ('library', '问' * 28, 'tier3_rcs'),
    ('folder', '比较', 'tier3_rcs'),
    ('library', 'Compare A VS B', 'tier3_rcs'),
])
def test_auto_route(scope, question, tier):
    payload = ReaderQaRequest(**{**BASE, 'question': question}, qa_scope=scope)
    assert qa.resolve_qa_tier(payload) == tier


@pytest.mark.parametrize('scope,tier,length,budget', [
    ('selection', 'auto', 'standard', 260), ('selection', 'tier3_rcs', 'brief', 220),
    ('selection', 'tier2_hybrid', 'standard', 260), ('library', 'tier1_selection', 'detailed', 520),
])
def test_selection_and_manual_fast_path(store, scope, tier, length, budget):
    ctx = build([store.hit(A, '外部正文')], qa_scope=scope, qa_tier=tier, answer_length=length)
    store.lookup.assert_not_called()
    assert ctx.resolved_tier == ('tier1_selection' if tier == 'auto' else tier)
    assert ctx.resolved_scope == scope and ctx.max_tokens == budget
    assert not ctx.used_rag and ctx.degraded_note is None and ctx.rcs_screened_count == 0
    assert len(ctx.sources) == 1 and '外部正文' not in ctx.user_prompt
    assert '选中段落' in ctx.system_prompt and '邻近正文' in ctx.user_prompt


@pytest.mark.parametrize('scope,ids,expected', [
    ('document', [B], [CURRENT]), ('folder', [f' {A} ', '', A], [A]),
    ('library', [B], [B]), ('library', None, [CURRENT, A, B]),
])
def test_scoped_sources(store, scope, ids, expected):
    hits = [store.hit(doc, doc) for doc in [CURRENT, A, B]]
    ctx = build(hits, qa_scope=scope, scope_doc_ids=ids)
    assert [s.doc_id for s in ctx.sources[1:]] == expected
    assert ctx.used_rag and ctx.degraded_note is None
    assert all(doc not in ctx.user_prompt for doc in {CURRENT, A, B} - set(expected))
    assert '伪造正文' not in ctx.user_prompt


@pytest.mark.parametrize('scope,ids', [('folder', None), ('folder', []), ('folder', [' ']), ('library', [])])
def test_empty_scope_never_queries_chroma(store, scope, ids):
    ctx = build([store.hit(A)], qa_scope=scope, scope_doc_ids=ids, question='比较')
    store.lookup.assert_not_called()
    assert not ctx.used_rag and ctx.rcs_screened_count == 0 and len(ctx.sources) == 1
    if scope == 'folder':
        assert ctx.degraded_note == '当前文件夹暂无可检索资料，仅基于当前段回答。'


def test_only_authorized_ready_unique_hits_reach_screening(store):
    del store.titles[B]
    good = store.hit(A)
    hits = [store.hit(A, device_uuid='other'), store.hit(A, rag_status='pending'),
            store.hit(B), store.hit(A, doc_id=C), good, good]
    ctx = build(hits, qa_scope='folder', scope_doc_ids=[A, B], qa_tier='tier3_rcs')
    assert ctx.rcs_screened_count == 1 and [s.doc_id for s in ctx.sources] == [CURRENT, A]


def test_legacy_and_manual_hybrid_cap(store):
    hits = [store.hit(A, f'内容{i}') for i in range(6)]
    legacy = build(hits[:3])
    manual = build(hits, question='对比', qa_tier='tier2_hybrid')
    assert legacy.sources == manual.sources and len(legacy.sources) == 4
    for ctx in (legacy, manual):
        assert (ctx.resolved_scope, ctx.resolved_tier, ctx.rcs_screened_count) == ('library', 'tier2_hybrid', 0)
        assert ctx.used_rag and all(s.rcs_score is None for s in ctx.sources)
    response = ReaderQaResponse(answer='ok', sources=[], used_rag=False)
    assert response.resolved_scope is response.resolved_tier is None
    assert response.rcs_screened_count == 0 and not response.byok_used
    with pytest.raises(ValidationError):
        ReaderQaRequest(**BASE, rag_hits=hits + hits[:1])
    with pytest.raises(ValidationError):
        ReaderQaRequest(**BASE, scope_doc_ids=[A] * 501)


def test_rcs_ranking_diversity_and_locations(store):
    hits = [store.hit(A, '缓存甲', .2), store.hit(A, '缓存乙', .4), store.hit(A, '缓存丙', .6),
            store.hit(B, '气象预报'), store.hit(C, '离线阅读', section_title='缓存',
                                              page_index=0, stable_paragraph_id=' p42 '),
            store.hit(B, '缓存丁', .1)]
    ctx = build(hits, qa_tier='tier3_rcs')
    assert ctx.rcs_screened_count == 6 and ctx.used_rag
    assert [(s.doc_id, s.snippet, s.rcs_score) for s in ctx.sources[1:]] == [
        (C, '离线阅读', .8), (A, '缓存丙', .67), (A, '缓存乙', .63), (B, '缓存丁', .57),
    ]
    assert (ctx.sources[1].page_index, ctx.sources[1].anchor_id) == (0, 'p42')
    assert '第1页' in ctx.user_prompt and 'p42' not in ctx.user_prompt
    assert '气象预报' not in ctx.user_prompt and '跨文档' in ctx.system_prompt


def test_rcs_stable_ties_and_global_limit(store):
    hits = [store.hit(doc, f'FAST {i}') for i, doc in enumerate([A, B, C, A, B, C])]
    ctx = build(hits, question='compare fast')
    assert [s.snippet for s in ctx.sources[1:]] == [f'FAST {i}' for i in range(4)]
    assert ctx.sources[1].rcs_score == .275


def test_rcs_rejects_noise(store):
    ctx = build([store.hit(A, '天气预报', .3)], qa_tier='tier3_rcs')
    assert ctx.rcs_screened_count == 1 and not ctx.used_rag
    assert ctx.degraded_note == '深度证据筛选未找到足够相关的片段，仅基于当前文回答。'
    assert '天气预报' not in ctx.user_prompt


@pytest.mark.parametrize('page,anchor', [(True, ' '), (-1, 123), ('3', None), (1.5, False)])
def test_invalid_location_metadata(store, page, anchor):
    source = build([store.hit(A, page_index=page, stable_paragraph_id=anchor)]).sources[1]
    assert source.page_index is source.anchor_id is None


@pytest.fixture
def endpoint(monkeypatch):
    app = FastAPI()
    app.include_router(api.router)
    app.dependency_overrides[api.get_device_uuid] = lambda: DEVICE
    app.dependency_overrides[api.enforce_paid_rate_limit] = lambda: None
    access = Mock(return_value=SimpleNamespace(byok=None, free_quota_remaining=2))
    db = Mock()
    monkeypatch.setattr(api, 'resolve_generative_llm_access', access)
    monkeypatch.setattr(api, 'get_supabase_client', db)
    monkeypatch.setattr(api, '_assert_current_doc_exists', Mock())
    monkeypatch.setattr(api, 'stream_reader_question_answer', Mock(return_value=iter(['ok'])))
    with TestClient(app) as client:
        yield client, access, db


def test_invalid_scope_id_precedes_db_and_quota(endpoint):
    client, access, db = endpoint
    response = client.post(URL, json={**BASE, 'scope_doc_ids': [A, 'not-uuid']})
    assert response.status_code == 400 and response.json()['detail'] == 'Invalid scope_doc_ids[]'
    access.assert_not_called()
    db.assert_not_called()


def test_stream_meta(endpoint, store):
    client, _, _ = endpoint
    response = client.post(URL, json={**BASE, 'qa_scope': 'folder', 'scope_doc_ids': ['', f' {A} '],
                                      'question': '比较 缓存', 'rag_hits': [store.hit(A, page_index=2)]})
    assert response.status_code == 200
    events = response.text.strip().split('\n\n')
    assert [event.splitlines()[0] for event in events] == ['event: meta', 'event: delta', 'event: done']
    meta = json.loads(events[0].split('data: ')[1])
    source = meta.pop('sources')[1]
    assert source['page_index'] == 2 and source['rcs_score'] == .275
    assert meta == dict(used_rag=True, degraded_note=None, byok_used=False, llm_protocol=None,
                        free_quota_remaining=2, resolved_scope='folder', resolved_tier='tier3_rcs',
                        rcs_screened_count=1)


@pytest.mark.parametrize('scope,doc', [('document', CURRENT), ('folder', A)])
@pytest.mark.parametrize('outside', [False, True])
def test_question_time_retrieval(store, scope, doc, outside):
    ready = dict(device_uuid=DEVICE, rag_status='ready', doc_id=doc)
    get = store.lookup.return_value.get
    get.side_effect = None
    get.return_value = dict(
        ids=['wrong', 'foreign', 'pending', 'noise', 'right'],
        documents=['缓存'] * 3 + ['天气', '缓存策略'],
        metadatas=[dict(ready, doc_id=B), dict(ready, device_uuid='other'), dict(ready, rag_status='pending'),
                   ready, dict(ready, page_index=0, stable_paragraph_id='abc', section_title='章节', content_type='text')],
    )
    ctx = build([store.hit(B)] if outside else [], qa_scope=scope, scope_doc_ids=[doc], qa_tier='tier3_rcs')
    assert get.call_count == 2
    probe, fallback = (call.kwargs for call in get.call_args_list)
    assert probe['where_document'] and probe['limit'] == 60
    assert probe['where'] == fallback['where'] == {'$and': [
        {'device_uuid': DEVICE}, {'rag_status': 'ready'}, {'doc_id': {'$in': [doc]}},
    ]}
    assert fallback['limit'] == 120 and 'where_document' not in fallback
    assert probe['include'] == fallback['include'] == ['documents', 'metadatas']
    assert ctx.used_rag and ctx.rcs_screened_count == 1
    source, = ctx.sources[1:]
    assert (source.doc_id, source.snippet, source.page_index, source.anchor_id) == (doc, '缓存策略', 0, 'abc')
