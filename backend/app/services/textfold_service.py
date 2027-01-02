"""TextFold V2: per-paragraph semantic zoom engine with verbatim index reconstruction."""

from __future__ import annotations

from collections.abc import Callable
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from dataclasses import dataclass
import hashlib
import json
import re
import time
from typing import Any

from app.core.byok import ByokLlmConfig, sanitize_secret_text
from app.services import paragraph_anchors, vectorizer_service as vectorizer
from app.services.byok_llm_client import ByokUpstreamError, complete_text
from app.services.prompt_safety import (
    UNTRUSTED_DATA_BOUNDARY_RULE_ZH,
    redact_llm_output,
    wrap_untrusted_json_payload,
)

_HEADING_RE = re.compile(r"^(#{1,6})[ \t]+([^\n]+)")
_DISPLAY_MATH_FULL_RE = re.compile(r"^\$\$[\s\S]*\$\$$")
_FENCED_CODE_FULL_RE = re.compile(r"^```[\s\S]*```$")
_PURE_IMAGE_RE = re.compile(r"^!\[[^\]]*\]\([^)]+\)$")
_TABLE_SEP_RE = re.compile(r"^\s*\|?[-:\s|]+\|?\s*$")
_UNORDERED_LINE_RE = re.compile(r"^\s*[-*+]\s+")
_ORDERED_LINE_RE = re.compile(r"^\s*\d+\.\s+")
_CJK_RE = re.compile(r"[\u4e00-\u9fff]")

# Single-pass alternation regex prevents nested placeholder corruption (e.g. [`x`](url)).
_PROTECT_SPAN_RE = re.compile(
    r"\$\$[\s\S]*?\$\$"
    r"|\$(?!\$)[^$\n]+?\$(?!\$)"
    r"|\\\([\s\S]*?\\\)"
    r"|\\\[[\s\S]*?\\\]"
    r"|\[[^\]]+\]\([^)]+\)"
    r"|`[^`\n]+`"
    r"|https?://\S+"
    r"|\b(?:e\.g\.|i\.e\.|et\s+al\.|Fig\.|Figs\.|Eq\.|Eqs\.|Sec\.|Secs\.|Tab\.|Tabs\.|vs\.|Dr\.|Prof\.|No\.|Ref\.|Refs\.|al\.|etc\.|cf\.|Ch\.)"
    r"|\d+\.\d+",
    re.IGNORECASE,
)
_PROTECT_MATH_RE = re.compile(
    r"\$\$[\s\S]*?\$\$|\$(?!\$)[^$\n]+?\$(?!\$)|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]"
)
_SENTENCE_SPLIT_RE = re.compile(r"(?<=[。！？!?；;])|(?<=\.)(?=\s+|$)|\n+")
_CODE_FENCE_JSON_RE = re.compile(r"^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$", re.IGNORECASE)
_MD_IMAGE_STRIP_RE = re.compile(r"!\[([^\]]*)\]\([^)]*\)")
_HTML_TAG_STRIP_RE = re.compile(r"<[^>]+>")

_LANGUAGE_REQ_TEXT = "所有 takeaway 字段必须使用简体中文撰写一句话逻辑主线（18-48字），严禁输出纯英文主线；数学公式用 $...$ 包裹，禁止输出图片或 HTML。"

_BATCH_MAX_ITEMS = 14
_BATCH_MAX_CHARS = 9500
_MAX_PROMPT_SENTENCE_CHARS = 1200
_MAX_CONCURRENCY = 4
_PER_BATCH_TIMEOUT_SEC = 45.0
_MAX_OVERALL_DEADLINE_SEC = 240.0  # Strictly below frontend/Nginx 300s timeout
_MAX_TAKEAWAY_CHARS = 160
_MAX_BRIEF_INDICES = 3


@dataclass(frozen=True)
class _FoldBlockContext:
    anchor_id: str
    heading_path: str
    raw_markdown: str
    plain_text: str
    sentences: list[str]
    join_sep: str
    foldable: bool
    page_index: int | None


@dataclass(frozen=True)
class _PromptWindow:
    anchor_id: str
    heading: str
    sentence_pairs: list[list[Any]]  # [[global_idx, truncated_text], ...]


def extract_reader_visible_content(raw_content: str, document_type: str | None = None) -> str:
    """Return reader-visible body text without voice-note metadata/audio URLs."""
    text = (raw_content or "").replace("\r\n", "\n")
    if (document_type or "").strip().lower() != "voice_note":
        return text

    transcript_lines: list[str] = []
    section = "meta"
    for line in text.split("\n"):
        stripped = line.strip()
        if stripped == "【ASR转写】":
            section = "transcript"
            continue
        if stripped in ("【AI总结】", "补充说明："):
            section = "other"
            continue
        if section == "transcript":
            transcript_lines.append(line)
    return "\n".join(transcript_lines).strip()


def compute_textfold_content_hash(raw_content: str, document_type: str | None = None) -> str:
    """Return a deterministic SHA-256 prefix over normalized reader-visible document text."""
    visible = extract_reader_visible_content(raw_content, document_type)
    return hashlib.sha256(visible.encode("utf-8")).hexdigest()[:32]


def _sanitize_takeaway_text(text: str, secret: str) -> str:
    cleaned = redact_llm_output(sanitize_secret_text(text, secret), secret).strip()
    # Strip Markdown images and HTML tags to prevent model-induced outbound requests.
    cleaned = _MD_IMAGE_STRIP_RE.sub(lambda m: m.group(1) or "", cleaned)
    cleaned = _HTML_TAG_STRIP_RE.sub("", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()[:_MAX_TAKEAWAY_CHARS]


def _is_list_block(lines: list[str]) -> bool:
    if len(lines) <= 1:
        return False
    if all(_UNORDERED_LINE_RE.match(line) for line in lines):
        return True
    return all(_ORDERED_LINE_RE.match(line) for line in lines)


def _is_table_block(lines: list[str]) -> bool:
    return len(lines) >= 2 and ("|" in lines[0]) and bool(_TABLE_SEP_RE.match(lines[1]))


def _choose_join_sep(sentences: list[str]) -> str:
    sample = "".join(sentences)
    if not sample:
        return " "
    cjk_count = len(_CJK_RE.findall(sample))
    if cjk_count / max(1, len(sample)) >= 0.25:
        if any(s.endswith(("。", "！", "？", "；", "：", "!", "?", ";")) for s in sentences[:-1]):
            return ""
    return " "


def split_paragraph_sentences(markdown: str) -> tuple[list[str], str]:
    """Split a paragraph into ordered sentences via single-pass span protection."""
    trimmed = (markdown or "").strip()
    if not trimmed:
        return [], " "

    lines = [line.rstrip() for line in trimmed.split("\n") if line.strip()]
    if not lines:
        return [], " "

    if (
        _HEADING_RE.match(lines[0])
        or _DISPLAY_MATH_FULL_RE.match(trimmed)
        or _FENCED_CODE_FULL_RE.match(trimmed)
        or _PURE_IMAGE_RE.match(trimmed)
        or _is_table_block(lines)
    ):
        return [trimmed], "\n"

    if _is_list_block(lines):
        return [line.strip() for line in lines if line.strip()], "\n"

    tokens: list[str] = []

    def _stash(match: re.Match[str]) -> str:
        idx = len(tokens)
        tokens.append(match.group(0))
        return f"\u0001TF{idx}\u0001"

    protected = _PROTECT_SPAN_RE.sub(_stash, trimmed)

    def _restore(text: str) -> str:
        if "\u0001TF" not in text:
            return text
        return re.sub(
            r"\u0001TF(\d+)\u0001",
            lambda m: tokens[int(m.group(1))] if int(m.group(1)) < len(tokens) else "",
            text,
        )

    parts = [_restore(part).strip() for part in _SENTENCE_SPLIT_RE.split(protected)]
    sentences = [part for part in parts if part]
    if not sentences:
        return [trimmed], " "
    return sentences, _choose_join_sep(sentences)


def classify_paragraph_foldability(
    paragraph: paragraph_anchors.ReaderParagraph,
) -> tuple[bool, list[str], str]:
    """Determine whether a Reader paragraph can be folded into L2 takeaway / L3 brief."""
    trimmed = (paragraph.raw_markdown or "").strip()
    if not trimmed:
        return False, [], " "

    lines = [line.rstrip() for line in trimmed.split("\n") if line.strip()]
    first_line = lines[0].strip() if lines else ""

    if (
        _HEADING_RE.match(first_line)
        or _DISPLAY_MATH_FULL_RE.match(trimmed)
        or _FENCED_CODE_FULL_RE.match(trimmed)
        or _PURE_IMAGE_RE.match(trimmed)
        or _is_table_block(lines)
    ):
        return False, [trimmed], "\n"

    sentences, join_sep = split_paragraph_sentences(trimmed)
    if len(sentences) <= 1 and len(paragraph.plain_text or "") < 70:
        return False, sentences, join_sep
    if len(sentences) == 0:
        return False, [trimmed], " "
    return True, sentences, join_sep


def _math_safe_excerpt(text: str, max_chars: int = 90) -> str:
    """Truncate text to max_chars without slicing inside an inline/display LaTeX span."""
    cleaned = re.sub(r"\s+", " ", (text or "").strip())
    if len(cleaned) <= max_chars:
        return cleaned
    spans = [(m.start(), m.end()) for m in _PROTECT_MATH_RE.finditer(cleaned)]
    cut = max_chars
    for start, end in spans:
        if start < cut < end:
            if end <= max_chars + 40:
                cut = end
            elif start > 12:
                cut = start
            break
    result = cleaned[:cut].rstrip(" ,;:")
    if len(result) < len(cleaned):
        return f"{result}…"
    return result


def _dedupe_paragraph_ids(paragraphs: list[paragraph_anchors.ReaderParagraph]) -> list[str]:
    """Mirror frontend/src/lib/readerBlocks.ts collision suffixing."""
    emitted: set[str] = set()
    ids: list[str] = []
    for p in paragraphs:
        base_id = p.paragraph_id
        candidate = base_id
        suffix = 2
        while candidate in emitted:
            candidate = f"{base_id}-{suffix}"
            suffix += 1
        emitted.add(candidate)
        ids.append(candidate)
    return ids


def _build_fold_contexts(
    title: str,
    raw_content: str,
    structured_blocks_meta: list[dict] | None = None,
    *,
    document_type: str | None = None,
) -> list[_FoldBlockContext]:
    visible_content = extract_reader_visible_content(raw_content, document_type)
    paragraphs = paragraph_anchors.extract_reader_paragraphs(
        visible_content,
        title or "",
        strip_matching_title=True,
    )
    anchor_ids = _dedupe_paragraph_ids(paragraphs)
    pages = vectorizer._page_candidates(structured_blocks_meta)
    headings: list[tuple[int, str]] = []
    contexts: list[_FoldBlockContext] = []

    for paragraph, anchor_id in zip(paragraphs, anchor_ids):
        raw = paragraph.raw_markdown.strip()
        heading_match = _HEADING_RE.match(raw)
        if heading_match:
            depth = len(heading_match.group(1))
            heading_text = heading_match.group(2).strip()
            headings = [(d, h) for d, h in headings if d < depth]
            headings.append((depth, heading_text))

        foldable, sentences, join_sep = classify_paragraph_foldability(paragraph)
        contexts.append(
            _FoldBlockContext(
                anchor_id=anchor_id,
                heading_path=" > ".join(h for _, h in headings),
                raw_markdown=raw,
                plain_text=paragraph.plain_text,
                sentences=sentences,
                join_sep=join_sep,
                foldable=foldable,
                page_index=vectorizer._match_page(raw, pages),
            )
        )
    return contexts


def _default_brief_indices(sentences: list[str]) -> list[int]:
    count = len(sentences)
    if count <= 1:
        return [0] if count == 1 else []
    if count == 2:
        return [0]
    return [0, 1]


def _rule_fold_from_context(ctx: _FoldBlockContext) -> dict[str, Any]:
    if not ctx.foldable:
        return {
            "anchor_id": ctx.anchor_id,
            "heading_path": ctx.heading_path,
            "takeaway": "",
            "brief_text": ctx.raw_markdown,
            "brief_indices": [],
            "sentence_count": len(ctx.sentences),
            "source_mode": "rule",
            "foldable": False,
            "page_index": ctx.page_index,
        }
    indices = _default_brief_indices(ctx.sentences)
    brief_text = ctx.join_sep.join(ctx.sentences[i] for i in indices) if indices else ctx.raw_markdown
    takeaway = _math_safe_excerpt(ctx.plain_text or ctx.sentences[0], max_chars=90)
    return {
        "anchor_id": ctx.anchor_id,
        "heading_path": ctx.heading_path,
        "takeaway": takeaway,
        "brief_text": brief_text,
        "brief_indices": indices,
        "sentence_count": len(ctx.sentences),
        "source_mode": "rule",
        "foldable": True,
        "page_index": ctx.page_index,
    }


def build_rule_paragraph_folds(
    title: str,
    raw_content: str,
    *,
    structured_blocks_meta: list[dict] | None = None,
    document_type: str | None = None,
) -> list[dict[str, Any]]:
    """Build deterministic zero-cost paragraph folds aligned with Reader block IDs."""
    return [
        _rule_fold_from_context(ctx)
        for ctx in _build_fold_contexts(title, raw_content, structured_blocks_meta, document_type=document_type)
    ]


def _compute_coverage(folds: list[dict[str, Any]]) -> dict[str, int]:
    foldable_count = 0
    ai_count = 0
    rule_count = 0
    for item in folds:
        if item.get("foldable"):
            foldable_count += 1
            if item.get("source_mode") == "ai":
                ai_count += 1
            else:
                rule_count += 1
    return {
        "ai_count": ai_count,
        "rule_count": rule_count,
        "foldable_count": foldable_count,
        "total_blocks": len(folds),
    }


def _encode_batch_prompt(windows: list[_PromptWindow]) -> str:
    payload = [
        {
            "anchor_id": w.anchor_id,
            "heading": w.heading,
            "sentences": w.sentence_pairs,
        }
        for w in windows
    ]
    return wrap_untrusted_json_payload(
        {
            "language_requirement": _LANGUAGE_REQ_TEXT,
            "paragraphs": payload,
        }
    )


def _split_oversized_paragraph(ctx: _FoldBlockContext) -> list[_PromptWindow]:
    """Split a paragraph into sentence windows that each fit strictly inside _BATCH_MAX_CHARS."""
    heading = ctx.heading_path[:120]
    windows: list[_PromptWindow] = []
    cur_pairs: list[list[Any]] = []
    for idx, sent in enumerate(ctx.sentences):
        pair = [idx, sent[:_MAX_PROMPT_SENTENCE_CHARS]]
        candidate = _PromptWindow(ctx.anchor_id, heading, cur_pairs + [pair])
        if cur_pairs and len(_encode_batch_prompt([candidate])) > _BATCH_MAX_CHARS:
            windows.append(_PromptWindow(ctx.anchor_id, heading, cur_pairs))
            cur_pairs = [pair]
        else:
            cur_pairs.append(pair)
    if cur_pairs:
        windows.append(_PromptWindow(ctx.anchor_id, heading, cur_pairs))
    return windows


def _pack_batches(foldable: list[_FoldBlockContext]) -> list[list[_PromptWindow]]:
    all_windows: list[_PromptWindow] = []
    for ctx in foldable:
        all_windows.extend(_split_oversized_paragraph(ctx))

    batches: list[list[_PromptWindow]] = []
    current: list[_PromptWindow] = []
    for window in all_windows:
        if current and (
            len(current) >= _BATCH_MAX_ITEMS
            or len(_encode_batch_prompt(current + [window])) > _BATCH_MAX_CHARS
        ):
            batches.append(current)
            current = []
        current.append(window)
    if current:
        batches.append(current)
    return batches


_SYSTEM_PROMPT = (
    UNTRUSTED_DATA_BOUNDARY_RULE_ZH
    + "\n你是深度阅读助手，需要为输入文档的每个段落生成语义缩放数据。"
    + "输入 JSON 的 paragraphs 数组中每项包含 anchor_id、heading 和编号原句数组 sentences（格式 [下标, 句内容]）。"
    + "仅返回合法 JSON 对象，格式严格为："
    + '{"items":[{"anchor_id":"原样复制","takeaway":"中文一句话主线","brief_indices":[0,2]}]}。\n'
    + "要求：\n"
    + "1. takeaway 必须使用简体中文撰写一句话逻辑主线（18-48字），准确概括该段核心论点、方法作用或实验结论，避免空话套话；原文中的数学符号/公式保留标准 LaTeX 行内格式（$...$，JSON 中反斜杠正确转义）；禁止输出 Markdown 图片或 HTML。\n"
    + "2. brief_indices 只能从该段 sentences 中选取 1-2 个（若段落超过 6 句最多选 3 个）最核心的承重句整数下标（如中心观点、关键机制、关键结果，跳过背景铺垫与过渡废话），按升序排列，不得编造或越界。\n"
    + "3. 不要输出原文抄写，不要输出 Markdown 代码围栏以外的任何说明文字。"
)


def _parse_batch_response(
    raw_text: str,
    batch_map: dict[str, _FoldBlockContext],
    *,
    secret: str,
) -> dict[str, dict[str, Any]]:
    if not isinstance(raw_text, str) or not raw_text.strip():
        return {}
    cleaned = redact_llm_output(sanitize_secret_text(raw_text, secret), secret)
    fenced = _CODE_FENCE_JSON_RE.match(cleaned)
    json_str = fenced.group(1) if fenced else cleaned
    try:
        parsed = json.loads(json_str)
    except (ValueError, RecursionError):
        return {}

    items = parsed.get("items") if isinstance(parsed, dict) else parsed if isinstance(parsed, list) else None
    if not isinstance(items, list):
        return {}

    results: dict[str, dict[str, Any]] = {}
    for entry in items:
        if not isinstance(entry, dict):
            continue
        anchor_id = entry.get("anchor_id")
        if not isinstance(anchor_id, str) or anchor_id not in batch_map:
            continue
        ctx = batch_map[anchor_id]

        raw_takeaway = entry.get("takeaway")
        takeaway = _sanitize_takeaway_text(raw_takeaway, secret) if isinstance(raw_takeaway, str) else ""

        raw_indices = entry.get("brief_indices")
        valid_indices: list[int] = []
        if isinstance(raw_indices, list):
            max_pick = _MAX_BRIEF_INDICES if len(ctx.sentences) > 6 else min(2, len(ctx.sentences))
            seen: set[int] = set()
            for idx in raw_indices:
                if isinstance(idx, int) and not isinstance(idx, bool) and 0 <= idx < len(ctx.sentences):
                    if idx not in seen:
                        seen.add(idx)
                        valid_indices.append(idx)
            valid_indices = sorted(valid_indices)[: max(1, max_pick)]

        # Only mark source_mode='ai' when BOTH takeaway and verbatim indices came from the LLM.
        if not takeaway or not valid_indices:
            continue

        brief_text = ctx.join_sep.join(ctx.sentences[i] for i in valid_indices)
        results[anchor_id] = {
            "anchor_id": ctx.anchor_id,
            "heading_path": ctx.heading_path,
            "takeaway": takeaway,
            "brief_text": brief_text,
            "brief_indices": valid_indices,
            "sentence_count": len(ctx.sentences),
            "source_mode": "ai",
            "foldable": True,
            "page_index": ctx.page_index,
        }
    return results


def generate_ai_paragraph_folds(
    config: ByokLlmConfig,
    *,
    title: str,
    raw_content: str,
    structured_blocks_meta: list[dict] | None = None,
    document_type: str | None = None,
    previous_folds: list[dict[str, Any]] | None = None,
    complete_fn: Callable[..., str] = complete_text,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Analyze ALL foldable paragraphs concurrently with zero-rewrite verbatim brief reconstruction."""
    contexts = _build_fold_contexts(title, raw_content, structured_blocks_meta, document_type=document_type)
    context_map = {ctx.anchor_id: ctx for ctx in contexts}
    rule_folds = [_rule_fold_from_context(ctx) for ctx in contexts]
    foldable = [ctx for ctx in contexts if ctx.foldable]
    if not foldable:
        return rule_folds, _compute_coverage(rule_folds)

    # Preserve previously validated AI entries on matching content for partial retry resilience.
    retained_ai: dict[str, dict[str, Any]] = {}
    if isinstance(previous_folds, list):
        for prev in previous_folds:
            if isinstance(prev, dict) and prev.get("source_mode") == "ai" and isinstance(prev.get("anchor_id"), str):
                aid = prev["anchor_id"]
                ctx = context_map.get(aid)
                if ctx and ctx.foldable:
                    retained_ai[aid] = prev

    batches = _pack_batches(foldable)
    deadline = time.monotonic() + max(90.0, min(_MAX_OVERALL_DEADLINE_SEC, len(batches) * 20.0 + 35.0))
    workers = min(_MAX_CONCURRENCY, len(batches))

    def _run_batch(batch: list[_PromptWindow]) -> dict[str, dict[str, Any]]:
        remaining = deadline - time.monotonic()
        if remaining < 2.0:
            raise ByokUpstreamError("textfold_deadline", "AI 语义分析超时")
        batch_map = {w.anchor_id: context_map[w.anchor_id] for w in batch if w.anchor_id in context_map}
        max_tokens = min(3200, max(600, len(batch) * 220))
        raw = complete_fn(
            config,
            system_prompt=_SYSTEM_PROMPT,
            user_prompt=_encode_batch_prompt(batch),
            max_tokens=max_tokens,
            temperature=0.15,
            timeout_sec=min(_PER_BATCH_TIMEOUT_SEC, remaining),
        )
        return _parse_batch_response(raw, batch_map, secret=config.api_key)

    ai_by_anchor: dict[str, dict[str, Any]] = {}
    succeeded_batches = 0
    executor = ThreadPoolExecutor(max_workers=workers)
    futures = [executor.submit(_run_batch, batch) for batch in batches]
    try:
        pending = set(futures)
        while pending:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            done, pending = wait(pending, timeout=remaining, return_when=FIRST_COMPLETED)
            if not done:
                break
            for fut in done:
                try:
                    parsed = fut.result()
                except Exception:
                    continue
                if parsed:
                    succeeded_batches += 1
                    ai_by_anchor.update(parsed)
    finally:
        executor.shutdown(wait=False, cancel_futures=True)

    if succeeded_batches == 0:
        raise ByokUpstreamError("textfold_ai_failed", "AI 语义缩放分析失败，请稍后重试")

    merged = []
    for item in rule_folds:
        aid = item["anchor_id"]
        if not item.get("foldable"):
            merged.append(item)
        elif aid in ai_by_anchor:
            merged.append(ai_by_anchor[aid])
        elif aid in retained_ai:
            merged.append(retained_ai[aid])
        else:
            merged.append(item)
    return merged, _compute_coverage(merged)


def merge_persisted_folds_with_current_doc(
    saved_folds: list[dict[str, Any]] | None,
    saved_content_hash: str | None,
    *,
    title: str,
    raw_content: str,
    structured_blocks_meta: list[dict] | None = None,
    document_type: str | None = None,
) -> tuple[list[dict[str, Any]], bool, dict[str, int]]:
    """Align persisted AI paragraph folds onto the current document with stale detection."""
    current_hash = compute_textfold_content_hash(raw_content, document_type)
    contexts = _build_fold_contexts(title, raw_content, structured_blocks_meta, document_type=document_type)
    rule_folds = [_rule_fold_from_context(ctx) for ctx in contexts]
    context_map = {ctx.anchor_id: ctx for ctx in contexts}

    saved_list = saved_folds if isinstance(saved_folds, list) else []
    saved_has_ai = any(isinstance(item, dict) and item.get("source_mode") == "ai" for item in saved_list)
    folds_stale = bool(saved_has_ai and saved_content_hash and saved_content_hash != current_hash)

    saved_by_anchor: dict[str, dict[str, Any]] = {}
    if not folds_stale:
        for item in saved_list:
            if isinstance(item, dict) and isinstance(item.get("anchor_id"), str):
                saved_by_anchor[item["anchor_id"]] = item

    merged: list[dict[str, Any]] = []
    for rule_item in rule_folds:
        anchor_id = rule_item["anchor_id"]
        ctx = context_map[anchor_id]
        saved = saved_by_anchor.get(anchor_id)
        if rule_item["foldable"] and saved and saved.get("source_mode") == "ai":
            raw_indices = saved.get("brief_indices")
            valid_indices: list[int] = []
            if isinstance(raw_indices, list):
                valid_indices = sorted(
                    {
                        idx
                        for idx in raw_indices
                        if isinstance(idx, int) and not isinstance(idx, bool) and 0 <= idx < len(ctx.sentences)
                    }
                )[:_MAX_BRIEF_INDICES]
            saved_takeaway = _sanitize_takeaway_text(str(saved.get("takeaway") or ""), "")
            if valid_indices and saved_takeaway:
                merged.append(
                    {
                        "anchor_id": anchor_id,
                        "heading_path": ctx.heading_path,
                        "takeaway": saved_takeaway,
                        "brief_text": ctx.join_sep.join(ctx.sentences[i] for i in valid_indices),
                        "brief_indices": valid_indices,
                        "sentence_count": len(ctx.sentences),
                        "source_mode": "ai",
                        "foldable": True,
                        "page_index": ctx.page_index,
                    }
                )
                continue
        merged.append(rule_item)

    return merged, folds_stale, _compute_coverage(merged)
