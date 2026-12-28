"""Quest 4.3 / C1 Insight Tree API routes."""

import functools

import anyio
from fastapi import APIRouter, Depends

from app.core.db import get_supabase_client
from app.core.deps import get_device_uuid
from app.core.errors import internal_error
from app.core.scoped_db import scoped_client
from app.schemas.insight_tree import (
    InsightTreeEvidenceRequest,
    InsightTreeEvidenceResponse,
    InsightTreeGenerateRequest,
    InsightTreeGenerateResponse,
)
from app.services.insight_tree_service import (
    build_insight_tree_evidence_sync,
    generate_insight_tree_sync,
)

router = APIRouter(prefix="/api/v1/insight-tree", tags=["Insight Tree"])


def _offload_sync_route(fn):
    @functools.wraps(fn)
    async def wrapper(*args, **kwargs):
        return await anyio.to_thread.run_sync(functools.partial(fn, *args, **kwargs))

    return wrapper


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
        return build_insight_tree_evidence_sync(
            get_supabase_client(), device_uuid, payload, scoped_client_fn=scoped_client,
        )
    except Exception as exc:
        raise internal_error(exc, label="Build insight tree evidence failed") from exc


@router.post("/generate", response_model=InsightTreeGenerateResponse)
@_offload_sync_route
def generate_insight_tree(
    payload: InsightTreeGenerateRequest,
    device_uuid: str = Depends(get_device_uuid),
) -> InsightTreeGenerateResponse:
    """Generate a more stable, denoised semantic graph from recent documents."""
    try:
        return generate_insight_tree_sync(
            get_supabase_client(), device_uuid, payload, scoped_client_fn=scoped_client,
        )
    except Exception as exc:
        raise internal_error(exc, label="Generate insight tree failed") from exc
