"""Unified fail-loud LLM adapter for Podcast & Mind Sync V2.

Routes requests using the same BYOK-first + platform-fallback policy as Reader QA
(`app.core.byok.resolve_generative_llm_access`). Never falls back to deterministic templates.
"""

from __future__ import annotations

from dataclasses import dataclass
import json
import logging
import re
from typing import Any, Callable, Literal

from fastapi import HTTPException, Request

from app.core.byok import (
    ByokLlmConfig,
    resolve_generative_llm_access,
    sanitize_secret_text,
)
from app.core.config import settings
from app.services.byok_llm_client import ByokUpstreamError, complete_text

logger = logging.getLogger(__name__)

PodcastLlmProviderKind = Literal["byok", "platform"]


class PodcastLlmError(Exception):
    """Structured fail-loud error raised when podcast LLM planning/digest cannot run."""

    def __init__(
        self,
        error_code: str,
        user_message: str,
        *,
        status_code: int = 502,
        repair_hint: str = "",
    ) -> None:
        self.error_code = error_code
        self.user_message = user_message
        self.status_code = status_code
        self.repair_hint = repair_hint
        super().__init__(user_message)


@dataclass(frozen=True, repr=False)
class ResolvedPodcastLlm:
    byok: ByokLlmConfig | None
    provider_kind: PodcastLlmProviderKind
    model_label: str
    free_quota_remaining: int | None = None

    def __repr__(self) -> str:
        return (
            f"ResolvedPodcastLlm(provider_kind={self.provider_kind!r}, "
            f"model_label={self.model_label!r})"
        )


def _http_exc_to_podcast_error(exc: HTTPException) -> PodcastLlmError:
    detail = exc.detail
    if isinstance(detail, dict):
        code = str(detail.get("code") or "llm_unavailable")
        message = str(detail.get("message") or "大模型服务暂不可用")
    else:
        code = "llm_unavailable" if exc.status_code >= 500 else "byok_required"
        message = str(detail or "大模型服务暂不可用")
    return PodcastLlmError(code, message, status_code=exc.status_code)


def resolve_podcast_llm_for_request(
    request: Request,
    device_uuid: str,
) -> ResolvedPodcastLlm:
    """Resolve BYOK or platform LLM access; raise PodcastLlmError if unavailable."""
    try:
        access = resolve_generative_llm_access(request, device_uuid)
    except HTTPException as exc:
        raise _http_exc_to_podcast_error(exc) from exc

    if access.byok is not None:
        return ResolvedPodcastLlm(
            byok=access.byok,
            provider_kind="byok",
            model_label=access.byok.model,
            free_quota_remaining=None,
        )
    return ResolvedPodcastLlm(
        byok=None,
        provider_kind="platform",
        model_label=settings.qwen_text_model,
        free_quota_remaining=access.free_quota_remaining,
    )


def resolve_podcast_llm_optional(
    request: Request,
    device_uuid: str,
) -> ResolvedPodcastLlm | None:
    """Best-effort LLM resolver for silent auto-trigger flows.

    Returns None without raising when BYOK is missing and platform fallback is
    disabled, unconfigured, or exhausted.
    """
    try:
        return resolve_podcast_llm_for_request(request, device_uuid)
    except PodcastLlmError as exc:
        if exc.status_code in (400, 403, 429, 503):
            logger.info("Optional podcast LLM unavailable (%s); skipping", exc.error_code)
            return None
        raise


def complete_podcast_llm_text(
    resolved: ResolvedPodcastLlm,
    *,
    system_prompt: str,
    user_prompt: str,
    max_tokens: int = 1800,
    temperature: float = 0.35,
    timeout_sec: float = 45.0,
    byok_complete_fn: Callable[..., str] = complete_text,
) -> str:
    """Invoke the resolved LLM (BYOK or platform Qwen) with secret sanitization."""
    if resolved.byok is not None:
        config = resolved.byok
        secret_to_redact = config.api_key
    else:
        api_key = (settings.qwen_api_key or "").strip()
        if not api_key:
            raise PodcastLlmError(
                "llm_unavailable",
                "服务端模型未配置，请在设置中填写自带模型（BYOK）API Key",
                status_code=503,
            )
        config = ByokLlmConfig(
            protocol="openai_chat",
            base_url=settings.qwen_compatible_base_url,
            api_key=api_key,
            model=settings.qwen_text_model,
        )
        secret_to_redact = api_key

    try:
        output = byok_complete_fn(
            config,
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            max_tokens=max_tokens,
            temperature=temperature,
            timeout_sec=timeout_sec,
            enable_thinking=False,
        )
    except ByokUpstreamError as exc:
        safe_msg = sanitize_secret_text(exc.message, secret_to_redact)
        status_code = 429 if exc.error_code == "byok_rate_limited" else 502
        raise PodcastLlmError(exc.error_code, safe_msg, status_code=status_code) from None
    except PodcastLlmError:
        raise
    except Exception:
        logger.warning(
            "Podcast LLM call failed (provider=%s, model=%s)",
            resolved.provider_kind,
            resolved.model_label,
            exc_info=True,
        )
        raise PodcastLlmError(
            "llm_upstream_error",
            "模型服务调用失败，请稍后重试",
            status_code=502,
        ) from None

    if not isinstance(output, str) or not output.strip():
        raise PodcastLlmError(
            "llm_invalid_output",
            "模型返回内容为空，请稍后重试",
            status_code=502,
        )
    return sanitize_secret_text(output.strip(), secret_to_redact)


def extract_json_object(raw_text: str) -> dict[str, Any] | None:
    """Parse a JSON object from raw or markdown-fenced LLM output."""
    text = (raw_text or "").strip()
    if not text:
        return None
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
        text = re.sub(r"\s*```$", "", text)
    try:
        parsed = json.loads(text)
        return parsed if isinstance(parsed, dict) else None
    except json.JSONDecodeError:
        start = text.find("{")
        end = text.rfind("}")
        if start == -1 or end <= start:
            return None
        try:
            parsed = json.loads(text[start : end + 1])
            return parsed if isinstance(parsed, dict) else None
        except json.JSONDecodeError:
            return None
