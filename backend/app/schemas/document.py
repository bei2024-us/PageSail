"""Pydantic schemas for document APIs."""

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field, HttpUrl

from app.schemas.study_guide import DocumentPurpose


class DocumentPurposeUpdateRequest(BaseModel):
    document_purpose: DocumentPurpose


class DocumentPurposeUpdateResponse(BaseModel):
    doc_id: UUID
    document_purpose: DocumentPurpose


class DocumentCreate(BaseModel):
    document_purpose: DocumentPurpose | None = None
    title: str = Field(min_length=1, max_length=200)
    raw_content: str = Field(min_length=1, max_length=200_000)


class DocumentCreateResponse(BaseModel):
    doc_id: UUID


class DocumentTitleUpdateRequest(BaseModel):
    title: str = Field(min_length=1, max_length=200)


class DocumentTitleUpdateResponse(BaseModel):
    doc_id: UUID
    title: str
    vector_followup: str
    vector_chunk_count: int | None = None
    vector_error_message: str | None = None


class DocumentRevectorizeRequest(BaseModel):
    force_index: bool = False
    indexability_override: bool = False
    confirm_low_confidence: bool = False


class DocumentRevectorizeResponse(BaseModel):
    job_id: str | None = None
    indexability_level: str | None = None
    indexability_override: bool | None = None
    doc_id: UUID
    rag_status: str
    rag_error_code: str | None = None
    rag_error_message: str | None = None
    vector_chunk_count: int | None = None
    vector_collection_count: int | None = None


class DocumentDeleteResponse(BaseModel):
    doc_id: UUID
    deleted: bool
    deleted_vector_count: int = 0


class DocumentLinkImportRequest(BaseModel):
    document_purpose: DocumentPurpose | None = None
    url: HttpUrl


class DocumentLinkImportResponse(BaseModel):
    doc_id: UUID
    status: str
    document_type: str
    source_url: str
    quality_status: str | None = None
    quality_reason: str | None = None
    quality_reason_code: str | None = None
    rag_status: str | None = None
    rag_error_code: str | None = None
    rag_error_message: str | None = None
    vector_chunk_count: int | None = None
    vector_collection_count: int | None = None


class DocumentItem(BaseModel):
    document_purpose: DocumentPurpose | None = None
    indexability_level: Literal["recommended", "caution", "blocked"] | None = None
    indexability_override: bool = False
    indexability_reason: str | None = None
    id: UUID
    device_uuid: str
    title: str
    raw_content: str
    raw_content_length: int | None = None
    content_preview: str | None = None
    content_is_preview: bool = False
    source_url: str | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None
    document_type: str | None = None
    parse_status: str | None = None
    quality_status: str | None = None
    quality_reason: str | None = None
    quality_reason_code: str | None = None
    source_file_name: str | None = None
    image_assets: list[dict] | None = None
    has_source_original: bool = False
    source_mime_type: str | None = None
    source_sha256: str | None = None
    parser_provider: str | None = None
    structured_blocks_meta: list[dict[str, Any]] | None = None


class DocumentSourceUrlResponse(BaseModel):
    doc_id: str
    signed_url: str
    expires_in_sec: int
    mime_type: str | None = None
    file_name: str | None = None


class DocumentDuplicateCheckRequest(BaseModel):
    source_sha256: str | None = Field(default=None, max_length=128)
    file_name: str | None = Field(default=None, max_length=255)


class DocumentDuplicateMatch(BaseModel):
    doc_id: str
    title: str
    file_name: str | None = None
    match_kind: Literal["exact_hash", "same_name_different_content"]
    created_at: str | None = None
    updated_at: str | None = None


class DocumentDuplicateCheckResponse(BaseModel):
    exact_matches: list[DocumentDuplicateMatch]
    name_matches: list[DocumentDuplicateMatch]


class DocumentUploadResponse(BaseModel):
    task_id: UUID
    doc_id: UUID
    device_uuid: str
    source_file_name: str
    status: str
    created_at: datetime


class DocumentParseTaskItem(BaseModel):
    task_id: UUID
    doc_id: UUID
    device_uuid: str
    source_file_name: str
    status: str
    rag_status: str | None = None
    provider: str
    provider_task_id: str | None = None
    provider_batch_id: str | None = None
    vector_chunk_count: int | None = None
    vector_collection_count: int | None = None
    error_message: str | None = None
    created_at: datetime
    updated_at: datetime
