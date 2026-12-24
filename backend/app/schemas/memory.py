"""Device-owned learning memories and directed links (migration 019)."""

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

MemoryType = Literal["annotation", "note", "excerpt", "confirmed_term", "association"]
SourceOrigin = Literal["original_doc", "user_note", "ai_verified_note"]
MemoryStatus = Literal["draft", "confirmed", "revoked"]
MemoryRelationType = Literal["related", "synonym", "application", "contradiction", "prerequisite"]
MemoryLinkStatus = Literal["confirmed", "revoked"]


class _MemoryFields(BaseModel):
    source_doc_id: UUID | None = None
    source_anchor_id: str | None = Field(default=None, max_length=240)
    term_left: str | None = Field(default=None, max_length=120)
    term_right: str | None = Field(default=None, max_length=120)
    domain: str | None = Field(default=None, max_length=64)
    client_local_id: str | None = Field(default=None, max_length=160)


class _MemoryValues(_MemoryFields):
    memory_type: MemoryType
    source_origin: SourceOrigin = "user_note"
    source_unarchived: bool = False
    source_provenance: dict = Field(default_factory=dict)
    content: str = Field(default="", max_length=10000)
    status: MemoryStatus = "confirmed"
    allow_rag_index: bool = False


class LearningMemoryCreateRequest(_MemoryValues):
    expected_updated_at: datetime | None = None


class LearningMemoryUpdateRequest(_MemoryFields):
    expected_updated_at: datetime | None = None
    memory_type: MemoryType | None = None
    source_origin: SourceOrigin | None = None
    source_unarchived: bool | None = None
    source_provenance: dict | None = None
    content: str | None = Field(default=None, max_length=10000)
    status: MemoryStatus | None = None
    allow_rag_index: bool | None = None
    clear_source_doc_id: bool = False


class _StoredItem(BaseModel):
    id: str
    device_uuid: str
    created_at: datetime | None = None
    updated_at: datetime | None = None


class LearningMemoryItem(_MemoryValues, _StoredItem):
    pass


class LearningMemoryDeleteResponse(BaseModel):
    memory_id: str
    deleted: bool


class MemoryLinkCreateRequest(BaseModel):
    from_memory_id: UUID
    to_memory_id: UUID
    relation_type: MemoryRelationType = "related"
    note: str | None = Field(default=None, max_length=2000)
    status: MemoryLinkStatus = "confirmed"


class MemoryLinkItem(MemoryLinkCreateRequest, _StoredItem):
    pass


class MemoryLinkDeleteResponse(BaseModel):
    link_id: str
    deleted: bool
