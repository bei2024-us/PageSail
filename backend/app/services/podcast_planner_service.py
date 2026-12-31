"""Grounded podcast planning: Writer, independent Critic and one optional revision."""

from __future__ import annotations

from dataclasses import dataclass, field, replace
import hashlib
import json
import logging
import re
from typing import Any, Callable

from pydantic import BaseModel, Field, ValidationError

from app.core.byok import ByokLlmConfig
from app.schemas.evidence import EvidenceRef, build_evidence_ref_from_paragraph
from app.schemas.podcast_orchestration import (
    PodcastDensity,
    PodcastHostMode,
    PodcastLength,
    PodcastSpeaker,
    PodcastMode,
    PodcastOutlineSection,
    PodcastScope,
    PodcastSpeechRate,
)
from app.services.document_digest_service import DocumentDigest
from app.services.mind_sync_context_service import MindSyncContextBundle
from app.services.podcast_llm_adapter import (
    PodcastLlmError,
    ResolvedPodcastLlm,
    complete_podcast_llm_text,
    extract_json_object,
)
from app.services.paragraph_anchors import ReaderParagraph, extract_reader_paragraphs
from app.services.prompt_safety import (
    UNTRUSTED_DATA_BOUNDARY_RULE_ZH,
    sanitize_untrusted_audio_text,
    wrap_untrusted_json_payload,
)

logger = logging.getLogger(__name__)

_MODE_LABELS: dict[str, str] = {
    "overview": "速览",
    "deep_dive": "精讲",
    "debate": "辩论",
    "qa": "问答",
    "review": "复盘",
    "compare": "对照",
}

_LENGTH_TARGET_TURNS: dict[str, int] = {
    "short": 4,
    "medium": 6,
    "long": 10,
}


@dataclass(frozen=True)
class PlannedSegment:
    section_title: str
    speaker: str
    voice: str
    text: str
    evidence_refs: list[EvidenceRef]


@dataclass(frozen=True)
class PodcastPlanResult:
    theme: str
    outline: list[PodcastOutlineSection]
    segments: list[PlannedSegment]
    script_engine: str
    review_meta: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class _CandidateParagraph:
    doc_index: int
    doc_id: str
    doc_title: str
    paragraph: ReaderParagraph
    score: float


def compute_options_fingerprint(
    *,
    scope: str,
    source_doc_ids: list[str],
    mode: str,
    focus_topic: str,
    target_length: str,
    density: str,
    host_a: str,
    host_b: str,
    speech_rate: str,
    host_mode: str = "solo",
) -> str:
    canonical = json.dumps(
        {
            "scope": scope,
            "host_mode": host_mode,
            "source_doc_ids": sorted(str(item) for item in source_doc_ids),
            "mode": mode,
            "focus_topic": " ".join((focus_topic or "").split()).lower(),
            "target_length": target_length,
            "density": density,
            "host_a": host_a,
            "host_b": host_b,
            "speech_rate": speech_rate,
        },
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def compute_segment_fingerprint(
    *,
    text: str,
    voice: str,
    speech_rate: str,
    provider: str = "qwen",
) -> str:
    normalized_text = " ".join((text or "").split()).strip()
    canonical = json.dumps(
        {
            "text": normalized_text,
            "voice": str(voice or "").strip(),
            "speech_rate": str(speech_rate or "normal").strip(),
            "provider": str(provider or "qwen").strip().lower(),
            "format": "wav",
        },
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _focus_tokens(focus_topic: str) -> list[str]:
    raw = (focus_topic or "").strip().lower()
    if not raw:
        return []
    tokens = [tok for tok in re.split(r"[\s,，。；;、/|]+", raw) if len(tok) >= 2]
    return list(dict.fromkeys(tokens))[:8]


def _extract_candidates(
    docs: list[dict[str, Any]],
    focus_topic: str,
    max_candidates: int = 16,
) -> list[_CandidateParagraph]:
    tokens = _focus_tokens(focus_topic)
    candidates: list[_CandidateParagraph] = []
    for doc_idx, doc in enumerate(docs):
        doc_id = str(doc.get("id") or "").strip()
        if not doc_id:
            continue
        title = str(doc.get("title") or "未命名文章")
        raw_content = str(doc.get("raw_content") or "")
        paras = extract_reader_paragraphs(raw_content, title, strip_matching_title=True)
        for p in paras:
            text_lower = p.plain_text.lower()
            focus_hits = sum(1 for tok in tokens if tok in text_lower)
            length_bonus = min(1.5, len(p.plain_text) / 140.0)
            # Prefer opening, middle, and ending paragraphs when no focus hits.
            pos_bonus = 0.8 if p.index == 0 or p.index == len(paras) - 1 else (0.4 if p.index == len(paras) // 2 else 0.1)
            score = focus_hits * 5.0 + length_bonus + pos_bonus
            candidates.append(
                _CandidateParagraph(
                    doc_index=doc_idx,
                    doc_id=doc_id,
                    doc_title=sanitize_untrusted_audio_text(title, fallback="未命名文章", limit=120),
                    paragraph=p,
                    score=score,
                )
            )
    if not candidates:
        return []

    # Guarantee coverage across docs first, then fill by score.
    selected: list[_CandidateParagraph] = []
    seen_keys: set[tuple[str, str]] = set()
    by_doc: dict[int, list[_CandidateParagraph]] = {}
    for item in candidates:
        by_doc.setdefault(item.doc_index, []).append(item)
    for doc_idx in sorted(by_doc):
        best_for_doc = sorted(by_doc[doc_idx], key=lambda c: (-c.score, c.paragraph.index))[0]
        selected.append(best_for_doc)
        seen_keys.add((best_for_doc.doc_id, best_for_doc.paragraph.paragraph_id))

    for item in sorted(candidates, key=lambda c: (-c.score, c.doc_index, c.paragraph.index)):
        key = (item.doc_id, item.paragraph.paragraph_id)
        if key in seen_keys:
            continue
        selected.append(item)
        seen_keys.add(key)
        if len(selected) >= max_candidates:
            break
    return selected[:max_candidates]


class _Section(BaseModel):
    title: str
    goal: str = ""


class _Turn(BaseModel):
    section_title: str
    speaker: PodcastSpeaker
    text: str
    evidence_indices: list[int] = Field(min_length=1, max_length=16)


class _Draft(BaseModel):
    theme: str
    outline: list[_Section] = Field(max_length=16)
    segments: list[_Turn] = Field(min_length=1, max_length=16)


class _Issue(BaseModel):
    segment_idx: int = Field(ge=0)
    category: str
    suggestion: str


class _Review(BaseModel):
    approved: bool
    score: int = Field(ge=1, le=10)
    issues: list[_Issue]
    global_feedback: str


_WRITER = (
    "你是中文播客编导（Writer）。按模式、焦点、密度和目标段数组织自然口语，避免念提纲。"
    "思想织锦（mind_sync）要联系多篇原文，区分共同点和分歧。摘要、图谱与记忆只供选题，"
    "事实只能来自候选原文。每段必须引用至少一个支持其内容的 cand_idx（只能填 candidates 中的 cand_idx，"
    "范围为 0 到 candidate_count-1，严禁填写 paragraph_index），不能编造数据或结论。"
    "严禁虚构主持人个人经历或第一人称创作场景（如“上周我写了一篇文章”“我最近做过实验”等），"
    "请使用中立的资料视角（如“这篇资料讨论了……”），或在思想织锦中使用“你收藏/阅读的资料”与论文作者视角切入。"
    "严格只输出 JSON，最多 16 段，每段不超过 600 字："
    '{"theme":"主题","outline":[{"title":"小节名","goal":"目标"}],'
    '"segments":[{"section_title":"小节名","speaker":"主持人A","text":"台词","evidence_indices":[0]}]}'
)
_CRITIC = (
    "你是独立的播客审稿人（Critic）。逐段对照候选原文，找出无依据的事实、机械重复、PPT 式口吻、"
    "偏离模式或主持配置的节奏、遗漏的焦点，以及思想织锦缺失的跨文档综合。同时检查是否存在虚构主持人个人经历"
    "或第一人称写文等越界开场；若发现，必须设 approved=false，标记 category=\"fabricated_persona\" 并要求改写为中立资料或作者视角。"
    "仅给出可执行的编辑意见。segment_idx 从 0 开始，score 为 1 至 10 的整数。严格只输出 JSON："
    '{"approved":false,"score":6,"issues":[{"segment_idx":0,"category":"类别","suggestion":"建议"}],'
    '"global_feedback":"整体意见"}'
)
_HOST_RULES = {
    "solo": "单人独白，仅主持人A，像和听众说话，不虚构第二位主持人。",
    "dual": "双人对话，主持人A串联主线，主持人B补充证据或质疑前提，两人都要发言，不机械复述或一问一答。",
}


def _validate_draft(
    raw: str, candidates: list[_CandidateParagraph], host_mode: PodcastHostMode,
) -> _Draft:
    parsed = extract_json_object(raw)
    if parsed is None:
        raise PodcastLlmError("llm_invalid_script", "模型返回的播客脚本格式无效")
    try:
        draft = _Draft.model_validate(parsed, strict=True)
    except ValidationError:
        raise PodcastLlmError("llm_invalid_script", "模型返回的播客脚本格式无效") from None

    def clean(value: str, limit: int, field_name: str) -> str:
        text = sanitize_untrusted_audio_text(value, fallback="", limit=limit)
        if not text:
            logger.warning("Podcast draft rejected by safety check: field=%s len=%d", field_name, len(value or ""))
            raise PodcastLlmError("llm_unsafe_text", "模型返回了空白或不安全的播客内容")
        return text

    draft.theme = clean(draft.theme, 120, "theme")
    for idx, section in enumerate(draft.outline):
        section.title = clean(section.title, 120, f"outline[{idx}].title")
        section.goal = sanitize_untrusted_audio_text(section.goal, fallback="", limit=240)
    bad_evidence: list[dict[str, Any]] = []
    for idx, turn in enumerate(draft.segments):
        invalid = [i for i in turn.evidence_indices if not 0 <= i < len(candidates)]
        if invalid:
            bad_evidence.append({"segment_idx": idx, "invalid_indices": invalid})
        turn.evidence_indices = list(dict.fromkeys(turn.evidence_indices))
        turn.section_title = clean(turn.section_title, 120, f"segments[{idx}].section_title")
        turn.text = clean(turn.text, 600, f"segments[{idx}].text")
        if host_mode == "solo":
            turn.speaker = "主持人A"
    if bad_evidence:
        max_idx = max(0, len(candidates) - 1)
        hint = (
            f"合法 cand_idx 范围为 0..{max_idx}；以下段落引用越界：{json.dumps(bad_evidence, ensure_ascii=False)}。"
            "请只填 candidates 中的 cand_idx，不要填 paragraph_index。"
        )
        raise PodcastLlmError("llm_ungrounded_evidence", "播客脚本引用了不存在的段落", repair_hint=hint)
    if host_mode == "dual" and len({turn.speaker for turn in draft.segments}) != 2:
        raise PodcastLlmError("llm_invalid_hosts", "双人播客需要两位主持人发言")
    return draft


def _ground_plan(
    draft: _Draft, candidates: list[_CandidateParagraph], host_a: str, host_b: str, engine: str,
) -> PodcastPlanResult:
    # Build all anchor metadata locally. Model-supplied document/paragraph IDs are never trusted.
    goals = {section.title: section.goal for section in draft.outline}
    outline = []
    segments = []
    for position, turn in enumerate(draft.segments):
        refs = [
            build_evidence_ref_from_paragraph(
                doc_id=c.doc_id, doc_title=c.doc_title, paragraph=c.paragraph,
                snippet=sanitize_untrusted_audio_text(c.paragraph.plain_text, fallback="", limit=120),
                confidence=0.9,
            )
            for c in (candidates[i] for i in turn.evidence_indices)
        ]
        segments.append(PlannedSegment(
            section_title=turn.section_title, speaker=turn.speaker,
            voice=host_a if turn.speaker == "主持人A" else host_b, text=turn.text, evidence_refs=refs,
        ))
        outline.append(PodcastOutlineSection(
            id=f"sec-{position + 1}", title=turn.section_title, goal=goals.get(turn.section_title, ""),
            doc_ids=list(dict.fromkeys(r.doc_id for r in refs)),
            paragraph_ids=[r.paragraph_id for r in refs if r.paragraph_id],
        ))
    return PodcastPlanResult(draft.theme, outline, segments, engine)


def plan_podcast_episode(
    *,
    docs: list[dict[str, Any]],
    scope: PodcastScope,
    mode: PodcastMode = "overview",
    focus_topic: str = "",
    target_length: PodcastLength = "medium",
    density: PodcastDensity = "balanced",
    host_a: str = "Cherry",
    host_b: str = "Ethan",
    host_mode: PodcastHostMode = "solo",
    speech_rate: PodcastSpeechRate = "normal",
    use_llm: bool = True,
    byok_config: ByokLlmConfig | None = None,
    resolved_llm: ResolvedPodcastLlm | None = None,
    doc_digests: list[DocumentDigest] | None = None,
    mind_sync_context: MindSyncContextBundle | None = None,
    llm_complete_fn: Callable[..., str] = complete_podcast_llm_text,
) -> PodcastPlanResult:
    """Require a grounded Writer draft; editorial review is best effort."""
    if resolved_llm is None and byok_config is not None:
        resolved_llm = ResolvedPodcastLlm(byok=byok_config, provider_kind="byok", model_label=byok_config.model)
    if not use_llm or resolved_llm is None:
        raise PodcastLlmError("byok_required", "请配置自带模型（BYOK）或开启平台模型额度", status_code=403)
    candidates = _extract_candidates(docs, focus_topic)
    if not candidates:
        raise PodcastLlmError("no_candidates", "没有可供生成播客的原文段落", status_code=400)

    data: dict[str, Any] = {
        "scope": scope, "mode": mode, "mode_label": _MODE_LABELS[mode], "focus_topic": focus_topic.strip(),
        "host_mode": host_mode, "target_turns": _LENGTH_TARGET_TURNS[target_length],
        "density": density, "speech_rate": speech_rate,
        "candidate_count": len(candidates),
        "valid_cand_idx_range": f"0..{len(candidates) - 1}",
        "candidates": [
            {
                "cand_idx": idx, "doc_id": c.doc_id, "doc_title": c.doc_title,
                "paragraph_id": c.paragraph.paragraph_id, "paragraph_index": c.paragraph.index,
                "text": c.paragraph.plain_text[:320],
            }
            for idx, c in enumerate(candidates)
        ],
    }
    if mind_sync_context is not None:
        data["mind_sync_context"] = mind_sync_context.to_prompt_payload(max_chars=6000)
    if doc_digests:
        data["doc_digests"] = [
            {"doc_id": d.doc_id, "one_liner": d.one_liner, "core_claims": d.core_claims[:4],
             "key_evidence": d.key_evidence[:3], "tensions": d.tensions[:3]}
            for d in doc_digests[:5]
        ]

    def complete(instructions: str, *, critic: bool = False, **extra: Any) -> str:
        try:
            return llm_complete_fn(
                resolved_llm,
                system_prompt=f"{UNTRUSTED_DATA_BOUNDARY_RULE_ZH}\n{instructions}\n{_HOST_RULES[host_mode]}",
                user_prompt=wrap_untrusted_json_payload({**data, **extra}),
                max_tokens=1500 if critic else 4096,
                temperature=0.1 if critic else 0.45,
                timeout_sec=45.0,
            )
        except PodcastLlmError:
            raise
        except Exception:
            raise PodcastLlmError("llm_upstream_error", "模型服务调用失败，请稍后重试") from None

    raw = complete(_WRITER)
    try:
        draft = _validate_draft(raw, candidates, host_mode)
    except PodcastLlmError as exc:
        repaired = complete(
            _WRITER + "\n上次输出格式或引用无效，请严格按 validation_detail 修正并重新输出完整 JSON。",
            validation_error=exc.error_code,
            validation_detail=exc.repair_hint or exc.user_message,
            valid_cand_idx_range=f"0..{len(candidates) - 1}",
            previous_output=raw[:6000],
        )
        draft = _validate_draft(repaired, candidates, host_mode)

    engine = f"llm_{resolved_llm.provider_kind}"
    plan = _ground_plan(draft, candidates, host_a, host_b, engine)
    try:
        parsed_review = extract_json_object(complete(_CRITIC, critic=True, draft=draft.model_dump()))
        if parsed_review is None:
            raise PodcastLlmError("invalid_critic_output", "审稿输出格式无效")
        review = _Review.model_validate(parsed_review, strict=True)
    except (PodcastLlmError, ValidationError) as exc:
        code = exc.error_code if isinstance(exc, PodcastLlmError) else "invalid_critic_output"
        return replace(plan, review_meta={"reviewed": False, "critic_error": code})

    review.global_feedback = sanitize_untrusted_audio_text(review.global_feedback, fallback="", limit=1000)
    for issue in review.issues:
        issue.suggestion = sanitize_untrusted_audio_text(issue.suggestion, fallback="", limit=400)
    actionable = [i for i in review.issues if i.segment_idx < len(draft.segments) and i.suggestion]
    if any(i.category.strip().lower() == "fabricated_persona" for i in actionable):
        review.approved = False
    meta = {
        "reviewed": True, "approved": review.approved, "critic_score": review.score,
        "issue_count": len(review.issues), "revised": False, "global_feedback": review.global_feedback,
        "model_label": resolved_llm.model_label,
    }
    if not review.approved and (actionable or review.global_feedback):
        review.issues = actionable
        try:
            revised = complete(
                _WRITER + "\n作为修订者（Reviser），依据审稿意见定向润色，保留正确内容，返回完整脚本。",
                draft=draft.model_dump(), feedback=review.model_dump(),
            )
            valid = _validate_draft(revised, candidates, host_mode)
            plan = _ground_plan(valid, candidates, host_a, host_b, engine)
            meta["revised"] = True
        except PodcastLlmError:
            meta["revision_rejected"] = True
    return replace(plan, script_engine=f"{engine}_reviewed", review_meta=meta)
