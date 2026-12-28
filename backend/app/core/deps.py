"""Reusable FastAPI dependencies."""

import uuid as _uuid
import logging

from fastapi import Header, HTTPException

from app.core.config import settings
from app.core.db import get_supabase_client
from app.core.security import (
    ensure_device_secret,
    hash_device_secret,
    verify_device_secret_hash,
)


logger = logging.getLogger(__name__)


def ensure_uuid(value: str, *, field: str) -> str:
    """Validate that ``value`` is a well-formed UUID and normalize to canonical RFC 4122 lowercase.

    Rejects malformed identifiers at the request boundary so they never reach
    PostgREST, where a non-UUID id raises an opaque DB error (which would also
    leak through the error response).
    """
    try:
        return str(_uuid.UUID(str(value).strip()))
    except (ValueError, AttributeError, TypeError):
        raise HTTPException(status_code=400, detail=f"Invalid {field}")


def _device_has_existing_data(client, device_uuid: str) -> bool:
    for table_name in ("documents", "mind_sync_archives"):
        existing = (
            client.table(table_name)
            .select("id")
            .eq("device_uuid", device_uuid)
            .limit(1)
            .execute()
        )
        if existing.data:
            return True
    return False


def _bind_or_verify_device_secret(device_uuid: str, secret: str) -> None:
    """Bind device UUID to a per-install secret, or verify an existing binding."""
    secret_hash = hash_device_secret(device_uuid, secret)
    try:
        client = get_supabase_client()
        result = (
            client.table("device_auth")
            .select("device_uuid, secret_hash")
            .eq("device_uuid", device_uuid)
            .limit(1)
            .execute()
        )
        rows = result.data or []
        if rows:
            if not verify_device_secret_hash(device_uuid, secret, rows[0].get("secret_hash")):
                raise HTTPException(status_code=403, detail="Device credential mismatch")
            return

        if not settings.allow_legacy_unbound_device_bind and _device_has_existing_data(client, device_uuid):
            raise HTTPException(
                status_code=403,
                detail={
                    "code": "legacy_device_bind_required",
                    "message": "Device UUID already has data and requires authorized migration before binding",
                },
            )

        try:
            client.table("device_auth").insert(
                {
                    "device_uuid": device_uuid,
                    "secret_hash": secret_hash,
                }
            ).execute()
            return
        except Exception:
            # Race-safe first request: another worker may have inserted the row.
            result = (
                client.table("device_auth")
                .select("device_uuid, secret_hash")
                .eq("device_uuid", device_uuid)
                .limit(1)
                .execute()
            )
            rows = result.data or []
            if rows and verify_device_secret_hash(device_uuid, secret, rows[0].get("secret_hash")):
                return
            raise
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Device secret auth failed for device_uuid=%s", device_uuid)
        raise HTTPException(status_code=503, detail="Device authentication is not configured") from exc


def get_device_uuid(
    x_device_uuid: str | None = Header(default=None, alias="X-Device-UUID"),
    x_device_secret: str | None = Header(default=None, alias="X-Device-Secret"),
) -> str:
    """Extract and validate the device UUID (tenant key) from request headers."""
    if not x_device_uuid:
        raise HTTPException(status_code=400, detail="Missing X-Device-UUID header")
    device_uuid = ensure_uuid(x_device_uuid, field="X-Device-UUID")
    if settings.device_secret_auth_required:
        _bind_or_verify_device_secret(device_uuid, ensure_device_secret(x_device_secret))
    return device_uuid
