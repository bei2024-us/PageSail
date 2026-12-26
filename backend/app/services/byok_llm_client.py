"""Request-scoped BYOK generation with bounded, cancellable streams."""

from __future__ import annotations

from collections.abc import AsyncIterator, Iterator
from contextlib import contextmanager
import asyncio
import codecs
import json
import time
from urllib.parse import urlsplit

import httpx

from app.core.byok import ByokLlmConfig, sanitize_secret_text
from app.core.config import settings
from app.core.http_timeouts import read_limited_bytes, upstream_timeout

_MAX_NON_STREAM_RESPONSE_BYTES = 2 * 1024 * 1024
_MAX_STREAM_RESPONSE_BYTES = 256 * 1024
_MAX_STREAM_DURATION_SEC = 120.0
_MAX_SSE_LINE_BYTES = 128 * 1024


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


def _build_request_args(
    config, system, user, max_tokens, temperature, *, stream,
    enable_thinking: bool | None = None,
) -> tuple[dict[str, str], dict]:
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
    if enable_thinking is False and config.protocol == "openai_chat":
        host = urlsplit(config.base_url).hostname or ""
        if config.model.lower().startswith("qwen") or any(
            host == domain or host.endswith("." + domain)
            for domain in ("dashscope.aliyuncs.com", "qianwenaiapi.com")
        ):
            payload["enable_thinking"] = False
    return headers, payload


@contextmanager
def _request(config, system, user, max_tokens, temperature, timeout, *, stream, enable_thinking: bool | None = None):
    headers, payload = _build_request_args(
        config, system, user, max_tokens, temperature,
        stream=stream, enable_thinking=enable_thinking,
    )
    try:
        with httpx.Client(
            timeout=upstream_timeout(timeout),
            follow_redirects=False,
            trust_env=settings.ai_trust_env_proxy,
        ) as client:
            with client.stream("POST", _endpoint(config), headers=headers, json=payload) as response:
                _check_status(response.status_code)
                yield response
    except ByokUpstreamError:
        raise
    except (httpx.HTTPError, httpx.InvalidURL, OSError, ValueError, LookupError, TypeError, AttributeError):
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
        try:
            body = read_limited_bytes(response, max_bytes=_MAX_NON_STREAM_RESPONSE_BYTES, label="模型响应")
        except ValueError:
            raise ByokUpstreamError("byok_response_too_large", "模型响应过大") from None
        try:
            text = _extract_text(config.protocol, json.loads(body))
        except (KeyError, IndexError, TypeError, ValueError, json.JSONDecodeError):
            raise ByokUpstreamError() from None
        if not isinstance(text, str) or not text.strip():
            raise ByokUpstreamError()
        return sanitize_secret_text(text.strip(), config.api_key)


def _parse_sse_line(line: str, protocol: str) -> tuple[str | None, bool]:
    if not line.startswith("data:"):
        return None, False
    data = line[5:].strip()
    if data == "[DONE]":
        return None, protocol in ("openai_chat", "openai_responses")
    if not data:
        return None, False
    try:
        event = json.loads(data)
    except (TypeError, ValueError):
        raise ByokUpstreamError() from None
    if not isinstance(event, dict):
        raise ByokUpstreamError()
    kind = event.get("type")
    if kind in ("error", "response.failed", "response.error") or event.get("error"):
        raise ByokUpstreamError()
    if ((protocol == "openai_responses" and kind == "response.completed")
            or (protocol == "anthropic_messages" and kind == "message_stop")):
        return None, True
    text = None
    completed = False
    if protocol == "openai_chat" and event.get("choices"):
        choice = event["choices"][0]
        reason = choice.get("finish_reason")
        completed = isinstance(reason, str) and bool(reason.strip())
        text = (choice.get("delta") or {}).get("content")
    elif protocol == "openai_responses" and kind == "response.output_text.delta":
        text = event.get("delta")
    elif protocol == "anthropic_messages" and kind == "content_block_delta":
        delta = event.get("delta")
        text = delta.get("text") if isinstance(delta, dict) and delta.get("type") == "text_delta" else None
    if text is not None and not isinstance(text, str):
        raise ByokUpstreamError()
    return text or None, completed


def _iter_sse_lines(
    response: httpx.Response,
    *,
    max_wire_bytes: int,
    max_duration_sec: float,
) -> Iterator[str]:
    decoder = codecs.getincrementaldecoder("utf-8")("replace")
    line_parts: list[str] = []
    line_bytes = 0
    wire_bytes = 0
    skip_lf = False
    started_at = time.monotonic()

    def finish_line() -> str:
        nonlocal decoder, line_bytes, line_parts
        line = "".join(line_parts) + decoder.decode(b"", final=True)
        decoder = codecs.getincrementaldecoder("utf-8")("replace")
        line_parts = []
        line_bytes = 0
        return line

    for raw_chunk in response.iter_bytes():
        if time.monotonic() - started_at > max_duration_sec:
            raise ByokUpstreamError("byok_stream_timeout", "模型响应超时，请重试")
        wire_bytes += len(raw_chunk)
        if wire_bytes > max_wire_bytes:
            raise ByokUpstreamError("byok_response_too_large", "模型响应过大")
        for byte in raw_chunk:
            if skip_lf:
                skip_lf = False
                if byte == 0x0A:
                    continue
            if byte == 0x0A:
                yield finish_line()
            elif byte == 0x0D:
                skip_lf = True
                yield finish_line()
            else:
                line_bytes += 1
                if line_bytes > _MAX_SSE_LINE_BYTES:
                    raise ByokUpstreamError("byok_response_too_large", "模型响应过大")
                decoded = decoder.decode(bytes((byte,)), final=False)
                if decoded:
                    line_parts.append(decoded)
    if skip_lf:
        yield finish_line()
    elif line_bytes or line_parts:
        yield finish_line()


async def _aiter_sse_lines(
    response: httpx.Response,
    *,
    max_wire_bytes: int,
    max_duration_sec: float,
) -> AsyncIterator[str]:
    decoder = codecs.getincrementaldecoder("utf-8")("replace")
    line_parts: list[str] = []
    line_bytes = 0
    wire_bytes = 0
    skip_lf = False
    started_at = time.monotonic()

    def finish_line() -> str:
        nonlocal decoder, line_bytes, line_parts
        line = "".join(line_parts) + decoder.decode(b"", final=True)
        decoder = codecs.getincrementaldecoder("utf-8")("replace")
        line_parts = []
        line_bytes = 0
        return line

    async for raw_chunk in response.aiter_bytes():
        if time.monotonic() - started_at > max_duration_sec:
            raise ByokUpstreamError("byok_stream_timeout", "模型响应超时，请重试")
        wire_bytes += len(raw_chunk)
        if wire_bytes > max_wire_bytes:
            raise ByokUpstreamError("byok_response_too_large", "模型响应过大")
        for byte in raw_chunk:
            if skip_lf:
                skip_lf = False
                if byte == 0x0A:
                    continue
            if byte == 0x0A:
                yield finish_line()
            elif byte == 0x0D:
                skip_lf = True
                yield finish_line()
            else:
                line_bytes += 1
                if line_bytes > _MAX_SSE_LINE_BYTES:
                    raise ByokUpstreamError("byok_response_too_large", "模型响应过大")
                decoded = decoder.decode(bytes((byte,)), final=False)
                if decoded:
                    line_parts.append(decoded)
    if skip_lf:
        yield finish_line()
    elif line_bytes or line_parts:
        yield finish_line()


def _deltas(
    response: httpx.Response,
    protocol: str,
    *,
    max_wire_bytes: int | None = None,
    max_duration_sec: float = _MAX_STREAM_DURATION_SEC,
) -> Iterator[str]:
    completed = False
    wire_limit = _MAX_STREAM_RESPONSE_BYTES * 8 if max_wire_bytes is None else max_wire_bytes
    for line in _iter_sse_lines(
        response,
        max_wire_bytes=wire_limit,
        max_duration_sec=max_duration_sec,
    ):
        text, line_completed = _parse_sse_line(line, protocol)
        completed = completed or line_completed
        if text:
            yield text
        if completed:
            break
    if not completed:
        raise ByokUpstreamError("byok_stream_truncated", "模型输出中途中断，请重试")


def _redact_stream_delta(pending: str, delta: str, secret: str) -> tuple[str, str]:
    text = sanitize_secret_text(pending + delta, secret)
    size = min(max(0, len(secret) - 1), len(text))
    while size and not text.endswith(secret[:size]):
        size -= 1
    return text[:len(text) - size], text[len(text) - size:]


def _stream_limit_error(started_at: float, total_bytes: int, *, max_bytes: int, max_duration_sec: float):
    if time.monotonic() - started_at > max_duration_sec:
        return ByokUpstreamError("byok_stream_timeout", "模型响应超时，请重试")
    if total_bytes > max_bytes:
        return ByokUpstreamError("byok_response_too_large", "模型响应过大")
    return None


def stream_text_completion(
    config: ByokLlmConfig, *, system_prompt: str, user_prompt: str,
    max_tokens: int = 340, temperature: float = 0.25, timeout_sec: float = 30.0,
    enable_thinking: bool | None = None,
    max_bytes: int = _MAX_STREAM_RESPONSE_BYTES,
    max_duration_sec: float = _MAX_STREAM_DURATION_SEC,
) -> Iterator[str]:
    secret = config.api_key
    pending = ""
    started_at = time.monotonic()
    total_bytes = 0
    max_wire_bytes = max(int(max_bytes) * 8, 1024 * 1024)
    with _request(
        config, system_prompt, user_prompt, max_tokens, temperature, timeout_sec,
        stream=True, enable_thinking=enable_thinking,
    ) as response:
        for delta in _deltas(
            response,
            config.protocol,
            max_wire_bytes=max_wire_bytes,
            max_duration_sec=max_duration_sec,
        ):
            total_bytes += len(delta.encode("utf-8"))
            error = _stream_limit_error(
                started_at, total_bytes, max_bytes=max_bytes, max_duration_sec=max_duration_sec,
            )
            if error:
                raise error
            text, pending = _redact_stream_delta(pending, delta, secret)
            if text:
                yield text
        if pending:
            yield pending


async def astream_text_completion(
    config: ByokLlmConfig, *, system_prompt: str, user_prompt: str,
    max_tokens: int = 340, temperature: float = 0.25, timeout_sec: float = 30.0,
    enable_thinking: bool | None = None,
    max_bytes: int = _MAX_STREAM_RESPONSE_BYTES,
    max_duration_sec: float = _MAX_STREAM_DURATION_SEC,
) -> AsyncIterator[str]:
    headers, payload = _build_request_args(
        config, system_prompt, user_prompt, max_tokens, temperature,
        stream=True, enable_thinking=enable_thinking,
    )
    started_at = time.monotonic()
    total_bytes = 0
    pending = ""
    max_wire_bytes = max(int(max_bytes) * 8, 1024 * 1024)
    try:
        async with httpx.AsyncClient(
            timeout=upstream_timeout(timeout_sec),
            follow_redirects=False,
            trust_env=settings.ai_trust_env_proxy,
        ) as client:
            async with client.stream("POST", _endpoint(config), headers=headers, json=payload) as response:
                _check_status(response.status_code)
                completed = False
                async for line in _aiter_sse_lines(
                    response,
                    max_wire_bytes=max_wire_bytes,
                    max_duration_sec=max_duration_sec,
                ):
                    text, line_completed = _parse_sse_line(line, config.protocol)
                    completed = completed or line_completed
                    if text:
                        total_bytes += len(text.encode("utf-8"))
                        if total_bytes > max_bytes:
                            raise ByokUpstreamError("byok_response_too_large", "模型响应过大")
                        redacted, pending = _redact_stream_delta(pending, text, config.api_key)
                        if redacted:
                            yield redacted
                    if completed:
                        break
                if not completed:
                    raise ByokUpstreamError("byok_stream_truncated", "模型输出中途中断，请重试")
                if pending:
                    yield pending
    except asyncio.CancelledError:
        raise
    except ByokUpstreamError:
        raise
    except (httpx.HTTPError, httpx.InvalidURL, OSError, ValueError, LookupError, TypeError, AttributeError):
        raise ByokUpstreamError() from None
