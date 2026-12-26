"""Supabase client helpers."""

from functools import lru_cache
import logging

import httpx
from supabase import Client, ClientOptions, create_client

from app.core.config import settings
from app.core.http_timeouts import upstream_timeout

logger = logging.getLogger(__name__)


@lru_cache(maxsize=1)
def get_supabase_client() -> Client:
    """Create and cache a Supabase client singleton."""
    http_client = httpx.Client(
        timeout=upstream_timeout(60.0),
        trust_env=settings.ai_trust_env_proxy,
    )
    options = ClientOptions(httpx_client=http_client)
    return create_client(
        settings.supabase_url,
        settings.supabase_service_key,
        options=options,
    )


def check_db_connection(timeout_sec: float = 3.0) -> bool:
    """Validate DB connectivity through Supabase PostgREST."""
    if not settings.supabase_url or not settings.supabase_service_key:
        return False
    probe_http = httpx.Client(
        timeout=upstream_timeout(timeout_sec, connect=min(float(timeout_sec), 2.0)),
        trust_env=settings.ai_trust_env_proxy,
    )
    try:
        client = create_client(
            settings.supabase_url,
            settings.supabase_service_key,
            options=ClientOptions(httpx_client=probe_http),
        )
        # Probe a non-existing table under public schema.
        # A 42P01-style response still proves credentials/network are valid.
        client.table("_healthcheck_probe_table_").select("*").limit(1).retry(False).execute()
        return True
    except Exception as exc:  # pragma: no cover - defensive health check
        error_text = str(exc).lower()
        # PGRST205 / 42P01 means the table does not exist, which still proves
        # Supabase endpoint, auth, and PostgREST are reachable.
        if (
            "does not exist" in error_text
            or "42p01" in error_text
            or "pgrst205" in error_text
            or "schema cache" in error_text
        ):
            return True
        logger.exception("Failed to connect Supabase: %s", exc)
        return False
    finally:
        probe_http.close()
