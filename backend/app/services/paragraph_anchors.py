"""Canonical Markdown paragraph splitting and stable anchor IDs.

Single backend source of truth aligned bit-for-bit with
`frontend/src/lib/readerAnchor.ts`.
"""

from __future__ import annotations

from dataclasses import dataclass
import re


_STABLE_PARAGRAPH_ID_PREFIX = "rvp"
_MATH_SPAN_RE = re.compile(
    r"(\$\$[\s\S]*?\$\$|\$(?!\$)[^$\n]+?\$(?!\$)|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\])"
)
_HTML_BLOCK_OPEN_RE = re.compile(r"<(?:div|table)(?:\s|>|$)", re.IGNORECASE)
_HTML_BLOCK_CLOSE_RE = re.compile(r"</(?:div|table)\s*>", re.IGNORECASE)
_TITLE_PUNCT_RE = re.compile(r"[，。！？；：、“”‘’（）《》【】,.!?;:()\[\]\-]")


@dataclass(frozen=True)
class ReaderParagraph:
    index: int
    paragraph_id: str
    raw_markdown: str
    plain_text: str


def split_markdown_block_segments(markdown: str) -> list[str]:
    """Split Markdown into block segments on blank lines outside fences/math/HTML blocks.

    Mirrors `frontend/src/lib/readerAnchor.ts::splitMarkdownBlockSegments`.
    """
    normalized = (markdown or "").replace("\r\n", "\n")
    if not normalized.strip():
        return []

    segments: list[str] = []
    buffer: list[str] = []
    in_code_fence = False
    in_math_block = False
    html_block_depth = 0

    def _flush() -> None:
        joined = "\n".join(buffer).strip()
        if joined:
            segments.append(joined)
        buffer.clear()

    for line in normalized.split("\n"):
        trimmed = line.strip()
        if not in_math_block and trimmed.startswith("```"):
            in_code_fence = not in_code_fence
            buffer.append(line)
            continue
        if not in_code_fence and trimmed.startswith("$$"):
            rest = trimmed[2:]
            if not in_math_block:
                if not rest.rstrip().endswith("$$") or rest.strip() == "":
                    in_math_block = True
            else:
                in_math_block = False
            buffer.append(line)
            continue
        if not in_code_fence and not in_math_block:
            opens = len(_HTML_BLOCK_OPEN_RE.findall(line))
            closes = len(_HTML_BLOCK_CLOSE_RE.findall(line))
            if html_block_depth > 0 or opens > 0 or closes > 0:
                html_block_depth = max(0, html_block_depth + opens - closes)
                buffer.append(line)
                continue
            if trimmed == "":
                _flush()
                continue
        buffer.append(line)
    _flush()
    return segments


def strip_markdown_for_paragraph_anchor(text: str) -> str:
    """Strip Markdown syntax while preserving LaTeX math span interiors.

    Mirrors `frontend/src/lib/readerAnchor.ts::stripMarkdownSyntax`.
    """
    math_spans: list[str] = []

    def _protect_math(match: re.Match[str]) -> str:
        math_spans.append(match.group(0))
        return f"\u0000MATHTOKEN{len(math_spans) - 1}\u0000"

    protected = _MATH_SPAN_RE.sub(_protect_math, text or "")
    normalized = protected.replace("\r\n", "\n")
    normalized = re.sub(r"```[\s\S]*?```", lambda match: match.group(0).replace("```", ""), normalized)
    normalized = re.sub(r"^>\s?", "", normalized, flags=re.MULTILINE)
    normalized = re.sub(r"^#{1,6}\s+", "", normalized, flags=re.MULTILINE)
    normalized = re.sub(r"^\s*[-*+]\s+", "", normalized, flags=re.MULTILINE)
    normalized = re.sub(r"^\s*\d+\.\s+", "", normalized, flags=re.MULTILINE)
    normalized = re.sub(r"\[(.*?)\]\((.*?)\)", r"\1", normalized)
    normalized = re.sub(r"[*_~`>#|]", "", normalized)
    normalized = re.sub(r"\s+", " ", normalized)
    normalized = re.sub(
        r"\u0000MATHTOKEN(\d+)\u0000",
        lambda match: math_spans[int(match.group(1))] if int(match.group(1)) < len(math_spans) else "",
        normalized,
    )
    return normalized.strip()


def normalize_paragraph_anchor_text(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip().lower()


def normalize_title_for_match(text: str) -> str:
    return _TITLE_PUNCT_RE.sub("", text or "").replace(" ", "").lower()


def base36(value: int) -> str:
    digits = "0123456789abcdefghijklmnopqrstuvwxyz"
    value = max(0, value)
    if value == 0:
        return "0".rjust(7, "0")
    encoded = ""
    while value:
        value, remainder = divmod(value, 36)
        encoded = digits[remainder] + encoded
    return encoded.rjust(7, "0")


def stable_paragraph_hash(text: str) -> str:
    hash_value = 0x811C9DC5
    for byte in text.encode("utf-8"):
        hash_value ^= byte
        hash_value = (hash_value * 0x01000193) & 0xFFFFFFFF
    return base36(hash_value)


def build_stable_paragraph_ids(paragraphs: list[str]) -> list[str]:
    occurrences: dict[str, int] = {}
    ids: list[str] = []
    for paragraph in paragraphs:
        normalized = normalize_paragraph_anchor_text(strip_markdown_for_paragraph_anchor(paragraph)) or "empty"
        occurrence_index = occurrences.get(normalized, 0)
        occurrences[normalized] = occurrence_index + 1
        suffix = f"-{occurrence_index + 1}" if occurrence_index > 0 else ""
        ids.append(f"{_STABLE_PARAGRAPH_ID_PREFIX}-{stable_paragraph_hash(normalized)}{suffix}")
    return ids


def remove_matching_title_segment(segments: list[str], title: str) -> list[str]:
    """Drop leading heading segment if it repeats the document title, keeping single-segment docs intact."""
    if len(segments) <= 1 or not (title or "").strip():
        return segments
    first_segment = segments[0].lstrip()
    if not re.match(r"^#{1,6}\s+", first_segment):
        return segments
    normalized_title = normalize_title_for_match(strip_markdown_for_paragraph_anchor(title))
    first_plain = normalize_title_for_match(strip_markdown_for_paragraph_anchor(first_segment))
    if normalized_title and first_plain == normalized_title:
        return segments[1:]
    return segments


def extract_reader_paragraphs(
    raw_content: str,
    title: str = "",
    *,
    strip_matching_title: bool = True,
) -> list[ReaderParagraph]:
    """Extract ordered Reader-aligned paragraphs with stable `rvp-*` IDs."""
    segments = split_markdown_block_segments(raw_content)
    if not segments:
        return []
    if strip_matching_title:
        segments = remove_matching_title_segment(segments, title)
    plain_texts = [strip_markdown_for_paragraph_anchor(segment) or segment for segment in segments]
    ids = build_stable_paragraph_ids(plain_texts)
    return [
        ReaderParagraph(
            index=index,
            paragraph_id=ids[index],
            raw_markdown=segments[index],
            plain_text=plain_texts[index],
        )
        for index in range(len(segments))
    ]


def find_paragraph(
    paragraphs: list[ReaderParagraph],
    *,
    paragraph_id: str | None = None,
    paragraph_index: int | None = None,
) -> ReaderParagraph | None:
    """Resolve a paragraph strictly by matching ID first, then in-bounds index."""
    if paragraph_id:
        needle = paragraph_id.strip()
        if needle:
            for item in paragraphs:
                if item.paragraph_id == needle:
                    return item
    if isinstance(paragraph_index, int) and 0 <= paragraph_index < len(paragraphs):
        return paragraphs[paragraph_index]
    return None
