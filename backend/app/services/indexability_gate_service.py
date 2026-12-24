"""Decide whether parsed document content belongs in long-term retrieval."""

from dataclasses import dataclass
from typing import Literal

IndexabilityLevel = Literal["recommended", "caution", "blocked"]
_IMAGE_SUFFIXES = (".png", ".jpg", ".jpeg", ".jp2", ".webp", ".gif", ".bmp")
_LOW_CONFIDENCE = "默认关闭正文向量化；如坚持强制入库，需二次确认（低置信度，可能污染向量库）。"
_CAUTION = "可能存在少量识别误差，建议先核对再用于精读问答。"


@dataclass(frozen=True)
class IndexabilityAssessment:
    level: IndexabilityLevel
    should_vectorize_by_default: bool
    reason_code: str
    reason: str
    warning_banner: str | None = None


def evaluate_indexability(
    *, document_type: str | None, parse_status: str | None = None,
    quality_status: str | None = None, raw_content: str = "",
    source_file_name: str | None = None, parser_provider: str | None = None,
    image_assets: list[dict] | None = None, ocr_confidence: float | None = None,
    is_handwritten: bool = False, is_scanned_pdf: bool = False, open_mode: str = "library",
) -> IndexabilityAssessment:
    kind = (document_type or "").strip().lower()
    if open_mode in {"temp_view", "read_later"}:
        return IndexabilityAssessment("blocked", False, "temp_open_mode", "临时内容",
                                      "临时查看或稍后处理的内容不会进入长期向量库。")
    if "degraded" in (parse_status, quality_status):
        return IndexabilityAssessment("blocked", False, "degraded_web", "网页正文质量不足",
                                      "网页解析已降级，不能加入知识库。")
    if is_handwritten or kind == "image" or (source_file_name or "").lower().endswith(_IMAGE_SUFFIXES):
        return IndexabilityAssessment("blocked", False, "image_or_handwritten", "图片或手写内容", _LOW_CONFIDENCE)
    if (ocr_confidence is not None and ocr_confidence < 0.45) or (
        kind == "pdf" and parse_status == "ready" and len("".join(raw_content.split())) < 40
    ):
        return IndexabilityAssessment("blocked", False, "low_ocr_yield", "识别置信度低或正文过短", _LOW_CONFIDENCE)
    if kind in {"ppt", "pptx", "voice_note"}:
        return IndexabilityAssessment("caution", True, "ocr_or_asr_document", "幻灯片或语音转写", _CAUTION)
    if is_scanned_pdf or (ocr_confidence is not None and ocr_confidence < 0.75) or (
        kind == "pdf" and parser_provider == "paddleocr"
    ):
        return IndexabilityAssessment("caution", True, "scanned_pdf", "扫描或识别文本", _CAUTION)
    return IndexabilityAssessment("recommended", True, "readable_text", "正文可直接索引")


def should_skip_vectorization(assessment: IndexabilityAssessment, *, indexability_override: bool = False) -> bool:
    return assessment.level == "blocked" and not indexability_override
