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


class ParagraphFoldItem(BaseModel):
    anchor_id: str
    heading_path: str = ""
    takeaway: str = ""
    brief_text: str = ""
    brief_indices: list[int] = Field(default_factory=list)
    sentence_count: int = 0
    source_mode: Literal["ai", "rule"] = "rule"
    foldable: bool = True
    page_index: int | None = None


class ParagraphFoldsCoverage(BaseModel):
    ai_count: int = 0
    rule_count: int = 0
    foldable_count: int = 0
    total_blocks: int = 0


class ParagraphFoldsGenerateRequest(BaseModel):
    guide_version: str = Field(default="v1", min_length=1, max_length=32)
    force_regenerate: bool = False


class StudyGuideGenerateRequest(BaseModel):
    guide_version: str = Field(default="v1", min_length=1, max_length=32)
    force_regenerate: bool = False
    use_ai: bool = False
    include_paragraph_folds: bool = False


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
    paragraph_folds: list[ParagraphFoldItem] = Field(default_factory=list)
    content_hash: str = ""
    folds_model_name: str | None = None
    folds_stale: bool = False
    folds_coverage: ParagraphFoldsCoverage | None = None
    folds_updated_at: datetime | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None
