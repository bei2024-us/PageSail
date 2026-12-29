"""Context bundle aggregator for Mind Sync V2.

Combines lazy cached document digests (Map phase), cross-document knowledge graph
relations, and confirmed user learning memories within a strict prompt budget.
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
import json
import logging
from typing import Any, Callable

from app.services.document_digest_service import (
    DocumentDigest,
    PreparedDigestMiss,
    generate_digest_from_prepared,
    lookup_cached_digest,
    persist_document_digest,
    prepare_digest_miss,
)
from app.services.podcast_llm_adapter import (
    PodcastLlmError,
    ResolvedPodcastLlm,
    complete_podcast_llm_text,
)
from app.services.prompt_safety import sanitize_untrusted_audio_text, wrap_untrusted_json_payload

logger = logging.getLogger(__name__)

MAX_MIND_SYNC_DOCS = 5
MAX_KG_RELATIONS = 12
MAX_USER_MEMORIES = 10

_RELATION_PRIORITY = {
    "refutes": 100,
    "contradiction": 100,
    "contrasts": 90,
    "evolves": 80,
    "supports": 75,
    "depends_on": 70,
    "prerequisite": 65,
    "application": 60,
    "answers": 55,
    "cites": 50,
    "synonym": 40,
    "describes": 30,
    "related": 20,
}


@dataclass(frozen=True)
class MindSyncContextBundle:
    digests: list[DocumentDigest]
    kg_relations: list[dict[str, Any]]
    user_memories: list[dict[str, Any]]
    cache_hits: int
    cache_misses: int

    def to_prompt_payload(self, *, max_chars: int = 6000) -> dict[str, Any]:
        payload = {
            "digests": [
                {
                    "doc_id": d.doc_id,
                    "doc_title": sanitize_untrusted_audio_text(d.doc_title, fallback="未命名文章", limit=80),
                    "one_liner": d.one_liner,
                    "core_claims": d.core_claims[:4],
                    "key_evidence": d.key_evidence[:3],
                    "tensions": d.tensions[:3],
                }
                for d in self.digests
            ],
            "kg_relations": self.kg_relations[:MAX_KG_RELATIONS],
            "user_memories": self.user_memories[:MAX_USER_MEMORIES],
        }
        encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        if len(encoded) <= max_chars:
            return payload

        # Gradually shed secondary context, then trim digests, so output stays strictly <= max_chars.
        candidates = [
            payload,
            {**payload, "user_memories": payload["user_memories"][:3], "kg_relations": payload["kg_relations"][:4]},
            {**payload, "user_memories": [], "kg_relations": []},
            {"digests": payload["digests"][:2], "kg_relations": [], "user_memories": []},
            {"digests": payload["digests"][:1], "kg_relations": [], "user_memories": []},
        ]
        for candidate in candidates:
            capped_json = wrap_untrusted_json_payload(candidate, max_chars=max_chars)
            try:
                parsed = json.loads(capped_json)
            except json.JSONDecodeError:
                continue
            if isinstance(parsed, dict) and len(json.dumps(parsed, ensure_ascii=False, separators=(",", ":"))) <= max_chars:
                return parsed
        return {"digests": [], "kg_relations": [], "user_memories": []}


def _fetch_kg_relations(client, device_uuid: str, doc_ids: list[str]) -> list[dict[str, Any]]:
    if not doc_ids:
        return []
    try:
        mentions = (
            client.table("knowledge_mentions")
            .select("node_id, doc_id")
            .eq("device_uuid", device_uuid)
            .in_("doc_id", doc_ids)
            .limit(200)
            .execute()
            .data
            or []
        )
        if not mentions:
            return []

        node_docs: dict[str, set[str]] = {}
        for row in mentions:
            nid = str(row.get("node_id") or "").strip()
            did = str(row.get("doc_id") or "").strip()
            if nid and did:
                node_docs.setdefault(nid, set()).add(did)

        node_ids = sorted(node_docs)[:80]
        if not node_ids:
            return []

        node_rows = (
            client.table("knowledge_nodes")
            .select("id, label, node_type")
            .eq("device_uuid", device_uuid)
            .in_("id", node_ids)
            .execute()
            .data
            or []
        )
        label_by_id = {
            str(r["id"]): sanitize_untrusted_audio_text(str(r.get("label") or ""), fallback="", limit=60)
            for r in node_rows
            if r.get("id")
        }

        edge_rows = (
            client.table("knowledge_edges")
            .select("source_node_id, target_node_id, relation_type, confidence, rationale")
            .eq("device_uuid", device_uuid)
            .in_("source_node_id", node_ids)
            .limit(120)
            .execute()
            .data
            or []
        )
        node_id_set = set(node_ids)
        scored_relations: list[tuple[tuple[int, int, float], dict[str, Any]]] = []
        seen_triples: set[tuple[str, str, str]] = set()
        for edge in edge_rows:
            src_id = str(edge.get("source_node_id") or "").strip()
            dst_id = str(edge.get("target_node_id") or "").strip()
            rel_type = str(edge.get("relation_type") or "related").strip()
            if not src_id or not dst_id or dst_id not in node_id_set:
                continue
            triple = (src_id, dst_id, rel_type)
            if triple in seen_triples:
                continue
            seen_triples.add(triple)
            src_label = label_by_id.get(src_id, "")
            dst_label = label_by_id.get(dst_id, "")
            if not src_label or not dst_label:
                continue
            combined_docs = node_docs.get(src_id, set()) | node_docs.get(dst_id, set())
            is_cross_doc = 1 if len(combined_docs) >= 2 else 0
            priority = _RELATION_PRIORITY.get(rel_type, 10)
            confidence = float(edge.get("confidence") or 0.5)
            item: dict[str, Any] = {
                "source": src_label,
                "relation": rel_type,
                "target": dst_label,
                "cross_doc": bool(is_cross_doc),
            }
            rationale = sanitize_untrusted_audio_text(str(edge.get("rationale") or ""), fallback="", limit=100)
            if rationale:
                item["rationale"] = rationale
            scored_relations.append(((is_cross_doc, priority, confidence), item))

        scored_relations.sort(key=lambda pair: pair[0], reverse=True)
        return [item for _score, item in scored_relations[:MAX_KG_RELATIONS]]
    except Exception:
        logger.debug("KG relation fetch skipped for Mind Sync context", exc_info=True)
        return []


def _fetch_user_memories(client, device_uuid: str, doc_ids: list[str]) -> list[dict[str, Any]]:
    if not doc_ids:
        return []
    try:
        rows = (
            client.table("learning_memories")
            .select("memory_type, content, source_doc_id, term_left, term_right")
            .eq("device_uuid", device_uuid)
            .eq("status", "confirmed")
            .in_("source_doc_id", doc_ids)
            .order("updated_at", desc=True)
            .limit(MAX_USER_MEMORIES)
            .execute()
            .data
            or []
        )
        memories: list[dict[str, Any]] = []
        for row in rows:
            content = sanitize_untrusted_audio_text(str(row.get("content") or ""), fallback="", limit=160)
            if not content:
                left = sanitize_untrusted_audio_text(str(row.get("term_left") or ""), fallback="", limit=40)
                right = sanitize_untrusted_audio_text(str(row.get("term_right") or ""), fallback="", limit=40)
                if left and right:
                    content = f"{left} ↔ {right}"
            if not content:
                continue
            memories.append(
                {
                    "type": str(row.get("memory_type") or "note"),
                    "doc_id": str(row.get("source_doc_id") or ""),
                    "content": content,
                }
            )
        return memories
    except Exception:
        logger.debug("Learning memory fetch skipped for Mind Sync context", exc_info=True)
        return []


def build_mind_sync_context(
    *,
    client,
    device_uuid: str,
    docs: list[dict[str, Any]],
    resolved_llm: ResolvedPodcastLlm | None,
    complete_fn: Callable[..., str] = complete_podcast_llm_text,
    max_concurrency: int = 3,
) -> MindSyncContextBundle:
    """Build Mind Sync context with sequential DB I/O and bounded parallel LLM digest calls."""
    selected_docs = [d for d in docs if str(d.get("id") or "").strip()][:MAX_MIND_SYNC_DOCS]
    doc_ids = [str(d["id"]) for d in selected_docs]

    # Phase 1: Sequential DB cache lookup (never share Supabase client across threads).
    digests_by_pos: dict[int, DocumentDigest] = {}
    misses: list[tuple[int, dict[str, Any], PreparedDigestMiss]] = []
    cache_hits = 0
    for idx, doc in enumerate(selected_docs):
        cached = lookup_cached_digest(client=client, device_uuid=device_uuid, doc=doc)
        if cached is not None:
            digests_by_pos[idx] = cached
            cache_hits += 1
        else:
            misses.append((idx, doc, prepare_digest_miss(doc)))

    # Phase 2: Fail fast if any miss requires LLM and none is available.
    if misses and resolved_llm is None:
        raise PodcastLlmError(
            "byok_required",
            "请先配置自带模型（BYOK）或开启平台模型额度后再生成思想织锦",
            status_code=403,
        )

    # Phase 3: Parallelize ONLY pure LLM HTTP calls across cache misses (bounded).
    generated: list[tuple[int, dict[str, Any], DocumentDigest]] = []
    if len(misses) == 1:
        idx, doc, prepared = misses[0]
        generated.append(
            (
                idx,
                doc,
                generate_digest_from_prepared(
                    prepared,
                    resolved_llm=resolved_llm,
                    complete_fn=complete_fn,
                ),
            )
        )
    elif len(misses) > 1:
        workers = max(1, min(max_concurrency, len(misses)))
        with ThreadPoolExecutor(max_workers=workers) as executor:
            futures = [
                (
                    idx,
                    doc,
                    executor.submit(
                        generate_digest_from_prepared,
                        prepared,
                        resolved_llm=resolved_llm,
                        complete_fn=complete_fn,
                    ),
                )
                for idx, doc, prepared in misses
            ]
            for idx, doc, fut in futures:
                generated.append((idx, doc, fut.result()))

    # Phase 4: Sequential DB persistence + KG & memory fetches.
    for idx, doc, digest in generated:
        digests_by_pos[idx] = persist_document_digest(
            client=client,
            device_uuid=device_uuid,
            doc=doc,
            digest=digest,
        )

    ordered_digests = [digests_by_pos[i] for i in range(len(selected_docs)) if i in digests_by_pos]
    kg_relations = _fetch_kg_relations(client, device_uuid, doc_ids)
    user_memories = _fetch_user_memories(client, device_uuid, doc_ids)

    return MindSyncContextBundle(
        digests=ordered_digests,
        kg_relations=kg_relations,
        user_memories=user_memories,
        cache_hits=cache_hits,
        cache_misses=len(misses),
    )
