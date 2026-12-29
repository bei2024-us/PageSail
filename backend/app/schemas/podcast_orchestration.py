"""Pydantic schemas for Podcast & Mind Sync V2."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field

from app.schemas.evidence import EvidenceRef


PodcastScope = Literal["single_doc", "mind_sync"]
PodcastMode = Literal["overview", "deep_dive", "debate", "qa", "review", "compare"]
PodcastLength = Literal["short", "medium", "long"]
PodcastDensity = Literal["relaxed", "balanced", "dense"]
PodcastSpeechRate = Literal["slow", "normal", "fast"]
PodcastHostMode = Literal["solo", "dual"]
PodcastHostVoice = Literal["Cherry", "Serena", "Elias", "Ethan", "Neil", "Eldric Sage"]
PodcastSpeaker = Literal["主持人A", "主持人B"]
PodcastScriptEngine = Literal["llm_byok", "llm_platform", "llm_byok_reviewed", "llm_platform_reviewed", "user_edited"]
PodcastEpisodeStatus = Literal["draft", "planning", "synthesizing", "ready", "partial_failed", "failed"]
PodcastSegmentStatus = Literal["pending", "synthesizing", "ready", "failed"]

PODCAST_CAPABILITIES = [
    "multi_ai_review",
    "solo_or_dual_host",
    "segment_cache",
    "segment_retry",
    "measured_v1",
]


class PodcastOutlineSection(BaseModel):
    id: str = Field(min_length=1, max_length=64)
    title: str = Field(min_length=1, max_length=120)
    goal: str = Field(default="", max_length=240)
    doc_ids: list[str] = Field(default_factory=list)
    paragraph_ids: list[str] = Field(default_factory=list)


class PodcastSegmentDraftInput(BaseModel):
    section_title: str = Field(default="", max_length=120)
    speaker: PodcastSpeaker = "主持人A"
    voice: PodcastHostVoice | None = None
    text: str = Field(min_length=1, max_length=600)
    evidence_refs: list[EvidenceRef] = Field(default_factory=list)


class PodcastOptions(BaseModel):
    host_mode: PodcastHostMode = "solo"
    mode: PodcastMode = "overview"
    target_length: PodcastLength = "medium"
    density: PodcastDensity = "balanced"
    host_a: PodcastHostVoice = "Cherry"
    host_b: PodcastHostVoice = "Ethan"
    speech_rate: PodcastSpeechRate = "normal"
    preset_id: str = Field(default="", max_length=64)
    preset_name: str = Field(default="", max_length=80)


class PodcastSourceOptions(PodcastOptions):
    scope: PodcastScope = "single_doc"
    source_doc_ids: list[UUID] = Field(default_factory=list, max_length=5)
    focus_topic: str = Field(default="", max_length=120)


class PodcastPlanRequest(PodcastSourceOptions):
    use_llm: bool = True  # Compatibility only: planning always requires LLM access.


class PodcastGenerateRequest(PodcastSourceOptions):
    force_regenerate: bool = False
    sync: bool = False


class PodcastAutoTriggerRequest(PodcastOptions):
    enabled: bool = True
    period_days: int = Field(default=7, ge=1, le=90)
    min_new_docs: int = Field(default=3, ge=1, le=50)


class PodcastEpisodeProgressRequest(BaseModel):
    progress_sec: int = Field(ge=0)
    duration_sec: int = Field(ge=0)


class PodcastEpisodeProgressResponse(PodcastEpisodeProgressRequest):
    episode_id: UUID
    device_uuid: str
    updated_at: datetime


class PodcastScriptUpdateRequest(BaseModel):
    expected_revision: int = Field(ge=1)
    theme: str | None = Field(default=None, max_length=160)
    outline: list[PodcastOutlineSection] | None = None
    host_a: PodcastHostVoice | None = None
    host_b: PodcastHostVoice | None = None
    speech_rate: PodcastSpeechRate | None = None
    segments: list[PodcastSegmentDraftInput] = Field(min_length=1, max_length=24)


class PodcastSynthesizeRequest(BaseModel):
    segment_ids: list[UUID] | None = None
    force_resynthesize: bool = False
    sync: bool = False


class PodcastCacheStats(BaseModel):
    total_segments: int = 0
    reused_segments: int = 0
    pending_synthesis_segments: int = 0
    ready_segments: int = 0
    failed_segments: int = 0


class PodcastSegmentItem(BaseModel):
    segment_id: UUID
    episode_id: UUID
    position: int
    section_title: str = ""
    speaker: PodcastSpeaker
    voice: str
    speech_rate: PodcastSpeechRate = "normal"
    text: str
    evidence_refs: list[EvidenceRef] = Field(default_factory=list)
    content_fingerprint: str
    status: PodcastSegmentStatus
    audio_asset_id: UUID | None = None
    cache_hit: bool = False
    duration_ms: int = 0
    start_ms: int | None = None
    end_ms: int | None = None
    error_code: str | None = None
    error_message: str | None = None


class PodcastEpisodeItem(BaseModel):
    episode_id: UUID
    device_uuid: str
    scope: PodcastScope
    source_doc_ids: list[str] = Field(default_factory=list)
    legacy_document_podcast_id: UUID | None = None
    legacy_mind_sync_archive_id: UUID | None = None
    mode: PodcastMode = "overview"
    focus_topic: str = ""
    target_length: PodcastLength = "medium"
    density: PodcastDensity = "balanced"
    host_a: str = "Cherry"
    host_b: str = "Ethan"
    speech_rate: PodcastSpeechRate = "normal"
    host_mode: PodcastHostMode = "solo"
    preset_id: str = ""
    preset_name: str = ""
    review_meta: dict[str, Any] = Field(default_factory=dict)
    script_engine: PodcastScriptEngine = "user_edited"
    fallback_reason: str | None = None
    theme: str = ""
    outline: list[PodcastOutlineSection] = Field(default_factory=list)
    status: PodcastEpisodeStatus = "draft"
    revision: int = 1
    options_fingerprint: str = ""
    stitched_audio_url: str = ""
    duration_sec: int = 0
    progress_sec: int = 0
    error_code: str | None = None
    error_message: str | None = None
    script_text: str = ""
    transcript: list[dict] = Field(default_factory=list)
    segments: list[PodcastSegmentItem] = Field(default_factory=list)
    cache_stats: PodcastCacheStats = Field(default_factory=PodcastCacheStats)
    capabilities: list[str] = Field(default_factory=lambda: list(PODCAST_CAPABILITIES))
    created_at: datetime
    updated_at: datetime


class PodcastAutoTriggerResponse(BaseModel):
    status: Literal["triggered", "skipped"]
    reason: str
    episode: PodcastEpisodeItem | None = None
    new_doc_count: int = 0
    period_days: int = 7
    min_new_docs: int = 3


class PodcastEpisodeDeleteResponse(BaseModel):
    episode_id: UUID
    deleted: bool
    deleted_audio: bool = False
