"""Pydantic schemas for Quest 4.1 inline RAG API."""

from pydantic import BaseModel, Field


class RagInlineRequest(BaseModel):
    current_text: str = Field(
        min_length=1,
        max_length=4_000,
        description="Current paragraph text from reader viewport",
    )
    top_k: int = Field(default=3, ge=1, le=5)
    exclude_doc_id: str | None = Field(default=None, description="Optional doc_id to exclude from retrieval")
    scope_doc_ids: list[str] | None = Field(
        default=None,
        max_length=500,
        description="Optional allowlist of doc_ids. None=full library; []=empty scope returning no hits.",
    )


class RagInlineHit(BaseModel):
    doc_id: str
    chunk_id: str
    content: str
    score: float
    embedding_score: float | None = None
    rerank_score: float | None = None
    lexical_score: float | None = None
    rrf_score: float | None = None
    retrieval_channel: str | None = None
    section_title: str | None = None
    content_type: str | None = None
    source_origin: str | None = None
    chunk_strategy: str | None = None
    parent_chunk_id: str | None = None
    stable_paragraph_id: str | None = None
    page_index: int | None = None


class RagRetrievalTrace(BaseModel):
    embedding_provider: str
    embedding_model: str
    collection_name: str
    requested_top_k: int
    candidate_count: int
    returned_count: int
    rerank_enabled: bool
    rerank_applied: bool
    rerank_model: str | None = None
    rerank_error: str | None = None
    degraded_note: str | None = None
    latency_ms: int
    collection_version: str = ""
    scope_applied: bool = False
    cache_hit: bool = False
    hybrid_lexical_applied: bool = False
    lexical_candidate_count: int = 0
    fusion_method: str = "vector_only"


class RagInlineResponse(BaseModel):
    hits: list[RagInlineHit]
    trace: RagRetrievalTrace | None = None


class VectorSyncStatusResponse(BaseModel):
    device_uuid: str
    server_version: str
    total_vectors: int
    collection_name: str


class VectorSyncPullResponse(BaseModel):
    synced: bool
    device_uuid: str
    server_version: str
    total_vectors: int
    collection_name: str


class VectorSyncDeltaRequest(BaseModel):
    last_version: str | None = Field(default=None, description="Client local vector version")
    cursor: str | None = Field(
        default=None,
        max_length=32,
        pattern=r"^\d+$",
        description="Opaque pagination cursor",
    )
    limit: int = Field(default=200, ge=1, le=1000)
    doc_ids: list[str] = Field(
        default_factory=list,
        max_length=100,
        description="Optional document ids to pull as a targeted vector delta",
    )


class VectorChunkItem(BaseModel):
    chunk_id: str
    doc_id: str
    content: str
    chunk_index: int
    source_url: str | None = None
    section_title: str | None = None
    content_type: str | None = None
    source_origin: str | None = None
    chunk_strategy: str | None = None
    parent_chunk_id: str | None = None
    stable_paragraph_id: str | None = None
    page_index: int | None = None
    parse_status: str | None = None
    quality_status: str | None = None
    quality_reason_code: str | None = None
    rag_status: str | None = None


class VectorSyncDeltaResponse(BaseModel):
    synced: bool
    device_uuid: str
    server_version: str
    total_vectors: int
    collection_name: str
    is_full_sync: bool
    next_cursor: str | None = None
    returned_count: int
    has_more: bool
    chunks: list[VectorChunkItem]
