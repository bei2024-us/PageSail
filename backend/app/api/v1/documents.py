"""Document CRUD and single-document podcast endpoints."""

from collections import OrderedDict
from datetime import datetime, timedelta, timezone
import hashlib
import mimetypes
import logging
import functools
from pathlib import Path
import re
import threading
from typing import Annotated
from urllib.parse import unquote, urlparse
from uuid import UUID
import uuid as uuid_lib
from weakref import WeakValueDictionary

import anyio
import httpx
from fastapi import APIRouter, BackgroundTasks, Body, Depends, File, Form, Header, HTTPException, Query, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BeforeValidator

from app.api.v1.rag import clear_inline_rag_cache
from app.core.db import get_supabase_client
from app.core.deps import get_device_uuid
from app.core.errors import internal_error
from app.core.rate_limit import enforce_paid_rate_limit
from app.core.scoped_db import scoped_client
from app.core.background_executor import schedule_background_task
from app.core.http_timeouts import upstream_timeout
from app.core.security import (
    ValidatedUpload,
    iter_limited_stream,
    open_public_stream,
    parse_allowed_hosts,
    read_upload_to_temp,
    validate_public_http_url,
)
from app.core.config import settings
from app.schemas.document import (
    DocumentDuplicateCheckRequest,
    DocumentDuplicateCheckResponse,
    DocumentDuplicateMatch,
    DocumentSourceUrlResponse,
    DocumentCreate,
    DocumentCreateResponse,
    DocumentDeleteResponse,
    DocumentLinkImportRequest,
    DocumentLinkImportResponse,
    DocumentItem,
    DocumentParseTaskItem,
    DocumentPurposeUpdateRequest,
    DocumentPurposeUpdateResponse,
    DocumentRevectorizeRequest,
    DocumentRevectorizeResponse,
    DocumentTitleUpdateRequest,
    DocumentTitleUpdateResponse,
    DocumentUploadResponse,
)
from app.schemas.study_guide import DocumentPurpose
from app.schemas.document_podcast import (
    DocumentPodcastGenerateRequest,
    DocumentPodcastItem,
    DocumentPodcastProgressUpdateRequest,
    DocumentPodcastProgressUpdateResponse,
)
from app.services.mineru_parser_service import (
    MinerUParseError,
    extract_title_from_markdown,
    normalize_mineru_markdown,
    parse_local_document,
)
from app.services.mineru_image_service import rewrite_markdown_image_urls, upload_image_assets_from_task_result
from app.services.asr_service import summarize_voice_note_transcript, transcribe_voice_note
from app.services.background_job_service import (
    BACKGROUND_JOBS_TABLE,
    claim_stale_background_jobs_for_replay,
    create_background_job,
    get_latest_background_job,
    has_active_fresh_background_job,
    is_stale_resource,
    mark_background_job_failed,
    mark_background_job_processing,
    mark_background_job_ready,
    mark_stale_background_jobs_failed,
)
from app.services.object_deletion_service import (
    enqueue_pending_object_deletion_from_key,
    enqueue_pending_object_deletion_from_public_url,
    retry_pending_object_deletions,
)
from app.services.parser_service import fetch_clean_markdown, fetch_clean_markdown_with_source
from app.services.prompt_safety import sanitize_untrusted_audio_text
from app.services.tts_service import synthesize_measured_podcast, synthesize_podcast_to_oss
from app.utils.oss_client import (
    delete_file_by_object_key, delete_file_by_public_url, is_oss_configured,
    extract_object_key_from_public_url, is_valid_source_object_key_for_device, playback_url,
    sign_owned_document_image_url, sign_source_url, upload_file, upload_source_original,
)
from app.services.parser_provider import ParsedBlockAnchor, parse_with_provider
from app.services.indexability_gate_service import detect_scanned_pdf, evaluate_indexability, should_skip_vectorization
from app.services.vectorizer_service import chunk_and_store
from app.utils.chroma_client import get_or_create_collection
from app.services.web_content_cleaner_service import clean_web_markdown, normalize_web_document_title
from app.services.web_quality_service import build_degraded_web_markdown, inspect_web_markdown

_DEFAULT_MARKDOWN_FETCH = fetch_clean_markdown
router = APIRouter(prefix="/api/v1/documents", tags=["Documents"])


def _offload_sync_route(fn):
    @functools.wraps(fn)
    async def wrapper(*args, **kwargs):
        return await anyio.to_thread.run_sync(functools.partial(fn, *args, **kwargs))

    return wrapper
logger = logging.getLogger(__name__)

_DOC_PODCAST_ERROR_UNKNOWN = "DOC_PODCAST_UNKNOWN"
_DOC_PODCAST_ERROR_TIMEOUT = "DOC_PODCAST_TTS_TIMEOUT"
_DOC_PODCAST_ERROR_AUTH = "DOC_PODCAST_TTS_AUTH"
_DOC_PODCAST_ERROR_INVALID_PARAM = "DOC_PODCAST_TTS_INVALID_PARAM"
_DOC_PODCAST_ERROR_RATE_LIMIT = "DOC_PODCAST_TTS_RATE_LIMIT"
_DOC_PODCAST_ERROR_NETWORK = "DOC_PODCAST_TTS_NETWORK"
_DOC_PODCAST_ERROR_STALE = "DOC_PODCAST_STALE"
_DOC_PODCAST_FALLBACK_MESSAGE = "伴读播客生成失败，请稍后重试"
_DOC_PODCAST_ERROR_MESSAGES = {
    _DOC_PODCAST_ERROR_TIMEOUT: "生成超时，请稍后重试",
    _DOC_PODCAST_ERROR_AUTH: "音频服务暂不可用，请稍后重试",
    _DOC_PODCAST_ERROR_INVALID_PARAM: "生成参数有误，请稍后重试",
    _DOC_PODCAST_ERROR_RATE_LIMIT: "服务繁忙，请稍后重试",
    _DOC_PODCAST_ERROR_NETWORK: "网络异常，请检查后重试",
    _DOC_PODCAST_ERROR_STALE: "生成超时（服务可能已重启），请重试",
}
_DOC_PODCAST_STALE_MINUTES = 10
_DOCUMENT_PARSE_STALE_MINUTES = 10
_DOCUMENT_UPLOAD_PROVIDER = "mineru"
_MARKDOWN_UPLOAD_PROVIDER = "markdown"
_BACKGROUND_JOB_DOCUMENT_PARSE = "document_parse"
_BACKGROUND_JOB_DOCUMENT_PODCAST = "document_podcast"
_DOCUMENT_PARSE_ERROR_STALE = "DOCUMENT_PARSE_STALE"
_DOCUMENT_PARSE_STALE_MESSAGE = "解析任务已中断（服务可能已重启），请重新上传"
_DOCUMENT_VECTORIZE_MAX_ATTEMPTS = 2
_UPLOAD_TASKS_LOCK = threading.Lock()
_BACKGROUND_ENQUEUE_LOCKS = WeakValueDictionary()
_BACKGROUND_ENQUEUE_LOCKS_GUARD = threading.Lock()


def _get_background_enqueue_lock(device_uuid: str, job_type: str, resource_id: str) -> threading.Lock:
    key = (device_uuid, job_type, resource_id)
    with _BACKGROUND_ENQUEUE_LOCKS_GUARD:
        lock = _BACKGROUND_ENQUEUE_LOCKS.get(key)
        if lock is None:
            lock = _BACKGROUND_ENQUEUE_LOCKS[key] = threading.Lock()
        return lock


_MAX_UPLOAD_TASKS = 500
_UPLOAD_TASKS = OrderedDict[str, dict]()
_DOCUMENT_LIST_DEFAULT_LIMIT = 50
_DOCUMENT_LIST_MAX_LIMIT = 100
_DOCUMENT_LIST_PREVIEW_CHARS = 1200
_MARKDOWN_UPLOAD_SUFFIXES = {".md", ".markdown"}
_UPLOAD_ALLOWED_SUFFIXES = {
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
    *_MARKDOWN_UPLOAD_SUFFIXES,
}
_VOICE_ALLOWED_SUFFIXES = {
    ".aac",
    ".m4a",
    ".mp3",
    ".mp4",
    ".ogg",
    ".wav",
    ".webm",
}
_AUDIO_PROXY_ALLOWED_SUFFIXES = _VOICE_ALLOWED_SUFFIXES | {".flac"}
_UPLOAD_ALLOWED_CONTENT_TYPES = {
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
_VOICE_ALLOWED_CONTENT_TYPES = {
    ".aac": {"audio/aac", "audio/x-aac", "application/octet-stream"},
    ".m4a": {"audio/mp4", "audio/x-m4a", "application/mp4", "application/octet-stream"},
    ".mp3": {"audio/mpeg", "audio/mp3", "application/octet-stream"},
    ".mp4": {"audio/mp4", "video/mp4", "application/mp4", "application/octet-stream"},
    ".ogg": {"audio/ogg", "application/ogg", "application/octet-stream"},
    ".wav": {"audio/wav", "audio/x-wav", "audio/wave", "application/octet-stream"},
    ".webm": {"audio/webm", "video/webm", "application/octet-stream"},
}


def _normalize_content_type(content_type: str | None) -> str:
    return (content_type or "").split(";")[0].strip().lower()


def _validate_content_type(*, suffix: str, content_type: str | None, allowed: dict[str, set[str]]) -> None:
    normalized = _normalize_content_type(content_type)
    if not normalized:
        return
    allowed_types = allowed.get(suffix, set())
    if normalized not in allowed_types:
        raise HTTPException(status_code=415, detail="Uploaded file MIME type does not match its extension")


def _looks_like_text(head: bytes) -> bool:
    if b"\x00" in head:
        return False
    try:
        head.decode("utf-8")
        return True
    except UnicodeDecodeError:
        return False


def _has_zip_office_signature(head: bytes) -> bool:
    return head.startswith(b"PK\x03\x04") or head.startswith(b"PK\x05\x06") or head.startswith(b"PK\x07\x08")


def _has_doc_signature(head: bytes) -> bool:
    return head.startswith(bytes.fromhex("D0CF11E0A1B11AE1"))


def _has_mp3_signature(head: bytes) -> bool:
    return head.startswith(b"ID3") or (len(head) >= 2 and head[0] == 0xFF and (head[1] & 0xE0) == 0xE0)


def _has_mp4_signature(head: bytes) -> bool:
    return len(head) >= 12 and head[4:8] == b"ftyp"


def _has_aac_signature(head: bytes) -> bool:
    return len(head) >= 2 and head[0] == 0xFF and (head[1] & 0xF0) == 0xF0


def _validate_document_magic(suffix: str, head: bytes) -> None:
    checks = {
        ".pdf": lambda b: b.startswith(b"%PDF-"),
        ".doc": _has_doc_signature,
        ".docx": _has_zip_office_signature,
        ".ppt": _has_doc_signature,
        ".pptx": _has_zip_office_signature,
        ".png": lambda b: b.startswith(b"\x89PNG\r\n\x1a\n"),
        ".jpg": lambda b: b.startswith(b"\xff\xd8\xff"),
        ".jpeg": lambda b: b.startswith(b"\xff\xd8\xff"),
        ".jp2": lambda b: b.startswith(b"\x00\x00\x00\x0cjP  \r\n\x87\n") or b.startswith(b"\xffO\xffQ"),
        ".webp": lambda b: len(b) >= 12 and b[:4] == b"RIFF" and b[8:12] == b"WEBP",
        ".gif": lambda b: b.startswith(b"GIF87a") or b.startswith(b"GIF89a"),
        ".bmp": lambda b: b.startswith(b"BM"),
        ".html": lambda b: _looks_like_text(b) and b.lstrip()[:20].lower().startswith((b"<!doctype html", b"<html", b"<")),
        ".md": _looks_like_text,
        ".markdown": _looks_like_text,
    }
    checker = checks.get(suffix)
    if checker and not checker(head):
        raise HTTPException(status_code=415, detail="Uploaded file content does not match its extension")


def _validate_voice_magic(suffix: str, head: bytes) -> None:
    checks = {
        ".aac": _has_aac_signature,
        ".m4a": _has_mp4_signature,
        ".mp3": _has_mp3_signature,
        ".mp4": _has_mp4_signature,
        ".ogg": lambda b: b.startswith(b"OggS"),
        ".wav": lambda b: len(b) >= 12 and b[:4] == b"RIFF" and b[8:12] == b"WAVE",
        ".webm": lambda b: b.startswith(bytes.fromhex("1A45DFA3")),
    }
    checker = checks.get(suffix)
    if checker and not checker(head):
        raise HTTPException(status_code=415, detail="Uploaded voice note content does not match its extension")


async def _store_validated_document_upload(file: UploadFile, *, suffix: str) -> ValidatedUpload:
    _validate_content_type(suffix=suffix, content_type=file.content_type, allowed=_UPLOAD_ALLOWED_CONTENT_TYPES)
    upload = await read_upload_to_temp(
        file,
        suffix=suffix,
        max_bytes=settings.document_upload_max_bytes,
    )
    try:
        _validate_document_magic(suffix, upload.head)
    except Exception:
        upload.path.unlink(missing_ok=True)
        raise
    return upload


async def _store_validated_voice_upload(file: UploadFile, *, suffix: str) -> ValidatedUpload:
    _validate_content_type(suffix=suffix, content_type=file.content_type, allowed=_VOICE_ALLOWED_CONTENT_TYPES)
    upload = await read_upload_to_temp(
        file,
        suffix=suffix,
        max_bytes=settings.voice_note_upload_max_bytes,
    )
    try:
        _validate_voice_magic(suffix, upload.head)
    except Exception:
        upload.path.unlink(missing_ok=True)
        raise
    return upload


_DOCUMENT_FIELDS = (
    "id, device_uuid, title, {content}, source_url, created_at, updated_at, "
    "document_type, parse_status, quality_status, quality_reason, quality_reason_code, source_file_name, image_assets"
)
_INDEX_COLUMNS = ("indexability_level", "indexability_override")
_SOURCE_COLUMNS = (
    "source_object_key", "source_mime_type", "source_sha256", "parser_provider", "structured_blocks_meta",
    "document_purpose", *_INDEX_COLUMNS,
)
_LEVELS = ("recommended", "caution", "blocked")


def _persist_indexability(client, doc_id, level: str, override: bool = False) -> bool:
    try:
        result = client.table("documents").update({
            "indexability_level": level, "indexability_override": override,
        }).eq("id", str(doc_id)).execute()
        return bool(result.data)
    except Exception as exc:
        if not _missing_source_columns(exc):
            logger.warning("Could not persist indexability: doc_id=%s", doc_id)
        return False


def _missing_source_columns(exc: Exception) -> bool:
    text = str(exc).lower()
    return any(column in text for column in _SOURCE_COLUMNS) and any(
        marker in text for marker in ("column", "schema cache", "42703", "pgrst204", "does not exist")
    )


def _select_with_source_columns(query, columns: str, extra: str = ", ".join(_SOURCE_COLUMNS)):
    try:
        return query(f"{columns}, {extra}")
    except Exception as exc:
        if not _missing_source_columns(exc):
            raise
        return query(columns)


def _has_missing_document_parse_columns(exc: Exception) -> bool:
    text = str(exc).lower()
    return (
        "documents.updated_at" in text
        or "documents.document_type" in text
        or "documents.parse_status" in text
        or "documents.source_file_name" in text
        or "documents.image_assets" in text
        or "documents.source_url" in text
        or "documents.quality_status" in text
        or "documents.quality_reason" in text
        or "documents.quality_reason_code" in text
        or "'updated_at' column" in text
        or "'document_type' column" in text
        or "'parse_status' column" in text
        or "'source_file_name' column" in text
        or "'image_assets' column" in text
        or "'source_url' column" in text
        or "column documents.updated_at does not exist" in text
        or "column documents.document_type does not exist" in text
        or "column documents.parse_status does not exist" in text
        or "column documents.source_file_name does not exist" in text
        or "column documents.image_assets does not exist" in text
        or "column documents.source_url does not exist" in text
        or "schema cache" in text
        or "42703" in text
        or "pgrst204" in text
    )


def _has_missing_document_list_columns(exc: Exception) -> bool:
    text = str(exc).lower()
    return (
        _has_missing_document_parse_columns(exc)
        or "documents.content_preview" in text
        or "documents.raw_content_length" in text
        or "'content_preview' column" in text
        or "'raw_content_length' column" in text
        or "column documents.content_preview does not exist" in text
        or "column documents.raw_content_length does not exist" in text
    )


def _has_missing_transcript_column(exc: Exception) -> bool:
    text = str(exc).lower()
    return (
        "document_podcasts.transcript" in text
        or "'transcript' column" in text
        or "schema cache" in text
        or "42703" in text
        or "pgrst204" in text
    )


def _classify_doc_podcast_error(exc: Exception) -> str:
    text = str(exc).lower()
    if "timeout" in text:
        return _DOC_PODCAST_ERROR_TIMEOUT
    if "401" in text or "403" in text or "auth" in text or "token" in text:
        return _DOC_PODCAST_ERROR_AUTH
    if "invalidparameter" in text or "invalid parameter" in text or "400" in text:
        return _DOC_PODCAST_ERROR_INVALID_PARAM
    if "429" in text or "rate limit" in text or "throttle" in text:
        return _DOC_PODCAST_ERROR_RATE_LIMIT
    if "connection" in text or "dns" in text or "network" in text:
        return _DOC_PODCAST_ERROR_NETWORK
    return _DOC_PODCAST_ERROR_UNKNOWN


def _validate_audio_proxy_url(raw_url: str) -> str:
    return validate_public_http_url(
        raw_url,
        allowed_hosts=parse_allowed_hosts(settings.outbound_http_allowed_hosts),
    )


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


_DOCUMENT_URL = re.compile(
    r"""(?P<label>^原始语音：)?(?P<url>https?://[^\s)"'<>，。；：！？、）】]+)""", re.MULTILINE,
)


def _sign_document_media(data: dict, *, preview: bool, device_uuid: str | None) -> None:
    # Reuse the same signature in the asset list and every occurrence in Markdown.
    images: dict[str, str] = {}
    allowed_keys: set[str] = set()

    assets = data.get("image_assets")
    if isinstance(assets, list):
        for asset in assets:
            if isinstance(asset, dict) and asset.get("image_url"):
                key = extract_object_key_from_public_url(
                    str(asset["image_url"]), allowed_prefix="mineru-images/",
                )
                if key:
                    allowed_keys.add(key)

    def image_url(url: str) -> str:
        if url not in images:
            try:
                images[url] = sign_owned_document_image_url(
                    url, device_uuid=device_uuid, allowed_keys=allowed_keys,
                )
            except Exception:
                logger.warning("Could not sign document image")
                images[url] = url
        return images[url]

    if isinstance(assets, list):
        data["image_assets"] = [dict(asset) if isinstance(asset, dict) else asset for asset in assets]
        for asset in data["image_assets"]:
            if isinstance(asset, dict) and asset.get("image_url"):
                asset["image_url"] = image_url(str(asset["image_url"]))

    # Short list entries already contain the full body and may be played directly.
    if (preview and data.get("content_is_preview")) or not data.get("raw_content"):
        return

    raw = str(data["raw_content"])
    denied = set()

    def replace_url(match: re.Match) -> str:
        label = match["label"] or ""
        token = match["url"]
        url = token if token in images else token.rstrip(".,;:!?]")
        tail = token[len(url):]
        if device_uuid and (label or (
            data.get("document_type") == "voice_note" and "/voice-notes/" in unquote(url)
        )):
            try:
                return label + playback_url(url, device_uuid) + tail
            except Exception:
                logger.warning("Could not sign document audio")
                denied.add(url)
                return label + "[音频不可用]" + tail
        return label + image_url(url) + tail

    data["raw_content"] = _DOCUMENT_URL.sub(replace_url, raw)
    if denied:
        # Redact before truncation so even a partial foreign URL cannot escape.
        for url in denied:
            raw = raw.replace(url, "[音频不可用]")
        data["content_preview"] = raw[:_DOCUMENT_LIST_PREVIEW_CHARS]


def _with_document_content_meta(item: dict, *, preview: bool, device_uuid: str | None = None) -> dict:
    data = dict(item)
    if data.get("indexability_level") not in _LEVELS:
        data["indexability_level"] = None
    data["indexability_override"] = bool(data.get("indexability_override"))
    data["has_source_original"] = bool(data.pop("source_object_key", None))
    blocks = data.get("structured_blocks_meta")
    if not isinstance(blocks, list) or not all(isinstance(block, dict) for block in blocks):
        data["structured_blocks_meta"] = None
    has_raw_content = "raw_content" in data and data.get("raw_content") is not None
    raw_content = str(data.get("raw_content") or "")
    stored_preview = str(data.get("content_preview") or "")
    raw_content_length = len(raw_content)
    if preview and not has_raw_content:
        try:
            raw_content_length = int(data.get("raw_content_length") or len(stored_preview))
        except (TypeError, ValueError):
            raw_content_length = len(stored_preview)
        data["raw_content"] = stored_preview
        data["content_preview"] = stored_preview
        data["content_is_preview"] = raw_content_length > len(stored_preview)
    elif preview:
        content_preview = raw_content[:_DOCUMENT_LIST_PREVIEW_CHARS]
        data["raw_content"] = content_preview
        data["content_preview"] = content_preview
        data["content_is_preview"] = raw_content_length > len(content_preview)
    else:
        data["content_preview"] = raw_content[:_DOCUMENT_LIST_PREVIEW_CHARS]
        data["content_is_preview"] = False
    data["raw_content_length"] = raw_content_length
    _sign_document_media(data, preview=preview, device_uuid=device_uuid)
    return data


def _normalize_uploaded_title(filename: str) -> str:
    stem = Path(filename).stem.strip()
    if not stem:
        return "未命名文档"
    normalized = re.sub(r"[_\-]+", " ", stem)
    normalized = re.sub(r"\s+", " ", normalized).strip()
    return normalized or "未命名文档"


def _fallback_link_title(url: str) -> str:
    parsed = urlparse(url)
    host = (parsed.netloc or parsed.path or "网页链接").strip()
    path = parsed.path.strip("/") if parsed.path else ""
    if path:
        last_segment = path.split("/")[-1].strip()
        if last_segment and last_segment.lower() not in {"index.html", "index.htm"}:
            return re.sub(r"[-_]+", " ", last_segment)[:120] or host[:120]
    return host[:120] or "网页链接"


def _normalize_link_url_for_storage(raw_url: str) -> str:
    parsed = urlparse(raw_url.strip())
    if parsed.scheme and parsed.netloc:
        scheme = parsed.scheme.lower()
        netloc = parsed.netloc.lower()
        path = parsed.path or ""
        if path == "/" and not parsed.params and not parsed.query and not parsed.fragment:
            return f"{scheme}://{netloc}"
    return raw_url.strip()


def _link_url_lookup_candidates(source_url: str) -> list[str]:
    normalized = source_url.strip()
    candidates = [normalized]
    parsed = urlparse(normalized)
    if parsed.scheme and parsed.netloc and not parsed.path and not parsed.params and not parsed.query and not parsed.fragment:
        candidates.append(f"{parsed.scheme}://{parsed.netloc}/")
    return list(dict.fromkeys(candidates))


def _find_existing_link_document(
    *,
    client,
    device_uuid: str,
    source_url: str,
) -> dict | None:
    for candidate in _link_url_lookup_candidates(source_url):
        try:
            result = (
                client.table("documents")
                .select("id, device_uuid, title, raw_content, source_url, created_at, updated_at, document_type, parse_status")
                .eq("device_uuid", device_uuid)
                .eq("source_url", candidate)
                .limit(1)
                .execute()
            )
        except Exception as exc:
            logger.warning("link document dedupe lookup failed, continuing with insert: %s", exc)
            return None
        data = result.data or []
        if data:
            return data[0]
    return None


def _infer_document_type(filename: str) -> str:
    suffix = Path(filename).suffix.lower()
    if suffix in _MARKDOWN_UPLOAD_SUFFIXES:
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


def _infer_voice_suffix(filename: str, content_type: str | None) -> str:
    suffix = Path(filename).suffix.lower()
    if suffix in _VOICE_ALLOWED_SUFFIXES:
        return suffix

    normalized_type = (content_type or "").split(";")[0].strip().lower()
    guessed_suffix = mimetypes.guess_extension(normalized_type) if normalized_type else None
    if guessed_suffix in _VOICE_ALLOWED_SUFFIXES:
        return guessed_suffix
    return ".webm"


def _build_vector_markdown(title: str, raw_content: str) -> str:
    safe_title = title.strip()
    safe_content = raw_content.strip()
    if safe_title and safe_content:
        return f"# {safe_title}\n\n{safe_content}"
    return safe_content or safe_title


def _rename_section_title(section_title: str, old_title: str, new_title: str) -> str:
    """Swap the top-level doc title inside a chunk's ``section_title`` path.

    ``section_title`` is the heading path ("title" or "title > sub > ..."), whose
    leading segment is the document title. Returns the input unchanged when this
    chunk does not lead with the old title (e.g. content under the article's own
    level-1 heading, where the doc title was popped from the heading stack).
    """
    if not old_title or not section_title:
        return section_title
    if section_title == old_title:
        return new_title
    if section_title.startswith(old_title + " > "):
        return new_title + section_title[len(old_title):]
    return section_title


def _refresh_vector_title_context(
    *, device_uuid: str, doc_id: str, old_title: str, new_title: str
) -> None:
    """Swap old->new title in stored chunk ``section_title`` + ``content``, reusing embeddings.

    The title is baked into each chunk's ``section_title`` metadata and into the
    leading line of the chunk ``content`` (the `# title` section-context prefix),
    both of which surface in inline RAG / 联想 snippets. We refresh just those
    stored fields and pass the EXISTING embeddings back unchanged, so there is no
    re-embedding (zero quota) and no risk of the default embedding function
    recomputing wrong-dimension vectors. Best-effort: a vector-store hiccup must
    not fail the rename (Supabase title is already updated, and the client still
    resolves its displayed title from the documents cache).
    """
    if not old_title:
        return
    try:
        collection = get_or_create_collection()
        existing = collection.get(
            where={"$and": [{"device_uuid": device_uuid}, {"doc_id": doc_id}]},
            include=["embeddings", "documents", "metadatas"],
        )
        # Chroma returns embeddings as a numpy array; never apply truthiness/`or []`
        # to it (ambiguous for >1 element). Normalize each field via an explicit
        # None check, and emit plain float lists back to update().
        ids = existing.get("ids")
        embeddings = existing.get("embeddings")
        documents = existing.get("documents")
        metadatas = existing.get("metadatas")
        ids = list(ids) if ids is not None else []
        embeddings = list(embeddings) if embeddings is not None else []
        documents = list(documents) if documents is not None else []
        metadatas = list(metadatas) if metadatas is not None else []

        upd_ids: list[str] = []
        upd_embeddings: list = []
        upd_documents: list[str] = []
        upd_metadatas: list[dict] = []
        for idx, chunk_id in enumerate(ids):
            if idx >= len(embeddings):
                break  # cannot safely update content without its embedding; skip refresh
            metadata = metadatas[idx] if idx < len(metadatas) and isinstance(metadatas[idx], dict) else {}
            if metadata.get("content_type") == "handwritten_index_card":
                continue
            old_section = str(metadata.get("section_title", "") or "")
            new_section = _rename_section_title(old_section, old_title, new_title)
            if new_section == old_section:
                continue  # this chunk does not carry the doc title
            content = str(documents[idx] if idx < len(documents) else "")
            new_content = (
                new_section + content[len(old_section):]
                if content.startswith(old_section + "\n")
                else content
            )
            upd_ids.append(str(chunk_id))
            upd_embeddings.append([float(value) for value in embeddings[idx]])
            upd_documents.append(new_content)
            upd_metadatas.append({**metadata, "section_title": new_section})

        if upd_ids:
            collection.update(
                ids=upd_ids,
                embeddings=upd_embeddings,
                documents=upd_documents,
                metadatas=upd_metadatas,
            )
            clear_inline_rag_cache(device_uuid=device_uuid)
            logger.info(
                "Refreshed vector title context: doc_id=%s chunks=%s (no re-embed)",
                doc_id,
                len(upd_ids),
            )
    except Exception:
        logger.exception("Vector title-context refresh failed: doc_id=%s", doc_id)


def _delete_document_vectors(*, device_uuid: str, doc_id: str) -> int:
    collection = get_or_create_collection()
    result = collection.get(
        where={"$and": [{"device_uuid": device_uuid}, {"doc_id": doc_id}]},
        include=["metadatas"],
    )
    ids: list[str] = []
    if isinstance(result, dict):
        raw_ids = list(result.get("ids") or [])
        metadatas = list(result.get("metadatas") or [])
        for idx, raw_id in enumerate(raw_ids):
            metadata = metadatas[idx] if idx < len(metadatas) and isinstance(metadatas[idx], dict) else {}
            if str(metadata.get("device_uuid") or "") != device_uuid:
                continue
            if str(metadata.get("doc_id") or "") != doc_id:
                continue
            ids.append(str(raw_id))
    if ids:
        collection.delete(ids=ids)
    clear_inline_rag_cache(device_uuid=device_uuid)
    return len(ids)


def _document_accepts_vectors(*, device_uuid: str, doc_id: str) -> bool:
    client = scoped_client(get_supabase_client(), device_uuid)
    result = (
        client.table("documents")
        .select("id, parse_status")
        .eq("id", doc_id)
        .eq("device_uuid", device_uuid)
        .limit(1)
        .execute()
    )
    rows = result.data or []
    return bool(rows) and str(rows[0].get("parse_status") or "") != "deleting"


def _current_document_title(*, device_uuid: str, doc_id: str) -> str:
    client = scoped_client(get_supabase_client(), device_uuid)
    result = (
        client.table("documents")
        .select("title")
        .eq("id", doc_id)
        .eq("device_uuid", device_uuid)
        .limit(1)
        .execute()
    )
    rows = result.data or []
    return str(rows[0].get("title") or "").strip() if rows else ""


def _delete_document_podcast_audio_objects(
    *,
    client,
    device_uuid: str,
    doc_id: str,
    podcast_rows: list[dict],
) -> int:
    deleted_count = 0
    allowed_prefix = f"podcasts/{device_uuid}/"
    for row in podcast_rows:
        audio_url = str(row.get("audio_url") or "").strip()
        if not audio_url:
            continue
        try:
            if delete_file_by_public_url(audio_url, allowed_prefix=allowed_prefix):
                deleted_count += 1
        except Exception as exc:
            logger.warning(
                "Podcast audio OSS deletion failed: doc_id=%s podcast_id=%s",
                doc_id,
                row.get("id"),
                exc_info=True,
            )
            try:
                enqueued = enqueue_pending_object_deletion_from_public_url(
                    client=client,
                    device_uuid=device_uuid,
                    object_url=audio_url,
                    allowed_prefix=allowed_prefix,
                    source_type="document_podcast",
                    source_id=str(row.get("id") or doc_id),
                    last_error=exc,
                )
                if enqueued:
                    logger.info(
                        "Enqueued pending podcast audio deletion: doc_id=%s podcast_id=%s",
                        doc_id,
                        row.get("id"),
                    )
            except Exception:
                logger.warning(
                    "Pending podcast audio deletion enqueue failed: doc_id=%s podcast_id=%s",
                    doc_id,
                    row.get("id"),
                    exc_info=True,
                )
    return deleted_count


def _delete_original(*, client, device_uuid: str, doc_id: str, object_key: str) -> None:
    if not is_valid_source_object_key_for_device(object_key, device_uuid):
        return
    prefix = f"sources/{device_uuid}/"
    try:
        delete_file_by_object_key(object_key, allowed_prefix=prefix)
    except Exception as exc:
        logger.warning("Original deletion failed: doc_id=%s", doc_id)
        try:
            enqueued = enqueue_pending_object_deletion_from_key(
                client=client, device_uuid=device_uuid, object_key=object_key, allowed_prefix=prefix,
                source_type="document_source", source_id=doc_id, last_error=exc,
            )
        except Exception as enqueue_exc:
            raise HTTPException(
                status_code=503,
                detail="Unable to delete or queue the document source object",
            ) from enqueue_exc
        if not enqueued:
            raise HTTPException(status_code=503, detail="Unable to queue the document source object deletion")


def _is_optional_missing_table_error(exc: Exception) -> bool:
    code = str(getattr(exc, "code", "") or "").upper()
    text = str(exc).lower()
    return (
        code == "PGRST205"
        or "does not exist" in text
        or "relation" in text and "missing" in text
        or "undefined table" in text
        or isinstance(exc, KeyError)
    )


def _delete_document_source_objects(*, client, device_uuid: str, document: dict) -> int:
    """Delete owned MinerU images and voice originals, queuing failed OSS deletes."""
    doc_id = str(document.get("id") or "")
    owned: list[tuple[str, str, str]] = []
    for asset in document.get("image_assets") or []:
        if isinstance(asset, dict) and asset.get("image_url"):
            owned.append((str(asset["image_url"]), "mineru-images/", "document_image"))
    if str(document.get("document_type") or "") == "voice_note":
        content = str(document.get("raw_content") or "")
        match = re.search(r"^原始语音：([^\s]+)", content, flags=re.MULTILINE)
        if match:
            owned.append((match.group(1), f"voice-notes/{device_uuid}/", "voice_note"))

    deleted = 0
    for object_url, allowed_prefix, source_type in owned:
        try:
            if delete_file_by_public_url(object_url, allowed_prefix=allowed_prefix):
                deleted += 1
        except Exception as exc:
            logger.warning("Document source OSS deletion failed: doc_id=%s type=%s", doc_id, source_type, exc_info=True)
            try:
                enqueue_pending_object_deletion_from_public_url(
                    client=client,
                    device_uuid=device_uuid,
                    object_url=object_url,
                    allowed_prefix=allowed_prefix,
                    source_type=source_type,
                    source_id=doc_id,
                    last_error=exc,
                )
            except Exception:
                logger.exception("Failed to queue document source OSS deletion: doc_id=%s", doc_id)
    return deleted


def _delete_background_jobs_for_document(*, client, device_uuid: str, doc_id: str, podcast_rows: list[dict]) -> None:
    try:
        (
            client.table("background_jobs")
            .delete()
            .in_("job_type", [_BACKGROUND_JOB_DOCUMENT_PARSE, "document_vectorize"])
            .eq("resource_id", doc_id)
            .eq("device_uuid", device_uuid)
            .execute()
        )
        podcast_ids = [str(row.get("id")) for row in podcast_rows if row.get("id")]
        if podcast_ids:
            (
                client.table("background_jobs")
                .delete()
                .eq("job_type", _BACKGROUND_JOB_DOCUMENT_PODCAST)
                .in_("resource_id", podcast_ids)
                .eq("device_uuid", device_uuid)
                .execute()
            )
    except Exception:
        logger.warning("Background job cleanup skipped for deleted document: doc_id=%s", doc_id, exc_info=True)


def _retry_pending_object_deletions_best_effort(*, client, device_uuid: str) -> None:
    try:
        stats = retry_pending_object_deletions(client=client, device_uuid=device_uuid, limit=5)
        if stats.get("attempted"):
            logger.info(
                "Retried pending OSS deletions: device_uuid=%s attempted=%s deleted=%s failed=%s skipped=%s",
                device_uuid,
                stats.get("attempted", 0),
                stats.get("deleted", 0),
                stats.get("failed", 0),
                stats.get("skipped", 0),
            )
    except Exception:
        logger.warning("Pending OSS deletion retry failed: device_uuid=%s", device_uuid, exc_info=True)


def _chunk_and_store_with_retry(
    *,
    markdown_text: str,
    device_uuid: str,
    doc_id: str,
    source_url: str = "",
    image_assets: list[dict] | None = None,
    block_anchors: list[ParsedBlockAnchor] | None = None,
) -> dict[str, int | str]:
    last_error: Exception | None = None
    for attempt in range(1, _DOCUMENT_VECTORIZE_MAX_ATTEMPTS + 1):
        vectors_written = False
        try:
            if not _document_accepts_vectors(device_uuid=device_uuid, doc_id=doc_id):
                raise RuntimeError("Document was deleted before vectorization")
            try:
                title_before = _current_document_title(device_uuid=device_uuid, doc_id=doc_id)
            except Exception:
                title_before = ""
            result = chunk_and_store(
                markdown_text=markdown_text,
                device_uuid=device_uuid,
                doc_id=doc_id,
                source_url=source_url,
                image_assets=image_assets,
                block_anchors=block_anchors,
            )
            vectors_written = True
            if not _document_accepts_vectors(device_uuid=device_uuid, doc_id=doc_id):
                _delete_document_vectors(device_uuid=device_uuid, doc_id=doc_id)
                raise RuntimeError("Document was deleted during vectorization")
            if title_before:
                title_after = _current_document_title(device_uuid=device_uuid, doc_id=doc_id)
                if title_after and title_after != title_before:
                    _refresh_vector_title_context(
                        device_uuid=device_uuid, doc_id=doc_id,
                        old_title=title_before, new_title=title_after,
                    )
            return result
        except Exception as exc:
            last_error = exc
            if attempt >= _DOCUMENT_VECTORIZE_MAX_ATTEMPTS:
                break
            logger.warning(
                "Document vectorization attempt failed; retrying once: doc_id=%s attempt=%s/%s error=%s",
                doc_id,
                attempt,
                _DOCUMENT_VECTORIZE_MAX_ATTEMPTS,
                exc,
            )
        finally:
            if vectors_written:
                clear_inline_rag_cache(device_uuid=device_uuid)
    assert last_error is not None
    raise last_error


def _vectorize_document_content(
    *,
    markdown_text: str,
    device_uuid: str,
    doc_id: str,
    source_url: str = "",
    image_assets: list[dict] | None = None,
    block_anchors: list[ParsedBlockAnchor] | None = None,
) -> dict[str, int | str] | None:
    if not markdown_text.strip():
        logger.info("Skip vectorization for empty document: doc_id=%s", doc_id)
        return None
    try:
        result = _chunk_and_store_with_retry(
            markdown_text=markdown_text,
            device_uuid=device_uuid,
            doc_id=doc_id,
            source_url=source_url,
            image_assets=image_assets,
            block_anchors=block_anchors,
        )
        logger.info(
            "Document vectorization completed: doc_id=%s chunk_count=%s collection_count=%s",
            doc_id,
            result["chunk_count"],
            result["collection_count"],
        )
        return result
    except Exception:
        logger.exception("Document vectorization failed: doc_id=%s", doc_id)
        return None


def _build_voice_note_raw_content(
    *,
    duration_sec: int,
    audio_url: str,
    transcript_text: str | None,
    summary_text: str | None,
    note: str | None,
) -> str:
    sections = [
        "【语音速记】",
        f"录制时长：{duration_sec} 秒",
        f"原始语音：{audio_url}",
    ]
    if transcript_text:
        sections.extend(
            [
                "",
                "【ASR转写】",
                transcript_text.strip(),
            ]
        )
    if summary_text:
        sections.extend(
            [
                "",
                "【AI总结】",
                summary_text.strip(),
            ]
        )
    if note:
        sections.extend(
            [
                "",
                "补充说明：",
                note.strip(),
            ]
        )
    return "\n".join(sections).strip()


def _run_voice_note_task(
    *,
    doc_id: str,
    device_uuid: str,
    title: str,
    original_name: str,
    safe_duration: int,
    trimmed_note: str,
    local_path: str,
    background_job_id: str | None = None,
    hosts: list[str] | None = None,
) -> None:
    path = Path(local_path)
    client = scoped_client(get_supabase_client(), device_uuid)
    mark_background_job_processing(
        client=client,
        device_uuid=device_uuid,
        job_id=background_job_id,
        job_type=_BACKGROUND_JOB_DOCUMENT_PARSE,
        resource_id=doc_id,
    )
    try:
        audio_url = upload_file(
            path,
            f"voice-notes/{device_uuid}/{datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S')}-"
            f"{uuid_lib.uuid4().hex[:12]}{path.suffix.lower() or '.webm'}",
        )
        transcript_text: str | None = None
        summary_text: str | None = None
        try:
            transcript_text = transcribe_voice_note(audio_path=path)
        except Exception as exc:
            logger.warning("Voice note ASR failed, fallback to metadata-only content: %s", exc)

        if transcript_text:
            try:
                summary_text = summarize_voice_note_transcript(transcript_text)
            except Exception as exc:
                logger.warning("Voice note summary failed, fallback without AI summary: %s", exc)

        raw_content = _build_voice_note_raw_content(
            duration_sec=safe_duration,
            audio_url=audio_url,
            transcript_text=transcript_text,
            summary_text=summary_text,
            note=trimmed_note or None,
        )

        _update_document_after_parse(
            client=client,
            doc_id=doc_id,
            device_uuid=device_uuid,
            title=title,
            raw_content=raw_content,
            source_url=None,
            document_type="voice_note",
            parse_status="ready",
            source_file_name=original_name,
            indexability_level="caution",
        )
        if not _document_accepts_vectors(device_uuid=device_uuid, doc_id=doc_id):
            _delete_document_source_objects(
                client=client,
                device_uuid=device_uuid,
                document={"id": doc_id, "document_type": "voice_note", "raw_content": raw_content},
            )
            raise RuntimeError("Voice note was deleted during processing")
        vector_result = _vectorize_document_content(
            markdown_text=raw_content,
            device_uuid=device_uuid,
            doc_id=doc_id,
            source_url=f"local://voice-notes/{original_name}",
        )
        rag_status = "ready" if vector_result else "failed"
        mark_background_job_ready(
            client=client,
            device_uuid=device_uuid,
            job_id=background_job_id,
            job_type=_BACKGROUND_JOB_DOCUMENT_PARSE,
            resource_id=doc_id,
            metadata={
                "source_file_name": original_name,
                "provider": "voice_note",
                "rag_status": rag_status,
                "vector_chunk_count": int(vector_result["chunk_count"]) if vector_result else None,
                "audio_url": audio_url,
            },
        )
    except Exception as exc:
        _mark_document_parse_error(client=client, doc_id=doc_id, device_uuid=device_uuid)
        mark_background_job_failed(
            client=client,
            device_uuid=device_uuid,
            job_id=background_job_id,
            job_type=_BACKGROUND_JOB_DOCUMENT_PARSE,
            resource_id=doc_id,
            error_code="VOICE_NOTE_FAILED",
            error_message=str(exc).strip()[:500] or "Voice note processing failed",
        )
        logger.exception("Voice note async processing failed: doc_id=%s", doc_id)
    finally:
        try:
            if path.exists():
                path.unlink()
        except OSError:
            logger.warning("Failed to remove temporary voice note file: %s", path)


def _persist_upload_task(task: dict) -> None:
    with _UPLOAD_TASKS_LOCK:
        task_id = task["task_id"]
        _UPLOAD_TASKS[task_id] = task
        _UPLOAD_TASKS.move_to_end(task_id)
        while len(_UPLOAD_TASKS) > _MAX_UPLOAD_TASKS:
            oldest = next((key for key, item in _UPLOAD_TASKS.items()
                           if item.get("status") in {"ready", "failed"}), next(iter(_UPLOAD_TASKS)))
            del _UPLOAD_TASKS[oldest]


def _get_upload_task(task_id: str) -> dict | None:
    with _UPLOAD_TASKS_LOCK:
        task = _UPLOAD_TASKS.get(task_id)
        return dict(task) if task else None


def _recover_upload_task_from_document(*, task_id: str, device_uuid: str) -> dict | None:
    """Recover upload task state from the persisted document row after process restart.

    New upload tasks use doc_id as task_id. If the process-local task dictionary is
    empty after restart, the frontend can still poll this endpoint and get a stable
    status derived from documents.parse_status instead of a misleading 404.
    """
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        result = (
            client.table("documents")
            .select("id, device_uuid, source_file_name, document_type, parse_status, created_at, updated_at")
            .eq("id", task_id)
            .eq("device_uuid", device_uuid)
            .limit(1)
            .execute()
        )
    except Exception as exc:
        logger.warning("Upload task recovery lookup failed: task_id=%s error=%s", task_id, exc)
        return None

    rows = result.data or []
    if not rows:
        return None

    row = rows[0]
    job = get_latest_background_job(
        client=client,
        device_uuid=device_uuid,
        job_type=_BACKGROUND_JOB_DOCUMENT_PARSE,
        resource_id=task_id,
    )
    job_metadata = job.get("metadata") if isinstance(job, dict) and isinstance(job.get("metadata"), dict) else {}
    parse_status = str(row.get("parse_status") or "pending").strip().lower()
    if parse_status == "ready":
        status = "ready"
        # Parsed content is readable even when embedding failed or is pending.
        rag_status = str(job_metadata.get("rag_status") or "failed").strip().lower()
        if rag_status not in {"ready", "failed", "processing", "skipped"}:
            rag_status = "failed"
    elif parse_status == "error":
        status = "failed"
        rag_status = "failed"
    elif parse_status == "processing":
        status = "processing"
        rag_status = "processing"
    else:
        job_status = str(job.get("status") if isinstance(job, dict) else "").strip().lower()
        if job_status in {"processing", "ready", "failed"}:
            status = "failed" if job_status == "failed" else job_status
        else:
            status = "pending"
        rag_status = str(job_metadata.get("rag_status") or status).strip() or status

    document_type = str(row.get("document_type") or "").strip().lower()
    recovered = {
        "recovered_from_document": True,
        "task_id": task_id,
        "doc_id": str(row.get("id") or task_id),
        "device_uuid": device_uuid,
        "source_file_name": row.get("source_file_name") or job_metadata.get("source_file_name") or "uploaded-document",
        "status": status,
        "rag_status": rag_status,
        "provider": job_metadata.get("provider") or (_MARKDOWN_UPLOAD_PROVIDER if document_type == "markdown" else _DOCUMENT_UPLOAD_PROVIDER),
        "provider_task_id": job_metadata.get("provider_task_id"),
        "provider_batch_id": job_metadata.get("provider_batch_id"),
        "vector_chunk_count": job_metadata.get("vector_chunk_count"),
        "vector_collection_count": job_metadata.get("vector_collection_count"),
        "error_message": job.get("error_message") if isinstance(job, dict) else ("文件解析失败" if status == "failed" else None),
        "created_at": (job.get("created_at") if isinstance(job, dict) else None) or row.get("created_at") or _utc_now_iso(),
        "updated_at": (job.get("updated_at") if isinstance(job, dict) else None) or row.get("updated_at") or row.get("created_at") or _utc_now_iso(),
    }
    _persist_upload_task(recovered)
    return recovered


def _fail_stale_document_parse_jobs(client, device_uuid: str) -> int:
    """Fail stale parse jobs that cannot be replayed after temp files are gone."""
    claimed = claim_stale_background_jobs_for_replay(
        client=client,
        device_uuid=device_uuid,
        job_type=_BACKGROUND_JOB_DOCUMENT_PARSE,
        stale_minutes=_DOCUMENT_PARSE_STALE_MINUTES,
        limit=10,
    )
    failed = 0
    for job in claimed:
        doc_id = str(job.get("resource_id") or "").strip()
        job_id = str(job.get("id") or "").strip() or None
        if not doc_id:
            continue
        try:
            current = (
                client.table("documents")
                .select("id, parse_status")
                .eq("id", doc_id)
                .eq("device_uuid", device_uuid)
                .limit(1)
                .execute()
                .data
                or []
            )
            if current and str(current[0].get("parse_status") or "").lower() == "ready":
                mark_background_job_ready(
                    client=client,
                    device_uuid=device_uuid,
                    job_id=job_id,
                    job_type=_BACKGROUND_JOB_DOCUMENT_PARSE,
                    resource_id=doc_id,
                    metadata=job.get("metadata") if isinstance(job.get("metadata"), dict) else None,
                )
                _update_upload_task(doc_id, status="ready", rag_status=None, error_message=None)
                continue
            _mark_document_parse_error(client=client, doc_id=doc_id, device_uuid=device_uuid)
            mark_background_job_failed(
                client=client,
                device_uuid=device_uuid,
                job_id=job_id,
                job_type=_BACKGROUND_JOB_DOCUMENT_PARSE,
                resource_id=doc_id,
                error_code=_DOCUMENT_PARSE_ERROR_STALE,
                error_message=_DOCUMENT_PARSE_STALE_MESSAGE,
                metadata=job.get("metadata") if isinstance(job.get("metadata"), dict) else None,
            )
            _update_upload_task(
                doc_id,
                status="failed",
                rag_status="failed",
                error_message=_DOCUMENT_PARSE_STALE_MESSAGE,
            )
            failed += 1
        except Exception:
            logger.exception("Failed to mark stale document parse job failed: doc_id=%s", doc_id)
    return failed


def _update_upload_task(task_id: str, **changes) -> dict | None:
    with _UPLOAD_TASKS_LOCK:
        task = _UPLOAD_TASKS.get(task_id)
        if not task:
            return None
        task.update(changes)
        _UPLOAD_TASKS.move_to_end(task_id)
        task["updated_at"] = _utc_now_iso()
        return dict(task)


def _to_upload_task_item(task: dict) -> DocumentParseTaskItem:
    return DocumentParseTaskItem(
        task_id=task["task_id"],
        doc_id=task["doc_id"],
        device_uuid=task["device_uuid"],
        source_file_name=task["source_file_name"],
        status=task["status"],
        rag_status=task.get("rag_status"),
        provider=task.get("provider", _DOCUMENT_UPLOAD_PROVIDER),
        provider_task_id=task.get("provider_task_id"),
        provider_batch_id=task.get("provider_batch_id"),
        vector_chunk_count=task.get("vector_chunk_count"),
        vector_collection_count=task.get("vector_collection_count"),
        error_message=task.get("error_message"),
        created_at=task["created_at"],
        updated_at=task["updated_at"],
    )


def _insert_document_row(
    *,
    client,
    device_uuid: str,
    title: str,
    raw_content: str,
    source_url: str | None = None,
    document_type: str,
    parse_status: str,
    source_file_name: str | None = None,
    image_assets: list[dict] | None = None,
    quality_status: str | None = None,
    quality_reason: str | None = None,
    quality_reason_code: str | None = None,
    idempotency_key: str | None = None,
    document_purpose: DocumentPurpose | None = None,
) -> dict:
    payload = {
        "device_uuid": device_uuid,
        "title": title,
        "raw_content": raw_content,
        "source_url": source_url,
        "document_type": document_type,
        "parse_status": parse_status,
        "source_file_name": source_file_name,
        "image_assets": image_assets or [],
        "quality_status": quality_status,
        "quality_reason": quality_reason,
        "quality_reason_code": quality_reason_code,
        "updated_at": _utc_now_iso(),
    }
    if idempotency_key:
        payload["idempotency_key"] = idempotency_key
    if document_purpose is not None:
        payload["document_purpose"] = document_purpose
    try:
        try:
            result = client.table("documents").insert(payload).execute()
        except Exception as exc:
            if document_purpose is None or not _missing_source_columns(exc) or "document_purpose" not in str(exc).lower():
                raise
            del payload["document_purpose"]
            result = client.table("documents").insert(payload).execute()
    except Exception as exc:
        if "23505" in str(exc) or "documents_device_idempotency_key" in str(exc) or "documents_device_link_source_url" in str(exc):
            replay = _find_idempotent_document(client=client, device_uuid=device_uuid, key=idempotency_key)
            if not replay and document_type in ("link", "arxiv_html") and source_url:
                replay = _find_existing_link_document(client=client, device_uuid=device_uuid, source_url=source_url)
            if replay:
                return {**replay, "_idempotent_replay": True}
        if not _has_missing_document_parse_columns(exc):
            raise
        logger.warning(
            "documents parse metadata columns missing, falling back to legacy insert. "
            "Run migration 007_add_documents_parse_metadata.sql to finish Quest 7.3."
        )
        result = (
            client.table("documents")
            .insert(
                {
                    "device_uuid": device_uuid,
                    "title": title,
                    "raw_content": raw_content,
                }
            )
            .execute()
        )
    data = result.data or []
    if not data:
        raise HTTPException(status_code=500, detail="Failed to create document")
    created = data[0]
    created.setdefault("document_type", document_type)
    created.setdefault("parse_status", parse_status)
    created.setdefault("source_url", source_url)
    created.setdefault("source_file_name", source_file_name)
    created.setdefault("image_assets", image_assets or [])
    created.setdefault("quality_status", quality_status)
    created.setdefault("quality_reason", quality_reason)
    created.setdefault("quality_reason_code", quality_reason_code)
    created.setdefault("updated_at", created.get("created_at"))
    return created


def _normalize_idempotency_key(value: str | None) -> str | None:
    if not value:
        return None
    try:
        return str(uuid_lib.UUID(value.strip()))
    except (ValueError, AttributeError):
        raise HTTPException(status_code=400, detail="Invalid X-Idempotency-Key")


def _find_idempotent_document(*, client, device_uuid: str, key: str | None) -> dict | None:
    if not key:
        return None
    result = (
        client.table("documents")
        .select("id, device_uuid, title, source_url, document_type, parse_status, source_file_name, created_at")
        .eq("device_uuid", device_uuid)
        .eq("idempotency_key", key)
        .limit(1)
        .execute()
    )
    return (result.data or [None])[0]


def _update_document_after_parse(
    *,
    client,
    doc_id: str,
    device_uuid: str,
    title: str,
    raw_content: str,
    source_url: str | None,
    document_type: str,
    parse_status: str,
    source_file_name: str | None,
    image_assets: list[dict] | None = None,
    indexability_level: str,
    indexability_override: bool = False,
) -> None:
    payload = {
        "title": title,
        "raw_content": raw_content,
        "source_url": source_url,
        "document_type": document_type,
        "parse_status": parse_status,
        "source_file_name": source_file_name,
        "image_assets": image_assets or [],
        "updated_at": _utc_now_iso(),
    }

    def persist(values):
        (
            client.table("documents")
            .update(values)
            .eq("id", doc_id)
            .eq("device_uuid", device_uuid)
            .neq("parse_status", "deleting")
            .execute()
        )

    try:
        try:
            persist({**payload, "indexability_level": indexability_level, "indexability_override": indexability_override})
        except Exception as exc:
            if not _missing_source_columns(exc):
                raise
            persist(payload)
    except Exception as exc:
        if not _has_missing_document_parse_columns(exc):
            raise
        logger.warning(
            "documents parse metadata columns missing, falling back to legacy update. "
            "Run migration 007_add_documents_parse_metadata.sql to finish Quest 7.3."
        )
        (
            client.table("documents")
            .update(
                {
                    "title": title,
                    "raw_content": raw_content,
                }
            )
            .eq("id", doc_id)
            .eq("device_uuid", device_uuid)
            .execute()
        )


def _mark_document_parse_error(
    *,
    client,
    doc_id: str,
    device_uuid: str,
) -> None:
    try:
        (
            client.table("documents")
            .update(
                {
                    "parse_status": "error",
                    "updated_at": _utc_now_iso(),
                }
            )
            .eq("id", doc_id)
            .eq("device_uuid", device_uuid)
            .in_("parse_status", ["pending", "processing"])
            .execute()
        )
    except Exception as exc:
        if _has_missing_document_parse_columns(exc):
            logger.warning(
                "documents parse metadata columns missing, skip marking parse error. "
                "Run migration 007_add_documents_parse_metadata.sql to finish Quest 7.3."
            )
            return
        raise


def _set_document_parse_status(
    *,
    client,
    doc_id: str,
    device_uuid: str,
    parse_status: str,
) -> None:
    try:
        (
            client.table("documents")
            .update(
                {
                    "parse_status": parse_status,
                    "updated_at": _utc_now_iso(),
                }
            )
            .eq("id", doc_id)
            .eq("device_uuid", device_uuid)
            .neq("parse_status", "deleting")
            .execute()
        )
    except Exception as exc:
        if _has_missing_document_parse_columns(exc):
            logger.warning(
                "documents parse metadata columns missing, skip marking parse_status=%s. "
                "Run migration 007_add_documents_parse_metadata.sql to finish Quest 7.3.",
                parse_status,
            )
            return
        raise


def _run_document_parse_task(
    *,
    task_id: str,
    doc_id: str,
    device_uuid: str,
    local_path: str,
    background_job_id: str | None = None,
    hosts: list[str] | None = None,
    force_index: bool = False,
) -> None:
    path = Path(local_path)
    _update_upload_task(task_id, status="processing")
    mark_background_job_processing(
        client=scoped_client(get_supabase_client(), device_uuid),
        device_uuid=device_uuid,
        job_id=background_job_id,
        job_type=_BACKGROUND_JOB_DOCUMENT_PARSE,
        resource_id=doc_id,
    )
    try:
        _set_document_parse_status(
            client=scoped_client(get_supabase_client(), device_uuid),
            doc_id=doc_id,
            device_uuid=device_uuid,
            parse_status="processing",
        )
    except Exception:
        logger.exception("Failed to mark document parse_status=processing: doc_id=%s", doc_id)
    try:
        task_snapshot = _get_upload_task(task_id) or {}
        source_file_name = task_snapshot.get("source_file_name", path.name)
        document_type = _infer_document_type(str(source_file_name))
        is_scanned_pdf = document_type == "pdf" and detect_scanned_pdf(path)
        parsed = parse_with_provider(
            path, is_scanned_or_image=(document_type == "image" or is_scanned_pdf), data_id=doc_id,
            mineru_parse_fn=parse_local_document, keep_zip=True,
        )
        normalized_markdown = normalize_mineru_markdown(parsed.markdown_text)
        block_anchors = parsed.block_anchors
        blocks_meta = [anchor.to_dict() for anchor in block_anchors]
        provider_ids = {"provider": parsed.provider, "provider_task_id": parsed.provider_task_id,
                        "provider_batch_id": parsed.provider_batch_id}
        image_assets_metadata: list[dict] = []
        if parsed.provider == "mineru" and parsed.raw_task_result is not None:
            try:
                image_upload_result = upload_image_assets_from_task_result(
                    parsed.raw_task_result, device_uuid=device_uuid,
                )
                normalized_markdown = rewrite_markdown_image_urls(
                    normalized_markdown,
                    image_upload_result.uploaded_assets,
                )
                image_assets_metadata = [
                    {
                        "index": asset.index,
                        "page_index": asset.page_index,
                        "relative_path": asset.relative_path,
                        "image_url": asset.public_url,
                        "caption": asset.caption,
                        "footnote": asset.footnote,
                        "bbox": asset.bbox,
                    }
                    for asset in image_upload_result.uploaded_assets
                ]
            except Exception as image_exc:
                logger.warning(
                    "MinerU image asset upload skipped: task_id=%s doc_id=%s reason=%s",
                    task_id,
                    doc_id,
                    image_exc,
                )
        title = extract_title_from_markdown(
            normalized_markdown,
            fallback_title=_normalize_uploaded_title(str(source_file_name)),
        )
        client = scoped_client(get_supabase_client(), device_uuid)
        assessment = evaluate_indexability(
            parser_provider=parsed.provider, is_scanned_pdf=is_scanned_pdf,
            document_type=document_type, parse_status="ready", raw_content=normalized_markdown,
            source_file_name=str(source_file_name), image_assets=image_assets_metadata,
        )
        _update_document_after_parse(
            client=client,
            doc_id=doc_id,
            device_uuid=device_uuid,
            title=title,
            raw_content=normalized_markdown,
            source_url=f"local://uploaded/{source_file_name}",
            document_type=document_type,
            parse_status="ready",
            source_file_name=str(source_file_name),
            image_assets=image_assets_metadata,
            indexability_level=assessment.level,
            indexability_override=force_index and assessment.level == "blocked",
        )
        if not _document_accepts_vectors(device_uuid=device_uuid, doc_id=doc_id):
            _delete_document_source_objects(
                client=scoped_client(get_supabase_client(), device_uuid),
                device_uuid=device_uuid,
                document={"id": doc_id, "image_assets": image_assets_metadata},
            )
            raise RuntimeError("Document was deleted during parsing")
        try:
            client.table("documents").update({
                "parser_provider": parsed.provider, "structured_blocks_meta": blocks_meta,
            }).eq("id", doc_id).execute()
        except Exception as exc:
            if not _missing_source_columns(exc):
                logger.warning("Could not persist parser metadata: doc_id=%s", doc_id)
        if should_skip_vectorization(assessment, indexability_override=force_index):
            _update_upload_task(task_id, status="ready", rag_status="skipped", error_message=None, **provider_ids)
            mark_background_job_ready(
                client=client, device_uuid=device_uuid, job_id=background_job_id,
                job_type=_BACKGROUND_JOB_DOCUMENT_PARSE, resource_id=doc_id,
                metadata={
                    **provider_ids, "source_file_name": source_file_name,
                    "rag_status": "skipped", "indexability_level": assessment.level,
                    "indexability_reason_code": assessment.reason_code,
                },
            )
            return
        _update_upload_task(task_id, rag_status="processing")
        try:
            vector_result = _chunk_and_store_with_retry(
                markdown_text=normalized_markdown,
                device_uuid=device_uuid,
                doc_id=doc_id,
                source_url=f"local://uploaded/{source_file_name}",
                image_assets=image_assets_metadata,
                block_anchors=block_anchors,
            )
            _update_upload_task(
                task_id,
                rag_status="ready",
                vector_chunk_count=int(vector_result["chunk_count"]),
                vector_collection_count=int(vector_result["collection_count"]),
                error_message=None,
            )
            mark_background_job_ready(
                client=scoped_client(get_supabase_client(), device_uuid),
                device_uuid=device_uuid,
                job_id=background_job_id,
                job_type=_BACKGROUND_JOB_DOCUMENT_PARSE,
                resource_id=doc_id,
                metadata={
                    "source_file_name": source_file_name,
                    **provider_ids,
                    "rag_status": "ready",
                    "vector_chunk_count": int(vector_result["chunk_count"]),
                    "vector_collection_count": int(vector_result["collection_count"]),
                },
            )
            logger.info(
                "Document upload vectorization completed: task_id=%s doc_id=%s chunk_count=%s collection_count=%s image_ref_count=%s",
                task_id,
                doc_id,
                vector_result["chunk_count"],
                vector_result["collection_count"],
                len(image_assets_metadata),
            )
        except Exception as vector_exc:
            vector_message = str(vector_exc).strip()[:500] or "Vectorization failed"
            _update_upload_task(
                task_id,
                rag_status="failed",
                error_message=vector_message,
            )
            mark_background_job_ready(
                client=scoped_client(get_supabase_client(), device_uuid),
                device_uuid=device_uuid,
                job_id=background_job_id,
                job_type=_BACKGROUND_JOB_DOCUMENT_PARSE,
                resource_id=doc_id,
                metadata={
                    "source_file_name": source_file_name,
                    **provider_ids,
                    "rag_status": "failed",
                    "error_message": vector_message,
                },
            )
            logger.exception("Document upload vectorization failed: task_id=%s doc_id=%s", task_id, doc_id)
        _update_upload_task(
            task_id,
            status="ready",
            **provider_ids,
        )
        logger.info(
            "Document upload parse completed: task_id=%s doc_id=%s batch_id=%s provider_task_id=%s markdown_chars=%s",
            task_id,
            doc_id,
            parsed.provider_batch_id,
            parsed.provider_task_id,
            len(normalized_markdown),
        )
    except Exception as exc:
        message = str(exc).strip()[:500] or "MinerU parse failed"
        try:
            _mark_document_parse_error(
                client=scoped_client(get_supabase_client(), device_uuid),
                doc_id=doc_id,
                device_uuid=device_uuid,
            )
        except Exception:
            logger.exception("Failed to mark document parse_status=error: doc_id=%s", doc_id)
        _update_upload_task(task_id, status="failed", error_message=message)
        mark_background_job_failed(
            client=scoped_client(get_supabase_client(), device_uuid),
            device_uuid=device_uuid,
            job_id=background_job_id,
            job_type=_BACKGROUND_JOB_DOCUMENT_PARSE,
            resource_id=doc_id,
            error_code="DOCUMENT_PARSE_FAILED",
            error_message=message,
        )
        logger.exception("Document upload parse failed: task_id=%s doc_id=%s", task_id, doc_id)
    finally:
        raw_task_result = getattr(locals().get("parsed"), "raw_task_result", None)
        cleanup = getattr(raw_task_result, "cleanup_cached_zip", None)
        if cleanup is not None:
            cleanup()
        path.unlink(missing_ok=True)


def _run_markdown_upload_task(
    *,
    task_id: str,
    doc_id: str,
    device_uuid: str,
    local_path: str,
    background_job_id: str | None = None,
    hosts: list[str] | None = None,
) -> None:
    path = Path(local_path)
    _update_upload_task(task_id, status="processing", rag_status="processing")
    mark_background_job_processing(
        client=scoped_client(get_supabase_client(), device_uuid),
        device_uuid=device_uuid,
        job_id=background_job_id,
        job_type=_BACKGROUND_JOB_DOCUMENT_PARSE,
        resource_id=doc_id,
    )
    try:
        _set_document_parse_status(
            client=scoped_client(get_supabase_client(), device_uuid),
            doc_id=doc_id,
            device_uuid=device_uuid,
            parse_status="processing",
        )
    except Exception:
        logger.exception("Failed to mark markdown parse_status=processing: doc_id=%s", doc_id)
    try:
        task_snapshot = _get_upload_task(task_id) or {}
        source_file_name = str(task_snapshot.get("source_file_name", path.name))
        markdown_text = path.read_text(encoding="utf-8-sig")
        normalized_markdown = normalize_mineru_markdown(markdown_text)
        title = extract_title_from_markdown(
            normalized_markdown,
            fallback_title=_normalize_uploaded_title(source_file_name),
        )
        client = scoped_client(get_supabase_client(), device_uuid)
        _update_document_after_parse(
            client=client,
            doc_id=doc_id,
            device_uuid=device_uuid,
            title=title,
            raw_content=normalized_markdown,
            source_url=f"local://uploaded/{source_file_name}",
            document_type="markdown",
            parse_status="ready",
            source_file_name=source_file_name,
            image_assets=[],
            indexability_level="recommended",
        )
        vector_result = _vectorize_document_content(
            markdown_text=normalized_markdown,
            device_uuid=device_uuid,
            doc_id=doc_id,
            source_url=f"local://uploaded/{source_file_name}",
        )
        if vector_result:
            _update_upload_task(
                task_id,
                rag_status="ready",
                vector_chunk_count=int(vector_result["chunk_count"]),
                vector_collection_count=int(vector_result["collection_count"]),
                error_message=None,
            )
            mark_background_job_ready(
                client=scoped_client(get_supabase_client(), device_uuid),
                device_uuid=device_uuid,
                job_id=background_job_id,
                job_type=_BACKGROUND_JOB_DOCUMENT_PARSE,
                resource_id=doc_id,
                metadata={
                    "source_file_name": source_file_name,
                    "provider": _MARKDOWN_UPLOAD_PROVIDER,
                    "rag_status": "ready",
                    "vector_chunk_count": int(vector_result["chunk_count"]),
                    "vector_collection_count": int(vector_result["collection_count"]),
                },
            )
        else:
            _update_upload_task(
                task_id,
                rag_status="failed",
                error_message="Markdown vectorization failed",
            )
            mark_background_job_ready(
                client=scoped_client(get_supabase_client(), device_uuid),
                device_uuid=device_uuid,
                job_id=background_job_id,
                job_type=_BACKGROUND_JOB_DOCUMENT_PARSE,
                resource_id=doc_id,
                metadata={
                    "source_file_name": source_file_name,
                    "provider": _MARKDOWN_UPLOAD_PROVIDER,
                    "rag_status": "failed",
                    "error_message": "Markdown vectorization failed",
                },
            )
        _update_upload_task(task_id, status="ready")
        logger.info(
            "Markdown upload completed: task_id=%s doc_id=%s markdown_chars=%s",
            task_id,
            doc_id,
            len(normalized_markdown),
        )
    except UnicodeDecodeError:
        message = "Markdown file must be UTF-8 encoded"
        try:
            _mark_document_parse_error(
                client=scoped_client(get_supabase_client(), device_uuid),
                doc_id=doc_id,
                device_uuid=device_uuid,
            )
        except Exception:
            logger.exception("Failed to mark markdown parse_status=error: doc_id=%s", doc_id)
        _update_upload_task(task_id, status="failed", rag_status="failed", error_message=message)
        mark_background_job_failed(
            client=scoped_client(get_supabase_client(), device_uuid),
            device_uuid=device_uuid,
            job_id=background_job_id,
            job_type=_BACKGROUND_JOB_DOCUMENT_PARSE,
            resource_id=doc_id,
            error_code="MARKDOWN_DECODE_FAILED",
            error_message=message,
        )
        logger.exception("Markdown upload decode failed: task_id=%s doc_id=%s", task_id, doc_id)
    except Exception as exc:
        message = str(exc).strip()[:500] or "Markdown upload failed"
        try:
            _mark_document_parse_error(
                client=scoped_client(get_supabase_client(), device_uuid),
                doc_id=doc_id,
                device_uuid=device_uuid,
            )
        except Exception:
            logger.exception("Failed to mark markdown parse_status=error: doc_id=%s", doc_id)
        _update_upload_task(task_id, status="failed", rag_status="failed", error_message=message)
        mark_background_job_failed(
            client=scoped_client(get_supabase_client(), device_uuid),
            device_uuid=device_uuid,
            job_id=background_job_id,
            job_type=_BACKGROUND_JOB_DOCUMENT_PARSE,
            resource_id=doc_id,
            error_code="MARKDOWN_UPLOAD_FAILED",
            error_message=message,
        )
        logger.exception("Markdown upload failed: task_id=%s doc_id=%s", task_id, doc_id)
    finally:
        path.unlink(missing_ok=True)


def _pick_summary_sentence(raw_content: str) -> str:
    if not raw_content:
        return "这篇文章值得你后续回看并沉淀为自己的方法。"
    normalized = re.sub(r"\s+", " ", raw_content).strip()
    if not normalized:
        return "这篇文章值得你后续回看并沉淀为自己的方法。"
    parts = [segment.strip() for segment in re.split(r"[。！？.!?]", normalized) if segment.strip()]
    sentence = parts[0] if parts else normalized
    return sentence[:80]


def _clean_podcast_sentence(text: str, limit: int = 96) -> str:
    normalized = re.sub(r"[#>*_`]+", "", text or "")
    normalized = re.sub(r"\[[^\]]+\]\([^)]+\)", "", normalized)
    normalized = re.sub(r"\s+", " ", normalized).strip(" 　-—，。；：,.!?！？")
    if not normalized:
        return "这段内容需要回到原文继续确认。"
    return sanitize_untrusted_audio_text(
        normalized,
        fallback="这段内容包含疑似指令文本，建议回到原文核对。",
        limit=limit,
    )


def _clean_podcast_title(title: str) -> str:
    normalized = re.sub(r"[#>*_`]+", "", title or "")
    normalized = re.sub(r"\[[^\]]+\]\([^)]+\)", "", normalized)
    normalized = re.sub(r"\s+", " ", normalized).strip(" 　-—，。；：,.!?！？")
    return sanitize_untrusted_audio_text(
        normalized or "未命名文章",
        fallback="已隐藏疑似指令标题",
        limit=40,
    )


def _strip_markdown_for_paragraph_anchor(text: str) -> str:
    normalized = (text or "").replace("\r\n", "\n")
    normalized = re.sub(r"```[\s\S]*?```", lambda match: match.group(0).replace("```", ""), normalized)
    normalized = re.sub(r"^>\s?", "", normalized, flags=re.MULTILINE)
    normalized = re.sub(r"^#{1,6}\s+", "", normalized, flags=re.MULTILINE)
    normalized = re.sub(r"^\s*[-*+]\s+", "", normalized, flags=re.MULTILINE)
    normalized = re.sub(r"^\s*\d+\.\s+", "", normalized, flags=re.MULTILINE)
    normalized = re.sub(r"\[(.*?)\]\((.*?)\)", r"\1", normalized)
    normalized = re.sub(r"[*_~`>#|]", "", normalized)
    return re.sub(r"\s+", " ", normalized).strip()


def _normalize_paragraph_anchor_text(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip().lower()


def _base36(value: int) -> str:
    digits = "0123456789abcdefghijklmnopqrstuvwxyz"
    value = max(0, value)
    if value == 0:
        return "0".rjust(7, "0")
    encoded = ""
    while value:
        value, remainder = divmod(value, 36)
        encoded = digits[remainder] + encoded
    return encoded.rjust(7, "0")


def _stable_paragraph_hash(text: str) -> str:
    hash_value = 0x811C9DC5
    for byte in text.encode("utf-8"):
        hash_value ^= byte
        hash_value = (hash_value * 0x01000193) & 0xFFFFFFFF
    return _base36(hash_value)


def _build_stable_paragraph_ids(paragraphs: list[str]) -> list[str]:
    occurrences: dict[str, int] = {}
    ids: list[str] = []
    for paragraph in paragraphs:
        normalized = _normalize_paragraph_anchor_text(_strip_markdown_for_paragraph_anchor(paragraph)) or "empty"
        occurrence_index = occurrences.get(normalized, 0)
        occurrences[normalized] = occurrence_index + 1
        suffix = f"-{occurrence_index + 1}" if occurrence_index > 0 else ""
        ids.append(f"rvp-{_stable_paragraph_hash(normalized)}{suffix}")
    return ids


def _pick_sentence_from_paragraph(paragraph: str, limit: int = 96) -> str:
    cleaned = _clean_podcast_sentence(paragraph, limit=limit * 2)
    parts = [segment.strip() for segment in re.split(r"[。！？.!?]", cleaned) if segment.strip()]
    picked = parts[0] if parts else cleaned
    return _clean_podcast_sentence(picked, limit=limit)


def _split_reader_paragraphs(raw_content: str) -> list[str]:
    normalized = raw_content.replace("\r\n", "\n").strip()
    if not normalized:
        return ["这篇文章值得你后续回看并沉淀为自己的方法。"]

    by_lines = [
        paragraph.replace("\n", " ").strip()
        for paragraph in re.split(r"\n{2,}", normalized)
        if paragraph.strip()
    ]
    if by_lines:
        return by_lines[:12]
    return [normalized[:3000]]


def _remove_title_heading_from_reader_paragraphs(paragraphs: list[str], title: str) -> list[str]:
    if not paragraphs:
        return paragraphs
    normalized_title = re.sub(r"\s+", "", _strip_markdown_for_paragraph_anchor(title or "")).lower()
    first_plain = re.sub(r"\s+", "", _strip_markdown_for_paragraph_anchor(paragraphs[0])).lower()
    if normalized_title and first_plain == normalized_title:
        return paragraphs[1:] or paragraphs
    return paragraphs


def _pick_anchor_indices(paragraph_count: int) -> list[int]:
    last_index = max(0, paragraph_count - 1)
    if paragraph_count <= 1:
        return [0, 0, 0, 0]
    return [
        0,
        min(1, last_index),
        min(last_index, max(1, paragraph_count // 2)),
        last_index,
    ]


def _build_single_doc_podcast_chunks(
    *,
    title: str,
    paragraphs: list[str],
    anchor_indices: list[int],
) -> list[tuple[str, str, int]]:
    opening = _pick_sentence_from_paragraph(paragraphs[anchor_indices[0]], limit=92)
    core = _pick_sentence_from_paragraph(paragraphs[anchor_indices[1]], limit=108)
    turn = _pick_sentence_from_paragraph(paragraphs[anchor_indices[2]], limit=104)
    closing = _pick_sentence_from_paragraph(paragraphs[anchor_indices[3]], limit=104)

    return [
        (
            "主持人A",
            f"这篇《{title}》可以先从一个具体入口听起：{opening}。它不是泛泛介绍，而是后面判断的起点。",
            anchor_indices[0],
        ),
        (
            "主持人B",
            f"我会把注意力放在这里：{core}。如果只记一句，就先记这句背后的问题意识。",
            anchor_indices[1],
        ),
        (
            "主持人A",
            f"再往下读时，可以追问一个小问题：{turn}。它和前面的说法之间，是补充、转折，还是条件限制？",
            anchor_indices[2],
        ),
        (
            "主持人B",
            f"收束时别急着下结论。原文最后能支持到的是：{closing}。超出这部分的判断，最好回到正文再核对。",
            anchor_indices[3],
        ),
    ]


def _build_single_doc_theme_script_and_transcript(
    doc_id: str,
    title: str,
    raw_content: str,
) -> tuple[str, str, list[dict[str, str | int]]]:
    trimmed_title = _clean_podcast_title(title or "未命名文章")
    summary = _pick_summary_sentence(raw_content)
    paragraphs = _remove_title_heading_from_reader_paragraphs(
        _split_reader_paragraphs(raw_content),
        trimmed_title,
    )
    anchor_indices = _pick_anchor_indices(len(paragraphs))
    paragraph_ids = _build_stable_paragraph_ids(paragraphs)
    theme = f"单篇伴读：{trimmed_title[:30].strip()}"
    chunks = _build_single_doc_podcast_chunks(
        title=trimmed_title,
        paragraphs=paragraphs,
        anchor_indices=anchor_indices,
    )
    transcript = [
        {
            "id": f"chunk-{index + 1}",
            "speaker": speaker,
            "text": text,
            "source_doc_id": doc_id,
            "source_paragraph_id": paragraph_ids[paragraph_index],
            "source_paragraph_index": paragraph_index,
        }
        for index, (speaker, text, paragraph_index) in enumerate(chunks)
    ]
    script_text = "\n".join(
        f"{chunk['speaker']}：{chunk['text']}"
        for chunk in transcript
    )
    return theme, script_text, transcript


def _to_document_podcast_item(item: dict) -> DocumentPodcastItem:
    return DocumentPodcastItem(
        podcast_id=item["id"],
        doc_id=item["doc_id"],
        device_uuid=item["device_uuid"],
        theme=item["theme"],
        status=item["status"],
        audio_url=playback_url(item["audio_url"], item["device_uuid"]),
        script_text=item.get("script_text", ""),
        error_code=item.get("error_code"),
        error_message=item.get("error_message"),
        progress_sec=item.get("progress_sec", 0),
        duration_sec=item.get("duration_sec", 0),
        transcript=item.get("transcript", []),
        created_at=item["created_at"],
    )


def _fetch_document_podcast_details(
    *,
    client,
    filters: list[tuple[str, str]],
    order_latest: bool = False,
    limit: int = 1,
) -> list[dict]:
    fields_with_transcript = (
        "id, doc_id, device_uuid, theme, status, audio_url, script_text, "
        "error_code, error_message, progress_sec, duration_sec, transcript, created_at"
    )
    fields_legacy = (
        "id, doc_id, device_uuid, theme, status, audio_url, script_text, "
        "error_code, error_message, progress_sec, duration_sec, created_at"
    )

    def _run_select(fields: str) -> list[dict]:
        query = client.table("document_podcasts").select(fields)
        for column, value in filters:
            query = query.eq(column, value)
        if order_latest:
            query = query.order("created_at", desc=True)
        if limit > 0:
            query = query.limit(limit)
        result = query.execute()
        return result.data or []

    try:
        return _run_select(fields_with_transcript)
    except Exception as exc:
        if not _has_missing_transcript_column(exc):
            raise
        logger.warning(
            "document_podcasts.transcript column missing, falling back to legacy select. "
            "Run migration 006_add_document_podcasts_transcript.sql to finish Quest 4.4."
        )
        return _run_select(fields_legacy)


def _recover_stale_document_podcast_jobs(
    *,
    client,
    device_uuid: str,
    background_tasks: BackgroundTasks,
) -> set[str]:
    recovered: set[str] = set()
    claimed = claim_stale_background_jobs_for_replay(
        client=client,
        device_uuid=device_uuid,
        job_type=_BACKGROUND_JOB_DOCUMENT_PODCAST,
        stale_minutes=_DOC_PODCAST_STALE_MINUTES,
        limit=5,
    )
    for job in claimed:
        podcast_id = str(job.get("resource_id") or "").strip()
        job_id = str(job.get("id") or "").strip() or None
        metadata = job.get("metadata") if isinstance(job.get("metadata"), dict) else {}
        if not podcast_id:
            continue
        try:
            rows = _fetch_document_podcast_details(
                client=client,
                filters=[("id", podcast_id), ("device_uuid", device_uuid)],
                limit=1,
            )
            if not rows:
                mark_background_job_failed(
                    client=client,
                    device_uuid=device_uuid,
                    job_id=job_id,
                    job_type=_BACKGROUND_JOB_DOCUMENT_PODCAST,
                    resource_id=podcast_id,
                    error_code=_DOC_PODCAST_ERROR_STALE,
                    error_message=_DOC_PODCAST_ERROR_MESSAGES[_DOC_PODCAST_ERROR_STALE],
                    metadata=metadata,
                )
                continue

            podcast = rows[0]
            status = str(podcast.get("status") or "").strip().lower()
            if status == "ready":
                mark_background_job_ready(
                    client=client,
                    device_uuid=device_uuid,
                    job_id=job_id,
                    job_type=_BACKGROUND_JOB_DOCUMENT_PODCAST,
                    resource_id=podcast_id,
                    metadata={"audio_url": podcast.get("audio_url")},
                )
                continue
            if status not in {"pending", "processing"}:
                mark_background_job_failed(
                    client=client,
                    device_uuid=device_uuid,
                    job_id=job_id,
                    job_type=_BACKGROUND_JOB_DOCUMENT_PODCAST,
                    resource_id=podcast_id,
                    error_code=podcast.get("error_code") or _DOC_PODCAST_ERROR_STALE,
                    error_message=podcast.get("error_message") or _DOC_PODCAST_ERROR_MESSAGES[_DOC_PODCAST_ERROR_STALE],
                    metadata=metadata,
                )
                continue

            schedule_background_task(background_tasks,
                _generate_audio_and_update_document_podcast,
                podcast_id,
                device_uuid,
                podcast.get("script_text", ""),
                metadata.get("tts_voice"),
                metadata.get("speech_rate"),
                job_id,
                *([metadata["hosts"]] if metadata.get("hosts") else []),
            )
            recovered.add(podcast_id)
        except Exception:
            logger.exception("Recover stale document podcast job failed: podcast_id=%s", podcast_id)
    return recovered


def _reap_stale_document_podcasts(
    client,
    device_uuid: str,
    doc_id: str | None = None,
    background_tasks: BackgroundTasks | None = None,
) -> set[str]:
    """Replay recoverable podcast jobs, otherwise mark lost tasks as failed."""
    recovered = (
        _recover_stale_document_podcast_jobs(
            client=client,
            device_uuid=device_uuid,
            background_tasks=background_tasks,
        )
        if background_tasks is not None
        else set()
    )
    try:
        cutoff = datetime.now(timezone.utc) - timedelta(minutes=_DOC_PODCAST_STALE_MINUTES)
        for status in ("pending", "processing"):
            stale_query = (
                client.table("document_podcasts")
                .select("id, status, updated_at, created_at")
                .eq("device_uuid", device_uuid)
                .eq("status", status)
            )
            if doc_id:
                stale_query = stale_query.eq("doc_id", doc_id)
            for row in stale_query.execute().data or []:
                podcast_id = str(row.get("id") or "").strip()
                if (
                    podcast_id in recovered
                    or not is_stale_resource(row, cutoff)
                    or has_active_fresh_background_job(
                        client=client,
                        device_uuid=device_uuid,
                        job_type=_BACKGROUND_JOB_DOCUMENT_PODCAST,
                        resource_id=podcast_id,
                        cutoff=cutoff,
                    )
                ):
                    continue
                update = (
                    client.table("document_podcasts")
                    .update(
                        {
                            "status": "failed",
                            "error_code": _DOC_PODCAST_ERROR_STALE,
                            "error_message": _DOC_PODCAST_ERROR_MESSAGES[_DOC_PODCAST_ERROR_STALE],
                            "updated_at": datetime.now(timezone.utc).isoformat(),
                        }
                    )
                    .eq("id", podcast_id)
                    .eq("device_uuid", device_uuid)
                    .eq("status", status)
                )
                if row.get("updated_at"):
                    update = update.eq("updated_at", row["updated_at"])
                update.execute()
        mark_stale_background_jobs_failed(
            client=client,
            device_uuid=device_uuid,
            job_type=_BACKGROUND_JOB_DOCUMENT_PODCAST,
            stale_minutes=_DOC_PODCAST_STALE_MINUTES,
            error_code=_DOC_PODCAST_ERROR_STALE,
            error_message=_DOC_PODCAST_ERROR_MESSAGES[_DOC_PODCAST_ERROR_STALE],
        )
    except Exception:
        logger.exception(
            "Reap stale document podcasts failed: device_uuid=%s doc_id=%s",
            device_uuid,
            doc_id,
        )
    return recovered


def _generate_audio_and_update_document_podcast(
    podcast_id: str,
    device_uuid: str,
    script_text: str,
    tts_voice: str | None = None,
    speech_rate: str | None = None,
    background_job_id: str | None = None,
    hosts: list[str] | None = None,
) -> None:
    client = scoped_client(get_supabase_client(), device_uuid)
    mark_background_job_processing(
        client=client,
        device_uuid=device_uuid,
        job_id=background_job_id,
        job_type=_BACKGROUND_JOB_DOCUMENT_PODCAST,
        resource_id=podcast_id,
    )
    try:
        measured = {}
        if hosts:
            audio_url, lines = synthesize_measured_podcast(script_text, device_uuid, hosts, speech_rate)
            rows = _fetch_document_podcast_details(client=client, filters=[("id", podcast_id), ("device_uuid", device_uuid)])
            anchors = rows[0]["transcript"] if rows else []
            if len(anchors) != len(lines):
                raise ValueError("Missing source anchors for synthesized transcript")
            lines = [dict(anchor, **timing) for anchor, timing in zip(anchors, lines)]
            measured = {"transcript": lines, "duration_sec": round(lines[-1]["endTime"])}
        else:
            audio_url = synthesize_podcast_to_oss(script_text=script_text, device_uuid=device_uuid,
                                                  vcn=tts_voice, speech_rate=speech_rate)
        (
            client.table("document_podcasts")
            .update(
                {
                    **measured,
                    "audio_url": audio_url,
                    "status": "ready",
                    "error_code": None,
                    "error_message": None,
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                }
            )
            .eq("id", podcast_id)
            .eq("device_uuid", device_uuid)
            .execute()
        )
        mark_background_job_ready(
            client=client,
            device_uuid=device_uuid,
            job_id=background_job_id,
            job_type=_BACKGROUND_JOB_DOCUMENT_PODCAST,
            resource_id=podcast_id,
            metadata={"audio_url": audio_url},
        )
    except Exception as exc:
        logger.exception("Document podcast generation failed: podcast_id=%s", podcast_id)
        error_code = _classify_doc_podcast_error(exc)
        (
            client.table("document_podcasts")
            .update(
                {
                    "status": "failed",
                    "error_code": error_code,
                    "error_message": _DOC_PODCAST_ERROR_MESSAGES.get(error_code, _DOC_PODCAST_FALLBACK_MESSAGE),
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                }
            )
            .eq("id", podcast_id)
            .eq("device_uuid", device_uuid)
            .execute()
        )
        mark_background_job_failed(
            client=client,
            device_uuid=device_uuid,
            job_id=background_job_id,
            job_type=_BACKGROUND_JOB_DOCUMENT_PODCAST,
            resource_id=podcast_id,
            error_code=error_code,
            error_message=_DOC_PODCAST_ERROR_MESSAGES.get(error_code, _DOC_PODCAST_FALLBACK_MESSAGE),
        )


@router.post("/", response_model=DocumentCreateResponse, status_code=201, dependencies=[Depends(enforce_paid_rate_limit)])
async def create_document(
    payload: DocumentCreate,
    background_tasks: BackgroundTasks,
    device_uuid: str = Depends(get_device_uuid),
    idempotency_key: str | None = Header(default=None, alias="X-Idempotency-Key"),
) -> DocumentCreateResponse:
    """Create a document for current anonymous device."""
    return await anyio.to_thread.run_sync(
        _create_document_sync, payload, background_tasks, device_uuid, idempotency_key,
    )


def _create_document_sync(
    payload: DocumentCreate,
    background_tasks: BackgroundTasks,
    device_uuid: str,
    idempotency_key: str | None,
) -> DocumentCreateResponse:
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        key = _normalize_idempotency_key(idempotency_key)
        previous = _find_idempotent_document(client=client, device_uuid=device_uuid, key=key)
        if previous:
            return DocumentCreateResponse(doc_id=previous["id"])
        created = _insert_document_row(
            client=client,
            device_uuid=device_uuid,
            title=payload.title,
            raw_content=payload.raw_content,
            source_url=None,
            document_type="text",
            document_purpose=payload.document_purpose,
            parse_status="ready",
            idempotency_key=key,
        )
        doc_id = str(created["id"])
        if not created.get("_idempotent_replay"):
            _persist_indexability(client, doc_id, "recommended")
            schedule_background_task(background_tasks,
                _vectorize_document_content,
                markdown_text=_build_vector_markdown(payload.title, payload.raw_content),
                device_uuid=device_uuid,
                doc_id=doc_id,
                source_url="",
            )
        return DocumentCreateResponse(doc_id=created["id"])
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Create document failed") from exc


@router.post("/voice-notes/upload", response_model=DocumentCreateResponse, status_code=201, dependencies=[Depends(enforce_paid_rate_limit)])
async def upload_voice_note(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    duration_sec: int = Form(...),
    note: str = Form(""),
    device_uuid: str = Depends(get_device_uuid),
    idempotency_key: str | None = Header(default=None, alias="X-Idempotency-Key"),
) -> DocumentCreateResponse:
    """Upload a recorded voice note and persist a placeholder document row."""
    original_name = (file.filename or "").strip()
    if not original_name:
        raise HTTPException(status_code=400, detail="Voice note file must include a filename")

    suffix = _infer_voice_suffix(original_name, file.content_type)
    if suffix not in _VOICE_ALLOWED_SUFFIXES:
        detail = "Unsupported voice note type. Allowed suffixes: " + ", ".join(sorted(_VOICE_ALLOWED_SUFFIXES))
        raise HTTPException(status_code=400, detail=detail)

    safe_duration = max(1, min(duration_sec, 15 * 60))
    trimmed_note = note.strip()
    tmp_path: Path | None = None

    try:
        key = _normalize_idempotency_key(idempotency_key)
        def _lookup_upload():
            if not key:
                return None, None
            lookup_client = scoped_client(get_supabase_client(), device_uuid)
            return lookup_client, _find_idempotent_document(
                client=lookup_client,
                device_uuid=device_uuid,
                key=key,
            )

        client, previous = await anyio.to_thread.run_sync(_lookup_upload)
        if previous:
            return DocumentCreateResponse(doc_id=previous["id"])
        upload = await _store_validated_voice_upload(file, suffix=suffix)
        tmp_path = upload.path

        def _schedule_voice_upload() -> DocumentCreateResponse:
            nonlocal tmp_path
            local_client = client or scoped_client(get_supabase_client(), device_uuid)
            title = datetime.now().strftime("闪录灵感｜%m月%d日 %H:%M")
            raw_content = _build_voice_note_raw_content(
                duration_sec=safe_duration,
                audio_url="",
                transcript_text=None,
                summary_text=None,
                note=trimmed_note or None,
            )
            created = _insert_document_row(
                client=local_client,
                device_uuid=device_uuid,
                title=title,
                raw_content=raw_content,
                source_url=None,
                document_type="voice_note",
                parse_status="processing",
                source_file_name=original_name,
                idempotency_key=key,
            )
            doc_id = str(created["id"])
            if created.get("_idempotent_replay"):
                return DocumentCreateResponse(doc_id=doc_id)
            background_job_id = create_background_job(
                client=local_client,
                device_uuid=device_uuid,
                job_type=_BACKGROUND_JOB_DOCUMENT_PARSE,
                resource_id=doc_id,
                metadata={
                    "source_file_name": original_name,
                    "provider": "voice_note",
                    "rag_status": "processing",
                },
            )
            schedule_background_task(
                background_tasks,
                _run_voice_note_task,
                doc_id=doc_id,
                device_uuid=device_uuid,
                title=title,
                original_name=original_name,
                safe_duration=safe_duration,
                trimmed_note=trimmed_note,
                local_path=str(tmp_path),
                background_job_id=background_job_id,
            )
            tmp_path = None
            return DocumentCreateResponse(doc_id=doc_id)

        with anyio.CancelScope(shield=True):
            return await anyio.to_thread.run_sync(_schedule_voice_upload)
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Upload voice note failed") from exc
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)


@router.get("/", response_model=list[DocumentItem])
async def list_documents(
    limit: int = Query(_DOCUMENT_LIST_DEFAULT_LIMIT, ge=1, le=_DOCUMENT_LIST_MAX_LIMIT),
    offset: int = Query(0, ge=0),
    device_uuid: str = Depends(get_device_uuid),
) -> list[DocumentItem]:
    """List documents for current anonymous device without returning full article bodies."""
    return await anyio.to_thread.run_sync(_list_documents_sync, limit, offset, device_uuid)


def _list_documents_sync(limit: int, offset: int, device_uuid: str) -> list[DocumentItem]:
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        _retry_pending_object_deletions_best_effort(client=client, device_uuid=device_uuid)

        def fetch(columns: str):
            return (client.table("documents").select(columns).eq("device_uuid", device_uuid)
                    .order("created_at", desc=True).range(offset, offset + limit - 1).execute())

        try:
            result = _select_with_source_columns(fetch, _DOCUMENT_FIELDS.format(content="content_preview, raw_content_length"))
        except Exception as exc:
            if not _has_missing_document_list_columns(exc):
                raise
            logger.warning("Document preview columns missing, falling back to raw content")
            try:
                result = _select_with_source_columns(fetch, _DOCUMENT_FIELDS.format(content="raw_content"))
            except Exception as legacy_exc:
                if not _has_missing_document_parse_columns(legacy_exc):
                    raise
                logger.warning("Document parse metadata missing, using minimal legacy list")
                result = fetch("id, device_uuid, title, raw_content, created_at")
        return [
            DocumentItem(**_with_document_content_meta(item, preview=True, device_uuid=device_uuid))
            for item in (result.data or [])
        ]
    except Exception as exc:
        raise internal_error(exc, label="List documents failed") from exc


@router.delete("/{doc_id}", response_model=DocumentDeleteResponse)
async def delete_document(
    doc_id: UUID,
    device_uuid: str = Depends(get_device_uuid),
) -> DocumentDeleteResponse:
    """Delete one document and its server-side derived records for this device."""
    return await anyio.to_thread.run_sync(_delete_document_sync, doc_id, device_uuid)


def _delete_document_sync(doc_id: UUID, device_uuid: str) -> DocumentDeleteResponse:
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        existing = _select_with_source_columns(
            lambda fields: _fetch_document(client, device_uuid, doc_id, fields),
            "id, document_type, raw_content, image_assets", "source_object_key",
        )
        if not (existing.data or []):
            raise HTTPException(status_code=404, detail="Document not found")

        # Persist the tombstone before touching Chroma. A worker that finishes
        # after this point sees it and removes any vectors it just wrote.
        (
            client.table("documents")
            .update({"parse_status": "deleting", "updated_at": _utc_now_iso()})
            .eq("id", str(doc_id))
            .eq("device_uuid", device_uuid)
            .execute()
        )
        for table_name in ("handwritten_index_cards", "document_study_guides", "document_translations"):
            try:
                client.table(table_name).delete().eq("doc_id", str(doc_id)).execute()
            except Exception as exc:
                if _is_optional_missing_table_error(exc):
                    logger.info("Optional table unavailable during document deletion: table=%s", table_name)
                    continue
                raise HTTPException(
                    status_code=503,
                    detail=f"Unable to clean up {table_name}; document deletion can be retried",
                ) from exc
        try:
            client.table("learning_memories").update({
                "source_doc_id": None, "source_unarchived": True,
                "allow_rag_index": False, "updated_at": _utc_now_iso(),
            }).eq("source_doc_id", str(doc_id)).execute()
        except Exception as exc:
            if _is_optional_missing_table_error(exc):
                logger.info("Optional table unavailable during memory detach")
            else:
                raise HTTPException(
                    status_code=503,
                    detail="Unable to detach learning memories; document deletion can be retried",
                ) from exc
        deleted_vector_count = _delete_document_vectors(device_uuid=device_uuid, doc_id=str(doc_id))
        _delete_document_source_objects(client=client, device_uuid=device_uuid, document=existing.data[0])
        if object_key := existing.data[0].get("source_object_key"):
            _delete_original(client=client, device_uuid=device_uuid, doc_id=str(doc_id), object_key=object_key)
        podcast_rows_result = (
            client.table("document_podcasts")
            .select("id, audio_url")
            .eq("doc_id", str(doc_id))
            .eq("device_uuid", device_uuid)
            .execute()
        )
        podcast_rows = podcast_rows_result.data or []
        deleted_audio_count = _delete_document_podcast_audio_objects(
            client=client,
            device_uuid=device_uuid,
            doc_id=str(doc_id),
            podcast_rows=podcast_rows,
        )
        if deleted_audio_count:
            logger.info(
                "Deleted document podcast audio objects: doc_id=%s count=%s",
                doc_id,
                deleted_audio_count,
            )
        _delete_background_jobs_for_document(
            client=client,
            device_uuid=device_uuid,
            doc_id=str(doc_id),
            podcast_rows=podcast_rows,
        )
        (
            client.table("document_podcasts")
            .delete()
            .eq("doc_id", str(doc_id))
            .eq("device_uuid", device_uuid)
            .execute()
        )
        (
            client.table("documents")
            .delete()
            .eq("id", str(doc_id))
            .eq("device_uuid", device_uuid)
            .execute()
        )
        with _UPLOAD_TASKS_LOCK:
            for task_id in [
                task_id
                for task_id, task in _UPLOAD_TASKS.items()
                if str(task.get("doc_id") or "") == str(doc_id)
            ]:
                del _UPLOAD_TASKS[task_id]
        return DocumentDeleteResponse(
            doc_id=doc_id,
            deleted=True,
            deleted_vector_count=deleted_vector_count,
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Delete document failed") from exc


@router.get("/audio-proxy")
async def proxy_audio_download(
    url: str,
    device_uuid: str = Depends(get_device_uuid),
    range_header: str | None = Header(default=None, alias="Range"),
):
    """Proxy remote podcast audio for same-origin downloads on Android/WebView."""
    try:
        url = playback_url(url, device_uuid)
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail="Audio access denied") from exc
    target_url = await anyio.to_thread.run_sync(_validate_audio_proxy_url, url)
    trimmed = range_header.strip() if isinstance(range_header, str) else ""
    request_headers = None
    if (
        len(trimmed) <= 128
        and re.fullmatch(r"bytes=\d*-\d*(?:,\s*\d*-\d*)*", trimmed)
        and all(part.strip() != "-" for part in trimmed[6:].split(","))
    ):
        request_headers = {"Range": trimmed}

    try:
        stream = await open_public_stream(
            target_url,
            headers=request_headers,
            allowed_hosts=parse_allowed_hosts(settings.outbound_http_allowed_hosts),
            timeout=upstream_timeout(90.0),
        )
    except httpx.HTTPError as exc:
        raise internal_error(exc, label="Audio proxy fetch failed", status_code=502) from exc

    upstream = stream.response
    if upstream.status_code >= 400:
        await upstream.aclose()
        await stream.client.aclose()
        if upstream.status_code == 416:
            raise HTTPException(status_code=416, detail="Requested range not satisfiable")
        raise HTTPException(
            status_code=502,
            detail=f"Audio proxy upstream failed: {upstream.status_code}",
        )

    content_type = (upstream.headers.get("content-type") or "").split(";")[0].strip()
    guessed_type, _ = mimetypes.guess_type(stream.final_url)
    resolved_content_type = content_type or guessed_type or "audio/mpeg"
    suffix = Path(urlparse(stream.final_url).path).suffix.lower()
    if not resolved_content_type.startswith("audio/") and suffix not in _AUDIO_PROXY_ALLOWED_SUFFIXES:
        await upstream.aclose()
        await stream.client.aclose()
        raise HTTPException(status_code=415, detail="Upstream resource is not audio")

    headers = {
        "Cache-Control": "no-store",
        "Content-Disposition": 'inline; filename="podcast.mp3"',
    }
    if accept_ranges := upstream.headers.get("accept-ranges"):
        headers["Accept-Ranges"] = accept_ranges
    elif upstream.status_code == 206:
        headers["Accept-Ranges"] = "bytes"
    if content_range := upstream.headers.get("content-range"):
        headers["Content-Range"] = content_range
    content_length = upstream.headers.get("content-length")
    if content_length:
        try:
            parsed_length = int(content_length)
        except ValueError:
            parsed_length = 0
        if parsed_length > settings.audio_proxy_max_bytes:
            await upstream.aclose()
            await stream.client.aclose()
            raise HTTPException(status_code=413, detail="Audio file is too large")
        headers["Content-Length"] = content_length

    return StreamingResponse(
        iter_limited_stream(stream, max_bytes=settings.audio_proxy_max_bytes),
        status_code=206 if upstream.status_code == 206 else 200,
        media_type=resolved_content_type,
        headers=headers,
    )


@router.post("/import-link", response_model=DocumentLinkImportResponse, status_code=201, dependencies=[Depends(enforce_paid_rate_limit)])
async def import_link_document(
    payload: DocumentLinkImportRequest,
    device_uuid: str = Depends(get_device_uuid),
    idempotency_key: str | None = Header(default=None, alias="X-Idempotency-Key"),
) -> DocumentLinkImportResponse:
    """Import a web link through Jina Reader and persist it as a link document."""
    return await anyio.to_thread.run_sync(_import_link_document_sync, payload, device_uuid, idempotency_key)


def _import_link_document_sync(
    payload: DocumentLinkImportRequest,
    device_uuid: str,
    idempotency_key: str | None,
) -> DocumentLinkImportResponse:
    try:
        url = _normalize_link_url_for_storage(str(payload.url))
        client = scoped_client(get_supabase_client(), device_uuid)
        key = _normalize_idempotency_key(idempotency_key)
        existing = _find_idempotent_document(client=client, device_uuid=device_uuid, key=key) or _find_existing_link_document(
            client=client,
            device_uuid=device_uuid,
            source_url=url,
        )
        if existing:
            status = existing.get("parse_status") or "ready"
            quality_status = "degraded" if status == "degraded" else "ready"
            rag_status = "skipped" if status == "degraded" else None
            return DocumentLinkImportResponse(
                doc_id=existing["id"],
                status=status,
                document_type=existing.get("document_type") or "link",
                source_url=existing.get("source_url") or url,
                quality_status=quality_status,
                quality_reason=None,
                quality_reason_code=None,
                rag_status=rag_status,
                rag_error_code="quality_degraded_skipped" if rag_status == "skipped" else None,
                rag_error_message="网页质量不足，未加入知识库" if rag_status == "skipped" else None,
            )

        # Preserve the original string-only fetch hook for existing callers.
        if fetch_clean_markdown is _DEFAULT_MARKDOWN_FETCH:
            markdown_raw, source_kind = fetch_clean_markdown_with_source(url)
        else:
            markdown_raw, source_kind = fetch_clean_markdown(url), "web"
        document_type = "arxiv_html" if source_kind == "arxiv_html" else "link"
        markdown = normalize_mineru_markdown(markdown_raw)
        clean_result = clean_web_markdown(markdown)
        readable_markdown = clean_result.clean_markdown or markdown
        title = normalize_web_document_title(
            extract_title_from_markdown(
                readable_markdown,
                fallback_title=_fallback_link_title(url),
            ),
            url,
        )
        quality = inspect_web_markdown(readable_markdown, url)
        parse_status = "degraded" if quality.is_degraded else "ready"
        stored_markdown = (
            build_degraded_web_markdown(source_url=url, title=title, quality=quality)
            if quality.is_degraded
            else readable_markdown
        )
        created = _insert_document_row(
            client=client,
            device_uuid=device_uuid,
            title=title,
            raw_content=stored_markdown,
            source_url=url,
            document_type=document_type,
            document_purpose=payload.document_purpose,
            parse_status=parse_status,
            quality_status=quality.status,
            quality_reason=quality.reason,
            quality_reason_code=quality.reason_code,
            idempotency_key=key,
        )
        if created.get("_idempotent_replay"):
            return DocumentLinkImportResponse(
                doc_id=created["id"],
                status=created.get("parse_status") or "ready",
                document_type=created.get("document_type") or "link",
                source_url=created.get("source_url") or url,
            )
        _persist_indexability(client, created["id"], "blocked" if quality.is_degraded else "recommended")
        vector_result = None
        rag_status = "skipped"
        rag_error_code = "quality_degraded_skipped"
        rag_error_message = "网页质量不足，未加入知识库"
        if not quality.is_degraded:
            vector_result = _vectorize_document_content(
                markdown_text=readable_markdown,
                device_uuid=device_uuid,
                doc_id=str(created["id"]),
                source_url=url,
            )
            if vector_result:
                rag_status = "ready"
                rag_error_code = None
                rag_error_message = None
            else:
                rag_status = "failed"
                rag_error_code = "unknown"
                rag_error_message = "网页可读，但暂未加入知识库"
        return DocumentLinkImportResponse(
            doc_id=created["id"],
            status=parse_status,
            document_type=document_type,
            source_url=url,
            quality_status=quality.status,
            quality_reason=quality.reason,
            quality_reason_code=quality.reason_code,
            rag_status=rag_status,
            rag_error_code=rag_error_code,
            rag_error_message=rag_error_message,
            vector_chunk_count=int(vector_result["chunk_count"]) if vector_result else None,
            vector_collection_count=int(vector_result["collection_count"]) if vector_result else None,
        )
    except MinerUParseError as exc:
        raise internal_error(exc, label="Import link failed", status_code=502) from exc
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Import link failed") from exc


def _fetch_document(client, device_uuid: str, doc_id: UUID, fields: str):
    return (client.table("documents").select(fields).eq("id", str(doc_id))
            .eq("device_uuid", device_uuid).limit(1).execute())


@router.get("/{doc_id}/source-url", response_model=DocumentSourceUrlResponse)
async def get_document_source_url(
    doc_id: UUID, device_uuid: str = Depends(get_device_uuid),
) -> DocumentSourceUrlResponse:
    return await anyio.to_thread.run_sync(_get_document_source_url_sync, doc_id, device_uuid)


def _get_document_source_url_sync(doc_id: UUID, device_uuid: str) -> DocumentSourceUrlResponse:
    client = scoped_client(get_supabase_client(), device_uuid)
    try:
        result = _fetch_document(client, device_uuid, doc_id, "source_object_key, source_mime_type, source_file_name")
    except Exception as exc:
        if _missing_source_columns(exc):
            raise HTTPException(status_code=404, detail="Original not available") from exc
        raise internal_error(exc, label="Read original failed") from exc
    row = (result.data or [{}])[0]
    key = row.get("source_object_key")
    if not key:
        raise HTTPException(status_code=404, detail="Original not available")
    try:
        url = sign_source_url(key, device_uuid, expires_sec=900)
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail="Original access denied") from exc
    except Exception as exc:
        raise internal_error(exc, label="Sign original failed") from exc
    return DocumentSourceUrlResponse(
        doc_id=str(doc_id), signed_url=url, expires_in_sec=900,
        mime_type=row.get("source_mime_type"), file_name=row.get("source_file_name"),
    )


@router.post("/check-duplicate", response_model=DocumentDuplicateCheckResponse)
async def check_document_duplicate(
    request: DocumentDuplicateCheckRequest, device_uuid: str = Depends(get_device_uuid),
) -> DocumentDuplicateCheckResponse:
    return await anyio.to_thread.run_sync(_check_document_duplicate_sync, request, device_uuid)


def _check_document_duplicate_sync(
    request: DocumentDuplicateCheckRequest, device_uuid: str,
) -> DocumentDuplicateCheckResponse:
    digest = (request.source_sha256 or "").strip().lower()
    name = (request.file_name or "").strip()
    response = DocumentDuplicateCheckResponse(exact_matches=[], name_matches=[])
    if not digest and not name:
        return response
    client = scoped_client(get_supabase_client(), device_uuid)
    fields = "id, title, source_file_name, created_at, updated_at"

    def fetch(column: str, value: str, columns: str):
        return (client.table("documents").select(columns).eq("device_uuid", device_uuid)
                .eq(column, value).execute().data or [])

    try:
        rows = []
        if digest:
            rows.extend(fetch("source_sha256", digest, fields + ", source_sha256"))
        if name:
            rows.extend(fetch("source_file_name", name, fields + ", source_sha256"))
    except Exception as exc:
        if not _missing_source_columns(exc):
            raise internal_error(exc, label="Check duplicate failed") from exc
        rows = fetch("source_file_name", name, fields) if name else []
        digest = ""

    seen = set()
    for row in rows:
        doc_id = str(row["id"])
        if doc_id in seen:
            continue
        exact = bool(digest and (row.get("source_sha256") or "").strip().lower() == digest)
        if not exact and (not name or (row.get("source_file_name") or "").strip() != name):
            continue
        seen.add(doc_id)
        match = DocumentDuplicateMatch(
            doc_id=doc_id, title=row["title"], file_name=row.get("source_file_name"),
            match_kind="exact_hash" if exact else "same_name_different_content",
            created_at=row.get("created_at"), updated_at=row.get("updated_at"),
        )
        if exact:
            response.exact_matches.append(match)
        else:
            response.name_matches.append(match)
    return response


@router.post("/upload", response_model=DocumentUploadResponse, status_code=202, dependencies=[Depends(enforce_paid_rate_limit)])
async def upload_document_for_parse(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    device_uuid: str = Depends(get_device_uuid),
    idempotency_key: str | None = Header(default=None, alias="X-Idempotency-Key"),
    retain_source: bool = Form(default=True),
    force_index: Annotated[bool, Form()] = False,
    document_purpose: Annotated[
        DocumentPurpose | None, BeforeValidator(lambda v: v.strip().lower() if isinstance(v, str) else v), Form(),
    ] = None,
) -> DocumentUploadResponse:
    """Create a parse task for a local PDF / DOC / DOCX style document."""
    original_name = (file.filename or "").strip()
    if not original_name:
        raise HTTPException(status_code=400, detail="Uploaded file must include a filename")

    suffix = Path(original_name).suffix.lower()
    if suffix not in _UPLOAD_ALLOWED_SUFFIXES:
        detail = (
            "Unsupported file type. Allowed suffixes: "
            + ", ".join(sorted(_UPLOAD_ALLOWED_SUFFIXES))
        )
        raise HTTPException(status_code=400, detail=detail)

    try:
        key = _normalize_idempotency_key(idempotency_key)
        previous = await anyio.to_thread.run_sync(_lookup_upload, device_uuid, key) if key else None
        if previous:
            return DocumentUploadResponse(
                task_id=previous["id"], doc_id=previous["id"], device_uuid=device_uuid,
                source_file_name=previous.get("source_file_name") or original_name,
                status=previous.get("parse_status") or "pending",
                created_at=previous.get("created_at") or _utc_now(),
            )
        upload = await _store_validated_document_upload(file, suffix=suffix)
        # Once the file exists, ensure the scheduler either transfers ownership or unlinks it.
        with anyio.CancelScope(shield=True):
            return await anyio.to_thread.run_sync(
                _schedule_upload, background_tasks, upload.path, device_uuid, original_name, suffix, key, retain_source, force_index,
                document_purpose,
            )
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Upload document failed") from exc


def _lookup_upload(device_uuid: str, key: str) -> dict | None:
    client = scoped_client(get_supabase_client(), device_uuid)
    return _find_idempotent_document(client=client, device_uuid=device_uuid, key=key)


def _process_uploaded_document(
    *, client, tmp_path: Path, device_uuid: str, doc_id: str, suffix: str, retain_source: bool,
) -> None:
    def persist(values: dict):
        return (client.table("documents").update(values).eq("device_uuid", device_uuid)
                .eq("id", doc_id).execute())

    # Confirm migration 017 before creating an object that needs a durable reference.
    try:
        digest = hashlib.sha256()
        with tmp_path.open("rb") as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(block)
        persist({
            "source_sha256": digest.hexdigest(),
            "source_mime_type": mimetypes.guess_type("source" + suffix)[0] or "application/octet-stream",
        })
    except Exception:
        logger.warning("Could not persist source metadata: doc_id=%s", doc_id)
        return
    if not retain_source or not is_oss_configured():
        return
    try:
        object_key = upload_source_original(tmp_path, device_uuid=device_uuid, doc_id=doc_id, extension=suffix)
    except Exception:
        logger.warning("Original upload failed: doc_id=%s", doc_id)
        return
    try:
        result = persist({"source_object_key": object_key})
        if result.data != []:
            return
    except Exception as exc:
        logger.warning("Could not persist original key: doc_id=%s", doc_id)
        if not _missing_source_columns(exc):
            # A timed-out update may have committed. Avoid deleting a referenced object.
            return
    _delete_original(client=client, device_uuid=device_uuid, doc_id=doc_id, object_key=object_key)


def _schedule_upload(
    background_tasks: BackgroundTasks, tmp_path: Path, device_uuid: str,
    original_name: str, suffix: str, key: str | None, retain_source: bool = True, force_index: bool = False,
    document_purpose: DocumentPurpose | None = None,
) -> DocumentUploadResponse:
    try:
        client = scoped_client(get_supabase_client(), device_uuid)

        created_doc = _insert_document_row(
            client=client,
            device_uuid=device_uuid,
            title=_normalize_uploaded_title(original_name),
            raw_content="",
            source_url=None,
            document_type=_infer_document_type(original_name),
            document_purpose=document_purpose,
            parse_status="pending",
            source_file_name=original_name,
            image_assets=[],
            idempotency_key=key,
        )
        doc_id = str(created_doc["id"])
        task_id = doc_id
        if created_doc.get("_idempotent_replay"):
            return DocumentUploadResponse(
                task_id=task_id, doc_id=doc_id, device_uuid=device_uuid,
                source_file_name=created_doc.get("source_file_name") or original_name,
                status=created_doc.get("parse_status") or "pending",
                created_at=created_doc.get("created_at") or _utc_now(),
            )

        _process_uploaded_document(
            client=client, tmp_path=tmp_path, device_uuid=device_uuid, doc_id=doc_id,
            suffix=suffix, retain_source=retain_source,
        )
        created_at = _utc_now_iso()
        is_markdown_upload = suffix in _MARKDOWN_UPLOAD_SUFFIXES
        task_payload = {
            "task_id": task_id,
            "doc_id": doc_id,
            "device_uuid": device_uuid,
            "source_file_name": original_name,
            "status": "pending",
            "rag_status": "pending",
            "provider": _MARKDOWN_UPLOAD_PROVIDER if is_markdown_upload else _DOCUMENT_UPLOAD_PROVIDER,
            "provider_task_id": None,
            "provider_batch_id": None,
            "vector_chunk_count": None,
            "vector_collection_count": None,
            "error_message": None,
            "created_at": created_at,
            "updated_at": created_at,
        }
        _persist_upload_task(task_payload)
        background_job_id = create_background_job(
            client=client,
            device_uuid=device_uuid,
            job_type=_BACKGROUND_JOB_DOCUMENT_PARSE,
            resource_id=doc_id,
            metadata={
                "task_id": task_id,
                "source_file_name": original_name,
                "provider": task_payload["provider"],
                "rag_status": "pending",
            },
        )
        if background_job_id:
            _update_upload_task(task_id, background_job_id=background_job_id)
        schedule_background_task(background_tasks,
            _run_markdown_upload_task if is_markdown_upload else _run_document_parse_task,
            task_id=task_id,
            doc_id=doc_id,
            device_uuid=device_uuid,
            local_path=str(tmp_path),
            background_job_id=background_job_id,
            **({} if is_markdown_upload else {"force_index": force_index}),
        )
        tmp_path = None

        return DocumentUploadResponse(
            task_id=task_id,
            doc_id=doc_id,
            device_uuid=device_uuid,
            source_file_name=original_name,
            status="pending",
            created_at=_utc_now(),
        )
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)


@router.get("/tasks/{task_id}", response_model=DocumentParseTaskItem)
@_offload_sync_route
def get_document_parse_task(
    task_id: UUID,
    device_uuid: str = Depends(get_device_uuid),
) -> DocumentParseTaskItem:
    """Get current parse task status for this device."""
    task = _get_upload_task(str(task_id))
    if not task or (task.get("recovered_from_document") and task.get("status") in {"pending", "processing"}):
        client = scoped_client(get_supabase_client(), device_uuid)
        _fail_stale_document_parse_jobs(client, device_uuid)
        task = _recover_upload_task_from_document(task_id=str(task_id), device_uuid=device_uuid)
    if not task or task.get("device_uuid") != device_uuid:
        raise HTTPException(status_code=404, detail="Parse task not found")
    return _to_upload_task_item(task)


@router.get("/{doc_id}", response_model=DocumentItem)
async def get_document(
    doc_id: UUID,
    device_uuid: str = Depends(get_device_uuid),
) -> DocumentItem:
    """Fetch one full document body for current anonymous device."""
    return await anyio.to_thread.run_sync(_get_document_sync, doc_id, device_uuid)


def _get_document_sync(doc_id: UUID, device_uuid: str) -> DocumentItem:
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        try:
            result = _select_with_source_columns(
                lambda fields: _fetch_document(client, device_uuid, doc_id, fields),
                _DOCUMENT_FIELDS.format(content="raw_content"),
            )
        except Exception as exc:
            if not _has_missing_document_parse_columns(exc):
                raise
            logger.warning(
                "documents parse metadata columns missing, falling back to legacy detail select. "
                "Run migration 007_add_documents_parse_metadata.sql to finish Quest 7.3."
            )
            result = (
                client.table("documents")
                .select("id, device_uuid, title, raw_content, created_at")
                .eq("id", str(doc_id))
                .eq("device_uuid", device_uuid)
                .limit(1)
                .execute()
            )
        docs = result.data or []
        if not docs:
            raise HTTPException(status_code=404, detail="Document not found")
        return DocumentItem(**_with_document_content_meta(docs[0], preview=False, device_uuid=device_uuid))
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Get document failed") from exc


@router.post("/{doc_id}/revectorize", response_model=DocumentRevectorizeResponse, dependencies=[Depends(enforce_paid_rate_limit)])
async def revectorize_document(
    doc_id: UUID,
    device_uuid: str = Depends(get_device_uuid),
    payload: Annotated[DocumentRevectorizeRequest | None, Body()] = None,
) -> DocumentRevectorizeResponse:
    """Retry vectorization for one readable document without bypassing quality gates."""
    return await anyio.to_thread.run_sync(
        _revectorize_document_sync, doc_id, device_uuid, settings.background_worker_mode == "pg_worker", None, payload,
    )


def _stored_block_anchors(blocks) -> list[ParsedBlockAnchor]:
    anchors = []
    for block in blocks if isinstance(blocks, list) else []:
        if not isinstance(block, dict):
            continue
        page, text = block.get("page_index"), block.get("text_excerpt")
        if type(page) is not int or page < 0 or not isinstance(text, str) or not text.strip():
            continue
        bbox = block.get("bbox")
        anchors.append(ParsedBlockAnchor(
            block_id=str(block.get("block_id") or ""), block_type=str(block.get("block_type") or "text"),
            page_index=page, text_excerpt=text, bbox=bbox if isinstance(bbox, list) else None,
            heading_path=str(block.get("heading_path") or ""),
        ))
    return anchors


def _revectorize_document_sync(
    doc_id: UUID,
    device_uuid: str,
    enqueue: bool,
    client=None,
    payload: DocumentRevectorizeRequest | None = None,
) -> DocumentRevectorizeResponse:
    try:
        if client is None:
            client = scoped_client(get_supabase_client(), device_uuid)
        result = _select_with_source_columns(
            lambda fields: _fetch_document(client, device_uuid, doc_id, fields),
            "id, title, raw_content, source_url, document_type, parse_status, image_assets, source_file_name, quality_status",
            extra=", ".join((*_INDEX_COLUMNS, "parser_provider", "structured_blocks_meta")),
        )
        docs = result.data or []
        if not docs:
            raise HTTPException(status_code=404, detail="Document not found")

        doc = docs[0]
        parse_status = str(doc.get("parse_status") or "").strip()
        if parse_status == "degraded" or doc.get("quality_status") == "degraded":
            raise HTTPException(status_code=409, detail="Degraded web documents cannot be revectorized")
        if parse_status != "ready":
            raise HTTPException(
                status_code=409,
                detail="Only ready documents can be revectorized",
            )

        raw_content = str(doc.get("raw_content") or "").strip()
        title = str(doc.get("title") or "").strip()
        if not raw_content:
            raise HTTPException(status_code=400, detail="Document content is empty")

        document_type = str(doc.get("document_type") or "").strip()
        source_url = str(doc.get("source_url") or "").strip()
        markdown_text = raw_content or title
        if document_type in ("link", "arxiv_html"):
            quality = inspect_web_markdown(markdown_text, source_url)
            if quality.is_degraded:
                raise HTTPException(
                    status_code=409,
                    detail="Degraded web documents cannot be revectorized",
                )
        else:
            markdown_text = _build_vector_markdown(title, raw_content)

        assessment = evaluate_indexability(
            document_type=document_type, parse_status=parse_status, quality_status=doc.get("quality_status"),
            raw_content=raw_content, source_file_name=doc.get("source_file_name"),
            parser_provider=doc.get("parser_provider"), image_assets=doc.get("image_assets"),
        )
        persisted = doc.get("indexability_level")
        level = persisted if persisted in _LEVELS else assessment.level
        overridden = bool(doc.get("indexability_override"))
        if level == "blocked" and not overridden:
            req = payload or DocumentRevectorizeRequest()
            if not ((req.force_index or req.indexability_override) and req.confirm_low_confidence):
                raise HTTPException(
                    status_code=409,
                    detail="Blocked document requires secondary confirmation (force_index + confirm_low_confidence) "
                           "because low-confidence OCR may pollute RAG",
                )
            overridden = True
            if not _persist_indexability(client, doc_id, level, overridden) and enqueue:
                raise HTTPException(503, "Unable to persist indexability override for queued revectorization")
        response_fields = {"doc_id": doc_id, "indexability_level": level, "indexability_override": overridden}
        if enqueue:
            job_type = "document_vectorize"
            resource_id = str(doc_id)
            # Multi-process deployments should also add a PostgreSQL partial
            # unique index on (device_uuid, job_type, resource_id) WHERE status IN
            # ('pending', 'processing'); this lock only closes the in-process race.
            with _get_background_enqueue_lock(device_uuid, job_type, resource_id):
                existing = (
                    client.table(BACKGROUND_JOBS_TABLE).select("id")
                    .eq("device_uuid", device_uuid).eq("job_type", job_type)
                    .eq("resource_id", resource_id).in_("status", ["pending", "processing"])
                    .limit(1).execute().data
                )
                job_id = existing[0]["id"] if existing else create_background_job(
                    client=client, device_uuid=device_uuid, job_type=job_type,
                    resource_id=resource_id, metadata={"doc_id": resource_id, "source": "revectorize"},
                )
            if not job_id:
                raise HTTPException(status_code=503, detail="Unable to queue vectorization")
            return DocumentRevectorizeResponse(**response_fields, rag_status="pending", job_id=str(job_id))

        vector_result = _vectorize_document_content(
            markdown_text=markdown_text,
            device_uuid=device_uuid,
            doc_id=str(doc_id),
            source_url=source_url,
            image_assets=doc.get("image_assets") if isinstance(doc.get("image_assets"), list) else None,
            block_anchors=_stored_block_anchors(doc.get("structured_blocks_meta")),
        )
        if not vector_result:
            return DocumentRevectorizeResponse(
                **response_fields,
                rag_status="failed",
                rag_error_code="unknown",
                rag_error_message="文档可读，但重新向量化失败",
            )
        return DocumentRevectorizeResponse(
            **response_fields,
            rag_status="ready",
            vector_chunk_count=int(vector_result["chunk_count"]),
            vector_collection_count=int(vector_result["collection_count"]),
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Revectorize document failed") from exc


@router.patch("/{doc_id}/purpose", response_model=DocumentPurposeUpdateResponse)
def update_document_purpose(
    doc_id: UUID, payload: DocumentPurposeUpdateRequest, device_uuid: str = Depends(get_device_uuid),
) -> DocumentPurposeUpdateResponse:
    client = scoped_client(get_supabase_client(), device_uuid)
    rows = _fetch_document(client, device_uuid, doc_id, "id, parse_status").data
    if not rows or rows[0].get("parse_status") == "deleting":
        raise HTTPException(404, "Document not found")
    try:
        result = (client.table("documents").update({
            "document_purpose": payload.document_purpose, "updated_at": _utc_now_iso(),
        }).eq("id", str(doc_id)).execute())
    except Exception as exc:
        if _missing_source_columns(exc) and "document_purpose" in str(exc).lower():
            raise HTTPException(503, "Document purpose requires migration 017") from exc
        raise
    if not result.data:
        raise HTTPException(404, "Document not found")
    return DocumentPurposeUpdateResponse(doc_id=doc_id, document_purpose=payload.document_purpose)


@router.patch("/{doc_id}/title", response_model=DocumentTitleUpdateResponse, dependencies=[Depends(enforce_paid_rate_limit)])
async def update_document_title(
    doc_id: UUID,
    payload: DocumentTitleUpdateRequest,
    device_uuid: str = Depends(get_device_uuid),
) -> DocumentTitleUpdateResponse:
    """Rename one document and refresh its vector title context WITHOUT re-embedding (A-Q5 / WB-Q2).

    Only the title changes; raw content is untouched, so we must NOT re-run the
    expensive embedding (the original waste). But the title is baked into each
    chunk's ``section_title`` metadata and the leading line of the chunk
    ``content``, which surface in inline RAG / 联想 snippets -- so we swap old->new
    title in just those stored fields via ``collection.update`` while passing the
    existing embeddings back unchanged (zero embedding cost). The displayed doc
    name is resolved client-side from the documents cache; clients pull a targeted
    delta on ``title_synced``.
    """
    return await anyio.to_thread.run_sync(_update_document_title_sync, doc_id, payload, device_uuid)


def _update_document_title_sync(
    doc_id: UUID,
    payload: DocumentTitleUpdateRequest,
    device_uuid: str,
) -> DocumentTitleUpdateResponse:
    new_title = payload.title.strip()
    if not new_title:
        raise HTTPException(status_code=400, detail="Document title cannot be empty")

    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        result = (
            client.table("documents")
            .select("id, title")
            .eq("id", str(doc_id))
            .eq("device_uuid", device_uuid)
            .limit(1)
            .execute()
        )
        docs = result.data or []
        if not docs:
            raise HTTPException(status_code=404, detail="Document not found")

        old_title = str(docs[0].get("title") or "").strip()
        if new_title == old_title:
            return DocumentTitleUpdateResponse(
                doc_id=doc_id,
                title=new_title,
                vector_followup="skipped_unchanged",
            )

        (
            client.table("documents")
            .update({"title": new_title})
            .eq("id", str(doc_id))
            .eq("device_uuid", device_uuid)
            .execute()
        )

        _refresh_vector_title_context(
            device_uuid=device_uuid,
            doc_id=str(doc_id),
            old_title=old_title,
            new_title=new_title,
        )
        clear_inline_rag_cache(device_uuid=device_uuid)

        return DocumentTitleUpdateResponse(
            doc_id=doc_id,
            title=new_title,
            vector_followup="title_synced",
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Update document title failed") from exc


@router.get("/{doc_id}/podcast/latest", response_model=DocumentPodcastItem)
@_offload_sync_route
def get_latest_document_podcast(
    doc_id: UUID,
    background_tasks: BackgroundTasks,
    device_uuid: str = Depends(get_device_uuid),
) -> DocumentPodcastItem:
    """Get latest single-document podcast for this doc and device."""
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        doc_result = (
            client.table("documents")
            .select("id")
            .eq("id", str(doc_id))
            .eq("device_uuid", device_uuid)
            .limit(1)
            .execute()
        )
        if not (doc_result.data or []):
            raise HTTPException(status_code=404, detail="Document not found")

        _reap_stale_document_podcasts(client, device_uuid, str(doc_id), background_tasks=background_tasks)
        data = _fetch_document_podcast_details(
            client=client,
            filters=[("doc_id", str(doc_id)), ("device_uuid", device_uuid)],
            order_latest=True,
            limit=1,
        )
        if not data:
            raise HTTPException(status_code=404, detail="No document podcast found")
        return _to_document_podcast_item(data[0])
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Get document podcast failed") from exc


@router.post("/{doc_id}/podcast/generate", response_model=DocumentPodcastItem, status_code=201, dependencies=[Depends(enforce_paid_rate_limit)])
@_offload_sync_route
def generate_document_podcast(
    doc_id: UUID,
    payload: DocumentPodcastGenerateRequest,
    background_tasks: BackgroundTasks,
    device_uuid: str = Depends(get_device_uuid),
    idempotency_key: str | None = Header(default=None, alias="X-Idempotency-Key"),
) -> DocumentPodcastItem:
    """Generate a single-document podcast in isolated table (not mind sync archive)."""
    try:
        key = _normalize_idempotency_key(idempotency_key)
        client = scoped_client(get_supabase_client(), device_uuid)
        doc_result = (
            client.table("documents")
            .select("id, title, raw_content")
            .eq("id", str(doc_id))
            .eq("device_uuid", device_uuid)
            .limit(1)
            .execute()
        )
        docs = doc_result.data or []
        if not docs:
            raise HTTPException(status_code=404, detail="Document not found")
        doc = docs[0]

        if key:
            replay = (
                client.table("document_podcasts")
                .select("id")
                .eq("device_uuid", device_uuid)
                .eq("idempotency_key", key)
                .limit(1)
                .execute()
            )
            if replay.data:
                details = _fetch_document_podcast_details(
                    client=client,
                    filters=[("id", replay.data[0]["id"]), ("device_uuid", device_uuid)],
                    limit=1,
                )
                if details:
                    return _to_document_podcast_item(details[0])

        _reap_stale_document_podcasts(
            client,
            device_uuid,
            str(doc_id),
            background_tasks=background_tasks,
        )
        latest_result = (
            client.table("document_podcasts")
            .select("id, status, audio_url")
            .eq("doc_id", str(doc_id))
            .eq("device_uuid", device_uuid)
            .order("created_at", desc=True)
            .limit(1)
            .execute()
        )
        latest = (latest_result.data or [])
        if latest:
            latest_item = latest[0]
            if latest_item.get("status") in {"pending", "processing"}:
                in_progress = _fetch_document_podcast_details(
                    client=client,
                    filters=[("id", latest_item["id"]), ("device_uuid", device_uuid)],
                    limit=1,
                )
                if in_progress:
                    return _to_document_podcast_item(in_progress[0])
            if not payload.force_regenerate and latest_item.get("status") == "ready" and latest_item.get("audio_url"):
                ready_data = _fetch_document_podcast_details(
                    client=client,
                    filters=[("id", latest_item["id"]), ("device_uuid", device_uuid)],
                    limit=1,
                )
                if ready_data:
                    return _to_document_podcast_item(ready_data[0])

        theme, script_text, transcript = _build_single_doc_theme_script_and_transcript(
            str(doc_id),
            doc.get("title", "未命名文章"),
            doc.get("raw_content", ""),
        )
        logger.info("Document podcast anchors generated: %s turns", len(transcript))
        try:
            create_result = (
                client.table("document_podcasts")
                .insert(
                    {
                        "doc_id": str(doc_id),
                        "device_uuid": device_uuid,
                        "theme": theme,
                        "script_text": script_text,
                        "audio_url": "",
                        "status": "pending",
                        "error_code": None,
                        "error_message": None,
                        "progress_sec": 0,
                        "duration_sec": 0,
                        "transcript": transcript,
                        **({"idempotency_key": key} if key else {}),
                    }
                )
                .execute()
            )
        except Exception as exc:
            if not _has_missing_transcript_column(exc):
                raise
            logger.warning(
                "document_podcasts.transcript column missing, storing legacy payload only. "
                "Run migration 006_add_document_podcasts_transcript.sql to finish Quest 4.4."
            )
            create_result = (
                client.table("document_podcasts")
                .insert(
                    {
                        "doc_id": str(doc_id),
                        "device_uuid": device_uuid,
                        "theme": theme,
                        "script_text": script_text,
                        "audio_url": "",
                        "status": "pending",
                        "error_code": None,
                        "error_message": None,
                        "progress_sec": 0,
                        "duration_sec": 0,
                        **({"idempotency_key": key} if key else {}),
                    }
                )
                .execute()
            )
        data = create_result.data or []
        if not data:
            raise HTTPException(status_code=500, detail="Failed to create document podcast")

        created = data[0]
        created.setdefault("transcript", transcript)
        hosts = [payload.host_a or settings.qwen_tts_voice_a, payload.host_b or settings.qwen_tts_voice_b] if payload.host_a or payload.host_b else None
        background_job_id = create_background_job(
            client=client,
            device_uuid=device_uuid,
            job_type=_BACKGROUND_JOB_DOCUMENT_PODCAST,
            resource_id=str(created["id"]),
            metadata={
                "doc_id": str(doc_id),
                "theme": theme,
                "hosts": hosts,
                "tts_voice": payload.tts_voice,
                "speech_rate": payload.speech_rate,
            },
        )
        schedule_background_task(background_tasks,
            _generate_audio_and_update_document_podcast,
            str(created["id"]),
            device_uuid,
            script_text,
            payload.tts_voice,
            payload.speech_rate,
            background_job_id,
            *([hosts] if hosts else []),
        )
        return _to_document_podcast_item(created)
    except HTTPException:
        raise
    except Exception as exc:
        if "document_podcasts_device_idempotency_key" in str(exc) or (
            "23505" in str(exc) and "document_podcasts" in str(exc)
        ):
            try:
                if key:
                    replay = (
                        client.table("document_podcasts")
                        .select("id")
                        .eq("device_uuid", device_uuid)
                        .eq("idempotency_key", key)
                        .limit(1)
                        .execute()
                    )
                    if replay.data:
                        details = _fetch_document_podcast_details(
                            client=client,
                            filters=[("id", replay.data[0]["id"]), ("device_uuid", device_uuid)],
                            limit=1,
                        )
                        if details:
                            return _to_document_podcast_item(details[0])
            except Exception:
                logger.exception("Failed to recover idempotent podcast: doc_id=%s", doc_id)
        if "document_podcasts_one_active_per_document" in str(exc) or (
            "23505" in str(exc) and "document_podcasts" in str(exc)
        ):
            try:
                existing = (
                    client.table("document_podcasts")
                    .select("id")
                    .eq("doc_id", str(doc_id))
                    .eq("device_uuid", device_uuid)
                    .in_("status", ["pending", "processing"])
                    .order("created_at", desc=True)
                    .limit(1)
                    .execute()
                )
                if existing.data:
                    details = _fetch_document_podcast_details(
                        client=client,
                        filters=[("id", existing.data[0]["id"]), ("device_uuid", device_uuid)],
                        limit=1,
                    )
                    if details:
                        return _to_document_podcast_item(details[0])
            except Exception:
                logger.exception("Failed to recover concurrently created podcast: doc_id=%s", doc_id)
        raise internal_error(exc, label="Generate document podcast failed") from exc


@router.put("/{doc_id}/podcast/{podcast_id}/progress", response_model=DocumentPodcastProgressUpdateResponse)
@_offload_sync_route
def update_document_podcast_progress(
    doc_id: UUID,
    podcast_id: UUID,
    payload: DocumentPodcastProgressUpdateRequest,
    device_uuid: str = Depends(get_device_uuid),
) -> DocumentPodcastProgressUpdateResponse:
    """Update playback progress of a single-document podcast."""
    if payload.progress_sec < 0:
        raise HTTPException(status_code=400, detail="progress_sec must be >= 0")
    if payload.duration_sec < 0:
        raise HTTPException(status_code=400, detail="duration_sec must be >= 0")

    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        result = (
            client.table("document_podcasts")
            .update(
                {
                    "progress_sec": payload.progress_sec,
                    "duration_sec": payload.duration_sec,
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                }
            )
            .eq("id", str(podcast_id))
            .eq("doc_id", str(doc_id))
            .eq("device_uuid", device_uuid)
            .execute()
        )
        data = result.data or []
        if not data:
            raise HTTPException(status_code=404, detail="Document podcast not found")
        item = data[0]
        return DocumentPodcastProgressUpdateResponse(
            podcast_id=item["id"],
            doc_id=item["doc_id"],
            device_uuid=item["device_uuid"],
            progress_sec=item.get("progress_sec", 0),
            duration_sec=item.get("duration_sec", 0),
            updated_at=item["updated_at"],
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Update document podcast progress failed") from exc
