"""Security helpers for untrusted URLs, uploads, and device-bound requests."""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import logging
import functools
import re
import socket
import anyio
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urljoin, urlparse

import httpx
from fastapi import HTTPException, UploadFile

from app.core.http_timeouts import upstream_timeout

logger = logging.getLogger(__name__)

_MAX_REDIRECTS = 5
_READ_CHUNK_SIZE = 1024 * 1024
_DEVICE_SECRET_RE = re.compile(r"^[A-Za-z0-9._~+-]{32,256}$")
_FAKE_IP_DNS_NETWORKS = (ipaddress.ip_network("198.18.0.0/15"),)


@dataclass(frozen=True)
class ValidatedUpload:
    path: Path
    size_bytes: int
    head: bytes


@dataclass(frozen=True)
class AsyncPublicStream:
    client: httpx.AsyncClient
    response: httpx.Response
    final_url: str


def parse_allowed_hosts(raw_hosts: str | None) -> set[str]:
    return {
        host.strip().lower()
        for host in (raw_hosts or "").split(",")
        if host.strip()
    }


def ensure_device_secret(value: str | None) -> str:
    secret = (value or "").strip()
    if not _DEVICE_SECRET_RE.fullmatch(secret):
        raise HTTPException(status_code=401, detail="Invalid X-Device-Secret header")
    return secret


def hash_device_secret(device_uuid: str, secret: str) -> str:
    return hashlib.sha256(f"{device_uuid}:{secret}".encode("utf-8")).hexdigest()


def verify_device_secret_hash(device_uuid: str, secret: str, expected_hash: str | None) -> bool:
    if not expected_hash:
        return False
    return hmac.compare_digest(hash_device_secret(device_uuid, secret), str(expected_hash))


def _normalize_hostname(hostname: str | None) -> str:
    host = (hostname or "").strip().strip("[]").lower()
    if not host:
        raise HTTPException(status_code=400, detail="URL host is required")
    try:
        return host.encode("idna").decode("ascii")
    except UnicodeError:
        raise HTTPException(status_code=400, detail="Invalid URL host")


def _host_matches_allowlist(hostname: str, allowed_hosts: set[str]) -> bool:
    if not allowed_hosts:
        return True
    for allowed in allowed_hosts:
        normalized_allowed = allowed.strip().lower()
        if not normalized_allowed:
            continue
        if normalized_allowed.startswith("*."):
            suffix = normalized_allowed[1:]
            if hostname.endswith(suffix) and hostname != suffix.lstrip("."):
                return True
            continue
        if hostname == normalized_allowed:
            return True
    return False


def _is_blocked_ip(ip: ipaddress._BaseAddress) -> bool:
    return (
        ip.is_loopback
        or ip.is_private
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


def _is_fake_ip_dns_address(ip: ipaddress._BaseAddress) -> bool:
    return any(ip in network for network in _FAKE_IP_DNS_NETWORKS)


def _resolve_public_host(hostname: str) -> None:
    if hostname in {"localhost", "localhost.localdomain"} or hostname.endswith(".localhost"):
        raise HTTPException(status_code=400, detail="Localhost URLs are not allowed")

    try:
        ip = ipaddress.ip_address(hostname)
    except ValueError:
        ip = None

    if ip is not None:
        if _is_blocked_ip(ip):
            raise HTTPException(status_code=400, detail="Private or local network URLs are not allowed")
        return

    try:
        infos = socket.getaddrinfo(hostname, None, type=socket.SOCK_STREAM)
    except socket.gaierror:
        raise HTTPException(status_code=400, detail="URL host cannot be resolved")

    resolved_ips = {info[4][0] for info in infos if info[4]}
    if not resolved_ips:
        raise HTTPException(status_code=400, detail="URL host cannot be resolved")

    for raw_ip in resolved_ips:
        try:
            resolved_ip = ipaddress.ip_address(raw_ip)
        except ValueError:
            raise HTTPException(status_code=400, detail="URL host resolved to an invalid address")
        from app.core.config import settings
        # Some local dev/mobile networks use RFC 2544 fake-IP DNS (198.18.0.0/15)
        # for public domains. Gate this exception behind explicit dev config.
        if _is_blocked_ip(resolved_ip) and not (settings.allow_fake_ip_dns and _is_fake_ip_dns_address(resolved_ip)):
            raise HTTPException(status_code=400, detail="Private or local network URLs are not allowed")


def validate_public_http_url(
    raw_url: str,
    *,
    allowed_hosts: set[str] | None = None,
    allow_http: bool = True,
) -> str:
    url = raw_url.strip()
    if not url:
        raise HTTPException(status_code=400, detail="URL is required")

    parsed = urlparse(url)
    allowed_schemes = {"https", "http"} if allow_http else {"https"}
    if parsed.scheme.lower() not in allowed_schemes or not parsed.netloc:
        raise HTTPException(status_code=400, detail="Only http/https URLs are supported")
    if parsed.username or parsed.password:
        raise HTTPException(status_code=400, detail="URLs with embedded credentials are not allowed")

    hostname = _normalize_hostname(parsed.hostname)
    if not _host_matches_allowlist(hostname, allowed_hosts or set()):
        raise HTTPException(status_code=400, detail="URL host is not allowed")
    _resolve_public_host(hostname)
    return url


def validate_redirect_url(
    current_url: str,
    location: str | None,
    *,
    allowed_hosts: set[str] | None = None,
    allow_http: bool = True,
) -> str:
    if not location:
        raise HTTPException(status_code=400, detail="Redirect target is missing")
    return validate_public_http_url(
        urljoin(current_url, location),
        allowed_hosts=allowed_hosts,
        allow_http=allow_http,
    )


async def async_validate_public_http_url(
    raw_url: str,
    *,
    allowed_hosts: set[str] | None = None,
    allow_http: bool = True,
) -> str:
    return await anyio.to_thread.run_sync(
        functools.partial(
            validate_public_http_url,
            raw_url, allowed_hosts=allowed_hosts, allow_http=allow_http,
        ),
    )


async def async_validate_redirect_url(
    current_url: str,
    location: str | None,
    *,
    allowed_hosts: set[str] | None = None,
    allow_http: bool = True,
) -> str:
    return await anyio.to_thread.run_sync(
        functools.partial(
            validate_redirect_url,
            current_url, location, allowed_hosts=allowed_hosts, allow_http=allow_http,
        ),
    )


def _assert_response_size(headers: httpx.Headers, *, max_bytes: int) -> None:
    content_length = headers.get("content-length")
    if not content_length:
        return
    try:
        parsed = int(content_length)
    except ValueError:
        return
    if parsed > max_bytes:
        raise HTTPException(status_code=413, detail="Remote response is too large")


def fetch_public_text(
    url: str,
    *,
    headers: dict[str, str] | None = None,
    max_bytes: int,
    allowed_hosts: set[str] | None = None,
    timeout: httpx.Timeout | None = None,
) -> str:
    current_url = validate_public_http_url(url, allowed_hosts=allowed_hosts)
    request_headers = headers or {}
    last_response: httpx.Response | None = None

    with httpx.Client(
        timeout=timeout or upstream_timeout(60.0),
        follow_redirects=False,
        trust_env=False,
    ) as client:
        for _ in range(_MAX_REDIRECTS + 1):
            with client.stream("GET", current_url, headers=request_headers) as response:
                last_response = response
                if response.is_redirect:
                    current_url = validate_redirect_url(
                        current_url,
                        response.headers.get("location"),
                        allowed_hosts=allowed_hosts,
                    )
                    continue
                response.raise_for_status()
                _assert_response_size(response.headers, max_bytes=max_bytes)
                chunks: list[bytes] = []
                total = 0
                for chunk in response.iter_bytes():
                    if not chunk:
                        continue
                    total += len(chunk)
                    if total > max_bytes:
                        raise HTTPException(status_code=413, detail="Remote response is too large")
                    chunks.append(chunk)
                encoding = response.encoding or "utf-8"
                return b"".join(chunks).decode(encoding, errors="replace")

    if last_response is not None and last_response.is_redirect:
        raise HTTPException(status_code=400, detail="Too many redirects")
    raise HTTPException(status_code=502, detail="Remote response fetch failed")


async def open_public_stream(
    url: str,
    *,
    headers: dict[str, str] | None = None,
    allowed_hosts: set[str] | None = None,
    timeout: httpx.Timeout | None = None,
) -> AsyncPublicStream:
    current_url = await async_validate_public_http_url(url, allowed_hosts=allowed_hosts)
    client = httpx.AsyncClient(
        timeout=timeout or upstream_timeout(90.0),
        follow_redirects=False,
        trust_env=False,
    )
    response: httpx.Response | None = None
    try:
        for _ in range(_MAX_REDIRECTS + 1):
            request = client.build_request("GET", current_url, headers=headers or {})
            response = await client.send(request, stream=True)
            if response.is_redirect:
                try:
                    current_url = await async_validate_redirect_url(
                        current_url,
                        response.headers.get("location"),
                        allowed_hosts=allowed_hosts,
                    )
                finally:
                    await response.aclose()
                continue
            return AsyncPublicStream(client=client, response=response, final_url=current_url)
        raise HTTPException(status_code=400, detail="Too many redirects")
    except BaseException:
        with anyio.CancelScope(shield=True):
            if response is not None:
                try:
                    await response.aclose()
                except (Exception, BaseException):
                    pass
            try:
                await client.aclose()
            except (Exception, BaseException):
                pass
        raise


async def iter_limited_stream(stream: AsyncPublicStream, *, max_bytes: int):
    total = 0
    try:
        async for chunk in stream.response.aiter_bytes():
            if not chunk:
                continue
            total += len(chunk)
            if total > max_bytes:
                logger.warning("Aborting remote stream after response size exceeded max_bytes=%s", max_bytes)
                break
            yield chunk
    finally:
        with anyio.CancelScope(shield=True):
            try:
                await stream.response.aclose()
            finally:
                try:
                    await stream.client.aclose()
                except (Exception, BaseException):
                    pass


async def read_upload_to_temp(
    file: UploadFile,
    *,
    suffix: str,
    max_bytes: int,
) -> ValidatedUpload:
    import anyio
    import tempfile

    total = 0
    head = bytearray()
    tmp_path: Path | None = None
    tmp_file = None
    try:
        def _open_temp():
            f = tempfile.NamedTemporaryFile(suffix=suffix, delete=False)
            return f, Path(f.name)

        tmp_file, tmp_path = await anyio.to_thread.run_sync(_open_temp)
        while True:
            chunk = await file.read(_READ_CHUNK_SIZE)
            if not chunk:
                break
            total += len(chunk)
            if total > max_bytes:
                raise HTTPException(status_code=413, detail="Uploaded file is too large")
            if len(head) < 512:
                head.extend(chunk[: 512 - len(head)])
            await anyio.to_thread.run_sync(tmp_file.write, chunk)
        await anyio.to_thread.run_sync(tmp_file.close)
        tmp_file = None
    except BaseException:
        if tmp_file is not None:
            try:
                await anyio.to_thread.run_sync(tmp_file.close)
            except Exception:
                pass
        if tmp_path is not None:
            await anyio.to_thread.run_sync(lambda: tmp_path.unlink(missing_ok=True))
        raise

    if total <= 0:
        if tmp_path is not None:
            await anyio.to_thread.run_sync(lambda: tmp_path.unlink(missing_ok=True))
        raise HTTPException(status_code=400, detail="Uploaded file is empty")
    return ValidatedUpload(path=tmp_path, size_bytes=total, head=bytes(head))
