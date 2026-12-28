"""Offline tests for Phase C-1 podcast orchestration, dual-engine planner, and segment TTS cache."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4
import wave

from fastapi.testclient import TestClient
import pytest

from app.core.byok import ByokLlmConfig
from app.core.deps import get_device_uuid
from app.services.byok_llm_client import ByokUpstreamError
from app.services.podcast_planner_service import (
    compute_options_fingerprint,
    compute_segment_fingerprint,
    plan_podcast_episode,
)
from app.services.podcast_segment_tts_service import synthesize_episode_segments


def _make_wav(path: Path, *, duration_ms: int = 500, framerate: int = 16000) -> Path:
    nframes = int(framerate * (duration_ms / 1000.0))
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(framerate)
        wf.writeframes(b"\x00\x00" * nframes)
    return path


class _InMemoryTable:
    def __init__(self, store: dict[str, list[dict]], name: str):
        self._store = store
        self._name = name
        self._op = "select"
        self._payload = None
        self._filters: list[tuple[str, str, object]] = []
        self._order_col: str | None = None
        self._order_desc = False
        self._limit: int | None = None

    def select(self, *_args, **_kwargs):
        self._op = "select"
        return self

    def insert(self, payload):
        self._op = "insert"
        self._payload = payload
        return self

    def update(self, payload):
        self._op = "update"
        self._payload = payload
        return self

    def delete(self):
        self._op = "delete"
        return self

    def eq(self, col: str, val):
        self._filters.append(("eq", col, val))
        return self

    def in_(self, col: str, vals):
        self._filters.append(("in", col, set(vals)))
        return self

    def order(self, col: str, desc: bool = False):
        self._order_col = col
        self._order_desc = desc
        return self

    def limit(self, n: int):
        self._limit = n
        return self

    def _matches(self, row: dict) -> bool:
        for op, col, val in self._filters:
            if op == "eq" and row.get(col) != val:
                return False
            if op == "in" and row.get(col) not in val:
                return False
        return True

    def execute(self):
        rows = self._store.setdefault(self._name, [])
        if self._op == "insert":
            items = self._payload if isinstance(self._payload, list) else [self._payload]
            inserted = []
            for item in items:
                copy = dict(item)
                copy.setdefault("id", str(uuid4()))
                if self._name == "podcast_audio_assets":
                    for existing in rows:
                        if (
                            existing.get("device_uuid") == copy.get("device_uuid")
                            and existing.get("content_fingerprint") == copy.get("content_fingerprint")
                        ):
                            raise RuntimeError("23505 podcast_audio_assets_device_fingerprint_unique")
                rows.append(copy)
                inserted.append(dict(copy))
            return SimpleNamespace(data=inserted)

        matched = [r for r in rows if self._matches(r)]
        if self._op == "update":
            updated = []
            for r in matched:
                r.update(self._payload)
                updated.append(dict(r))
            return SimpleNamespace(data=updated)
        if self._op == "delete":
            self._store[self._name] = [r for r in rows if not self._matches(r)]
            return SimpleNamespace(data=[dict(r) for r in matched])
        if self._order_col:
            matched.sort(key=lambda r: (r.get(self._order_col) is None, r.get(self._order_col)), reverse=self._order_desc)
        if self._limit is not None:
            matched = matched[: self._limit]
        return SimpleNamespace(data=[dict(r) for r in matched])


class _FakeSupabaseClient:
    def __init__(self):
        self.store: dict[str, list[dict]] = {}

    def table(self, name: str) -> _InMemoryTable:
        return _InMemoryTable(self.store, name)


_SAMPLE_DOCS = [
    {
        "id": str(uuid4()),
        "title": "混合检索设计",
        "raw_content": (
            "# 混合检索设计\n\n"
            "第一段说明向量检索擅长语义召回，适合模糊问题。\n\n"
            "第二段讨论 BM25 关键字检索对精确术语和代码名的优势。\n\n"
            "第三段提出融合 RRF 重排能够在移动端降低误命中率。\n\n"
            "第四段给出延迟约束与离线缓存边界。"
        ),
    },
    {
        "id": str(uuid4()),
        "title": "端侧量化实践",
        "raw_content": (
            "# 端侧量化实践\n\n"
            "INT4 量化压缩模型内存占用，同时保持可接受召回精度。\n\n"
            "算子回退策略保障 WebView 与不同 NPU 的稳定性。"
        ),
    },
]


@pytest.mark.parametrize("mode", ["overview", "deep_dive", "debate", "qa", "review", "compare"])
def test_deterministic_planner_supports_all_six_modes_with_evidence(mode: str):
    plan = plan_podcast_episode(
        docs=_SAMPLE_DOCS,
        scope="mind_sync",
        mode=mode,  # type: ignore[arg-type]
        focus_topic="量化 召回",
        target_length="short",
        density="balanced",
        host_a="Cherry",
        host_b="Ethan",
        use_llm=False,
    )
    assert plan.script_engine == "deterministic"
    assert len(plan.segments) == 4
    assert len(plan.outline) == 4
    for seg in plan.segments:
        assert seg.speaker in ("主持人A", "主持人B")
        assert len(seg.evidence_refs) >= 1
        assert seg.evidence_refs[0].paragraph_id.startswith("rvp-")


def test_hybrid_planner_uses_byok_llm_and_falls_back_on_invalid_or_error():
    cfg = ByokLlmConfig("openai_chat", "https://api.openai.com/v1", "sk-test-secret-123456", "gpt-4o-mini")

    valid_json = json.dumps(
        {
            "theme": "LLM 精讲：混合检索",
            "outline": [{"title": "切入", "goal": "引出主题"}],
            "segments": [
                {
                    "section_title": "切入",
                    "speaker": "主持人A",
                    "text": "我们今天专门围绕混合检索和量化召回聊聊这两篇文档的核心差异。",
                    "evidence_indices": [0],
                },
                {
                    "section_title": "收束",
                    "speaker": "主持人B",
                    "text": "结合 BM25 与向量召回后再做重排，可以同时兼顾精确匹配与语义泛化。",
                    "evidence_indices": [1],
                },
            ],
        },
        ensure_ascii=False,
    )
    plan_ok = plan_podcast_episode(
        docs=_SAMPLE_DOCS,
        scope="mind_sync",
        mode="compare",
        byok_config=cfg,
        llm_complete_fn=lambda *_a, **_kw: valid_json,
    )
    assert plan_ok.script_engine == "llm_byok"
    assert plan_ok.fallback_reason is None
    assert len(plan_ok.segments) == 2
    assert plan_ok.segments[0].evidence_refs[0].paragraph_id is not None

    # Ungrounded anchor falls back gracefully to deterministic engine.
    bad_anchor = json.dumps(
        {
            "theme": "坏输出",
            "segments": [{"section_title": "x", "speaker": "主持人A", "text": "无锚点", "evidence_indices": [99]}],
        }
    )
    plan_ungrounded = plan_podcast_episode(
        docs=_SAMPLE_DOCS,
        scope="mind_sync",
        byok_config=cfg,
        llm_complete_fn=lambda *_a, **_kw: bad_anchor,
    )
    assert plan_ungrounded.script_engine == "deterministic"
    assert plan_ungrounded.fallback_reason == "llm_ungrounded_evidence"

    # Upstream error falls back gracefully to deterministic engine.
    def _boom(*_a, **_kw):
        raise ByokUpstreamError("byok_rate_limited", "rate limited")

    plan_err = plan_podcast_episode(
        docs=_SAMPLE_DOCS,
        scope="mind_sync",
        byok_config=cfg,
        llm_complete_fn=_boom,
    )
    assert plan_err.script_engine == "deterministic"
    assert plan_err.fallback_reason == "byok_rate_limited"


def test_segment_tts_cache_reuse_and_partial_retry_zero_duplicate_synthesis(tmp_path: Path):
    client = _FakeSupabaseClient()
    device_uuid = str(uuid4())
    episode_id = str(uuid4())
    now_iso = datetime.now(timezone.utc).isoformat()

    texts = ["第一段台词内容。", "第二段台词内容。", "第三段台词内容。", "第四段台词内容。"]
    client.store["podcast_episodes"] = [
        {
            "id": episode_id,
            "device_uuid": device_uuid,
            "scope": "single_doc",
            "source_doc_ids": [_SAMPLE_DOCS[0]["id"]],
            "host_a": "Cherry",
            "host_b": "Ethan",
            "speech_rate": "normal",
            "status": "draft",
            "revision": 1,
            "stitched_audio_url": "",
            "created_at": now_iso,
            "updated_at": now_iso,
        }
    ]
    seg_ids = []
    client.store["podcast_segments"] = []
    for idx, text in enumerate(texts):
        sid = str(uuid4())
        seg_ids.append(sid)
        voice = "Cherry" if idx % 2 == 0 else "Ethan"
        fp = compute_segment_fingerprint(text=text, voice=voice, speech_rate="normal")
        client.store["podcast_segments"].append(
            {
                "id": sid,
                "episode_id": episode_id,
                "device_uuid": device_uuid,
                "position": idx,
                "section_title": f"S{idx}",
                "speaker": "主持人A" if idx % 2 == 0 else "主持人B",
                "voice": voice,
                "speech_rate": "normal",
                "text": text,
                "evidence_refs": [{"doc_id": _SAMPLE_DOCS[0]["id"], "paragraph_index": idx}],
                "content_fingerprint": fp,
                "status": "pending",
                "audio_asset_id": None,
                "duration_ms": 0,
                "updated_at": now_iso,
            }
        )

    synth_calls: list[str] = []
    uploaded_wavs: dict[str, bytes] = {}
    fail_once = {"triggered": True}

    def fake_synth(text: str, voice: str, rate: str):
        synth_calls.append(text)
        if text == texts[2] and fail_once["triggered"]:
            fail_once["triggered"] = False
            raise RuntimeError("timeout upstream")
        p = tmp_path / f"seg-{len(synth_calls)}.wav"
        return _make_wav(p, duration_ms=500), "wav"

    def fake_upload(local_path: Path, object_key: str) -> str:
        url = f"https://bucket.example.com/{object_key}"
        uploaded_wavs[url] = local_path.read_bytes()
        return url

    def fake_download(url: str, _dev: str, dest: Path) -> None:
        dest.write_bytes(uploaded_wavs[url])

    # Run 1: segment #3 fails -> partial_failed; 3 segments succeeded and cached!
    res1 = synthesize_episode_segments(
        client=client,
        device_uuid=device_uuid,
        episode_id=episode_id,
        synthesize_segment_fn=fake_synth,
        upload_file_fn=fake_upload,
        download_segment_fn=fake_download,
    )
    assert res1["status"] == "partial_failed"
    assert res1["synthesized_segments"] == 3
    assert res1["failed_segments"] == 1
    assert len(synth_calls) == 4

    # Run 2: retry ONLY failed segment #3 -> ONLY 1 TTS call! All 4 stitched accurately!
    synth_calls.clear()
    res2 = synthesize_episode_segments(
        client=client,
        device_uuid=device_uuid,
        episode_id=episode_id,
        target_segment_ids={seg_ids[2]},
        synthesize_segment_fn=fake_synth,
        upload_file_fn=fake_upload,
        download_segment_fn=fake_download,
    )
    assert res2["status"] == "ready"
    assert res2["synthesized_segments"] == 1
    assert res2["reused_segments"] == 3
    assert synth_calls == [texts[2]]
    assert res2["duration_sec"] == 2
    segs_after = sorted(client.store["podcast_segments"], key=lambda r: r["position"])
    assert [(s["start_ms"], s["end_ms"]) for s in segs_after] == [
        (0, 500),
        (500, 1000),
        (1000, 1500),
        (1500, 2000),
    ]

    # Run 3: edit ONLY segment #2 text -> re-synthesize calls TTS ONLY for segment #2!
    synth_calls.clear()
    new_text = "第二段修改后的新文案。"
    seg2 = segs_after[1]
    seg2["text"] = new_text
    seg2["content_fingerprint"] = compute_segment_fingerprint(text=new_text, voice="Ethan", speech_rate="normal")
    seg2["status"] = "pending"
    seg2["audio_asset_id"] = None

    res3 = synthesize_episode_segments(
        client=client,
        device_uuid=device_uuid,
        episode_id=episode_id,
        synthesize_segment_fn=fake_synth,
        upload_file_fn=fake_upload,
        download_segment_fn=fake_download,
    )
    assert res3["status"] == "ready"
    assert res3["synthesized_segments"] == 1
    assert res3["reused_segments"] == 3
    assert synth_calls == [new_text]


def test_podcasts_api_revision_lock_and_private_no_store_header(monkeypatch):
    from main import app
    from app.api.v1 import podcasts as podcasts_api

    fake_client = _FakeSupabaseClient()
    dev_id = str(uuid4())
    doc_id = _SAMPLE_DOCS[0]["id"]
    fake_client.store["documents"] = [{**_SAMPLE_DOCS[0], "device_uuid": dev_id, "status": "ready"}]

    monkeypatch.setattr(podcasts_api, "get_supabase_client", lambda: fake_client)
    monkeypatch.setattr(podcasts_api, "scoped_client", lambda c, _dev: c)
    app.dependency_overrides[get_device_uuid] = lambda: dev_id

    try:
        http = TestClient(app)
        resp = http.post(
            "/api/v1/podcasts/episodes/plan",
            json={
                "scope": "single_doc",
                "source_doc_ids": [doc_id],
                "mode": "debate",
                "focus_topic": "重排",
                "target_length": "short",
                "use_llm": False,
            },
        )
        assert resp.status_code == 201
        assert "private" in resp.headers.get("cache-control", "")
        assert "no-store" in resp.headers.get("cache-control", "")
        ep = resp.json()
        ep_id = ep["episode_id"]
        assert ep["revision"] == 1
        assert ep["mode"] == "debate"
        assert "segment_cache" in ep["capabilities"]

        # Stale expected_revision triggers 409 revision_conflict.
        conflict = http.put(
            f"/api/v1/podcasts/episodes/{ep_id}/script",
            json={
                "expected_revision": 99,
                "segments": [{"speaker": "主持人A", "text": "更新内容", "evidence_refs": []}],
            },
        )
        assert conflict.status_code == 409
        assert conflict.json()["detail"]["code"] == "revision_conflict"

        # Matching expected_revision succeeds and bumps revision to 2.
        ok = http.put(
            f"/api/v1/podcasts/episodes/{ep_id}/script",
            json={
                "expected_revision": 1,
                "segments": [
                    {"section_title": "开场", "speaker": "主持人A", "text": "编辑后的第一句台词。", "evidence_refs": []},
                    {"section_title": "收尾", "speaker": "主持人B", "text": "编辑后的第二句台词。", "evidence_refs": []},
                ],
            },
        )
        assert ok.status_code == 200
        assert ok.json()["revision"] == 2
        assert ok.json()["script_engine"] == "user_edited"
        assert len(ok.json()["segments"]) == 2
    finally:
        app.dependency_overrides.clear()


def test_options_fingerprint_changes_when_mode_or_focus_changes():
    base = compute_options_fingerprint(
        scope="single_doc",
        source_doc_ids=["d1"],
        mode="overview",
        focus_topic="",
        target_length="medium",
        density="balanced",
        host_a="Cherry",
        host_b="Ethan",
        speech_rate="normal",
    )
    debate = compute_options_fingerprint(
        scope="single_doc",
        source_doc_ids=["d1"],
        mode="debate",
        focus_topic="",
        target_length="medium",
        density="balanced",
        host_a="Cherry",
        host_b="Ethan",
        speech_rate="normal",
    )
    focused = compute_options_fingerprint(
        scope="single_doc",
        source_doc_ids=["d1"],
        mode="overview",
        focus_topic="量化",
        target_length="medium",
        density="balanced",
        host_a="Cherry",
        host_b="Ethan",
        speech_rate="normal",
    )
    assert base != debate
    assert base != focused


def test_mind_sync_auto_trigger_ignores_failed_archive(monkeypatch):
    from app.api.v1 import mind_sync as mind_sync_api

    now = datetime.now(timezone.utc)
    ready_old = (now - timedelta(days=10)).isoformat()
    failed_recent = (now - timedelta(hours=2)).isoformat()
    doc_new = (now - timedelta(days=1)).isoformat()

    fake_client = MagicMock()
    calls = {"ready_only": []}

    monkeypatch.setattr(mind_sync_api, "get_supabase_client", lambda: fake_client)
    monkeypatch.setattr(mind_sync_api, "scoped_client", lambda c, _d: c)
    monkeypatch.setattr(mind_sync_api, "_reap_stale_pending", lambda *_a, **_kw: set())
    monkeypatch.setattr(mind_sync_api, "_fetch_pending_mind_sync_archive", lambda *_a, **_kw: None)

    def fake_latest(_c, _d, *, ready_only=False):
        calls["ready_only"].append(ready_only)
        if ready_only:
            return {"created_at": ready_old}
        return {"created_at": failed_recent}

    monkeypatch.setattr(mind_sync_api, "_fetch_latest_mind_sync_archive", fake_latest)
    monkeypatch.setattr(mind_sync_api, "_fetch_recent_mind_sync_documents", lambda *_a, **_kw: [{"id": "doc-1", "created_at": doc_new}])
    monkeypatch.setattr(mind_sync_api, "_count_mind_sync_new_documents", lambda *_a, **_kw: 3)

    payload = mind_sync_api.MindSyncAutoTriggerRequest(period_days=7, min_new_docs=2, dry_run=True)
    res = mind_sync_api._auto_trigger_mind_sync_if_needed_sync(payload, MagicMock(), str(uuid4()))
    assert calls["ready_only"] == [True]
    assert res.reason == "dry_run"
    assert res.new_doc_count == 3
