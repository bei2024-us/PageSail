"""Pydantic schemas for Reader QA API."""

from typing import Literal

from pydantic import BaseModel, Field, field_validator

RagHitSource = Literal["bm25_local", "on_device_vector", "cloud", "local"]
ReaderQaAnswerLength = Literal["brief", "standard", "detailed"]
ReaderQaEvidenceDensity = Literal["light", "standard", "dense"]
ReaderQaActionMode = Literal["freeform", "explain", "example", "challenge"]
ReaderQaScope = Literal["selection", "document", "folder", "library"]
ReaderQaTier = Literal["auto", "tier1_selection", "tier2_hybrid", "tier3_rcs"]
ResolvedReaderQaTier = Literal["tier1_selection", "tier2_hybrid", "tier3_rcs"]


class ReaderQaRagHit(BaseModel):
    doc_id: str
    content: str
    score: float = Field(default=0.0, ge=0.0, le=1.0)
    rag_hit_source: RagHitSource | None = None
    chunk_id: str | None = None
    section_title: str | None = None
    content_type: str | None = None
    source_origin: str | None = None


class ReaderQaRequest(BaseModel):
    question: str = Field(min_length=1, max_length=240)
    current_doc_id: str = Field(min_length=1)
    current_paragraph_id: str = Field(min_length=1, max_length=20)
    current_paragraph_text: str = Field(min_length=1, max_length=1200)
    neighbor_paragraphs: list[str] = Field(default_factory=list, max_length=2)
    rag_hits: list[ReaderQaRagHit] = Field(default_factory=list, max_length=6)
    qa_scope: ReaderQaScope = "library"
    scope_doc_ids: list[str] | None = Field(default=None, max_length=500)
    qa_tier: ReaderQaTier = "auto"
    answer_length: ReaderQaAnswerLength = "standard"
    evidence_density: ReaderQaEvidenceDensity = "standard"
    action_mode: ReaderQaActionMode = "freeform"

    @field_validator("rag_hits")
    @classmethod
    def check_legacy_hits(cls, hits: list[ReaderQaRagHit]) -> list[ReaderQaRagHit]:
        # Preserve the three-hit limit for legacy, text-only lists without any lookup keys.
        if len(hits) > 3 and not any((hit.chunk_id or "").strip() for hit in hits):
            raise ValueError("More than three RAG hits require chunk IDs")
        return hits


class ReaderQaSource(BaseModel):
    source_type: str
    doc_id: str
    title: str
    snippet: str
    rag_hit_source: RagHitSource | None = None
    page_index: int | None = None
    anchor_id: str | None = None
    rcs_score: float | None = None
    content_type: str | None = None
    source_origin: str | None = None


class ReaderQaResponse(BaseModel):
    answer: str
    sources: list[ReaderQaSource]
    used_rag: bool
    degraded_note: str | None = None
    resolved_tier: ResolvedReaderQaTier | None = None
    resolved_scope: ReaderQaScope | None = None
    rcs_screened_count: int = 0
    byok_used: bool = False
    llm_protocol: str | None = None
    free_quota_remaining: int | None = None
