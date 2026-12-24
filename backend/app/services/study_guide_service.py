"""Deterministic study maps and extractive reader briefs."""

import json
import re

from pydantic import TypeAdapter, ValidationError

from app.schemas.study_guide import PrerequisiteConceptItem, StudyDifficultyItem, StudySkeletonItem
from app.services import vectorizer_service as vectorizer

Guide = tuple[list[dict], list[dict], list[dict]]
_HEADING = re.compile(r"^(#{1,6})[ \t]+([^\n]+)")
_SENTENCE_END = re.compile(r"[。！？!?；;]+|\.(?=\s|$)|\n")
_HARD = re.compile(r"定理|证明|算法|定义|引理|\b(?:theorem|proof|algorithm|definition|lemma)s?\b", re.I)
_CORE = re.compile(r"方法|核心|关键|提出|\b(?:methods?|methodology|approach|propose[ds]?|key idea)\b", re.I)
_CONCEPT = re.compile(r"\*\*([^*\n]{1,80})\*\*|\b([A-Z][A-Z0-9-]{1,15})\b(?=\s*(?:[)）:：=]|是|指|means\b|is\b|stands for\b))")


def _brief(text: str) -> str:
    if text.startswith(("$$", "```")):
        return text
    count = start = 0
    for match in _SENTENCE_END.finditer(text):
        if text[start:match.start()].strip():
            count += 1
            if count == 2:
                return text[:match.end()].rstrip()
        start = match.end()
    return text


def extract_l2_brief_segments(markdown_text: str, *, structured_blocks_meta: list[dict] | None = None) -> list[dict]:
    return _extract_segments(vectorizer.split_markdown_block_segments(markdown_text), structured_blocks_meta)


def _extract_segments(blocks, structured_blocks_meta):
    anchors = vectorizer._build_stable_paragraph_ids(blocks)
    pages = vectorizer._page_candidates(structured_blocks_meta)
    headings = []
    result = []
    for block, anchor in zip(blocks, anchors):
        body = block
        while heading := _HEADING.match(body):
            depth = len(heading[1])
            headings = [(d, h) for d, h in headings if d < depth]
            headings.append((depth, heading[2].strip()))
            body = body[heading.end():].lstrip("\n")
        result.append({
            "anchor_id": anchor, "heading_path": " > ".join(h for _, h in headings),
            "brief_text": block[:len(block) - len(body)] + _brief(body),
            "page_index": vectorizer._match_page(block, pages),
        })
    return result


def build_rule_study_guide(title: str, markdown_text: str, *, structured_blocks_meta: list[dict] | None = None) -> Guide:
    guide, _ = build_study_materials(title, markdown_text, structured_blocks_meta=structured_blocks_meta)
    return guide


def build_study_materials(title: str, markdown_text: str, *, structured_blocks_meta: list[dict] | None = None) -> tuple[Guide, list[dict]]:
    """Share the paragraph hashes and page matches between L1 and L2 on cache misses."""
    blocks = vectorizer.split_markdown_block_segments(markdown_text)
    segments = _extract_segments(blocks, structured_blocks_meta)
    skeleton, items, concepts = [], [], {}
    for i, (block, segment) in enumerate(zip(blocks, segments)):
        location = {key: segment[key] for key in ("anchor_id", "page_index")}
        heading = _HEADING.match(block)
        if heading and len(skeleton) < 12:
            summary = segment["brief_text"][heading.end():].strip()
            if not summary and i + 1 < len(segments):
                following = segments[i + 1]["brief_text"]
                if not _HEADING.match(following):
                    summary = following
            skeleton.append(dict(heading=heading[2].strip(), summary=summary[:200], **location))
        if block.startswith("$$"):
            level, reason = "formula", "核对公式中的变量、条件与推导。"
        elif _HARD.search(block):
            level, reason = "hard", "梳理定义、前提和推理步骤。"
        elif _CORE.search(block):
            level, reason = "core", "理解核心方法及其解决的问题。"
        else:
            level = None
        if level:
            label = block.lstrip("# ").strip()[:90]
            items.append(dict(title=label, reason=reason, level=level, **location))
        for match in _CONCEPT.finditer(block):
            if len(concepts) == 10:
                break
            concept = (match[1] or match[2]).strip()
            if concept:
                concepts.setdefault(concept, block[max(0, match.start() - 50):match.end() + 100])
    if not skeleton and segments:
        first = segments[0]
        skeleton.append(dict(heading=title, summary=first["brief_text"][:200],
                             anchor_id=first["anchor_id"], page_index=first["page_index"]))
    prerequisites = [dict(concept=k, brief=v) for k, v in concepts.items()]
    return (skeleton, items, prerequisites), segments


_FIELDS = {
    "skeleton": TypeAdapter(list[StudySkeletonItem]),
    "difficulty_items": TypeAdapter(list[StudyDifficultyItem]),
    "prerequisite_concepts": TypeAdapter(list[PrerequisiteConceptItem]),
}


def parse_ai_study_guide_json(raw_text: str, *, fallback: Guide) -> Guide:
    if not isinstance(raw_text, str):
        return fallback
    fenced = re.fullmatch(r"\s*```(?:json)?\s*(.*?)\s*```\s*", raw_text, re.S | re.I)
    try:
        data = json.loads(fenced[1] if fenced else raw_text)
    except (ValueError, RecursionError):
        return fallback
    if not isinstance(data, dict):
        return fallback
    result = []
    for (key, adapter), default in zip(_FIELDS.items(), fallback):
        try:
            rows = adapter.validate_python(data.get(key), strict=True)
            result.append([row.model_dump() for row in rows])
        except ValidationError:
            result.append(default)
    return result[0], result[1], result[2]
