"""Shared EvidenceRef schema across Reader, Podcast, and Knowledge Graph."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from app.services.paragraph_anchors import ReaderParagraph


EvidenceSourceKind = Literal["document", "memory", "translation", "handwritten_card"]


class EvidenceRef(BaseModel):
    doc_id: str = Field(min_length=1, max_length=128)
    doc_title: str = Field(default="", max_length=240)
    paragraph_id: str | None = Field(default=None, max_length=64)
    paragraph_index: int | None = Field(default=None, ge=0)
    snippet: str = Field(default="", max_length=320)
    source_kind: EvidenceSourceKind = "document"
    confidence: float = Field(default=1.0, ge=0.0, le=1.0)


def build_evidence_ref_from_paragraph(
    *,
    doc_id: str,
    doc_title: str,
    paragraph: ReaderParagraph,
    snippet: str | None = None,
    confidence: float = 1.0,
) -> EvidenceRef:
    raw_snippet = paragraph.plain_text if snippet is None else snippet
    compacted = " ".join((raw_snippet or "").split())[:320]
    return EvidenceRef(
        doc_id=str(doc_id),
        doc_title=str(doc_title or "")[:240],
        paragraph_id=paragraph.paragraph_id,
        paragraph_index=paragraph.index,
        snippet=compacted,
        source_kind="document",
        confidence=max(0.0, min(1.0, float(confidence))),
    )
