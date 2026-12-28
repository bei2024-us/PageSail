"""Pydantic schemas for persisted Phase C-2 Knowledge Graph APIs."""

from __future__ import annotations

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

from app.schemas.evidence import EvidenceRef

KnowledgeNodeType = Literal["concept", "method", "claim", "question", "document"]
KnowledgeRelationType = Literal[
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
]
KnowledgeSourceOrigin = Literal["deterministic", "memory", "llm_byok", "user"]

CONFLICT_RELATION_TYPES: tuple[str, ...] = ("contradiction", "refutes", "contrasts")
ALL_KNOWLEDGE_RELATION_TYPES: tuple[str, ...] = (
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
)


class KnowledgeNodeItem(BaseModel):
    id: str
    canonical_key: str
    label: str
    node_type: KnowledgeNodeType = "concept"
    summary: str = ""
    source_origin: KnowledgeSourceOrigin = "deterministic"
    confidence: float = Field(default=1.0, ge=0.0, le=1.0)
    doc_count: int = Field(default=0, ge=0)
    mention_count: int = Field(default=0, ge=0)
    aliases: list[str] = Field(default_factory=list)
    doc_ids: list[str] = Field(default_factory=list)
    conflict_count: int = Field(default=0, ge=0)
    neighbor_count: int = Field(default=0, ge=0)


class KnowledgeEdgeItem(BaseModel):
    id: str
    source: str
    target: str
    relation_type: KnowledgeRelationType = "related"
    weight: float = Field(default=0.5, ge=0.0, le=1.0)
    confidence: float = Field(default=1.0, ge=0.0, le=1.0)
    source_origin: KnowledgeSourceOrigin = "deterministic"
    rationale: str = ""
    is_conflict: bool = False
    evidence_refs: list[EvidenceRef] = Field(default_factory=list)


class KnowledgeGraphStats(BaseModel):
    total_nodes: int = 0
    total_edges: int = 0
    concept_nodes: int = 0
    method_nodes: int = 0
    claim_nodes: int = 0
    question_nodes: int = 0
    document_nodes: int = 0
    memory_edges: int = 0
    conflict_edges: int = 0
    llm_enhanced_edges: int = 0


class KnowledgeGraphOverviewResponse(BaseModel):
    nodes: list[KnowledgeNodeItem] = Field(default_factory=list)
    edges: list[KnowledgeEdgeItem] = Field(default_factory=list)
    stats: KnowledgeGraphStats = Field(default_factory=KnowledgeGraphStats)
    persisted: bool = True
    updated_at: str


class KnowledgeEgoGraphResponse(BaseModel):
    center_node: KnowledgeNodeItem
    nodes: list[KnowledgeNodeItem] = Field(default_factory=list)
    edges: list[KnowledgeEdgeItem] = Field(default_factory=list)
    evidence_refs: list[EvidenceRef] = Field(default_factory=list)
    relation_counts: dict[str, int] = Field(default_factory=dict)
    has_conflicts: bool = False
    truncated_neighbors: int = 0


class KnowledgeNodeEvidenceResponse(BaseModel):
    node_id: str
    label: str
    node_type: KnowledgeNodeType = "concept"
    aliases: list[str] = Field(default_factory=list)
    summary: str = ""
    evidence_refs: list[EvidenceRef] = Field(default_factory=list)
    related_doc_ids: list[str] = Field(default_factory=list)


class KnowledgeGraphSyncRequest(BaseModel):
    doc_ids: list[UUID] = Field(default_factory=list, max_length=30)
    force: bool = False


class KnowledgeGraphSyncResponse(BaseModel):
    synced_docs: int = 0
    synced_memories: int = 0
    synced_memory_links: int = 0
    persisted: bool = True
    overview: KnowledgeGraphOverviewResponse


class KnowledgeGraphEnhanceRequest(BaseModel):
    doc_ids: list[UUID] = Field(default_factory=list, max_length=5)
    focus_node_id: UUID | None = None
    max_claims: int = Field(default=6, ge=2, le=12)


class KnowledgeGraphEnhanceResponse(BaseModel):
    enhanced_by: Literal["llm_byok", "deterministic_fallback"] = "deterministic_fallback"
    fallback_reason: str | None = None
    added_nodes: int = 0
    added_edges: int = 0
    dropped_ungrounded: int = 0
    overview: KnowledgeGraphOverviewResponse
