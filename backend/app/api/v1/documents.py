"""Document CRUD and single-document podcast endpoints."""

from collections import OrderedDict
from datetime import datetime, timedelta, timezone
import hashlib
import mimetypes
import logging
import functools
from pathlib import Path
import re
import threading
from typing import Annotated
from urllib.parse import unquote, urlparse
from uuid import UUID
import uuid as uuid_lib
from weakref import WeakValueDictionary

import anyio
import httpx
from fastapi import APIRouter, BackgroundTasks, Body, Depends, File, Form, Header, HTTPException, Query, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BeforeValidator

from app.services.rag_cache import clear_inline_rag_cache
from app.core.db import get_supabase_client
from app.core.deps import get_device_uuid
from app.core.errors import internal_error
from app.core.rate_limit import enforce_paid_rate_limit
from app.core.scoped_db import scoped_client
from app.core.background_executor import schedule_background_task
from app.core.http_timeouts import upstream_timeout
from app.core.security import (
    iter_limited_stream,
    open_public_stream,
    parse_allowed_hosts,
    read_upload_to_temp,
    validate_public_http_url,
)
from app.core.config import settings
from app.schemas.document import (
    DocumentDuplicateCheckRequest,
    DocumentDuplicateCheckResponse,
    DocumentDuplicateMatch,
    DocumentSourceUrlResponse,
    DocumentCreate,
    DocumentCreateResponse,
    DocumentDeleteResponse,
    DocumentLinkImportRequest,
    DocumentLinkImportResponse,
    DocumentItem,
    DocumentParseTaskItem,
    DocumentPurposeUpdateRequest,
    DocumentPurposeUpdateResponse,
    DocumentRevectorizeRequest,
    DocumentRevectorizeResponse,
    DocumentTitleUpdateRequest,
    DocumentTitleUpdateResponse,
    DocumentUploadResponse,
)
from app.schemas.study_guide import DocumentPurpose
from app.schemas.document_podcast import (
    DocumentPodcastGenerateRequest,
    DocumentPodcastItem,
    DocumentPodcastProgressUpdateRequest,
    DocumentPodcastProgressUpdateResponse,
)
from app.services import document_deletion_service as deletion
from app.services import document_parse_service as parse
from app.services.document_parse_service import DocumentParseDeps
from app.services import document_podcast_service as podcast
from app.services.document_podcast_service import DocumentPodcastDeps
from app.services import document_media_helpers, document_podcast_script
from app.services.document_deletion_service import DocumentDeletionDeps
from app.services.handwritten_card_service import delete_handwritten_card_vector
from app.services.memory_rag_service import delete_learning_memory_vector as delete_memory_vector
# Keep the router's original helper names available to callers and tests.
from app.services.document_upload_validation import (
    AUDIO_PROXY_ALLOWED_SUFFIXES as _AUDIO_PROXY_ALLOWED_SUFFIXES,
    MARKDOWN_UPLOAD_SUFFIXES as _MARKDOWN_UPLOAD_SUFFIXES,
    UPLOAD_ALLOWED_CONTENT_TYPES as _UPLOAD_ALLOWED_CONTENT_TYPES,
    UPLOAD_ALLOWED_SUFFIXES as _UPLOAD_ALLOWED_SUFFIXES,
    VOICE_ALLOWED_CONTENT_TYPES as _VOICE_ALLOWED_CONTENT_TYPES,
    VOICE_ALLOWED_SUFFIXES as _VOICE_ALLOWED_SUFFIXES,
    ValidatedUpload,
    has_aac_signature as _has_aac_signature,
    has_doc_signature as _has_doc_signature,
    has_mp3_signature as _has_mp3_signature,
    has_mp4_signature as _has_mp4_signature,
    has_zip_office_signature as _has_zip_office_signature,
    infer_document_type as _infer_document_type,
    infer_voice_suffix as _infer_voice_suffix,
    looks_like_text as _looks_like_text,
    normalize_content_type as _normalize_content_type,
    normalize_idempotency_key as _normalize_idempotency_key,
    normalize_uploaded_title as _normalize_uploaded_title,
    store_validated_document_upload as _store_validated_document_upload,
    store_validated_voice_upload as _store_validated_voice_upload,
    validate_content_type as _validate_content_type,
    validate_document_magic as _validate_document_magic,
    validate_voice_magic as _validate_voice_magic,
)
from app.services.document_podcast_script import (
    DOC_PODCAST_ERROR_AUTH as _DOC_PODCAST_ERROR_AUTH,
    DOC_PODCAST_ERROR_INVALID_PARAM as _DOC_PODCAST_ERROR_INVALID_PARAM,
    DOC_PODCAST_ERROR_MESSAGES as _DOC_PODCAST_ERROR_MESSAGES,
    DOC_PODCAST_ERROR_NETWORK as _DOC_PODCAST_ERROR_NETWORK,
    DOC_PODCAST_ERROR_RATE_LIMIT as _DOC_PODCAST_ERROR_RATE_LIMIT,
    DOC_PODCAST_ERROR_STALE as _DOC_PODCAST_ERROR_STALE,
    DOC_PODCAST_ERROR_TIMEOUT as _DOC_PODCAST_ERROR_TIMEOUT,
    DOC_PODCAST_ERROR_UNKNOWN as _DOC_PODCAST_ERROR_UNKNOWN,
    DOC_PODCAST_FALLBACK_MESSAGE as _DOC_PODCAST_FALLBACK_MESSAGE,
    base36 as _base36,
    build_single_doc_podcast_chunks as _build_single_doc_podcast_chunks,
    build_single_doc_theme_script_and_transcript as _build_single_doc_theme_script_and_transcript,
    build_stable_paragraph_ids as _build_stable_paragraph_ids,
    classify_doc_podcast_error as _classify_doc_podcast_error,
    clean_podcast_sentence as _clean_podcast_sentence,
    clean_podcast_title as _clean_podcast_title,
    normalize_paragraph_anchor_text as _normalize_paragraph_anchor_text,
    pick_anchor_indices as _pick_anchor_indices,
    pick_sentence_from_paragraph as _pick_sentence_from_paragraph,
    pick_summary_sentence as _pick_summary_sentence,
    remove_title_heading_from_reader_paragraphs as _remove_title_heading_from_reader_paragraphs,
    split_reader_paragraphs as _split_reader_paragraphs,
    stable_paragraph_hash as _stable_paragraph_hash,
    strip_markdown_for_paragraph_anchor as _strip_markdown_for_paragraph_anchor,
)
from app.services.document_media_helpers import (
    DOCUMENT_LIST_PREVIEW_CHARS as _DOCUMENT_LIST_PREVIEW_CHARS,
    DOCUMENT_URL as _DOCUMENT_URL,
    INDEX_COLUMNS as _INDEX_COLUMNS,
    LEVELS as _LEVELS,
    SOURCE_COLUMNS as _SOURCE_COLUMNS,
    build_vector_markdown as _build_vector_markdown,
    build_voice_note_raw_content as _build_voice_note_raw_content,
    fallback_link_title as _fallback_link_title,
    has_missing_document_list_columns as _has_missing_document_list_columns,
    has_missing_document_parse_columns as _has_missing_document_parse_columns,
    has_missing_transcript_column as _has_missing_transcript_column,
    is_optional_missing_table_error as _is_optional_missing_table_error,
    link_url_lookup_candidates as _link_url_lookup_candidates,
    missing_source_columns as _missing_source_columns,
    normalize_link_url_for_storage as _normalize_link_url_for_storage,
    rename_section_title as _rename_section_title,
    select_with_source_columns as _select_with_source_columns,
    stored_block_anchors as _stored_block_anchors,
    utc_now as _utc_now,
    utc_now_iso as _utc_now_iso,
    validate_audio_proxy_url as _validate_audio_proxy_url,
)
from app.services.mineru_parser_service import (
    MinerUParseError,
    extract_title_from_markdown,
    normalize_mineru_markdown,
    parse_local_document,
)
from app.services.mineru_image_service import rewrite_markdown_image_urls, upload_image_assets_from_task_result
from app.services.asr_service import summarize_voice_note_transcript, transcribe_voice_note
from app.services.background_job_service import (
    BACKGROUND_JOBS_TABLE,
    claim_stale_background_jobs_for_replay,
    create_background_job,
    get_latest_background_job,
    has_active_fresh_background_job,
    is_stale_resource,
    mark_background_job_failed,
    mark_background_job_processing,
    mark_background_job_ready,
    mark_stale_background_jobs_failed,
)
from app.services.object_deletion_service import (
    enqueue_pending_object_deletion_from_key,
    enqueue_pending_object_deletion_from_public_url,
    retry_pending_object_deletions,
)
from app.services.parser_service import fetch_clean_markdown, fetch_clean_markdown_with_source
from app.services.prompt_safety import sanitize_untrusted_audio_text
from app.services.tts_service import synthesize_measured_podcast, synthesize_podcast_to_oss
from app.utils.oss_client import (
    delete_file_by_object_key, delete_file_by_public_url, is_oss_configured,
    extract_object_key_from_public_url, is_valid_source_object_key_for_device, playback_url,
    sign_owned_document_image_url, sign_source_url, upload_file, upload_source_original,
)
from app.services.parser_provider import ParsedBlockAnchor, parse_with_provider
from app.services.indexability_gate_service import detect_scanned_pdf, evaluate_indexability, should_skip_vectorization
from app.services.vectorizer_service import chunk_and_store
from app.utils.chroma_client import get_or_create_collection
from app.services.web_content_cleaner_service import clean_web_markdown, normalize_web_document_title
from app.services.web_quality_service import build_degraded_web_markdown, inspect_web_markdown

_DEFAULT_MARKDOWN_FETCH = fetch_clean_markdown
router = APIRouter(prefix="/api/v1/documents", tags=["Documents"])


def _offload_sync_route(fn):
    @functools.wraps(fn)
    async def wrapper(*args, **kwargs):
        return await anyio.to_thread.run_sync(functools.partial(fn, *args, **kwargs))

    return wrapper


logger = logging.getLogger(__name__)

_DOC_PODCAST_STALE_MINUTES = 10
_DOCUMENT_PARSE_STALE_MINUTES = 10
_DOCUMENT_UPLOAD_PROVIDER = "mineru"
_MARKDOWN_UPLOAD_PROVIDER = "markdown"
_BACKGROUND_JOB_DOCUMENT_PARSE = "document_parse"
_BACKGROUND_JOB_DOCUMENT_PODCAST = "document_podcast"
_DOCUMENT_PARSE_ERROR_STALE = "DOCUMENT_PARSE_STALE"
_DOCUMENT_PARSE_STALE_MESSAGE = "解析任务已中断（服务可能已重启），请重新上传"
_DOCUMENT_VECTORIZE_MAX_ATTEMPTS = 2
_UPLOAD_TASKS_LOCK = threading.Lock()
_BACKGROUND_ENQUEUE_LOCKS = WeakValueDictionary()
_BACKGROUND_ENQUEUE_LOCKS_GUARD = threading.Lock()


def _get_background_enqueue_lock(device_uuid: str, job_type: str, resource_id: str) -> threading.Lock:
    key = (device_uuid, job_type, resource_id)
    with _BACKGROUND_ENQUEUE_LOCKS_GUARD:
        lock = _BACKGROUND_ENQUEUE_LOCKS.get(key)
        if lock is None:
            lock = _BACKGROUND_ENQUEUE_LOCKS[key] = threading.Lock()
        return lock


_MAX_UPLOAD_TASKS = 500
_UPLOAD_TASKS = OrderedDict[str, dict]()
_DOCUMENT_LIST_DEFAULT_LIMIT = 50
_DOCUMENT_LIST_MAX_LIMIT = 100


_DOCUMENT_FIELDS = (
    "id, device_uuid, title, {content}, source_url, created_at, updated_at, "
    "document_type, parse_status, quality_status, quality_reason, quality_reason_code, source_file_name, image_assets"
)


def _parse_deps() -> DocumentParseDeps:
    # Resolve nested callbacks here so background tasks also see current router bindings.
    return DocumentParseDeps(
        background_jobs_table=BACKGROUND_JOBS_TABLE,
        mineru_parse_error=MinerUParseError,
        path=Path,
        anyio=anyio,
        build_degraded_web_markdown=build_degraded_web_markdown,
        chunk_and_store=chunk_and_store,
        claim_stale_background_jobs_for_replay=claim_stale_background_jobs_for_replay,
        clean_web_markdown=clean_web_markdown,
        clear_inline_rag_cache=clear_inline_rag_cache,
        create_background_job=create_background_job,
        datetime=datetime,
        detect_scanned_pdf=detect_scanned_pdf,
        evaluate_indexability=evaluate_indexability,
        extract_title_from_markdown=extract_title_from_markdown,
        fetch_clean_markdown=fetch_clean_markdown,
        fetch_clean_markdown_with_source=fetch_clean_markdown_with_source,
        get_latest_background_job=get_latest_background_job,
        get_or_create_collection=get_or_create_collection,
        get_supabase_client=get_supabase_client,
        hashlib=hashlib,
        inspect_web_markdown=inspect_web_markdown,
        internal_error=internal_error,
        is_oss_configured=is_oss_configured,
        logger=logger,
        mark_background_job_failed=mark_background_job_failed,
        mark_background_job_processing=mark_background_job_processing,
        mark_background_job_ready=mark_background_job_ready,
        mimetypes=mimetypes,
        normalize_mineru_markdown=normalize_mineru_markdown,
        normalize_web_document_title=normalize_web_document_title,
        parse_local_document=parse_local_document,
        parse_with_provider=parse_with_provider,
        rewrite_markdown_image_urls=rewrite_markdown_image_urls,
        schedule_background_task=schedule_background_task,
        scoped_client=scoped_client,
        should_skip_vectorization=should_skip_vectorization,
        summarize_voice_note_transcript=summarize_voice_note_transcript,
        transcribe_voice_note=transcribe_voice_note,
        upload_file=upload_file,
        upload_image_assets_from_task_result=upload_image_assets_from_task_result,
        upload_source_original=upload_source_original,
        uuid_lib=uuid_lib,
        background_job_document_parse=_BACKGROUND_JOB_DOCUMENT_PARSE,
        default_markdown_fetch=_DEFAULT_MARKDOWN_FETCH,
        document_parse_error_stale=_DOCUMENT_PARSE_ERROR_STALE,
        document_parse_stale_message=_DOCUMENT_PARSE_STALE_MESSAGE,
        document_parse_stale_minutes=_DOCUMENT_PARSE_STALE_MINUTES,
        document_upload_provider=_DOCUMENT_UPLOAD_PROVIDER,
        document_vectorize_max_attempts=_DOCUMENT_VECTORIZE_MAX_ATTEMPTS,
        index_columns=_INDEX_COLUMNS,
        levels=_LEVELS,
        markdown_upload_provider=_MARKDOWN_UPLOAD_PROVIDER,
        markdown_upload_suffixes=_MARKDOWN_UPLOAD_SUFFIXES,
        max_upload_tasks=_MAX_UPLOAD_TASKS,
        upload_allowed_suffixes=_UPLOAD_ALLOWED_SUFFIXES,
        upload_tasks=_UPLOAD_TASKS,
        upload_tasks_lock=_UPLOAD_TASKS_LOCK,
        voice_allowed_suffixes=_VOICE_ALLOWED_SUFFIXES,
        build_vector_markdown=_build_vector_markdown,
        build_voice_note_raw_content=_build_voice_note_raw_content,
        fallback_link_title=_fallback_link_title,
        has_missing_document_parse_columns=_has_missing_document_parse_columns,
        infer_document_type=_infer_document_type,
        infer_voice_suffix=_infer_voice_suffix,
        link_url_lookup_candidates=_link_url_lookup_candidates,
        missing_source_columns=_missing_source_columns,
        normalize_idempotency_key=_normalize_idempotency_key,
        normalize_link_url_for_storage=_normalize_link_url_for_storage,
        normalize_uploaded_title=_normalize_uploaded_title,
        rename_section_title=_rename_section_title,
        select_with_source_columns=_select_with_source_columns,
        store_validated_document_upload=_store_validated_document_upload,
        store_validated_voice_upload=_store_validated_voice_upload,
        stored_block_anchors=_stored_block_anchors,
        utc_now=_utc_now,
        utc_now_iso=_utc_now_iso,
        chunk_and_store_with_retry=_chunk_and_store_with_retry,
        current_document_title=_current_document_title,
        delete_or_queue_public_object=_delete_or_queue_public_object,
        delete_document_source_objects=_delete_document_source_objects,
        delete_document_vectors=_delete_document_vectors,
        delete_original=_delete_original,
        document_accepts_vectors=_document_accepts_vectors,
        fail_stale_document_parse_jobs=_fail_stale_document_parse_jobs,
        fetch_document=_fetch_document,
        find_existing_link_document=_find_existing_link_document,
        find_idempotent_document=_find_idempotent_document,
        get_background_enqueue_lock=_get_background_enqueue_lock,
        get_upload_task=_get_upload_task,
        insert_document_row=_insert_document_row,
        lookup_upload=_lookup_upload,
        mark_document_parse_error=_mark_document_parse_error,
        persist_indexability=_persist_indexability,
        persist_upload_task=_persist_upload_task,
        process_uploaded_document=_process_uploaded_document,
        recover_upload_task_from_document=_recover_upload_task_from_document,
        refresh_vector_title_context=_refresh_vector_title_context,
        run_document_parse_task=_run_document_parse_task,
        run_markdown_upload_task=_run_markdown_upload_task,
        run_voice_note_task=_run_voice_note_task,
        schedule_upload=_schedule_upload,
        set_document_parse_status=_set_document_parse_status,
        to_upload_task_item=_to_upload_task_item,
        update_document_after_parse=_update_document_after_parse,
        update_upload_task=_update_upload_task,
        vectorize_document_content=_vectorize_document_content,
    )


def _podcast_deps() -> DocumentPodcastDeps:
    return DocumentPodcastDeps(
        claim_stale_background_jobs_for_replay=claim_stale_background_jobs_for_replay,
        create_background_job=create_background_job,
        datetime=datetime,
        get_supabase_client=get_supabase_client,
        has_active_fresh_background_job=has_active_fresh_background_job,
        internal_error=internal_error,
        is_stale_resource=is_stale_resource,
        logger=logger,
        mark_background_job_failed=mark_background_job_failed,
        mark_background_job_processing=mark_background_job_processing,
        mark_background_job_ready=mark_background_job_ready,
        mark_stale_background_jobs_failed=mark_stale_background_jobs_failed,
        schedule_background_task=schedule_background_task,
        scoped_client=scoped_client,
        settings=settings,
        synthesize_measured_podcast=synthesize_measured_podcast,
        synthesize_podcast_to_oss=synthesize_podcast_to_oss,
        delete_or_queue_public_object=_delete_or_queue_public_object,
        background_job_document_podcast=_BACKGROUND_JOB_DOCUMENT_PODCAST,
        doc_podcast_error_messages=_DOC_PODCAST_ERROR_MESSAGES,
        doc_podcast_error_stale=_DOC_PODCAST_ERROR_STALE,
        doc_podcast_fallback_message=_DOC_PODCAST_FALLBACK_MESSAGE,
        doc_podcast_stale_minutes=_DOC_PODCAST_STALE_MINUTES,
        build_single_doc_theme_script_and_transcript=_build_single_doc_theme_script_and_transcript,
        classify_doc_podcast_error=_classify_doc_podcast_error,
        has_missing_transcript_column=_has_missing_transcript_column,
        normalize_idempotency_key=_normalize_idempotency_key,
        fetch_document_podcast_details=_fetch_document_podcast_details,
        generate_audio_and_update_document_podcast=_generate_audio_and_update_document_podcast,
        reap_stale_document_podcasts=_reap_stale_document_podcasts,
        recover_stale_document_podcast_jobs=_recover_stale_document_podcast_jobs,
        to_document_podcast_item=_to_document_podcast_item,
    )


def _persist_indexability(client, doc_id, level: str, override: bool = False) -> bool:
    return parse.persist_indexability(_parse_deps(), client, doc_id, level, override)


def _find_existing_link_document(
    *,
    client,
    device_uuid: str,
    source_url: str,
) -> dict | None:
    return parse.find_existing_link_document(
        _parse_deps(), client=client, device_uuid=device_uuid, source_url=source_url,
    )


def _refresh_vector_title_context(
    *, device_uuid: str, doc_id: str, old_title: str, new_title: str
) -> None:
    return parse.refresh_vector_title_context(
        _parse_deps(), device_uuid=device_uuid, doc_id=doc_id, old_title=old_title, new_title=new_title,
    )


def _sign_document_media(data: dict, *, preview: bool, device_uuid: str | None) -> None:
    document_media_helpers.sign_document_media(
        data, preview=preview, device_uuid=device_uuid,
        extract_key_fn=extract_object_key_from_public_url,
        sign_url_fn=sign_owned_document_image_url, playback_url_fn=playback_url, log=logger,
    )


def _with_document_content_meta(item: dict, *, preview: bool, device_uuid: str | None = None) -> dict:
    return document_media_helpers.with_document_content_meta(
        item, preview=preview, device_uuid=device_uuid, sign_media_fn=_sign_document_media,
    )


def _to_document_podcast_item(item: dict) -> DocumentPodcastItem:
    return document_podcast_script.to_document_podcast_item(item, playback_url_fn=playback_url)


def _deletion_deps() -> DocumentDeletionDeps:
    # Resolve router collaborators at call time, including nested cleanup steps.
    return DocumentDeletionDeps(
        get_supabase_client=get_supabase_client,
        scoped_client=scoped_client,
        get_or_create_collection=get_or_create_collection,
        invalidate_device_inline_cache=clear_inline_rag_cache,
        delete_file_by_public_url=delete_file_by_public_url,
        delete_file_by_object_key=delete_file_by_object_key,
        enqueue_pending_object_deletion_from_public_url=enqueue_pending_object_deletion_from_public_url,
        enqueue_pending_object_deletion_from_key=enqueue_pending_object_deletion_from_key,
        retry_pending_object_deletions=retry_pending_object_deletions,
        is_valid_source_object_key_for_device=is_valid_source_object_key_for_device,
        delete_handwritten_card_vector=delete_handwritten_card_vector,
        delete_memory_vector=delete_memory_vector,
        upload_tasks=_UPLOAD_TASKS,
        upload_tasks_lock=_UPLOAD_TASKS_LOCK,
        logger=logger,
        fetch_document=_fetch_document,
        select_with_source_columns=_select_with_source_columns,
        utc_now_iso=_utc_now_iso,
        is_optional_missing_table_error=_is_optional_missing_table_error,
        internal_error=internal_error,
        background_job_document_parse=_BACKGROUND_JOB_DOCUMENT_PARSE,
        background_job_document_podcast=_BACKGROUND_JOB_DOCUMENT_PODCAST,
        delete_document_vectors=_delete_document_vectors,
        delete_document_source_objects=_delete_document_source_objects,
        delete_original=_delete_original,
        delete_document_podcast_audio_objects=_delete_document_podcast_audio_objects,
        delete_background_jobs_for_document=_delete_background_jobs_for_document,
    )


def _delete_document_vectors(*, device_uuid: str, doc_id: str) -> int:
    return deletion.delete_document_vectors(_deletion_deps(), device_uuid=device_uuid, doc_id=doc_id)


def _delete_or_queue_public_object(**kwargs) -> bool:
    return deletion.delete_or_queue_public_object(_deletion_deps(), **kwargs)


def _delete_document_podcast_audio_objects(
    *,
    client,
    device_uuid: str,
    doc_id: str,
    podcast_rows: list[dict],
) -> int:
    return deletion.delete_document_podcast_audio_objects(
        _deletion_deps(), client=client, device_uuid=device_uuid, doc_id=doc_id, podcast_rows=podcast_rows,
    )


def _delete_original(*, client, device_uuid: str, doc_id: str, object_key: str) -> None:
    return deletion.delete_original(
        _deletion_deps(), client=client, device_uuid=device_uuid, doc_id=doc_id, object_key=object_key,
    )


def _delete_document_source_objects(*, client, device_uuid: str, document: dict) -> int:
    return deletion.delete_document_source_objects(
        _deletion_deps(), client=client, device_uuid=device_uuid, document=document,
    )


def _delete_background_jobs_for_document(*, client, device_uuid: str, doc_id: str, podcast_rows: list[dict]) -> None:
    return deletion.delete_background_jobs_for_document(
        _deletion_deps(), client=client, device_uuid=device_uuid, doc_id=doc_id, podcast_rows=podcast_rows,
    )


def _retry_pending_object_deletions_best_effort(*, client, device_uuid: str) -> None:
    return deletion.retry_pending_object_deletions_best_effort(
        _deletion_deps(), client=client, device_uuid=device_uuid,
    )


def _delete_document_sync(doc_id: UUID, device_uuid: str) -> DocumentDeleteResponse:
    return deletion.delete_document_sync(_deletion_deps(), doc_id, device_uuid)


def _document_accepts_vectors(*, device_uuid: str, doc_id: str) -> bool:
    return parse.document_accepts_vectors(_parse_deps(), device_uuid=device_uuid, doc_id=doc_id)


def _current_document_title(*, device_uuid: str, doc_id: str) -> str:
    return parse.current_document_title(_parse_deps(), device_uuid=device_uuid, doc_id=doc_id)


def _chunk_and_store_with_retry(
    *,
    markdown_text: str,
    device_uuid: str,
    doc_id: str,
    source_url: str = "",
    image_assets: list[dict] | None = None,
    block_anchors: list[ParsedBlockAnchor] | None = None,
) -> dict[str, int | str]:
    return parse.chunk_and_store_with_retry(
        _parse_deps(), markdown_text=markdown_text, device_uuid=device_uuid, doc_id=doc_id,
        source_url=source_url, image_assets=image_assets, block_anchors=block_anchors,
    )


def _vectorize_document_content(
    *,
    markdown_text: str,
    device_uuid: str,
    doc_id: str,
    source_url: str = "",
    image_assets: list[dict] | None = None,
    block_anchors: list[ParsedBlockAnchor] | None = None,
) -> dict[str, int | str] | None:
    return parse.vectorize_document_content(
        _parse_deps(), markdown_text=markdown_text, device_uuid=device_uuid, doc_id=doc_id,
        source_url=source_url, image_assets=image_assets, block_anchors=block_anchors,
    )


def _run_voice_note_task(
    *,
    doc_id: str,
    device_uuid: str,
    title: str,
    original_name: str,
    safe_duration: int,
    trimmed_note: str,
    local_path: str,
    background_job_id: str | None = None,
    hosts: list[str] | None = None,
) -> None:
    return parse.run_voice_note_task(
        _parse_deps(), doc_id=doc_id, device_uuid=device_uuid, title=title, original_name=original_name,
        safe_duration=safe_duration, trimmed_note=trimmed_note, local_path=local_path,
        background_job_id=background_job_id, hosts=hosts,
    )


def _persist_upload_task(task: dict) -> None:
    return parse.persist_upload_task(_parse_deps(), task)


def _get_upload_task(task_id: str) -> dict | None:
    return parse.get_upload_task(_parse_deps(), task_id)


def _recover_upload_task_from_document(*, task_id: str, device_uuid: str) -> dict | None:
    return parse.recover_upload_task_from_document(_parse_deps(), task_id=task_id, device_uuid=device_uuid)


def _fail_stale_document_parse_jobs(client, device_uuid: str) -> int:
    return parse.fail_stale_document_parse_jobs(_parse_deps(), client, device_uuid)


def _update_upload_task(task_id: str, **changes) -> dict | None:
    return parse.update_upload_task(_parse_deps(), task_id, **changes)


def _to_upload_task_item(task: dict) -> DocumentParseTaskItem:
    return parse.to_upload_task_item(_parse_deps(), task)


def _insert_document_row(
    *,
    client,
    device_uuid: str,
    title: str,
    raw_content: str,
    source_url: str | None = None,
    document_type: str,
    parse_status: str,
    source_file_name: str | None = None,
    image_assets: list[dict] | None = None,
    quality_status: str | None = None,
    quality_reason: str | None = None,
    quality_reason_code: str | None = None,
    idempotency_key: str | None = None,
    idempotency_operation: str | None = None,
    idempotency_fingerprint: str | None = None,
    document_purpose: DocumentPurpose | None = None,
) -> dict:
    return parse.insert_document_row(
        _parse_deps(), client=client, device_uuid=device_uuid, title=title, raw_content=raw_content,
        source_url=source_url, document_type=document_type, parse_status=parse_status,
        source_file_name=source_file_name, image_assets=image_assets, quality_status=quality_status,
        quality_reason=quality_reason, quality_reason_code=quality_reason_code,
        idempotency_key=idempotency_key,
        idempotency_operation=idempotency_operation,
        idempotency_fingerprint=idempotency_fingerprint,
        document_purpose=document_purpose,
    )


def _find_idempotent_document(
    *,
    client,
    device_uuid: str,
    key: str | None,
    idempotency_operation: str | None = None,
    idempotency_fingerprint: str | None = None,
) -> dict | None:
    return parse.find_idempotent_document(
        _parse_deps(),
        client=client,
        device_uuid=device_uuid,
        key=key,
        idempotency_operation=idempotency_operation,
        idempotency_fingerprint=idempotency_fingerprint,
    )


def _update_document_after_parse(
    *,
    client,
    doc_id: str,
    device_uuid: str,
    title: str,
    raw_content: str,
    source_url: str | None,
    document_type: str,
    parse_status: str,
    source_file_name: str | None,
    image_assets: list[dict] | None = None,
    indexability_level: str,
    indexability_override: bool = False,
) -> None:
    return parse.update_document_after_parse(
        _parse_deps(), client=client, doc_id=doc_id, device_uuid=device_uuid, title=title,
        raw_content=raw_content, source_url=source_url, document_type=document_type,
        parse_status=parse_status, source_file_name=source_file_name, image_assets=image_assets,
        indexability_level=indexability_level, indexability_override=indexability_override,
    )


def _mark_document_parse_error(
    *,
    client,
    doc_id: str,
    device_uuid: str,
) -> None:
    return parse.mark_document_parse_error(
        _parse_deps(), client=client, doc_id=doc_id, device_uuid=device_uuid,
    )


def _set_document_parse_status(
    *,
    client,
    doc_id: str,
    device_uuid: str,
    parse_status: str,
) -> None:
    return parse.set_document_parse_status(
        _parse_deps(), client=client, doc_id=doc_id, device_uuid=device_uuid, parse_status=parse_status,
    )


def _run_document_parse_task(
    *,
    task_id: str,
    doc_id: str,
    device_uuid: str,
    local_path: str,
    background_job_id: str | None = None,
    hosts: list[str] | None = None,
    force_index: bool = False,
) -> None:
    return parse.run_document_parse_task(
        _parse_deps(), task_id=task_id, doc_id=doc_id, device_uuid=device_uuid, local_path=local_path,
        background_job_id=background_job_id, hosts=hosts, force_index=force_index,
    )


def _run_markdown_upload_task(
    *,
    task_id: str,
    doc_id: str,
    device_uuid: str,
    local_path: str,
    background_job_id: str | None = None,
    hosts: list[str] | None = None,
) -> None:
    return parse.run_markdown_upload_task(
        _parse_deps(), task_id=task_id, doc_id=doc_id, device_uuid=device_uuid, local_path=local_path,
        background_job_id=background_job_id, hosts=hosts,
    )


def _fetch_document_podcast_details(
    *,
    client,
    filters: list[tuple[str, str]],
    order_latest: bool = False,
    limit: int = 1,
) -> list[dict]:
    return podcast.fetch_document_podcast_details(
        _podcast_deps(), client=client, filters=filters, order_latest=order_latest, limit=limit,
    )


def _recover_stale_document_podcast_jobs(
    *,
    client,
    device_uuid: str,
    background_tasks: BackgroundTasks,
) -> set[str]:
    return podcast.recover_stale_document_podcast_jobs(
        _podcast_deps(), client=client, device_uuid=device_uuid, background_tasks=background_tasks,
    )


def _reap_stale_document_podcasts(
    client,
    device_uuid: str,
    doc_id: str | None = None,
    background_tasks: BackgroundTasks | None = None,
) -> set[str]:
    return podcast.reap_stale_document_podcasts(_podcast_deps(), client, device_uuid, doc_id, background_tasks)


def _generate_audio_and_update_document_podcast(
    podcast_id: str,
    device_uuid: str,
    script_text: str,
    tts_voice: str | None = None,
    speech_rate: str | None = None,
    background_job_id: str | None = None,
    hosts: list[str] | None = None,
) -> None:
    return podcast.generate_audio_and_update_document_podcast(
        _podcast_deps(), podcast_id, device_uuid, script_text, tts_voice, speech_rate, background_job_id,
        hosts,
    )


@router.post("/", response_model=DocumentCreateResponse, status_code=201, dependencies=[Depends(enforce_paid_rate_limit)])
async def create_document(
    payload: DocumentCreate,
    background_tasks: BackgroundTasks,
    device_uuid: str = Depends(get_device_uuid),
    idempotency_key: str | None = Header(default=None, alias="X-Idempotency-Key"),
) -> DocumentCreateResponse:
    """Create a document for current anonymous device."""
    return await anyio.to_thread.run_sync(
        _create_document_sync, payload, background_tasks, device_uuid, idempotency_key,
    )


def _create_document_sync(
    payload: DocumentCreate,
    background_tasks: BackgroundTasks,
    device_uuid: str,
    idempotency_key: str | None,
) -> DocumentCreateResponse:
    return parse.create_document_sync(_parse_deps(), payload, background_tasks, device_uuid, idempotency_key)


@router.post("/voice-notes/upload", response_model=DocumentCreateResponse, status_code=201, dependencies=[Depends(enforce_paid_rate_limit)])
async def upload_voice_note(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    duration_sec: int = Form(...),
    note: str = Form(""),
    document_purpose: DocumentPurpose | None = Form(default=None),
    device_uuid: str = Depends(get_device_uuid),
    idempotency_key: str | None = Header(default=None, alias="X-Idempotency-Key"),
) -> DocumentCreateResponse:
    """Upload a recorded voice note and persist a placeholder document row."""
    return await parse.upload_voice_note(
        _parse_deps(), background_tasks, file, duration_sec, note, device_uuid, idempotency_key,
        document_purpose=document_purpose,
    )


@router.get("/", response_model=list[DocumentItem])
async def list_documents(
    limit: int = Query(_DOCUMENT_LIST_DEFAULT_LIMIT, ge=1, le=_DOCUMENT_LIST_MAX_LIMIT),
    offset: int = Query(0, ge=0),
    device_uuid: str = Depends(get_device_uuid),
) -> list[DocumentItem]:
    """List documents for current anonymous device without returning full article bodies."""
    return await anyio.to_thread.run_sync(_list_documents_sync, limit, offset, device_uuid)


def _list_documents_sync(limit: int, offset: int, device_uuid: str) -> list[DocumentItem]:
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        _retry_pending_object_deletions_best_effort(client=client, device_uuid=device_uuid)

        def fetch(columns: str):
            return (client.table("documents").select(columns).eq("device_uuid", device_uuid)
                    .order("created_at", desc=True).range(offset, offset + limit - 1).execute())

        try:
            result = _select_with_source_columns(fetch, _DOCUMENT_FIELDS.format(content="content_preview, raw_content_length"))
        except Exception as exc:
            if not _has_missing_document_list_columns(exc):
                raise
            logger.warning("Document preview columns missing, falling back to raw content")
            try:
                result = _select_with_source_columns(fetch, _DOCUMENT_FIELDS.format(content="raw_content"))
            except Exception as legacy_exc:
                if not _has_missing_document_parse_columns(legacy_exc):
                    raise
                logger.warning("Document parse metadata missing, using minimal legacy list")
                result = fetch("id, device_uuid, title, raw_content, created_at")
        return [
            DocumentItem(**_with_document_content_meta(item, preview=True, device_uuid=device_uuid))
            for item in (result.data or [])
        ]
    except Exception as exc:
        raise internal_error(exc, label="List documents failed") from exc


@router.delete("/{doc_id}", response_model=DocumentDeleteResponse)
async def delete_document(
    doc_id: UUID,
    device_uuid: str = Depends(get_device_uuid),
) -> DocumentDeleteResponse:
    """Delete one document and its server-side derived records for this device."""
    return await anyio.to_thread.run_sync(_delete_document_sync, doc_id, device_uuid)


@router.get("/audio-proxy")
async def proxy_audio_download(
    url: str,
    device_uuid: str = Depends(get_device_uuid),
    range_header: str | None = Header(default=None, alias="Range"),
):
    """Proxy remote podcast audio for same-origin downloads on Android/WebView."""
    try:
        url = playback_url(url, device_uuid)
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail="Audio access denied") from exc
    target_url = await anyio.to_thread.run_sync(_validate_audio_proxy_url, url)
    trimmed = range_header.strip() if isinstance(range_header, str) else ""
    request_headers = None
    if (
        len(trimmed) <= 128
        and re.fullmatch(r"bytes=\d*-\d*(?:,\s*\d*-\d*)*", trimmed)
        and all(part.strip() != "-" for part in trimmed[6:].split(","))
    ):
        request_headers = {"Range": trimmed}

    try:
        stream = await open_public_stream(
            target_url,
            headers=request_headers,
            allowed_hosts=parse_allowed_hosts(settings.outbound_http_allowed_hosts),
            timeout=upstream_timeout(90.0),
        )
    except httpx.HTTPError as exc:
        raise internal_error(exc, label="Audio proxy fetch failed", status_code=502) from exc

    upstream = stream.response
    if upstream.status_code >= 400:
        await upstream.aclose()
        await stream.client.aclose()
        if upstream.status_code == 416:
            raise HTTPException(status_code=416, detail="Requested range not satisfiable")
        raise HTTPException(
            status_code=502,
            detail=f"Audio proxy upstream failed: {upstream.status_code}",
        )

    content_type = (upstream.headers.get("content-type") or "").split(";")[0].strip()
    guessed_type, _ = mimetypes.guess_type(stream.final_url)
    resolved_content_type = content_type or guessed_type or "audio/mpeg"
    suffix = Path(urlparse(stream.final_url).path).suffix.lower()
    if not resolved_content_type.startswith("audio/") and suffix not in _AUDIO_PROXY_ALLOWED_SUFFIXES:
        await upstream.aclose()
        await stream.client.aclose()
        raise HTTPException(status_code=415, detail="Upstream resource is not audio")

    headers = {
        "Cache-Control": "no-store",
        "Content-Disposition": 'inline; filename="podcast.mp3"',
    }
    if accept_ranges := upstream.headers.get("accept-ranges"):
        headers["Accept-Ranges"] = accept_ranges
    elif upstream.status_code == 206:
        headers["Accept-Ranges"] = "bytes"
    if content_range := upstream.headers.get("content-range"):
        headers["Content-Range"] = content_range
    content_length = upstream.headers.get("content-length")
    if content_length:
        try:
            parsed_length = int(content_length)
        except ValueError:
            parsed_length = 0
        if parsed_length > settings.audio_proxy_max_bytes:
            await upstream.aclose()
            await stream.client.aclose()
            raise HTTPException(status_code=413, detail="Audio file is too large")
        headers["Content-Length"] = content_length

    return StreamingResponse(
        iter_limited_stream(stream, max_bytes=settings.audio_proxy_max_bytes),
        status_code=206 if upstream.status_code == 206 else 200,
        media_type=resolved_content_type,
        headers=headers,
    )


@router.post("/import-link", response_model=DocumentLinkImportResponse, status_code=201, dependencies=[Depends(enforce_paid_rate_limit)])
async def import_link_document(
    payload: DocumentLinkImportRequest,
    device_uuid: str = Depends(get_device_uuid),
    idempotency_key: str | None = Header(default=None, alias="X-Idempotency-Key"),
) -> DocumentLinkImportResponse:
    """Import a web link through Jina Reader and persist it as a link document."""
    return await anyio.to_thread.run_sync(_import_link_document_sync, payload, device_uuid, idempotency_key)


def _import_link_document_sync(
    payload: DocumentLinkImportRequest,
    device_uuid: str,
    idempotency_key: str | None,
) -> DocumentLinkImportResponse:
    return parse.import_link_document_sync(_parse_deps(), payload, device_uuid, idempotency_key)


def _fetch_document(client, device_uuid: str, doc_id: UUID, fields: str):
    return (client.table("documents").select(fields).eq("id", str(doc_id))
            .eq("device_uuid", device_uuid).limit(1).execute())


@router.get("/{doc_id}/source-url", response_model=DocumentSourceUrlResponse)
async def get_document_source_url(
    doc_id: UUID, device_uuid: str = Depends(get_device_uuid),
) -> DocumentSourceUrlResponse:
    return await anyio.to_thread.run_sync(_get_document_source_url_sync, doc_id, device_uuid)


def _get_document_source_url_sync(doc_id: UUID, device_uuid: str) -> DocumentSourceUrlResponse:
    client = scoped_client(get_supabase_client(), device_uuid)
    try:
        result = _fetch_document(client, device_uuid, doc_id, "parse_status, source_object_key, source_mime_type, source_file_name")
    except Exception as exc:
        if _missing_source_columns(exc):
            raise HTTPException(status_code=404, detail="Original not available") from exc
        raise internal_error(exc, label="Read original failed") from exc
    row = (result.data or [{}])[0]
    if row.get("parse_status") == "deleting":
        raise HTTPException(status_code=404, detail="Original not available")
    key = row.get("source_object_key")
    if not key:
        raise HTTPException(status_code=404, detail="Original not available")
    try:
        url = sign_source_url(key, device_uuid, expires_sec=900)
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail="Original access denied") from exc
    except Exception as exc:
        raise internal_error(exc, label="Sign original failed") from exc
    return DocumentSourceUrlResponse(
        doc_id=str(doc_id), signed_url=url, expires_in_sec=900,
        mime_type=row.get("source_mime_type"), file_name=row.get("source_file_name"),
    )


@router.post("/check-duplicate", response_model=DocumentDuplicateCheckResponse)
async def check_document_duplicate(
    request: DocumentDuplicateCheckRequest, device_uuid: str = Depends(get_device_uuid),
) -> DocumentDuplicateCheckResponse:
    return await anyio.to_thread.run_sync(_check_document_duplicate_sync, request, device_uuid)


def _check_document_duplicate_sync(
    request: DocumentDuplicateCheckRequest, device_uuid: str,
) -> DocumentDuplicateCheckResponse:
    return parse.check_document_duplicate_sync(_parse_deps(), request, device_uuid)


@router.post("/upload", response_model=DocumentUploadResponse, status_code=202, dependencies=[Depends(enforce_paid_rate_limit)])
async def upload_document_for_parse(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    device_uuid: str = Depends(get_device_uuid),
    idempotency_key: str | None = Header(default=None, alias="X-Idempotency-Key"),
    retain_source: bool = Form(default=True),
    force_index: Annotated[bool, Form()] = False,
    document_purpose: Annotated[
        DocumentPurpose | None, BeforeValidator(lambda v: v.strip().lower() if isinstance(v, str) else v), Form(),
    ] = None,
) -> DocumentUploadResponse:
    """Create a parse task for a local PDF / DOC / DOCX style document."""
    return await parse.upload_document_for_parse(
        _parse_deps(), background_tasks, file, device_uuid, idempotency_key, retain_source, force_index,
        document_purpose,
    )


def _lookup_upload(device_uuid: str, key: str) -> dict | None:
    return parse.lookup_upload(_parse_deps(), device_uuid, key)


def _process_uploaded_document(
    *, client, tmp_path: Path, device_uuid: str, doc_id: str, suffix: str, retain_source: bool,
) -> None:
    return parse.process_uploaded_document(
        _parse_deps(), client=client, tmp_path=tmp_path, device_uuid=device_uuid, doc_id=doc_id,
        suffix=suffix, retain_source=retain_source,
    )


def _schedule_upload(
    background_tasks: BackgroundTasks, tmp_path: Path, device_uuid: str,
    original_name: str, suffix: str, key: str | None, retain_source: bool = True, force_index: bool = False,
    document_purpose: DocumentPurpose | None = None,
) -> DocumentUploadResponse:
    return parse.schedule_upload(
        _parse_deps(), background_tasks, tmp_path, device_uuid, original_name, suffix, key,
        retain_source, force_index, document_purpose,
    )


@router.get("/tasks/{task_id}", response_model=DocumentParseTaskItem)
@_offload_sync_route
def get_document_parse_task(
    task_id: UUID,
    device_uuid: str = Depends(get_device_uuid),
) -> DocumentParseTaskItem:
    """Get current parse task status for this device."""
    return parse.get_document_parse_task(_parse_deps(), task_id, device_uuid)


@router.get("/{doc_id}", response_model=DocumentItem)
async def get_document(
    doc_id: UUID,
    device_uuid: str = Depends(get_device_uuid),
) -> DocumentItem:
    """Fetch one full document body for current anonymous device."""
    return await anyio.to_thread.run_sync(_get_document_sync, doc_id, device_uuid)


def _get_document_sync(doc_id: UUID, device_uuid: str) -> DocumentItem:
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        try:
            result = _select_with_source_columns(
                lambda fields: _fetch_document(client, device_uuid, doc_id, fields),
                _DOCUMENT_FIELDS.format(content="raw_content"),
            )
        except Exception as exc:
            if not _has_missing_document_parse_columns(exc):
                raise
            logger.warning(
                "documents parse metadata columns missing, falling back to legacy detail select. "
                "Run migration 007_add_documents_parse_metadata.sql to finish Quest 7.3."
            )
            result = (
                client.table("documents")
                .select("id, device_uuid, title, raw_content, created_at")
                .eq("id", str(doc_id))
                .eq("device_uuid", device_uuid)
                .limit(1)
                .execute()
            )
        docs = result.data or []
        if not docs:
            raise HTTPException(status_code=404, detail="Document not found")
        return DocumentItem(**_with_document_content_meta(docs[0], preview=False, device_uuid=device_uuid))
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Get document failed") from exc


@router.post("/{doc_id}/revectorize", response_model=DocumentRevectorizeResponse, dependencies=[Depends(enforce_paid_rate_limit)])
async def revectorize_document(
    doc_id: UUID,
    device_uuid: str = Depends(get_device_uuid),
    payload: Annotated[DocumentRevectorizeRequest | None, Body()] = None,
) -> DocumentRevectorizeResponse:
    """Retry vectorization for one readable document without bypassing quality gates."""
    return await anyio.to_thread.run_sync(
        _revectorize_document_sync, doc_id, device_uuid, settings.background_worker_mode == "pg_worker", None, payload,
    )


def _revectorize_document_sync(
    doc_id: UUID,
    device_uuid: str,
    enqueue: bool,
    client=None,
    payload: DocumentRevectorizeRequest | None = None,
) -> DocumentRevectorizeResponse:
    return parse.revectorize_document_sync(_parse_deps(), doc_id, device_uuid, enqueue, client, payload)


@router.patch("/{doc_id}/purpose", response_model=DocumentPurposeUpdateResponse)
def update_document_purpose(
    doc_id: UUID, payload: DocumentPurposeUpdateRequest, device_uuid: str = Depends(get_device_uuid),
) -> DocumentPurposeUpdateResponse:
    client = scoped_client(get_supabase_client(), device_uuid)
    rows = _fetch_document(client, device_uuid, doc_id, "id, parse_status").data
    if not rows or rows[0].get("parse_status") == "deleting":
        raise HTTPException(404, "Document not found")
    try:
        result = (client.table("documents").update({
            "document_purpose": payload.document_purpose, "updated_at": _utc_now_iso(),
        }).eq("id", str(doc_id)).execute())
    except Exception as exc:
        if _missing_source_columns(exc) and "document_purpose" in str(exc).lower():
            raise HTTPException(503, "Document purpose requires migration 017") from exc
        raise
    if not result.data:
        raise HTTPException(404, "Document not found")
    return DocumentPurposeUpdateResponse(doc_id=doc_id, document_purpose=payload.document_purpose)


@router.patch("/{doc_id}/title", response_model=DocumentTitleUpdateResponse, dependencies=[Depends(enforce_paid_rate_limit)])
async def update_document_title(
    doc_id: UUID,
    payload: DocumentTitleUpdateRequest,
    device_uuid: str = Depends(get_device_uuid),
) -> DocumentTitleUpdateResponse:
    """Rename one document and refresh its vector title context WITHOUT re-embedding (A-Q5 / WB-Q2).

    Only the title changes; raw content is untouched, so we must NOT re-run the
    expensive embedding (the original waste). But the title is baked into each
    chunk's ``section_title`` metadata and the leading line of the chunk
    ``content``, which surface in inline RAG / 联想 snippets -- so we swap old->new
    title in just those stored fields via ``collection.update`` while passing the
    existing embeddings back unchanged (zero embedding cost). The displayed doc
    name is resolved client-side from the documents cache; clients pull a targeted
    delta on ``title_synced``.
    """
    return await anyio.to_thread.run_sync(_update_document_title_sync, doc_id, payload, device_uuid)


def _update_document_title_sync(
    doc_id: UUID,
    payload: DocumentTitleUpdateRequest,
    device_uuid: str,
) -> DocumentTitleUpdateResponse:
    return parse.update_document_title_sync(_parse_deps(), doc_id, payload, device_uuid)


@router.get("/{doc_id}/podcast/latest", response_model=DocumentPodcastItem)
@_offload_sync_route
def get_latest_document_podcast(
    doc_id: UUID,
    background_tasks: BackgroundTasks,
    device_uuid: str = Depends(get_device_uuid),
) -> DocumentPodcastItem:
    """Get latest single-document podcast for this doc and device."""
    return podcast.get_latest_document_podcast(_podcast_deps(), doc_id, background_tasks, device_uuid)


@router.post("/{doc_id}/podcast/generate", response_model=DocumentPodcastItem, status_code=201, dependencies=[Depends(enforce_paid_rate_limit)])
@_offload_sync_route
def generate_document_podcast(
    doc_id: UUID,
    payload: DocumentPodcastGenerateRequest,
    background_tasks: BackgroundTasks,
    device_uuid: str = Depends(get_device_uuid),
    idempotency_key: str | None = Header(default=None, alias="X-Idempotency-Key"),
) -> DocumentPodcastItem:
    """Generate a single-document podcast in isolated table (not mind sync archive)."""
    return podcast.generate_document_podcast(
        _podcast_deps(), doc_id, payload, background_tasks, device_uuid, idempotency_key,
    )


@router.put("/{doc_id}/podcast/{podcast_id}/progress", response_model=DocumentPodcastProgressUpdateResponse)
@_offload_sync_route
def update_document_podcast_progress(
    doc_id: UUID,
    podcast_id: UUID,
    payload: DocumentPodcastProgressUpdateRequest,
    device_uuid: str = Depends(get_device_uuid),
) -> DocumentPodcastProgressUpdateResponse:
    """Update playback progress of a single-document podcast."""
    return podcast.update_document_podcast_progress(_podcast_deps(), doc_id, podcast_id, payload, device_uuid)
