"""Device-scoped platform quota and BYOK diagnostics."""

import time

from fastapi import APIRouter, Depends, Request

from app.core.byok import get_llm_fallback_status, require_byok_headers, sanitize_secret_text
from app.core.deps import get_device_uuid
from app.core.rate_limit import enforce_paid_rate_limit
from app.services.byok_llm_client import ByokUpstreamError, complete_text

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
