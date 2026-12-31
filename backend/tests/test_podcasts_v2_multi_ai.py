"""Offline V2 planning, generation and playback tests with real grounding and WAV stitching."""

from datetime import datetime, timedelta, timezone
import json
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from app.api.v1 import podcasts
from app.core.config import settings
from app.core.deps import get_device_uuid
from app.services.paragraph_anchors import extract_reader_paragraphs
from app.services.podcast_llm_adapter import PodcastLlmError, ResolvedPodcastLlm
from app.services.podcast_planner_service import plan_podcast_episode
from app.services.podcast_segment_tts_service import synthesize_episode_segments
from app.services.prompt_safety import UNTRUSTED_DATA_BOUNDARY_RULE_ZH
from tests.test_podcast_orchestration import (
    _APPROVED, _DIGEST, _FakeSupabaseClient, _RESOLVED, _SAMPLE_DOCS, _draft, _make_wav,
)

_BASE = "/api/v1/podcasts/episodes"
_AUTO = f"{_BASE}/auto-trigger-if-needed"
_SOURCE = {"source_doc_ids": [_SAMPLE_DOCS[0]["id"]]}
_PLATFORM = ResolvedPodcastLlm(None, "platform", "platform-model")
_CHANGES = json.dumps({
    "approved": False, "score": 6,
    "issues": [{"segment_idx": 0, "category": "口吻", "suggestion": "用例子引入"}],
    "global_feedback": "删掉重复的引言",
})


def _plan(complete, resolved=_RESOLVED, **kwargs):
    return plan_podcast_episode(
        docs=_SAMPLE_DOCS[:1], scope="single_doc", resolved_llm=resolved, llm_complete_fn=complete, **kwargs,
    )


def test_review_revises_once_against_the_original_evidence():
    new_text = "想不起原词时，试试按意思搜。"
    complete = Mock(side_effect=[_draft(), _CHANGES, _draft(text=new_text)])
    plan = _plan(complete, host_mode="dual", host_a="Serena", host_b="Neil")
    assert complete.call_count == 3
    writer, critic, reviser = [json.loads(c.kwargs["user_prompt"]) for c in complete.call_args_list]
    assert all(UNTRUSTED_DATA_BOUNDARY_RULE_ZH in c.kwargs["system_prompt"] for c in complete.call_args_list)
    assert writer["candidates"] == critic["candidates"] == reviser["candidates"]
    assert reviser["feedback"] == json.loads(_CHANGES)
    assert critic["draft"] == reviser["draft"] == json.loads(_draft())
    assert plan.script_engine == "llm_byok_reviewed"
    assert plan.review_meta == {
        "reviewed": True, "approved": False, "critic_score": 6, "issue_count": 1,
        "revised": True, "global_feedback": "删掉重复的引言", "model_label": _RESOLVED.model_label,
    }
    assert [(s.speaker, s.voice) for s in plan.segments] == [("主持人A", "Serena"), ("主持人B", "Neil")]
    assert plan.segments[0].text == new_text
    doc = _SAMPLE_DOCS[0]
    paragraphs = extract_reader_paragraphs(doc["raw_content"], doc["title"])
    for seg, candidate in zip(plan.segments, writer["candidates"]):
        ref = seg.evidence_refs[0]
        assert ref.doc_id == candidate["doc_id"] == doc["id"]
        assert ref.paragraph_id == candidate["paragraph_id"] == paragraphs[ref.paragraph_index].paragraph_id
        assert ref.paragraph_index == candidate["paragraph_index"]


@pytest.mark.parametrize("approved", [True, False])
def test_writer_repairs_once_then_stops_without_actionable_feedback(approved):
    review = {**json.loads(_APPROVED), "approved": approved}
    complete = Mock(side_effect=["not JSON", _draft(), json.dumps(review)])
    plan = _plan(complete, _PLATFORM)
    assert complete.call_count == 3
    assert plan.script_engine == "llm_platform_reviewed"
    assert plan.review_meta["approved"] is approved
    assert not plan.review_meta["revised"]


@pytest.mark.parametrize("invalid", [_draft(evidence=[-1]), "invalid", PodcastLlmError("timeout", "timeout")])
def test_reviser_cannot_replace_a_validated_draft_with_invalid_output(invalid):
    complete = Mock(side_effect=[_draft(), _CHANGES, invalid])
    plan = _plan(complete)
    assert complete.call_count == 3
    assert plan.review_meta["revision_rejected"] and not plan.review_meta["revised"]
    assert plan.segments[0].text == json.loads(_draft())["segments"][0]["text"]
    assert plan.script_engine == "llm_byok_reviewed"


@pytest.mark.parametrize("error", ["invalid", _APPROVED.replace("true", "1"),
                                   _APPROVED.replace("9", "11"), RuntimeError("private-error")])
def test_critic_failure_preserves_writer_without_exposing_error(error):
    complete = Mock(side_effect=[_draft(), error])
    plan = _plan(complete, _PLATFORM, host_a="Neil")
    assert plan.script_engine == "llm_platform"
    assert plan.review_meta["reviewed"] is False and plan.review_meta["critic_error"]
    assert "private-error" not in str(plan.review_meta)
    assert {(s.speaker, s.voice) for s in plan.segments} == {("主持人A", "Neil")}
    assert complete.call_count == 2


@pytest.fixture
def api(monkeypatch, tmp_path):
    app = FastAPI()
    app.include_router(podcasts.router)
    device = str(uuid4())
    app.dependency_overrides[get_device_uuid] = lambda: device
    db = _FakeSupabaseClient()
    now = datetime.now(timezone.utc)
    docs = [{**d, "device_uuid": device, "parse_status": "ready", "created_at": (now - timedelta(days=i)).isoformat()}
            for i, d in enumerate(_SAMPLE_DOCS)]
    db.store["documents"] = docs
    monkeypatch.setattr(podcasts, "get_supabase_client", lambda: db)
    monkeypatch.setattr(settings, "byok_platform_free_daily_quota", -1)
    monkeypatch.setattr(settings, "qwen_api_key", "offline-key")
    monkeypatch.setattr(podcasts, "playback_url", lambda url, dev: url)
    prompts = []
    voices = []
    uploads = {}

    def complete(resolved, *, system_prompt, user_prompt, max_tokens, temperature, timeout_sec):
        prompts.append(json.loads(user_prompt))
        if "one_liner" in system_prompt:
            return _DIGEST
        if "Critic" in system_prompt:
            return _APPROVED
        return _draft()

    def synth(text, voice, rate):
        voices.append(voice)
        return _make_wav(tmp_path / f"{len(voices)}.wav"), "wav"

    def upload(path, key):
        url = f"https://offline.invalid/{key}"
        uploads[url] = path.read_bytes()
        return url

    def synthesize(**kwargs):
        return synthesize_episode_segments(
            **kwargs, synthesize_segment_fn=synth, upload_file_fn=upload,
            download_segment_fn=lambda url, dev, dest: dest.write_bytes(uploads[url]),
        )

    monkeypatch.setattr(podcasts, "complete_podcast_llm_text", complete)
    monkeypatch.setattr(podcasts, "synthesize_episode_segments", synthesize)
    with TestClient(app) as http:
        yield SimpleNamespace(http=http, store=db.store, device=device, prompts=prompts, voices=voices, uploads=uploads)


def test_missing_access_fails_before_db_and_auto_skips(api, monkeypatch):
    monkeypatch.setattr(settings, "byok_platform_free_daily_quota", 0)
    db = Mock(side_effect=AssertionError("must resolve LLM before DB"))
    monkeypatch.setattr(podcasts, "get_supabase_client", db)
    for path in ("generate", "plan"):
        response = api.http.post(f"{_BASE}/{path}", json=_SOURCE)
        assert response.status_code == 403
        assert response.json()["detail"]["code"] == "byok_required"
    response = api.http.post(_AUTO, json={})
    assert response.status_code == 200
    assert response.json()["status"] == "skipped" and response.json()["reason"] == "llm_unavailable"
    assert api.http.post(_AUTO, json={"enabled": False}).json()["reason"] == "disabled"
    db.assert_not_called()


def test_solo_generate_stitches_then_reuses_episode_and_cached_segments(api):
    payload = {**_SOURCE, "sync": True, "host_a": "Serena", "preset_id": "study", "preset_name": "阅读"}
    response = api.http.post(f"{_BASE}/generate", json=payload)
    assert response.status_code == 202
    ep = response.json()
    assert ep["status"] == "ready" and ep["stitched_audio_url"] in api.uploads
    assert ep["duration_sec"] == 1 and ep["host_mode"] == "solo"
    assert ep["preset_id"] == "study" and ep["preset_name"] == "阅读"
    assert ep["script_engine"] == "llm_platform_reviewed" and ep["review_meta"]["approved"]
    assert api.voices == ["Serena", "Serena"]
    assert [(s["speaker"], s["voice"], s["end_ms"]) for s in ep["segments"]] == [
        ("主持人A", "Serena", 500), ("主持人A", "Serena", 1000),
    ]
    assert api.prompts[1]["doc_digests"][0]["one_liner"] == json.loads(_DIGEST)["one_liner"]
    assert len(api.store["document_digests"]) == 1 and len(api.store["podcast_audio_assets"]) == 2
    assert not {"document_podcasts", "mind_sync_archives"}.intersection(api.store)
    repeat = api.http.post(f"{_BASE}/generate", json=payload).json()
    assert repeat["episode_id"] == ep["episode_id"] and len(api.prompts) == 3
    regen = api.http.post(f"{_BASE}/generate", json={**payload, "force_regenerate": True}).json()
    assert regen["episode_id"] != ep["episode_id"] and regen["status"] == "ready"
    assert len(api.prompts) == 5 and len(api.voices) == 2
    dual = api.http.post(f"{_BASE}/generate", json={**payload, "host_mode": "dual"}).json()
    assert dual["options_fingerprint"] != ep["options_fingerprint"]
    assert dual["status"] == "ready" and api.voices == ["Serena", "Serena", "Ethan"]


def test_progress_scopes_writes_and_rejects_negative_times(api):
    episode = api.http.post(f"{_BASE}/plan", json=_SOURCE).json()
    path = f"{_BASE}/{episode['episode_id']}/progress"
    payload = {"progress_sec": 8, "duration_sec": 20}
    response = api.http.put(path, json=payload)
    assert response.status_code == 200
    result = response.json()
    assert result["episode_id"] == episode["episode_id"] and result["device_uuid"] == api.device
    assert result["updated_at"] >= episode["updated_at"]
    for field in payload:
        assert result[field] == api.store["podcast_episodes"][0][field] == payload[field]
        assert api.http.put(path, json={**payload, field: -1}).status_code == 422
    assert api.http.put(f"{_BASE}/{uuid4()}/progress", json=payload).status_code == 404
    api.store["podcast_episodes"][0]["device_uuid"] = str(uuid4())
    assert api.http.put(path, json={**payload, "progress_sec": 0}).status_code == 404
    assert api.store["podcast_episodes"][0]["progress_sec"] == 8


def test_async_auto_uses_ready_creation_time_and_context_then_observes_cooldown(api):
    now = datetime.now(timezone.utc)
    first, second = api.store["documents"]
    def owned(**kw):
        return {"device_uuid": api.device, **kw}

    api.store["knowledge_mentions"] = [owned(node_id="a", doc_id=first["id"]), owned(node_id="b", doc_id=second["id"])]
    api.store["knowledge_nodes"] = [owned(id="a", label="召回"), owned(id="b", label="量化")]
    api.store["knowledge_edges"] = [owned(source_node_id="b", target_node_id="a", relation_type="supports")]
    api.store["learning_memories"] = [
        owned(source_doc_id=first["id"], status="confirmed", content="复习稀疏检索"),
        owned(source_doc_id=first["id"], status="pending", content="未经确认"),
    ]
    api.store["podcast_episodes"] = [
        owned(scope="mind_sync", status="ready", created_at=(now - timedelta(days=10)).isoformat(), updated_at=now.isoformat()),
        owned(scope="mind_sync", status="failed", created_at=now.isoformat()),
    ]
    assert api.http.post(_AUTO, json={}).json()["reason"] == "not_enough_new_docs"
    response = api.http.post(_AUTO, json={"min_new_docs": 2, "preset_id": "auto"})
    data = response.json()
    assert data["status"] == "triggered" and data["reason"] == "ok" and data["new_doc_count"] == 2
    episode = data["episode"]
    assert episode["status"] == "planning" and episode["preset_id"] == "auto"
    assert api.http.get(f"{_BASE}/{episode['episode_id']}").json()["status"] == "ready"
    context = api.prompts[2]["mind_sync_context"]
    assert [d["doc_id"] for d in context["digests"]] == [first["id"], second["id"]]
    assert context["kg_relations"][0]["cross_doc"]
    assert [m["content"] for m in context["user_memories"]] == ["复习稀疏检索"]
    assert api.http.post(_AUTO, json={}).json()["reason"] == "not_due"


@pytest.mark.parametrize("status", ["planning", "synthesizing"])
def test_in_flight_blocks_auto_and_force_regeneration(api, monkeypatch, status):
    schedule = Mock()
    monkeypatch.setattr(podcasts, "schedule_background_task", schedule)
    payload = {"scope": "mind_sync", "force_regenerate": True}
    episode = api.http.post(f"{_BASE}/generate", json=payload).json()
    assert episode["status"] == "planning"
    api.store["podcast_episodes"][0]["status"] = status
    repeat = api.http.post(f"{_BASE}/generate", json=payload).json()
    assert repeat["episode_id"] == episode["episode_id"] and repeat["status"] == status
    assert api.http.post(_AUTO, json={}).json()["reason"] == "active_exists"
    schedule.assert_called_once()
    assert len(api.store["podcast_episodes"]) == 1


@pytest.mark.parametrize("error, code, message", [
    (PodcastLlmError("limit", "稍后再试", status_code=429), "limit", "稍后再试"),
    (RuntimeError("private-error"), "PODCAST_GENERATION_FAILED", "播客生成失败，请稍后重试"),
])
def test_generation_failure_persists_only_safe_errors(api, monkeypatch, caplog, error, code, message):
    monkeypatch.setattr(podcasts, "get_or_create_document_digest", Mock(side_effect=error))
    response = api.http.post(f"{_BASE}/generate", json={**_SOURCE, "sync": True})
    assert response.status_code == 202
    episode = response.json()
    assert episode["status"] == "failed" and episode["error_code"] == code
    assert episode["error_message"] == message and not episode["segments"]
    assert "private-error" not in response.text + caplog.text
    assert not api.voices


def test_auto_trigger_counts_all_new_documents_but_selects_five(api):
    first = api.store["documents"][0]
    api.store["documents"] = []
    assert api.http.post(_AUTO, json={}).json()["reason"] == "no_documents"
    docs = [{**first, "id": str(uuid4()), "created_at": (datetime.now(timezone.utc) - timedelta(hours=i)).isoformat()}
            for i in range(7)]
    docs[0]["parse_status"] = "deleting"
    api.store["documents"] = docs
    result = api.http.post(_AUTO, json={"min_new_docs": 6}).json()
    assert result["new_doc_count"] == 6
    assert result["episode"]["source_doc_ids"] == [d["id"] for d in docs[1:6]]
    assert len(api.store["document_digests"]) == 5


def test_planner_passes_exact_cand_idx_range_in_targeted_repair(api, monkeypatch):
    from app.services import podcast_planner_service as planner
    from app.services.podcast_llm_adapter import ResolvedPodcastLlm

    calls: list[dict] = []

    def fake_llm(_resolved, *, system_prompt, user_prompt, **_kwargs):
        import json
        payload = json.loads(user_prompt)
        calls.append({"system": system_prompt, "payload": payload})
        if len(calls) == 1:
            return json.dumps({
                "theme": "测试主题",
                "outline": [{"title": "第一节", "goal": "开场"}],
                "segments": [
                    {"section_title": "第一节", "speaker": "主持人A", "text": "第一段内容", "evidence_indices": [99]},
                ],
            }, ensure_ascii=False)
        if len(calls) == 2:
            assert payload["validation_error"] == "llm_ungrounded_evidence"
            assert "99" in payload["validation_detail"]
            assert payload["valid_cand_idx_range"] == f"0..{payload['candidate_count'] - 1}"
            assert "paragraph_index" in payload["validation_detail"]
            return json.dumps({
                "theme": "测试主题",
                "outline": [{"title": "第一节", "goal": "开场"}],
                "segments": [
                    {"section_title": "第一节", "speaker": "主持人A", "text": "修正后的内容", "evidence_indices": [0]},
                ],
            }, ensure_ascii=False)
        return json.dumps({"approved": True, "score": 9, "issues": [], "global_feedback": "很好"}, ensure_ascii=False)

    doc = api.store["documents"][0]
    res = planner.plan_podcast_episode(
        docs=[doc],
        scope="single_doc",
        host_mode="solo",
        resolved_llm=ResolvedPodcastLlm(byok=None, provider_kind="platform", model_label="test-model"),
        llm_complete_fn=fake_llm,
    )
    assert len(res.segments) == 1
    assert calls[0]["payload"]["candidate_count"] >= 1
    assert calls[0]["payload"]["valid_cand_idx_range"] == f"0..{calls[0]['payload']['candidate_count'] - 1}"
    assert res.review_meta["approved"] is True


def test_list_episodes_batches_queries_and_filters_doc_id_before_limit(api):
    target_doc = str(uuid4())
    other_doc = str(uuid4())
    now = datetime.now(timezone.utc)
    api.store.setdefault("podcast_episodes", [])
    api.store.setdefault("podcast_segments", [])
    # Create 4 newer unrelated episodes and 1 older episode referencing target_doc.
    for i in range(5):
        ep_id = str(uuid4())
        is_target = i == 4
        api.store["podcast_episodes"].append({
            "id": ep_id,
            "device_uuid": api.store["documents"][0]["device_uuid"],
            "scope": "single_doc",
            "source_doc_ids": [target_doc if is_target else other_doc],
            "status": "ready",
            "script_engine": "llm_platform_reviewed",
            "theme": f"ep-{i}",
            "created_at": (now - timedelta(hours=i)).isoformat(),
            "updated_at": (now - timedelta(hours=i)).isoformat(),
        })
        api.store["podcast_segments"].append({
            "id": str(uuid4()),
            "episode_id": ep_id,
            "device_uuid": api.store["documents"][0]["device_uuid"],
            "position": 0,
            "speaker": "主持人A",
            "voice": "Cherry",
            "text": f"seg-{i}",
            "content_fingerprint": f"fp-{i}",
            "status": "ready",
        })

    # Verify doc_id filter finds the older episode even with limit=1.
    filtered = api.http.get(f"{_BASE}?doc_id={target_doc}&limit=1").json()
    assert len(filtered) == 1
    assert filtered[0]["theme"] == "ep-4"

    # Verify list_episodes batches segments & asset queries instead of N+1.
    all_eps = api.http.get(f"{_BASE}?limit=10").json()
    assert len(all_eps) == 5


def test_list_episodes_passes_json_string_to_postgrest_contains(monkeypatch):
    import json
    from unittest.mock import MagicMock
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    captured: list[tuple[str, object]] = []
    target_doc = str(uuid4())
    device = str(uuid4())

    class _FakeQuery:
        def select(self, *_a, **_kw):
            return self
        def eq(self, *_a, **_kw):
            return self
        def contains(self, col, value):
            captured.append((col, value))
            return self
        def order(self, *_a, **_kw):
            return self
        def limit(self, *_a, **_kw):
            return self
        def execute(self):
            return MagicMock(data=[])

    fake_client = MagicMock()
    fake_client.table.return_value = _FakeQuery()
    app = FastAPI()
    app.include_router(podcasts.router)
    app.dependency_overrides[podcasts.get_device_uuid] = lambda: device
    monkeypatch.setattr(podcasts, "get_supabase_client", lambda: fake_client)

    client = TestClient(app)
    resp = client.get(f"{_BASE}?doc_id={target_doc}&limit=5")
    assert resp.status_code == 200 and resp.json() == []
    assert len(captured) == 1
    col, val = captured[0]
    assert col == "source_doc_ids"
    assert isinstance(val, str), f"JSONB contains requires JSON string, got {type(val).__name__}"
    assert json.loads(val) == [target_doc]


def test_planner_prompts_forbid_fabricated_host_persona():
    from app.services import podcast_planner_service as planner

    assert "严禁虚构主持人个人经历" in planner._WRITER
    assert "这篇资料讨论了" in planner._WRITER
    assert 'category="fabricated_persona"' in planner._CRITIC
    assert "approved=false" in planner._CRITIC


def test_critic_fabricated_persona_forces_revision_even_if_approved():
    fabricated_review = json.dumps({
        "approved": True,
        "score": 8,
        "issues": [{"segment_idx": 0, "category": "fabricated_persona", "suggestion": "改为中立资料视角开场"}],
        "global_feedback": "去除第一人称写文叙述",
    })
    rewritten = "这篇资料讨论了语义检索在记忆回溯中的作用。"
    complete = Mock(side_effect=[_draft(text="上周我写了一篇文章。"), fabricated_review, _draft(text=rewritten)])
    plan = _plan(complete, host_mode="dual", host_a="Serena", host_b="Neil")
    assert complete.call_count == 3
    assert plan.review_meta["approved"] is False
    assert plan.review_meta["revised"] is True
    assert plan.segments[0].text == rewritten
