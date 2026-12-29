"""Low-cost Map-Reduce document digest extraction and content-hash caching."""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
import logging
from typing import Any, Callable

from app.services.paragraph_anchors import ReaderParagraph, extract_reader_paragraphs
from app.services.podcast_llm_adapter import (
    PodcastLlmError,
    ResolvedPodcastLlm,
    complete_podcast_llm_text,
    extract_json_object,
)
from app.services.prompt_safety import (
    UNTRUSTED_DATA_BOUNDARY_RULE_ZH,
    sanitize_untrusted_audio_text,
    wrap_untrusted_json_payload,
)
from app.services.study_guide_service import build_study_materials

logger = logging.getLogger(__name__)

DIGEST_VERSION = 1
MAX_COMPRESSED_CHARS = 3500
_PER_BLOCK_TEXT_LIMIT = 320


@dataclass(frozen=True)
class DocumentDigest:
    doc_id: str
    doc_title: str
    content_hash: str
    digest_version: int
    one_liner: str
    core_claims: list[dict[str, Any]]
    key_evidence: list[dict[str, Any]]
    tensions: list[str]
    paragraph_refs: list[dict[str, Any]]
    token_estimate: int
    model_label: str
    cache_hit: bool


@dataclass(frozen=True)
class PreparedDigestMiss:
    doc_id: str
    doc_title: str
    content_hash: str
    compressed_blocks: list[dict[str, Any]]
    paragraphs: list[ReaderParagraph]


def compute_document_content_hash(title: str, raw_content: str) -> str:
    canonical = f"{(title or '').strip()}\n{(raw_content or '').strip()}"
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _estimate_tokens(text: str) -> int:
    if not text:
        return 0
    return max(1, (len(text) + 1) // 2)


def compress_document_for_digest(
    doc_id: str,
    title: str,
    raw_content: str,
    *,
    max_chars: int = MAX_COMPRESSED_CHARS,
) -> tuple[list[dict[str, Any]], list[ReaderParagraph]]:
    """Zero-cost extractive pre-compression preserving real paragraph indices and IDs."""
    _ = doc_id
    safe_title = (title or "未命名文章").strip()
    paragraphs = extract_reader_paragraphs(raw_content or "", safe_title, strip_matching_title=True)
    if not paragraphs:
        fallback_source = safe_title or "暂无正文"
        paragraphs = extract_reader_paragraphs(fallback_source, "", strip_matching_title=False)

    heading_by_anchor: dict[str, str] = {}
    skeleton_anchors: set[str] = set()
    try:
        (skeleton, _items, _prereqs), _segments = build_study_materials(safe_title, raw_content or "")
        for item in skeleton:
            anchor_id = str(item.get("anchor_id") or "").strip()
            heading = str(item.get("heading") or "").strip()
            if anchor_id:
                skeleton_anchors.add(anchor_id)
                if heading:
                    heading_by_anchor[anchor_id] = heading[:80]
    except Exception:
        logger.debug("Study guide skeleton extraction skipped for doc_id=%s", doc_id, exc_info=True)

    total = len(paragraphs)
    if total == 0:
        return [], []

    # Priority order: opening, skeleton headings, evenly-spaced middle anchors, closing.
    ordered_indices: list[int] = []
    seen_indices: set[int] = set()

    def _add(idx: int) -> None:
        if 0 <= idx < total and idx not in seen_indices:
            seen_indices.add(idx)
            ordered_indices.append(idx)

    _add(0)
    if total > 1:
        _add(1)
    for p in paragraphs:
        if p.paragraph_id in skeleton_anchors:
            _add(p.index)
    if total > 2:
        sample_target = min(total, 14)
        step = max(1, (total - 1) // max(1, sample_target - 1))
        for idx in range(0, total, step):
            _add(idx)
    _add(total - 1)

    selected_indices: list[int] = []
    budget = max(400, int(max_chars))
    used = 0
    for idx in ordered_indices:
        p = paragraphs[idx]
        snippet_text = sanitize_untrusted_audio_text(
            p.plain_text,
            fallback="",
            limit=_PER_BLOCK_TEXT_LIMIT,
        )
        if not snippet_text:
            continue
        heading = heading_by_anchor.get(p.paragraph_id, "")
        est_cost = len(snippet_text) + len(heading) + 48
        if selected_indices and used + est_cost > budget:
            continue
        if not selected_indices and est_cost > budget:
            # Ensure at least one clipped block fits inside the budget.
            used += budget
            selected_indices.append(idx)
            break
        used += est_cost
        selected_indices.append(idx)

    # Restore document reading order for clearer summarization.
    selected_indices.sort()
    compressed_blocks: list[dict[str, Any]] = []
    remaining = budget
    for idx in selected_indices:
        p = paragraphs[idx]
        heading = heading_by_anchor.get(p.paragraph_id, "")
        overhead = len(heading) + 48
        allowed_text = max(20, min(_PER_BLOCK_TEXT_LIMIT, remaining - overhead))
        text = sanitize_untrusted_audio_text(p.plain_text, fallback="", limit=allowed_text)
        if not text:
            continue
        block: dict[str, Any] = {
            "paragraph_index": p.index,
            "paragraph_id": p.paragraph_id,
            "text": text,
        }
        if heading:
            block["heading"] = heading
        compressed_blocks.append(block)
        remaining -= len(text) + overhead
        if remaining <= 60:
            break

    return compressed_blocks, paragraphs


def lookup_cached_digest(
    *,
    client,
    device_uuid: str,
    doc: dict[str, Any],
) -> DocumentDigest | None:
    doc_id = str(doc.get("id") or "").strip()
    title = str(doc.get("title") or "未命名文章")
    raw_content = str(doc.get("raw_content") or "")
    content_hash = compute_document_content_hash(title, raw_content)
    rows = (
        client.table("document_digests")
        .select("*")
        .eq("device_uuid", device_uuid)
        .eq("doc_id", doc_id)
        .eq("content_hash", content_hash)
        .eq("digest_version", DIGEST_VERSION)
        .limit(1)
        .execute()
        .data
        or []
    )
    if not rows:
        return None
    row = rows[0]
    return DocumentDigest(
        doc_id=doc_id,
        doc_title=title,
        content_hash=str(row.get("content_hash") or content_hash),
        digest_version=int(row.get("digest_version") or DIGEST_VERSION),
        one_liner=str(row.get("one_liner") or ""),
        core_claims=list(row.get("core_claims") or []) if isinstance(row.get("core_claims"), list) else [],
        key_evidence=list(row.get("key_evidence") or []) if isinstance(row.get("key_evidence"), list) else [],
        tensions=list(row.get("tensions") or []) if isinstance(row.get("tensions"), list) else [],
        paragraph_refs=list(row.get("paragraph_refs") or []) if isinstance(row.get("paragraph_refs"), list) else [],
        token_estimate=int(row.get("token_estimate") or 0),
        model_label=str(row.get("model_label") or ""),
        cache_hit=True,
    )


def prepare_digest_miss(doc: dict[str, Any], *, max_chars: int = MAX_COMPRESSED_CHARS) -> PreparedDigestMiss:
    doc_id = str(doc.get("id") or "").strip()
    title = str(doc.get("title") or "未命名文章")
    raw_content = str(doc.get("raw_content") or "")
    compressed_blocks, paragraphs = compress_document_for_digest(
        doc_id,
        title,
        raw_content,
        max_chars=max_chars,
    )
    return PreparedDigestMiss(
        doc_id=doc_id,
        doc_title=title,
        content_hash=compute_document_content_hash(title, raw_content),
        compressed_blocks=compressed_blocks,
        paragraphs=paragraphs,
    )


def _validate_and_ground_digest_json(
    parsed: dict[str, Any],
    prepared: PreparedDigestMiss,
    *,
    model_label: str,
) -> DocumentDigest | None:
    raw_one_liner = str(parsed.get("one_liner") or "").strip()
    one_liner = sanitize_untrusted_audio_text(raw_one_liner, fallback="", limit=180)
    if not one_liner:
        return None

    by_index = {p.index: p for p in prepared.paragraphs}
    candidate_indices = [
        int(b["paragraph_index"])
        for b in prepared.compressed_blocks
        if isinstance(b.get("paragraph_index"), int)
    ]
    valid_indices = set(by_index) & set(candidate_indices) if candidate_indices else set(by_index)

    def _ground_index(value: Any) -> ReaderParagraph | None:
        if isinstance(value, int) and not isinstance(value, bool) and value in valid_indices:
            return by_index[value]
        return None

    core_claims: list[dict[str, Any]] = []
    referenced_paragraphs: dict[int, ReaderParagraph] = {}
    raw_claims = parsed.get("core_claims")
    if isinstance(raw_claims, list):
        for entry in raw_claims[:5]:
            if not isinstance(entry, dict):
                continue
            claim_text = sanitize_untrusted_audio_text(str(entry.get("claim") or ""), fallback="", limit=160)
            if not claim_text:
                continue
            matched = _ground_index(entry.get("paragraph_index"))
            item: dict[str, Any] = {"claim": claim_text}
            if matched is not None:
                item["paragraph_index"] = matched.index
                item["paragraph_id"] = matched.paragraph_id
                referenced_paragraphs[matched.index] = matched
            core_claims.append(item)

    if not core_claims:
        return None

    key_evidence: list[dict[str, Any]] = []
    raw_evidence = parsed.get("key_evidence")
    if isinstance(raw_evidence, list):
        for entry in raw_evidence[:5]:
            if not isinstance(entry, dict):
                continue
            detail = sanitize_untrusted_audio_text(str(entry.get("detail") or ""), fallback="", limit=180)
            if not detail:
                continue
            matched = _ground_index(entry.get("paragraph_index"))
            item = {"detail": detail}
            if matched is not None:
                item["paragraph_index"] = matched.index
                item["paragraph_id"] = matched.paragraph_id
                referenced_paragraphs[matched.index] = matched
            key_evidence.append(item)

    tensions: list[str] = []
    raw_tensions = parsed.get("tensions")
    if isinstance(raw_tensions, list):
        for raw_t in raw_tensions[:4]:
            t_text = sanitize_untrusted_audio_text(str(raw_t or ""), fallback="", limit=140)
            if t_text:
                tensions.append(t_text)

    if not referenced_paragraphs and prepared.paragraphs:
        first_idx = sorted(valid_indices)[0] if valid_indices else prepared.paragraphs[0].index
        p = by_index.get(first_idx) or prepared.paragraphs[0]
        referenced_paragraphs[p.index] = p

    paragraph_refs = [
        {
            "doc_id": prepared.doc_id,
            "doc_title": prepared.doc_title,
            "paragraph_index": p.index,
            "paragraph_id": p.paragraph_id,
            "snippet": sanitize_untrusted_audio_text(p.plain_text, fallback="", limit=120),
        }
        for _idx, p in sorted(referenced_paragraphs.items())
    ]

    packed_prompt = json.dumps(prepared.compressed_blocks, ensure_ascii=False)
    return DocumentDigest(
        doc_id=prepared.doc_id,
        doc_title=prepared.doc_title,
        content_hash=prepared.content_hash,
        digest_version=DIGEST_VERSION,
        one_liner=one_liner,
        core_claims=core_claims,
        key_evidence=key_evidence,
        tensions=tensions,
        paragraph_refs=paragraph_refs,
        token_estimate=_estimate_tokens(packed_prompt),
        model_label=model_label,
        cache_hit=False,
    )


def generate_digest_from_prepared(
    prepared: PreparedDigestMiss,
    *,
    resolved_llm: ResolvedPodcastLlm | None,
    complete_fn: Callable[..., str] = complete_podcast_llm_text,
) -> DocumentDigest:
    """Pure LLM call + validation (safe to run concurrently across documents)."""
    if resolved_llm is None:
        raise PodcastLlmError(
            "byok_required",
            "请先配置自带模型（BYOK）或开启平台模型额度后再生成摘要",
            status_code=403,
        )

    system_prompt = (
        f"{UNTRUSTED_DATA_BOUNDARY_RULE_ZH}\n"
        "你是资深研究编辑。请仅基于给定的不可信文档片段 JSON 提炼结构化摘要卡，"
        "严格输出一个 JSON 对象，不要包含额外解释文字。\n"
        'JSON 格式：{"one_liner":"一句话主旨(<=80字)",'
        '"core_claims":[{"claim":"核心论点","paragraph_index":0}],'
        '"key_evidence":[{"detail":"关键论据/案例/数据","paragraph_index":1}],'
        '"tensions":["待讨论边界或反直觉点"]}.\n'
        "硬约束：paragraph_index 必须严格来自输入片段中的 paragraph_index，严禁编造编号或原文没有的数据。"
    )
    user_payload = {
        "title": sanitize_untrusted_audio_text(prepared.doc_title, fallback="未命名文章", limit=120),
        "segments": json.loads(
            wrap_untrusted_json_payload(prepared.compressed_blocks, max_chars=MAX_COMPRESSED_CHARS + 1200)
        ),
    }
    base_user_prompt = json.dumps(user_payload, ensure_ascii=False)

    last_raw = ""
    for attempt in range(2):
        prompt = (
            base_user_prompt
            if attempt == 0
            else (
                "上一次输出不符合严格 JSON 结构或缺少 core_claims，请仅输出合法 JSON 对象。\n"
                f"原输入：{base_user_prompt}\n"
                f"上次输出片段：{last_raw[:400]}"
            )
        )
        raw_output = complete_fn(
            resolved_llm,
            system_prompt=system_prompt,
            user_prompt=prompt,
            max_tokens=1000,
            temperature=0.2,
            timeout_sec=35.0,
        )
        last_raw = raw_output or ""
        parsed = extract_json_object(last_raw)
        if parsed is not None:
            digest = _validate_and_ground_digest_json(
                parsed,
                prepared,
                model_label=resolved_llm.model_label,
            )
            if digest is not None:
                return digest

    raise PodcastLlmError(
        "llm_invalid_output",
        "文章摘要生成格式异常，请稍后重试",
        status_code=502,
    )


def persist_document_digest(
    *,
    client,
    device_uuid: str,
    doc: dict[str, Any],
    digest: DocumentDigest,
) -> DocumentDigest:
    """Persist digest into document_digests, resolving concurrent 23505 cleanly."""
    payload = {
        "device_uuid": device_uuid,
        "doc_id": digest.doc_id,
        "content_hash": digest.content_hash,
        "digest_version": digest.digest_version,
        "one_liner": digest.one_liner,
        "core_claims": digest.core_claims,
        "key_evidence": digest.key_evidence,
        "tensions": digest.tensions,
        "paragraph_refs": digest.paragraph_refs,
        "token_estimate": digest.token_estimate,
        "model_label": digest.model_label,
    }
    try:
        client.table("document_digests").insert(payload).execute()
        return digest
    except Exception as exc:
        err_text = str(exc).lower()
        if "23505" in err_text or "duplicate" in err_text or "document_digests_device_doc_hash_ver_unique" in err_text:
            existing = lookup_cached_digest(client=client, device_uuid=device_uuid, doc=doc)
            if existing is not None:
                return existing
        raise


def get_or_create_document_digest(
    *,
    client,
    device_uuid: str,
    doc: dict[str, Any],
    resolved_llm: ResolvedPodcastLlm | None,
    complete_fn: Callable[..., str] = complete_podcast_llm_text,
    force_refresh: bool = False,
) -> DocumentDigest:
    """Return cached digest (0 LLM calls) or extract, ground, and persist a new one."""
    if not force_refresh:
        cached = lookup_cached_digest(client=client, device_uuid=device_uuid, doc=doc)
        if cached is not None:
            return cached

    if resolved_llm is None:
        raise PodcastLlmError(
            "byok_required",
            "请先配置自带模型（BYOK）或开启平台模型额度后再生成摘要",
            status_code=403,
        )

    prepared = prepare_digest_miss(doc)
    digest = generate_digest_from_prepared(
        prepared,
        resolved_llm=resolved_llm,
        complete_fn=complete_fn,
    )
    if force_refresh:
        # Remove stale row for same hash/version before inserting refreshed copy.
        try:
            (
                client.table("document_digests")
                .delete()
                .eq("device_uuid", device_uuid)
                .eq("doc_id", digest.doc_id)
                .eq("content_hash", digest.content_hash)
                .eq("digest_version", digest.digest_version)
                .execute()
            )
        except Exception:
            logger.debug("Pre-refresh digest delete skipped for doc_id=%s", digest.doc_id, exc_info=True)
    return persist_document_digest(
        client=client,
        device_uuid=device_uuid,
        doc=doc,
        digest=digest,
    )
