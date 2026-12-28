"""API routes for Phase C-2 persisted Knowledge Graph evolution."""

from __future__ import annotations

import functools
from uuid import UUID

import anyio
from fastapi import APIRouter, Depends, HTTPException, Query, Request

from app.core.byok import parse_byok_headers
from app.core.db import get_supabase_client
from app.core.deps import get_device_uuid
from app.core.errors import internal_error
from app.core.rate_limit import enforce_paid_rate_limit
from app.core.scoped_db import scoped_client
from app.schemas.knowledge_graph import (
    ALL_KNOWLEDGE_RELATION_TYPES,
    KnowledgeEgoGraphResponse,
    KnowledgeGraphEnhanceRequest,
    KnowledgeGraphEnhanceResponse,
    KnowledgeGraphOverviewResponse,
    KnowledgeGraphSyncRequest,
    KnowledgeGraphSyncResponse,
    KnowledgeNodeEvidenceResponse,
)
from app.services.knowledge_graph_service import (
    enhance_knowledge_graph_with_byok,
    get_knowledge_ego_graph,
    get_knowledge_graph_overview,
    get_knowledge_node_evidence,
    sync_knowledge_graph,
)

router = APIRouter(prefix="/api/v1/knowledge-graph", tags=["Knowledge Graph"])


def _offload_sync_route(fn):
    @functools.wraps(fn)
    async def wrapper(*args, **kwargs):
        return await anyio.to_thread.run_sync(functools.partial(fn, *args, **kwargs))

    return wrapper


def _parse_relation_types(raw: str | None) -> set[str] | None:
    if not raw or not raw.strip():
        return None
    allowed = set(ALL_KNOWLEDGE_RELATION_TYPES)
    selected = {part.strip().lower() for part in raw.split(",") if part.strip().lower() in allowed}
    return selected or None


@router.get("/overview", response_model=KnowledgeGraphOverviewResponse)
@_offload_sync_route
def read_knowledge_graph_overview(
    max_nodes: int = Query(default=40, ge=5, le=80),
    relation_types: str | None = Query(default=None),
    device_uuid: str = Depends(get_device_uuid),
) -> KnowledgeGraphOverviewResponse:
    """Return L1 persisted knowledge graph overview, auto-syncing deterministically if empty."""
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        return get_knowledge_graph_overview(
            client,
            device_uuid,
            max_nodes=max_nodes,
            relation_types=_parse_relation_types(relation_types),
            auto_sync=True,
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Read knowledge graph overview failed") from exc


@router.post("/sync", response_model=KnowledgeGraphSyncResponse)
@_offload_sync_route
def trigger_knowledge_graph_sync(
    payload: KnowledgeGraphSyncRequest,
    device_uuid: str = Depends(get_device_uuid),
) -> KnowledgeGraphSyncResponse:
    """Run deterministic zero-cost sync across documents, learning_memories, and memory_links."""
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        return sync_knowledge_graph(
            client,
            device_uuid,
            doc_ids=[str(doc_id) for doc_id in payload.doc_ids] or None,
            force=payload.force,
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Sync knowledge graph failed") from exc


@router.get("/nodes/{node_id}/ego", response_model=KnowledgeEgoGraphResponse)
@_offload_sync_route
def read_knowledge_ego_graph(
    node_id: UUID,
    max_neighbors: int = Query(default=18, ge=6, le=24),
    relation_types: str | None = Query(default=None),
    device_uuid: str = Depends(get_device_uuid),
) -> KnowledgeEgoGraphResponse:
    """Return L2 1-hop Ego-Graph centered on a single persisted node."""
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        return get_knowledge_ego_graph(
            client,
            device_uuid,
            node_id=str(node_id),
            max_neighbors=max_neighbors,
            relation_types=_parse_relation_types(relation_types),
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Read knowledge ego graph failed") from exc


@router.get("/nodes/{node_id}/evidence", response_model=KnowledgeNodeEvidenceResponse)
@_offload_sync_route
def read_knowledge_node_evidence(
    node_id: UUID,
    edge_id: UUID | None = Query(default=None),
    device_uuid: str = Depends(get_device_uuid),
) -> KnowledgeNodeEvidenceResponse:
    """Return L3 grounded EvidenceRef list for a node or a specific edge."""
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        return get_knowledge_node_evidence(
            client,
            device_uuid,
            node_id=str(node_id),
            edge_id=str(edge_id) if edge_id else None,
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Read knowledge node evidence failed") from exc


@router.post(
    "/enhance",
    response_model=KnowledgeGraphEnhanceResponse,
    dependencies=[Depends(enforce_paid_rate_limit)],
)
@_offload_sync_route
def enhance_knowledge_graph(
    payload: KnowledgeGraphEnhanceRequest,
    request: Request,
    device_uuid: str = Depends(get_device_uuid),
) -> KnowledgeGraphEnhanceResponse:
    """Optionally enrich the graph via BYOK LLM, gracefully falling back when unconfigured."""
    try:
        byok_config = parse_byok_headers(request)
        client = scoped_client(get_supabase_client(), device_uuid)
        return enhance_knowledge_graph_with_byok(
            client,
            device_uuid,
            byok_config=byok_config,
            doc_ids=[str(d) for d in payload.doc_ids] or None,
            focus_node_id=str(payload.focus_node_id) if payload.focus_node_id else None,
            max_claims=payload.max_claims,
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Enhance knowledge graph failed") from exc
