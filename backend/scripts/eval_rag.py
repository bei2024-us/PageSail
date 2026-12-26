"""Evaluate PageSail inline retrieval with legacy or golden fixtures.

Usage examples:
  .venv/bin/python scripts/eval_rag.py --dry-run
  .venv/bin/python scripts/eval_rag.py --cases tests/fixtures/golden_eval_cases.json --dry-run
  .venv/bin/python scripts/eval_rag.py --device-uuid wangshanchong
  .venv/bin/python scripts/eval_rag.py --api-base-url http://127.0.0.1:8000
"""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from collections.abc import Iterable
from dataclasses import dataclass, replace
from datetime import datetime, timezone
import json
import math
from pathlib import Path
import re
import statistics
import sys
import time
from typing import Any

import httpx


DEFAULT_CASES_PATH = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "rag_eval_cases.json"
DEFAULT_REPORT_PATH = Path(__file__).resolve().parents[1] / "reports" / "rag_eval_report.md"
DEFAULT_COMPARISON_REPORT_PATH = Path(__file__).resolve().parents[1] / "reports" / "rag_rerank_comparison.md"
BACKEND_ROOT = Path(__file__).resolve().parents[1]
ENTRY_MODES = ("shelf_term", "shelf_natural", "reader_context")
TERMS_MODES = ("without_terms", "with_terms")


@dataclass(frozen=True)
class RagEvalCase:
    id: str
    query: str
    source_type: str
    difficulty: str
    top_k: int
    expected_doc_ids: tuple[str, ...]
    evidence_keywords: tuple[str, ...]
    exclude_doc_id: str | None = None
    notes: str = ""
    category: str = ""
    expected_anchors: tuple[str, ...] = ()
    required_fact_phrases: tuple[str, ...] = ()
    should_abstain: bool = False
    entry_queries: tuple[tuple[str, str], ...] | dict[str, str] = ()
    forbidden_doc_ids: tuple[str, ...] = ()
    scope_doc_ids: tuple[str, ...] | None = None


@dataclass(frozen=True)
class ConfirmedTerm:
    left: str
    right: str
    domain: str = ""
    source_doc_id: str = ""


@dataclass(frozen=True)
class RagEvalFixture:
    cases: tuple[RagEvalCase, ...]
    version: int = 1
    description: str = ""
    docs_dir: str | None = None
    default_top_k: int = 3
    confirmed_terms: tuple[ConfirmedTerm, ...] = ()


@dataclass(frozen=True)
class TraceThresholds:
    max_latency_ms: int | None = 1500
    min_candidate_count: int = 1
    min_returned_count: int = 1
    require_rerank_applied: bool = False


@dataclass(frozen=True)
class RagEvalResult:
    case: RagEvalCase
    ok: bool
    error: str | None
    returned_doc_ids: tuple[str, ...]
    returned_chunk_ids: tuple[str, ...]
    returned_previews: tuple[str, ...]
    returned_count: int
    recall_hit: bool | None
    evidence_hit: bool | None
    matched_keywords: tuple[str, ...]
    latency_ms: int | None
    trace: dict[str, Any] | None
    trace_warnings: tuple[str, ...]
    entry_mode: str = "default"
    terms_mode: str = "without_terms"
    effective_query: str = ""
    applied_terms: tuple[str, ...] = ()
    anchor_hit: bool | None = None
    fact_hit: bool | None = None
    matched_fact_phrases: tuple[str, ...] = ()
    forbidden_hit: bool = False
    abstention_pass: bool | None = None
    strict_pass: bool | None = None
    top_hit_rank: int | None = None


def _as_str_list(value: Any) -> tuple[str, ...]:
    if not isinstance(value, list):
        return ()
    return tuple(str(item).strip() for item in value if str(item).strip())


def load_cases(path: Path) -> tuple[RagEvalCase, ...]:
    return load_fixture(path).cases


def load_fixture(path: Path) -> RagEvalFixture:
    payload = json.loads(path.read_text(encoding="utf-8"))
    default_top_k = int(payload.get("default_top_k") or 3)
    raw_cases = payload.get("cases")
    if not isinstance(raw_cases, list):
        raise ValueError("RAG eval fixture must contain a cases list")

    cases: list[RagEvalCase] = []
    seen_ids: set[str] = set()
    for raw in raw_cases:
        if not isinstance(raw, dict):
            raise ValueError("Each RAG eval case must be an object")
        case_id = str(raw.get("id", "")).strip()
        query = str(raw.get("query", "")).strip()
        if not case_id:
            raise ValueError("RAG eval case id is required")
        if case_id in seen_ids:
            raise ValueError(f"Duplicate RAG eval case id: {case_id}")
        if not query:
            raise ValueError(f"RAG eval case query is required: {case_id}")
        seen_ids.add(case_id)
        cases.append(
            RagEvalCase(
                id=case_id,
                query=query,
                source_type=str(raw.get("source_type", "unknown")).strip() or "unknown",
                difficulty=str(raw.get("difficulty", "medium")).strip() or "medium",
                top_k=int(raw.get("top_k") or default_top_k),
                expected_doc_ids=_as_str_list(raw.get("expected_doc_ids")),
                evidence_keywords=_as_str_list(raw.get("evidence_keywords")),
                exclude_doc_id=str(raw.get("exclude_doc_id")).strip()
                if raw.get("exclude_doc_id")
                else None,
                notes=str(raw.get("notes", "")).strip(),
                category=raw.get("category", ""),
                expected_anchors=_as_str_list(raw.get("expected_anchors")),
                required_fact_phrases=_as_str_list(raw.get("required_fact_phrases")),
                should_abstain=raw.get("should_abstain", False),
                entry_queries=tuple(raw.get("entry_queries", {}).items()),
                forbidden_doc_ids=_as_str_list(raw.get("forbidden_doc_ids")),
                scope_doc_ids=_as_str_list(raw["scope_doc_ids"]) if raw.get("scope_doc_ids") is not None else None,
            )
        )
    return RagEvalFixture(
        cases=tuple(cases), version=payload.get("version", 1),
        description=payload.get("description", ""), docs_dir=payload.get("docs_dir"),
        default_top_k=default_top_k,
        confirmed_terms=tuple(ConfirmedTerm(**term) for term in payload.get("confirmed_terms", [])),
    )


def validate_fixture_docs(fixture: RagEvalFixture, fixture_path: Path) -> dict[str, int]:
    texts: dict[str, str] = {}
    total_bytes = 0
    if fixture.docs_dir is None:
        return {"docs_verified": 0, "total_corpus_bytes": 0}
    directory = fixture_path.parent / fixture.docs_dir
    try:
        manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
        docs = manifest.get("docs") if isinstance(manifest, dict) else manifest
        if not isinstance(docs, list) or not docs:
            raise ValueError("Expected non-empty manifest docs list")
        for doc in docs:
            doc_id = doc["doc_id"]
            data = (directory / doc["filename"]).read_bytes()
            text = data.decode().casefold()
            if not doc_id or doc_id in texts or not text.strip():
                raise ValueError(f"Duplicate id or empty document: {doc_id}")
            for anchor in doc["anchors"]:
                if not anchor.strip() or anchor.casefold() not in text:
                    raise ValueError(f"{doc_id}: missing manifest anchor {anchor!r}")
            texts[doc_id] = text
            total_bytes += len(data)
    except (OSError, KeyError, TypeError) as exc:
        raise ValueError(f"Invalid corpus in {directory}: {exc}") from exc

    for case in fixture.cases:
        for doc_id in (*case.expected_doc_ids, *case.forbidden_doc_ids, *(case.scope_doc_ids or ())):
            if doc_id not in texts:
                raise ValueError(f"{case.id}: unknown document {doc_id}")
        for phrase in (*case.expected_anchors, *case.required_fact_phrases):
            if not any(phrase.casefold() in texts[key] for key in case.expected_doc_ids):
                raise ValueError(f"{case.id}: missing target anchor or fact {phrase!r}")
        for phrase in case.required_fact_phrases:
            if any(phrase.casefold() in texts[key] for key in case.forbidden_doc_ids):
                raise ValueError(f"{case.id}: fact leaked into forbidden document: {phrase!r}")
    for term in fixture.confirmed_terms:
        if term.source_doc_id and term.source_doc_id not in texts:
            raise ValueError(f"Unknown term source: {term.source_doc_id}")
    return {"docs_verified": len(texts), "total_corpus_bytes": total_bytes}


def _contains_term(query: str, term: str) -> bool:
    if term.isascii():
        return bool(re.search(rf"(?<![A-Za-z0-9_]){re.escape(term)}(?![A-Za-z0-9_])", query, re.I | re.ASCII))
    return term.casefold() in query.casefold()


def resolve_case_query(
    case: RagEvalCase, *, entry_mode: str = "default", terms_mode: str = "without_terms",
    confirmed_terms: tuple[ConfirmedTerm, ...] = (),
) -> tuple[str, tuple[str, ...]]:
    query = case.query if entry_mode == "default" else dict(case.entry_queries).get(entry_mode, case.query)
    if terms_mode == "without_terms":
        return query, ()
    if terms_mode != "with_terms":
        raise ValueError(f"Unknown terms mode: {terms_mode}")
    additions: list[str] = []
    for term in confirmed_terms:
        for source, target in ((term.left, term.right), (term.right, term.left)):
            if source and target and _contains_term(query, source) and not _contains_term(query, target):
                if target not in additions:
                    additions.append(target)
    return " ".join([query, *additions]), tuple(additions)


def summarize_cases(cases: tuple[RagEvalCase, ...]) -> dict[str, Any]:
    by_type: dict[str, int] = {}
    by_difficulty: dict[str, int] = {}
    recall_evaluable = 0
    evidence_evaluable = 0
    for case in cases:
        by_type[case.source_type] = by_type.get(case.source_type, 0) + 1
        by_difficulty[case.difficulty] = by_difficulty.get(case.difficulty, 0) + 1
        if case.expected_doc_ids:
            recall_evaluable += 1
        if case.evidence_keywords:
            evidence_evaluable += 1
    return {
        "total": len(cases),
        "by_type": dict(sorted(by_type.items())),
        "by_difficulty": dict(sorted(by_difficulty.items())),
        "recall_evaluable": recall_evaluable,
        "evidence_evaluable": evidence_evaluable,
        "by_category": dict(Counter(case.category for case in cases if case.category)),
        "positive_cases": sum(not case.should_abstain for case in cases),
        "negative_cases": sum(case.should_abstain for case in cases),
        "entry_modes": sorted({mode for case in cases for mode in dict(case.entry_queries)}),
    }


def _normalize_text(value: str) -> str:
    return value.casefold()


def _bool_from_trace(trace: dict[str, Any], key: str) -> bool:
    return bool(trace.get(key))


def _int_from_trace(trace: dict[str, Any], key: str) -> int | None:
    value = trace.get(key)
    if isinstance(value, int | float):
        return int(value)
    return None


def _extract_hits(response_payload: dict[str, Any]) -> list[dict[str, Any]]:
    hits = response_payload.get("hits")
    if not isinstance(hits, list) or any(not isinstance(hit, dict) for hit in hits):
        raise ValueError("Malformed hits payload: expected list of objects")
    return hits


def collect_trace_warnings(
    *,
    trace: dict[str, Any] | None,
    returned_count: int,
    thresholds: TraceThresholds | None,
    should_abstain: bool = False,
) -> tuple[str, ...]:
    if thresholds is None:
        return ()
    if trace is None:
        return ("missing trace",)

    warnings: list[str] = []
    latency_ms = _int_from_trace(trace, "latency_ms")
    candidate_count = _int_from_trace(trace, "candidate_count")
    trace_returned_count = _int_from_trace(trace, "returned_count")

    if thresholds.max_latency_ms is not None and latency_ms is not None and latency_ms > thresholds.max_latency_ms:
        warnings.append(f"latency_ms {latency_ms} > {thresholds.max_latency_ms}")
    if not (should_abstain and returned_count == 0):
        if candidate_count is not None and candidate_count < thresholds.min_candidate_count:
            warnings.append(f"candidate_count {candidate_count} < {thresholds.min_candidate_count}")
        if returned_count < thresholds.min_returned_count:
            warnings.append(f"returned_count {returned_count} < {thresholds.min_returned_count}")
    if trace_returned_count is not None and trace_returned_count != returned_count:
        warnings.append(f"trace returned_count {trace_returned_count} != hits {returned_count}")
    if trace.get("rerank_error"):
        warnings.append(f"rerank_error: {trace['rerank_error']}")
    if (
        thresholds.require_rerank_applied
        and _bool_from_trace(trace, "rerank_enabled")
        and (candidate_count or 0) > 1
        and not _bool_from_trace(trace, "rerank_applied")
    ):
        warnings.append("rerank enabled but not applied")
    return tuple(warnings)


def _matches_anchor(hit: dict[str, Any], anchor: str) -> bool:
    needle = anchor.casefold()
    ids = ("stable_paragraph_id", "anchor_id", "parent_chunk_id", "chunk_id")
    return any(needle == str(hit.get(key) or "").casefold() for key in ids) or any(
        needle in str(hit.get(key) or "").casefold() for key in ("section_title", "heading", "content")
    )


def evaluate_response(
    case: RagEvalCase,
    response_payload: dict[str, Any],
    fallback_latency_ms: int | None = None,
    thresholds: TraceThresholds | None = None,
    *,
    entry_mode: str = "default",
    terms_mode: str = "without_terms",
    effective_query: str | None = None,
    applied_terms: tuple[str, ...] = (),
) -> RagEvalResult:
    hits = _extract_hits(response_payload)
    returned_doc_ids = tuple(str(hit.get("doc_id", "")).strip() for hit in hits if str(hit.get("doc_id", "")).strip())
    returned_chunk_ids = tuple(
        str(hit.get("chunk_id", "")).strip() for hit in hits if str(hit.get("chunk_id", "")).strip()
    )
    returned_previews = tuple(_preview_text(str(hit.get("content", ""))) for hit in hits)
    expected_doc_ids = set(case.expected_doc_ids)
    targets = [
        (rank, hit) for rank, hit in enumerate(hits, 1)
        if str(hit.get("doc_id", "")).strip() in expected_doc_ids
    ]
    recall_hit = bool(targets) if expected_doc_ids else None
    anchor_hit = None
    if case.expected_anchors:
        anchor_hit = any(_matches_anchor(hit, anchor) for _, hit in targets for anchor in case.expected_anchors)
    contents = [str(hit.get("content") or "").casefold() for _, hit in targets]
    matched_facts = tuple(
        phrase for phrase in case.required_fact_phrases if any(phrase.casefold() in text for text in contents)
    )
    fact_hit = matched_facts == case.required_fact_phrases if case.required_fact_phrases else None
    forbidden_hit = bool(set(case.forbidden_doc_ids).intersection(returned_doc_ids))
    abstention_pass = not hits if case.should_abstain else None
    strict_pass = abstention_pass
    checks = (recall_hit, anchor_hit, fact_hit)
    if not case.should_abstain and (case.forbidden_doc_ids or any(check is not None for check in checks)):
        strict_pass = False not in checks and not forbidden_hit

    combined_content = "\n".join(str(hit.get("content", "")) for hit in hits)
    normalized_content = _normalize_text(combined_content)
    matched_keywords = tuple(
        keyword for keyword in case.evidence_keywords if _normalize_text(keyword) in normalized_content
    )
    evidence_hit = bool(matched_keywords) if case.evidence_keywords else None

    trace = response_payload.get("trace") if isinstance(response_payload.get("trace"), dict) else None
    trace_latency = trace.get("latency_ms") if trace else None
    latency_ms = int(trace_latency) if isinstance(trace_latency, int | float) else fallback_latency_ms
    trace_warnings = collect_trace_warnings(
        trace=trace,
        returned_count=len(hits),
        thresholds=thresholds,
        should_abstain=case.should_abstain,
    )
    return RagEvalResult(
        case=case,
        ok=True,
        error=None,
        returned_doc_ids=returned_doc_ids,
        returned_chunk_ids=returned_chunk_ids,
        returned_previews=returned_previews,
        returned_count=len(hits),
        recall_hit=recall_hit,
        evidence_hit=evidence_hit,
        matched_keywords=matched_keywords,
        latency_ms=latency_ms,
        trace=trace,
        trace_warnings=trace_warnings,
        entry_mode=entry_mode,
        terms_mode=terms_mode,
        effective_query=effective_query if effective_query is not None else case.query,
        applied_terms=applied_terms,
        top_hit_rank=targets[0][0] if targets else None,
        anchor_hit=anchor_hit,
        fact_hit=fact_hit,
        matched_fact_phrases=matched_facts,
        forbidden_hit=forbidden_hit,
        abstention_pass=abstention_pass,
        strict_pass=strict_pass,
    )


def build_error_result(case: RagEvalCase, error: str) -> RagEvalResult:
    return RagEvalResult(
        case=case,
        ok=False,
        error=error,
        returned_doc_ids=(),
        returned_chunk_ids=(),
        returned_previews=(),
        returned_count=0,
        recall_hit=None,
        evidence_hit=None,
        matched_keywords=(),
        latency_ms=None,
        trace=None,
        trace_warnings=(),
    )


def ndcg_at_k(retrieved_ids: Iterable[str], relevant_ids: Iterable[str], k: int) -> float:
    """Binary relevance at document level; repeated chunks consume no extra ranks."""
    relevant = set(relevant_ids)
    if k <= 0 or not relevant:
        return 0.0
    ranking = list(dict.fromkeys(retrieved_ids))[:k]
    dcg = sum(1 / math.log2(i + 2) for i, doc_id in enumerate(ranking) if doc_id in relevant)
    ideal = sum(1 / math.log2(i + 2) for i in range(min(k, len(relevant))))
    return dcg / ideal


def compute_metrics(results: tuple[RagEvalResult, ...]) -> dict[str, Any]:
    groups = defaultdict(list)
    for result in results:
        if result.case.category:
            groups[result.case.category].append(result)
    return {**_metrics(results), "by_category": {key: _metrics(tuple(rows)) for key, rows in groups.items()}}


def _metrics(results: tuple[RagEvalResult, ...]) -> dict[str, Any]:
    completed = [result for result in results if result.ok]
    recall_results = [result for result in completed if result.recall_hit is not None]
    ndcgs = [ndcg_at_k(r.returned_doc_ids, r.case.expected_doc_ids, r.case.top_k) for r in recall_results]
    traces = [r.trace for r in completed if r.trace is not None]
    fusion_methods = Counter(t.get("fusion_method") or "vector_only" for t in traces)
    evidence_results = [result for result in completed if result.evidence_hit is not None]
    latencies = [result.latency_ms for result in completed if result.latency_ms is not None]
    returned_counts = [result.returned_count for result in completed]
    trace_warning_count = sum(len(result.trace_warnings) for result in completed)
    trace_warning_cases = sum(1 for result in completed if result.trace_warnings)
    rerank_applied_cases = sum(
        1 for result in completed if result.trace and bool(result.trace.get("rerank_applied"))
    )
    metrics = {}
    for name, field, count, rate in (
        ("anchor", "anchor_hit", "anchor_hits", "anchor_hit_at_k"),
        ("fact", "fact_hit", "fact_hits", "fact_hit_at_k"),
        ("abstention", "abstention_pass", "abstention_passes", "abstention_rate"),
        ("strict", "strict_pass", "strict_passes", "strict_pass_rate"),
    ):
        values = [getattr(result, field) for result in completed if getattr(result, field) is not None]
        metrics[f"{name}_evaluable"] = len(values)
        metrics[count] = sum(values)
        metrics[rate] = _safe_ratio(sum(values), len(values))
    false_positives = metrics["abstention_evaluable"] - metrics["abstention_passes"]
    return {
        **metrics,
        "false_positive_count": false_positives,
        "false_positive_rate": _safe_ratio(false_positives, metrics["abstention_evaluable"]),
        "mrr": _safe_ratio(sum(1 / r.top_hit_rank for r in recall_results if r.top_hit_rank), len(recall_results)),
        "mean_ndcg_at_k": _safe_ratio(sum(ndcgs), len(ndcgs)),
        "hybrid_lexical_applied_rate": _safe_ratio(
            sum(_bool_from_trace(t, "hybrid_lexical_applied") for t in traces), len(traces),
        ),
        "fusion_method_counts": dict(fusion_methods),
        "avg_lexical_candidate_count": _safe_ratio(
            sum(_int_from_trace(t, "lexical_candidate_count") or 0 for t in traces), len(traces),
        ),
        "total_cases": len(results),
        "completed_cases": len(completed),
        "failed_requests": len(results) - len(completed),
        "recall_evaluable": len(recall_results),
        "recall_hits": sum(1 for result in recall_results if result.recall_hit),
        "recall_at_k": _safe_ratio(sum(1 for result in recall_results if result.recall_hit), len(recall_results)),
        "evidence_evaluable": len(evidence_results),
        "evidence_hits": sum(1 for result in evidence_results if result.evidence_hit),
        "evidence_hit_at_k": _safe_ratio(
            sum(1 for result in evidence_results if result.evidence_hit),
            len(evidence_results),
        ),
        "avg_latency_ms": round(statistics.mean(latencies), 2) if latencies else None,
        "avg_returned_count": round(statistics.mean(returned_counts), 2) if returned_counts else None,
        "trace_warning_cases": trace_warning_cases,
        "trace_warning_count": trace_warning_count,
        "rerank_applied_cases": rerank_applied_cases,
    }


def _safe_ratio(numerator: float, denominator: int) -> float | None:
    if denominator == 0:
        return None
    return round(numerator / denominator, 4)


def _format_metric(value: Any) -> str:
    if value is None:
        return "N/A"
    if isinstance(value, float):
        return f"{value:.2%}" if value <= 1 else f"{value:.2f}"
    return str(value)


def _request_payload(
    case: RagEvalCase, effective_query: str | None, entry_mode: str, terms_mode: str,
    confirmed_terms: tuple[ConfirmedTerm, ...],
) -> dict[str, Any]:
    if effective_query is None:
        effective_query, _ = resolve_case_query(
            case, entry_mode=entry_mode, terms_mode=terms_mode, confirmed_terms=confirmed_terms,
        )
    payload: dict[str, Any] = {"current_text": effective_query, "top_k": case.top_k}
    if case.exclude_doc_id:
        payload["exclude_doc_id"] = case.exclude_doc_id
    if case.scope_doc_ids is not None:
        payload["scope_doc_ids"] = list(case.scope_doc_ids)
    return payload


def call_inline_rag_with_httpx(
    *,
    api_base_url: str,
    case: RagEvalCase,
    device_uuid: str,
    timeout: float,
    entry_mode: str = "default",
    terms_mode: str = "without_terms",
    confirmed_terms: tuple[ConfirmedTerm, ...] = (),
    effective_query: str | None = None,
) -> dict[str, Any]:
    payload = _request_payload(case, effective_query, entry_mode, terms_mode, confirmed_terms)
    with httpx.Client(base_url=api_base_url.rstrip("/"), timeout=timeout) as client:
        response = client.post(
            "/api/v1/rag/inline",
            json=payload,
            headers={"X-Device-UUID": device_uuid},
        )
        response.raise_for_status()
        return response.json()


def call_inline_rag_with_testclient(
    *,
    case: RagEvalCase,
    device_uuid: str,
    rerank_enabled: bool | None = None,
    entry_mode: str = "default",
    terms_mode: str = "without_terms",
    confirmed_terms: tuple[ConfirmedTerm, ...] = (),
    effective_query: str | None = None,
) -> dict[str, Any]:
    if str(BACKEND_ROOT) not in sys.path:
        sys.path.insert(0, str(BACKEND_ROOT))

    from fastapi.testclient import TestClient
    from app.api.v1 import rag as rag_api
    from main import app

    payload = _request_payload(case, effective_query, entry_mode, terms_mode, confirmed_terms)
    original_rerank_enabled = rag_api.settings.rag_rerank_enabled
    if rerank_enabled is not None:
        rag_api.settings.rag_rerank_enabled = rerank_enabled
    try:
        with TestClient(app) as client:
            response = client.post(
                "/api/v1/rag/inline",
                json=payload,
                headers={"X-Device-UUID": device_uuid},
            )
            response.raise_for_status()
            return response.json()
    finally:
        rag_api.settings.rag_rerank_enabled = original_rerank_enabled


def run_evaluation(
    cases: tuple[RagEvalCase, ...],
    *,
    device_uuid: str,
    api_base_url: str | None,
    timeout: float,
    limit: int | None = None,
    thresholds: TraceThresholds | None = None,
    rerank_enabled: bool | None = None,
    entry_mode: str = "default",
    terms_mode: str = "without_terms",
    confirmed_terms: tuple[ConfirmedTerm, ...] = (),
) -> tuple[RagEvalResult, ...]:
    selected_cases = cases[:limit] if limit else cases
    results: list[RagEvalResult] = []
    for case in selected_cases:
        query, additions = resolve_case_query(
            case, entry_mode=entry_mode, terms_mode=terms_mode, confirmed_terms=confirmed_terms,
        )
        started_at = time.perf_counter()
        try:
            payload = (
                call_inline_rag_with_httpx(
                    api_base_url=api_base_url,
                    case=case,
                    effective_query=query,
                    device_uuid=device_uuid,
                    timeout=timeout,
                )
                if api_base_url
                else call_inline_rag_with_testclient(
                    case=case,
                    effective_query=query,
                    device_uuid=device_uuid,
                    rerank_enabled=rerank_enabled,
                )
            )
            elapsed_ms = max(0, round((time.perf_counter() - started_at) * 1000))
            result = evaluate_response(case, payload, fallback_latency_ms=elapsed_ms, thresholds=thresholds)
        except Exception as exc:
            result = build_error_result(case, str(exc))
        results.append(replace(
            result, entry_mode=entry_mode, terms_mode=terms_mode, effective_query=query, applied_terms=additions,
        ))
    return tuple(results)


def _hybrid_report_lines(metrics: dict[str, Any]) -> list[str]:
    return [
        f"- Mean nDCG@K: {metrics['mean_ndcg_at_k']}",
        f"- Hybrid lexical applied rate: {_format_metric(metrics['hybrid_lexical_applied_rate'])}",
        f"- Fusion method counts: {json.dumps(metrics['fusion_method_counts'], sort_keys=True)}",
        f"- Average lexical candidate count: {metrics['avg_lexical_candidate_count']}",
    ]


def build_markdown_report(results: tuple[RagEvalResult, ...], *, device_uuid: str) -> str:
    metrics = compute_metrics(results)
    generated_at = datetime.now(timezone.utc).isoformat()
    lines = [
        "# RAG Evaluation Report",
        "",
        f"- Generated at: `{generated_at}`",
        f"- Device UUID: `{device_uuid}`",
        f"- Total cases: {metrics['total_cases']}",
        f"- Completed cases: {metrics['completed_cases']}",
        f"- Failed requests: {metrics['failed_requests']}",
        f"- Recall@K: {_format_metric(metrics['recall_at_k'])} ({metrics['recall_hits']}/{metrics['recall_evaluable']})",
        f"- EvidenceHit@K: {_format_metric(metrics['evidence_hit_at_k'])} ({metrics['evidence_hits']}/{metrics['evidence_evaluable']})",
        f"- Anchor@K: {_format_metric(metrics['anchor_hit_at_k'])}",
        f"- Fact@K: {_format_metric(metrics['fact_hit_at_k'])}",
        f"- Abstention: {_format_metric(metrics['abstention_rate'])}",
        f"- False positives: {metrics['false_positive_count']}/{metrics['abstention_evaluable']}",
        f"- Strict pass: {_format_metric(metrics['strict_pass_rate'])}",
        f"- MRR: {metrics['mrr']}",
        *_hybrid_report_lines(metrics),
        f"- Average latency ms: {_format_metric(metrics['avg_latency_ms'])}",
        f"- Average returned count: {_format_metric(metrics['avg_returned_count'])}",
        f"- Rerank applied cases: {metrics['rerank_applied_cases']}/{metrics['completed_cases']}",
        f"- Trace warning cases: {metrics['trace_warning_cases']} ({metrics['trace_warning_count']} warnings)",
        "",
        "## Case Results",
        "",
        "| Case | Type | Difficulty | Returned | Recall | Evidence | Latency | Trace Warnings | Notes |",
        "|---|---|---|---:|---|---|---:|---|---|",
    ]
    for result in results:
        recall = "N/A" if result.recall_hit is None else ("pass" if result.recall_hit else "miss")
        evidence = "N/A" if result.evidence_hit is None else ("pass" if result.evidence_hit else "miss")
        latency = "N/A" if result.latency_ms is None else str(result.latency_ms)
        notes = result.error or ", ".join(result.matched_keywords) or result.case.notes
        lines.append(
            "| {case_id} | {source_type} | {difficulty} | {returned} | {recall} | {evidence} | {latency} | {warnings} | {notes} |".format(
                case_id=_escape_table(result.case.id),
                source_type=_escape_table(result.case.source_type),
                difficulty=_escape_table(result.case.difficulty),
                returned=result.returned_count,
                recall=recall,
                evidence=evidence,
                latency=latency,
                warnings=_escape_table("; ".join(result.trace_warnings) or "none"),
                notes=_escape_table(notes),
            )
        )

    if results:
        lines.extend(["", f"## Judgments: {results[0].entry_mode} / {results[0].terms_mode}", "",
                      "| Case | Effective query | Added terms | Rank | Anchor | Fact | Forbidden | Abstention | Strict |",
                      "|---|---|---|---:|---|---|---|---|---|"])
        for row in results:
            cells = (row.case.id, row.effective_query or row.case.query, ", ".join(row.applied_terms),
                     row.top_hit_rank, row.anchor_hit, row.fact_hit, row.forbidden_hit,
                     row.abstention_pass, row.strict_pass)
            lines.append("| " + " | ".join(_escape_table(_format_metric(value)) for value in cells) + " |")

    misses = [
        result
        for result in results
        if result.error or result.recall_hit is False or result.evidence_hit is False or result.strict_pass is False
    ]
    lines.extend(["", "## Failed Or Missed Cases", ""])
    if not misses:
        lines.append("- None.")
    else:
        for result in misses:
            lines.append(f"### {result.case.id}")
            lines.append("")
            lines.append(f"- Query: {result.effective_query or result.case.query}")
            if result.error:
                lines.append(f"- Error: {result.error}")
            lines.append(f"- Expected doc ids: {', '.join(result.case.expected_doc_ids) or 'N/A'}")
            lines.append(f"- Evidence keywords: {', '.join(result.case.evidence_keywords) or 'N/A'}")
            lines.append(f"- Returned doc ids: {', '.join(result.returned_doc_ids) or 'N/A'}")
            lines.append(f"- Returned chunk ids: {', '.join(result.returned_chunk_ids) or 'N/A'}")
            if result.returned_previews:
                lines.append("- Returned previews:")
                for idx, preview in enumerate(result.returned_previews, start=1):
                    lines.append(f"  - {idx}. {preview}")
            lines.append("")
    warning_results = [result for result in results if result.trace_warnings]
    lines.extend(["", "## Trace Warnings", ""])
    if not warning_results:
        lines.append("- None.")
    else:
        for result in warning_results:
            lines.append(f"- `{result.case.id}`: {'; '.join(result.trace_warnings)}")
    lines.append("")
    return "\n".join(lines)


def build_matrix_markdown_report(results: tuple[RagEvalResult, ...], *, device_uuid: str) -> str:
    groups = defaultdict(list)
    for row in results:
        groups[row.entry_mode, row.terms_mode].append(row)
    lines = ["# RAG Evaluation Matrix", "",
             "| Entry | Terms | Completed | Recall@K | Anchor@K | Fact@K | False positives | Strict | MRR |",
             "|---|---|---:|---|---|---|---|---|---:|"]
    for (entry, terms), rows in groups.items():
        metrics = compute_metrics(tuple(rows))
        rates = " | ".join(_format_metric(metrics[key]) for key in (
            "recall_at_k", "anchor_hit_at_k", "fact_hit_at_k", "false_positive_rate", "strict_pass_rate",
        ))
        lines.append(f"| {entry} | {terms} | {metrics['completed_cases']}/{len(rows)} | {rates} | {metrics['mrr']} |")
    for (entry, terms), rows in groups.items():
        lines.extend(["", f"## {entry} / {terms}", "", build_markdown_report(tuple(rows), device_uuid=device_uuid)])
    return "\n".join(lines)


def _escape_table(value: str) -> str:
    return value.replace("|", "\\|").replace("\n", " ")


def _preview_text(value: str, limit: int = 160) -> str:
    compact = " ".join(value.split())
    if len(compact) <= limit:
        return compact
    return compact[: limit - 1] + "…"


def _metric_delta(enabled: Any, disabled: Any) -> str:
    if enabled is None or disabled is None:
        return "N/A"
    if isinstance(enabled, int | float) and isinstance(disabled, int | float):
        delta = enabled - disabled
        sign = "+" if delta > 0 else ""
        return f"{sign}{delta:.2%}" if abs(delta) <= 1 else f"{sign}{delta:.2f}"
    return "N/A"


def _doc_ids_for_table(result: RagEvalResult) -> str:
    return ", ".join(result.returned_doc_ids) or "N/A"


def _result_state(result: RagEvalResult) -> str:
    if not result.ok:
        return f"error={result.error}"
    recall = "N/A" if result.recall_hit is None else ("pass" if result.recall_hit else "miss")
    evidence = "N/A" if result.evidence_hit is None else ("pass" if result.evidence_hit else "miss")
    state = f"recall={recall}, evidence={evidence}"
    if result.strict_pass is not None:
        state += f", strict={result.strict_pass}, rank={result.top_hit_rank}"
    return state


def _latency_delta_pct(disabled_latency: Any, enabled_latency: Any) -> float | None:
    """返回 rerank 开启相对关闭的平均延迟变化百分比；数据缺失或基线<=0 时返回 None。"""
    if not isinstance(disabled_latency, int | float) or not isinstance(enabled_latency, int | float):
        return None
    if disabled_latency <= 0:
        return None
    return (enabled_latency - disabled_latency) / disabled_latency * 100.0


def _rerank_recommendation(disabled_metrics: dict[str, Any], enabled_metrics: dict[str, Any]) -> str:
    disabled_quality = (disabled_metrics["recall_at_k"] or 0) + (disabled_metrics["evidence_hit_at_k"] or 0)
    enabled_quality = (enabled_metrics["recall_at_k"] or 0) + (enabled_metrics["evidence_hit_at_k"] or 0)
    disabled_latency = disabled_metrics["avg_latency_ms"]
    enabled_latency = enabled_metrics["avg_latency_ms"]

    latency_pct = _latency_delta_pct(disabled_latency, enabled_latency)
    if latency_pct is None:
        latency_note = "rerank 平均延迟变化无法计算（缺少延迟数据）"
    else:
        sign = "+" if latency_pct >= 0 else ""
        latency_note = f"rerank 平均延迟 {disabled_latency:.2f}ms→{enabled_latency:.2f}ms（{sign}{latency_pct:.1f}%）"

    recall_disabled = disabled_metrics["recall_at_k"]
    evidence_disabled = disabled_metrics["evidence_hit_at_k"]
    at_ceiling = (
        recall_disabled is not None
        and recall_disabled >= 1.0
        and evidence_disabled is not None
        and evidence_disabled >= 1.0
    )
    ceiling_note = (
        "当前为天花板集（baseline Recall@K 与 EvidenceHit@K 均已 100%），"
        "rerank 质量增益不可观测，需在更难/真实语料集上复测。"
        if at_ceiling
        else ""
    )

    if enabled_quality > disabled_quality:
        return f"建议默认开启 rerank：当前样本集质量指标优于 embedding 原排序；{latency_note}。{ceiling_note}"
    if enabled_quality < disabled_quality:
        return f"建议暂缓默认开启 rerank：当前样本集质量指标低于 embedding 原排序；{latency_note}。{ceiling_note}"
    advice = (
        "建议演示默认开启、性能持续观察"
        if latency_pct is not None and latency_pct > 30.0
        else "建议默认开启 rerank：延迟处于可接受范围"
    )
    return f"{advice}：当前质量持平（Recall@K 与 EvidenceHit@K Δ=0），{latency_note}。{ceiling_note}"


def build_rerank_comparison_report(
    disabled_results: tuple[RagEvalResult, ...],
    enabled_results: tuple[RagEvalResult, ...],
    *,
    device_uuid: str,
) -> str:
    disabled_metrics = compute_metrics(disabled_results)
    enabled_metrics = compute_metrics(enabled_results)
    strict_fixture = any(
        row.case.expected_anchors or row.case.required_fact_phrases or row.case.should_abstain
        or row.case.forbidden_doc_ids for row in disabled_results
    )
    recommendation = (
        "按严格通过率、负例误报和延迟联合复核；请求失败不计为拒答。"
        if strict_fixture else _rerank_recommendation(disabled_metrics, enabled_metrics)
    )
    generated_at = datetime.now(timezone.utc).isoformat()
    lines = [
        "# RAG Rerank Comparison Report",
        "",
        f"- Generated at: `{generated_at}`",
        f"- Device UUID: `{device_uuid}`",
        f"- Recommendation: {recommendation}",
        "",
        "## Summary",
        "",
        "| Mode | Completed | Failed | Recall@K | EvidenceHit@K | Avg latency ms | Avg returned | Rerank applied | Trace warnings |",
        "|---|---:|---:|---|---|---:|---:|---:|---:|",
    ]
    for label, metrics in (("rerank off", disabled_metrics), ("rerank on", enabled_metrics)):
        lines.append(
            "| {label} | {completed} | {failed} | {recall} | {evidence} | {latency} | {returned} | {applied} | {warnings} |".format(
                label=label,
                completed=metrics["completed_cases"],
                failed=metrics["failed_requests"],
                recall=_format_metric(metrics["recall_at_k"]),
                evidence=_format_metric(metrics["evidence_hit_at_k"]),
                latency=_format_metric(metrics["avg_latency_ms"]),
                returned=_format_metric(metrics["avg_returned_count"]),
                applied=metrics["rerank_applied_cases"],
                warnings=metrics["trace_warning_count"],
            )
        )
    for label, metrics in (("rerank off", disabled_metrics), ("rerank on", enabled_metrics)):
        lines.extend(["", f"### {label}", "", *_hybrid_report_lines(metrics)])
    if strict_fixture:
        lines.extend(["", "| Mode | Anchor@K | Fact@K | Strict | False positives | MRR |",
                      "|---|---|---|---|---|---:|"])
        for label, metrics in (("rerank off", disabled_metrics), ("rerank on", enabled_metrics)):
            lines.append(
                f"| {label} | {_format_metric(metrics['anchor_hit_at_k'])} | {_format_metric(metrics['fact_hit_at_k'])} "
                f"| {_format_metric(metrics['strict_pass_rate'])} | {_format_metric(metrics['false_positive_rate'])} "
                f"| {_format_metric(metrics['mrr'])} |"
            )
    lines.extend(
        [
            "",
            "## Delta",
            "",
            f"- Recall@K delta: {_metric_delta(enabled_metrics['recall_at_k'], disabled_metrics['recall_at_k'])}",
            f"- EvidenceHit@K delta: {_metric_delta(enabled_metrics['evidence_hit_at_k'], disabled_metrics['evidence_hit_at_k'])}",
            f"- Average latency delta ms: {_metric_delta(enabled_metrics['avg_latency_ms'], disabled_metrics['avg_latency_ms'])}",
            f"- Trace warning delta: {enabled_metrics['trace_warning_count'] - disabled_metrics['trace_warning_count']}",
            "",
            "## Case Comparison",
            "",
            "| Case | Off state | On state | Off latency | On latency | Off docs | On docs |",
            "|---|---|---|---:|---:|---|---|",
        ]
    )

    disabled_by_id = {result.case.id: result for result in disabled_results}
    enabled_by_id = {result.case.id: result for result in enabled_results}
    for case_id in disabled_by_id:
        off = disabled_by_id[case_id]
        on = enabled_by_id.get(case_id)
        if on is None:
            continue
        lines.append(
            "| {case_id} | {off_state} | {on_state} | {off_latency} | {on_latency} | {off_docs} | {on_docs} |".format(
                case_id=_escape_table(case_id),
                off_state=_escape_table(_result_state(off)),
                on_state=_escape_table(_result_state(on)),
                off_latency=_format_metric(off.latency_ms),
                on_latency=_format_metric(on.latency_ms),
                off_docs=_escape_table(_doc_ids_for_table(off)),
                on_docs=_escape_table(_doc_ids_for_table(on)),
            )
        )
    lines.append("")
    return "\n".join(lines)


def print_dry_run(
    cases: tuple[RagEvalCase, ...], *, confirmed_terms: int = 0, docs_verified: int = 0, total_corpus_bytes: int = 0,
) -> None:
    summary = summarize_cases(cases)
    print(f"[DRY_RUN] total={summary['total']}")
    print(f"[DRY_RUN] by_type={json.dumps(summary['by_type'], ensure_ascii=False, sort_keys=True)}")
    print(f"[DRY_RUN] by_difficulty={json.dumps(summary['by_difficulty'], ensure_ascii=False, sort_keys=True)}")
    print(f"[DRY_RUN] recall_evaluable={summary['recall_evaluable']}")
    print(f"[DRY_RUN] evidence_evaluable={summary['evidence_evaluable']}")

    for key in ("by_category", "positive_cases", "negative_cases", "entry_modes"):
        print(f"[DRY_RUN] {key}={json.dumps(summary[key], ensure_ascii=False, sort_keys=True)}")
    print(f"[DRY_RUN] confirmed_terms={confirmed_terms}")
    print(f"[DRY_RUN] docs_verified={docs_verified}")
    print(f"[DRY_RUN] total_corpus_bytes={total_corpus_bytes}")


def print_metrics(metrics: dict[str, Any]) -> None:
    print(f"[RAG_EVAL] total_cases={metrics['total_cases']}")
    print(f"[RAG_EVAL] completed_cases={metrics['completed_cases']}")
    print(f"[RAG_EVAL] failed_requests={metrics['failed_requests']}")
    print(
        "[RAG_EVAL] Recall@K={value} ({hits}/{total})".format(
            value=_format_metric(metrics["recall_at_k"]),
            hits=metrics["recall_hits"],
            total=metrics["recall_evaluable"],
        )
    )
    print(
        "[RAG_EVAL] EvidenceHit@K={value} ({hits}/{total})".format(
            value=_format_metric(metrics["evidence_hit_at_k"]),
            hits=metrics["evidence_hits"],
            total=metrics["evidence_evaluable"],
        )
    )
    for key in ("anchor_hit_at_k", "fact_hit_at_k", "abstention_rate", "false_positive_rate", "strict_pass_rate",
                "mrr", "mean_ndcg_at_k", "hybrid_lexical_applied_rate", "fusion_method_counts",
                "avg_lexical_candidate_count"):
        print(f"[RAG_EVAL] {key}={metrics[key]}")
    print(f"[RAG_EVAL] avg_latency_ms={_format_metric(metrics['avg_latency_ms'])}")
    print(f"[RAG_EVAL] avg_returned_count={_format_metric(metrics['avg_returned_count'])}")
    print(f"[RAG_EVAL] rerank_applied_cases={metrics['rerank_applied_cases']}/{metrics['completed_cases']}")
    print(
        "[RAG_EVAL] trace_warning_cases={cases} trace_warning_count={count}".format(
            cases=metrics["trace_warning_cases"],
            count=metrics["trace_warning_count"],
        )
    )


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Evaluate ReadVerse inline RAG retrieval.")
    parser.add_argument("--cases", type=Path, default=DEFAULT_CASES_PATH, help="RAG eval fixture JSON path.")
    parser.add_argument("--device-uuid", default="wangshanchong", help="Device UUID used by RAG sandbox filter.")
    parser.add_argument("--api-base-url", default=None, help="Optional running API base URL. Defaults to TestClient.")
    parser.add_argument("--report", type=Path, default=DEFAULT_REPORT_PATH, help="Markdown report output path.")
    parser.add_argument(
        "--comparison-report",
        type=Path,
        default=DEFAULT_COMPARISON_REPORT_PATH,
        help="Markdown output path for --compare-rerank.",
    )
    parser.add_argument("--timeout", type=float, default=30.0, help="HTTP timeout in seconds when api-base-url is used.")
    parser.add_argument("--limit", type=int, default=None, help="Evaluate only the first N cases.")
    parser.add_argument(
        "--rerank-mode",
        choices=("current", "on", "off"),
        default="current",
        help="Override local TestClient rerank setting for a single evaluation.",
    )
    parser.add_argument(
        "--compare-rerank",
        action="store_true",
        help="Run the same fixture twice with rerank off/on and write a comparison report.",
    )
    parser.add_argument(
        "--max-latency-ms",
        type=int,
        default=1500,
        help="Warn when trace latency exceeds this value. Use 0 to disable.",
    )
    parser.add_argument(
        "--min-candidate-count",
        type=int,
        default=1,
        help="Warn when trace candidate_count is lower than this value.",
    )
    parser.add_argument(
        "--min-returned-count",
        type=int,
        default=1,
        help="Warn when returned hits are lower than this value.",
    )
    parser.add_argument(
        "--require-rerank-applied",
        action="store_true",
        help="Warn when rerank is enabled with multiple candidates but was not applied.",
    )
    parser.add_argument("--entry-mode", choices=("default", *ENTRY_MODES, "all"), default="default")
    parser.add_argument("--terms-mode", choices=(*TERMS_MODES, "both"), default="without_terms")
    parser.add_argument("--min-recall", type=float, help="Minimum Recall@K per run (0–1).")
    parser.add_argument("--max-fp-rate", type=float, help="Maximum false positive rate per run (0–1).")
    parser.add_argument("--min-strict-pass", type=float, help="Minimum strict pass rate per run (0–1).")
    parser.add_argument("--dry-run", action="store_true", help="Only validate and summarize the fixture.")
    return parser.parse_args(argv)


def _rerank_override_from_mode(mode: str) -> bool | None:
    if mode == "on":
        return True
    if mode == "off":
        return False
    return None


def _thresholds_from_args(args: argparse.Namespace) -> TraceThresholds:
    return TraceThresholds(
        max_latency_ms=args.max_latency_ms if args.max_latency_ms > 0 else None,
        min_candidate_count=max(0, args.min_candidate_count),
        min_returned_count=max(0, args.min_returned_count),
        require_rerank_applied=args.require_rerank_applied,
    )


def _gate_failures(metrics: dict[str, Any], args: argparse.Namespace) -> list[str]:
    # Report rates are rounded to four decimals; compare the actual fractions for CI.
    failures = []
    gates_enabled = any(
        threshold is not None
        for threshold in (args.min_recall, args.max_fp_rate, args.min_strict_pass)
    )
    if gates_enabled and metrics["failed_requests"] > 0:
        failures.append(f"failed_requests={metrics['failed_requests']} > 0")
    for name, count, total, threshold, minimum in (
        ("recall_at_k", "recall_hits", "recall_evaluable", args.min_recall, True),
        ("false_positive_rate", "false_positive_count", "abstention_evaluable", args.max_fp_rate, False),
        ("strict_pass_rate", "strict_passes", "strict_evaluable", args.min_strict_pass, True),
    ):
        if threshold is None:
            continue
        if not metrics[total]:
            failures.append(
                f"{name} has 0 evaluable cases (failed_requests={metrics['failed_requests']})"
            )
            continue
        value = metrics[count] / metrics[total]
        breached = value < threshold if minimum else value > threshold
        if breached:
            failures.append(f"{name}={value} {'<' if minimum else '>'} {threshold}")
    return failures


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv or sys.argv[1:])
    fixture = load_fixture(args.cases)
    verified = validate_fixture_docs(fixture, args.cases)
    if args.dry_run:
        print_dry_run(fixture.cases, confirmed_terms=len(fixture.confirmed_terms), **verified)
        return 0
    thresholds = _thresholds_from_args(args)
    if args.api_base_url and args.rerank_mode != "current":
        print("[RAG_EVAL] --rerank-mode on/off requires local TestClient mode; omit --api-base-url.")
        return 2

    if args.compare_rerank and args.api_base_url:
        print("[RAG_EVAL] --compare-rerank requires local TestClient mode; omit --api-base-url.")
        return 2

    entries = ENTRY_MODES if args.entry_mode == "all" else (args.entry_mode,)
    modes = TERMS_MODES if args.terms_mode == "both" else (args.terms_mode,)
    reranks = (False, True) if args.compare_rerank else (_rerank_override_from_mode(args.rerank_mode),)
    reports = []
    results = []
    gate_failed = False
    for entry in entries:
        for mode in modes:
            runs = []
            for enabled in reranks:
                rows = run_evaluation(
                    fixture.cases, device_uuid=args.device_uuid, api_base_url=args.api_base_url,
                    timeout=args.timeout, limit=args.limit, thresholds=thresholds, rerank_enabled=enabled,
                    entry_mode=entry, terms_mode=mode, confirmed_terms=fixture.confirmed_terms,
                )
                print(f"[RAG_EVAL] entry={entry} terms={mode} rerank={enabled}")
                metrics = compute_metrics(rows)
                print_metrics(metrics)
                for failure in _gate_failures(metrics, args):
                    print(f"[RAG_EVAL] gate failed: {failure}")
                    gate_failed = True
                runs.append(rows)
            if args.compare_rerank:
                reports.append(f"## {entry} / {mode}")
                reports.append(build_rerank_comparison_report(*runs, device_uuid=args.device_uuid))
            else:
                results.extend(runs[0])
    if not args.compare_rerank:
        builder = build_matrix_markdown_report if len(entries) * len(modes) > 1 else build_markdown_report
        reports.append(builder(tuple(results), device_uuid=args.device_uuid))
    label = "comparison_report" if args.compare_rerank else "report"
    path = getattr(args, label)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n\n".join(reports), encoding="utf-8")
    print(f"[RAG_EVAL] {label}={path}")
    return int(gate_failed)


if __name__ == "__main__":
    raise SystemExit(main())
