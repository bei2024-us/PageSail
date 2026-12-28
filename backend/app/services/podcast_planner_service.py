"""Hybrid dual-engine podcast planner (optional BYOK LLM + deterministic fallback)."""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
import logging
import re
from typing import Any, Callable

from app.core.byok import ByokLlmConfig
from app.schemas.evidence import EvidenceRef, build_evidence_ref_from_paragraph
from app.schemas.podcast_orchestration import (
    PodcastDensity,
    PodcastLength,
    PodcastMode,
    PodcastOutlineSection,
    PodcastScope,
    PodcastSpeechRate,
)
from app.services.byok_llm_client import ByokUpstreamError, complete_text
from app.services.document_podcast_script import clean_podcast_sentence, clean_podcast_title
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

_DENSITY_SNIPPET_LIMIT: dict[str, int] = {
    "relaxed": 72,
    "balanced": 96,
    "dense": 128,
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
    fallback_reason: str | None = None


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
) -> str:
    canonical = json.dumps(
        {
            "scope": scope,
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
    max_candidates: int = 24,
) -> list[_CandidateParagraph]:
    tokens = _focus_tokens(focus_topic)
    candidates: list[_CandidateParagraph] = []
    for doc_idx, doc in enumerate(docs):
        doc_id = str(doc.get("id") or "").strip()
        if not doc_id:
            continue
        title = clean_podcast_title(str(doc.get("title") or "未命名文章"))
        raw_content = str(doc.get("raw_content") or "")
        paras = extract_reader_paragraphs(raw_content, title, strip_matching_title=True)
        if not paras:
            fallback_text = clean_podcast_sentence(title, limit=80) or "核心内容需回到原文确认。"
            paras = extract_reader_paragraphs(fallback_text, "", strip_matching_title=False)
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
                    doc_title=title,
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
    return selected


def _pick_sentence(text: str, limit: int) -> str:
    cleaned = clean_podcast_sentence(text, limit=limit * 2)
    parts = [seg.strip() for seg in re.split(r"[。！？.!?]", cleaned) if seg.strip()]
    picked = parts[0] if parts else cleaned
    return clean_podcast_sentence(picked, limit=limit)


def _mode_section_and_line(
    *,
    mode: PodcastMode,
    turn_index: int,
    total_turns: int,
    focus_topic: str,
    candidate: _CandidateParagraph,
    snippet: str,
) -> tuple[str, str]:
    focus_clause = f"围绕“{focus_topic}”" if focus_topic else "顺着原文"
    title_ref = f"《{candidate.doc_title}》"
    is_first = turn_index == 0
    is_last = turn_index == total_turns - 1

    if mode == "debate":
        if is_first:
            return "正方立论", f"今天我们{focus_clause}来拆解{title_ref}。正方可以先抓住这句核心证据：{snippet}。"
        if is_last:
            return "条件收束", f"争论落回边界条件。{title_ref}最后能稳稳支撑的是：{snippet}；超出前提的部分先保留疑问。"
        if turn_index % 2 == 1:
            return "反方质询", f"先别急着赞同。换个质疑视角看{title_ref}：{snippet}。这个前提在现实场景里一定成立吗？"
        return "正方回应", f"如果回到{title_ref}的上下文，作者其实补了约束：{snippet}。它限定了结论适用的范围。"

    if mode == "qa":
        if is_first:
            return "核心提问", f"先抛一个{focus_clause}最常被问到的问题：{title_ref}到底想说明什么？原文开头给的线索是：{snippet}。"
        if is_last:
            return "行动解答", f"最后一个收尾问题：读完能带走什么判断？{title_ref}给出的落脚点是：{snippet}。"
        if turn_index % 2 == 1:
            return "原文拆解", f"对照{title_ref}，最直接的回答在这里：{snippet}。"
        return "追问深挖", f"那顺着再追问一句：如果是{focus_clause}，还要核对这段：{snippet}。"

    if mode == "deep_dive":
        if is_first:
            return "问题切入", f"我们{focus_clause}精讲{title_ref}。先把锚点立住：{snippet}。"
        if is_last:
            return "边界收束", f"精讲收尾看边界。{title_ref}的结论可信度取决于：{snippet}，建议回读邻近段落。"
        return f"关键论据 {turn_index}", f"往下拆解一层，{title_ref}在这里提供了关键机制或依据：{snippet}。"

    if mode == "compare":
        if is_first:
            return "对照议题", f"这期{focus_clause}做交叉对照，先看{title_ref}怎么切入：{snippet}。"
        if is_last:
            return "差异总结", f"合在一起看，{title_ref}提示了关键边界：{snippet}。两套视角互补而不是互相覆盖。"
        label = "视角对照" if turn_index % 2 == 1 else "共性与冲突"
        return label, f"再把镜头切到{title_ref}：{snippet}。对比前一段，你可以检查两者的前提是否一致。"

    if mode == "review":
        if is_first:
            return "回顾开场", f"欢迎来到复盘时间，今天{focus_clause}回看{title_ref}：{snippet}。"
        if is_last:
            return "下一步复盘", f"收束成一条可执行复盘提示：{snippet}。建议下次结合笔记继续验证。"
        return f"重点回顾 {turn_index}", f"值得再次记住的锚点来自{title_ref}：{snippet}。"

    # overview (default)
    if is_first:
        return "开篇切入", f"这篇{title_ref}{focus_clause}可以先从一个具体入口听起：{snippet}。"
    if is_last:
        return "总结收束", f"收束时别急着外推。{title_ref}原文最后支持到的是：{snippet}；超出部分建议回到正文核对。"
    if turn_index % 2 == 1:
        return "核心洞察", f"把注意力放到{title_ref}这一句：{snippet}。它决定了对后面的理解方向。"
    return "逻辑推进", f"继续往下看{title_ref}：{snippet}。它和前文之间是补充还是限定条件？"


def _build_deterministic_plan(
    *,
    docs: list[dict[str, Any]],
    mode: PodcastMode,
    focus_topic: str,
    target_length: PodcastLength,
    density: PodcastDensity,
    host_a: str,
    host_b: str,
    candidates: list[_CandidateParagraph],
    fallback_reason: str | None = None,
) -> PodcastPlanResult:
    if not candidates:
        fallback_text = "目前没有可用的原文段落，建议先打开并缓存完整文档后再生成。"
        return PodcastPlanResult(
            theme=f"{_MODE_LABELS.get(mode, '速览')}播客：暂无可用正文",
            outline=[PodcastOutlineSection(id="sec-1", title="提示", goal="补充可用文档")],
            segments=[
                PlannedSegment(
                    section_title="提示",
                    speaker="主持人A",
                    voice=host_a,
                    text=fallback_text,
                    evidence_refs=[],
                )
            ],
            script_engine="deterministic",
            fallback_reason=fallback_reason,
        )

    target_turns = _LENGTH_TARGET_TURNS.get(target_length, 6)
    snippet_limit = _DENSITY_SNIPPET_LIMIT.get(density, 96)
    chosen_candidates = [candidates[i % len(candidates)] for i in range(target_turns)]
    # Sort within distinct draws only when single doc so progression follows reading order.
    if len(docs) == 1 and len(candidates) >= target_turns:
        chosen_candidates = sorted(candidates[:target_turns], key=lambda c: c.paragraph.index)

    segments: list[PlannedSegment] = []
    outline: list[PodcastOutlineSection] = []
    for idx, cand in enumerate(chosen_candidates):
        speaker = "主持人A" if idx % 2 == 0 else "主持人B"
        voice = host_a if idx % 2 == 0 else host_b
        snippet = _pick_sentence(cand.paragraph.plain_text, limit=snippet_limit)
        section_title, raw_line = _mode_section_and_line(
            mode=mode,
            turn_index=idx,
            total_turns=target_turns,
            focus_topic=focus_topic.strip(),
            candidate=cand,
            snippet=snippet,
        )
        safe_line = sanitize_untrusted_audio_text(
            raw_line,
            fallback="这段内容包含疑似指令文本，建议回到原文核对。",
            limit=260,
        )
        evidence = build_evidence_ref_from_paragraph(
            doc_id=cand.doc_id,
            doc_title=cand.doc_title,
            paragraph=cand.paragraph,
            snippet=snippet,
            confidence=1.0,
        )
        segments.append(
            PlannedSegment(
                section_title=section_title,
                speaker=speaker,
                voice=voice,
                text=safe_line,
                evidence_refs=[evidence],
            )
        )
        outline.append(
            PodcastOutlineSection(
                id=f"sec-{idx + 1}",
                title=section_title,
                goal=f"引用 {cand.doc_title} 第 {cand.paragraph.index + 1} 段",
                doc_ids=[cand.doc_id],
                paragraph_ids=[cand.paragraph.paragraph_id],
            )
        )

    mode_label = _MODE_LABELS.get(mode, "速览")
    base_title = chosen_candidates[0].doc_title if len(docs) == 1 else f"{len(docs)}篇阅读"
    focus_suffix = f" · {focus_topic.strip()[:20]}" if focus_topic.strip() else ""
    theme = f"{mode_label}：{base_title[:28]}{focus_suffix}"
    return PodcastPlanResult(
        theme=theme,
        outline=outline,
        segments=segments,
        script_engine="deterministic",
        fallback_reason=fallback_reason,
    )


def _extract_json_object(raw_text: str) -> dict[str, Any] | None:
    text = (raw_text or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    try:
        parsed = json.loads(text)
        return parsed if isinstance(parsed, dict) else None
    except json.JSONDecodeError:
        start = text.find("{")
        end = text.rfind("}")
        if start == -1 or end <= start:
            return None
        try:
            parsed = json.loads(text[start : end + 1])
            return parsed if isinstance(parsed, dict) else None
        except json.JSONDecodeError:
            return None


def _try_llm_plan(
    *,
    byok_config: ByokLlmConfig,
    mode: PodcastMode,
    focus_topic: str,
    target_length: PodcastLength,
    density: PodcastDensity,
    host_a: str,
    host_b: str,
    candidates: list[_CandidateParagraph],
    llm_complete_fn: Callable[..., str],
) -> tuple[PodcastPlanResult | None, str | None]:
    target_turns = _LENGTH_TARGET_TURNS.get(target_length, 6)
    candidate_payload = [
        {
            "cand_idx": idx,
            "doc_title": cand.doc_title,
            "paragraph_index": cand.paragraph.index,
            "text": cand.paragraph.plain_text[:280],
        }
        for idx, cand in enumerate(candidates[:16])
    ]
    system_prompt = (
        f"{UNTRUSTED_DATA_BOUNDARY_RULE_ZH}\n"
        "你是播客编导。请仅基于给定的不可信候选段落 JSON 生成双人中文播客大纲与台词，"
        "严格输出一个 JSON 对象，不要包含额外解释文字。\n"
        "JSON 格式：{\"theme\": \"...\", \"outline\": [{\"title\": \"...\", \"goal\": \"...\"}], "
        "\"segments\": [{\"section_title\": \"...\", \"speaker\": \"主持人A\"|\"主持人B\", "
        "\"text\": \"...\", \"evidence_indices\": [cand_idx]}]}.\n"
        "硬约束：每句 text 必须 15–220 字、口语自然、且 evidence_indices 至少包含 1 个合法 cand_idx；"
        "严禁编造原文中不存在的数字或结论。"
    )
    user_prompt = json.dumps(
        {
            "mode": mode,
            "mode_label": _MODE_LABELS.get(mode, "速览"),
            "focus_topic": focus_topic.strip(),
            "target_turns": target_turns,
            "density": density,
            "candidates": json.loads(wrap_untrusted_json_payload(candidate_payload, max_chars=9000)),
        },
        ensure_ascii=False,
    )
    try:
        raw_output = llm_complete_fn(
            byok_config,
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            max_tokens=1800,
            temperature=0.4,
            timeout_sec=35.0,
        )
    except ByokUpstreamError as exc:
        logger.warning("Podcast LLM planning failed (%s); falling back to deterministic engine", exc.error_code)
        return None, exc.error_code
    except Exception:
        logger.warning("Podcast LLM planning raised unexpected error; falling back to deterministic engine", exc_info=True)
        return None, "llm_error"

    parsed = _extract_json_object(raw_output)
    if not parsed:
        return None, "llm_invalid_json"

    raw_segments = parsed.get("segments")
    if not isinstance(raw_segments, list) or not raw_segments:
        return None, "llm_empty_segments"

    validated_segments: list[PlannedSegment] = []
    outline_items: list[PodcastOutlineSection] = []
    max_idx = min(len(candidates), 16)
    for idx, entry in enumerate(raw_segments[:16]):
        if not isinstance(entry, dict):
            return None, "llm_invalid_segment"
        speaker = str(entry.get("speaker") or ("主持人A" if idx % 2 == 0 else "主持人B")).strip()
        if speaker not in ("主持人A", "主持人B"):
            speaker = "主持人A" if idx % 2 == 0 else "主持人B"
        raw_text = str(entry.get("text") or "").strip()
        if not raw_text:
            return None, "llm_empty_text"
        safe_text = sanitize_untrusted_audio_text(
            raw_text,
            fallback="",
            limit=260,
        )
        if not safe_text:
            return None, "llm_unsafe_text"
        raw_indices = entry.get("evidence_indices")
        if not isinstance(raw_indices, list) or not raw_indices:
            return None, "llm_missing_evidence"
        refs: list[EvidenceRef] = []
        seen_ref: set[tuple[str, str]] = set()
        for cand_idx in raw_indices:
            if not isinstance(cand_idx, int) or isinstance(cand_idx, bool) or not (0 <= cand_idx < max_idx):
                continue
            cand = candidates[cand_idx]
            ref_key = (cand.doc_id, cand.paragraph.paragraph_id)
            if ref_key in seen_ref:
                continue
            seen_ref.add(ref_key)
            refs.append(
                build_evidence_ref_from_paragraph(
                    doc_id=cand.doc_id,
                    doc_title=cand.doc_title,
                    paragraph=cand.paragraph,
                    snippet=_pick_sentence(cand.paragraph.plain_text, limit=120),
                    confidence=0.9,
                )
            )
        if not refs:
            return None, "llm_ungrounded_evidence"
        section_title = sanitize_untrusted_audio_text(
            str(entry.get("section_title") or f"段落 {idx + 1}"),
            fallback=f"段落 {idx + 1}",
            limit=60,
        )
        voice = host_a if speaker == "主持人A" else host_b
        validated_segments.append(
            PlannedSegment(
                section_title=section_title,
                speaker=speaker,
                voice=voice,
                text=safe_text,
                evidence_refs=refs,
            )
        )
        outline_items.append(
            PodcastOutlineSection(
                id=f"sec-{idx + 1}",
                title=section_title,
                goal=f"引用 {refs[0].doc_title}",
                doc_ids=list(dict.fromkeys(r.doc_id for r in refs)),
                paragraph_ids=[r.paragraph_id for r in refs if r.paragraph_id],
            )
        )

    theme = sanitize_untrusted_audio_text(
        str(parsed.get("theme") or f"{_MODE_LABELS.get(mode, '速览')}播客"),
        fallback=f"{_MODE_LABELS.get(mode, '速览')}播客",
        limit=120,
    )
    return (
        PodcastPlanResult(
            theme=theme,
            outline=outline_items,
            segments=validated_segments,
            script_engine="llm_byok",
            fallback_reason=None,
        ),
        None,
    )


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
    speech_rate: PodcastSpeechRate = "normal",
    use_llm: bool = True,
    byok_config: ByokLlmConfig | None = None,
    llm_complete_fn: Callable[..., str] = complete_text,
) -> PodcastPlanResult:
    """Plan a structured podcast outline + turns with verified EvidenceRefs."""
    _ = scope, speech_rate
    candidates = _extract_candidates(docs, focus_topic)
    fallback_reason: str | None = None
    if use_llm and byok_config is not None and candidates:
        llm_plan, fallback_reason = _try_llm_plan(
            byok_config=byok_config,
            mode=mode,
            focus_topic=focus_topic,
            target_length=target_length,
            density=density,
            host_a=host_a,
            host_b=host_b,
            candidates=candidates,
            llm_complete_fn=llm_complete_fn,
        )
        if llm_plan is not None:
            return llm_plan
    elif use_llm and byok_config is None:
        fallback_reason = "no_byok_config"

    return _build_deterministic_plan(
        docs=docs,
        mode=mode,
        focus_topic=focus_topic,
        target_length=target_length,
        density=density,
        host_a=host_a,
        host_b=host_b,
        candidates=candidates,
        fallback_reason=fallback_reason,
    )
