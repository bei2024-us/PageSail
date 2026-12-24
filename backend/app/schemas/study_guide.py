from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

DocumentPurpose = Literal["study", "record"]


class StudySkeletonItem(BaseModel):
    heading: str
    summary: str
    anchor_id: str | None = None
    page_index: int | None = None


class StudyDifficultyItem(BaseModel):
    title: str
    reason: str
    anchor_id: str | None = None
    page_index: int | None = None
    level: Literal["core", "hard", "formula"] = "hard"


class PrerequisiteConceptItem(BaseModel):
    concept: str
    brief: str


class L2BriefSegment(BaseModel):
    anchor_id: str
    heading_path: str
    brief_text: str
    page_index: int | None = None


class StudyGuideGenerateRequest(BaseModel):
    guide_version: str = Field(default="v1", min_length=1, max_length=32)
    force_regenerate: bool = False
    use_ai: bool = False


class StudyGuideItem(BaseModel):
    id: UUID
    device_uuid: str
    doc_id: UUID
    guide_version: str
    model_name: str | None = None
    skeleton: list[StudySkeletonItem]
    difficulty_items: list[StudyDifficultyItem]
    prerequisite_concepts: list[PrerequisiteConceptItem]
    status: str
    l2_brief: list[L2BriefSegment] = Field(default_factory=list)
    created_at: datetime | None = None
    updated_at: datetime | None = None
