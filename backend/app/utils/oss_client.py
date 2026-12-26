"""Aliyun OSS client utilities."""

from __future__ import annotations

import re
from pathlib import Path
from urllib.parse import unquote, urlparse

import oss2

from app.core.config import settings


_ALLOWED_SOURCE_EXTENSIONS = frozenset({
    ".pdf", ".png", ".jpg", ".jpeg", ".webp", ".doc", ".docx", ".ppt", ".pptx", ".txt", ".md",
})


def is_oss_configured() -> bool:
    return bool(settings.oss_access_key_id and settings.oss_access_key_secret
                and settings.oss_bucket and settings.oss_endpoint)


def build_source_original_object_key(device_uuid: str, doc_id: str, extension: str) -> str:
    ext = extension.strip().lower()
    if not ext.startswith("."):
        ext = "." + ext
    if ext not in _ALLOWED_SOURCE_EXTENSIONS:
        raise ValueError("Unsupported source extension")
    if not all(re.fullmatch(r"[A-Za-z0-9_-]{1,128}", part) for part in (device_uuid, doc_id)):
        raise ValueError("Invalid source identifier")
    return f"sources/{device_uuid}/{doc_id}{ext}"


def is_valid_source_object_key_for_device(object_key: str, device_uuid: str) -> bool:
    pattern = r"^sources/" + re.escape(str(device_uuid)) + r"/[A-Za-z0-9_-]+\.[a-z0-9]{1,8}$"
    return bool(object_key and ".." not in object_key and re.fullmatch(pattern, object_key))


def upload_source_original(local_path: str | Path, *, device_uuid: str, doc_id: str, extension: str) -> str:
    object_key = build_source_original_object_key(device_uuid, doc_id, extension)
    with Path(local_path).open("rb") as file_obj:
        result = _bucket().put_object(object_key, file_obj)
    if result.status >= 300:
        raise RuntimeError(f"OSS upload failed with status code: {result.status}")
    return object_key


def sign_source_url(object_key: str, device_uuid: str, *, expires_sec: int = 900) -> str:
    if not is_valid_source_object_key_for_device(object_key, device_uuid):
        raise PermissionError("Invalid source key for this device")
    return _bucket().sign_url("GET", object_key, max(60, min(int(expires_sec), 3600)), slash_safe=True)


def _normalized_endpoint() -> str:
    if not settings.oss_endpoint:
        raise ValueError("OSS_ENDPOINT is required")
    endpoint = settings.oss_endpoint.strip().rstrip("/")
    if endpoint.startswith("http://") or endpoint.startswith("https://"):
        return endpoint
    return f"https://{endpoint}"


def _public_endpoint_host() -> str:
    endpoint = settings.oss_endpoint.strip().rstrip("/")
    if endpoint.startswith("http://"):
        return endpoint[len("http://") :]
    if endpoint.startswith("https://"):
        return endpoint[len("https://") :]
    return endpoint


def _public_endpoint_netloc() -> str:
    endpoint = settings.oss_endpoint.strip().rstrip("/")
    if not endpoint:
        raise ValueError("OSS_ENDPOINT is required")
    normalized_endpoint = endpoint if endpoint.startswith(("http://", "https://")) else f"https://{endpoint}"
    parsed = urlparse(normalized_endpoint)
    return (parsed.netloc or parsed.path).split("/", 1)[0]


def _public_bucket_netloc() -> str:
    if not settings.oss_bucket:
        raise ValueError("OSS_BUCKET is required")
    return f"{settings.oss_bucket}.{_public_endpoint_netloc()}".lower()


def _bucket() -> oss2.Bucket:
    if not settings.oss_access_key_id:
        raise ValueError("OSS_ACCESS_KEY_ID is required")
    if not settings.oss_access_key_secret:
        raise ValueError("OSS_ACCESS_KEY_SECRET is required")
    if not settings.oss_bucket:
        raise ValueError("OSS_BUCKET is required")

    if settings.oss_region:
        credentials = oss2.credentials.StaticCredentialsProvider(settings.oss_access_key_id,
            settings.oss_access_key_secret, settings.oss_security_token)
        return oss2.Bucket(oss2.ProviderAuthV4(credentials), _normalized_endpoint(),
                           settings.oss_bucket, region=settings.oss_region, connect_timeout=5)
    auth = oss2.Auth(settings.oss_access_key_id, settings.oss_access_key_secret)
    return oss2.Bucket(auth, _normalized_endpoint(), settings.oss_bucket, connect_timeout=5)


def sign_owned_document_image_url(
    url: str,
    *,
    device_uuid: str | None = None,
    allowed_keys: set[str] | frozenset[str] | None = None,
    expires_sec: int = 900,
) -> str:
    if not url or not is_oss_configured():
        return url
    key = extract_object_key_from_public_url(url, allowed_prefix="mineru-images/")
    if not key or ".." in key or not re.fullmatch(r"mineru-images/[A-Za-z0-9._/-]+", key):
        return url
    scoped_match = re.fullmatch(
        r"mineru-images/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-"
        r"[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/(.+)",
        key,
    )
    if scoped_match:
        owner = scoped_match.group(1).lower()
        if not device_uuid or str(device_uuid).lower() != owner:
            return url
    elif allowed_keys is not None and key not in allowed_keys:
        return url
    if allowed_keys is not None and key not in allowed_keys:
        owner_key = f"mineru-images/{device_uuid}/" if device_uuid else ""
        if not owner_key or not key.startswith(owner_key):
            return url
    return _bucket().sign_url("GET", key, max(60, min(int(expires_sec), 3600)), slash_safe=True)


def playback_url(url: str, device_uuid: str) -> str:
    """Only sign audio objects owned by the requesting device."""
    if not url or not settings.oss_bucket or not settings.oss_endpoint:
        return url
    parsed = urlparse(url)
    if parsed.netloc.lower() != _public_bucket_netloc():
        return url
    key = unquote(parsed.path.lstrip("/"))
    if not key or ".." in key:
        raise PermissionError("Invalid audio object key")
    owner = re.escape(str(device_uuid))
    if key.startswith("podcasts/"):
        if not re.fullmatch(r"podcasts/" + owner + r"/[A-Za-z0-9_-]+\.(?:wav|mp3)", key):
            raise PermissionError("Audio belongs to another device or is not a podcast object")
    elif key.startswith("voice-notes/"):
        if not re.fullmatch(r"voice-notes/" + owner + r"/[A-Za-z0-9_-]+\.(?:aac|m4a|mp3|mp4|ogg|wav|webm|flac)", key):
            raise PermissionError("Audio belongs to another device or is not a voice note object")
    else:
        raise PermissionError("Object prefix is not allowed for audio playback")
    return _bucket().sign_url("GET", key, 900, slash_safe=True)


def upload_file(local_path: str | Path, object_key: str) -> str:
    """Upload a local file to OSS and return its public URL."""
    path = Path(local_path)
    if not path.exists():
        raise FileNotFoundError(f"Local file not found: {path}")

    bucket = _bucket()
    with path.open("rb") as file_obj:
        result = bucket.put_object(object_key, file_obj)

    if result.status >= 300:
        raise RuntimeError(f"OSS upload failed with status code: {result.status}")

    return f"https://{settings.oss_bucket}.{_public_endpoint_host()}/{object_key}"


def extract_object_key_from_public_url(url: str, *, allowed_prefix: str | None = None) -> str | None:
    """Return an OSS object key only for this app's public bucket URL."""
    parsed = urlparse((url or "").strip())
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        return None
    if parsed.netloc.lower() != _public_bucket_netloc():
        return None

    object_key = unquote(parsed.path.lstrip("/"))
    if not object_key:
        return None
    if allowed_prefix and not object_key.startswith(allowed_prefix):
        return None
    return object_key


def delete_file_by_public_url(url: str, *, allowed_prefix: str | None = None) -> bool:
    """Delete an OSS object referenced by this app's public bucket URL."""
    object_key = extract_object_key_from_public_url(url, allowed_prefix=allowed_prefix)
    if not object_key:
        return False

    return delete_file_by_object_key(object_key, allowed_prefix=allowed_prefix)


def delete_file_by_object_key(object_key: str, *, allowed_prefix: str | None = None) -> bool:
    """Delete an OSS object key after optional prefix validation."""
    normalized_key = (object_key or "").strip().lstrip("/")
    if not normalized_key:
        return False
    if allowed_prefix and not normalized_key.startswith(allowed_prefix):
        return False

    result = _bucket().delete_object(normalized_key)
    if result.status >= 300:
        raise RuntimeError(f"OSS delete failed with status code: {result.status}")
    return True
