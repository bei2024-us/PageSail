"""Document schema compatibility, media signing and content formatting."""

from datetime import datetime, timezone
import logging
import re
from urllib.parse import unquote, urlparse

from app.core.config import settings
from app.core.security import parse_allowed_hosts, validate_public_http_url
from app.services.parser_provider import ParsedBlockAnchor
from app.utils.oss_client import extract_object_key_from_public_url, playback_url, sign_owned_document_image_url

logger = logging.getLogger(__name__)


DOCUMENT_LIST_PREVIEW_CHARS = 1200
INDEX_COLUMNS = ("indexability_level", "indexability_override")
SOURCE_COLUMNS = (
    "source_object_key", "source_mime_type", "source_sha256", "parser_provider", "structured_blocks_meta",
    "document_purpose", *INDEX_COLUMNS,
)
LEVELS = ("recommended", "caution", "blocked")


def missing_source_columns(exc: Exception) -> bool:
    text = str(exc).lower()
    return any(column in text for column in SOURCE_COLUMNS) and any(
        marker in text for marker in ("column", "schema cache", "42703", "pgrst204", "does not exist")
    )


def select_with_source_columns(query, columns: str, extra: str = ", ".join(SOURCE_COLUMNS)):
    try:
        return query(f"{columns}, {extra}")
    except Exception as exc:
        if not missing_source_columns(exc):
            raise
        return query(columns)


def has_missing_document_parse_columns(exc: Exception) -> bool:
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


def has_missing_document_list_columns(exc: Exception) -> bool:
    text = str(exc).lower()
    return (
        has_missing_document_parse_columns(exc)
        or "documents.content_preview" in text
        or "documents.raw_content_length" in text
        or "'content_preview' column" in text
        or "'raw_content_length' column" in text
        or "column documents.content_preview does not exist" in text
        or "column documents.raw_content_length does not exist" in text
    )


def has_missing_transcript_column(exc: Exception) -> bool:
    text = str(exc).lower()
    return (
        "document_podcasts.transcript" in text
        or "'transcript' column" in text
        or "schema cache" in text
        or "42703" in text
        or "pgrst204" in text
    )


def is_optional_missing_table_error(exc: Exception) -> bool:
    code = str(getattr(exc, "code", "") or "").upper()
    text = str(exc).lower()
    return (
        code == "PGRST205"
        or "does not exist" in text
        or "relation" in text and "missing" in text
        or "undefined table" in text
        or isinstance(exc, KeyError)
    )


def validate_audio_proxy_url(raw_url: str) -> str:
    return validate_public_http_url(
        raw_url,
        allowed_hosts=parse_allowed_hosts(settings.outbound_http_allowed_hosts),
    )


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


DOCUMENT_URL = re.compile(
    r"""(?P<label>^原始语音：)?(?P<url>https?://[^\s)"'<>，。；：！？、）】]+)""", re.MULTILINE,
)


def sign_document_media(
    data: dict, *, preview: bool, device_uuid: str | None,
    extract_key_fn=extract_object_key_from_public_url,
    sign_url_fn=sign_owned_document_image_url,
    playback_url_fn=playback_url,
    log: logging.Logger = logger,
) -> None:
    # Reuse the same signature in the asset list and every occurrence in Markdown.
    images: dict[str, str] = {}
    allowed_keys: set[str] = set()

    assets = data.get("image_assets")
    if isinstance(assets, list):
        for asset in assets:
            if isinstance(asset, dict) and asset.get("image_url"):
                key = extract_key_fn(
                    str(asset["image_url"]), allowed_prefix="mineru-images/",
                )
                if key:
                    allowed_keys.add(key)

    def image_url(url: str) -> str:
        if url not in images:
            try:
                images[url] = sign_url_fn(
                    url, device_uuid=device_uuid, allowed_keys=allowed_keys,
                )
            except Exception:
                log.warning("Could not sign document image")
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
                return label + playback_url_fn(url, device_uuid) + tail
            except Exception:
                log.warning("Could not sign document audio")
                denied.add(url)
                return label + "[音频不可用]" + tail
        return label + image_url(url) + tail

    data["raw_content"] = DOCUMENT_URL.sub(replace_url, raw)
    if denied:
        # Redact before truncation so even a partial foreign URL cannot escape.
        for url in denied:
            raw = raw.replace(url, "[音频不可用]")
        data["content_preview"] = raw[:DOCUMENT_LIST_PREVIEW_CHARS]


def with_document_content_meta(
    item: dict, *, preview: bool, device_uuid: str | None = None, sign_media_fn=sign_document_media,
) -> dict:
    data = dict(item)
    if data.get("indexability_level") not in LEVELS:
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
        content_preview = raw_content[:DOCUMENT_LIST_PREVIEW_CHARS]
        data["raw_content"] = content_preview
        data["content_preview"] = content_preview
        data["content_is_preview"] = raw_content_length > len(content_preview)
    else:
        data["content_preview"] = raw_content[:DOCUMENT_LIST_PREVIEW_CHARS]
        data["content_is_preview"] = False
    data["raw_content_length"] = raw_content_length
    sign_media_fn(data, preview=preview, device_uuid=device_uuid)
    return data


def fallback_link_title(url: str) -> str:
    parsed = urlparse(url)
    host = (parsed.netloc or parsed.path or "网页链接").strip()
    path = parsed.path.strip("/") if parsed.path else ""
    if path:
        last_segment = path.split("/")[-1].strip()
        if last_segment and last_segment.lower() not in {"index.html", "index.htm"}:
            return re.sub(r"[-_]+", " ", last_segment)[:120] or host[:120]
    return host[:120] or "网页链接"


def normalize_link_url_for_storage(raw_url: str) -> str:
    parsed = urlparse(raw_url.strip())
    if parsed.scheme and parsed.netloc:
        scheme = parsed.scheme.lower()
        netloc = parsed.netloc.lower()
        path = parsed.path or ""
        if path == "/" and not parsed.params and not parsed.query and not parsed.fragment:
            return f"{scheme}://{netloc}"
    return raw_url.strip()


def link_url_lookup_candidates(source_url: str) -> list[str]:
    normalized = source_url.strip()
    candidates = [normalized]
    parsed = urlparse(normalized)
    if parsed.scheme and parsed.netloc and not parsed.path and not parsed.params and not parsed.query and not parsed.fragment:
        candidates.append(f"{parsed.scheme}://{parsed.netloc}/")
    return list(dict.fromkeys(candidates))


def build_vector_markdown(title: str, raw_content: str) -> str:
    safe_title = title.strip()
    safe_content = raw_content.strip()
    if safe_title and safe_content:
        return f"# {safe_title}\n\n{safe_content}"
    return safe_content or safe_title


def rename_section_title(section_title: str, old_title: str, new_title: str) -> str:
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


def build_voice_note_raw_content(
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


def stored_block_anchors(blocks) -> list[ParsedBlockAnchor]:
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
