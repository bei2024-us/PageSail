"""Request and response models for human-reviewed index cards."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

HandwrittenCardSourceOrigin = Literal["user_note", "ai_verified_note"]


class HandwrittenCardItem(BaseModel):
    id: str
    device_uuid: str
    doc_id: str
    title: str
    keywords: list[str]
    summary: str
    source_origin: HandwrittenCardSourceOrigin
    confirmed: bool
    allow_rag_index: bool
    created_at: datetime | None = None
    updated_at: datetime | None = None


class HandwrittenCardCreateRequest(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    keywords: list[str] = Field(default_factory=list, max_length=20)
    summary: str = Field(default="", max_length=2000)
    source_origin: HandwrittenCardSourceOrigin = "user_note"
    confirmed: bool = False
    allow_rag_index: bool = False


class HandwrittenCardUpdateRequest(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    keywords: list[str] | None = Field(default=None, max_length=20)
    summary: str | None = Field(default=None, max_length=2000)
    source_origin: HandwrittenCardSourceOrigin | None = None
    confirmed: bool | None = None
    allow_rag_index: bool | None = None


class HandwrittenCardDraftRequest(BaseModel):
    hint: str | None = Field(default=None, max_length=2000)
    use_ai: bool = False


class HandwrittenCardDraftResponse(BaseModel):
    title: str
    keywords: list[str]
    summary: str
    source_origin: Literal["user_note", "ai_verified_note"] = "user_note"
    confirmed: bool = False
    allow_rag_index: bool = False
    used_ai: bool = False
    model: str | None = None


class HandwrittenCardDeleteResponse(BaseModel):
    card_id: str
    deleted: bool
