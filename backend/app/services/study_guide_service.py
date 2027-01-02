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
_LEADING_LIST_OR_HEADING = re.compile(r"^(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+)+")
_MAX_FORMULA_TITLE_LEN = 800


def _is_escaped(text: str, index: int) -> bool:
    slashes = 0
    pos = index - 1
    while pos >= 0 and text[pos] == "\\":
        slashes += 1
        pos -= 1
    return slashes % 2 == 1


def _find_unescaped(text: str, needle: str, start: int, *, same_line: bool = False) -> int:
    end = len(text) - len(needle)
    pos = start
    while pos <= end:
        if same_line and text[pos] == "\n":
            return -1
        if text.startswith(needle, pos) and not _is_escaped(text, pos):
            return pos
        pos += 1
    return -1


def _protected_span_end(text: str, start: int) -> int:
    if text.startswith("$$", start) and not _is_escaped(text, start):
        close = _find_unescaped(text, "$$", start + 2)
        return close + 2 if close >= 0 else len(text)
    if text.startswith("\\(", start) and not _is_escaped(text, start):
        close = _find_unescaped(text, "\\)", start + 2)
        return close + 2 if close >= 0 else len(text)
    if text.startswith("\\[", start) and not _is_escaped(text, start):
        close = _find_unescaped(text, "\\]", start + 2)
        return close + 2 if close >= 0 else len(text)
    if text[start] == "`" and not _is_escaped(text, start):
        close = _find_unescaped(text, "`", start + 1)
        return close + 1 if close >= 0 else -1
    if text[start] == "$" and not text.startswith("$$", start) and not _is_escaped(text, start):
        close = _find_unescaped(text, "$", start + 1, same_line=True)
        return close + 1 if close >= 0 else -1
    return -1


def _extract_first_display_math(text: str) -> str | None:
    stripped = (text or "").strip()
    if not stripped:
        return None
    for opener, closer in (("$$", "$$"), ("\\[", "\\]")):
        if stripped.startswith(opener):
            close = _find_unescaped(stripped, closer, len(opener))
            if close >= len(opener):
                return stripped[: close + len(closer)].strip()
    return None


def _safe_excerpt(text: str, max_len: int) -> str:
    collapsed = re.sub(r"\s+", " ", (text or "")).strip()
    if len(collapsed) <= max_len:
        return collapsed
    limit = max(0, max_len)
    if limit == 0:
        return "…"
    pos = 0
    last_token_end = 0
    while pos < len(collapsed) and pos < limit:
        token_end = _protected_span_end(collapsed, pos)
        if token_end > pos:
            if token_end <= limit + 24:
                pos = token_end
                last_token_end = token_end
                continue
            break
        pos += 1
    if pos >= len(collapsed):
        return collapsed
    cut = pos
    # Avoid slicing mid-ASCII-word when backing up to whitespace stays reasonable.
    if (
        cut > 0
        and cut < len(collapsed)
        and collapsed[cut - 1].isascii()
        and collapsed[cut - 1].isalnum()
        and collapsed[cut].isascii()
        and collapsed[cut].isalnum()
    ):
        ws = collapsed.rfind(" ", last_token_end, cut)
        if ws > limit * 0.4:
            cut = ws
    return collapsed[:cut].rstrip(" ,;:-") + "…"


def _brief(text: str) -> str:
    if text.startswith(("$$", "```")) or _extract_first_display_math(text) is not None:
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
    current_heading = ""
    for i, (block, segment) in enumerate(zip(blocks, segments)):
        location = {key: segment[key] for key in ("anchor_id", "page_index")}
        heading = _HEADING.match(block)
        if heading:
            current_heading = heading[2].strip()
        if heading and len(skeleton) < 12:
            summary = segment["brief_text"][heading.end():].strip()
            if not summary and i + 1 < len(segments):
                following = segments[i + 1]["brief_text"]
                if not _HEADING.match(following):
                    summary = following
            skeleton.append(dict(heading=heading[2].strip(), summary=_safe_excerpt(summary, 200), **location))
        first_math = _extract_first_display_math(block)
        if first_math is not None:
            level, reason = "formula", "核对公式中的变量、条件与推导。"
        elif _HARD.search(block):
            level, reason = "hard", "梳理定义、前提和推理步骤。"
        elif _CORE.search(block):
            level, reason = "core", "理解核心方法及其解决的问题。"
        else:
            level = None
        if level == "formula":
            if first_math and len(first_math) <= _MAX_FORMULA_TITLE_LEN:
                label = first_math
            else:
                label = f"公式 · {current_heading}" if current_heading else "核心公式推导"
            items.append(dict(title=label, reason=reason, level=level, **location))
        elif level:
            cleaned = _LEADING_LIST_OR_HEADING.sub("", block).strip()
            label = _safe_excerpt(cleaned, 90)
            items.append(dict(title=label, reason=reason, level=level, **location))
        for match in _CONCEPT.finditer(block):
            if len(concepts) == 10:
                break
            concept = (match[1] or match[2]).strip()
            if concept:
                concepts.setdefault(concept, block[max(0, match.start() - 50):match.end() + 100])
    if not skeleton and segments:
        first = segments[0]
        skeleton.append(dict(heading=title, summary=_safe_excerpt(first["brief_text"], 200),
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
