"""Offline regression checks for Wave E1."""

import asyncio
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import UUID

import pytest
from fastapi import BackgroundTasks, HTTPException

from app.api.v1 import documents, handwritten_cards as cards, memories, mind_sync, rag, translations
from app.services import handwritten_card_service as vectors
from app.utils import chroma_client
from tests.test_indexability_gate_and_cards import GateDB, TABLE, INDEXED
from tests.test_translations import DEVICE, DOC, TranslationDB, row


def test_translation_version_before_dedup(monkeypatch):
    db = TranslationDB({
        'documents': [dict(id=DOC, device_uuid=DEVICE, parse_status='ready')],
        'document_translations': [row(), row(model_version='b', updated_at='2026-02-01')],
    })
    monkeypatch.setattr(translations, 'get_supabase_client', lambda: db)

    def versions(**kwargs):
        result = translations.get_translations(UUID(DOC), 'zh-CN', DEVICE, **kwargs)
        return [item.model_version for item in result.items]

    assert versions(model_version=' model-a ') == ['model-a']
    assert versions(model_version='missing') == []
    assert versions() == versions(model_version='  ') == ['b']


def test_collection_space_mismatch(monkeypatch, caplog):
    collection = SimpleNamespace(configuration_json={'hnsw': {'space': 'l2'}})
    client = Mock()
    client.get_or_create_collection.return_value = collection
    monkeypatch.setattr(chroma_client, 'get_chroma_client', lambda: client)
    assert chroma_client.get_or_create_collection('legacy', distance_space='cosine') is collection
    assert 'Chroma collection legacy distance space mismatch: expected=cosine actual=l2' in caplog.text


@pytest.mark.parametrize('space', ['cosine', 'l2', None, 'unknown'])
def test_distance_scores(space):
    assert rag._distance_to_similarity(.25, space=space) == .75
    assert rag._distance_to_similarity(2, space=space) == 0
    assert rag._distance_to_similarity(-1, space=space) == 1
    assert rag._distance_to_similarity(float('nan'), space=space) is None
    assert rag._distance_to_similarity(True, space=space) is None


def test_memory_embedding_outside_lock(monkeypatch):
    saved = dict(id=DOC, device_uuid=DEVICE, status='confirmed', allow_rag_index=True,
                 memory_type='note', content='example')
    client = Mock()
    client.table.return_value.insert.return_value.execute.return_value.data = [saved]
    entered, resume = Event(), Event()
    lock = memories._get_memory_lock(DEVICE, DOC)

    def embed(text):
        entered.set()
        assert resume.wait(5)
        return [1.0]

    def upsert(**kwargs):
        assert lock.locked()
        assert kwargs['embedding'] == [1.0]

    monkeypatch.setattr(memories, 'embed_memory', embed)
    monkeypatch.setattr(memories, '_memory', lambda *_: saved)
    upsert = Mock(side_effect=upsert)
    monkeypatch.setattr(memories, 'upsert_learning_memory_vector', upsert)
    with ThreadPoolExecutor(1) as pool:
        future = pool.submit(memories._save, client, saved)
        try:
            assert entered.wait(5)
            assert lock.acquire(blocking=False)
            lock.release()
        finally:
            resume.set()
        assert future.result(timeout=5) == saved
    upsert.assert_called_once()


def test_card_newer_write_survives_stale_cleanup(monkeypatch):
    original = dict(INDEXED, device_uuid=DEVICE, doc_id=DOC, id=DOC)
    current = original.copy()
    stored = {}
    deletes = []

    def upsert(**kwargs):
        stored.update(kwargs['metadatas'][0])
        assert stored['write_id']
        current['title'] = 'new revision'
        stored['write_id'] = 'other-writer'

    def delete(*, where):
        deletes.append(where)
        if all(stored.get(k) == v for clause in where['$and'] for k, v in clause.items()):
            stored.clear()

    collection = SimpleNamespace(upsert=upsert, delete=delete)
    monkeypatch.setattr(vectors, 'get_or_create_collection', lambda: collection)
    monkeypatch.setattr(vectors, 'clear_inline_rag_cache', lambda **kw: None)
    monkeypatch.setattr(cards, '_card', lambda *_: current)
    monkeypatch.setattr(cards, 'embed_card', lambda _: [1.0])
    cards._index_card(None, original)
    assert len(deletes) == 1 and stored['write_id'] == 'other-writer'
    assert vectors.delete_handwritten_card_vector(device_uuid=DEVICE, card_id=DOC, write_id='other-writer')
    assert not stored


def test_card_revoke_waits_for_upsert(monkeypatch):
    original = dict(INDEXED, device_uuid=DEVICE, doc_id=DOC, id=DOC)
    db = GateDB({TABLE: [original.copy()]})
    entered, revoking, resume = Event(), Event(), Event()
    get_lock = cards._get_card_lock
    lock = get_lock(DEVICE, DOC)
    removals = []

    def observe_lock(*args):
        if entered.is_set():
            revoking.set()
        return get_lock(*args)

    def embed(text):
        assert not lock.locked()
        return [1.0]

    def upsert(**kwargs):
        assert lock.locked()
        entered.set()
        assert resume.wait(5)

    def remove(**kwargs):
        assert lock.locked()
        removals.append(kwargs['write_id'])
        return True

    monkeypatch.setattr(cards, 'get_supabase_client', lambda: db)
    monkeypatch.setattr(cards, '_get_card_lock', observe_lock)
    monkeypatch.setattr(cards, 'embed_card', embed)
    monkeypatch.setattr(cards, 'upsert_handwritten_card_vector', upsert)
    monkeypatch.setattr(cards, 'delete_handwritten_card_vector', remove)
    with ThreadPoolExecutor(2) as pool:
        writing = pool.submit(cards._index_card, cards.scoped_client(db, DEVICE), original)
        try:
            assert entered.wait(5)
            payload = cards.HandwrittenCardUpdateRequest(allow_rag_index=False)
            revoke = pool.submit(cards.update_card, UUID(DOC), payload, DEVICE)
            assert revoking.wait(5)
            assert not removals and not revoke.done()
        finally:
            resume.set()
        with pytest.raises(HTTPException) as error:
            writing.result(timeout=5)
        assert error.value.status_code == 409
        assert not revoke.result(timeout=5)['allow_rag_index']
    assert len(removals) == 2 and removals[0] and removals[1] is None


def test_upload_task_eviction(monkeypatch):
    tasks = OrderedDict()
    monkeypatch.setattr(documents, '_UPLOAD_TASKS', tasks)
    monkeypatch.setattr(documents, '_MAX_UPLOAD_TASKS', 3)
    for key, status in zip('abcde', ['active', 'ready', 'failed', 'active', 'active']):
        documents._persist_upload_task(dict(task_id=key, status=status))
        assert len(tasks) <= documents._MAX_UPLOAD_TASKS
        if key == 'd':
            assert list(tasks) == ['a', 'c', 'd']
    assert list(tasks) == ['a', 'd', 'e']
    documents._update_upload_task('a', progress=1)
    documents._persist_upload_task(dict(task_id='d', status='active'))
    documents._persist_upload_task(dict(task_id='f', status='active'))
    assert list(tasks) == ['a', 'd', 'f']


def test_generation_eviction_invalidates_inflight(monkeypatch):
    from app.services import rag_cache

    generations = OrderedDict()
    monkeypatch.setattr(rag_cache, '_device_cache_generations', generations)
    monkeypatch.setattr(rag_cache, '_inline_cache', OrderedDict())
    monkeypatch.setattr(rag_cache, '_global_cache_generation', 0)
    monkeypatch.setattr(rag_cache, '_MAX_DEVICE_GENERATIONS', 2)
    rag.clear_inline_rag_cache('a')
    old = rag._capture_cache_generation('b')
    assert rag._capture_cache_generation('a') == (0, 1)
    rag.clear_inline_rag_cache('c')
    assert list(generations) == ['a', 'c'] and rag_cache._global_cache_generation == 1
    rag.clear_inline_rag_cache('a')
    assert rag._capture_cache_generation('b') != old
    assert list(generations) == ['a', 'b'] and rag_cache._global_cache_generation == 2


@pytest.mark.parametrize('auto', [False, True])
def test_concurrent_mind_sync_trigger(monkeypatch, auto):
    entered, competing, resume = Event(), Event(), Event()
    archives = []
    get_lock = mind_sync._get_mind_sync_lock

    def observe_lock(device):
        if entered.is_set():
            competing.set()
        return get_lock(device)

    def create(**kwargs):
        entered.set()
        assert resume.wait(5)
        archive = {'id': len(archives) + 1}
        archives.append(archive)
        return archive

    monkeypatch.setattr(mind_sync, '_get_mind_sync_lock', observe_lock)
    monkeypatch.setattr(mind_sync, 'get_supabase_client', Mock())
    monkeypatch.setattr(mind_sync, '_reap_stale_pending', Mock())
    monkeypatch.setattr(mind_sync, '_fetch_pending_mind_sync_archive', lambda *_: archives[0] if archives else None)
    monkeypatch.setattr(mind_sync, '_fetch_recent_mind_sync_documents', lambda *_: [dict(id=DOC)])
    monkeypatch.setattr(mind_sync, '_create_mind_sync_archive', create)
    monkeypatch.setattr(mind_sync, '_to_trigger_response', lambda item: item)

    def trigger(automatic):
        if automatic:
            return asyncio.run(mind_sync.auto_trigger_mind_sync_if_needed(
                mind_sync.MindSyncAutoTriggerRequest(), BackgroundTasks(), DEVICE))
        return asyncio.run(mind_sync.trigger_mind_sync(
            mind_sync.MindSyncTriggerRequest(), BackgroundTasks(), DEVICE))

    with ThreadPoolExecutor(2) as pool:
        first = pool.submit(trigger, False)
        try:
            assert entered.wait(5)
            second = pool.submit(trigger, auto)
            assert competing.wait(5)
            assert get_lock(DEVICE).locked()
        finally:
            resume.set()
        assert first.result(timeout=5) == {'id': 1}
        result = second.result(timeout=5)
        assert result.reason == 'pending_exists' if auto else result == {'id': 1}
    assert len(archives) == 1
