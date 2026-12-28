"""Pydantic schemas for single-document podcast APIs."""

from datetime import datetime
from uuid import UUID
from typing import Literal

from app.schemas.evidence import EvidenceRef
from app.schemas.podcast_orchestration import PodcastDensity, PodcastLength, PodcastMode
from pydantic import BaseModel, Field

TtsSpeechRate = Literal["slow", "normal", "fast"]
TtsVoice = Literal["Elias", "Ethan"]


class DocumentPodcastGenerateRequest(BaseModel):
    force_regenerate: bool = False
    speech_rate: TtsSpeechRate = "normal"
    tts_voice: TtsVoice | None = None
    host_a: Literal["Cherry", "Serena", "Elias", "Ethan", "Neil", "Eldric Sage"] | None = None
    host_b: Literal["Cherry", "Serena", "Elias", "Ethan", "Neil", "Eldric Sage"] | None = None
    mode: PodcastMode = "overview"
    focus_topic: str = Field(default="", max_length=120)
    target_length: PodcastLength = "medium"
    density: PodcastDensity = "balanced"


class DocumentPodcastProgressUpdateRequest(BaseModel):
    progress_sec: int
    duration_sec: int


class DocumentPodcastTranscriptChunk(BaseModel):
    id: str
    speaker: str
    text: str
    startTime: float | None = None
    endTime: float | None = None
    voice: str | None = None
    source_doc_id: str
    source_paragraph_id: str | None = None
    source_paragraph_index: int
    evidence_refs: list[EvidenceRef] = Field(default_factory=list)


class DocumentPodcastItem(BaseModel):
    podcast_id: UUID
    doc_id: UUID
    device_uuid: str
    theme: str
    status: str
    audio_url: str
    script_text: str
    error_code: str | None = None
    error_message: str | None = None
    progress_sec: int = 0
    duration_sec: int = 0
    transcript: list[DocumentPodcastTranscriptChunk] = Field(default_factory=list)
    episode_id: UUID | None = None
    capabilities: list[str] = Field(default_factory=list)
    created_at: datetime


class DocumentPodcastProgressUpdateResponse(BaseModel):
    podcast_id: UUID
    doc_id: UUID
    device_uuid: str
    progress_sec: int
    duration_sec: int
    updated_at: datetime
