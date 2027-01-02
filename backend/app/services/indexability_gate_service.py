"""Decide whether parsed document content belongs in long-term retrieval."""

from dataclasses import dataclass
from pathlib import Path
import re
from typing import Literal
import zlib

IndexabilityLevel = Literal["recommended", "caution", "blocked"]
_IMAGE_SUFFIXES = (".png", ".jpg", ".jpeg", ".jp2", ".webp", ".gif", ".bmp")
_LOW_CONFIDENCE = "默认暂不加入全文搜索；如需强制加入，请二次确认（识别较模糊，可能影响搜索准确度）。"
_CAUTION = "可能存在少量识别误差，建议先核对再用于精读问答。"

_STREAM_START = re.compile(rb"\bstream[ \t]*(?:\r\n?|\n)")
_TEXT_TOKEN = re.compile(rb"""\b(?:BT|ET|Tj|TJ)\b|['"]""")


def detect_scanned_pdf(path: Path | str, *, max_bytes: int = 20 * 1024 * 1024) -> bool:
    """Best-effort image-only detection; unknown or oversized inputs stay unclassified."""
    try:
        file = Path(path)
        if max_bytes <= 0 or not file.is_file() or file.stat().st_size > max_bytes:
            return False
        with file.open("rb") as source:
            data = source.read(max_bytes + 1)
        if len(data) > max_bytes or not data.startswith(b"%PDF-"):
            return False
        # One image suffices even if page dictionaries are compressed or pages are blank.
        if not re.search(rb"/Subtype\s*/Image\b", data):
            return False

        remaining = 32 * 1024 * 1024
        offset = 0
        while start := _STREAM_START.search(data, offset):
            end = data.find(b"endstream", start.end())
            if end < 0:
                return False
            header = data[offset:start.start()]
            content = data[start.end():end]
            offset = end + len(b"endstream")
            if b"/FlateDecode" in header:
                limit = min(8 * 1024 * 1024, remaining)
                decoder = zlib.decompressobj()
                content = decoder.decompress(content, limit + 1)
                if len(content) > limit or not decoder.eof:
                    return False
                remaining -= len(content)

            # Stop at the first completed text object with a show operator.
            in_text = shows_text = False
            for token in _TEXT_TOKEN.finditer(content):
                if token[0] == b"BT":
                    in_text, shows_text = True, False
                elif token[0] == b"ET":
                    if in_text and shows_text:
                        return False
                    in_text = False
                elif in_text:
                    shows_text = True
        return offset > 0 or b"%%EOF" in data
    except Exception:
        # Detection is advisory and must never prevent a parser upload.
        return False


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
                                      "临时查看或稍后处理的内容不会加入长期书架搜索。")
    if "degraded" in (parse_status, quality_status):
        return IndexabilityAssessment("blocked", False, "degraded_web", "网页正文质量不足",
                                      "未能抓取到完整网页正文，暂不加入书架搜索。")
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
    return IndexabilityAssessment("recommended", True, "readable_text", "正文可参与搜索")


def should_skip_vectorization(assessment: IndexabilityAssessment, *, indexability_override: bool = False) -> bool:
    return assessment.level == "blocked" and not indexability_override
