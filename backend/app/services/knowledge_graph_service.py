"""Persisted Phase C-2 Knowledge Graph engine (deterministic + memory_links + optional BYOK LLM)."""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timezone
import hashlib
import json
import logging
import re
from typing import Any, Callable
from uuid import NAMESPACE_URL, UUID, uuid5

from fastapi import HTTPException

from app.core.byok import ByokLlmConfig
from app.schemas.evidence import EvidenceRef
from app.schemas.knowledge_graph import (
    CONFLICT_RELATION_TYPES,
    KnowledgeEdgeItem,
    KnowledgeEgoGraphResponse,
    KnowledgeGraphEnhanceResponse,
    KnowledgeGraphOverviewResponse,
    KnowledgeGraphStats,
    KnowledgeGraphSyncResponse,
    KnowledgeNodeEvidenceResponse,
    KnowledgeNodeItem,
    KnowledgeNodeType,
    KnowledgeRelationType,
    KnowledgeSourceOrigin,
)
from app.services.byok_llm_client import ByokUpstreamError, complete_text
from app.services.document_media_helpers import is_optional_missing_table_error
from app.services.paragraph_anchors import ReaderParagraph, extract_reader_paragraphs
from app.services.prompt_safety import (
    UNTRUSTED_DATA_BOUNDARY_RULE_ZH,
    normalize_untrusted_text,
    wrap_untrusted_json_payload,
)

logger = logging.getLogger(__name__)

_MAX_SYNC_DOCS = 30
_MAX_SCAN_CHARS = 24_000
_MAX_CONCEPT_NODES_PER_SYNC = 48
_SNIPPET_MAX_CHARS = 240
_VALID_NODE_TYPES = {"concept", "method", "claim", "question", "document"}
_VALID_RELATION_TYPES = {
    "describes",
    "depends_on",
    "supports",
    "refutes",
    "contrasts",
    "evolves",
    "cites",
    "answers",
    "related",
    "synonym",
    "application",
    "contradiction",
    "prerequisite",
}
_LLM_ALLOWED_NODE_TYPES = {"concept", "method", "claim", "question"}
_LLM_ALLOWED_RELATION_TYPES = {
    "supports",
    "refutes",
    "contrasts",
    "depends_on",
    "evolves",
    "answers",
    "cites",
}
_VALID_MEMORY_RELATIONS = {"related", "synonym", "application", "contradiction", "prerequisite"}

_CN_STOPWORDS = {
    "我们", "你们", "他们", "这个", "那个", "一种", "以及", "进行", "相关", "通过",
    "可能", "已经", "如何", "什么", "因为", "如果", "没有", "可以", "需要", "作为",
    "对于", "这样", "就是", "内容", "文章", "阅读", "观点", "系统", "方案", "能力",
    "问题", "实践", "设计", "方法", "策略", "结果", "提示", "治理", "模板", "体系",
    "指标", "增强", "判定", "排序", "主题", "术语", "未来", "片段", "而是", "其中",
    "附近", "本文", "研究", "实验", "数据", "使用", "实现", "分析", "支持", "提供",
    "主要", "基于", "包括", "不同", "同时", "并且", "或者", "但是", "然而", "所以",
}
_EN_STOPWORDS = {
    "the", "and", "that", "with", "from", "this", "have", "will", "your", "about",
    "into", "article", "readverse", "model", "models", "test", "tests", "design",
    "system", "using", "based", "when", "then", "also", "more", "than", "such",
    "which", "their", "there", "these", "those", "some", "many", "only", "both",
    "each", "other", "first", "second", "third", "over", "under", "after", "before",
}
_ACRONYM_CANONICAL = {
    "rag": "RAG",
    "npu": "NPU",
    "ocr": "OCR",
    "tts": "TTS",
    "pdf": "PDF",
    "asr": "ASR",
    "llm": "LLM",
    "api": "API",
    "sql": "SQL",
    "cls": "CLS",
    "bm25": "BM25",
    "hnsw": "HNSW",
    "lora": "LoRA",
    "rrf": "RRF",
}
_DOMAIN_HINTS = (
    "移动端", "长文阅读", "实时检索", "向量检索", "混合检索", "端云协同", "离线容灾",
    "隐私保护", "本地知识库", "异构计算", "模型量化", "内存压缩", "断点续读",
    "上下文连续性", "视口判定", "认知负荷", "引用可信度", "多文档联想", "重排策略",
    "知识图谱", "增量同步", "语义增强", "向量数据库", "分段缓存", "段落锚点",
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
_METHOD_PATTERN = re.compile(
    r"(算法|框架|模型|架构|协议|机制|方法|策略|管线|引擎|量化|检索|重排|缓存|锚点|索引|"
    r"pipeline|method|algorithm|framework|retrieval|rerank|quantization|architecture|bm25|rrf|hnsw|lora|rag)",
    re.IGNORECASE,
)
_QUESTION_PATTERN = re.compile(r"([?？]|为什么|如何|是否|怎样|为何|\bwhy\b|\bhow\b|\bwhat\b)", re.IGNORECASE)
_CONTRAST_CUE_RE = re.compile(
    r"(相比|对比|优于|劣于|不同于|然而|但是|相反|冲突|局限|矛盾|\bversus\b|\bvs\.?\b|\binstead\b|\bhowever\b|\bcontrast\b|\bunlike\b)",
    re.IGNORECASE,
)
_DEPENDS_CUE_RE = re.compile(
    r"(依赖|基于|前提|支撑|前置|依托|构建于|\brequires?\b|\bdepends?\s+on\b|\bbuilt\s+on\b|\bprerequisite\b)",
    re.IGNORECASE,
)
_MEMORY_SYNTH_DOC_ID = "00000000-0000-0000-0000-000000000000"


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _normalize_key(text: str) -> str:
    compact = re.sub(r"\s+", "", str(text or "")).strip().lower()
    compact = compact.strip("，。；：、（）《》【】“”‘’\"'`")
    return compact


def _canonical_term_key(label: str, node_type: str = "concept") -> str:
    norm = _normalize_key(label)
    if node_type == "claim":
        digest = hashlib.sha256(norm.encode("utf-8")).hexdigest()[:16]
        return f"claim:{digest}"
    if node_type == "question":
        digest = hashlib.sha256(norm.encode("utf-8")).hexdigest()[:16]
        return f"question:{digest}"
    return f"term:{norm[:80]}"


def _normalize_term(term: str) -> str:
    raw = str(term or "").strip()
    if not raw:
        return ""
    normalized = raw.replace("／", "/").replace("Ａ", "A").replace("Ｂ", "B")
    normalized = re.sub(r"\s+", "", normalized)
    if not normalized:
        return ""
    if re.fullmatch(r"[A-Za-z0-9/]+", normalized):
        lowered = normalized.lower()
        canonical = _ACRONYM_CANONICAL.get(lowered, lowered)
        if lowered in _EN_STOPWORDS or canonical in _EN_STOPWORDS:
            return ""
        if canonical in _ACRONYM_CANONICAL.values():
            return canonical
        if len(canonical) < 4 or len(canonical) > 22 or canonical.isdigit():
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
    for token in re.findall(r"[A-Za-z][A-Za-z0-9]*(?:/[A-Za-z0-9]+)?", normalized):
        canonical = _normalize_term(token)
        if canonical:
            terms.append(canonical)
    for chunk in re.findall(r"[\u4e00-\u9fff]{2,20}", normalized):
        for piece in re.split(r"[的在与及和并对将为了中下从等]", chunk):
            canonical = _normalize_term(piece)
            if canonical:
                terms.append(canonical)
    if prefer_title:
        for segment in re.split(r"[：:、，,（）()\s]+", normalized):
            canonical = _normalize_term(segment)
            if canonical:
                terms.append(canonical)
    return terms


def _classify_term_type(label: str, *, from_question_heading: bool = False) -> KnowledgeNodeType:
    if from_question_heading or _QUESTION_PATTERN.search(label):
        return "question"
    if _METHOD_PATTERN.search(label):
        return "method"
    return "concept"


def _compact_snippet(text: str, limit: int = _SNIPPET_MAX_CHARS) -> str:
    return " ".join(str(text or "").split())[:limit]


def _evidence_fingerprint(
    *,
    node_id: str | None,
    edge_id: str | None,
    doc_id: str | None,
    source_kind: str,
    paragraph_id: str | None,
    snippet: str,
) -> str:
    payload = json.dumps(
        {
            "n": node_id or "",
            "e": edge_id or "",
            "d": doc_id or "",
            "k": source_kind,
            "p": paragraph_id or "",
            "s": snippet[:160],
        },
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:40]


def _det_id(namespace: str, key: str) -> str:
    return str(uuid5(NAMESPACE_URL, f"pagesail:kg:{namespace}:{key}"))


def _safe_relation_type(value: Any, default: KnowledgeRelationType = "related") -> KnowledgeRelationType:
    text = str(value or "").strip().lower()
    if text in _VALID_RELATION_TYPES:
        return text  # type: ignore[return-value]
    return default


def _safe_node_type(value: Any, default: KnowledgeNodeType = "concept") -> KnowledgeNodeType:
    text = str(value or "").strip().lower()
    if text in _VALID_NODE_TYPES:
        return text  # type: ignore[return-value]
    return default


def _safe_source_origin(value: Any, default: KnowledgeSourceOrigin = "deterministic") -> KnowledgeSourceOrigin:
    text = str(value or "").strip().lower()
    if text in {"deterministic", "memory", "llm_byok", "user"}:
        return text  # type: ignore[return-value]
    return default


def _safe_float(value: Any, default: float = 0.5) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return default
    return max(0.0, min(1.0, parsed))


def _row_to_evidence_ref(row: dict[str, Any]) -> EvidenceRef:
    raw_doc_id = str(row.get("doc_id") or "").strip() or _MEMORY_SYNTH_DOC_ID
    raw_kind = str(row.get("source_kind") or "document")
    kind = raw_kind if raw_kind in {"document", "memory", "translation", "handwritten_card"} else "document"
    para_idx = row.get("paragraph_index")
    return EvidenceRef(
        doc_id=raw_doc_id,
        doc_title=str(row.get("doc_title") or "")[:240],
        paragraph_id=str(row["paragraph_id"]).strip()[:64] if row.get("paragraph_id") else None,
        paragraph_index=int(para_idx) if isinstance(para_idx, int) and para_idx >= 0 else None,
        snippet=_compact_snippet(str(row.get("snippet") or ""), 320),
        source_kind=kind,  # type: ignore[arg-type]
        confidence=_safe_float(row.get("confidence"), 1.0),
    )


def _upsert_node(
    client,
    device_uuid: str,
    *,
    canonical_key: str,
    label: str,
    node_type: KnowledgeNodeType,
    summary: str = "",
    source_origin: KnowledgeSourceOrigin = "deterministic",
    confidence: float = 1.0,
    doc_count: int = 0,
    mention_count: int = 0,
    metadata: dict[str, Any] | None = None,
    cache: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    if cache is not None and canonical_key in cache:
        existing = cache[canonical_key]
    else:
        rows = (
            client.table("knowledge_nodes")
            .select("*")
            .eq("device_uuid", device_uuid)
            .eq("canonical_key", canonical_key)
            .limit(1)
            .execute()
            .data
            or []
        )
        existing = rows[0] if rows else None

    now_iso = _utc_now_iso()
    if existing:
        # Preserve higher-priority origins (user > memory > llm_byok > deterministic).
        rank = {"deterministic": 0, "llm_byok": 1, "memory": 2, "user": 3}
        cur_origin = _safe_source_origin(existing.get("source_origin"))
        next_origin = source_origin if rank.get(source_origin, 0) >= rank.get(cur_origin, 0) else cur_origin
        next_type = _safe_node_type(existing.get("node_type"))
        if next_type == "concept" and node_type != "concept":
            next_type = node_type
        merged_meta = dict(existing.get("metadata") or {})
        if metadata:
            merged_meta.update(metadata)
        updates = {
            "label": existing.get("label") or label[:160],
            "node_type": next_type,
            "summary": summary[:400] if summary and (not existing.get("summary") or source_origin != "deterministic") else (existing.get("summary") or ""),
            "source_origin": next_origin,
            "confidence": max(_safe_float(existing.get("confidence"), 1.0), _safe_float(confidence, 1.0)),
            "doc_count": max(int(existing.get("doc_count") or 0), doc_count),
            "mention_count": max(int(existing.get("mention_count") or 0), mention_count),
            "metadata": merged_meta,
            "updated_at": now_iso,
        }
        updated_rows = (
            client.table("knowledge_nodes")
            .update(updates)
            .eq("id", str(existing["id"]))
            .eq("device_uuid", device_uuid)
            .execute()
            .data
            or []
        )
        row = updated_rows[0] if updated_rows else {**existing, **updates}
    else:
        payload = {
            "device_uuid": device_uuid,
            "canonical_key": canonical_key,
            "label": label[:160],
            "node_type": node_type,
            "summary": summary[:400],
            "source_origin": source_origin,
            "confidence": _safe_float(confidence, 1.0),
            "doc_count": max(0, doc_count),
            "mention_count": max(0, mention_count),
            "metadata": metadata or {},
            "created_at": now_iso,
            "updated_at": now_iso,
        }
        inserted = client.table("knowledge_nodes").insert(payload).execute().data or []
        row = inserted[0] if inserted else {**payload, "id": _det_id(device_uuid, canonical_key)}
    if cache is not None:
        cache[canonical_key] = row
    return row


def _upsert_alias(
    client,
    device_uuid: str,
    *,
    node_id: str,
    alias: str,
    source_origin: KnowledgeSourceOrigin = "deterministic",
) -> None:
    cleaned = str(alias or "").strip()[:120]
    norm = _normalize_key(cleaned)
    if not cleaned or not norm:
        return
    existing = (
        client.table("knowledge_aliases")
        .select("id")
        .eq("device_uuid", device_uuid)
        .eq("node_id", node_id)
        .eq("normalized_alias", norm)
        .limit(1)
        .execute()
        .data
        or []
    )
    if existing:
        return
    client.table("knowledge_aliases").insert(
        {
            "device_uuid": device_uuid,
            "node_id": node_id,
            "alias": cleaned,
            "normalized_alias": norm,
            "source_origin": source_origin,
            "created_at": _utc_now_iso(),
        }
    ).execute()


def _upsert_mention(
    client,
    device_uuid: str,
    *,
    node_id: str,
    doc_id: str,
    paragraph_id: str,
    paragraph_index: int | None,
    snippet: str,
    relevance: str,
    score: float,
    source_origin: KnowledgeSourceOrigin = "deterministic",
) -> None:
    para_key = str(paragraph_id or "")[:64]
    existing = (
        client.table("knowledge_mentions")
        .select("id")
        .eq("device_uuid", device_uuid)
        .eq("node_id", node_id)
        .eq("doc_id", doc_id)
        .eq("paragraph_id", para_key)
        .limit(1)
        .execute()
        .data
        or []
    )
    now_iso = _utc_now_iso()
    fields = {
        "paragraph_index": paragraph_index,
        "snippet": _compact_snippet(snippet, 320),
        "relevance": relevance[:40],
        "score": max(0.0, float(score)),
        "source_origin": source_origin,
        "updated_at": now_iso,
    }
    if existing:
        client.table("knowledge_mentions").update(fields).eq("id", str(existing[0]["id"])).eq("device_uuid", device_uuid).execute()
    else:
        client.table("knowledge_mentions").insert(
            {
                "device_uuid": device_uuid,
                "node_id": node_id,
                "doc_id": doc_id,
                "paragraph_id": para_key,
                "created_at": now_iso,
                **fields,
            }
        ).execute()


def _upsert_edge(
    client,
    device_uuid: str,
    *,
    source_node_id: str,
    target_node_id: str,
    relation_type: KnowledgeRelationType,
    weight: float,
    confidence: float = 1.0,
    source_origin: KnowledgeSourceOrigin = "deterministic",
    rationale: str = "",
    metadata: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    if not source_node_id or not target_node_id or source_node_id == target_node_id:
        return None
    existing = (
        client.table("knowledge_edges")
        .select("*")
        .eq("device_uuid", device_uuid)
        .eq("source_node_id", source_node_id)
        .eq("target_node_id", target_node_id)
        .eq("relation_type", relation_type)
        .limit(1)
        .execute()
        .data
        or []
    )
    now_iso = _utc_now_iso()
    if existing:
        row = existing[0]
        merged_meta = dict(row.get("metadata") or {})
        if metadata:
            merged_meta.update(metadata)
        updates = {
            "weight": max(_safe_float(row.get("weight"), 0.5), _safe_float(weight, 0.5)),
            "confidence": max(_safe_float(row.get("confidence"), 1.0), _safe_float(confidence, 1.0)),
            "rationale": rationale[:320] if rationale and not row.get("rationale") else (row.get("rationale") or ""),
            "metadata": merged_meta,
            "updated_at": now_iso,
        }
        updated = (
            client.table("knowledge_edges")
            .update(updates)
            .eq("id", str(row["id"]))
            .eq("device_uuid", device_uuid)
            .execute()
            .data
            or []
        )
        return updated[0] if updated else {**row, **updates}

    payload = {
        "device_uuid": device_uuid,
        "source_node_id": source_node_id,
        "target_node_id": target_node_id,
        "relation_type": relation_type,
        "weight": _safe_float(weight, 0.5),
        "confidence": _safe_float(confidence, 1.0),
        "source_origin": source_origin,
        "rationale": rationale[:320],
        "metadata": metadata or {},
        "created_at": now_iso,
        "updated_at": now_iso,
    }
    inserted = client.table("knowledge_edges").insert(payload).execute().data or []
    return inserted[0] if inserted else {**payload, "id": _det_id(device_uuid, f"{source_node_id}:{target_node_id}:{relation_type}")}


def _upsert_evidence(
    client,
    device_uuid: str,
    *,
    node_id: str | None = None,
    edge_id: str | None = None,
    doc_id: str | None = None,
    source_kind: str = "document",
    doc_title: str = "",
    paragraph_id: str | None = None,
    paragraph_index: int | None = None,
    snippet: str = "",
    confidence: float = 1.0,
) -> None:
    if not node_id and not edge_id:
        return
    clean_snippet = _compact_snippet(snippet, 320)
    clean_doc_id = doc_id if doc_id and doc_id != _MEMORY_SYNTH_DOC_ID else None
    fp = _evidence_fingerprint(
        node_id=node_id,
        edge_id=edge_id,
        doc_id=clean_doc_id,
        source_kind=source_kind,
        paragraph_id=paragraph_id,
        snippet=clean_snippet,
    )
    existing = (
        client.table("knowledge_evidence")
        .select("id")
        .eq("device_uuid", device_uuid)
        .eq("evidence_fingerprint", fp)
        .limit(1)
        .execute()
        .data
        or []
    )
    if existing:
        return
    client.table("knowledge_evidence").insert(
        {
            "device_uuid": device_uuid,
            "node_id": node_id,
            "edge_id": edge_id,
            "doc_id": clean_doc_id,
            "source_kind": source_kind if source_kind in {"document", "memory", "translation", "handwritten_card"} else "document",
            "doc_title": str(doc_title or "")[:240],
            "paragraph_id": paragraph_id[:64] if paragraph_id else None,
            "paragraph_index": paragraph_index if isinstance(paragraph_index, int) and paragraph_index >= 0 else None,
            "snippet": clean_snippet,
            "confidence": _safe_float(confidence, 1.0),
            "evidence_fingerprint": fp,
            "created_at": _utc_now_iso(),
        }
    ).execute()


def _load_optional_rows(client, table: str, device_uuid: str, *, status: str | None = None, limit: int = 200) -> list[dict[str, Any]]:
    try:
        query = client.table(table).select("*").eq("device_uuid", device_uuid)
        if status:
            query = query.eq("status", status)
        return list(query.limit(limit).execute().data or [])
    except Exception as exc:
        if is_optional_missing_table_error(exc):
            return []
        logger.warning("Optional table read failed: table=%s", table, exc_info=True)
        return []


def _load_active_docs(client, device_uuid: str, doc_ids: list[str] | None = None) -> list[dict[str, Any]]:
    query = (
        client.table("documents")
        .select("id, title, raw_content, parse_status, created_at")
        .eq("device_uuid", device_uuid)
    )
    if doc_ids:
        query = query.in_("id", doc_ids[:_MAX_SYNC_DOCS])
    else:
        query = query.order("created_at", desc=True).limit(_MAX_SYNC_DOCS)
    rows = query.execute().data or []
    return [row for row in rows if row.get("parse_status") != "deleting" and row.get("id")]


def _select_diverse_mentions(
    candidates_by_doc: dict[str, list[dict[str, Any]]],
    *,
    max_total: int = 12,
) -> list[dict[str, Any]]:
    """Round-robin pick at least 1 top-scoring mention per doc before filling remaining slots."""
    ordered_docs: list[tuple[float, str, list[dict[str, Any]]]] = []
    for doc_id, items in candidates_by_doc.items():
        ranked = sorted(items, key=lambda m: (-float(m.get("score") or 0.0), int(m.get("paragraph_index") or 0)))
        if ranked:
            ordered_docs.append((float(ranked[0].get("score") or 0.0), doc_id, ranked))
    ordered_docs.sort(key=lambda entry: (-entry[0], entry[1]))
    picked: list[dict[str, Any]] = []
    depth = 0
    while len(picked) < max_total:
        added = False
        for _score, _doc_id, ranked in ordered_docs:
            if depth < len(ranked):
                picked.append(ranked[depth])
                added = True
                if len(picked) >= max_total:
                    break
        if not added:
            break
        depth += 1
    return picked


def _extract_graph_artifacts(
    docs: list[dict[str, Any]],
    memories: list[dict[str, Any]],
    memory_links: list[dict[str, Any]],
) -> dict[str, Any]:
    """Build deterministic nodes, aliases, mentions, edges, and evidence in memory."""
    term_docs: dict[str, set[str]] = defaultdict(set)
    term_title_hits: dict[str, int] = defaultdict(int)
    term_heading_hits: dict[str, int] = defaultdict(int)
    term_occurrences: dict[str, int] = defaultdict(int)
    term_labels: dict[str, str] = {}
    term_question_heading: dict[str, bool] = defaultdict(bool)
    term_mentions_by_doc: dict[str, dict[str, list[dict[str, Any]]]] = defaultdict(lambda: defaultdict(list))
    pair_stats: dict[tuple[str, str], dict[str, Any]] = {}
    doc_meta: dict[str, dict[str, str]] = {}

    for doc in docs:
        doc_id = str(doc["id"])
        title = " ".join(str(doc.get("title") or "未命名文档").split()) or "未命名文档"
        raw_content = str(doc.get("raw_content") or "")[:_MAX_SCAN_CHARS]
        doc_meta[doc_id] = {"title": title}

        title_terms = _extract_terms(title, prefer_title=True)
        for term in set(title_terms):
            key = _normalize_key(term)
            if not key:
                continue
            term_labels.setdefault(key, term)
            term_docs[key].add(doc_id)
            term_title_hits[key] += 1
            term_occurrences[key] += title_terms.count(term)
            if _QUESTION_PATTERN.search(title) and len(title_terms) <= 4:
                term_question_heading[key] = True

        paragraphs = extract_reader_paragraphs(raw_content, title, strip_matching_title=True)
        doc_seen_terms: set[str] = set()
        for para in paragraphs:
            is_heading = para.raw_markdown.lstrip().startswith("#")
            is_q_heading = is_heading and bool(_QUESTION_PATTERN.search(para.plain_text))
            para_terms = _extract_terms(para.plain_text, prefer_title=is_heading)
            para_keys: list[str] = []
            seen_in_para: set[str] = set()
            for term in para_terms:
                key = _normalize_key(term)
                if not key:
                    continue
                term_labels.setdefault(key, term)
                term_docs[key].add(doc_id)
                term_occurrences[key] += 1
                doc_seen_terms.add(key)
                if is_heading:
                    term_heading_hits[key] += 1
                if is_q_heading:
                    term_question_heading[key] = True
                if key not in seen_in_para:
                    seen_in_para.add(key)
                    para_keys.append(key)
                    bucket = term_mentions_by_doc[key][doc_id]
                    candidate_mention = {
                        "doc_id": doc_id,
                        "doc_title": title,
                        "paragraph_id": para.paragraph_id,
                        "paragraph_index": para.index,
                        "snippet": _compact_snippet(para.plain_text),
                        "relevance": "标题命中" if key in {_normalize_key(t) for t in title_terms} else "正文命中",
                        "score": 3.0 if is_heading else 1.5,
                    }
                    if len(bucket) < 3:
                        bucket.append(candidate_mention)
                    elif candidate_mention["score"] > min(float(m["score"]) for m in bucket):
                        weakest_idx = min(range(len(bucket)), key=lambda i: float(bucket[i]["score"]))
                        bucket[weakest_idx] = candidate_mention

            # Paragraph-level co-occurrence captures typed concept-to-concept edges.
            limited = para_keys[:8]
            has_contrast = bool(_CONTRAST_CUE_RE.search(para.plain_text))
            has_depends = bool(_DEPENDS_CUE_RE.search(para.plain_text))
            for i in range(len(limited)):
                for j in range(i + 1, len(limited)):
                    a, b = sorted((limited[i], limited[j]))
                    entry = pair_stats.setdefault(
                        (a, b),
                        {
                            "docs": set(),
                            "para_count": 0,
                            "contrast_count": 0,
                            "depends_count": 0,
                            "evidence": None,
                        },
                    )
                    entry["docs"].add(doc_id)
                    entry["para_count"] += 1
                    if has_contrast:
                        entry["contrast_count"] += 1
                    if has_depends:
                        entry["depends_count"] += 1
                    if entry["evidence"] is None:
                        entry["evidence"] = {
                            "doc_id": doc_id,
                            "doc_title": title,
                            "paragraph_id": para.paragraph_id,
                            "paragraph_index": para.index,
                            "snippet": _compact_snippet(para.plain_text),
                        }

        # Ensure title-matched terms without body paragraph hits still get an opening anchor.
        for term in set(title_terms):
            key = _normalize_key(term)
            if not key or key in doc_seen_terms or not paragraphs:
                continue
            first = paragraphs[0]
            term_mentions_by_doc[key][doc_id].append(
                {
                    "doc_id": doc_id,
                    "doc_title": title,
                    "paragraph_id": first.paragraph_id,
                    "paragraph_index": first.index,
                    "snippet": _compact_snippet(first.plain_text),
                    "relevance": "标题命中",
                    "score": 4.0,
                }
            )

    term_mentions: dict[str, list[dict[str, Any]]] = {
        key: _select_diverse_mentions(by_doc, max_total=12)
        for key, by_doc in term_mentions_by_doc.items()
    }

    # Relaxed threshold: body-only terms appearing across >= 2 docs are admitted without requiring title hits.
    small_corpus = len(docs) <= 2
    scored_terms: list[tuple[str, float]] = []
    for key, doc_set in term_docs.items():
        coverage = len(doc_set)
        title_hits = term_title_hits.get(key, 0)
        heading_hits = term_heading_hits.get(key, 0)
        occ = term_occurrences.get(key, 0)
        admitted = (
            coverage >= 2
            or title_hits >= 1
            or heading_hits >= 1
            or (small_corpus and occ >= 2)
        )
        if not admitted:
            continue
        score = coverage * 4.0 + title_hits * 2.5 + heading_hits * 1.4 + min(occ, 12) * 0.4
        scored_terms.append((key, score))

    scored_terms.sort(key=lambda item: (-item[1], -len(term_labels.get(item[0], "")), item[0]))
    selected_keys = [key for key, _ in scored_terms[:_MAX_CONCEPT_NODES_PER_SYNC]]
    selected_key_set = set(selected_keys)

    return {
        "docs": doc_meta,
        "selected_keys": selected_keys,
        "selected_key_set": selected_key_set,
        "term_labels": term_labels,
        "term_docs": term_docs,
        "term_mentions": term_mentions,
        "term_occurrences": term_occurrences,
        "term_question_heading": term_question_heading,
        "pair_stats": pair_stats,
        "memories": memories,
        "memory_links": memory_links,
    }


def _compute_stats(nodes: list[KnowledgeNodeItem], edges: list[KnowledgeEdgeItem]) -> KnowledgeGraphStats:
    return KnowledgeGraphStats(
        total_nodes=len(nodes),
        total_edges=len(edges),
        concept_nodes=sum(1 for n in nodes if n.node_type == "concept"),
        method_nodes=sum(1 for n in nodes if n.node_type == "method"),
        claim_nodes=sum(1 for n in nodes if n.node_type == "claim"),
        question_nodes=sum(1 for n in nodes if n.node_type == "question"),
        document_nodes=sum(1 for n in nodes if n.node_type == "document"),
        memory_edges=sum(1 for e in edges if e.source_origin == "memory"),
        conflict_edges=sum(1 for e in edges if e.is_conflict),
        llm_enhanced_edges=sum(1 for e in edges if e.source_origin == "llm_byok"),
    )


def _build_in_memory_overview(device_uuid: str, artifacts: dict[str, Any]) -> KnowledgeGraphOverviewResponse:
    """Fallback representation when Migration 025 tables are not yet deployed."""
    nodes_by_key: dict[str, KnowledgeNodeItem] = {}
    edges: list[KnowledgeEdgeItem] = []

    for doc_id, meta in artifacts["docs"].items():
        ck = f"document:{doc_id}"
        nodes_by_key[ck] = KnowledgeNodeItem(
            id=_det_id(device_uuid, ck),
            canonical_key=ck,
            label=meta["title"][:160],
            node_type="document",
            source_origin="deterministic",
            doc_count=1,
            mention_count=1,
            doc_ids=[doc_id],
        )

    term_key_to_ck: dict[str, str] = {}
    for key in artifacts["selected_keys"]:
        label = artifacts["term_labels"][key]
        node_type = _classify_term_type(label, from_question_heading=artifacts["term_question_heading"].get(key, False))
        ck = _canonical_term_key(label, node_type)
        term_key_to_ck[key] = ck
        doc_ids = sorted(artifacts["term_docs"][key])
        nodes_by_key[ck] = KnowledgeNodeItem(
            id=_det_id(device_uuid, ck),
            canonical_key=ck,
            label=label,
            node_type=node_type,
            source_origin="deterministic",
            doc_count=len(doc_ids),
            mention_count=artifacts["term_occurrences"][key],
            doc_ids=doc_ids,
        )
        for doc_id in doc_ids:
            doc_ck = f"document:{doc_id}"
            if doc_ck in nodes_by_key:
                edges.append(
                    KnowledgeEdgeItem(
                        id=_det_id(device_uuid, f"{ck}:{doc_ck}:describes"),
                        source=nodes_by_key[ck].id,
                        target=nodes_by_key[doc_ck].id,
                        relation_type="describes",
                        weight=0.55,
                        source_origin="deterministic",
                        is_conflict=False,
                    )
                )

    for (a, b), stats in artifacts["pair_stats"].items():
        if a not in term_key_to_ck or b not in term_key_to_ck:
            continue
        if stats["para_count"] < 1 and len(stats["docs"]) < 2:
            continue
        rel: KnowledgeRelationType = (
            "contrasts" if stats["contrast_count"] > 0
            else "depends_on" if stats["depends_count"] > 0
            else "related"
        )
        src_ck, dst_ck = term_key_to_ck[a], term_key_to_ck[b]
        ev = stats.get("evidence")
        ev_refs = [
            EvidenceRef(
                doc_id=ev["doc_id"],
                doc_title=ev["doc_title"],
                paragraph_id=ev["paragraph_id"],
                paragraph_index=ev["paragraph_index"],
                snippet=ev["snippet"],
                source_kind="document",
                confidence=0.8,
            )
        ] if ev else []
        edges.append(
            KnowledgeEdgeItem(
                id=_det_id(device_uuid, f"{src_ck}:{dst_ck}:{rel}"),
                source=nodes_by_key[src_ck].id,
                target=nodes_by_key[dst_ck].id,
                relation_type=rel,
                weight=min(1.0, 0.35 + stats["para_count"] * 0.15 + len(stats["docs"]) * 0.1),
                source_origin="deterministic",
                is_conflict=rel in CONFLICT_RELATION_TYPES,
                evidence_refs=ev_refs,
            )
        )

    nodes = list(nodes_by_key.values())
    _attach_node_degrees(nodes, edges)
    return KnowledgeGraphOverviewResponse(
        nodes=nodes,
        edges=edges,
        stats=_compute_stats(nodes, edges),
        persisted=False,
        updated_at=_utc_now_iso(),
    )


def _attach_node_degrees(nodes: list[KnowledgeNodeItem], edges: list[KnowledgeEdgeItem]) -> None:
    neighbors: dict[str, set[str]] = defaultdict(set)
    conflicts: dict[str, int] = defaultdict(int)
    for edge in edges:
        neighbors[edge.source].add(edge.target)
        neighbors[edge.target].add(edge.source)
        if edge.is_conflict:
            conflicts[edge.source] += 1
            conflicts[edge.target] += 1
    for node in nodes:
        node.neighbor_count = len(neighbors.get(node.id, set()))
        node.conflict_count = conflicts.get(node.id, 0)


def _chunked(items: list[dict[str, Any]], size: int = 200):
    for i in range(0, len(items), size):
        yield items[i : i + size]


def _is_unique_violation(exc: Exception) -> bool:
    msg = str(exc).lower()
    return "23505" in msg or "duplicate" in msg or "unique" in msg


def _bulk_insert_rows(
    client,
    table: str,
    rows: list[dict[str, Any]],
    *,
    chunk_size: int = 200,
    on_conflict_row: Callable[[dict[str, Any]], dict[str, Any] | None] | None = None,
) -> list[dict[str, Any]]:
    inserted: list[dict[str, Any]] = []
    for chunk in _chunked(rows, chunk_size):
        try:
            res = client.table(table).insert(chunk).execute().data or []
            inserted.extend(res)
        except Exception as exc:
            if not _is_unique_violation(exc) or on_conflict_row is None:
                raise
            for item in chunk:
                try:
                    res = client.table(table).insert(item).execute().data or []
                    inserted.extend(res)
                except Exception as row_exc:
                    if not _is_unique_violation(row_exc):
                        raise
                    resolved = on_conflict_row(item)
                    if resolved is not None:
                        inserted.append(resolved)
    return inserted


_ORIGIN_RANK = {"deterministic": 0, "llm_byok": 1, "memory": 2, "user": 3}


def _merge_node_state(existing: dict[str, Any], desired: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any] | None]:
    cur_origin = _safe_source_origin(existing.get("source_origin"))
    next_origin_cand = _safe_source_origin(desired.get("source_origin"))
    next_origin = next_origin_cand if _ORIGIN_RANK.get(next_origin_cand, 0) >= _ORIGIN_RANK.get(cur_origin, 0) else cur_origin
    next_type = _safe_node_type(existing.get("node_type"))
    cand_type = _safe_node_type(desired.get("node_type"))
    if next_type == "concept" and cand_type != "concept":
        next_type = cand_type
    merged_meta = dict(existing.get("metadata") or {})
    desired_meta = desired.get("metadata") or {}
    meta_changed = False
    for mk, mv in desired_meta.items():
        if merged_meta.get(mk) != mv:
            merged_meta[mk] = mv
            meta_changed = True
    cur_summary = str(existing.get("summary") or "")
    cand_summary = str(desired.get("summary") or "")[:400]
    next_summary = (
        cand_summary
        if cand_summary and (not cur_summary or next_origin_cand != "deterministic")
        else cur_summary
    )
    next_label = str(existing.get("label") or desired.get("label") or "")[:160]
    next_conf = max(_safe_float(existing.get("confidence"), 1.0), _safe_float(desired.get("confidence"), 1.0))
    next_doc_count = max(int(existing.get("doc_count") or 0), int(desired.get("doc_count") or 0))
    next_mention_count = max(int(existing.get("mention_count") or 0), int(desired.get("mention_count") or 0))

    changed = (
        next_label != (existing.get("label") or "")
        or next_type != _safe_node_type(existing.get("node_type"))
        or next_summary != cur_summary
        or next_origin != cur_origin
        or next_conf != _safe_float(existing.get("confidence"), 1.0)
        or next_doc_count != int(existing.get("doc_count") or 0)
        or next_mention_count != int(existing.get("mention_count") or 0)
        or meta_changed
    )
    if not changed:
        return existing, None
    updates = {
        "label": next_label,
        "node_type": next_type,
        "summary": next_summary,
        "source_origin": next_origin,
        "confidence": next_conf,
        "doc_count": next_doc_count,
        "mention_count": next_mention_count,
        "metadata": merged_meta,
        "updated_at": _utc_now_iso(),
    }
    return {**existing, **updates}, updates


def sync_knowledge_graph(
    client,
    device_uuid: str,
    *,
    doc_ids: list[str] | None = None,
    force: bool = False,
) -> KnowledgeGraphSyncResponse:
    """Deterministically sync documents, learning_memories, and memory_links using batched Supabase I/O."""
    del force  # Batch merges are always idempotent.
    docs = _load_active_docs(client, device_uuid, doc_ids=doc_ids)
    memories = _load_optional_rows(client, "learning_memories", device_uuid, status="confirmed", limit=200)
    memory_links = _load_optional_rows(client, "memory_links", device_uuid, status="confirmed", limit=300)
    artifacts = _extract_graph_artifacts(docs, memories, memory_links)

    try:
        # Preload existing device-scoped graph state in 5 single queries (avoid N+1 REST round-trips).
        raw_nodes = list(
            client.table("knowledge_nodes").select("*").eq("device_uuid", device_uuid).limit(2000).execute().data or []
        )
        raw_aliases = list(
            client.table("knowledge_aliases")
            .select("node_id, normalized_alias")
            .eq("device_uuid", device_uuid)
            .limit(4000)
            .execute()
            .data
            or []
        )
        raw_mentions = list(
            client.table("knowledge_mentions")
            .select("id, node_id, doc_id, paragraph_id, paragraph_index, snippet, relevance, score, source_origin")
            .eq("device_uuid", device_uuid)
            .limit(6000)
            .execute()
            .data
            or []
        )
        raw_edges = list(
            client.table("knowledge_edges").select("*").eq("device_uuid", device_uuid).limit(4000).execute().data or []
        )
        raw_evidence = list(
            client.table("knowledge_evidence")
            .select("evidence_fingerprint")
            .eq("device_uuid", device_uuid)
            .limit(8000)
            .execute()
            .data
            or []
        )

        node_by_key: dict[str, dict[str, Any]] = {
            str(r["canonical_key"]): r for r in raw_nodes if r.get("canonical_key")
        }
        existing_alias_keys: set[tuple[str, str]] = {
            (str(r.get("node_id") or ""), str(r.get("normalized_alias") or ""))
            for r in raw_aliases
            if r.get("node_id") and r.get("normalized_alias")
        }
        mention_by_key: dict[tuple[str, str, str], dict[str, Any]] = {
            (str(r.get("node_id") or ""), str(r.get("doc_id") or ""), str(r.get("paragraph_id") or "")): r
            for r in raw_mentions
            if r.get("node_id") and r.get("doc_id")
        }
        edge_by_triple: dict[tuple[str, str, str], dict[str, Any]] = {
            (str(r.get("source_node_id") or ""), str(r.get("target_node_id") or ""), str(r.get("relation_type") or "")): r
            for r in raw_edges
            if r.get("source_node_id") and r.get("target_node_id") and r.get("relation_type")
        }
        existing_evidence_fps: set[str] = {
            str(r.get("evidence_fingerprint") or "")
            for r in raw_evidence
            if r.get("evidence_fingerprint")
        }

        now_iso = _utc_now_iso()

        # Phase 1: Stage & merge all desired nodes in memory.
        desired_nodes: dict[str, dict[str, Any]] = {}

        def _stage_node(
            *,
            canonical_key: str,
            label: str,
            node_type: KnowledgeNodeType,
            summary: str = "",
            source_origin: KnowledgeSourceOrigin = "deterministic",
            confidence: float = 1.0,
            doc_count: int = 0,
            mention_count: int = 0,
            metadata: dict[str, Any] | None = None,
        ) -> None:
            candidate = {
                "device_uuid": device_uuid,
                "canonical_key": canonical_key,
                "label": label[:160],
                "node_type": node_type,
                "summary": summary[:400],
                "source_origin": source_origin,
                "confidence": _safe_float(confidence, 1.0),
                "doc_count": max(0, doc_count),
                "mention_count": max(0, mention_count),
                "metadata": metadata or {},
                "created_at": now_iso,
                "updated_at": now_iso,
            }
            if canonical_key in desired_nodes:
                merged, _ = _merge_node_state(desired_nodes[canonical_key], candidate)
                desired_nodes[canonical_key] = merged
            else:
                desired_nodes[canonical_key] = candidate

        doc_node_keys: dict[str, str] = {}
        for doc_id, meta in artifacts["docs"].items():
            ck = f"document:{doc_id}"
            doc_node_keys[doc_id] = ck
            _stage_node(
                canonical_key=ck,
                label=meta["title"],
                node_type="document",
                source_origin="deterministic",
                doc_count=1,
                mention_count=1,
                metadata={"doc_id": doc_id},
            )

        term_key_to_ck: dict[str, str] = {}
        for key in artifacts["selected_keys"]:
            label = artifacts["term_labels"][key]
            node_type = _classify_term_type(label, from_question_heading=artifacts["term_question_heading"].get(key, False))
            ck = _canonical_term_key(label, node_type)
            term_key_to_ck[key] = ck
            linked_doc_ids = sorted(artifacts["term_docs"][key])
            mentions = artifacts["term_mentions"].get(key, [])
            _stage_node(
                canonical_key=ck,
                label=label,
                node_type=node_type,
                source_origin="deterministic",
                doc_count=len(linked_doc_ids),
                mention_count=len(mentions) or artifacts["term_occurrences"][key],
            )

        staged_confirmed_terms: list[dict[str, Any]] = []
        staged_memory_notes: list[dict[str, Any]] = []
        for mem in memories:
            mem_id = str(mem.get("id") or "")
            if not mem_id:
                continue
            mem_type = str(mem.get("memory_type") or "")
            src_doc_id = str(mem.get("source_doc_id") or "").strip() or None
            if src_doc_id and src_doc_id not in artifacts["docs"]:
                src_doc_id = None
            src_anchor = str(mem.get("source_anchor_id") or "").strip() or None
            content = _compact_snippet(str(mem.get("content") or ""), 320)

            if mem_type == "confirmed_term":
                left = str(mem.get("term_left") or "").strip()
                right = str(mem.get("term_right") or "").strip()
                if not left or not right:
                    continue
                left_type = _classify_term_type(left)
                right_type = _classify_term_type(right)
                left_ck = _canonical_term_key(left, left_type)
                right_ck = _canonical_term_key(right, right_type)
                _stage_node(canonical_key=left_ck, label=left, node_type=left_type, source_origin="memory")
                _stage_node(canonical_key=right_ck, label=right, node_type=right_type, source_origin="memory")
                staged_confirmed_terms.append({
                    "mem_id": mem_id,
                    "left": left,
                    "right": right,
                    "left_ck": left_ck,
                    "right_ck": right_ck,
                    "src_doc_id": src_doc_id,
                    "src_anchor": src_anchor,
                    "content": content,
                })
            else:
                if not content:
                    continue
                label = _compact_snippet(content, 48)
                node_type = "question" if _QUESTION_PATTERN.search(content) else "claim"
                mem_ck = f"memory:{mem_id}"
                _stage_node(
                    canonical_key=mem_ck,
                    label=label,
                    node_type=node_type,
                    summary=content,
                    source_origin="memory",
                    metadata={"memory_id": mem_id, "memory_type": mem_type},
                )
                staged_memory_notes.append({
                    "mem_id": mem_id,
                    "mem_ck": mem_ck,
                    "src_doc_id": src_doc_id,
                    "src_anchor": src_anchor,
                    "content": content,
                })

        nodes_to_insert: list[dict[str, Any]] = []
        nodes_to_update: list[tuple[str, dict[str, Any]]] = []
        for ck, desired in desired_nodes.items():
            existing = node_by_key.get(ck)
            if existing is None:
                nodes_to_insert.append(desired)
            else:
                merged, updates = _merge_node_state(existing, desired)
                if updates is not None:
                    nodes_to_update.append((str(existing["id"]), updates))
                    node_by_key[ck] = merged

        if nodes_to_insert:
            def _fetch_conflicting_node(item: dict[str, Any]) -> dict[str, Any] | None:
                rows = (
                    client.table("knowledge_nodes")
                    .select("*")
                    .eq("device_uuid", device_uuid)
                    .eq("canonical_key", item["canonical_key"])
                    .limit(1)
                    .execute()
                    .data
                    or []
                )
                return rows[0] if rows else None

            inserted_nodes = _bulk_insert_rows(
                client,
                "knowledge_nodes",
                nodes_to_insert,
                on_conflict_row=_fetch_conflicting_node,
            )
            for row in inserted_nodes:
                if row.get("canonical_key"):
                    node_by_key[str(row["canonical_key"])] = row
        for node_id, updates in nodes_to_update:
            client.table("knowledge_nodes").update(updates).eq("id", node_id).eq("device_uuid", device_uuid).execute()

        # Phase 2: Stage aliases, mentions, edges, and pending evidence specs using resolved IDs.
        alias_inserts: dict[tuple[str, str], dict[str, Any]] = {}
        mention_inserts: dict[tuple[str, str, str], dict[str, Any]] = {}
        mention_updates: dict[str, dict[str, Any]] = {}
        desired_edges: dict[tuple[str, str, str], dict[str, Any]] = {}
        pending_node_evidence: list[dict[str, Any]] = []
        pending_edge_evidence: list[tuple[tuple[str, str, str], dict[str, Any]]] = []

        def _stage_alias(node_id: str, alias: str, source_origin: KnowledgeSourceOrigin) -> None:
            cleaned = str(alias or "").strip()[:120]
            norm = _normalize_key(cleaned)
            if not node_id or not cleaned or not norm:
                return
            ak = (node_id, norm)
            if ak in existing_alias_keys or ak in alias_inserts:
                return
            alias_inserts[ak] = {
                "device_uuid": device_uuid,
                "node_id": node_id,
                "alias": cleaned,
                "normalized_alias": norm,
                "source_origin": source_origin,
                "created_at": now_iso,
            }

        def _stage_mention(
            *,
            node_id: str,
            doc_id: str,
            paragraph_id: str,
            paragraph_index: int | None,
            snippet: str,
            relevance: str,
            score: float,
            source_origin: KnowledgeSourceOrigin = "deterministic",
        ) -> None:
            para_key = str(paragraph_id or "")[:64]
            mk = (node_id, doc_id, para_key)
            fields = {
                "paragraph_index": paragraph_index,
                "snippet": _compact_snippet(snippet, 320),
                "relevance": relevance[:40],
                "score": max(0.0, float(score)),
                "source_origin": source_origin,
            }
            existing = mention_by_key.get(mk)
            if existing is None:
                mention_inserts[mk] = {
                    "device_uuid": device_uuid,
                    "node_id": node_id,
                    "doc_id": doc_id,
                    "paragraph_id": para_key,
                    "created_at": now_iso,
                    "updated_at": now_iso,
                    **fields,
                }
            else:
                changed = any(existing.get(k) != v for k, v in fields.items())
                if changed:
                    mention_updates[str(existing["id"])] = {**fields, "updated_at": now_iso}

        def _stage_edge(
            *,
            source_node_id: str,
            target_node_id: str,
            relation_type: KnowledgeRelationType,
            weight: float,
            confidence: float = 1.0,
            source_origin: KnowledgeSourceOrigin = "deterministic",
            rationale: str = "",
            metadata: dict[str, Any] | None = None,
        ) -> tuple[str, str, str] | None:
            if not source_node_id or not target_node_id or source_node_id == target_node_id:
                return None
            triple = (source_node_id, target_node_id, relation_type)
            candidate = {
                "device_uuid": device_uuid,
                "source_node_id": source_node_id,
                "target_node_id": target_node_id,
                "relation_type": relation_type,
                "weight": _safe_float(weight, 0.5),
                "confidence": _safe_float(confidence, 1.0),
                "source_origin": source_origin,
                "rationale": rationale[:320],
                "metadata": metadata or {},
                "created_at": now_iso,
                "updated_at": now_iso,
            }
            prev = desired_edges.get(triple)
            if prev is None:
                desired_edges[triple] = candidate
            else:
                merged_meta = dict(prev.get("metadata") or {})
                merged_meta.update(metadata or {})
                prev["weight"] = max(_safe_float(prev.get("weight"), 0.5), _safe_float(weight, 0.5))
                prev["confidence"] = max(_safe_float(prev.get("confidence"), 1.0), _safe_float(confidence, 1.0))
                if not prev.get("rationale") and rationale:
                    prev["rationale"] = rationale[:320]
                prev["metadata"] = merged_meta
            return triple

        def _stage_evidence(
            *,
            node_id: str | None = None,
            edge_triple: tuple[str, str, str] | None = None,
            doc_id: str | None = None,
            source_kind: str = "document",
            doc_title: str = "",
            paragraph_id: str | None = None,
            paragraph_index: int | None = None,
            snippet: str = "",
            confidence: float = 1.0,
        ) -> None:
            spec = {
                "doc_id": doc_id if doc_id and doc_id != _MEMORY_SYNTH_DOC_ID else None,
                "source_kind": source_kind if source_kind in {"document", "memory", "translation", "handwritten_card"} else "document",
                "doc_title": str(doc_title or "")[:240],
                "paragraph_id": paragraph_id[:64] if paragraph_id else None,
                "paragraph_index": paragraph_index if isinstance(paragraph_index, int) and paragraph_index >= 0 else None,
                "snippet": _compact_snippet(snippet, 320),
                "confidence": _safe_float(confidence, 1.0),
            }
            if node_id:
                pending_node_evidence.append({"node_id": node_id, **spec})
            elif edge_triple:
                pending_edge_evidence.append((edge_triple, spec))

        doc_node_rows = {
            doc_id: node_by_key[ck]
            for doc_id, ck in doc_node_keys.items()
            if ck in node_by_key
        }
        term_key_to_node: dict[str, dict[str, Any]] = {}
        for key in artifacts["selected_keys"]:
            ck = term_key_to_ck.get(key)
            node_row = node_by_key.get(ck) if ck else None
            if not node_row:
                continue
            node_id = str(node_row["id"])
            term_key_to_node[key] = node_row
            label = artifacts["term_labels"][key]
            linked_doc_ids = sorted(artifacts["term_docs"][key])
            mentions = artifacts["term_mentions"].get(key, [])
            _stage_alias(node_id, label, "deterministic")
            for m in mentions:
                _stage_mention(
                    node_id=node_id,
                    doc_id=m["doc_id"],
                    paragraph_id=m["paragraph_id"],
                    paragraph_index=m["paragraph_index"],
                    snippet=m["snippet"],
                    relevance=m["relevance"],
                    score=m["score"],
                )
                _stage_evidence(
                    node_id=node_id,
                    doc_id=m["doc_id"],
                    source_kind="document",
                    doc_title=m["doc_title"],
                    paragraph_id=m["paragraph_id"],
                    paragraph_index=m["paragraph_index"],
                    snippet=m["snippet"],
                    confidence=min(1.0, max(0.4, m["score"] / 4.0)),
                )
            for doc_id in linked_doc_ids:
                doc_node = doc_node_rows.get(doc_id)
                if not doc_node:
                    continue
                triple = _stage_edge(
                    source_node_id=node_id,
                    target_node_id=str(doc_node["id"]),
                    relation_type="describes",
                    weight=min(1.0, 0.45 + 0.1 * sum(1 for m in mentions if m["doc_id"] == doc_id)),
                    source_origin="deterministic",
                )
                first_doc_mention = next((m for m in mentions if m["doc_id"] == doc_id), None)
                if triple and first_doc_mention:
                    _stage_evidence(
                        edge_triple=triple,
                        doc_id=doc_id,
                        source_kind="document",
                        doc_title=first_doc_mention["doc_title"],
                        paragraph_id=first_doc_mention["paragraph_id"],
                        paragraph_index=first_doc_mention["paragraph_index"],
                        snippet=first_doc_mention["snippet"],
                        confidence=0.85,
                    )

        for (a, b), stats in artifacts["pair_stats"].items():
            src_node = term_key_to_node.get(a)
            dst_node = term_key_to_node.get(b)
            if not src_node or not dst_node:
                continue
            if stats["para_count"] < 1 and len(stats["docs"]) < 2:
                continue
            rel: KnowledgeRelationType = (
                "contrasts" if stats["contrast_count"] > 0
                else "depends_on" if stats["depends_count"] > 0
                else "related"
            )
            rationale = (
                "同一段落出现对比/差异表述" if rel == "contrasts"
                else "同一段落出现依赖/前置表述" if rel == "depends_on"
                else f"在 {len(stats['docs'])} 篇文档中共现 {stats['para_count']} 次"
            )
            triple = _stage_edge(
                source_node_id=str(src_node["id"]),
                target_node_id=str(dst_node["id"]),
                relation_type=rel,
                weight=min(1.0, 0.35 + stats["para_count"] * 0.15 + len(stats["docs"]) * 0.1),
                source_origin="deterministic",
                rationale=rationale,
            )
            ev = stats.get("evidence")
            if triple and ev:
                _stage_evidence(
                    edge_triple=triple,
                    doc_id=ev["doc_id"],
                    source_kind="document",
                    doc_title=ev["doc_title"],
                    paragraph_id=ev["paragraph_id"],
                    paragraph_index=ev["paragraph_index"],
                    snippet=ev["snippet"],
                    confidence=0.82,
                )

        memory_id_to_node_id: dict[str, str] = {}
        synced_memories = 0
        for item in staged_confirmed_terms:
            left_node = node_by_key.get(item["left_ck"])
            right_node = node_by_key.get(item["right_ck"])
            if not left_node or not right_node:
                continue
            left_id = str(left_node["id"])
            right_id = str(right_node["id"])
            _stage_alias(left_id, item["right"], "memory")
            _stage_alias(right_id, item["left"], "memory")
            triple = _stage_edge(
                source_node_id=left_id,
                target_node_id=right_id,
                relation_type="synonym",
                weight=0.92,
                source_origin="memory",
                rationale=item["content"] or f"已确认术语对：{item['left']} = {item['right']}",
            )
            if triple:
                _stage_evidence(
                    edge_triple=triple,
                    doc_id=item["src_doc_id"],
                    source_kind="memory",
                    doc_title="已确认术语",
                    paragraph_id=item["src_anchor"],
                    snippet=item["content"] or f"{item['left']} ⇔ {item['right']}",
                    confidence=0.95,
                )
            memory_id_to_node_id[item["mem_id"]] = left_id
            synced_memories += 1

        for item in staged_memory_notes:
            mem_node = node_by_key.get(item["mem_ck"])
            if not mem_node:
                continue
            mem_node_id = str(mem_node["id"])
            _stage_evidence(
                node_id=mem_node_id,
                doc_id=item["src_doc_id"],
                source_kind="memory",
                doc_title="学习记忆",
                paragraph_id=item["src_anchor"],
                snippet=item["content"],
                confidence=0.95,
            )
            src_doc_id = item["src_doc_id"]
            if src_doc_id and src_doc_id in doc_node_rows:
                _stage_edge(
                    source_node_id=mem_node_id,
                    target_node_id=str(doc_node_rows[src_doc_id]["id"]),
                    relation_type="cites",
                    weight=0.72,
                    source_origin="memory",
                    rationale=item["content"][:120],
                )
            memory_id_to_node_id[item["mem_id"]] = mem_node_id
            synced_memories += 1

        synced_memory_links = 0
        for link in memory_links:
            src_node_id = memory_id_to_node_id.get(str(link.get("from_memory_id") or ""))
            dst_node_id = memory_id_to_node_id.get(str(link.get("to_memory_id") or ""))
            if not src_node_id or not dst_node_id or src_node_id == dst_node_id:
                continue
            raw_rel = str(link.get("relation_type") or "related").strip().lower()
            rel = raw_rel if raw_rel in _VALID_MEMORY_RELATIONS else "related"  # type: ignore[assignment]
            note = _compact_snippet(str(link.get("note") or ""), 240)
            triple = _stage_edge(
                source_node_id=src_node_id,
                target_node_id=dst_node_id,
                relation_type=rel,
                weight=0.95 if rel in CONFLICT_RELATION_TYPES else 0.85,
                source_origin="memory",
                rationale=note or f"记忆关联（{rel}）",
                metadata={"memory_link_id": str(link.get("id") or "")},
            )
            if triple:
                _stage_evidence(
                    edge_triple=triple,
                    source_kind="memory",
                    doc_title="记忆关联",
                    snippet=note or f"用户确认关联：{rel}",
                    confidence=0.95,
                )
            synced_memory_links += 1

        # Flush aliases, mentions, and edges in batches.
        if alias_inserts:
            _bulk_insert_rows(client, "knowledge_aliases", list(alias_inserts.values()), on_conflict_row=lambda _r: None)
        if mention_inserts:
            _bulk_insert_rows(client, "knowledge_mentions", list(mention_inserts.values()), on_conflict_row=lambda _r: None)
        for mention_id, updates in mention_updates.items():
            client.table("knowledge_mentions").update(updates).eq("id", mention_id).eq("device_uuid", device_uuid).execute()

        edges_to_insert: list[dict[str, Any]] = []
        edges_to_update: list[tuple[str, dict[str, Any]]] = []
        for triple, desired in desired_edges.items():
            existing = edge_by_triple.get(triple)
            if existing is None:
                edges_to_insert.append(desired)
            else:
                merged_meta = dict(existing.get("metadata") or {})
                desired_meta = desired.get("metadata") or {}
                meta_changed = False
                for mk, mv in desired_meta.items():
                    if merged_meta.get(mk) != mv:
                        merged_meta[mk] = mv
                        meta_changed = True
                next_weight = max(_safe_float(existing.get("weight"), 0.5), _safe_float(desired.get("weight"), 0.5))
                next_conf = max(_safe_float(existing.get("confidence"), 1.0), _safe_float(desired.get("confidence"), 1.0))
                cur_rationale = str(existing.get("rationale") or "")
                cand_rationale = str(desired.get("rationale") or "")[:320]
                next_rationale = cand_rationale if cand_rationale and not cur_rationale else cur_rationale
                changed = (
                    next_weight != _safe_float(existing.get("weight"), 0.5)
                    or next_conf != _safe_float(existing.get("confidence"), 1.0)
                    or next_rationale != cur_rationale
                    or meta_changed
                )
                if changed:
                    edges_to_update.append((
                        str(existing["id"]),
                        {
                            "weight": next_weight,
                            "confidence": next_conf,
                            "rationale": next_rationale,
                            "metadata": merged_meta,
                            "updated_at": now_iso,
                        },
                    ))

        if edges_to_insert:
            def _fetch_conflicting_edge(item: dict[str, Any]) -> dict[str, Any] | None:
                rows = (
                    client.table("knowledge_edges")
                    .select("*")
                    .eq("device_uuid", device_uuid)
                    .eq("source_node_id", item["source_node_id"])
                    .eq("target_node_id", item["target_node_id"])
                    .eq("relation_type", item["relation_type"])
                    .limit(1)
                    .execute()
                    .data
                    or []
                )
                return rows[0] if rows else None

            inserted_edges = _bulk_insert_rows(
                client,
                "knowledge_edges",
                edges_to_insert,
                on_conflict_row=_fetch_conflicting_edge,
            )
            for row in inserted_edges:
                t = (str(row.get("source_node_id") or ""), str(row.get("target_node_id") or ""), str(row.get("relation_type") or ""))
                if all(t):
                    edge_by_triple[t] = row
        for edge_id, updates in edges_to_update:
            client.table("knowledge_edges").update(updates).eq("id", edge_id).eq("device_uuid", device_uuid).execute()

        # Phase 3: Build & bulk-insert all new evidence rows.
        evidence_inserts: dict[str, dict[str, Any]] = {}

        def _stage_ev_row(*, node_id: str | None, edge_id: str | None, spec: dict[str, Any]) -> None:
            fp = _evidence_fingerprint(
                node_id=node_id,
                edge_id=edge_id,
                doc_id=spec["doc_id"],
                source_kind=spec["source_kind"],
                paragraph_id=spec["paragraph_id"],
                snippet=spec["snippet"],
            )
            if fp in existing_evidence_fps or fp in evidence_inserts:
                return
            evidence_inserts[fp] = {
                "device_uuid": device_uuid,
                "node_id": node_id,
                "edge_id": edge_id,
                "doc_id": spec["doc_id"],
                "source_kind": spec["source_kind"],
                "doc_title": spec["doc_title"],
                "paragraph_id": spec["paragraph_id"],
                "paragraph_index": spec["paragraph_index"],
                "snippet": spec["snippet"],
                "confidence": spec["confidence"],
                "evidence_fingerprint": fp,
                "created_at": now_iso,
            }

        for spec in pending_node_evidence:
            _stage_ev_row(node_id=spec["node_id"], edge_id=None, spec=spec)
        for triple, spec in pending_edge_evidence:
            edge_row = edge_by_triple.get(triple)
            if edge_row and edge_row.get("id"):
                _stage_ev_row(node_id=None, edge_id=str(edge_row["id"]), spec=spec)

        if evidence_inserts:
            _bulk_insert_rows(client, "knowledge_evidence", list(evidence_inserts.values()), on_conflict_row=lambda _r: None)

        overview = get_knowledge_graph_overview(client, device_uuid, auto_sync=False)
        return KnowledgeGraphSyncResponse(
            synced_docs=len(docs),
            synced_memories=synced_memories,
            synced_memory_links=synced_memory_links,
            persisted=True,
            overview=overview,
        )
    except Exception as exc:
        if is_optional_missing_table_error(exc):
            logger.info("Knowledge graph tables unavailable; returning non-persisted overview")
            return KnowledgeGraphSyncResponse(
                synced_docs=len(docs),
                synced_memories=0,
                synced_memory_links=0,
                persisted=False,
                overview=_build_in_memory_overview(device_uuid, artifacts),
            )
        raise


def _load_persisted_state(client, device_uuid: str) -> tuple[
    list[dict[str, Any]],
    list[dict[str, Any]],
    list[dict[str, Any]],
    list[dict[str, Any]],
    list[dict[str, Any]],
]:
    nodes = list(client.table("knowledge_nodes").select("*").eq("device_uuid", device_uuid).execute().data or [])
    aliases = list(client.table("knowledge_aliases").select("*").eq("device_uuid", device_uuid).execute().data or [])
    mentions = list(client.table("knowledge_mentions").select("*").eq("device_uuid", device_uuid).execute().data or [])
    edges = list(client.table("knowledge_edges").select("*").eq("device_uuid", device_uuid).execute().data or [])
    evidence = list(client.table("knowledge_evidence").select("*").eq("device_uuid", device_uuid).execute().data or [])
    return nodes, aliases, mentions, edges, evidence


def _hydrate_nodes_and_edges(
    raw_nodes: list[dict[str, Any]],
    raw_aliases: list[dict[str, Any]],
    raw_mentions: list[dict[str, Any]],
    raw_edges: list[dict[str, Any]],
    raw_evidence: list[dict[str, Any]],
) -> tuple[list[KnowledgeNodeItem], list[KnowledgeEdgeItem], dict[str, list[EvidenceRef]]]:
    aliases_by_node: dict[str, list[str]] = defaultdict(list)
    for row in raw_aliases:
        nid = str(row.get("node_id") or "")
        alias = str(row.get("alias") or "").strip()
        if nid and alias and alias not in aliases_by_node[nid]:
            aliases_by_node[nid].append(alias)

    doc_ids_by_node: dict[str, set[str]] = defaultdict(set)
    for row in raw_mentions:
        nid = str(row.get("node_id") or "")
        did = str(row.get("doc_id") or "")
        if nid and did:
            doc_ids_by_node[nid].add(did)

    node_ev_by_node: dict[str, list[EvidenceRef]] = defaultdict(list)
    edge_ev_by_edge: dict[str, list[EvidenceRef]] = defaultdict(list)
    for row in raw_evidence:
        ref = _row_to_evidence_ref(row)
        nid = str(row.get("node_id") or "")
        eid = str(row.get("edge_id") or "")
        if nid:
            node_ev_by_node[nid].append(ref)
            if row.get("doc_id"):
                doc_ids_by_node[nid].add(str(row["doc_id"]))
        if eid:
            edge_ev_by_edge[eid].append(ref)

    node_items: list[KnowledgeNodeItem] = []
    for row in raw_nodes:
        nid = str(row["id"])
        ck = str(row.get("canonical_key") or "")
        if ck.startswith("document:"):
            doc_ids_by_node[nid].add(ck.split(":", 1)[1])
        node_items.append(
            KnowledgeNodeItem(
                id=nid,
                canonical_key=ck,
                label=str(row.get("label") or ""),
                node_type=_safe_node_type(row.get("node_type")),
                summary=str(row.get("summary") or ""),
                source_origin=_safe_source_origin(row.get("source_origin")),
                confidence=_safe_float(row.get("confidence"), 1.0),
                doc_count=int(row.get("doc_count") or len(doc_ids_by_node.get(nid, set()))),
                mention_count=int(row.get("mention_count") or 0),
                aliases=aliases_by_node.get(nid, [])[:10],
                doc_ids=sorted(doc_ids_by_node.get(nid, set())),
            )
        )

    edge_items: list[KnowledgeEdgeItem] = []
    for row in raw_edges:
        eid = str(row["id"])
        rel = _safe_relation_type(row.get("relation_type"))
        edge_items.append(
            KnowledgeEdgeItem(
                id=eid,
                source=str(row["source_node_id"]),
                target=str(row["target_node_id"]),
                relation_type=rel,
                weight=_safe_float(row.get("weight"), 0.5),
                confidence=_safe_float(row.get("confidence"), 1.0),
                source_origin=_safe_source_origin(row.get("source_origin")),
                rationale=str(row.get("rationale") or ""),
                is_conflict=rel in CONFLICT_RELATION_TYPES,
                evidence_refs=edge_ev_by_edge.get(eid, [])[:5],
            )
        )

    _attach_node_degrees(node_items, edge_items)
    return node_items, edge_items, node_ev_by_node


def get_knowledge_graph_overview(
    client,
    device_uuid: str,
    *,
    max_nodes: int = 40,
    relation_types: set[str] | None = None,
    auto_sync: bool = True,
) -> KnowledgeGraphOverviewResponse:
    try:
        raw_nodes, raw_aliases, raw_mentions, raw_edges, raw_evidence = _load_persisted_state(client, device_uuid)
    except Exception as exc:
        if is_optional_missing_table_error(exc):
            docs = _load_active_docs(client, device_uuid)
            artifacts = _extract_graph_artifacts(docs, [], [])
            return _build_in_memory_overview(device_uuid, artifacts)
        raise

    if not raw_nodes and auto_sync:
        sync_resp = sync_knowledge_graph(client, device_uuid)
        if not sync_resp.persisted:
            return sync_resp.overview
        raw_nodes, raw_aliases, raw_mentions, raw_edges, raw_evidence = _load_persisted_state(client, device_uuid)

    all_nodes, all_edges, _ = _hydrate_nodes_and_edges(raw_nodes, raw_aliases, raw_mentions, raw_edges, raw_evidence)
    if relation_types:
        all_edges = [edge for edge in all_edges if edge.relation_type in relation_types]
        _attach_node_degrees(all_nodes, all_edges)

    # Prioritize semantic/conflict/memory nodes so overview stays informative within max_nodes.
    type_priority = {"claim": 4, "question": 3, "method": 2, "concept": 2, "document": 0}
    ranked_nodes = sorted(
        all_nodes,
        key=lambda n: (
            -(1 if n.conflict_count > 0 else 0),
            -type_priority.get(n.node_type, 0),
            -n.doc_count,
            -n.neighbor_count,
            n.label,
        ),
    )
    selected_nodes = ranked_nodes[:max_nodes]
    selected_ids = {n.id for n in selected_nodes}
    selected_edges = [e for e in all_edges if e.source in selected_ids and e.target in selected_ids]

    return KnowledgeGraphOverviewResponse(
        nodes=selected_nodes,
        edges=selected_edges,
        stats=_compute_stats(all_nodes, all_edges),
        persisted=True,
        updated_at=_utc_now_iso(),
    )


def get_knowledge_ego_graph(
    client,
    device_uuid: str,
    *,
    node_id: str,
    max_neighbors: int = 18,
    relation_types: set[str] | None = None,
) -> KnowledgeEgoGraphResponse:
    raw_nodes, raw_aliases, raw_mentions, raw_edges, raw_evidence = _load_persisted_state(client, device_uuid)
    all_nodes, all_edges, node_ev_map = _hydrate_nodes_and_edges(
        raw_nodes, raw_aliases, raw_mentions, raw_edges, raw_evidence
    )
    nodes_by_id = {n.id: n for n in all_nodes}
    center = nodes_by_id.get(node_id)
    if center is None:
        raise HTTPException(status_code=404, detail="Knowledge graph node not found")

    incident = [e for e in all_edges if e.source == node_id or e.target == node_id]
    relation_counts: dict[str, int] = defaultdict(int)
    for edge in incident:
        relation_counts[edge.relation_type] += 1

    if relation_types:
        incident = [e for e in incident if e.relation_type in relation_types]

    neighbor_best_score: dict[str, float] = {}
    for edge in incident:
        other_id = edge.target if edge.source == node_id else edge.source
        if other_id == node_id or other_id not in nodes_by_id:
            continue
        score = edge.weight
        if edge.is_conflict:
            score += 2.0
        if edge.source_origin == "memory":
            score += 1.0
        elif edge.source_origin == "llm_byok":
            score += 0.6
        if other_id not in neighbor_best_score or score > neighbor_best_score[other_id]:
            neighbor_best_score[other_id] = score

    ordered_neighbors = sorted(
        neighbor_best_score.keys(),
        key=lambda nid: (-neighbor_best_score[nid], nodes_by_id[nid].label),
    )
    capped_neighbors = ordered_neighbors[:max_neighbors]
    truncated = max(0, len(ordered_neighbors) - len(capped_neighbors))
    visible_ids = {node_id, *capped_neighbors}
    visible_edges = [e for e in incident if e.source in visible_ids and e.target in visible_ids]
    visible_nodes = [center, *(nodes_by_id[nid] for nid in capped_neighbors)]

    # Deduplicate evidence refs for the center node and its visible incident edges.
    seen_ev: set[str] = set()
    ev_refs: list[EvidenceRef] = []
    for ref in [*(node_ev_map.get(node_id, [])), *(r for e in visible_edges for r in e.evidence_refs)]:
        key = f"{ref.doc_id}:{ref.paragraph_id or ''}:{ref.snippet[:80]}"
        if key in seen_ev:
            continue
        seen_ev.add(key)
        ev_refs.append(ref)

    return KnowledgeEgoGraphResponse(
        center_node=center,
        nodes=visible_nodes,
        edges=visible_edges,
        evidence_refs=ev_refs[:12],
        relation_counts=dict(relation_counts),
        has_conflicts=any(e.is_conflict for e in visible_edges),
        truncated_neighbors=truncated,
    )


def get_knowledge_node_evidence(
    client,
    device_uuid: str,
    *,
    node_id: str,
    edge_id: str | None = None,
) -> KnowledgeNodeEvidenceResponse:
    node_rows = (
        client.table("knowledge_nodes")
        .select("*")
        .eq("device_uuid", device_uuid)
        .eq("id", node_id)
        .limit(1)
        .execute()
        .data
        or []
    )
    if not node_rows:
        raise HTTPException(status_code=404, detail="Knowledge graph node not found")
    node = node_rows[0]

    alias_rows = (
        client.table("knowledge_aliases")
        .select("alias")
        .eq("device_uuid", device_uuid)
        .eq("node_id", node_id)
        .execute()
        .data
        or []
    )
    aliases = [str(r["alias"]) for r in alias_rows if r.get("alias")]

    ev_query = client.table("knowledge_evidence").select("*").eq("device_uuid", device_uuid)
    ev_query = ev_query.eq("edge_id", edge_id) if edge_id else ev_query.eq("node_id", node_id)
    ev_rows = ev_query.limit(48).execute().data or []

    mention_rows = []
    linked_doc_ids_from_edges: set[str] = set()
    if not edge_id:
        mention_rows = (
            client.table("knowledge_mentions")
            .select("*")
            .eq("device_uuid", device_uuid)
            .eq("node_id", node_id)
            .limit(48)
            .execute()
            .data
            or []
        )
        desc_edges = (
            client.table("knowledge_edges")
            .select("target_node_id")
            .eq("device_uuid", device_uuid)
            .eq("source_node_id", node_id)
            .eq("relation_type", "describes")
            .limit(100)
            .execute()
            .data
            or []
        )
        target_ids = sorted({str(e.get("target_node_id") or "") for e in desc_edges if e.get("target_node_id")})
        if target_ids:
            doc_nodes = (
                client.table("knowledge_nodes")
                .select("id, canonical_key, metadata")
                .eq("device_uuid", device_uuid)
                .in_("id", target_ids)
                .execute()
                .data
                or []
            )
            for dn in doc_nodes:
                meta = dn.get("metadata") if isinstance(dn.get("metadata"), dict) else {}
                did = str(meta.get("doc_id") or "").strip()
                if not did:
                    ck = str(dn.get("canonical_key") or "")
                    if ck.startswith("document:"):
                        did = ck.removeprefix("document:").strip()
                if did:
                    linked_doc_ids_from_edges.add(did)

    seen: set[str] = set()
    refs_by_doc: dict[str, list[EvidenceRef]] = defaultdict(list)
    doc_ids: set[str] = set(linked_doc_ids_from_edges)
    for row in ev_rows:
        ref = _row_to_evidence_ref(row)
        key = f"{ref.doc_id}:{ref.paragraph_id or ''}:{ref.snippet[:80]}"
        if key not in seen:
            seen.add(key)
            refs_by_doc[ref.doc_id].append(ref)
        if row.get("doc_id"):
            doc_ids.add(str(row["doc_id"]))
    for m in mention_rows:
        did = str(m.get("doc_id") or "")
        if did:
            doc_ids.add(did)
        ref = EvidenceRef(
            doc_id=did or _MEMORY_SYNTH_DOC_ID,
            doc_title="",
            paragraph_id=str(m.get("paragraph_id") or "").strip() or None,
            paragraph_index=int(m["paragraph_index"]) if isinstance(m.get("paragraph_index"), int) else None,
            snippet=_compact_snippet(str(m.get("snippet") or ""), 320),
            source_kind="document",
            confidence=min(1.0, max(0.3, float(m.get("score") or 1.0) / 4.0)),
        )
        key = f"{ref.doc_id}:{ref.paragraph_id or ''}:{ref.snippet[:80]}"
        if key not in seen:
            seen.add(key)
            refs_by_doc[ref.doc_id].append(ref)

    diverse_refs: list[EvidenceRef] = []
    ordered_doc_buckets = sorted(refs_by_doc.values(), key=lambda bucket: (-max(r.confidence for r in bucket), bucket[0].doc_id))
    depth = 0
    while len(diverse_refs) < 15:
        added = False
        for bucket in ordered_doc_buckets:
            if depth < len(bucket):
                diverse_refs.append(bucket[depth])
                added = True
                if len(diverse_refs) >= 15:
                    break
        if not added:
            break
        depth += 1

    return KnowledgeNodeEvidenceResponse(
        node_id=node_id,
        label=str(node.get("label") or ""),
        node_type=_safe_node_type(node.get("node_type")),
        aliases=aliases,
        summary=str(node.get("summary") or ""),
        evidence_refs=diverse_refs,
        related_doc_ids=sorted(doc_ids),
    )


def revoke_document_from_knowledge_graph(client, device_uuid: str, doc_id: str) -> dict[str, int]:
    """Revoke only the deleted document's mentions/evidence without dropping multi-doc concepts."""
    stats = {"deleted_mentions": 0, "deleted_evidence": 0, "pruned_nodes": 0, "kept_nodes": 0}
    try:
        mentions = (
            client.table("knowledge_mentions")
            .select("id, node_id")
            .eq("device_uuid", device_uuid)
            .eq("doc_id", doc_id)
            .execute()
            .data
            or []
        )
        affected_node_ids = {str(m["node_id"]) for m in mentions if m.get("node_id")}
        client.table("knowledge_mentions").delete().eq("device_uuid", device_uuid).eq("doc_id", doc_id).execute()
        stats["deleted_mentions"] = len(mentions)

        ev_rows = (
            client.table("knowledge_evidence")
            .select("id, node_id")
            .eq("device_uuid", device_uuid)
            .eq("doc_id", doc_id)
            .execute()
            .data
            or []
        )
        affected_node_ids.update(str(e["node_id"]) for e in ev_rows if e.get("node_id"))
        client.table("knowledge_evidence").delete().eq("device_uuid", device_uuid).eq("doc_id", doc_id).execute()
        stats["deleted_evidence"] = len(ev_rows)

        # Delete the document node itself (cascades describes/cites edges targeting it).
        client.table("knowledge_nodes").delete().eq("device_uuid", device_uuid).eq("canonical_key", f"document:{doc_id}").execute()

        now_iso = _utc_now_iso()
        if not affected_node_ids:
            return stats

        affected_ids = sorted(affected_node_ids)
        nodes_by_id: dict[str, dict[str, Any]] = {}
        rem_docs_by_node: dict[str, set[str]] = {}
        rem_mentions_by_node: dict[str, int] = {}
        rem_ev_nodes: set[str] = set()

        for id_chunk in _chunked(affected_ids, 50):
            node_rows = (
                client.table("knowledge_nodes")
                .select(
                    "id, device_uuid, canonical_key, label, node_type, summary, "
                    "source_origin, confidence, doc_count, mention_count, metadata, created_at"
                )
                .eq("device_uuid", device_uuid)
                .in_("id", id_chunk)
                .execute()
                .data
                or []
            )
            for row in node_rows:
                if row.get("id"):
                    nodes_by_id[str(row["id"])] = row

            remaining_mentions = (
                client.table("knowledge_mentions")
                .select("node_id, doc_id")
                .eq("device_uuid", device_uuid)
                .in_("node_id", id_chunk)
                .limit(5000)
                .execute()
                .data
                or []
            )
            for row in remaining_mentions:
                nid = str(row.get("node_id") or "")
                if not nid:
                    continue
                rem_mentions_by_node[nid] = rem_mentions_by_node.get(nid, 0) + 1
                doc_ref = row.get("doc_id")
                if doc_ref:
                    rem_docs_by_node.setdefault(nid, set()).add(str(doc_ref))

            remaining_ev = (
                client.table("knowledge_evidence")
                .select("node_id")
                .eq("device_uuid", device_uuid)
                .in_("node_id", id_chunk)
                .limit(5000)
                .execute()
                .data
                or []
            )
            for row in remaining_ev:
                if row.get("node_id"):
                    rem_ev_nodes.add(str(row["node_id"]))

        prune_ids: list[str] = []
        changed_rows: list[dict[str, Any]] = []
        for nid, node in nodes_by_id.items():
            rem_mention_count = rem_mentions_by_node.get(nid, 0)
            rem_doc_count = len(rem_docs_by_node.get(nid, ()))
            if rem_mention_count == 0 and nid not in rem_ev_nodes and str(node.get("source_origin")) == "deterministic":
                prune_ids.append(nid)
            else:
                stats["kept_nodes"] += 1
                if (
                    rem_doc_count != int(node.get("doc_count") or 0)
                    or rem_mention_count != int(node.get("mention_count") or 0)
                ):
                    changed_rows.append(
                        {
                            **node,
                            "device_uuid": device_uuid,
                            "doc_count": rem_doc_count,
                            "mention_count": rem_mention_count,
                            "updated_at": now_iso,
                        }
                    )

        for id_chunk in _chunked(prune_ids, 50):
            client.table("knowledge_nodes").delete().eq("device_uuid", device_uuid).in_("id", id_chunk).execute()
        stats["pruned_nodes"] = len(prune_ids)

        if changed_rows:
            table_builder = client.table("knowledge_nodes")
            if hasattr(table_builder, "upsert"):
                for row_chunk in _chunked(changed_rows, 100):
                    client.table("knowledge_nodes").upsert(
                        row_chunk,
                        on_conflict="device_uuid,id",
                    ).execute()
            else:
                for row in changed_rows:
                    client.table("knowledge_nodes").update(
                        {
                            "doc_count": row["doc_count"],
                            "mention_count": row["mention_count"],
                            "updated_at": row["updated_at"],
                        }
                    ).eq("device_uuid", device_uuid).eq("id", row["id"]).execute()
        return stats
    except Exception as exc:
        if is_optional_missing_table_error(exc):
            return stats
        raise


def _parse_json_object(raw: str) -> dict[str, Any]:
    text = str(raw or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.IGNORECASE | re.DOTALL).strip()
    start = text.find("{")
    end = text.rfind("}")
    if start == -1 or end == -1 or end <= start:
        raise ValueError("No JSON object found in model output")
    parsed = json.loads(text[start : end + 1])
    if not isinstance(parsed, dict):
        raise ValueError("Model output JSON root must be an object")
    return parsed


def _collect_enhancement_candidates(docs: list[dict[str, Any]], max_items: int = 16) -> list[dict[str, Any]]:
    candidates: list[dict[str, Any]] = []
    for doc in docs:
        doc_id = str(doc["id"])
        title = " ".join(str(doc.get("title") or "未命名文档").split()) or "未命名文档"
        paras: list[ReaderParagraph] = extract_reader_paragraphs(
            str(doc.get("raw_content") or "")[:_MAX_SCAN_CHARS],
            title,
            strip_matching_title=True,
        )
        per_doc = 0
        for para in paras:
            if len(para.plain_text) < 20:
                continue
            candidates.append(
                {
                    "idx": len(candidates),
                    "doc_id": doc_id,
                    "doc_title": title,
                    "paragraph_id": para.paragraph_id,
                    "paragraph_index": para.index,
                    "text": _compact_snippet(para.plain_text, 220),
                }
            )
            per_doc += 1
            if per_doc >= 4 or len(candidates) >= max_items:
                break
        if len(candidates) >= max_items:
            break
    return candidates


def enhance_knowledge_graph_with_byok(
    client,
    device_uuid: str,
    *,
    byok_config: ByokLlmConfig | None,
    doc_ids: list[str] | None = None,
    focus_node_id: str | None = None,
    max_claims: int = 6,
    llm_complete: Callable[..., str] = complete_text,
) -> KnowledgeGraphEnhanceResponse:
    """Optionally enrich graph with BYOK LLM claims/relations strictly grounded in EvidenceRef."""
    del focus_node_id
    if byok_config is None:
        return KnowledgeGraphEnhanceResponse(
            enhanced_by="deterministic_fallback",
            fallback_reason="byok_not_configured",
            overview=get_knowledge_graph_overview(client, device_uuid, auto_sync=True),
        )

    docs = _load_active_docs(client, device_uuid, doc_ids=doc_ids[:5] if doc_ids else None)[:5]
    candidates = _collect_enhancement_candidates(docs, max_items=16)
    if not candidates:
        return KnowledgeGraphEnhanceResponse(
            enhanced_by="deterministic_fallback",
            fallback_reason="insufficient_evidence_paragraphs",
            overview=get_knowledge_graph_overview(client, device_uuid, auto_sync=True),
        )

    prompt_payload = [
        {"idx": item["idx"], "doc_title": item["doc_title"], "text": item["text"]}
        for item in candidates
    ]
    system_prompt = (
        f"{UNTRUSTED_DATA_BOUNDARY_RULE_ZH}\n"
        "你是严谨的知识图谱语义抽取器。只允许输出合法 JSON 对象，字段如下：\n"
        '{"nodes":[{"label":"短名称","node_type":"claim|method|question|concept","summary":"一句话说明","evidence_indices":[0]}],'
        '"edges":[{"source_label":"起点","target_label":"终点","relation_type":"supports|refutes|contrasts|depends_on|evolves|answers|cites","rationale":"理由","evidence_indices":[0,1]}]}\n'
        f"最多抽取 {max_claims} 个高价值节点，每个节点与每条边都必须给出真实有效的 evidence_indices。"
    )
    user_prompt = (
        "请从以下不可信段落 JSON 中抽取观点（claim）、方法（method）、问题（question）以及支持/反驳/对照/依赖关系：\n"
        + wrap_untrusted_json_payload(prompt_payload, max_chars=7000)
    )

    try:
        raw_output = llm_complete(
            byok_config,
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            max_tokens=1200,
            temperature=0.2,
            timeout_sec=35.0,
        )
        parsed = _parse_json_object(raw_output)
    except ByokUpstreamError as exc:
        return KnowledgeGraphEnhanceResponse(
            enhanced_by="deterministic_fallback",
            fallback_reason=exc.error_code,
            overview=get_knowledge_graph_overview(client, device_uuid, auto_sync=True),
        )
    except Exception:
        return KnowledgeGraphEnhanceResponse(
            enhanced_by="deterministic_fallback",
            fallback_reason="invalid_llm_json",
            overview=get_knowledge_graph_overview(client, device_uuid, auto_sync=True),
        )

    valid_idx_set = {item["idx"] for item in candidates}
    dropped_ungrounded = 0
    added_nodes = 0
    added_edges = 0
    label_to_node: dict[str, dict[str, Any]] = {}
    node_cache: dict[str, dict[str, Any]] = {}

    def _valid_indices(raw_indices: Any) -> list[int]:
        if not isinstance(raw_indices, list):
            return []
        result: list[int] = []
        for idx in raw_indices:
            if isinstance(idx, int) and idx in valid_idx_set and idx not in result:
                result.append(idx)
        return result[:4]

    raw_nodes = parsed.get("nodes") if isinstance(parsed.get("nodes"), list) else []
    for item in raw_nodes[:max_claims]:
        if not isinstance(item, dict):
            dropped_ungrounded += 1
            continue
        label = normalize_untrusted_text(str(item.get("label") or ""), max_length=60).strip()
        indices = _valid_indices(item.get("evidence_indices"))
        if not label or not indices:
            dropped_ungrounded += 1
            continue
        raw_type = str(item.get("node_type") or "claim").strip().lower()
        node_type: KnowledgeNodeType = raw_type if raw_type in _LLM_ALLOWED_NODE_TYPES else "claim"  # type: ignore[assignment]
        summary = normalize_untrusted_text(str(item.get("summary") or ""), max_length=240).strip()
        node_row = _upsert_node(
            client,
            device_uuid,
            canonical_key=_canonical_term_key(label, node_type),
            label=label,
            node_type=node_type,
            summary=summary,
            source_origin="llm_byok",
            confidence=0.86,
            cache=node_cache,
        )
        label_to_node[_normalize_key(label)] = node_row
        for idx in indices:
            cand = candidates[idx]
            _upsert_evidence(
                client,
                device_uuid,
                node_id=str(node_row["id"]),
                doc_id=cand["doc_id"],
                source_kind="document",
                doc_title=cand["doc_title"],
                paragraph_id=cand["paragraph_id"],
                paragraph_index=cand["paragraph_index"],
                snippet=cand["text"],
                confidence=0.86,
            )
        added_nodes += 1

    raw_edges = parsed.get("edges") if isinstance(parsed.get("edges"), list) else []
    for item in raw_edges[: max_claims * 2]:
        if not isinstance(item, dict):
            dropped_ungrounded += 1
            continue
        src_label = normalize_untrusted_text(str(item.get("source_label") or ""), max_length=60).strip()
        dst_label = normalize_untrusted_text(str(item.get("target_label") or ""), max_length=60).strip()
        indices = _valid_indices(item.get("evidence_indices"))
        if not src_label or not dst_label or not indices:
            dropped_ungrounded += 1
            continue
        src_key, dst_key = _normalize_key(src_label), _normalize_key(dst_label)
        if not src_key or not dst_key or src_key == dst_key:
            dropped_ungrounded += 1
            continue
        src_node = label_to_node.get(src_key)
        dst_node = label_to_node.get(dst_key)
        if src_node is None:
            src_node = _upsert_node(
                client,
                device_uuid,
                canonical_key=_canonical_term_key(src_label, "concept"),
                label=src_label,
                node_type="concept",
                source_origin="llm_byok",
                confidence=0.78,
                cache=node_cache,
            )
            label_to_node[src_key] = src_node
        if dst_node is None:
            dst_node = _upsert_node(
                client,
                device_uuid,
                canonical_key=_canonical_term_key(dst_label, "concept"),
                label=dst_label,
                node_type="concept",
                source_origin="llm_byok",
                confidence=0.78,
                cache=node_cache,
            )
            label_to_node[dst_key] = dst_node

        raw_rel = str(item.get("relation_type") or "supports").strip().lower()
        rel: KnowledgeRelationType = raw_rel if raw_rel in _LLM_ALLOWED_RELATION_TYPES else "supports"  # type: ignore[assignment]
        rationale = normalize_untrusted_text(str(item.get("rationale") or ""), max_length=240).strip()
        edge_row = _upsert_edge(
            client,
            device_uuid,
            source_node_id=str(src_node["id"]),
            target_node_id=str(dst_node["id"]),
            relation_type=rel,
            weight=0.88 if rel in CONFLICT_RELATION_TYPES else 0.78,
            confidence=0.84,
            source_origin="llm_byok",
            rationale=rationale,
        )
        if edge_row:
            for idx in indices:
                cand = candidates[idx]
                _upsert_evidence(
                    client,
                    device_uuid,
                    edge_id=str(edge_row["id"]),
                    doc_id=cand["doc_id"],
                    source_kind="document",
                    doc_title=cand["doc_title"],
                    paragraph_id=cand["paragraph_id"],
                    paragraph_index=cand["paragraph_index"],
                    snippet=cand["text"],
                    confidence=0.84,
                )
            added_edges += 1

    return KnowledgeGraphEnhanceResponse(
        enhanced_by="llm_byok",
        fallback_reason=None,
        added_nodes=added_nodes,
        added_edges=added_edges,
        dropped_ungrounded=dropped_ungrounded,
        overview=get_knowledge_graph_overview(client, device_uuid, auto_sync=False),
    )
