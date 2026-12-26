"""File type, size and signature checks for document and voice uploads."""

import mimetypes
from pathlib import Path
import re
import uuid as uuid_lib

from fastapi import HTTPException, UploadFile

from app.core.config import settings
from app.core.security import ValidatedUpload, read_upload_to_temp


MARKDOWN_UPLOAD_SUFFIXES = {".md", ".markdown"}
UPLOAD_ALLOWED_SUFFIXES = {
    ".pdf",
    ".doc",
    ".docx",
    ".ppt",
    ".pptx",
    ".png",
    ".jpg",
    ".jpeg",
    ".jp2",
    ".webp",
    ".gif",
    ".bmp",
    ".html",
    *MARKDOWN_UPLOAD_SUFFIXES,
}
VOICE_ALLOWED_SUFFIXES = {
    ".aac",
    ".m4a",
    ".mp3",
    ".mp4",
    ".ogg",
    ".wav",
    ".webm",
}
AUDIO_PROXY_ALLOWED_SUFFIXES = VOICE_ALLOWED_SUFFIXES | {".flac"}
UPLOAD_ALLOWED_CONTENT_TYPES = {
    ".pdf": {"application/pdf", "application/octet-stream"},
    ".doc": {"application/msword", "application/octet-stream"},
    ".docx": {"application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/zip", "application/octet-stream"},
    ".ppt": {"application/vnd.ms-powerpoint", "application/octet-stream"},
    ".pptx": {"application/vnd.openxmlformats-officedocument.presentationml.presentation", "application/zip", "application/octet-stream"},
    ".png": {"image/png", "application/octet-stream"},
    ".jpg": {"image/jpeg", "application/octet-stream"},
    ".jpeg": {"image/jpeg", "application/octet-stream"},
    ".jp2": {"image/jp2", "image/jpeg", "application/octet-stream"},
    ".webp": {"image/webp", "application/octet-stream"},
    ".gif": {"image/gif", "application/octet-stream"},
    ".bmp": {"image/bmp", "application/octet-stream"},
    ".html": {"text/html", "application/xhtml+xml", "text/plain", "application/octet-stream"},
    ".md": {"text/markdown", "text/plain", "application/octet-stream"},
    ".markdown": {"text/markdown", "text/plain", "application/octet-stream"},
}
VOICE_ALLOWED_CONTENT_TYPES = {
    ".aac": {"audio/aac", "audio/x-aac", "application/octet-stream"},
    ".m4a": {"audio/mp4", "audio/x-m4a", "application/mp4", "application/octet-stream"},
    ".mp3": {"audio/mpeg", "audio/mp3", "application/octet-stream"},
    ".mp4": {"audio/mp4", "video/mp4", "application/mp4", "application/octet-stream"},
    ".ogg": {"audio/ogg", "application/ogg", "application/octet-stream"},
    ".wav": {"audio/wav", "audio/x-wav", "audio/wave", "application/octet-stream"},
    ".webm": {"audio/webm", "video/webm", "application/octet-stream"},
}


def normalize_content_type(content_type: str | None) -> str:
    return (content_type or "").split(";")[0].strip().lower()


def validate_content_type(*, suffix: str, content_type: str | None, allowed: dict[str, set[str]]) -> None:
    normalized = normalize_content_type(content_type)
    if not normalized:
        return
    allowed_types = allowed.get(suffix, set())
    if normalized not in allowed_types:
        raise HTTPException(status_code=415, detail="Uploaded file MIME type does not match its extension")


def looks_like_text(head: bytes) -> bool:
    if b"\x00" in head:
        return False
    try:
        head.decode("utf-8")
        return True
    except UnicodeDecodeError:
        return False


def has_zip_office_signature(head: bytes) -> bool:
    return head.startswith(b"PK\x03\x04") or head.startswith(b"PK\x05\x06") or head.startswith(b"PK\x07\x08")


def has_doc_signature(head: bytes) -> bool:
    return head.startswith(bytes.fromhex("D0CF11E0A1B11AE1"))


def has_mp3_signature(head: bytes) -> bool:
    return head.startswith(b"ID3") or (len(head) >= 2 and head[0] == 0xFF and (head[1] & 0xE0) == 0xE0)


def has_mp4_signature(head: bytes) -> bool:
    return len(head) >= 12 and head[4:8] == b"ftyp"


def has_aac_signature(head: bytes) -> bool:
    return len(head) >= 2 and head[0] == 0xFF and (head[1] & 0xF0) == 0xF0


def validate_document_magic(suffix: str, head: bytes) -> None:
    checks = {
        ".pdf": lambda b: b.startswith(b"%PDF-"),
        ".doc": has_doc_signature,
        ".docx": has_zip_office_signature,
        ".ppt": has_doc_signature,
        ".pptx": has_zip_office_signature,
        ".png": lambda b: b.startswith(b"\x89PNG\r\n\x1a\n"),
        ".jpg": lambda b: b.startswith(b"\xff\xd8\xff"),
        ".jpeg": lambda b: b.startswith(b"\xff\xd8\xff"),
        ".jp2": lambda b: b.startswith(b"\x00\x00\x00\x0cjP  \r\n\x87\n") or b.startswith(b"\xffO\xffQ"),
        ".webp": lambda b: len(b) >= 12 and b[:4] == b"RIFF" and b[8:12] == b"WEBP",
        ".gif": lambda b: b.startswith(b"GIF87a") or b.startswith(b"GIF89a"),
        ".bmp": lambda b: b.startswith(b"BM"),
        ".html": lambda b: looks_like_text(b) and b.lstrip()[:20].lower().startswith((b"<!doctype html", b"<html", b"<")),
        ".md": looks_like_text,
        ".markdown": looks_like_text,
    }
    checker = checks.get(suffix)
    if checker and not checker(head):
        raise HTTPException(status_code=415, detail="Uploaded file content does not match its extension")


def validate_voice_magic(suffix: str, head: bytes) -> None:
    checks = {
        ".aac": has_aac_signature,
        ".m4a": has_mp4_signature,
        ".mp3": has_mp3_signature,
        ".mp4": has_mp4_signature,
        ".ogg": lambda b: b.startswith(b"OggS"),
        ".wav": lambda b: len(b) >= 12 and b[:4] == b"RIFF" and b[8:12] == b"WAVE",
        ".webm": lambda b: b.startswith(bytes.fromhex("1A45DFA3")),
    }
    checker = checks.get(suffix)
    if checker and not checker(head):
        raise HTTPException(status_code=415, detail="Uploaded voice note content does not match its extension")


async def store_validated_document_upload(file: UploadFile, *, suffix: str) -> ValidatedUpload:
    validate_content_type(suffix=suffix, content_type=file.content_type, allowed=UPLOAD_ALLOWED_CONTENT_TYPES)
    upload = await read_upload_to_temp(
        file,
        suffix=suffix,
        max_bytes=settings.document_upload_max_bytes,
    )
    try:
        validate_document_magic(suffix, upload.head)
    except Exception:
        upload.path.unlink(missing_ok=True)
        raise
    return upload


async def store_validated_voice_upload(file: UploadFile, *, suffix: str) -> ValidatedUpload:
    validate_content_type(suffix=suffix, content_type=file.content_type, allowed=VOICE_ALLOWED_CONTENT_TYPES)
    upload = await read_upload_to_temp(
        file,
        suffix=suffix,
        max_bytes=settings.voice_note_upload_max_bytes,
    )
    try:
        validate_voice_magic(suffix, upload.head)
    except Exception:
        upload.path.unlink(missing_ok=True)
        raise
    return upload


def normalize_uploaded_title(filename: str) -> str:
    stem = Path(filename).stem.strip()
    if not stem:
        return "未命名文档"
    normalized = re.sub(r"[_\-]+", " ", stem)
    normalized = re.sub(r"\s+", " ", normalized).strip()
    return normalized or "未命名文档"


def infer_document_type(filename: str) -> str:
    suffix = Path(filename).suffix.lower()
    if suffix in MARKDOWN_UPLOAD_SUFFIXES:
        return "markdown"
    if suffix == ".pdf":
        return "pdf"
    if suffix == ".doc":
        return "doc"
    if suffix == ".docx":
        return "docx"
    if suffix == ".ppt":
        return "ppt"
    if suffix == ".pptx":
        return "pptx"
    if suffix in {".png", ".jpg", ".jpeg", ".jp2", ".webp", ".gif", ".bmp"}:
        return "image"
    if suffix == ".html":
        return "html"
    return "text"


def infer_voice_suffix(filename: str, content_type: str | None) -> str:
    suffix = Path(filename).suffix.lower()
    if suffix in VOICE_ALLOWED_SUFFIXES:
        return suffix

    normalized_type = (content_type or "").split(";")[0].strip().lower()
    guessed_suffix = mimetypes.guess_extension(normalized_type) if normalized_type else None
    if guessed_suffix in VOICE_ALLOWED_SUFFIXES:
        return guessed_suffix
    return ".webm"


def normalize_idempotency_key(value: str | None) -> str | None:
    if not value:
        return None
    try:
        return str(uuid_lib.UUID(value.strip()))
    except (ValueError, AttributeError):
        raise HTTPException(status_code=400, detail="Invalid X-Idempotency-Key")
