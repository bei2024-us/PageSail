"""Sync adapters for request-scoped BYOK generation. Never forward provider errors."""

from collections.abc import Iterator
from contextlib import contextmanager
import json
from urllib.parse import urlsplit

import httpx

from app.core.byok import ByokLlmConfig, sanitize_secret_text
from app.core.config import settings


_MAX_NON_STREAM_RESPONSE_BYTES = 2 * 1024 * 1024


class ByokUpstreamError(Exception):
    def __init__(self, error_code: str = "byok_upstream_error", message: str = "模型服务请求失败"):
        self.error_code = error_code
        self.message = message
        super().__init__(message)


def _check_status(status: int) -> None:
    if 200 <= status < 300:
        return
    if status in (401, 403):
        raise ByokUpstreamError("byok_auth_error", "模型服务认证失败")
    if status == 429:
        raise ByokUpstreamError("byok_rate_limited", "模型服务请求过于频繁")
    if 300 <= status < 400:
        raise ByokUpstreamError("byok_redirect_blocked", "已阻止模型服务重定向")
    raise ByokUpstreamError()


def _endpoint(config: ByokLlmConfig) -> str:
    base = config.base_url.rstrip("/")
    suffix = {
        "openai_chat": "/chat/completions",
        "openai_responses": "/responses",
        "anthropic_messages": "/messages",
    }[config.protocol]
    if base.endswith(suffix):
        return base
    if config.protocol == "anthropic_messages" and not base.endswith("/v1"):
        base += "/v1"
    return base + suffix


@contextmanager
def _request(config, system, user, max_tokens, temperature, timeout, *, stream, enable_thinking: bool | None = None):
    headers = {"Content-Type": "application/json"}
    payload = {"model": config.model}
    if config.protocol == "anthropic_messages":
        headers.update({"x-api-key": config.api_key, "anthropic-version": "2023-06-01"})
    else:
        headers["Authorization"] = f"Bearer {config.api_key}"
    if config.protocol == "openai_responses":
        payload.update(instructions=system, input=user, max_output_tokens=max_tokens)
    else:
        messages = [{"role": "user", "content": user}]
        if config.protocol == "openai_chat":
            messages.insert(0, {"role": "system", "content": system})
        else:
            payload["system"] = system
        payload.update(messages=messages, max_tokens=max_tokens, temperature=temperature)
    if stream:
        payload["stream"] = True
    try:
        if enable_thinking is False and config.protocol == "openai_chat":
            host = urlsplit(config.base_url).hostname or ""
            if config.model.lower().startswith("qwen") or any(
                host == domain or host.endswith("." + domain)
                for domain in ("dashscope.aliyuncs.com", "qianwenaiapi.com")
            ):
                payload["enable_thinking"] = False
        with httpx.Client(
            timeout=httpx.Timeout(timeout, connect=min(float(timeout), 3.0)),
            follow_redirects=False,
            trust_env=settings.ai_trust_env_proxy,
        ) as client:
            with client.stream("POST", _endpoint(config), headers=headers, json=payload) as response:
                _check_status(response.status_code)
                yield response
    except (httpx.HTTPError, httpx.InvalidURL, OSError, ValueError, LookupError, TypeError, AttributeError):
        # No raw response, transport exception, or exception chain in diagnostics.
        raise ByokUpstreamError() from None


def _extract_text(protocol: str, body: dict) -> str:
    if protocol == "openai_chat":
        return body["choices"][0]["message"]["content"]
    if protocol == "openai_responses":
        if body.get("output_text"):
            return body["output_text"]
        return "".join(
            part["text"] for item in body["output"] for part in item.get("content", [])
            if part.get("type") in ("output_text", "text")
        )
    return "".join(part["text"] for part in body["content"] if part.get("type") == "text")


def complete_text(
    config: ByokLlmConfig, *, system_prompt: str, user_prompt: str,
    max_tokens: int = 120, temperature: float = 0.2, timeout_sec: float = 30.0,
    enable_thinking: bool | None = None,
) -> str:
    with _request(
        config, system_prompt, user_prompt, max_tokens, temperature, timeout_sec,
        stream=False, enable_thinking=enable_thinking,
    ) as response:
        body = bytearray()
        for chunk in response.iter_bytes():
            if len(body) + len(chunk) > _MAX_NON_STREAM_RESPONSE_BYTES:
                raise ByokUpstreamError("byok_response_too_large")
            body.extend(chunk)
        text = _extract_text(config.protocol, json.loads(body))
        if not isinstance(text, str) or not text.strip():
            raise ByokUpstreamError()
        return sanitize_secret_text(text.strip(), config.api_key)


def _deltas(response: httpx.Response, protocol: str) -> Iterator[str]:
    completed = False
    for line in response.iter_lines():
        if not line.startswith("data:"):
            continue
        data = line[5:].strip()
        if data == "[DONE]":
            if protocol in ("openai_chat", "openai_responses"):
                completed = True
                break
            continue
        if not data:
            continue
        event = json.loads(data)
        kind = event.get("type")
        if kind in ("error", "response.failed", "response.error") or event.get("error"):
            raise ByokUpstreamError()
        if ((protocol == "openai_responses" and kind == "response.completed")
                or (protocol == "anthropic_messages" and kind == "message_stop")):
            completed = True
            break
        if protocol == "openai_chat" and event.get("choices"):
            choice = event["choices"][0]
            reason = choice.get("finish_reason")
            if isinstance(reason, str) and reason.strip():
                completed = True
            text = (choice.get("delta") or {}).get("content")
        elif protocol == "openai_responses" and kind == "response.output_text.delta":
            text = event["delta"]
        elif protocol == "anthropic_messages" and kind == "content_block_delta":
            delta = event["delta"]
            text = delta.get("text") if delta.get("type") == "text_delta" else None
        else:
            continue
        if text:
            if not isinstance(text, str):
                raise ByokUpstreamError()
            yield text
    if not completed:
        raise ByokUpstreamError("byok_stream_truncated", "模型输出中途中断，请重试")


def stream_text_completion(
    config: ByokLlmConfig, *, system_prompt: str, user_prompt: str,
    max_tokens: int = 340, temperature: float = 0.25, timeout_sec: float = 30.0,
    enable_thinking: bool | None = None,
) -> Iterator[str]:
    secret = config.api_key
    pending = ""
    with _request(
        config, system_prompt, user_prompt, max_tokens, temperature, timeout_sec,
        stream=True, enable_thinking=enable_thinking,
    ) as response:
        for delta in _deltas(response, config.protocol):
            text = sanitize_secret_text(pending + delta, secret)
            # Hold only a possible key prefix across SSE boundaries.
            size = min(len(secret) - 1, len(text))
            while size and not text.endswith(secret[:size]):
                size -= 1
            pending = text[len(text) - size:]
            if len(text) > size:
                yield text[:len(text) - size]
        if pending:
            yield pending
