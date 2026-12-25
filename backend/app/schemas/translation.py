from typing import Literal

from pydantic import BaseModel, Field

TargetLang = Literal["zh-CN", "en", "ja"]


class TranslationAnchorInput(BaseModel):
    anchor_id: str = Field(min_length=1, max_length=128)
    text: str = Field(min_length=1, max_length=8000)


class TranslationItem(BaseModel):
    anchor_id: str
    target_lang: TargetLang
    model_version: str
    translated_text: str
    updated_at: str | None = None
    cached: bool = False
    skipped: bool = False


class DocumentTranslationsResponse(BaseModel):
    doc_id: str
    target_lang: TargetLang
    items: list[TranslationItem]


class TranslationBatchRequest(BaseModel):
    target_lang: TargetLang
    anchors: list[TranslationAnchorInput] = Field(min_length=1, max_length=8)
    force_regenerate: bool = False


class TranslationBatchResponse(DocumentTranslationsResponse):
    model_version: str
    translated_count: int
    cached_count: int
    skipped_count: int


class TranslationSearchHit(BaseModel):
    doc_id: str
    anchor_id: str
    target_lang: TargetLang
    model_version: str
    translated_text: str
    matched_excerpt: str
    updated_at: str | None = None


class TranslationSearchResponse(BaseModel):
    query: str
    hits: list[TranslationSearchHit]


class EphemeralTranslationRequest(BaseModel):
    text: str = Field(min_length=1, max_length=3000)
    target_lang: TargetLang
    context_snippet: str | None = Field(default=None, max_length=1000)


class EphemeralTranslationResponse(BaseModel):
    target_lang: TargetLang
    model_version: str
    translated_text: str
