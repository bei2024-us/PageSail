"""Quest 7.1 MinerU precise parse service."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
import re
import subprocess
import tempfile
import time
import os
from urllib.parse import quote, urlparse
import uuid
import zipfile

import httpx

from app.core.config import settings
from app.core.http_timeouts import remaining_timeout, upstream_timeout

_SINGLE_TASK_ENDPOINT = "/v4/extract/task"
_SINGLE_TASK_RESULT_ENDPOINT = "/v4/extract/task/{task_id}"
_LOCAL_BATCH_UPLOAD_ENDPOINT = "/v4/file-urls/batch"
_LOCAL_BATCH_RESULT_ENDPOINT = "/v4/extract-results/batch/{batch_id}"

_SUPPORTED_LOCAL_SUFFIXES = {
    ".pdf",
    ".doc",
    ".docx",
    ".ppt",
    ".pptx",
    ".png",
    ".jpg",
    ".jpeg",
    ".jp2",
    ".webp",
    ".gif",
    ".bmp",
    ".html",
}
_MAX_ZIP_COMPRESSED_BYTES = 100 * 1024 * 1024
_MAX_ZIP_UNCOMPRESSED_BYTES = 250 * 1024 * 1024
_MAX_ZIP_MEMBER_BYTES = 50 * 1024 * 1024
_MAX_ZIP_MEMBER_COUNT = 2000


@dataclass(slots=True)
class MinerUTaskResult:
    source: str
    mode: str
    data_id: str
    markdown: str
    task_id: str | None = None
    batch_id: str | None = None
    state: str = "done"
    full_zip_url: str | None = None
    trace_id: str | None = None
    cached_zip_path: Path | None = None

    def cleanup_cached_zip(self) -> None:
        if self.cached_zip_path is not None:
            self.cached_zip_path.unlink(missing_ok=True)
            self.cached_zip_path = None


class MinerUParseError(RuntimeError):
    """Raised when MinerU API parsing fails."""


def normalize_mineru_markdown(markdown_text: str) -> str:
    normalized = markdown_text.replace("\r\n", "\n").replace("\r", "\n")
    normalized = normalized.replace("\x00", "").strip()
    lines = [line.rstrip() for line in normalized.splitlines()]

    cleaned_lines: list[str] = []
    previous_blank = False
    for raw_line in lines:
        line = raw_line.replace("\t", "    ")
        is_blank = not line.strip()
        if is_blank:
            if previous_blank:
                continue
            cleaned_lines.append("")
            previous_blank = True
            continue
        cleaned_lines.append(line)
        previous_blank = False

    cleaned = "\n".join(cleaned_lines).strip()
    if not cleaned:
        raise MinerUParseError("MinerU normalized Markdown is empty")
    return cleaned


_PDF_BROKEN_WORD_RE = re.compile(
    r"\b([A-Za-z]{3,})-(ARY|FORM|MIZERS?|TION|SION|MENT|NESS|ABLE|IBLE|ICAL|ING|IZED|IZING|ERS?|ORS?|ITY|AL|IVE)\b",
    re.IGNORECASE,
)
_PDF_BARE_DATE_RE = re.compile(
    r"^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{1,2},?\s+\d{4}$",
    re.IGNORECASE,
)
_URL_LINE_RE = re.compile(r"https?://", re.IGNORECASE)
_LEADING_PUNCT_RE = re.compile(r"^[:—–\-,;.]")


def _dehyphenate_broken_title(title: str) -> str:
    """Conservatively rejoin PDF line-wrap hyphenation while preserving real compounds (A-MEM, SELF-EVOLUTION)."""
    def _join(match: re.Match[str]) -> str:
        left, right = match.group(1), match.group(2)
        if left.isupper() and right.isupper():
            return f"{left}{right}"
        if left[0].isupper() and right.islower():
            return f"{left}{right}"
        if left.islower() and right.islower():
            return f"{left}{right}"
        return match.group(0)

    return _PDF_BROKEN_WORD_RE.sub(_join, title)


def extract_title_from_markdown(markdown_text: str, fallback_title: str) -> str:
    non_empty_seen = 0
    for line in markdown_text.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        non_empty_seen += 1
        if stripped.startswith("# "):
            title = stripped[2:].strip()
            if (
                title
                and not title.startswith("\\")
                and not _PDF_BARE_DATE_RE.fullmatch(title)
                and not _URL_LINE_RE.search(title)
                and not _LEADING_PUNCT_RE.match(title)
            ):
                return _dehyphenate_broken_title(title)[:120]
        if non_empty_seen >= 25:
            break

    for line in markdown_text.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        if stripped.startswith("#"):
            title = stripped.lstrip("#").strip()
            if (
                title
                and not title.startswith("\\")
                and not _PDF_BARE_DATE_RE.fullmatch(title)
                and not _URL_LINE_RE.search(title)
                and not _LEADING_PUNCT_RE.match(title)
            ):
                return _dehyphenate_broken_title(title)[:120]
            continue
        if (
            stripped.startswith("\\")
            or _PDF_BARE_DATE_RE.fullmatch(stripped)
            or _URL_LINE_RE.search(stripped)
            or _LEADING_PUNCT_RE.match(stripped)
        ):
            continue
        if len(stripped) <= 120:
            return _dehyphenate_broken_title(stripped)[:120]
        break
    return fallback_title[:120] or "未命名文档"


def _require_mineru_api_key() -> str:
    token = settings.mineru_api_key.strip()
    if not token:
        raise MinerUParseError("MINERU_API_KEY is required for MinerU precise parse API")
    return token


def _build_headers() -> dict[str, str]:
    return {
        "Authorization": f"Bearer {_require_mineru_api_key()}",
        "Accept": "*/*",
    }


def _http_client(timeout: httpx.Timeout | None = None) -> httpx.Client:
    return httpx.Client(
        timeout=timeout or upstream_timeout(settings.mineru_http_timeout_sec),
        trust_env=settings.ai_trust_env_proxy,
        follow_redirects=True,
    )


def _api_url(path: str) -> str:
    return f"{settings.mineru_base_url.rstrip('/')}{path}"


def _retry_delay(attempt_index: int) -> float:
    base_delay = max(0.0, float(settings.mineru_http_retry_base_delay_sec))
    return min(10.0, base_delay * (2 ** max(0, attempt_index - 1)))


def _request_with_retry(
    method: str,
    url: str,
    *,
    operation: str,
    deadline: float | None = None,
    **kwargs,
) -> httpx.Response:
    max_retries = max(0, int(settings.mineru_http_max_retries))
    max_attempts = max_retries + 1
    last_exc: Exception | None = None
    for attempt in range(1, max_attempts + 1):
        timeout = remaining_timeout(
            deadline,
            settings.mineru_http_timeout_sec,
        ) if deadline is not None else upstream_timeout(settings.mineru_http_timeout_sec)
        if timeout is None:
            raise MinerUParseError(f"MinerU {operation} deadline exhausted")
        try:
            request_kwargs = dict(kwargs)
            request_kwargs["timeout"] = timeout
            with _http_client(timeout=timeout) as client:
                response = client.request(method, url, **request_kwargs)
            response.raise_for_status()
            return response
        except httpx.HTTPError as exc:
            last_exc = exc
            if attempt >= max_attempts:
                break
            delay = _retry_delay(attempt)
            if deadline is not None:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise MinerUParseError(f"MinerU {operation} deadline exhausted") from exc
                delay = min(delay, remaining)
            time.sleep(delay)

    raise MinerUParseError(
        f"MinerU {operation} request failed after {max_attempts} attempts: {last_exc}"
    ) from last_exc


def _resolve_hostname_with_doh(hostname: str) -> list[str]:
    query_url = f"https://dns.alidns.com/resolve?name={quote(hostname)}&type=A"
    try:
        response = _request_with_retry("GET", query_url, operation="resolve download host")
        payload = response.json()
    except Exception:
        return []

    addresses: list[str] = []
    answers = payload.get("Answer") if isinstance(payload, dict) else None
    if not isinstance(answers, list):
        return addresses
    for answer in answers:
        if not isinstance(answer, dict) or answer.get("type") != 1:
            continue
        value = str(answer.get("data") or "").strip()
        if value and value not in addresses:
            addresses.append(value)
    return addresses


def _download_with_resolved_host_to_file(
    url: str, *, operation: str, suffix: str = ".zip",
    max_bytes: int = _MAX_ZIP_COMPRESSED_BYTES,
) -> Path:
    parsed = urlparse(url)
    if parsed.scheme != "https" or not parsed.hostname:
        raise MinerUParseError(f"MinerU {operation} fallback only supports https URLs")

    addresses = _resolve_hostname_with_doh(parsed.hostname)
    if not addresses:
        raise MinerUParseError(f"MinerU {operation} fallback could not resolve {parsed.hostname}")

    timeout = max(30, int(settings.mineru_http_timeout_sec))
    last_stderr = ""
    for address in addresses[:4]:
        with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp_file:
            tmp_path = Path(tmp_file.name)
        try:
            command = [
                "curl",
                "--noproxy",
                "*",
                "--fail",
                "--silent",
                "--show-error",
                "--location",
                "--connect-timeout",
                "10",
                "--max-time",
                str(timeout),
                "--max-filesize",
                str(max_bytes),
                "--resolve",
                f"{parsed.hostname}:443:{address}",
                "--output",
                str(tmp_path),
                url,
            ]
            completed = subprocess.run(
                command,
                check=False,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
            )
            if completed.returncode == 0:
                if tmp_path.stat().st_size <= max_bytes:
                    return tmp_path
                raise MinerUParseError("MinerU result zip exceeds max compressed size")
            last_stderr = completed.stderr.strip()
        except BaseException:
            tmp_path.unlink(missing_ok=True)
            raise
        else:
            tmp_path.unlink(missing_ok=True)

    raise MinerUParseError(
        f"MinerU {operation} fallback failed for {parsed.hostname}: {last_stderr or 'unknown curl error'}"
    )


def _download_with_resolved_host(url: str, *, operation: str) -> bytes:
    path = _download_with_resolved_host_to_file(url, operation=operation)
    try:
        return path.read_bytes()
    finally:
        path.unlink(missing_ok=True)


def _download_url_to_file(
    url: str, *, operation: str, suffix: str = ".zip",
    max_bytes: int = _MAX_ZIP_COMPRESSED_BYTES,
) -> Path:
    max_retries = max(0, int(settings.mineru_http_max_retries))
    last_exc: Exception | None = None
    for attempt in range(max_retries + 1):
        tmp_path: Path | None = None
        try:
            with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp_file:
                tmp_path = Path(tmp_file.name)
                response = None
                timeout = upstream_timeout(settings.mineru_http_timeout_sec)
                with _http_client(timeout=timeout) as client:
                    with client.stream("GET", url) as response:
                        response.raise_for_status()
                        content_length = response.headers.get("content-length")
                        try:
                            declared = int(content_length) if content_length else None
                        except ValueError:
                            declared = None
                        if declared is not None and declared > max_bytes:
                            raise MinerUParseError("MinerU result zip exceeds max compressed size")
                        total = 0
                        for chunk in response.iter_bytes():
                            total += len(chunk)
                            if total > max_bytes:
                                raise MinerUParseError("MinerU result zip exceeds max compressed size")
                            tmp_file.write(chunk)
            return tmp_path
        except MinerUParseError:
            if tmp_path is not None:
                tmp_path.unlink(missing_ok=True)
            raise
        except BaseException as exc:
            if tmp_path is not None:
                tmp_path.unlink(missing_ok=True)
            if isinstance(exc, (KeyboardInterrupt, SystemExit)):
                raise
            last_exc = exc
            if attempt >= max_retries:
                break
            time.sleep(_retry_delay(attempt + 1))
    try:
        raise MinerUParseError(f"MinerU {operation} download failed: {last_exc}")
    except MinerUParseError as exc:
        parsed = urlparse(url)
        if parsed.scheme == "https" and parsed.hostname:
            try:
                return _download_with_resolved_host_to_file(
                    url, operation=operation, suffix=suffix, max_bytes=max_bytes,
                )
            except MinerUParseError as fallback_exc:
                raise MinerUParseError(f"{exc}; fallback failed: {fallback_exc}") from fallback_exc
        raise


def _download_url_bytes(url: str, *, operation: str) -> bytes:
    path = _download_url_to_file(url, operation=operation)
    try:
        return path.read_bytes()
    finally:
        path.unlink(missing_ok=True)


def _parse_api_payload(payload: dict, *, expected_key: str | None = None) -> tuple[dict, str | None]:
    if not isinstance(payload, dict):
        raise MinerUParseError(f"Unexpected MinerU response format: {payload}")

    code = payload.get("code")
    msg = str(payload.get("msg", ""))
    if code not in (0, "0"):
        raise MinerUParseError(f"MinerU API error: code={code}, msg={msg or 'unknown'}")

    data = payload.get("data")
    if not isinstance(data, dict):
        raise MinerUParseError(f"MinerU API returned empty data payload: {payload}")

    if expected_key and expected_key not in data:
        raise MinerUParseError(f"MinerU API missing `{expected_key}` in response: {payload}")

    trace_id = payload.get("trace_id")
    return data, str(trace_id) if trace_id else None


def validate_zip_archive(archive: zipfile.ZipFile) -> None:
    infos = archive.infolist()
    if len(infos) > _MAX_ZIP_MEMBER_COUNT:
        raise MinerUParseError("MinerU result zip contains too many members")
    total = 0
    for info in infos:
        name = info.filename
        parts = name.replace("\\", "/").split("/")
        if (
            name.startswith("/")
            or "\\" in name
            or any(part == ".." for part in parts)
            or (len(name) >= 2 and name[1] == ":" and name[0].isalpha())
        ):
            raise MinerUParseError("MinerU result zip contains unsafe path")
        if info.file_size > _MAX_ZIP_MEMBER_BYTES:
            raise MinerUParseError("MinerU result zip member exceeds max size")
        total += info.file_size
        if total > _MAX_ZIP_UNCOMPRESSED_BYTES:
            raise MinerUParseError("MinerU result zip exceeds max uncompressed size")


def read_zip_member_limited(
    archive: zipfile.ZipFile,
    name: str,
    *,
    max_bytes: int = _MAX_ZIP_MEMBER_BYTES,
    budget: list[int] | None = None,
) -> bytes:
    try:
        member = archive.open(name)
    except KeyError as exc:
        raise MinerUParseError(f"MinerU result zip missing member: {name}") from exc
    buf = bytearray()
    try:
        while True:
            chunk = member.read(64 * 1024)
            if not chunk:
                break
            buf.extend(chunk)
            if len(buf) > max_bytes:
                raise MinerUParseError("MinerU result zip member exceeds max size")
            if budget is not None:
                budget[0] -= len(chunk)
                if budget[0] < 0:
                    raise MinerUParseError("MinerU result zip exceeds max uncompressed size")
    finally:
        member.close()
    return bytes(buf)


def _extract_markdown_from_zip_path(zip_path: Path) -> str:
    with zipfile.ZipFile(zip_path) as archive:
        validate_zip_archive(archive)
        names = archive.namelist()
        markdown_candidates = [
            name for name in names if name.lower().endswith("full.md")
        ] or [
            name for name in names if name.lower().endswith(".md")
        ]
        if not markdown_candidates:
            raise MinerUParseError("MinerU result zip does not contain any Markdown file")
        preferred_name = sorted(
            markdown_candidates,
            key=lambda name: (0 if name.lower().endswith("full.md") else 1, len(name)),
        )[0]
        content = read_zip_member_limited(archive, preferred_name).decode(
            "utf-8", errors="replace"
        ).strip()
        if not content:
            raise MinerUParseError("MinerU Markdown result is empty")
        return content


def _extract_markdown_from_zip(zip_bytes: bytes) -> str:
    with tempfile.NamedTemporaryFile(suffix=".zip", delete=False) as tmp_file:
        tmp_path = Path(tmp_file.name)
        tmp_file.write(zip_bytes)

    try:
        return _extract_markdown_from_zip_path(tmp_path)
    finally:
        tmp_path.unlink(missing_ok=True)


def _download_markdown_from_zip_url(full_zip_url: str) -> str:
    path = _download_url_to_file(full_zip_url, operation="download result zip")
    try:
        return _extract_markdown_from_zip_path(path)
    finally:
        path.unlink(missing_ok=True)


def _single_task_payload(url: str, *, data_id: str) -> dict:
    return {
        "url": url,
        "model_version": settings.mineru_model_version,
        "language": settings.mineru_language,
        "enable_formula": settings.mineru_enable_formula,
        "enable_table": settings.mineru_enable_table,
        "is_ocr": settings.mineru_is_ocr,
        "data_id": data_id,
        "no_cache": settings.mineru_no_cache,
        "cache_tolerance": settings.mineru_cache_tolerance,
    }


def _poll_single_task_result(task_id: str) -> tuple[dict, str | None]:
    deadline = time.monotonic() + settings.mineru_poll_timeout_sec
    trace_id: str | None = None
    while time.monotonic() <= deadline:
        response = _request_with_retry(
            "GET",
            _api_url(_SINGLE_TASK_RESULT_ENDPOINT.format(task_id=task_id)),
            operation="poll single task",
            deadline=deadline,
            headers=_build_headers(),
        )
        data, trace_id = _parse_api_payload(response.json(), expected_key="state")
        state = str(data.get("state", "")).strip().lower()
        if state == "done":
            return data, trace_id
        if state == "failed":
            raise MinerUParseError(
                f"MinerU single task failed: task_id={task_id}, err_msg={data.get('err_msg', '')}"
            )
        time.sleep(min(settings.mineru_poll_interval_sec, max(0.0, deadline - time.monotonic())))

    raise MinerUParseError(f"MinerU single task timed out after {settings.mineru_poll_timeout_sec}s")


def parse_document_url(
    url: str, *, data_id: str | None = None, keep_zip: bool = False,
) -> MinerUTaskResult:
    normalized_url = url.strip()
    if not normalized_url:
        raise MinerUParseError("Document URL cannot be empty")

    resolved_data_id = data_id or f"mineru-url-{uuid.uuid4().hex[:12]}"
    response = _request_with_retry(
        "POST",
        _api_url(_SINGLE_TASK_ENDPOINT),
        operation="create single task",
        headers={**_build_headers(), "Content-Type": "application/json"},
        json=_single_task_payload(normalized_url, data_id=resolved_data_id),
    )
    data, trace_id = _parse_api_payload(response.json(), expected_key="task_id")
    task_id = str(data["task_id"])

    result_data, result_trace_id = _poll_single_task_result(task_id)
    full_zip_url = str(result_data.get("full_zip_url", "")).strip()
    if not full_zip_url:
        raise MinerUParseError(f"MinerU single task finished without full_zip_url: task_id={task_id}")

    zip_path = _download_url_to_file(full_zip_url, operation="download result zip")
    try:
        markdown = _extract_markdown_from_zip_path(zip_path)
        return MinerUTaskResult(
            source=normalized_url, mode="url", data_id=resolved_data_id, markdown=markdown,
            task_id=task_id, state=str(result_data.get("state", "done")),
            full_zip_url=full_zip_url, trace_id=result_trace_id or trace_id,
            cached_zip_path=zip_path if keep_zip else None,
        )
    finally:
        if not keep_zip:
            zip_path.unlink(missing_ok=True)


def _request_local_upload_url(local_path: Path, *, data_id: str) -> tuple[str, str | None]:
    payload = {
        "files": [
            {
                "name": local_path.name,
                "data_id": data_id,
                "is_ocr": settings.mineru_is_ocr,
            }
        ],
        "model_version": settings.mineru_model_version,
        "language": settings.mineru_language,
        "enable_formula": settings.mineru_enable_formula,
        "enable_table": settings.mineru_enable_table,
        "no_cache": settings.mineru_no_cache,
        "cache_tolerance": settings.mineru_cache_tolerance,
    }

    response = _request_with_retry(
        "POST",
        _api_url(_LOCAL_BATCH_UPLOAD_ENDPOINT),
        operation="request local upload url",
        headers={**_build_headers(), "Content-Type": "application/json"},
        json=payload,
    )
    data, trace_id = _parse_api_payload(response.json(), expected_key="batch_id")

    file_urls = data.get("file_urls")
    if not isinstance(file_urls, list) or not file_urls or not isinstance(file_urls[0], str):
        raise MinerUParseError(f"MinerU file upload URL response malformed: {data}")

    return str(data["batch_id"]), trace_id


def _request_local_upload_batch(local_path: Path, *, data_id: str) -> tuple[str, str, str | None]:
    payload = {
        "files": [
            {
                "name": local_path.name,
                "data_id": data_id,
                "is_ocr": settings.mineru_is_ocr,
            }
        ],
        "model_version": settings.mineru_model_version,
        "language": settings.mineru_language,
        "enable_formula": settings.mineru_enable_formula,
        "enable_table": settings.mineru_enable_table,
        "no_cache": settings.mineru_no_cache,
        "cache_tolerance": settings.mineru_cache_tolerance,
    }

    response = _request_with_retry(
        "POST",
        _api_url(_LOCAL_BATCH_UPLOAD_ENDPOINT),
        operation="request local upload batch",
        headers={**_build_headers(), "Content-Type": "application/json"},
        json=payload,
    )
    data, trace_id = _parse_api_payload(response.json(), expected_key="batch_id")

    file_urls = data.get("file_urls")
    if not isinstance(file_urls, list) or not file_urls or not isinstance(file_urls[0], str):
        raise MinerUParseError(f"MinerU file upload URL response malformed: {data}")

    return str(data["batch_id"]), file_urls[0], trace_id


def _upload_local_file(upload_url: str, local_path: Path) -> None:
    _request_with_retry(
        "PUT",
        upload_url,
        operation="upload local file",
        content=local_path.read_bytes(),
    )


def _extract_result_object(data: dict) -> dict:
    result = data.get("extract_result")
    if isinstance(result, list):
        if not result:
            raise MinerUParseError(f"MinerU batch result returned empty extract_result list: {data}")
        return result[0]
    if isinstance(result, dict):
        return result
    raise MinerUParseError(f"MinerU batch result missing extract_result object: {data}")


def _poll_local_batch_result(batch_id: str, *, data_id: str) -> tuple[dict, str | None]:
    deadline = time.monotonic() + settings.mineru_poll_timeout_sec
    trace_id: str | None = None
    while time.monotonic() <= deadline:
        response = _request_with_retry(
            "GET",
            _api_url(_LOCAL_BATCH_RESULT_ENDPOINT.format(batch_id=batch_id)),
            operation="poll local batch result",
            deadline=deadline,
            headers=_build_headers(),
        )
        data, trace_id = _parse_api_payload(response.json(), expected_key="extract_result")
        result = _extract_result_object(data)
        result_data_id = str(result.get("data_id", "")).strip()
        if result_data_id and result_data_id != data_id:
            raise MinerUParseError(
                f"MinerU batch result data_id mismatch: expected={data_id}, got={result_data_id}"
            )

        state = str(result.get("state", "")).strip().lower()
        if state == "done":
            return result, trace_id
        if state == "failed":
            raise MinerUParseError(
                f"MinerU local parse failed: batch_id={batch_id}, err_msg={result.get('err_msg', '')}"
            )
        time.sleep(min(settings.mineru_poll_interval_sec, max(0.0, deadline - time.monotonic())))

    raise MinerUParseError(f"MinerU local parse timed out after {settings.mineru_poll_timeout_sec}s")


def parse_local_document(
    local_path: str | Path, *, data_id: str | None = None, keep_zip: bool = False,
) -> MinerUTaskResult:
    path = Path(local_path)
    if not path.exists():
        raise FileNotFoundError(f"Local file not found: {path}")
    if not path.is_file():
        raise MinerUParseError(f"Expected a file path, got directory: {path}")
    if path.suffix.lower() not in _SUPPORTED_LOCAL_SUFFIXES:
        raise MinerUParseError(
            f"Unsupported file type for MinerU local parse: {path.suffix or '<no suffix>'}"
        )

    resolved_data_id = data_id or f"mineru-local-{uuid.uuid4().hex[:12]}"
    batch_id, upload_url, trace_id = _request_local_upload_batch(path, data_id=resolved_data_id)
    _upload_local_file(upload_url, path)
    result, result_trace_id = _poll_local_batch_result(batch_id, data_id=resolved_data_id)
    full_zip_url = str(result.get("full_zip_url", "")).strip()
    if not full_zip_url:
        raise MinerUParseError(f"MinerU local parse finished without full_zip_url: batch_id={batch_id}")

    zip_path = _download_url_to_file(full_zip_url, operation="download result zip")
    try:
        markdown = _extract_markdown_from_zip_path(zip_path)
        task_id = str(result.get("task_id", "")).strip() or None
        return MinerUTaskResult(
            source=str(path.resolve()), mode="local-file", data_id=resolved_data_id,
            markdown=markdown, task_id=task_id, batch_id=batch_id,
            state=str(result.get("state", "done")), full_zip_url=full_zip_url,
            trace_id=result_trace_id or trace_id,
            cached_zip_path=zip_path if keep_zip else None,
        )
    finally:
        if not keep_zip:
            zip_path.unlink(missing_ok=True)


def parse_document(
    source: str | Path, *, data_id: str | None = None, keep_zip: bool = False,
) -> MinerUTaskResult:
    source_text = str(source).strip()
    if source_text.startswith(("http://", "https://")):
        return parse_document_url(source_text, data_id=data_id, keep_zip=keep_zip)
    return parse_local_document(source_text, data_id=data_id, keep_zip=keep_zip)
