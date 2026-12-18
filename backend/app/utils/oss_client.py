"""Aliyun OSS client utilities."""

from __future__ import annotations

from pathlib import Path
from urllib.parse import unquote, urlparse

import oss2

from app.core.config import settings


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
                           settings.oss_bucket, region=settings.oss_region)
    auth = oss2.Auth(settings.oss_access_key_id, settings.oss_access_key_secret)
    return oss2.Bucket(auth, _normalized_endpoint(), settings.oss_bucket)


def playback_url(url: str, device_uuid: str) -> str:
    """Re-sign our own podcast objects on read, never persist a temporary signature."""
    if not url or not settings.oss_bucket or not settings.oss_endpoint:
        return url
    parsed = urlparse(url)
    if parsed.netloc.lower() != _public_bucket_netloc():
        return url
    key = unquote(parsed.path.lstrip("/"))
    if not key.startswith("podcasts/"):
        return url
    import re
    if not re.fullmatch(r"podcasts/" + re.escape(str(device_uuid)) + r"/[A-Za-z0-9_-]+\.(?:wav|mp3)", key):
        raise PermissionError("Audio belongs to another device or is not a podcast object")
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
