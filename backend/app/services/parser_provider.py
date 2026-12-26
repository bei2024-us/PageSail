"""Provider-neutral document parsing and configuration-based routing."""

from dataclasses import asdict, dataclass, field
import inspect
from pathlib import Path
from typing import Protocol

from app.core.config import settings
from app.services import mineru_image_service, mineru_parser_service, paddleocr_parser_service


@dataclass(frozen=True)
class ParsedBlockAnchor:
    block_id: str
    block_type: str
    page_index: int | None
    bbox: list[float] | None
    text_excerpt: str
    heading_path: str = ""

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class ParsedDocumentResult:
    provider: str
    requested_provider: str
    fallback_reason: str | None
    markdown_text: str
    block_anchors: list[ParsedBlockAnchor]
    image_assets: list[dict] = field(default_factory=list)
    provider_task_id: str | None = None
    provider_batch_id: str | None = None
    raw_task_result: object | None = None


class DocumentParserProvider(Protocol):
    name: str

    def is_available(self) -> bool: ...

    def parse(self, source: str | Path, *, data_id: str | None = None) -> ParsedDocumentResult: ...


def _anchor(provider: str, block: mineru_image_service.MinerUBlockAnchor | paddleocr_parser_service.PaddleOCRBlockAnchor) -> ParsedBlockAnchor:
    return ParsedBlockAnchor(f"{provider}_{block.index}", block.block_type, block.page_index,
                             block.bbox, block.text_excerpt)


class MinerUParserProvider:
    name = "mineru"

    def is_available(self) -> bool:
        return bool(settings.mineru_api_key.strip())

    def parse(
        self, source: str | Path, *, data_id: str | None = None, parse_fn=None,
        keep_zip: bool = False,
    ) -> ParsedDocumentResult:
        selected_parse_fn = parse_fn or mineru_parser_service.parse_document
        kwargs = {"data_id": data_id}
        if keep_zip:
            try:
                accepts_keep_zip = "keep_zip" in inspect.signature(selected_parse_fn).parameters
            except (TypeError, ValueError):
                accepts_keep_zip = False
            if accepts_keep_zip:
                kwargs["keep_zip"] = True
        task = selected_parse_fn(source, **kwargs)
        result = ParsedDocumentResult(self.name, self.name, None, task.markdown, [],
                                      provider_task_id=task.task_id, provider_batch_id=task.batch_id,
                                      raw_task_result=task)
        if getattr(task, "full_zip_url", None):
            try:
                inspection = mineru_image_service.inspect_image_assets_from_task_result(task)
            except Exception:
                # Optional layout metadata must not invalidate already parsed Markdown.
                return result
            result.block_anchors = [_anchor(self.name, block) for block in inspection.block_anchors]
            result.image_assets = [asdict(asset) for asset in inspection.image_assets]
        return result


class PaddleOCRParserProvider:
    name = "paddleocr"

    def is_available(self) -> bool:
        return paddleocr_parser_service.is_paddleocr_configured()

    def parse(self, source: str | Path, *, data_id: str | None = None) -> ParsedDocumentResult:
        task = paddleocr_parser_service.parse_document_with_paddleocr(source, data_id=data_id)
        return ParsedDocumentResult(self.name, self.name, None, task.markdown_text,
                                    [_anchor(self.name, block) for block in task.block_anchors],
                                    provider_task_id=task.job_id)


def resolve_parser_provider(
    preferred: str | None = None, *, is_scanned_or_image: bool = False,
) -> tuple[DocumentParserProvider, str | None]:
    requested = (settings.document_parser_provider if preferred is None else preferred).strip().lower()
    return MinerUParserProvider(), "paddleocr_disabled" if requested == "paddleocr" else None


def parse_with_provider(
    source: str | Path, *, preferred: str | None = None, is_scanned_or_image: bool = False,
    data_id: str | None = None, mineru_parse_fn=None, keep_zip: bool = False,
) -> ParsedDocumentResult:
    requested = (settings.document_parser_provider if preferred is None else preferred).strip().lower()
    provider, reason = resolve_parser_provider(requested, is_scanned_or_image=is_scanned_or_image)
    if isinstance(provider, MinerUParserProvider):
        result = provider.parse(source, data_id=data_id, parse_fn=mineru_parse_fn, keep_zip=keep_zip)
    else:
        result = provider.parse(source, data_id=data_id)
    result.requested_provider = requested
    result.fallback_reason = reason
    return result
