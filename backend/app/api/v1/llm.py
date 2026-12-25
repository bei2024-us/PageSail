"""Device-scoped platform quota and BYOK diagnostics."""

import time

from fastapi import APIRouter, Depends, HTTPException, Request

from app.core.byok import (
    ByokLlmConfig,
    get_llm_fallback_status,
    parse_byok_headers,
    require_byok_headers,
    resolve_generative_llm_access,
    sanitize_secret_text,
)
from app.core.config import settings
from app.core.deps import get_device_uuid
from app.core.rate_limit import enforce_paid_rate_limit
from app.schemas.ephemeral_page import EphemeralPageRequest, EphemeralPageResponse
from app.services.byok_llm_client import ByokUpstreamError, complete_text
from app.services.ephemeral_page_service import process_ephemeral_pages

router = APIRouter(prefix="/api/v1/llm", tags=["LLM"])


@router.get("/status")
def llm_status(request: Request, device_uuid: str = Depends(get_device_uuid)) -> dict:
    return get_llm_fallback_status(request, device_uuid)


@router.post("/test-connection", dependencies=[Depends(enforce_paid_rate_limit)])
def test_connection(request: Request, device_uuid: str = Depends(get_device_uuid)) -> dict:
    config = require_byok_headers(request)
    result = {"protocol": config.protocol, "model": sanitize_secret_text(config.model, config.api_key)}
    start = time.monotonic()
    try:
        complete_text(config, system_prompt="Reply OK.", user_prompt="Ping", max_tokens=16,
                      temperature=0.0, timeout_sec=15.0)
        result["ok"] = True
    except ByokUpstreamError as exc:
        result.update(ok=False, error_code=exc.error_code, message=sanitize_secret_text(exc.message, config.api_key))
    result["latency_ms"] = int((time.monotonic() - start) * 1000)
    return result


@router.post("/ephemeral-page", response_model=EphemeralPageResponse,
             dependencies=[Depends(enforce_paid_rate_limit)])
def ephemeral_page_process(
    payload: EphemeralPageRequest, request: Request, device_uuid: str = Depends(get_device_uuid),
) -> EphemeralPageResponse:
    unavailable = "Platform AI model is not configured; provide BYOK credentials"
    byok = parse_byok_headers(request)
    if byok is None and settings.byok_platform_free_daily_quota > 0 and not settings.qwen_api_key.strip():
        raise HTTPException(status_code=503, detail=unavailable)
    access = resolve_generative_llm_access(request, device_uuid)
    config = access.byok or ByokLlmConfig(
        protocol="openai_chat",
        base_url=settings.qwen_compatible_base_url,
        api_key=settings.qwen_api_key,
        model=settings.qwen_text_model,
    )
    if not config.api_key.strip():
        raise HTTPException(status_code=503, detail=unavailable)
    try:
        return process_ephemeral_pages(config, payload)
    except ByokUpstreamError as exc:
        raise HTTPException(status_code=502, detail=sanitize_secret_text(exc.message, config.api_key)) from None
