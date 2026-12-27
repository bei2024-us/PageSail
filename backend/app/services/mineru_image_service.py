"""Quest 8.1 MinerU image asset discovery service."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
import json
import math
import re
import tempfile
import zipfile
import uuid
from urllib.parse import quote

from app.services.mineru_parser_service import (
    MinerUParseError,
    MinerUTaskResult,
    _MAX_ZIP_UNCOMPRESSED_BYTES,
    _download_url_to_file,
    parse_document,
    read_zip_member_limited,
    validate_zip_archive,
)
from app.utils.oss_client import upload_file


@dataclass(slots=True)
class MinerUImageAsset:
    index: int
    page_index: int
    relative_path: str
    caption: str | None
    footnote: str | None
    bbox: list[float] | None = None


@dataclass(frozen=True)
class MinerUBlockAnchor:
    index: int
    block_type: str
    page_index: int
    text_excerpt: str
    bbox: list[float] | None = None


@dataclass(slots=True)
class MinerUImageInspectionResult:
    source: str
    mode: str
    data_id: str
    full_zip_url: str
    zip_file_count: int
    image_files: list[str]
    image_assets: list[MinerUImageAsset]
    block_anchors: list[MinerUBlockAnchor] = field(default_factory=list)
    cached_zip_path: Path | None = None


@dataclass(slots=True)
class MinerUUploadedImageAsset(MinerUImageAsset):
    public_url: str = ""


@dataclass(slots=True)
class MinerUImageUploadResult:
    source: str
    mode: str
    data_id: str
    full_zip_url: str
    uploaded_assets: list[MinerUUploadedImageAsset]


def rewrite_markdown_image_urls(
    markdown_text: str,
    uploaded_assets: list[MinerUUploadedImageAsset],
) -> str:
    rewritten = markdown_text
    for asset in uploaded_assets:
        relative_path = asset.relative_path.strip()
        if not relative_path or not asset.public_url:
            continue
        path_variants = {
            relative_path,
            quote(relative_path, safe="/"),
            quote(relative_path, safe="/:"),
        }
        escaped_path = "|".join(re.escape(path) for path in path_variants if path)
        rewritten = re.sub(
            rf'(\]\()\s*<?(?:{escaped_path})>?\s*(\))',
            rf'\1{asset.public_url}\2',
            rewritten,
        )
        rewritten = re.sub(
            rf'(src=")(?:{escaped_path})(")',
            rf'\1{asset.public_url}\2',
            rewritten,
        )
        rewritten = re.sub(
            rf"(src=')(?:{escaped_path})(')",
            rf"\1{asset.public_url}\2",
            rewritten,
        )
    return rewritten


def _download_result_zip(full_zip_url: str) -> Path:
    return _download_url_to_file(full_zip_url, operation="download image result zip")


def _result_to_image_source(result: MinerUTaskResult) -> str:
    return result.source or result.data_id


def _load_content_list(archive: zipfile.ZipFile) -> list:
    names = archive.namelist()
    candidates = ("content_list_v2.json",)
    for name in candidates:
        if name in names:
            raw = read_zip_member_limited(archive, name).decode("utf-8", errors="replace")
            data = json.loads(raw)
            if isinstance(data, list):
                return data
    for name in names:
        if name.lower().endswith("content_list_v2.json"):
            raw = read_zip_member_limited(archive, name).decode("utf-8", errors="replace")
            data = json.loads(raw)
            if isinstance(data, list):
                return data
    raise MinerUParseError("MinerU result zip missing content_list_v2.json")


def _flatten_text_nodes(nodes: list | None) -> str | None:
    if not isinstance(nodes, list) or not nodes:
        return None
    parts: list[str] = []
    for item in nodes:
        if not isinstance(item, dict):
            continue
        content = str(item.get("content", "")).strip()
        if content:
            parts.append(content)
    if not parts:
        return None
    return " ".join(parts).strip()


def _normalize_bbox(raw_bbox: object) -> list[float] | None:
    if not isinstance(raw_bbox, (list, tuple)) or len(raw_bbox) != 4:
        return None
    if any(type(value) not in (int, float) for value in raw_bbox):
        return None
    try:
        values = list(map(float, raw_bbox))
    except OverflowError:
        return None
    return values if all(map(math.isfinite, values)) else None


_BLOCK_TYPES = {
    "text": "paragraph", "paragraph": "paragraph", "title": "heading", "heading": "heading",
    "table": "table", "equation": "formula", "interline_equation": "formula",
    "formula": "formula", "list": "list", "image": "image",
}


def _anchor_text(node: object) -> str:
    if isinstance(node, str):
        return node.strip()
    if isinstance(node, dict):
        node = [node[key] for key in (
            "content", "text", "paragraph_content", "title_content", "heading_content",
            "table_caption", "table_body", "html", "table_footnote", "latex", "equation",
            "equation_content", "formula", "list_items", "item_content", "list_item_content",
            "image_caption", "image_footnote", "caption", "footnote",
        ) if key in node]
    if isinstance(node, list):
        return " ".join(filter(None, map(_anchor_text, node)))
    return ""


def extract_block_anchors_from_content_list(content_list: list) -> list[MinerUBlockAnchor]:
    anchors = []
    for page_index, page in enumerate(content_list):
        # v2 groups blocks by page; flat lists require an explicit page.
        if isinstance(page, dict):
            page_index = page.get("page_idx", page.get("page_index"))
            page = [page]
        if not isinstance(page, list) or type(page_index) is not int or page_index < 0:
            continue
        for item in page:
            if not isinstance(item, dict):
                continue
            kind = _BLOCK_TYPES.get(str(item.get("type")))
            if kind:
                anchors.append(MinerUBlockAnchor(
                    index=len(anchors), block_type=kind, page_index=page_index,
                    text_excerpt=_anchor_text(item)[:256], bbox=_normalize_bbox(item.get("bbox")),
                ))
    return anchors


def inspect_image_assets(source: str | Path, *, data_id: str | None = None) -> MinerUImageInspectionResult:
    task_result = parse_document(source, data_id=data_id)
    return inspect_image_assets_from_task_result(task_result)


def _collect_nested_image_items(node: object, page_index: int, out: list[tuple[int, str, dict]]) -> None:
    if isinstance(node, dict):
        image_source = node.get("image_source")
        if isinstance(image_source, dict):
            relative_path = str(image_source.get("path", "")).strip()
            if relative_path:
                out.append((page_index, relative_path, node))
        for key, value in node.items():
            if key != "image_source":
                _collect_nested_image_items(value, page_index, out)
    elif isinstance(node, list):
        for child in node:
            _collect_nested_image_items(child, page_index, out)


def inspect_image_assets_from_task_result(task_result: MinerUTaskResult) -> MinerUImageInspectionResult:
    if not task_result.full_zip_url:
        raise MinerUParseError("MinerU parse finished without full_zip_url, cannot inspect image assets")

    reused = bool(task_result.cached_zip_path and task_result.cached_zip_path.exists())
    zip_path = task_result.cached_zip_path if reused else _download_result_zip(task_result.full_zip_url)
    try:
        with zipfile.ZipFile(zip_path) as archive:
            validate_zip_archive(archive)
            names = archive.namelist()
            image_files = sorted(
                name for name in names if name.startswith("images/") and not name.endswith("/")
            )
            image_file_set = set(image_files)
            content_list = _load_content_list(archive)

            image_assets: list[MinerUImageAsset] = []
            seen_paths: set[str] = set()
            image_index = 0
            for page_index, page in enumerate(content_list):
                if not isinstance(page, list):
                    continue
                for item in page:
                    if not isinstance(item, dict):
                        continue
                    extracted: list[tuple[int, str, dict]] = []
                    _collect_nested_image_items(item, page_index, extracted)
                    for item_page_index, relative_path, container in extracted:
                        normalized_path = relative_path.lstrip("./")
                        if normalized_path in seen_paths:
                            continue
                        if normalized_path not in image_file_set and normalized_path.startswith("images/"):
                            continue
                        seen_paths.add(normalized_path)
                        image_index += 1
                        image_assets.append(
                            MinerUImageAsset(
                                index=image_index,
                                page_index=item_page_index,
                                relative_path=normalized_path,
                                caption=_flatten_text_nodes(container.get("image_caption")),
                                footnote=_flatten_text_nodes(container.get("image_footnote")),
                                bbox=_normalize_bbox(item.get("bbox") or container.get("bbox")),
                            )
                        )

            for image_file in image_files:
                if image_file in seen_paths:
                    continue
                seen_paths.add(image_file)
                image_index += 1
                image_assets.append(
                    MinerUImageAsset(
                        index=image_index,
                        page_index=0,
                        relative_path=image_file,
                        caption=None,
                        footnote=None,
                        bbox=None,
                    )
                )

            return MinerUImageInspectionResult(
                source=_result_to_image_source(task_result),
                mode=task_result.mode,
                data_id=task_result.data_id,
                full_zip_url=task_result.full_zip_url,
                zip_file_count=len(names),
                image_files=image_files,
                image_assets=image_assets,
                block_anchors=extract_block_anchors_from_content_list(content_list),
                cached_zip_path=zip_path if reused else None,
            )
    finally:
        if not reused:
            zip_path.unlink(missing_ok=True)


def _build_image_object_key(relative_path: str, device_uuid: str | None = None) -> str:
    now = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    suffix = Path(relative_path).suffix or ".jpg"
    unique = uuid.uuid4().hex[:12]
    stem = Path(relative_path).stem[:48] or "image"
    prefix = f"mineru-images/{device_uuid}/" if device_uuid else "mineru-images/"
    return f"{prefix}{now}-{unique}-{stem}{suffix}"


def upload_image_assets_to_oss(
    source: str | Path, *, data_id: str | None = None, device_uuid: str | None = None,
) -> MinerUImageUploadResult:
    inspection = inspect_image_assets(source, data_id=data_id)
    return upload_inspected_image_assets_to_oss(inspection, device_uuid=device_uuid)


def upload_image_assets_from_task_result(
    task_result: MinerUTaskResult, *, device_uuid: str | None = None,
) -> MinerUImageUploadResult:
    reused = bool(task_result.cached_zip_path and task_result.cached_zip_path.exists())
    owned_path = None if reused else _download_result_zip(task_result.full_zip_url)
    if owned_path is not None:
        task_result.cached_zip_path = owned_path
    try:
        inspection = inspect_image_assets_from_task_result(task_result)
        return upload_inspected_image_assets_to_oss(inspection, device_uuid=device_uuid)
    finally:
        if owned_path is not None:
            task_result.cleanup_cached_zip()


def upload_inspected_image_assets_to_oss(
    inspection: MinerUImageInspectionResult, *, device_uuid: str | None = None,
) -> MinerUImageUploadResult:
    if not inspection.image_assets:
        raise MinerUParseError("No image assets found in MinerU result package")

    reused = bool(inspection.cached_zip_path and inspection.cached_zip_path.exists())
    zip_path = inspection.cached_zip_path if reused else _download_result_zip(inspection.full_zip_url)
    try:
        uploaded_assets: list[MinerUUploadedImageAsset] = []
        with zipfile.ZipFile(zip_path) as archive:
            validate_zip_archive(archive)
            budget = [_MAX_ZIP_UNCOMPRESSED_BYTES]
            for asset in inspection.image_assets:
                try:
                    raw_bytes = read_zip_member_limited(
                        archive, asset.relative_path, budget=budget,
                    )
                except MinerUParseError as exc:
                    raise MinerUParseError(
                        f"MinerU result zip missing image file: {asset.relative_path}"
                    ) from exc

                with tempfile.NamedTemporaryFile(
                    suffix=Path(asset.relative_path).suffix or ".jpg",
                    delete=False,
                ) as tmp_file:
                    tmp_path = Path(tmp_file.name)
                    tmp_file.write(raw_bytes)

                try:
                    public_url = upload_file(
                        tmp_path, _build_image_object_key(asset.relative_path, device_uuid=device_uuid),
                    )
                finally:
                    tmp_path.unlink(missing_ok=True)

                uploaded_assets.append(
                    MinerUUploadedImageAsset(
                        index=asset.index,
                        page_index=asset.page_index,
                        relative_path=asset.relative_path,
                        caption=asset.caption,
                        footnote=asset.footnote,
                        bbox=asset.bbox,
                        public_url=public_url,
                    )
                )

        return MinerUImageUploadResult(
            source=inspection.source,
            mode=inspection.mode,
            data_id=inspection.data_id,
            full_zip_url=inspection.full_zip_url,
            uploaded_assets=uploaded_assets,
        )
    finally:
        if not reused:
            zip_path.unlink(missing_ok=True)
