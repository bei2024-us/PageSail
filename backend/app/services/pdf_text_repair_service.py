"""Repair Unicode replacement chars (U+FFFD) in MinerU Markdown using the local PDF text layer."""

from __future__ import annotations

import logging
import re
import unicodedata
from pathlib import Path

logger = logging.getLogger(__name__)

_WINDOW_PAIRS: tuple[tuple[int, int], ...] = (
    (14, 14),
    (10, 10),
    (8, 8),
    (6, 6),
    (4, 4),
    (5, 2),
    (2, 5),
    (4, 1),
    (1, 4),
)

_NOISE_RE = re.compile(r"\\(?:mathcal|mathrm|mathbf|mathit|mathsf|operatorname|text|scriptstyle|big|Big)\s*\{?|[\{\}$\\]+")
_HTML_TAG_RE = re.compile(r"</?(?:sup|sub|span|div|em|strong|b|i|code)(?:\s[^>]*)?>", re.IGNORECASE)
_PAIR_MID_RE = re.compile(r"^(?P<mid><(?:sub|sup)>)\ufffd", re.IGNORECASE)


def _normalize_whitespace(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def _normalize_recovered_char(ch: str) -> str:
    if not ch:
        return ch
    code = ord(ch)
    if 0x1D400 <= code <= 0x1D7FF:
        return unicodedata.normalize("NFKC", ch)
    return ch


def _extract_pdf_text(pdf_path: Path) -> str:
    try:
        from pypdf import PdfReader
    except ImportError:
        logger.debug("pypdf not installed; skipping U+FFFD repair")
        return ""
    try:
        reader = PdfReader(str(pdf_path))
        parts: list[str] = []
        for page in reader.pages:
            page_text = page.extract_text() or ""
            if page_text:
                parts.append(page_text)
        return _normalize_whitespace(" ".join(parts))
    except Exception as exc:
        logger.warning("Failed to extract PDF text for U+FFFD repair: path=%s error=%s", pdf_path, exc)
        return ""


def _clean_anchor(fragment: str) -> str:
    cleaned = _HTML_TAG_RE.sub("", fragment)
    cleaned = _NOISE_RE.sub("", cleaned)
    return re.sub(r"\s+", " ", cleaned)


def _match_replacement_pair(
    raw_left: str,
    raw_right: str,
    compact_pdf_text: str,
    spaceless_pdf_text: str,
) -> tuple[str, str] | None:
    if "\ufffd" in raw_left:
        raw_left = raw_left.rsplit("\ufffd", 1)[1]
    if "\ufffd" in raw_right:
        raw_right = raw_right.split("\ufffd", 1)[0]

    left_norm = _clean_anchor(raw_left)
    right_norm = _clean_anchor(raw_right)
    left_nospace = left_norm.replace(" ", "")
    right_nospace = right_norm.replace(" ", "")

    for l_len, r_len in _WINDOW_PAIRS:
        l_tok = left_norm[-l_len:] if l_len else ""
        r_tok = right_norm[:r_len] if r_len else ""
        if len(l_tok.strip()) + len(r_tok.strip()) >= 3:
            pattern = re.escape(l_tok) + r"\s*([^\s])\s*([^\s])\s*" + re.escape(r_tok)
            matches = re.findall(pattern, compact_pdf_text)
            unique = {
                (_normalize_recovered_char(m[0]), _normalize_recovered_char(m[1]))
                for m in matches
                if m[0] and m[1] and m[0] != "\ufffd" and m[1] != "\ufffd"
            }
            if len(unique) == 1:
                return next(iter(unique))

        ls_tok = left_nospace[-l_len:] if l_len else ""
        rs_tok = right_nospace[:r_len] if r_len else ""
        if len(ls_tok) + len(rs_tok) < 4:
            continue
        sp_pattern = re.escape(ls_tok) + r"(.)(.)" + re.escape(rs_tok)
        sp_matches = re.findall(sp_pattern, spaceless_pdf_text)
        sp_unique = {
            (_normalize_recovered_char(m[0]), _normalize_recovered_char(m[1]))
            for m in sp_matches
            if m[0] and m[1] and m[0] != "\ufffd" and m[1] != "\ufffd"
        }
        if len(sp_unique) == 1:
            return next(iter(sp_unique))

    return None


def _match_replacement_char(
    raw_left: str,
    raw_right: str,
    compact_pdf_text: str,
    spaceless_pdf_text: str,
) -> str | None:
    # Stop anchors at any adjacent replacement char so matching stays crisp.
    if "\ufffd" in raw_left:
        raw_left = raw_left.rsplit("\ufffd", 1)[1]
    if "\ufffd" in raw_right:
        raw_right = raw_right.split("\ufffd", 1)[0]

    left_norm = _clean_anchor(raw_left)
    right_norm = _clean_anchor(raw_right)
    left_nospace = left_norm.replace(" ", "")
    right_nospace = right_norm.replace(" ", "")

    for l_len, r_len in _WINDOW_PAIRS:
        l_tok = left_norm[-l_len:] if l_len else ""
        r_tok = right_norm[:r_len] if r_len else ""
        if len(l_tok.strip()) + len(r_tok.strip()) < 3:
            continue
        pattern = re.escape(l_tok) + r"\s*([^\s])\s*" + re.escape(r_tok)
        matches = re.findall(pattern, compact_pdf_text)
        unique = {_normalize_recovered_char(m) for m in matches if m and m != "\ufffd"}
        if len(unique) == 1:
            return next(iter(unique))

        # Spaceless fallback catches MinerU/PDF spacing differences (e.g., "Seq- 𝐵 = 4" vs "Seq-B=4").
        ls_tok = left_nospace[-l_len:] if l_len else ""
        rs_tok = right_nospace[:r_len] if r_len else ""
        if len(ls_tok) + len(rs_tok) < 4:
            continue
        sp_pattern = re.escape(ls_tok) + r"(.)" + re.escape(rs_tok)
        sp_matches = re.findall(sp_pattern, spaceless_pdf_text)
        sp_unique = {_normalize_recovered_char(m) for m in sp_matches if m and m != "\ufffd"}
        if len(sp_unique) == 1:
            return next(iter(sp_unique))

    return None


def repair_pdf_replacement_chars(
    markdown_text: str,
    pdf_path: Path,
    *,
    extracted_pdf_text: str | None = None,
) -> str:
    """Replace U+FFFD placeholders in MinerU Markdown using exact context from the PDF text layer."""
    if "\ufffd" not in markdown_text:
        return markdown_text
    if extracted_pdf_text is None:
        if not pdf_path.exists():
            return markdown_text
        extracted_pdf_text = _extract_pdf_text(pdf_path)
    compact_pdf = _normalize_whitespace(extracted_pdf_text)
    if not compact_pdf:
        return markdown_text
    spaceless_pdf = compact_pdf.replace(" ", "")

    result_parts: list[str] = []
    cursor = 0
    repaired = 0
    while True:
        idx = markdown_text.find("\ufffd", cursor)
        if idx < 0:
            result_parts.append(markdown_text[cursor:])
            break
        result_parts.append(markdown_text[cursor:idx])
        raw_left = markdown_text[max(0, idx - 32):idx]
        pair_match = _PAIR_MID_RE.match(markdown_text[idx + 1:idx + 16])
        if pair_match:
            mid = pair_match.group("mid")
            second_idx = idx + 1 + len(mid)
            raw_right_after_second = markdown_text[second_idx + 1:min(len(markdown_text), second_idx + 33)]
            pair = _match_replacement_pair(raw_left, raw_right_after_second, compact_pdf, spaceless_pdf)
            if pair is not None:
                result_parts.append(f"{pair[0]}{mid}{pair[1]}")
                repaired += 2
                cursor = second_idx + 1
                continue
        raw_right = markdown_text[idx + 1:min(len(markdown_text), idx + 33)]
        replacement = _match_replacement_char(raw_left, raw_right, compact_pdf, spaceless_pdf)
        if replacement is not None:
            result_parts.append(replacement)
            repaired += 1
        else:
            result_parts.append("\ufffd")
        cursor = idx + 1

    if repaired:
        logger.info("Repaired %d U+FFFD replacement chars using PDF text layer", repaired)
    return "".join(result_parts)
