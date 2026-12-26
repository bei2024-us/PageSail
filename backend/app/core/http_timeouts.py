"""Shared timeout construction for upstream HTTP calls."""

from __future__ import annotations

import time

import httpx


def upstream_timeout(
    read: float,
    *,
    connect: float | None = None,
    write: float | None = None,
    pool: float | None = None,
) -> httpx.Timeout:
    safe_read = max(1.0, float(read))
    safe_connect = min(safe_read, 3.0 if connect is None else max(0.5, float(connect)))
    safe_write = min(safe_read, 10.0 if write is None else max(1.0, float(write)))
    safe_pool = min(safe_read, 5.0 if pool is None else max(1.0, float(pool)))
    return httpx.Timeout(
        connect=safe_connect,
        read=safe_read,
        write=safe_write,
        pool=safe_pool,
    )


def remaining_timeout(
    deadline: float,
    default_read: float,
    *,
    min_read: float = 1.0,
) -> httpx.Timeout | None:
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        return None
    return upstream_timeout(min(float(default_read), max(float(min_read), remaining)))


def read_limited_bytes(
    response: httpx.Response,
    *,
    max_bytes: int,
    label: str = "Upstream response",
) -> bytes:
    content_length = response.headers.get("content-length")
    if content_length:
        try:
            declared = int(content_length)
        except ValueError:
            declared = None
        if declared is not None and declared > max_bytes:
            raise ValueError(f"{label} exceeds {max_bytes} bytes")

    buf = bytearray()
    for chunk in response.iter_bytes():
        buf.extend(chunk)
        if len(buf) > max_bytes:
            raise ValueError(f"{label} exceeds {max_bytes} bytes")
    return bytes(buf)
