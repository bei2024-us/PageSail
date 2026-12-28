"""Quest 4.3 / C1 Insight Tree generation with stronger rule-based semantics."""

from collections import defaultdict
import functools
import re
from uuid import UUID

import anyio
from fastapi import APIRouter, Depends, HTTPException

from app.core.db import get_supabase_client
from app.core.deps import get_device_uuid
from app.core.errors import internal_error
from app.core.scoped_db import scoped_client
from app.schemas.insight_tree import (
    InsightTreeEvidenceItem,
    InsightTreeEvidenceRequest,
    InsightTreeEvidenceResponse,
    InsightTreeEdge,
    InsightTreeGenerateRequest,
    InsightTreeGenerateResponse,
    InsightTreeNode,
)

router = APIRouter(prefix="/api/v1/insight-tree", tags=["Insight Tree"])


def _offload_sync_route(fn):
    @functools.wraps(fn)
    async def wrapper(*args, **kwargs):
        return await anyio.to_thread.run_sync(functools.partial(fn, *args, **kwargs))

    return wrapper

_CN_STOPWORDS = {
    "我们",
    "你们",
    "他们",
    "这个",
    "那个",
    "一种",
    "以及",
    "进行",
    "相关",
    "通过",
    "可能",
    "已经",
    "如何",
    "什么",
    "因为",
    "如果",
    "没有",
    "可以",
    "需要",
    "作为",
    "对于",
    "这样",
    "就是",
    "内容",
    "文章",
    "阅读",
    "观点",
    "系统",
    "方案",
    "能力",
    "问题",
    "实践",
    "设计",
    "方法",
    "策略",
    "结果",
    "提示",
    "治理",
    "模板",
    "体系",
    "指标",
    "增强",
    "判定",
    "排序",
    "主题",
    "术语",
    "未来",
    "片段",
    "而是",
    "其中",
    "附近",
}

_EN_STOPWORDS = {
    "the",
    "and",
    "that",
    "with",
    "from",
    "this",
    "have",
    "will",
    "your",
    "about",
    "into",
    "article",
    "readverse",
    "model",
    "models",
    "test",
    "tests",
    "design",
    "system",
}

_ACRONYM_CANONICAL = {
    "rag": "RAG",
    "npu": "NPU",
    "ocr": "OCR",
    "tts": "TTS",
    "pdf": "PDF",
    "asr": "ASR",
}

_DOMAIN_HINTS = (
    "移动端",
    "长文阅读",
    "实时检索",
    "向量检索",
    "端云协同",
    "离线容灾",
    "隐私保护",
    "本地知识库",
    "异构计算",
    "模型量化",
    "内存压缩",
    "断点续读",
    "上下文连续性",
    "视口判定",
    "认知负荷",
    "引用可信度",
    "多文档联想",
    "重排策略",
    "误提示",
    "可执行提示",
    "体验指标",
    "算力约束",
)

_PHRASE_ALIASES: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"a\s*/\s*b\s*测试", re.I), "A/B测试"),
    (re.compile(r"\bab\b", re.I), "A/B测试"),
    (re.compile(r"端侧(?:大)?模型|大模型部署", re.I), "端侧大模型"),
    (re.compile(r"端云协同|云端协同", re.I), "端云协同"),
    (re.compile(r"异构计算调度", re.I), "异构计算"),
    (re.compile(r"本地知识库隔离", re.I), "本地知识库"),
    (re.compile(r"阅读体验指标", re.I), "体验指标"),
)

_EVIDENCE_MAX_ITEMS = 3
_EVIDENCE_MAX_DOCS = 20
_EVIDENCE_MAX_CONTENT_CHARS = 20_000
_EVIDENCE_SNIPPET_CHARS = 120


def _strip_markdown_for_anchor(text: str) -> str:
    normalized = (text or "").replace("\r\n", "\n")
    normalized = re.sub(r"```[\s\S]*?```", lambda match: match.group(0).replace("```", ""), normalized)
    normalized = re.sub(r"^>\s?", "", normalized, flags=re.MULTILINE)
    normalized = re.sub(r"^#{1,6}\s+", "", normalized, flags=re.MULTILINE)
    normalized = re.sub(r"^\s*[-*+]\s+", "", normalized, flags=re.MULTILINE)
    normalized = re.sub(r"^\s*\d+\.\s+", "", normalized, flags=re.MULTILINE)
    normalized = re.sub(r"\[(.*?)\]\((.*?)\)", r"\1", normalized)
    normalized = re.sub(r"[*_~`>#|]", "", normalized)
    return re.sub(r"\s+", " ", normalized).strip()


def _normalize_anchor_text(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip().lower()


def _normalize_for_reader_title_match(text: str) -> str:
    return re.sub(r"[，。！？；：、“”‘’（）《》【】,.!?;:()\[\]\-]", "", text or "").replace(" ", "")


def _base36(value: int) -> str:
    digits = "0123456789abcdefghijklmnopqrstuvwxyz"
    value = max(0, value)
    if value == 0:
        return "0".rjust(7, "0")
    encoded = ""
    while value:
        value, remainder = divmod(value, 36)
        encoded = digits[remainder] + encoded
    return encoded.rjust(7, "0")


def _stable_paragraph_hash(text: str) -> str:
    hash_value = 0x811C9DC5
    for byte in text.encode("utf-8"):
        hash_value ^= byte
        hash_value = (hash_value * 0x01000193) & 0xFFFFFFFF
    return _base36(hash_value)


def _build_stable_paragraph_ids(paragraphs: list[str]) -> list[str]:
    occurrences: dict[str, int] = {}
    ids: list[str] = []
    for paragraph in paragraphs:
        normalized = _normalize_anchor_text(_strip_markdown_for_anchor(paragraph)) or "empty"
        occurrence_index = occurrences.get(normalized, 0)
        occurrences[normalized] = occurrence_index + 1
        suffix = f"-{occurrence_index + 1}" if occurrence_index > 0 else ""
        ids.append(f"rvp-{_stable_paragraph_hash(normalized)}{suffix}")
    return ids


def _split_reader_like_paragraphs(raw_content: str, title: str) -> list[dict[str, str | int]]:
    normalized = str(raw_content or "").replace("\r\n", "\n").strip()
    source_segments = [item.strip() for item in re.split(r"\n{2,}", normalized) if item.strip()]
    if not source_segments:
        return []

    title_match = _normalize_for_reader_title_match(title)
    if source_segments and source_segments[0].lstrip().startswith("#"):
        first_plain = _strip_markdown_for_anchor(source_segments[0])
        if _normalize_for_reader_title_match(first_plain) == title_match:
            source_segments = source_segments[1:]

    plain_texts = [_strip_markdown_for_anchor(segment) or segment for segment in source_segments]
    paragraph_ids = _build_stable_paragraph_ids(plain_texts)
    return [
        {
            "paragraph_id": paragraph_ids[index],
            "paragraph_index": index,
            "text": plain_texts[index],
        }
        for index in range(len(plain_texts))
    ]


def _normalize_term(term: str) -> str:
    raw = term.strip()
    if not raw:
        return ""

    normalized = raw.replace("／", "/").replace("Ａ", "A").replace("Ｂ", "B")
    normalized = re.sub(r"\s+", "", normalized)
    if not normalized:
        return ""

    if re.fullmatch(r"[A-Za-z/]+", normalized):
        lowered = normalized.lower()
        canonical = _ACRONYM_CANONICAL.get(lowered, lowered)
        if canonical in _EN_STOPWORDS or lowered in _EN_STOPWORDS:
            return ""
        if canonical in _ACRONYM_CANONICAL.values():
            return canonical
        if len(canonical) < 4 or len(canonical) > 18:
            return ""
        return canonical

    if re.search(r"[\u4e00-\u9fff]", normalized):
        for pattern, canonical in _PHRASE_ALIASES:
            if pattern.search(normalized):
                return canonical
        normalized = normalized.strip("，。；：、（）《》【】“”‘’ ")
        if normalized in _CN_STOPWORDS:
            return ""
        if len(normalized) < 2 or len(normalized) > 14:
            return ""
        return normalized

    return ""


def _extract_terms(text: str, *, prefer_title: bool = False) -> list[str]:
    normalized = re.sub(r"\s+", " ", str(text or "")).strip()
    if not normalized:
        return []

    terms: list[str] = []

    for hint in _DOMAIN_HINTS:
        if hint in normalized:
            terms.append(hint)

    for pattern, canonical in _PHRASE_ALIASES:
        if pattern.search(normalized):
            terms.append(canonical)

    for token in re.findall(r"[A-Za-z]+(?:/[A-Za-z]+)?", normalized):
        canonical = _normalize_term(token)
        if canonical:
            terms.append(canonical)

    for chunk in re.findall(r"[\u4e00-\u9fff]{2,20}", normalized):
        pieces = re.split(r"[的在与及和并对将为了中下从等]", chunk)
        for piece in pieces:
            canonical = _normalize_term(piece)
            if canonical:
                terms.append(canonical)

    if prefer_title:
        for segment in re.split(r"[：:、，,（）()\s]+", normalized):
            canonical = _normalize_term(segment)
            if canonical:
                terms.append(canonical)

    return terms


def _normalize_search_text(text: str) -> str:
    return (
        str(text or "")
        .replace("“", "")
        .replace("”", "")
        .replace('"', "")
        .replace("'", "")
        .replace("`", "")
        .replace(" ", "")
        .replace("\t", "")
        .replace("\n", "")
        .lower()
    )


def _build_search_variants(label: str) -> list[str]:
    base = re.sub(r"\s+", " ", str(label or "")).strip()
    compact = re.sub(r"\s+", "", base)
    raw_variants = [
        base,
        compact,
        compact.lower(),
        compact.replace("/", ""),
        compact.lower().replace("/", ""),
    ]
    if base == "A/B测试":
        raw_variants.extend(["AB测试", "ab测试"])
    deduped: dict[str, str] = {}
    for item in raw_variants:
        norm = _normalize_search_text(item)
        if norm and norm not in deduped:
            deduped[norm] = item
    return list(deduped.values())


def _find_variant_match_spans(text: str, variants: list[str]) -> list[tuple[int, int]]:
    compacted = re.sub(r"\s+", " ", str(text or "")).strip()
    if not compacted:
        return []
    compacted_lower = compacted.lower()
    seen_variants = {
        norm for variant in variants if (norm := _normalize_search_text(variant))
    }
    spans: list[tuple[int, int]] = []
    for variant in sorted(seen_variants, key=len, reverse=True):
        if variant.isascii() and variant.replace("-", "").isalnum():
            pattern = re.compile(rf"(?<![a-z0-9]){re.escape(variant)}(?![a-z0-9])")
            spans.extend((m.start(), m.end()) for m in pattern.finditer(compacted_lower))
        else:
            # Map space-insensitive CJK matching back to compacted text via optional whitespace between chars.
            pattern_str = r"\s*".join(re.escape(ch) for ch in variant)
            if not pattern_str:
                continue
            pattern = re.compile(pattern_str, re.IGNORECASE)
            spans.extend((m.start(), m.end()) for m in pattern.finditer(compacted))
    spans.sort()
    # Deduplicate overlapping spans so one occurrence is never double-counted.
    merged: list[tuple[int, int]] = []
    for start, end in spans:
        if merged and start < merged[-1][1]:
            if end > merged[-1][1]:
                merged[-1] = (merged[-1][0], end)
            continue
        merged.append((start, end))
    return merged


def _count_variant_hits(text: str, variants: list[str]) -> int:
    return len(_find_variant_match_spans(text, variants))


def _compact_snippet(
    text: str,
    limit: int = _EVIDENCE_SNIPPET_CHARS,
    match_span: tuple[int, int] | None = None,
) -> str:
    compacted = re.sub(r"\s+", " ", str(text or "")).strip()
    if len(compacted) <= limit:
        return compacted
    if match_span is None:
        return f"{compacted[:limit]}..."
    match_start, match_end = match_span
    if match_end <= limit:
        return f"{compacted[:limit]}..."
    half = max(0, (limit - (match_end - match_start)) // 2)
    window_start = max(0, match_start - half)
    window_end = min(len(compacted), window_start + limit)
    if window_end == len(compacted):
        window_start = max(0, window_end - limit)
    prefix = "..." if window_start > 0 else ""
    suffix = "..." if window_end < len(compacted) else ""
    return f"{prefix}{compacted[window_start:window_end]}{suffix}"


def _pick_evidence_paragraph(paragraphs: list[dict[str, str | int]], variants: list[str]) -> dict[str, str | int] | None:
    if not paragraphs:
        return None

    best: dict[str, str | int] | None = None
    best_score = 0
    for candidate in paragraphs:
        text = str(candidate.get("text") or "")
        score = _count_variant_hits(text, variants)
        if score <= 0:
            continue
        if (
            score > best_score
            or (
                score == best_score
                and (best is None or len(text) < len(str(best.get("text") or "")))
            )
        ):
            best = candidate
            best_score = score
    return best


def _build_evidence_items(label: str, docs: list[dict]) -> list[InsightTreeEvidenceItem]:
    variants = _build_search_variants(label)
    items: list[InsightTreeEvidenceItem] = []
    for doc in docs[:_EVIDENCE_MAX_DOCS]:
        doc_id = str(doc.get("id") or "").strip()
        if not doc_id:
            continue
        title = re.sub(r"\s+", " ", str(doc.get("title") or "未命名文档")).strip() or "未命名文档"
        raw_content = str(doc.get("raw_content") or "")[:_EVIDENCE_MAX_CONTENT_CHARS]
        title_hits = _count_variant_hits(title, variants)
        body_hits = _count_variant_hits(raw_content, variants)
        if title_hits == 0 and body_hits == 0:
            continue
        paragraphs = _split_reader_like_paragraphs(raw_content, title)
        evidence_paragraph = _pick_evidence_paragraph(paragraphs, variants)
        if evidence_paragraph is None:
            # Title matched even though no body paragraph matched; pick the opening paragraph cleanly.
            evidence_paragraph = paragraphs[0] if paragraphs else None
        paragraph_text = str(evidence_paragraph.get("text") or "") if evidence_paragraph else raw_content
        paragraph_index = evidence_paragraph.get("paragraph_index") if evidence_paragraph else None
        paragraph_id = evidence_paragraph.get("paragraph_id") if evidence_paragraph else None
        compacted_para = re.sub(r"\s+", " ", paragraph_text).strip()
        match_spans = _find_variant_match_spans(compacted_para, variants)
        items.append(
            InsightTreeEvidenceItem(
                doc_id=doc_id,
                title=title,
                snippet=_compact_snippet(compacted_para, match_span=match_spans[0] if match_spans else None) or "暂无摘要",
                relevance="标题命中" if title_hits > 0 else "正文命中",
                score=title_hits * 4 + min(4, body_hits) * 1.5,
                paragraph_id=str(paragraph_id) if paragraph_id else None,
                paragraph_index=int(paragraph_index) if isinstance(paragraph_index, int) else None,
            )
        )
    items.sort(key=lambda item: (-item.score, item.title, item.doc_id))
    return items[:_EVIDENCE_MAX_ITEMS]


def _normalize_doc_ids(doc_ids: list[str]) -> list[str]:
    unique: list[str] = []
    seen: set[str] = set()
    for value in doc_ids[:_EVIDENCE_MAX_DOCS]:
        candidate = str(value or "").strip()
        if not candidate or candidate in seen:
            continue
        try:
            UUID(candidate)
        except ValueError:
            continue
        seen.add(candidate)
        unique.append(candidate)
    return unique


def _doc_node_id(doc_id: str) -> str:
    return f"d-{doc_id}"


@router.post("/evidence", response_model=InsightTreeEvidenceResponse)
@_offload_sync_route
def build_insight_tree_evidence(
    payload: InsightTreeEvidenceRequest,
    device_uuid: str = Depends(get_device_uuid),
) -> InsightTreeEvidenceResponse:
    """Build server-grounded evidence for an Insight Tree node.

    The frontend may hold preview-only documents. This endpoint resolves evidence
    from full document rows scoped to the current device, so doc_ids from another
    device simply produce no evidence instead of leaking content.
    """
    try:
        doc_ids = _normalize_doc_ids(payload.doc_ids)
        if not doc_ids:
            return InsightTreeEvidenceResponse(label=payload.label, evidence=[])

        client = scoped_client(get_supabase_client(), device_uuid)
        result = (
            client.table("documents")
            .select("id, title, raw_content")
            .eq("device_uuid", device_uuid)
            .in_("id", doc_ids)
            .limit(_EVIDENCE_MAX_DOCS)
            .execute()
        )
        return InsightTreeEvidenceResponse(
            label=payload.label,
            evidence=_build_evidence_items(payload.label, result.data or []),
        )
    except Exception as exc:
        raise internal_error(exc, label="Build insight tree evidence failed") from exc


def _term_global_score(
    *,
    coverage: int,
    title_hits: int,
    body_hits: int,
    occurrences: int,
) -> float:
    return (
        coverage * 4.0
        + title_hits * 2.6
        + body_hits * 1.2
        + min(occurrences, coverage * 4) * 0.35
    )


def _is_redundant_term(
    candidate: str,
    selected_terms: list[str],
    term_docs: dict[str, set[str]],
) -> bool:
    candidate_docs = term_docs.get(candidate, set())
    if not candidate_docs:
        return True

    for existing in selected_terms:
        existing_docs = term_docs.get(existing, set())
        if not existing_docs:
            continue
        overlap = len(candidate_docs & existing_docs) / max(
            1,
            min(len(candidate_docs), len(existing_docs)),
        )
        if overlap < 0.8:
            continue
        if candidate in existing or existing in candidate:
            return True
    return False


def _normalize_weight(value: float, *, minimum: float, maximum: float, low: float, high: float) -> float:
    if maximum <= minimum:
        return round((low + high) / 2, 3)
    ratio = (value - minimum) / (maximum - minimum)
    ratio = max(0.0, min(1.0, ratio))
    return round(low + ratio * (high - low), 3)


@router.post("/generate", response_model=InsightTreeGenerateResponse)
@_offload_sync_route
def generate_insight_tree(
    payload: InsightTreeGenerateRequest,
    device_uuid: str = Depends(get_device_uuid),
) -> InsightTreeGenerateResponse:
    """Generate a more stable, denoised semantic graph from recent documents."""
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        docs_result = (
            client.table("documents")
            .select("id, title, raw_content, parse_status")
            .eq("device_uuid", device_uuid)
            .order("created_at", desc=True)
            .limit(30)
            .execute()
        )
        docs = [row for row in (docs_result.data or []) if row.get("parse_status") != "deleting"]
        if len(docs) < 2:
            return InsightTreeGenerateResponse(nodes=[], edges=[])

        term_docs: dict[str, set[str]] = defaultdict(set)
        term_title_hits: dict[str, int] = defaultdict(int)
        term_body_hits: dict[str, int] = defaultdict(int)
        term_occurrences: dict[str, int] = defaultdict(int)
        doc_term_scores: dict[str, dict[str, float]] = defaultdict(dict)
        doc_titles: dict[str, str] = {}

        for item in docs:
            doc_id = str(item.get("id", ""))
            title = str(item.get("title", "")).strip()
            raw_content = str(item.get("raw_content", "")).strip()[:1800]
            if not doc_id:
                continue
            doc_titles[doc_id] = title

            title_terms = _extract_terms(title, prefer_title=True)
            body_terms = _extract_terms(raw_content)
            title_counter: dict[str, int] = defaultdict(int)
            body_counter: dict[str, int] = defaultdict(int)

            for term in title_terms:
                title_counter[term] += 1
            for term in body_terms:
                body_counter[term] += 1

            for term, count in title_counter.items():
                term_docs[term].add(doc_id)
                term_title_hits[term] += 1
                term_occurrences[term] += count
                doc_term_scores[doc_id][term] = doc_term_scores[doc_id].get(term, 0.0) + 3.0 + min(count - 1, 2) * 0.4

            for term, count in body_counter.items():
                term_docs[term].add(doc_id)
                term_body_hits[term] += 1
                term_occurrences[term] += count
                doc_term_scores[doc_id][term] = doc_term_scores[doc_id].get(term, 0.0) + 1.0 + min(count - 1, 3) * 0.25

        scored_terms: list[tuple[str, float, int, int]] = []
        for term, doc_ids in term_docs.items():
            coverage = len(doc_ids)
            title_hits = term_title_hits.get(term, 0)
            if coverage < 2 or title_hits < 1:
                continue
            score = _term_global_score(
                coverage=coverage,
                title_hits=title_hits,
                body_hits=term_body_hits.get(term, 0),
                occurrences=term_occurrences.get(term, 0),
            )
            scored_terms.append(
                (
                    term,
                    score,
                    coverage,
                    title_hits,
                )
            )

        scored_terms.sort(key=lambda item: (-item[1], -item[2], -item[3], -len(item[0]), item[0]))
        if not scored_terms:
            return InsightTreeGenerateResponse(nodes=[], edges=[])

        max_nodes = max(5, payload.max_nodes)
        max_keyword_nodes = min(8, max(3, max_nodes - 5))
        selected_terms: list[str] = []
        global_scores: dict[str, float] = {}

        for term, score, _coverage, _title_hits in scored_terms:
            if _is_redundant_term(term, selected_terms, term_docs):
                continue
            selected_terms.append(term)
            global_scores[term] = score
            if len(selected_terms) >= max_keyword_nodes:
                break

        if not selected_terms:
            return InsightTreeGenerateResponse(nodes=[], edges=[])

        max_doc_nodes = max(0, max_nodes - 1 - len(selected_terms))
        doc_priority: list[tuple[str, int, float, str]] = []
        for doc_id, title in doc_titles.items():
            matched_terms = [term for term in selected_terms if term in doc_term_scores.get(doc_id, {})]
            if not matched_terms:
                continue
            doc_score = sum(doc_term_scores[doc_id][term] for term in matched_terms)
            doc_priority.append((doc_id, len(matched_terms), doc_score, title))

        doc_priority.sort(key=lambda item: (-item[1], -item[2], item[3], item[0]))
        selected_doc_ids = [doc_id for doc_id, *_rest in doc_priority[:max_doc_nodes]]
        selected_doc_set = set(selected_doc_ids)

        nodes: list[InsightTreeNode] = [
            InsightTreeNode(id="root", label="阅读认知网络", doc_ids=[]),
        ]
        edges: list[InsightTreeEdge] = []

        root_weights_raw = [global_scores[term] for term in selected_terms]
        root_min = min(root_weights_raw)
        root_max = max(root_weights_raw)

        for idx, term in enumerate(selected_terms):
            term_node_id = f"k{idx + 1}"
            linked_doc_ids = sorted(term_docs.get(term, set()))
            nodes.append(
                InsightTreeNode(
                    id=term_node_id,
                    label=term,
                    doc_ids=linked_doc_ids,
                )
            )
            edges.append(
                InsightTreeEdge(
                    source="root",
                    target=term_node_id,
                    weight=_normalize_weight(
                        global_scores[term],
                        minimum=root_min,
                        maximum=root_max,
                        low=0.62,
                        high=1.0,
                    ),
                )
            )

        doc_edge_raw_scores = [
            doc_term_scores[doc_id][term]
            for term in selected_terms
            for doc_id in selected_doc_ids
            if term in doc_term_scores.get(doc_id, {})
        ]
        doc_edge_min = min(doc_edge_raw_scores) if doc_edge_raw_scores else 0.0
        doc_edge_max = max(doc_edge_raw_scores) if doc_edge_raw_scores else 1.0

        for doc_id in selected_doc_ids:
            nodes.append(
                InsightTreeNode(
                    id=_doc_node_id(doc_id),
                    label=f"文档 {doc_id[:8]}",
                    doc_ids=[doc_id],
                )
            )

        for idx, term in enumerate(selected_terms):
            term_node_id = f"k{idx + 1}"
            for doc_id in sorted(term_docs.get(term, set())):
                if doc_id not in selected_doc_set:
                    continue
                raw_weight = doc_term_scores.get(doc_id, {}).get(term, 0.0)
                edges.append(
                    InsightTreeEdge(
                        source=term_node_id,
                        target=_doc_node_id(doc_id),
                        weight=_normalize_weight(
                            raw_weight,
                            minimum=doc_edge_min,
                            maximum=doc_edge_max,
                            low=0.45,
                            high=0.92,
                        ),
                    )
                )

        return InsightTreeGenerateResponse(nodes=nodes, edges=edges)
    except Exception as exc:
        raise internal_error(exc, label="Generate insight tree failed") from exc
