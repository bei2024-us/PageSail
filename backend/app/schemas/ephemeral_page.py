from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from app.schemas.translation import TargetLang

EphemeralPageMode = Literal["summary", "terminology", "translate", "checklist"]
ChecklistDateStatus = Literal["explicit", "ambiguous", "unspecified"]
MAX_EPHEMERAL_PAGES = 3
MAX_EPHEMERAL_TOTAL_CHARS = 8000


class EphemeralPageInput(BaseModel):
    page_number: int = Field(ge=1, le=5000)
    text: str = Field(min_length=1, max_length=MAX_EPHEMERAL_TOTAL_CHARS)

    @field_validator("text")
    @classmethod
    def strip_text(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Page text must not be empty")
        return value


class EphemeralPageRequest(BaseModel):
    pages: list[EphemeralPageInput] = Field(min_length=1, max_length=MAX_EPHEMERAL_PAGES)
    mode: EphemeralPageMode
    target_lang: TargetLang = "zh-CN"
    file_name: str | None = Field(default=None, max_length=200)

    @model_validator(mode="after")
    def validate_pages(self) -> "EphemeralPageRequest":
        if len({p.page_number for p in self.pages}) != len(self.pages):
            raise ValueError("Duplicate page numbers are not allowed")
        self.pages.sort(key=lambda p: p.page_number)
        if sum(len(p.text) for p in self.pages) > MAX_EPHEMERAL_TOTAL_CHARS:
            raise ValueError(f"Total text length exceeds {MAX_EPHEMERAL_TOTAL_CHARS} characters")
        return self


class EphemeralPageTerminologyItem(BaseModel):
    term: str = Field(min_length=1, max_length=120)
    explanation: str = Field(min_length=1, max_length=1200)
    source_page: int = Field(ge=1, le=5000)
    quote: str | None = Field(default=None, max_length=400)


class EphemeralPageChecklistItem(BaseModel):
    task: str = Field(min_length=1, max_length=300)
    due_date: str | None = Field(default=None, max_length=120)
    due_date_status: ChecklistDateStatus = "unspecified"
    due_date_note: str | None = Field(default=None, max_length=200)
    format_requirement: str | None = Field(default=None, max_length=200)
    submission_method: str | None = Field(default=None, max_length=200)
    source_page: int = Field(ge=1, le=5000)
    quote: str | None = Field(default=None, max_length=400)


class EphemeralPageResponse(BaseModel):
    mode: EphemeralPageMode
    page_numbers: list[int]
    coverage_label: str
    model_version: str
    content: str
    terminology_items: list[EphemeralPageTerminologyItem] = Field(default_factory=list)
    checklist_items: list[EphemeralPageChecklistItem] = Field(default_factory=list)
    target_lang: TargetLang | None = None
    persisted: Literal[False] = False
