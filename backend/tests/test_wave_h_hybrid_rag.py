"""Offline Wave H regression coverage; no model downloads or persistent Chroma."""

import math
from types import SimpleNamespace
from uuid import uuid4

import chromadb
import pytest

from app.api.v1 import rag
from app.core.config import settings
from app.schemas.rag import RagInlineRequest
from app.services import reader_qa_service as qa
from app.services.hybrid_rag_service import (
    extract_lexical_probe_terms, fetch_lexical_chunk_rows, fuse_ranked_candidates_rrf,
    score_bm25_documents, tokenize_hybrid_text,
)
from app.services.rerank_service import RerankItem
from scripts import eval_rag
from tests.test_background_job_service import _FakeDB


def test_bilingual_tokens_and_case_sensitive_probe_budget():
    tokens = tokenize_hybrid_text('the PEFT LoRA QLoRA BM25 RRF softmax KV x_1 C++ a-b 参数高效微调 的 和')
    assert tokens == ['peft', 'lora', 'qlora', 'bm25', 'rrf', 'softmax', 'kv', 'x_1', 'c++', 'a-b',
                      '参数高效微调', '参数', '数高', '高效', '效微', '微调']
    assert extract_lexical_probe_terms('the and for with this that from are was 的 和 在') == []
    assert extract_lexical_probe_terms('explain PEFT PEFT', 2) == ['PEFT', 'peft']
    assert extract_lexical_probe_terms('LoRA', 3) == ['LoRA', 'LORA', 'lora']
    probes = extract_lexical_probe_terms('PEFT 参数高效微调')
    assert probes[:2] == ['PEFT', 'peft'] and '参数高效' in probes
    assert len(probes) == len(set(probes)) <= 6
    assert extract_lexical_probe_terms('rrf', 0) == []


def test_bm25_exact_title_cjk_and_misses():
    docs = [('title', 'PEFT', 'body'), ('text', '', 'peft body'), ('zh', '', '参数高效微调的核心原理')]
    scores = score_bm25_documents('peft', docs)
    assert 1 > scores['title'] > scores['text'] > scores['zh'] == 0
    assert score_bm25_documents('参数高效微调', docs)['zh'] > 0.35
    assert score_bm25_documents('weather 天气', docs) == dict.fromkeys(scores, 0.0)
    assert score_bm25_documents('the', docs) == dict.fromkeys(scores, 0.0)
    raw = math.log1p(0.5 / 1.5)
    assert score_bm25_documents('PEFT', [('one', '', 'PEFT')])['one'] == pytest.approx(raw / (raw + 1.5))


def test_rrf_weights_and_duplicate_votes():
    order, scores, channels = fuse_ranked_candidates_rrf(['a', 'b', 'a'], ['b', 'c'], k=10, lexical_weight=0.5)
    assert order == ['b', 'a', 'c']
    assert scores == pytest.approx({'a': 1 / 11, 'b': 1 / 12 + .5 / 11, 'c': .5 / 12})
    assert channels == {'a': 'vector', 'b': 'hybrid', 'c': 'lexical'}


@pytest.mark.parametrize('response', [None, {'ids': 'invalid'}, {'ids': ['a']}, ValueError('filter')])
def test_bad_lexical_filter_degrades_to_empty(response):
    calls = []

    def get(**kwargs):
        calls.append(kwargs)
        if isinstance(response, Exception):
            raise response
        return response

    collection = SimpleNamespace(get=get)
    assert fetch_lexical_chunk_rows(collection, where={}, query='the') == ([], [], [])
    assert not calls
    assert fetch_lexical_chunk_rows(collection, where={}, query='微调') == ([], [], [])
    assert calls == [dict(where={}, where_document={'$contains': '微调'}, limit=40,
                          include=['documents', 'metadatas'])]


@pytest.fixture
def inline_base(monkeypatch):
    rag.clear_inline_rag_cache()
    for name, value in dict(rag_hybrid_lexical_enabled=True, rag_rerank_enabled=False,
                            rag_query_cache_enabled=True, rag_hybrid_min_lexical_score=.35,
                            rag_min_embedding_score=.2, rag_min_rerank_score=.4,
                            rag_rerank_top_n=8, rag_hybrid_max_lexical_candidates=40).items():
        monkeypatch.setattr(settings, name, value)
    monkeypatch.setattr(rag, 'embed_texts', lambda _: [[1., 0.]])
    monkeypatch.setattr(rag, 'rerank_texts', lambda **_: pytest.fail('unexpected rerank'))
    monkeypatch.setattr(rag, 'get_supabase_client', object)
    permissions = set()
    monkeypatch.setattr(rag, 'authorized_memory_ids_for_metadatas', lambda *_: permissions)
    monkeypatch.setattr(rag, 'get_authorized_handwritten_card_ids', lambda *_: permissions)

    def retrieve(query='PEFT', **kwargs):
        return rag._inline_rag_retrieve_sync(RagInlineRequest(current_text=query, **kwargs), 'A')

    yield retrieve, permissions
    rag.clear_inline_rag_cache()


@pytest.fixture
def inline(inline_base, monkeypatch):
    monkeypatch.setattr(rag, 'get_authorized_ready_doc_ids', lambda _device, doc_ids: set(doc_ids))
    return inline_base


@pytest.fixture
def cosine(monkeypatch):
    client = chromadb.EphemeralClient()
    collection = client.create_collection(f'wave_h_{uuid4().hex}', configuration={'hnsw': {'space': 'cosine'}})
    monkeypatch.setattr(rag, 'get_or_create_collection', lambda: collection)
    try:
        yield collection
    finally:
        client.delete_collection(collection.name)


READY = dict(device_uuid='A', rag_status='ready', doc_id='allowed')
MEMORY = dict(READY, content_type='learning_memory', memory_id='m')
CARD = dict(READY, content_type='handwritten_index_card', card_id='c')


@pytest.mark.parametrize('query,text', [('peft', 'PEFT'), ('参数高效微调', '参数高效微调')])
def test_real_cosine_dense_miss_rescued_with_isolation(inline, cosine, monkeypatch, query, text):
    retrieve, _ = inline
    # All nine dense neighbors have zero cosine similarity; the exact match is antipodal.
    blocked = [dict(READY, device_uuid='B'), dict(READY, rag_status='pending'),
               dict(READY, doc_id='excluded'), dict(READY, doc_id='outside'), MEMORY, CARD]
    cosine.add(ids=[f'noise{i}' for i in range(9)] + ['target', 'B', 'pending', 'excluded', 'outside', 'm', 'c'],
               embeddings=[[0., 1.]] * 9 + [[-1., 0.]] * 7,
               documents=['unrelated'] * 9 + [text] * 7, metadatas=[READY] * 10 + blocked)
    if query == 'peft':
        assert not cosine.get(where_document={'$contains': query}, limit=40)['ids']
    opts = dict(top_k=1, scope_doc_ids=['allowed', 'excluded'], exclude_doc_id='excluded')
    monkeypatch.setattr(settings, 'rag_hybrid_lexical_enabled', False)
    dense = retrieve(query, **opts)
    assert dense.trace.candidate_count == 9 and dense.trace.fusion_method == 'vector_only' and not dense.hits
    monkeypatch.setattr(settings, 'rag_hybrid_lexical_enabled', True)
    response = retrieve(query, **opts)
    hit, = response.hits
    assert hit.chunk_id == 'target' and hit.retrieval_channel == 'lexical'
    assert hit.score == hit.lexical_score >= .35 and hit.embedding_score == 0
    assert response.trace.hybrid_lexical_applied and response.trace.fusion_method == 'rrf'
    assert response.trace.lexical_candidate_count == 1 and response.trace.candidate_count == 10
    assert not retrieve(query, **opts).trace.cache_hit  # rejected protected rows
    assert 'excluded' not in {h.chunk_id for h in retrieve(query, exclude_doc_id='excluded', top_k=5).hits}
    monkeypatch.setattr(rag, 'get_or_create_collection', lambda: pytest.fail('empty scope queried Chroma'))
    assert not retrieve(query, scope_doc_ids=[]).hits


@pytest.mark.parametrize('metadata,permission', [(MEMORY, 'm'), (CARD, 'c')])
def test_real_cosine_cached_lexical_permission_revocation(inline, cosine, metadata, permission):
    retrieve, permissions = inline
    permissions.add(permission)
    cosine.add(ids=[f'noise{i}' for i in range(9)] + [permission], embeddings=[[0., 1.]] * 9 + [[-1., 0.]],
               documents=['unrelated'] * 9 + ['PEFT'], metadatas=[READY] * 9 + [metadata])
    assert retrieve(top_k=1).hits[0].retrieval_channel == 'lexical'
    assert retrieve(top_k=1).trace.cache_hit
    permissions.clear()
    revoked = retrieve(top_k=1)
    assert not revoked.trace.cache_hit and not revoked.hits and revoked.trace.lexical_candidate_count == 0


def test_single_lexical_rescue_requires_threshold_or_rerank(inline, monkeypatch):
    retrieve, _ = inline
    rows = dict(ids=['only'], documents=['PEFT'], metadatas=[READY])
    collection = SimpleNamespace(query=lambda **_: {}, get=lambda **_: rows)
    monkeypatch.setattr(rag, 'get_or_create_collection', lambda: collection)
    assert not retrieve().hits  # positive singleton BM25, below .35
    monkeypatch.setattr(settings, 'rag_hybrid_min_lexical_score', .1)
    assert retrieve().hits[0].score == pytest.approx(.16092, abs=.0001)
    monkeypatch.setattr(settings, 'rag_rerank_enabled', True)
    monkeypatch.setattr(rag, 'rerank_texts', lambda **_: [RerankItem(0, .39)])
    rejected = retrieve()
    assert rejected.trace.rerank_applied and not rejected.hits
    monkeypatch.setattr(rag, 'rerank_texts', lambda **_: [RerankItem(0, .4)])
    hit, = retrieve('peft').hits
    assert hit.score == hit.rerank_score == .4


def test_stale_dense_and_lexical_rows_do_not_survive_document_deletion(inline_base, monkeypatch):
    retrieve, permissions = inline_base
    permissions.update({'m', 'c'})
    db = _FakeDB({'documents': [dict(id=doc, device_uuid='A', parse_status='ready')
                                for doc in ('dense', 'lexical', 'kept')]})
    monkeypatch.setattr(rag, 'get_supabase_client', lambda: db)
    monkeypatch.setattr(settings, 'rag_hybrid_min_lexical_score', .01)
    dense = dict(ids=[['d', 'k', 'm', 'c']], documents=[['body', 'kept', 'memo', 'card']],
                 metadatas=[[dict(READY, doc_id='dense'), dict(READY, doc_id='kept'),
                             dict(MEMORY, doc_id='memory:m'), dict(CARD, doc_id='detached')]],
                 distances=[[.1] * 4])
    lexical = dict(ids=['l'], documents=['PEFT'], metadatas=[dict(READY, doc_id='lexical')])
    collection = SimpleNamespace(query=lambda **_: dense, get=lambda **_: lexical)
    monkeypatch.setattr(rag, 'get_or_create_collection', lambda: collection)
    assert {h.chunk_id for h in retrieve(top_k=5).hits} == {'d', 'l', 'k', 'm', 'c'}
    assert retrieve(top_k=5).trace.cache_hit

    # Simulate deletion in another process while both Chroma channels still say ready.
    db.tables['documents'][0]['parse_status'] = 'deleting'
    db.tables['documents'].pop(1)
    db.tables['documents'].append(dict(id='lexical', device_uuid='B', parse_status='ready'))
    for query in ('PEFT', 'peft', 'peft'):
        result = retrieve(query, top_k=5)
        assert not result.trace.cache_hit
        assert {h.chunk_id for h in result.hits} == {'k', 'm', 'c'}
        assert result.trace.lexical_candidate_count == 0


def test_ready_lookup_skips_empty_input_and_fails_closed(monkeypatch, caplog):
    def unavailable():
        raise RuntimeError('offline')

    monkeypatch.setattr(rag, 'get_supabase_client', unavailable)
    assert rag.get_authorized_ready_doc_ids('A', set()) == set()
    assert not caplog.records
    assert rag.get_authorized_ready_doc_ids('A', {'missing'}) == set()
    assert 'Could not verify ready documents' in caplog.text


def test_fusion_cap_duplicates_and_disallowed_dense_ids(inline, monkeypatch):
    retrieve, _ = inline
    denied = [dict(READY, device_uuid=' A '), dict(READY, rag_status='pending'),
              dict(READY, doc_id='other'), MEMORY, CARD]
    ids = ['both', 'vector'] + [f'blocked{i}' for i in range(len(denied))]
    dense = dict(ids=[ids], documents=[['PEFT', 'noise'] + ['PEFT blocked'] * len(denied)],
                 metadatas=[[READY, READY, *denied]], distances=[[.1] * len(ids)])
    lexical = dict(ids=ids + [f'new{i}' for i in range(30)],
                   documents=['PEFT', 'noise'] + ['PEFT blocked'] * len(denied) + ['PEFT new'] * 30,
                   metadatas=[READY] * (len(ids) + 30))
    collection = SimpleNamespace(query=lambda **_: dense, get=lambda **_: lexical)
    monkeypatch.setattr(rag, 'get_or_create_collection', lambda: collection)
    monkeypatch.setattr(settings, 'rag_rerank_enabled', True)
    judged = []

    def rerank(*, documents, **kwargs):
        judged.extend(documents)
        return [RerankItem(0, .8)]

    monkeypatch.setattr(rag, 'rerank_texts', rerank)
    response = retrieve(top_k=1, scope_doc_ids=['allowed'])
    assert len(judged) == response.trace.candidate_count == 16 and 'PEFT blocked' not in judged
    assert response.trace.lexical_candidate_count == 31
    hit, = response.hits
    assert hit.chunk_id == 'both' and hit.retrieval_channel == 'hybrid' and hit.lexical_score > 0
    assert hit.score == .8 and hit.embedding_score == .9
    assert hit.rrf_score == pytest.approx((1 + settings.rag_hybrid_lexical_weight) / (settings.rag_hybrid_rrf_k + 1))


@pytest.mark.parametrize('limit,limits', [(1, [40]), (2, [40, 120]), (6, [60, 120])])
def test_qa_authorized_unique_count_controls_bounded_fallback(monkeypatch, limit, limits):
    doc_id = str(uuid4())
    ready = dict(READY, doc_id=doc_id)
    calls = []

    def get(**kwargs):
        calls.append(kwargs)
        if 'where_document' in kwargs:
            metas = [ready, ready, ready, dict(ready, device_uuid='B'), dict(ready, rag_status='pending'),
                     dict(ready, doc_id=str(uuid4())), dict(MEMORY, doc_id=doc_id), dict(CARD, doc_id=doc_id)]
            return dict(ids=['first', 'first', 'existing', 'foreign', 'pending', 'outside', 'm', 'c'],
                        documents=['上下文'] * len(metas), metadatas=metas)
        return dict(ids=['first', 'second', 'noise'], documents=['上下文', 'PEFT PEFT', 'unrelated'],
                    metadatas=[ready, dict(MEMORY, doc_id=doc_id, memory_id='allowed', source_origin='original_doc'), ready])

    monkeypatch.setattr(qa, 'get_or_create_collection', lambda: SimpleNamespace(get=get))
    monkeypatch.setattr(qa, 'get_supabase_client', object)
    monkeypatch.setattr(qa, 'authorized_memory_ids_for_metadatas', lambda *_: {'allowed'})
    monkeypatch.setattr(qa, 'get_authorized_handwritten_card_ids', lambda *_: set())
    hits = qa._retrieve_scoped_qa_candidates(device_uuid='A', question='PEFT', paragraph_text='上下文',
                                             allowed_doc_ids={doc_id}, existing_chunk_ids={'existing'}, limit=limit)
    assert [call['limit'] for call in calls] == limits
    assert 'PEFT' in [term['$contains'] for term in calls[0]['where_document']['$or']]
    for call in calls:
        assert call['where'] == {'$and': [{'device_uuid': 'A'}, {'rag_status': 'ready'}, {'doc_id': {'$in': [doc_id]}}]}
        assert call['include'] == ['documents', 'metadatas']
    if limit == 1:
        assert [hit.chunk_id for hit in hits] == ['first']
    else:
        assert 'where_document' not in calls[1]
        assert [hit.chunk_id for hit in hits] == ['second', 'first']
        assert hits[0].source_origin == 'user_note'


def test_ndcg_deduplicates_before_cutoff_and_normalizes_binary_relevance():
    ndcg = eval_rag.ndcg_at_k
    assert ndcg(['x', 'x', 'a', 'a', 'b'], ['a', 'b', 'b'], 3) == pytest.approx(
        (1 / math.log2(3) + .5) / (1 + 1 / math.log2(3)))
    assert ndcg(['a', 'a', 'b'], ['a', 'b'], 2) == 1
    assert ndcg(['x', 'a'], ['a'], 1) == ndcg(['a'], [], 2) == ndcg([], ['a'], 0) == 0


@pytest.fixture
def eval_rows():
    case = eval_rag.RagEvalCase('one', 'PEFT', 'text', 'easy', 3, ('target',), (), category='acronyms')
    negative = eval_rag.RagEvalCase('neg', 'other', 'text', 'easy', 3, (), (), should_abstain=True)
    trace = dict(hybrid_lexical_applied=True, lexical_candidate_count=6, fusion_method='rrf')
    return (
        eval_rag.evaluate_response(case, {'hits': [{'doc_id': 'noise'}, {'doc_id': 'target'}], 'trace': trace}),
        eval_rag.evaluate_response(case, {'hits': [], 'trace': {'fusion_method': 'vector_only'}}),
        eval_rag.evaluate_response(negative, {'hits': [], 'trace': {}}),
        eval_rag.evaluate_response(negative, {'hits': [{'doc_id': 'noise'}]}),
        eval_rag.build_error_result(case, 'offline'),
    )


def test_eval_aggregates_only_evaluable_rows_and_available_traces(eval_rows):
    metrics = eval_rag.compute_metrics(eval_rows)
    assert metrics['mean_ndcg_at_k'] == round(.5 / math.log2(3), 4)
    assert metrics['hybrid_lexical_applied_rate'] == .3333
    assert metrics['fusion_method_counts'] == {'rrf': 1, 'vector_only': 2}
    assert metrics['avg_lexical_candidate_count'] == 2
    assert metrics['by_category']['acronyms']['hybrid_lexical_applied_rate'] == .5
    report = eval_rag.build_markdown_report(eval_rows, device_uuid='A')
    for text in ('Mean nDCG@K: 0.3155', 'Hybrid lexical applied rate: 33.33%', '"rrf": 1',
                 'Average lexical candidate count: 2'):
        assert text in report


def test_gates_compare_unrounded_fractions(eval_rows):
    hit, miss, negative_ok, negative_fp, _ = eval_rows
    metrics = eval_rag.compute_metrics((hit, miss, miss, negative_ok, negative_ok, negative_fp))
    assert metrics['recall_at_k'] == metrics['false_positive_rate'] == .3333
    assert not eval_rag._gate_failures(metrics, eval_rag.parse_args(['--min-recall', str(1 / 3)]))
    assert eval_rag._gate_failures(metrics, eval_rag.parse_args(['--max-fp-rate', '.33331']))


def test_eval_gates_reject_failed_requests_and_empty_denominators(eval_rows):
    args = eval_rag.parse_args(['--min-recall', '0', '--max-fp-rate', '1', '--min-strict-pass', '0'])
    failed = eval_rag.compute_metrics(eval_rows[-1:])
    assert eval_rag._gate_failures(failed, eval_rag.parse_args([])) == []
    for rows, errors in ((eval_rows[-1:], 1), ((), 0)):
        failures = eval_rag._gate_failures(eval_rag.compute_metrics(rows), args)
        assert len(failures) == 3 + errors
        for name in ('recall_at_k', 'false_positive_rate', 'strict_pass_rate'):
            assert f'{name} has 0 evaluable cases (failed_requests={errors})' in failures
    assert eval_rag._gate_failures(eval_rag.compute_metrics(eval_rows), args) == ['failed_requests=1 > 0']


def test_eval_optional_gates_per_run_write_report_and_skip_dry_run(eval_rows, tmp_path, monkeypatch):
    report = tmp_path / 'report.md'
    args = ['--report', str(report)]
    monkeypatch.setattr(eval_rag, 'run_evaluation', lambda *_a, **_kw: eval_rows)
    assert eval_rag.main(args) == 0
    assert eval_rag.main(args + ['--min-recall', '0']) == 1
    monkeypatch.setattr(eval_rag, 'run_evaluation', lambda *_a, **_kw: eval_rows[:-1])
    assert eval_rag.main(args + ['--min-recall', '.5', '--max-fp-rate', '.5', '--min-strict-pass', '.5']) == 0
    for flag, threshold in [('--min-recall', '.51'), ('--max-fp-rate', '0'), ('--min-strict-pass', '.51')]:
        report.unlink()
        assert eval_rag.main(args + [flag, threshold]) == 1
        assert 'Mean nDCG@K' in report.read_text()
    monkeypatch.setattr(eval_rag, 'run_evaluation', lambda *_a, **_kw: pytest.fail('dry run called retrieval'))
    assert eval_rag.main(args + ['--dry-run', '--min-recall', '1', '--max-fp-rate', '0']) == 0


def test_rerank_texts_decodes_gzip_response_without_double_decompression(monkeypatch):
    import gzip
    import json
    import httpx
    from app.services import rerank_service

    body = gzip.compress(json.dumps({
        'output': {'results': [{'index': 1, 'relevance_score': 0.91}, {'index': 0, 'relevance_score': 0.2}]}
    }).encode('utf-8'))

    class FakeTransport(httpx.BaseTransport):
        def handle_request(self, request):
            return httpx.Response(
                200,
                headers={'Content-Type': 'application/json', 'Content-Encoding': 'gzip'},
                content=body,
            )

    monkeypatch.setattr(rerank_service.settings, 'qwen_api_key', 'test-key')
    monkeypatch.setattr(rerank_service.settings, 'qwen_rerank_url', 'https://example.invalid/reranks')
    real_client = httpx.Client

    def patched_client(**kwargs):
        kwargs['transport'] = FakeTransport()
        return real_client(**kwargs)

    monkeypatch.setattr(rerank_service.httpx, 'Client', patched_client)
    results = rerank_service.rerank_texts('PEFT', ['irrelevant', 'parameter efficient fine tuning'], top_n=2)
    assert [(item.index, item.score) for item in results] == [(1, 0.91), (0, 0.2)]
