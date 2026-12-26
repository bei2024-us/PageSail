"""Baidu AI Studio PaddleOCR v2 asynchronous document parsing."""

from dataclasses import dataclass
import json
import mimetypes
from pathlib import Path
import time
from urllib.parse import quote, urlsplit

import httpx

from app.core.config import settings
from app.core.http_timeouts import read_limited_bytes, upstream_timeout
from app.core.security import validate_public_http_url
from app.services.mineru_image_service import _normalize_bbox


class PaddleOCRParseError(RuntimeError):
    pass


@dataclass(frozen=True)
class PaddleOCRBlockAnchor:
    index: int
    block_type: str
    page_index: int | None
    text_excerpt: str
    bbox: list[float] | None = None


@dataclass(frozen=True)
class PaddleOCRParseResult:
    job_id: str
    model: str
    markdown_text: str
    block_anchors: list[PaddleOCRBlockAnchor]
    page_count: int
    provider: str = "paddleocr"


def is_paddleocr_configured() -> bool:
    return bool(settings.effective_paddleocr_api_key and settings.effective_paddleocr_job_url)


_LABELS = {
    "text": "paragraph", "title": "heading", "doc_title": "heading",
    "paragraph_title": "heading", "display_formula": "formula", "equation": "formula",
    "inline_formula": "formula", "figure": "image",
}


def _parse_paddleocr_jsonl(raw_text: str) -> tuple[str, list[PaddleOCRBlockAnchor], int]:
    raw_text = raw_text.lstrip("\ufeff")
    try:
        records = json.loads(raw_text)
    except json.JSONDecodeError:
        try:
            records = [json.loads(line) for line in raw_text.splitlines() if line.strip()]
        except json.JSONDecodeError:
            raise PaddleOCRParseError("Invalid PaddleOCR JSON output") from None
    texts, anchors = [], []
    count = 0
    for record in records if isinstance(records, list) else [records]:
        if not isinstance(record, dict):
            continue
        result = record.get("result", record)
        if not isinstance(result, dict):
            continue
        for page in result.get("layoutParsingResults", [result]):
            if not isinstance(page, dict):
                continue
            count += 1
            text = (page.get("markdown") or {}).get("text")
            if isinstance(text, str) and text.strip():
                texts.append(text.strip())
            pruned = page.get("prunedResult") or {}
            page_index = pruned.get("page_index", page.get("page_index", record.get("page_index")))
            for block in pruned.get("parsing_res_list") or []:
                if not isinstance(block, dict):
                    continue
                index = block.get("page_index", page_index)
                label = str(block.get("block_label") or "paragraph").lower()
                anchors.append(PaddleOCRBlockAnchor(
                    index=len(anchors), block_type=_LABELS.get(label, label),
                    page_index=index if type(index) is int and index >= 0 else None,
                    text_excerpt=str(block.get("block_content") or "").strip()[:256],
                    bbox=_normalize_bbox(block.get("block_bbox")),
                ))
    return "\n\n".join(texts), anchors, count


def _request(client: httpx.Client, method: str, url: str, **kwargs) -> httpx.Response:
    url = validate_public_http_url(url, allow_http=False)
    response = client.request(method, url, **kwargs)
    response.raise_for_status()  # Includes 3xx: never follow a redirect with credentials.
    return response


def _poll(client: httpx.Client, url: str, headers: dict) -> dict:
    deadline = time.monotonic() + settings.paddleocr_poll_timeout_sec
    while (remaining := deadline - time.monotonic()) > 0:
        response = _request(client, "GET", url, headers=headers,
                            timeout=upstream_timeout(min(remaining, settings.paddleocr_http_timeout_sec)))
        data = response.json()["data"]
        if data["state"] == "done":
            return data["resultUrl"]
        if data["state"] == "failed":
            raise PaddleOCRParseError("PaddleOCR job failed")
        time.sleep(max(0, min(settings.paddleocr_poll_interval_sec, deadline - time.monotonic())))
    raise PaddleOCRParseError("PaddleOCR job timed out")


def parse_document_with_paddleocr(
    source: str | Path, *, model: str | None = None, data_id: str | None = None,
) -> PaddleOCRParseResult:
    # data_id belongs to the provider interface; AI Studio assigns its own jobId.
    if not is_paddleocr_configured():
        raise PaddleOCRParseError("PaddleOCR is not configured")
    job_url = settings.effective_paddleocr_job_url.rstrip("/")
    headers = {"Authorization": f"bearer {settings.effective_paddleocr_api_key}"}
    model = model or settings.paddleocr_model
    try:
        with httpx.Client(timeout=upstream_timeout(settings.paddleocr_http_timeout_sec), follow_redirects=False,
                          trust_env=settings.ai_trust_env_proxy) as client:
            if isinstance(source, str) and urlsplit(source).scheme:
                url = validate_public_http_url(source, allow_http=False)
                response = _request(client, "POST", job_url, headers=headers,
                                    json={"fileUrl": url, "model": model, "optionalPayload": {}})
            else:
                path = Path(source)
                mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
                with path.open("rb") as fp:
                    response = _request(client, "POST", job_url, headers=headers,
                                        files={"file": (path.name, fp, mime)},
                                        data={"model": model, "optionalPayload": json.dumps({})})
            job_id = response.json()["data"]["jobId"]
            if not isinstance(job_id, str) or not job_id.strip() or job_id in (".", ".."):
                raise PaddleOCRParseError("Invalid PaddleOCR job ID")
            urls = _poll(client, f"{job_url}/{quote(job_id, safe='')}", headers)
            # Downloads can use another host; never send the job credentials.
            text, anchors, count = "", [], 0
            if urls.get("jsonUrl"):
                download_url = validate_public_http_url(urls["jsonUrl"], allow_http=False)
                with client.stream("GET", download_url) as response:
                    response.raise_for_status()
                    raw = read_limited_bytes(
                        response, max_bytes=20 * 1024 * 1024, label="PaddleOCR JSON response"
                    ).decode(response.encoding or "utf-8", errors="replace")
                text, anchors, count = _parse_paddleocr_jsonl(raw)
            if not text and urls.get("markdownUrl"):
                download_url = validate_public_http_url(urls["markdownUrl"], allow_http=False)
                with client.stream("GET", download_url) as response:
                    response.raise_for_status()
                    text = read_limited_bytes(
                        response, max_bytes=20 * 1024 * 1024, label="PaddleOCR Markdown response"
                    ).decode(response.encoding or "utf-8", errors="replace").strip()
            if not text:
                raise PaddleOCRParseError("PaddleOCR returned no Markdown")
            return PaddleOCRParseResult(job_id, model, text, anchors, count)
    except PaddleOCRParseError:
        raise
    except Exception:
        # Transport errors and upstream bodies may echo credentials or signed URLs.
        raise PaddleOCRParseError("PaddleOCR request or response validation failed") from None
