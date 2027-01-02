from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import Mock

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from app.api.v1 import documents as docs, study_guides as api
from app.core.byok import ByokLlmConfig
from app.services import paragraph_anchors, textfold_service as tf
from app.services.byok_llm_client import ByokUpstreamError
from tests.test_arxiv_and_study_guides import GuideDB, TABLE
from tests.test_source_original_and_dedup import BASE, DEVICE, DOC

FOLDS_URL = f"{BASE}/{DOC}/study-guide/folds"
GUIDE_URL = f"{BASE}/{DOC}/study-guide"

SAMPLE_DOC = """# My Paper Title

## 1 Introduction

This is the first sentence introducing the problem domain e.g. transformers at scale. See Fig. 1 for the overview and Eq. 2.5 for the scaling law with $x = 3.14$ inside math. The third sentence summarizes our main finding clearly and concisely.

## 2 Method

我们首先定义了一个基础目标函数用于联合优化。随后通过低秩分解大幅降低可训练参数规模。最后在三个基准数据集上验证了显著的收敛速度优势。

- First key bullet point explains the tokenization strategy clearly.
- Second key bullet point describes the optimizer warmup schedule.
- Third key bullet point summarizes memory savings across GPUs.

$$
L = \\sum_{i=1}^{N} (y_i - \\hat{y}_i)^2
$$

```python
def train():
    return True
```

| Model | Score |
| --- | --- |
| Base | 80.1 |

![fig](https://example.com/fig.png)

Short note.
"""


def _dummy_config(secret: str = "sk-test-secret-value") -> ByokLlmConfig:
    return ByokLlmConfig(
        protocol="openai_chat",
        base_url="https://api.example.com/v1",
        api_key=secret,
        model="test-fold-model",
    )


def test_split_paragraph_sentences_protects_math_abbrev_decimal_and_lists():
    en = (
        "We follow et al. in Fig. 1 with learning rate 3.14 and $a = 1.0 + b$ as baseline. "
        "Check [docs](https://example.com/a.b) or https://example.org/x.y for details! "
        "Finally, our model improves accuracy."
    )
    sentences, sep = tf.split_paragraph_sentences(en)
    assert sep == " "
    assert len(sentences) == 3
    assert "et al." in sentences[0]
    assert "Fig. 1" in sentences[0]
    assert "$a = 1.0 + b$" in sentences[0]
    assert "[docs](https://example.com/a.b)" in sentences[1]
    assert sentences[2] == "Finally, our model improves accuracy."

    zh = "第一句提出问题。第二句推导公式 $x = 1.5$！第三句给出结论；第四句补充说明。"
    zh_sents, zh_sep = tf.split_paragraph_sentences(zh)
    assert zh_sep == ""
    assert len(zh_sents) == 4
    assert "$x = 1.5$" in zh_sents[1]

    md_list = "- Item one.\n- Item two.\n- Item three."
    list_sents, list_sep = tf.split_paragraph_sentences(md_list)
    assert list_sep == "\n"
    assert list_sents == ["- Item one.", "- Item two.", "- Item three."]


def test_classify_foldability_and_anchor_parity():
    expected_paragraphs = paragraph_anchors.extract_reader_paragraphs(
        SAMPLE_DOC, "My Paper Title", strip_matching_title=True
    )
    folds = tf.build_rule_paragraph_folds("My Paper Title", SAMPLE_DOC)
    assert [f["anchor_id"] for f in folds] == [p.paragraph_id for p in expected_paragraphs]

    by_prefix = {f["brief_text"][:12]: f for f in folds}
    assert by_prefix["## 1 Introdu"]["foldable"] is False
    assert by_prefix["This is the "]["foldable"] is True
    assert by_prefix["我们首先定义了一个基础目"]["foldable"] is True
    assert by_prefix["- First key "]["foldable"] is True
    assert by_prefix["$$\nL = \\sum_"]["foldable"] is False
    assert by_prefix["```python\nde"]["foldable"] is False
    assert by_prefix["| Model | Sc"]["foldable"] is False
    assert by_prefix["![fig](https"]["foldable"] is False
    assert by_prefix["Short note."]["foldable"] is False


def test_generate_ai_folds_reconstructs_verbatim_and_sanitizes():
    secret = "sk-super-secret-token"
    cfg = _dummy_config(secret=secret)

    def fake_complete(_cfg, *, system_prompt, user_prompt, **kwargs):
        data = json.loads(user_prompt)
        items = []
        for idx, p in enumerate(data["paragraphs"]):
            if idx == 0:
                items.append({
                    "anchor_id": p["anchor_id"],
                    # Unsorted, duplicate, out-of-range, and bool values must be filtered cleanly.
                    "brief_indices": [2, 0, 2, 99, -1, True, "bad"],
                    "takeaway": f"模型主线摘要包含泄漏 {secret} 和公式 $L$",
                })
            else:
                items.append({
                    "anchor_id": p["anchor_id"],
                    "brief_indices": [1],
                    "takeaway": "这是该段落的核心结论概括。",
                })
        items.append({"anchor_id": "rvp-nonexistent", "brief_indices": [0], "takeaway": "伪造"})
        return json.dumps({"items": items}, ensure_ascii=False)

    folds, coverage = tf.generate_ai_paragraph_folds(
        cfg,
        title="My Paper Title",
        raw_content=SAMPLE_DOC,
        complete_fn=fake_complete,
    )
    assert coverage["foldable_count"] == 3
    assert coverage["ai_count"] == 3
    assert coverage["rule_count"] == 0

    first_foldable = next(f for f in folds if f["foldable"])
    assert first_foldable["source_mode"] == "ai"
    assert first_foldable["brief_indices"] == [0, 2]
    assert secret not in first_foldable["takeaway"]
    assert "$L$" in first_foldable["takeaway"]
    assert first_foldable["brief_text"].startswith("This is the first sentence")
    assert first_foldable["brief_text"].endswith("main finding clearly and concisely.")


def test_generate_ai_folds_has_no_120_paragraph_cap():
    sections = []
    for i in range(135):
        sections.append(
            f"Paragraph {i} opens the discussion with background context. "
            f"Paragraph {i} states the critical theorem and proof result clearly. "
            f"Paragraph {i} ends with a short transitional remark."
        )
    long_doc = "# Big Paper\n\n" + "\n\n".join(sections)
    batch_calls = []

    def fake_complete(_cfg, *, user_prompt, **kwargs):
        data = json.loads(user_prompt)
        batch_calls.append(len(data["paragraphs"]))
        return json.dumps({
            "items": [
                {
                    "anchor_id": p["anchor_id"],
                    "brief_indices": [1],
                    "takeaway": "核心结论主线总结。",
                }
                for p in data["paragraphs"]
            ]
        }, ensure_ascii=False)

    folds, coverage = tf.generate_ai_paragraph_folds(
        _dummy_config(),
        title="Big Paper",
        raw_content=long_doc,
        complete_fn=fake_complete,
    )
    assert len(batch_calls) == 10  # ceil(135 / 14)
    assert coverage["foldable_count"] == 135
    assert coverage["ai_count"] == 135
    assert coverage["rule_count"] == 0
    assert all(f["source_mode"] == "ai" for f in folds if f["foldable"])


def test_generate_ai_folds_partial_failure_and_total_failure():
    sections = [
        f"Section {i} provides initial context text. "
        f"Section {i} presents the core contribution clearly. "
        f"Section {i} adds minor supplementary remarks."
        for i in range(20)
    ]
    doc = "# Multi Batch\n\n" + "\n\n".join(sections)
    counter = {"n": 0}

    def partial_fail(_cfg, *, user_prompt, **kwargs):
        counter["n"] += 1
        if counter["n"] == 2:
            raise ByokUpstreamError("timeout", "boom")
        data = json.loads(user_prompt)
        return json.dumps({
            "items": [
                {"anchor_id": p["anchor_id"], "brief_indices": [1], "takeaway": "主线概括。"}
                for p in data["paragraphs"]
            ]
        })

    folds, coverage = tf.generate_ai_paragraph_folds(
        _dummy_config(),
        title="Multi Batch",
        raw_content=doc,
        complete_fn=partial_fail,
    )
    assert 0 < coverage["ai_count"] < coverage["foldable_count"]
    assert coverage["rule_count"] == coverage["foldable_count"] - coverage["ai_count"]

    def all_fail(_cfg, **kwargs):
        raise ByokUpstreamError("boom", "down")

    with pytest.raises(ByokUpstreamError):
        tf.generate_ai_paragraph_folds(
            _dummy_config(),
            title="Multi Batch",
            raw_content=doc,
            complete_fn=all_fail,
        )


@pytest.fixture
def fold_env(monkeypatch):
    db = GuideDB({
        TABLE: [],
        "documents": [
            dict(
                id=DOC,
                device_uuid=DEVICE,
                title="My Paper Title",
                raw_content=SAMPLE_DOC,
                document_purpose="study",
                parse_status="ready",
            )
        ],
    })
    app = FastAPI()
    for module in (docs, api):
        app.include_router(module.router)
        monkeypatch.setattr(module, "get_supabase_client", lambda: db)
    app.dependency_overrides[docs.get_device_uuid] = lambda: DEVICE
    app.dependency_overrides[docs.enforce_paid_rate_limit] = lambda: None
    monkeypatch.setattr(api.settings, "qwen_api_key", "")
    monkeypatch.setattr("app.core.byok.validate_public_http_url", Mock())
    mock_complete = Mock(side_effect=lambda _cfg, *, user_prompt, **kw: json.dumps({
        "items": [
            {
                "anchor_id": p["anchor_id"],
                "brief_indices": [1] if len(p["sentences"]) > 1 else [0],
                "takeaway": "中文一句话逻辑主线说明。",
            }
            for p in json.loads(user_prompt)["paragraphs"]
        ]
    }, ensure_ascii=False))
    monkeypatch.setattr(api, "complete_text", mock_complete)
    with TestClient(app) as http:
        yield SimpleNamespace(http=http, db=db, doc=db.tables["documents"][0], rows=db.tables[TABLE], complete=mock_complete)


def test_folds_endpoint_cache_preserve_and_stale(fold_env, monkeypatch):
    secret = "offline-fold-secret"
    headers = {"X-LLM-Api-Key": secret, "X-LLM-Model": "fold-model-1"}

    # 1. Generate folds creates row + rule L1 + AI folds
    r1 = fold_env.http.post(FOLDS_URL, json={}, headers=headers)
    assert r1.status_code == 200
    assert secret not in r1.text
    d1 = r1.json()
    assert d1["folds_model_name"] == "fold-model-1"
    assert d1["folds_coverage"]["ai_count"] == 3
    assert d1["folds_stale"] is False
    assert fold_env.complete.call_count == 1

    # 2. Second call hits cache with zero LLM invocations
    r2 = fold_env.http.post(FOLDS_URL, json={}, headers=headers)
    assert r2.status_code == 200
    assert fold_env.complete.call_count == 1

    # 3. Force regenerate calls AI again
    r3 = fold_env.http.post(FOLDS_URL, json={"force_regenerate": True}, headers=headers)
    assert r3.status_code == 200
    assert fold_env.complete.call_count == 2

    # 4. Regenerating L1 guide preserves cached paragraph_folds
    r_l1 = fold_env.http.post(GUIDE_URL, json={"force_regenerate": True})
    assert r_l1.status_code == 200
    assert r_l1.json()["folds_coverage"]["ai_count"] == 3

    # 5. All-batch AI failure returns 502 and preserves cached folds
    fold_env.complete.side_effect = ByokUpstreamError("fail", "upstream down")
    r_err = fold_env.http.post(FOLDS_URL, json={"force_regenerate": True}, headers=headers)
    assert r_err.status_code == 502
    assert fold_env.http.get(GUIDE_URL).json()["folds_coverage"]["ai_count"] == 3

    # 6. Editing document content marks cached folds stale and falls back to rule
    fold_env.doc["raw_content"] = SAMPLE_DOC + "\n\nNew extra sentence. Second new sentence."
    stale_res = fold_env.http.get(GUIDE_URL).json()
    assert stale_res["folds_stale"] is True
    assert stale_res["folds_coverage"]["ai_count"] == 0


def test_missing_migration_027_column_graceful_degrade(fold_env, monkeypatch):
    headers = {"X-LLM-Api-Key": "offline-key", "X-LLM-Model": "fold-model-1"}

    class MissingColDB(GuideDB):
        def table(self, name):
            inner = super().table(name)

            class WrappedQuery:
                def __init__(self, q):
                    self._q = q

                def select(self, fields):
                    if "paragraph_folds" in fields:
                        raise RuntimeError('column "paragraph_folds" does not exist (42703)')
                    self._q.select(fields)
                    return self

                def upsert(self, payload, **kw):
                    if "paragraph_folds" in payload:
                        raise RuntimeError('Could not find the "paragraph_folds" column (PGRST204)')
                    self._q.upsert(payload, **kw)
                    return self

                def __getattr__(self, item):
                    attr = getattr(self._q, item)
                    if callable(attr):
                        def _fn(*args, **kwargs):
                            res = attr(*args, **kwargs)
                            return self if res is self._q else res
                        return _fn
                    return attr

            return WrappedQuery(inner)

    missing_db = MissingColDB({
        TABLE: [dict(
            id="00000000-0000-0000-0000-000000000099",
            device_uuid=DEVICE,
            doc_id=DOC,
            guide_version="v1",
            model_name="rule-v1",
            skeleton=[],
            difficulty_items=[],
            prerequisite_concepts=[],
            status="ready",
        )],
        "documents": fold_env.db.tables["documents"],
    })
    monkeypatch.setattr(api, "get_supabase_client", lambda: missing_db)

    r_get = fold_env.http.get(GUIDE_URL)
    assert r_get.status_code == 200
    assert r_get.json()["folds_coverage"]["foldable_count"] == 3
    assert r_get.json()["folds_coverage"]["ai_count"] == 0

    r_post = fold_env.http.post(FOLDS_URL, json={}, headers=headers)
    assert r_post.status_code == 503
    assert "027" in r_post.json()["detail"]
    # P2-03: missing Migration 027 must fail BEFORE any LLM call.
    fold_env.complete.assert_not_called()


def test_voice_note_excludes_metadata_and_audio_urls():
    from app.services.document_media_helpers import build_voice_note_raw_content

    raw = build_voice_note_raw_content(
        duration_sec=42,
        audio_url="https://signed.example.invalid/audio.mp3?token=secret-url",
        transcript_text=(
            "First spoken sentence explains the motivation. "
            "Second spoken sentence proposes the concrete experiment. "
            "Third spoken sentence states the takeaway result."
        ),
        summary_text="AI summary that should stay excluded.",
        note="Private user note.",
    )
    visible = tf.extract_reader_visible_content(raw, "voice_note")
    assert "https://signed.example.invalid" not in visible
    assert "录制时长" not in visible
    assert "AI summary" not in visible
    assert "Private user note" not in visible
    assert "First spoken sentence" in visible

    captured_prompts = []

    def fake_complete(_cfg, *, user_prompt, **kwargs):
        captured_prompts.append(user_prompt)
        data = json.loads(user_prompt)
        return json.dumps({
            "items": [
                {"anchor_id": p["anchor_id"], "brief_indices": [1], "takeaway": "语音核心结论概括。"}
                for p in data["paragraphs"]
            ]
        }, ensure_ascii=False)

    folds, cov = tf.generate_ai_paragraph_folds(
        _dummy_config(),
        title="Voice Memo",
        raw_content=raw,
        document_type="voice_note",
        complete_fn=fake_complete,
    )
    assert cov["ai_count"] == 1
    assert all("signed.example.invalid" not in p for p in captured_prompts)
    assert all("录制时长" not in p for p in captured_prompts)


def test_nested_protected_spans_and_image_sanitization():
    nested = "See [`x`](https://example.com/a.b) and [$a=1.5$](https://example.com/m). More details follow here clearly."
    sents, _ = tf.split_paragraph_sentences(nested)
    assert len(sents) == 2
    assert "\u0001" not in sents[0]
    assert "[`x`](https://example.com/a.b)" in sents[0]
    assert "[$a=1.5$](https://example.com/m)" in sents[0]

    # P1-02: AI takeaway strips markdown images and HTML tags.
    doc = "# Title\n\nFirst sentence opens cleanly. Second sentence concludes strongly. Third sentence wraps up nicely."
    def fake_complete(_cfg, *, user_prompt, **kwargs):
        data = json.loads(user_prompt)
        return json.dumps({
            "items": [
                {
                    "anchor_id": p["anchor_id"],
                    "brief_indices": [1],
                    "takeaway": "主线总结 ![track](https://evil.invalid/p.png) <img src=x onerror=alert(1)> 完成。",
                }
                for p in data["paragraphs"]
            ]
        }, ensure_ascii=False)

    folds, _ = tf.generate_ai_paragraph_folds(_dummy_config(), title="Title", raw_content=doc, complete_fn=fake_complete)
    ai_item = next(f for f in folds if f["foldable"])
    assert "evil.invalid" not in ai_item["takeaway"]
    assert "<img" not in ai_item["takeaway"]


def test_oversized_paragraph_windowed_under_budget():
    huge = " ".join(f"Sentence number {i} discusses a technical property clearly." for i in range(600))
    doc = f"# Huge\n\n{huge}"
    prompt_sizes = []

    def fake_complete(_cfg, *, user_prompt, **kwargs):
        prompt_sizes.append(len(user_prompt))
        data = json.loads(user_prompt)
        return json.dumps({
            "items": [
                {"anchor_id": p["anchor_id"], "brief_indices": [p["sentences"][0][0]], "takeaway": "超长段落窗口概括。"}
                for p in data["paragraphs"]
            ]
        }, ensure_ascii=False)

    folds, cov = tf.generate_ai_paragraph_folds(_dummy_config(), title="Huge", raw_content=doc, complete_fn=fake_complete)
    assert len(prompt_sizes) >= 2
    assert all(size <= tf._BATCH_MAX_CHARS for size in prompt_sizes)
    assert cov["ai_count"] == 1
    assert folds[0]["source_mode"] == "ai"


def test_leading_title_parity_and_half_ai_rejected():
    # P1-07: case-insensitive leading heading stripped; non-heading identical body preserved.
    doc = "# Paper\n\nPaper\n\nBody sentence one. Body sentence two."
    folds = tf.build_rule_paragraph_folds("PAPER", doc)
    assert len(folds) == 2
    assert folds[0]["brief_text"] == "Paper"

    # P2-06: entry missing valid indices or takeaway must NOT be labeled source_mode="ai".
    def half_ai(_cfg, *, user_prompt, **kwargs):
        data = json.loads(user_prompt)
        return json.dumps({
            "items": [
                {"anchor_id": p["anchor_id"], "brief_indices": [999], "takeaway": "仅有主线无合法句号。"}
                for p in data["paragraphs"]
            ]
        }, ensure_ascii=False)

    with pytest.raises(ByokUpstreamError):
        tf.generate_ai_paragraph_folds(_dummy_config(), title="PAPER", raw_content=doc, complete_fn=half_ai)


def test_partial_refresh_preserves_previous_ai_and_stale_doc_returns_409(fold_env):
    headers = {"X-LLM-Api-Key": "offline-key", "X-LLM-Model": "fold-model-1"}
    r1 = fold_env.http.post(FOLDS_URL, json={}, headers=headers)
    assert r1.status_code == 200
    prev_folds = r1.json()["paragraph_folds"]
    assert all(f["source_mode"] == "ai" for f in prev_folds if f["foldable"])

    # P2-05: partial retry preserves previous AI folds for failed paragraphs.
    sections = [
        f"Section {i} provides initial context text. "
        f"Section {i} presents the core contribution clearly. "
        f"Section {i} adds minor supplementary remarks."
        for i in range(20)
    ]
    big_doc = "# Multi\n\n" + "\n\n".join(sections)
    baseline_folds, _ = tf.generate_ai_paragraph_folds(
        _dummy_config(),
        title="Multi",
        raw_content=big_doc,
        complete_fn=lambda _c, *, user_prompt, **k: json.dumps({
            "items": [
                {"anchor_id": p["anchor_id"], "brief_indices": [1], "takeaway": "旧缓存主线。"}
                for p in json.loads(user_prompt)["paragraphs"]
            ]
        }),
    )
    calls = {"n": 0}
    def fail_second(_c, *, user_prompt, **k):
        calls["n"] += 1
        if calls["n"] == 2:
            raise ByokUpstreamError("timeout", "second failed")
        return json.dumps({
            "items": [
                {"anchor_id": p["anchor_id"], "brief_indices": [1], "takeaway": "新主线。"}
                for p in json.loads(user_prompt)["paragraphs"]
            ]
        })
    refreshed, cov = tf.generate_ai_paragraph_folds(
        _dummy_config(),
        title="Multi",
        raw_content=big_doc,
        previous_folds=baseline_folds,
        complete_fn=fail_second,
    )
    assert cov["ai_count"] == 20
    assert cov["rule_count"] == 0
    assert any(f["takeaway"] == "旧缓存主线。" for f in refreshed)

    # P1-08: document edited mid-generation returns 409 and does NOT overwrite cache.
    def edit_during_gen(_cfg, *, user_prompt, **kw):
        fold_env.doc["raw_content"] = SAMPLE_DOC + "\n\nEdited during run."
        return json.dumps({
            "items": [
                {"anchor_id": p["anchor_id"], "brief_indices": [1], "takeaway": "过时结果。"}
                for p in json.loads(user_prompt)["paragraphs"]
            ]
        })

    fold_env.complete.side_effect = edit_during_gen
    r_conflict = fold_env.http.post(FOLDS_URL, json={"force_regenerate": True}, headers=headers)
    assert r_conflict.status_code == 409
    assert "过时结果" not in json.dumps(fold_env.rows, ensure_ascii=False)


def test_combined_study_guide_generates_missing_folds_on_l1_cache_hit(fold_env):
    headers = {"X-LLM-Api-Key": "offline-key", "X-LLM-Model": "fold-model-1"}
    r_l1 = fold_env.http.post(GUIDE_URL, json={})
    assert r_l1.status_code == 200
    assert r_l1.json()["folds_coverage"]["ai_count"] == 0

    # P2-04: even when L1 already exists, include_paragraph_folds=True must fill missing AI folds.
    r_combo = fold_env.http.post(
        GUIDE_URL,
        json={"use_ai": True, "include_paragraph_folds": True, "force_regenerate": False},
        headers=headers,
    )
    assert r_combo.status_code == 200
    assert r_combo.json()["folds_coverage"]["ai_count"] == 3

