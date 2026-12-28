"""Pydantic schemas for mind sync APIs."""

from datetime import datetime
from uuid import UUID
from typing import Literal

from app.schemas.podcast_orchestration import PodcastDensity, PodcastLength, PodcastMode
from pydantic import BaseModel, Field

TtsSpeechRate = Literal["slow", "normal", "fast"]
TtsVoice = Literal["Elias", "Ethan"]


class MindSyncTriggerRequest(BaseModel):
    """Manual trigger payload for mind sync archive generation."""

    force_regenerate: bool = False
    source_doc_ids: list[UUID] | None = Field(default=None, max_length=5)
    speech_rate: TtsSpeechRate = "normal"
    tts_voice: TtsVoice | None = None
    host_a: Literal["Cherry", "Serena", "Elias", "Ethan", "Neil", "Eldric Sage"] | None = None
    host_b: Literal["Cherry", "Serena", "Elias", "Ethan", "Neil", "Eldric Sage"] | None = None
    mode: PodcastMode = "overview"
    focus_topic: str = Field(default="", max_length=120)
    target_length: PodcastLength = "medium"
    density: PodcastDensity = "balanced"


class MindSyncTriggerResponse(BaseModel):
    """Placeholder trigger response for Quest 3.4 step 2."""

    archive_id: UUID
    device_uuid: str
    theme: str
    status: str
    audio_url: str
    script_text: str
    error_code: str | None = None
    error_message: str | None = None
    transcript: list[dict] = Field(default_factory=list)
    source_doc_ids: list[str]
    episode_id: UUID | None = None
    capabilities: list[str] = Field(default_factory=list)
    created_at: datetime


class MindSyncAutoTriggerRequest(BaseModel):
    """Lightweight periodic auto-trigger check payload."""

    host_a: Literal["Cherry", "Serena", "Elias", "Ethan", "Neil", "Eldric Sage"] | None = None
    host_b: Literal["Cherry", "Serena", "Elias", "Ethan", "Neil", "Eldric Sage"] | None = None
    mode: PodcastMode = "overview"
    focus_topic: str = Field(default="", max_length=120)
    target_length: PodcastLength = "medium"
    density: PodcastDensity = "balanced"
    enabled: bool = True
    period_days: int = Field(default=7, ge=1, le=90)
    min_new_docs: int = Field(default=2, ge=1, le=50)
    max_source_docs: int = Field(default=5, ge=1, le=20)
    dry_run: bool = False


MindSyncAutoTriggerStatus = Literal["triggered", "skipped"]
MindSyncAutoTriggerReason = Literal[
    "triggered",
    "disabled",
    "pending_exists",
    "not_due",
    "not_enough_new_docs",
    "no_documents",
    "dry_run",
]


class MindSyncAutoTriggerResponse(BaseModel):
    """Auto-trigger decision payload for the lightweight B plan."""

    status: MindSyncAutoTriggerStatus
    reason: MindSyncAutoTriggerReason
    archive: MindSyncTriggerResponse | None = None
    latest_archive_at: datetime | None = None
    next_eligible_at: datetime | None = None
    new_doc_count: int = 0
    period_days: int
    min_new_docs: int


class MindSyncLatestResponse(BaseModel):
    """Latest mind sync archive payload for frontend polling."""

    archive_id: UUID
    device_uuid: str
    theme: str
    status: str
    audio_url: str
    script_text: str
    error_code: str | None = None
    error_message: str | None = None
    transcript: list[dict] = Field(default_factory=list)
    source_doc_ids: list[str]
    progress_sec: int
    duration_sec: int
    episode_id: UUID | None = None
    capabilities: list[str] = Field(default_factory=list)
    created_at: datetime


class MindSyncProgressUpdateRequest(BaseModel):
    """Playback progress sync payload."""

    progress_sec: int
    duration_sec: int = 0


class MindSyncProgressUpdateResponse(BaseModel):
    """Progress update response payload."""

    archive_id: UUID
    device_uuid: str
    progress_sec: int
    duration_sec: int
    updated_at: datetime


class MindSyncDeleteResponse(BaseModel):
    """Archive delete response payload."""

    archive_id: UUID
    deleted: bool
    deleted_audio: bool = False
