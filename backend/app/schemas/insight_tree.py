"""Pydantic schemas for Insight Tree APIs."""

from app.schemas.evidence import EvidenceRef
from pydantic import BaseModel, Field


class InsightTreeGenerateRequest(BaseModel):
    max_nodes: int = Field(default=20, ge=5, le=40)


class InsightTreeNode(BaseModel):
    id: str
    label: str
    doc_ids: list[str] = Field(default_factory=list)
    node_type: str | None = None


class InsightTreeEdge(BaseModel):
    source: str
    target: str
    weight: float = 1.0
    relation_type: str | None = None


class InsightTreeGenerateResponse(BaseModel):
    nodes: list[InsightTreeNode]
    edges: list[InsightTreeEdge]


class InsightTreeEvidenceRequest(BaseModel):
    label: str = Field(min_length=1, max_length=80)
    doc_ids: list[str] = Field(default_factory=list, max_length=30)


class InsightTreeEvidenceItem(BaseModel):
    doc_id: str
    title: str
    snippet: str
    relevance: str
    score: float
    paragraph_id: str | None = None
    paragraph_index: int | None = None
    evidence_refs: list[EvidenceRef] = Field(default_factory=list)


class InsightTreeEvidenceResponse(BaseModel):
    label: str
    evidence: list[InsightTreeEvidenceItem]
