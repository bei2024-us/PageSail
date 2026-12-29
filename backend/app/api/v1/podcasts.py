"""API routes for Podcast & Mind Sync V2."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import functools
import json
import logging
import threading
from typing import Any, get_args
from weakref import WeakValueDictionary
from uuid import UUID

import anyio
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request

from app.core.background_executor import schedule_background_task
from app.core.db import get_supabase_client
from app.core.deps import get_device_uuid
from app.core.errors import internal_error
from app.core.rate_limit import enforce_paid_rate_limit
from app.core.scoped_db import scoped_client
from app.schemas.podcast_orchestration import (
    PODCAST_CAPABILITIES,
    PodcastAutoTriggerRequest,
    PodcastAutoTriggerResponse,
    PodcastCacheStats,
    PodcastEpisodeDeleteResponse,
    PodcastEpisodeItem,
    PodcastEpisodeProgressRequest,
    PodcastEpisodeProgressResponse,
    PodcastGenerateRequest,
    PodcastOutlineSection,
    PodcastPlanRequest,
    PodcastScope,
    PodcastScriptEngine,
    PodcastScriptUpdateRequest,
    PodcastSourceOptions,
    PodcastSegmentItem,
    PodcastSynthesizeRequest,
)
from app.services.document_digest_service import get_or_create_document_digest
from app.services.mind_sync_context_service import build_mind_sync_context
from app.services.object_deletion_service import enqueue_pending_object_deletion_from_public_url
from app.services.podcast_llm_adapter import (
    PodcastLlmError,
    ResolvedPodcastLlm,
    complete_podcast_llm_text,
    resolve_podcast_llm_for_request,
    resolve_podcast_llm_optional,
)
from app.services.podcast_planner_service import (
    PodcastPlanResult,
    compute_options_fingerprint,
    compute_segment_fingerprint,
    plan_podcast_episode,
)
from app.services.podcast_segment_tts_service import (
    load_assets_by_fingerprint,
    synthesize_episode_segments,
)
from app.services.prompt_safety import sanitize_untrusted_audio_text
from app.utils.oss_client import playback_url

router = APIRouter(prefix="/api/v1/podcasts", tags=["Podcast Orchestration"])
logger = logging.getLogger(__name__)


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _offload_sync_route(fn):
    @functools.wraps(fn)
    async def wrapper(*args, **kwargs):
        return await anyio.to_thread.run_sync(functools.partial(fn, *args, **kwargs))

    return wrapper


def _build_episode_response(
    client,
    device_uuid: str,
    episode: dict[str, Any],
    segments: list[dict[str, Any]],
    *,
    cached_map: dict[str, dict[str, Any]] | None = None,
) -> PodcastEpisodeItem:
    if cached_map is None:
        fingerprints = [str(seg.get("content_fingerprint") or "") for seg in segments]
        cached_map = load_assets_by_fingerprint(client, device_uuid, fingerprints)

    seg_items: list[PodcastSegmentItem] = []
    transcript: list[dict[str, Any]] = []
    script_lines: list[str] = []
    reused = 0
    pending_synth = 0
    ready_count = 0
    failed_count = 0

    for idx, seg in enumerate(segments):
        fp = str(seg.get("content_fingerprint") or "")
        cache_hit = fp in cached_map
        status = str(seg.get("status") or "pending")
        if cache_hit:
            reused += 1
        elif status != "ready":
            pending_synth += 1
        if status == "ready":
            ready_count += 1
        elif status == "failed":
            failed_count += 1

        refs = seg.get("evidence_refs") if isinstance(seg.get("evidence_refs"), list) else []
        primary = refs[0] if refs and isinstance(refs[0], dict) else {}
        start_ms = seg.get("start_ms")
        end_ms = seg.get("end_ms")
        speaker = str(seg.get("speaker") or "主持人A")
        text = str(seg.get("text") or "")

        seg_items.append(
            PodcastSegmentItem(
                segment_id=seg["id"],
                episode_id=seg["episode_id"],
                position=int(seg.get("position", idx)),
                section_title=str(seg.get("section_title") or ""),
                speaker="主持人A" if speaker == "主持人A" else "主持人B",
                voice=str(seg.get("voice") or episode.get("host_a") or "Cherry"),
                speech_rate=seg.get("speech_rate") or episode.get("speech_rate") or "normal",
                text=text,
                evidence_refs=refs,
                content_fingerprint=fp,
                status=status if status in ("pending", "synthesizing", "ready", "failed") else "pending",
                audio_asset_id=seg.get("audio_asset_id") or (cached_map[fp]["id"] if cache_hit else None),
                cache_hit=cache_hit,
                duration_ms=int(seg.get("duration_ms") or (cached_map[fp].get("duration_ms", 0) if cache_hit else 0)),
                start_ms=start_ms if isinstance(start_ms, int) else None,
                end_ms=end_ms if isinstance(end_ms, int) else None,
                error_code=seg.get("error_code"),
                error_message=seg.get("error_message"),
            )
        )
        script_lines.append(f"{speaker}：{text}")
        transcript.append(
            {
                "id": f"chunk-{idx + 1}",
                "speaker": speaker,
                "text": text,
                "voice": seg.get("voice"),
                "startTime": (start_ms / 1000.0) if isinstance(start_ms, int) else None,
                "endTime": (end_ms / 1000.0) if isinstance(end_ms, int) else None,
                "measuredTiming": isinstance(start_ms, int) and isinstance(end_ms, int),
                "source_doc_id": str(primary.get("doc_id") or ""),
                "source_paragraph_id": primary.get("paragraph_id"),
                "source_paragraph_index": int(primary["paragraph_index"]) if isinstance(primary.get("paragraph_index"), int) else 0,
                "evidence_refs": refs,
            }
        )

    raw_outline = episode.get("outline") if isinstance(episode.get("outline"), list) else []
    outline = [PodcastOutlineSection.model_validate(item) for item in raw_outline if isinstance(item, dict)]
    raw_audio_url = str(episode.get("stitched_audio_url") or "")
    signed_audio = playback_url(raw_audio_url, device_uuid) if raw_audio_url else ""

    engine = episode.get("script_engine")
    review_meta = episode.get("review_meta") or {}
    if engine not in get_args(PodcastScriptEngine):
        # Old scripts are editable, but must never be credited to a model or reviewer.
        review_meta = {"reviewed": False, "legacy_script_engine": engine}
        engine = "user_edited"
    return PodcastEpisodeItem(
        episode_id=episode["id"],
        device_uuid=device_uuid,
        scope=episode.get("scope", "single_doc"),
        source_doc_ids=[str(d) for d in (episode.get("source_doc_ids") or [])],
        legacy_document_podcast_id=episode.get("legacy_document_podcast_id"),
        legacy_mind_sync_archive_id=episode.get("legacy_mind_sync_archive_id"),
        mode=episode.get("mode", "overview"),
        focus_topic=str(episode.get("focus_topic") or ""),
        target_length=episode.get("target_length", "medium"),
        density=episode.get("density", "balanced"),
        host_a=str(episode.get("host_a") or "Cherry"),
        host_b=str(episode.get("host_b") or "Ethan"),
        speech_rate=episode.get("speech_rate", "normal"),
        host_mode=episode.get("host_mode") or "solo",
        preset_id=episode.get("preset_id") or "",
        preset_name=episode.get("preset_name") or "",
        review_meta=review_meta,
        script_engine=engine,
        fallback_reason=episode.get("fallback_reason"),
        theme=str(episode.get("theme") or ""),
        outline=outline,
        status=episode.get("status", "draft"),
        revision=int(episode.get("revision") or 1),
        options_fingerprint=str(episode.get("options_fingerprint") or ""),
        stitched_audio_url=signed_audio,
        duration_sec=int(episode.get("duration_sec") or 0),
        progress_sec=int(episode.get("progress_sec") or 0),
        error_code=episode.get("error_code"),
        error_message=episode.get("error_message"),
        script_text="\n".join(script_lines),
        transcript=transcript,
        segments=seg_items,
        cache_stats=PodcastCacheStats(
            total_segments=len(seg_items),
            reused_segments=reused,
            pending_synthesis_segments=pending_synth,
            ready_segments=ready_count,
            failed_segments=failed_count,
        ),
        capabilities=list(PODCAST_CAPABILITIES),
        created_at=episode["created_at"],
        updated_at=episode["updated_at"],
    )


def _fetch_episode_and_segments(client, device_uuid: str, episode_id: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    rows = (
        client.table("podcast_episodes")
        .select("*")
        .eq("id", episode_id)
        .eq("device_uuid", device_uuid)
        .limit(1)
        .execute()
        .data
        or []
    )
    if not rows:
        raise HTTPException(status_code=404, detail="Podcast episode not found")
    segments = (
        client.table("podcast_segments")
        .select("*")
        .eq("episode_id", episode_id)
        .eq("device_uuid", device_uuid)
        .order("position")
        .execute()
        .data
        or []
    )
    return rows[0], segments


def _fetch_source_docs(client, device_uuid: str, scope: str, doc_ids: list[UUID]) -> list[dict[str, Any]]:
    if doc_ids:
        str_ids = [str(d) for d in doc_ids]
        rows = (
            client.table("documents")
            .select("id, title, raw_content, parse_status, created_at")
            .eq("device_uuid", device_uuid)
            .in_("id", str_ids)
            .execute()
            .data
            or []
        )
        by_id = {str(r["id"]): r for r in rows if r.get("parse_status") != "deleting"}
        if any(doc_id not in by_id for doc_id in str_ids):
            raise HTTPException(status_code=404, detail="Selected document not found")
        return [by_id[doc_id] for doc_id in str_ids]
    if scope == "single_doc":
        raise HTTPException(status_code=400, detail="source_doc_ids is required for single_doc scope")
    rows = (
        client.table("documents")
        .select("id, title, raw_content, parse_status, created_at")
        .eq("device_uuid", device_uuid)
        .neq("parse_status", "deleting")
        .order("created_at", desc=True)
        .limit(5)
        .execute()
        .data
        or []
    )
    active = [r for r in rows if r.get("parse_status") != "deleting"]
    if not active:
        raise HTTPException(status_code=400, detail="No documents available for mind sync episode")
    return active


# Serialize just the check/insert window for manual and automatic requests on this worker.
_generation_locks = WeakValueDictionary()
_generation_guard = threading.Lock()


def _generation_lock(device_uuid: str) -> threading.Lock:
    with _generation_guard:
        return _generation_locks.setdefault(device_uuid, threading.Lock())


def _llm_http_error(exc: PodcastLlmError) -> HTTPException:
    return HTTPException(exc.status_code, detail={"code": exc.error_code, "message": exc.user_message})


def _script_options(payload: PodcastSourceOptions) -> dict[str, Any]:
    return {
        "scope": payload.scope, "mode": payload.mode, "focus_topic": payload.focus_topic.strip(),
        "target_length": payload.target_length, "density": payload.density, "host_mode": payload.host_mode,
        "host_a": payload.host_a, "host_b": payload.host_b, "speech_rate": payload.speech_rate,
    }


def _episode_options(payload: PodcastSourceOptions, docs: list[dict]) -> dict[str, Any]:
    options = {**_script_options(payload), "source_doc_ids": [str(doc["id"]) for doc in docs]}
    return {
        **options, "options_fingerprint": compute_options_fingerprint(**options),
        "preset_id": payload.preset_id, "preset_name": payload.preset_name,
    }


def _plan_episode(client, device_uuid: str, payload: PodcastSourceOptions, docs: list[dict],
                  resolved: ResolvedPodcastLlm) -> PodcastPlanResult:
    context = None
    digests = None
    if payload.scope == "mind_sync":
        context = build_mind_sync_context(
            client=client, device_uuid=device_uuid, docs=docs, resolved_llm=resolved,
            complete_fn=complete_podcast_llm_text,
        )
    else:
        digests = [
            get_or_create_document_digest(
                client=client, device_uuid=device_uuid, doc=doc, resolved_llm=resolved,
                complete_fn=complete_podcast_llm_text,
            ) for doc in docs
        ]
    return plan_podcast_episode(
        docs=docs, **_script_options(payload), resolved_llm=resolved, doc_digests=digests,
        mind_sync_context=context, llm_complete_fn=complete_podcast_llm_text,
    )


def _plan_fields(plan: PodcastPlanResult) -> dict[str, Any]:
    return {
        "theme": plan.theme, "outline": [item.model_dump() for item in plan.outline],
        "script_engine": plan.script_engine, "review_meta": plan.review_meta,
    }


def _insert_episode(client, device_uuid: str, options: dict, **fields) -> dict:
    now = _utc_now_iso()
    rows = client.table("podcast_episodes").insert({
        **options, **fields, "device_uuid": device_uuid, "revision": 1,
        "stitched_audio_url": "", "duration_sec": 0, "progress_sec": 0, "created_at": now, "updated_at": now,
    }).execute().data
    if not rows:
        raise HTTPException(500, detail="Failed to create podcast episode")
    return rows[0]


def _planned_segments(plan: PodcastPlanResult) -> list[dict]:
    return [
        {"section_title": seg.section_title, "speaker": seg.speaker, "voice": seg.voice, "text": seg.text,
         "evidence_refs": [ref.model_dump() for ref in seg.evidence_refs]}
        for seg in plan.segments
    ]


def _insert_segments(client, device_uuid: str, episode_id: str, segments: list[dict], speech_rate: str) -> list[dict]:
    fingerprints = [compute_segment_fingerprint(text=s["text"], voice=s["voice"], speech_rate=speech_rate)
                    for s in segments]
    assets = load_assets_by_fingerprint(client, device_uuid, fingerprints)
    rows = []
    now = _utc_now_iso()
    for idx, (segment, fp) in enumerate(zip(segments, fingerprints)):
        cached = assets.get(fp)
        rows.append({
            **segment, "episode_id": episode_id, "device_uuid": device_uuid, "position": idx,
            "speech_rate": speech_rate, "content_fingerprint": fp, "status": "ready" if cached else "pending",
            "audio_asset_id": cached["id"] if cached else None,
            "duration_ms": int(cached.get("duration_ms") or 0) if cached else 0, "updated_at": now,
        })
    return client.table("podcast_segments").insert(rows).execute().data or []


@router.post("/episodes/plan", response_model=PodcastEpisodeItem, status_code=201,
             dependencies=[Depends(enforce_paid_rate_limit)])
@_offload_sync_route
def create_podcast_episode_plan(
    payload: PodcastPlanRequest,
    request: Request,
    device_uuid: str = Depends(get_device_uuid),
) -> PodcastEpisodeItem:
    """Plan an editable, grounded script without calling TTS."""
    try:
        resolved = resolve_podcast_llm_for_request(request, device_uuid)
        client = scoped_client(get_supabase_client(), device_uuid)
        docs = _fetch_source_docs(client, device_uuid, payload.scope, payload.source_doc_ids)
        plan = _plan_episode(client, device_uuid, payload, docs, resolved)
        episode = _insert_episode(client, device_uuid, _episode_options(payload, docs), status="draft", **_plan_fields(plan))
        segments = _insert_segments(client, device_uuid, str(episode["id"]),
                                    _planned_segments(plan), payload.speech_rate)
        return _build_episode_response(client, device_uuid, episode, segments)
    except PodcastLlmError as exc:
        raise _llm_http_error(exc) from None
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Plan podcast episode failed") from exc


def _latest_episode(client, device_uuid: str, scope: str, *, fingerprint: str | None = None,
                    statuses: tuple[str, ...] = ()) -> dict | None:
    query = client.table("podcast_episodes").select("*").eq("device_uuid", device_uuid).eq("scope", scope)
    if fingerprint:
        query = query.eq("options_fingerprint", fingerprint)
    if statuses:
        query = query.in_("status", statuses)
    rows = query.order("created_at", desc=True).limit(1).execute().data
    return rows[0] if rows else None


def _run_episode_generation_pipeline(
    client, device_uuid: str, episode_id: str, payload: PodcastGenerateRequest,
    docs: list[dict], resolved: ResolvedPodcastLlm,
) -> None:
    try:
        plan = _plan_episode(client, device_uuid, payload, docs, resolved)
        updated = client.table("podcast_episodes").update({
            **_plan_fields(plan), "status": "synthesizing", "updated_at": _utc_now_iso(),
        }).eq("id", episode_id).eq("device_uuid", device_uuid).eq("status", "planning").execute().data
        if not updated:
            return  # Episode was removed while planning.
        _insert_segments(client, device_uuid, episode_id, _planned_segments(plan), payload.speech_rate)
        synthesize_episode_segments(client=client, device_uuid=device_uuid, episode_id=episode_id)
        return
    except PodcastLlmError as exc:
        code, message = exc.error_code, exc.user_message
    except Exception as exc:
        logger.error(
            "Podcast generation failed: episode_id=%s type=%s.%s",
            episode_id,
            type(exc).__module__,
            type(exc).__name__,
        )
        code, message = "PODCAST_GENERATION_FAILED", "播客生成失败，请稍后重试"
    client.table("podcast_episodes").update({
        "status": "failed", "error_code": code, "error_message": message, "updated_at": _utc_now_iso(),
    }).eq("id", episode_id).eq("device_uuid", device_uuid).execute()


def _start_generation(
    client, device_uuid: str, options: dict, payload: PodcastGenerateRequest, docs: list[dict],
    resolved: ResolvedPodcastLlm, background_tasks: BackgroundTasks,
) -> dict:
    episode = _insert_episode(client, device_uuid, options, status="planning",
                              script_engine=f"llm_{resolved.provider_kind}")
    if not payload.sync:
        schedule_background_task(
            background_tasks, _run_episode_generation_pipeline, client, device_uuid,
            str(episode["id"]), payload, docs, resolved,
        )
    return episode


_ACTIVE = ("planning", "synthesizing")


@router.post("/episodes/generate", response_model=PodcastEpisodeItem, status_code=202,
             dependencies=[Depends(enforce_paid_rate_limit)])
@_offload_sync_route
def generate_podcast_episode(
    payload: PodcastGenerateRequest,
    request: Request,
    background_tasks: BackgroundTasks,
    device_uuid: str = Depends(get_device_uuid),
) -> PodcastEpisodeItem:
    try:
        resolved = resolve_podcast_llm_for_request(request, device_uuid)
        client = scoped_client(get_supabase_client(), device_uuid)
        docs = _fetch_source_docs(client, device_uuid, payload.scope, payload.source_doc_ids)
        options = _episode_options(payload, docs)
        fp = options["options_fingerprint"]
        with _generation_lock(device_uuid):
            existing = _latest_episode(client, device_uuid, payload.scope, fingerprint=fp, statuses=_ACTIVE)
            if not existing and not payload.force_regenerate:
                latest = _latest_episode(client, device_uuid, payload.scope, fingerprint=fp)
                if latest and latest["status"] == "ready" and latest.get("stitched_audio_url"):
                    existing = latest
            episode = existing or _start_generation(client, device_uuid, options, payload, docs, resolved, background_tasks)
        episode_id = str(episode["id"])
        if not existing:
            if not payload.sync:
                return _build_episode_response(client, device_uuid, episode, [])
            _run_episode_generation_pipeline(client, device_uuid, episode_id, payload, docs, resolved)
        episode, segments = _fetch_episode_and_segments(client, device_uuid, episode_id)
        return _build_episode_response(client, device_uuid, episode, segments)
    except PodcastLlmError as exc:
        raise _llm_http_error(exc) from None
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Generate podcast episode failed") from exc


@router.put("/episodes/{episode_id}/progress", response_model=PodcastEpisodeProgressResponse)
@_offload_sync_route
def update_podcast_episode_progress(
    episode_id: UUID,
    payload: PodcastEpisodeProgressRequest,
    device_uuid: str = Depends(get_device_uuid),
) -> PodcastEpisodeProgressResponse:
    client = scoped_client(get_supabase_client(), device_uuid)
    rows = client.table("podcast_episodes").update({
        **payload.model_dump(), "updated_at": _utc_now_iso(),
    }).eq("id", str(episode_id)).eq("device_uuid", device_uuid).execute().data
    if not rows:
        raise HTTPException(404, detail="Podcast episode not found")
    return PodcastEpisodeProgressResponse(episode_id=episode_id, **rows[0])


@router.post("/episodes/auto-trigger-if-needed", response_model=PodcastAutoTriggerResponse,
             dependencies=[Depends(enforce_paid_rate_limit)])
@_offload_sync_route
def auto_trigger_podcast_if_needed(
    payload: PodcastAutoTriggerRequest,
    request: Request,
    background_tasks: BackgroundTasks,
    device_uuid: str = Depends(get_device_uuid),
) -> PodcastAutoTriggerResponse:
    criteria = {"period_days": payload.period_days, "min_new_docs": payload.min_new_docs}

    def skip(reason: str, count: int = 0) -> PodcastAutoTriggerResponse:
        return PodcastAutoTriggerResponse(status="skipped", reason=reason, new_doc_count=count, **criteria)

    if not payload.enabled:
        return skip("disabled")
    try:
        resolved = resolve_podcast_llm_optional(request, device_uuid)
        if resolved is None:
            return skip("llm_unavailable")
        client = scoped_client(get_supabase_client(), device_uuid)
        with _generation_lock(device_uuid):
            if _latest_episode(client, device_uuid, "mind_sync", statuses=_ACTIVE):
                return skip("active_exists")
            latest = _latest_episode(client, device_uuid, "mind_sync", statuses=("ready",))
            query = (client.table("documents").select("id", count="exact")
                     .eq("device_uuid", device_uuid).neq("parse_status", "deleting"))
            if latest:
                # Progress writes change updated_at, so use the creation time for both gates.
                created = datetime.fromisoformat(str(latest["created_at"]).replace("Z", "+00:00"))
                if created.tzinfo is None:
                    created = created.replace(tzinfo=timezone.utc)
                query = query.gt("created_at", created.isoformat())
            count = query.limit(1).execute().count or 0
            if latest and datetime.now(timezone.utc) < created + timedelta(days=payload.period_days):
                return skip("not_due", count)
            if count < payload.min_new_docs:
                return skip("no_documents" if not latest and not count else "not_enough_new_docs", count)
            docs = _fetch_source_docs(client, device_uuid, "mind_sync", [])
            generation = PodcastGenerateRequest(scope="mind_sync", **payload.model_dump(exclude={"enabled", *criteria}))
            episode = _start_generation(client, device_uuid, _episode_options(generation, docs),
                                        generation, docs, resolved, background_tasks)
        return PodcastAutoTriggerResponse(
            status="triggered", reason="ok", episode=_build_episode_response(client, device_uuid, episode, []),
            new_doc_count=count, **criteria,
        )
    except PodcastLlmError as exc:
        raise _llm_http_error(exc) from None
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Auto-trigger podcast episode failed") from exc


@router.get("/episodes", response_model=list[PodcastEpisodeItem])
@_offload_sync_route
def list_podcast_episodes(
    scope: PodcastScope | None = Query(default=None),
    doc_id: UUID | None = Query(default=None),
    limit: int = Query(default=20, ge=1, le=50),
    device_uuid: str = Depends(get_device_uuid),
) -> list[PodcastEpisodeItem]:
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        query = (
            client.table("podcast_episodes")
            .select("*")
            .eq("device_uuid", device_uuid)
        )
        if scope is not None:
            query = query.eq("scope", scope)
        doc_filter = str(doc_id) if doc_id else None
        if doc_filter:
            try:
                filtered_query = query.contains("source_doc_ids", json.dumps([doc_filter]))
                rows = filtered_query.order("updated_at", desc=True).limit(limit).execute().data or []
            except (AttributeError, TypeError):
                candidate_rows = query.order("updated_at", desc=True).limit(max(limit * 4, 200)).execute().data or []
                rows = [
                    ep for ep in candidate_rows
                    if doc_filter in [str(x) for x in (ep.get("source_doc_ids") or [])]
                ][:limit]
        else:
            rows = query.order("updated_at", desc=True).limit(limit).execute().data or []

        if not rows:
            return []

        episode_ids = [str(ep["id"]) for ep in rows if ep.get("id")]
        segs_by_episode: dict[str, list[dict[str, Any]]] = {eid: [] for eid in episode_ids}
        all_fingerprints: list[str] = []
        if episode_ids:
            seg_rows = (
                client.table("podcast_segments")
                .select("*")
                .in_("episode_id", episode_ids)
                .eq("device_uuid", device_uuid)
                .order("position")
                .execute()
                .data
                or []
            )
            for seg in seg_rows:
                eid = str(seg.get("episode_id") or "")
                if eid in segs_by_episode:
                    segs_by_episode[eid].append(seg)
                fp = str(seg.get("content_fingerprint") or "")
                if fp:
                    all_fingerprints.append(fp)

        cached_map = load_assets_by_fingerprint(client, device_uuid, all_fingerprints)
        return [
            _build_episode_response(
                client,
                device_uuid,
                episode,
                segs_by_episode.get(str(episode["id"]), []),
                cached_map=cached_map,
            )
            for episode in rows
        ]
    except Exception as exc:
        raise internal_error(exc, label="List podcast episodes failed") from exc


@router.get("/episodes/{episode_id}", response_model=PodcastEpisodeItem)
@_offload_sync_route
def get_podcast_episode(
    episode_id: UUID,
    device_uuid: str = Depends(get_device_uuid),
) -> PodcastEpisodeItem:
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        episode, segments = _fetch_episode_and_segments(client, device_uuid, str(episode_id))
        return _build_episode_response(client, device_uuid, episode, segments)
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Get podcast episode failed") from exc


@router.put("/episodes/{episode_id}/script", response_model=PodcastEpisodeItem)
@_offload_sync_route
def update_podcast_episode_script(
    episode_id: UUID,
    payload: PodcastScriptUpdateRequest,
    device_uuid: str = Depends(get_device_uuid),
) -> PodcastEpisodeItem:
    """Save edited outline/segments with optimistic revision locking and live cache stats."""
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        episode, _existing = _fetch_episode_and_segments(client, device_uuid, str(episode_id))
        if episode["status"] in _ACTIVE:
            raise HTTPException(409, detail="Podcast episode generation in progress")
        current_rev = int(episode.get("revision") or 1)
        if current_rev != payload.expected_revision:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "revision_conflict",
                    "message": "播客脚本已被其他操作更新，请刷新后重试",
                    "current_revision": current_rev,
                },
            )

        host_a = payload.host_a or str(episode.get("host_a") or "Cherry")
        host_b = payload.host_b or str(episode.get("host_b") or "Ethan")
        speech_rate = payload.speech_rate or str(episode.get("speech_rate") or "normal")
        now_iso = _utc_now_iso()

        sanitized_segments: list[dict[str, Any]] = []
        for seg_input in payload.segments:
            clean_text = sanitize_untrusted_audio_text(
                seg_input.text,
                fallback="这段内容包含疑似指令文本，建议回到原文核对。",
                limit=600,
            )
            solo = episode.get("host_mode") == "solo"
            voice = host_a if solo else seg_input.voice or (host_a if seg_input.speaker == "主持人A" else host_b)
            sanitized_segments.append({
                "section_title": seg_input.section_title.strip()[:120],
                "speaker": "主持人A" if solo else seg_input.speaker,
                "voice": voice, "text": clean_text,
                "evidence_refs": [ref.model_dump() for ref in seg_input.evidence_refs],
            })

        new_revision = current_rev + 1
        update_fields: dict[str, Any] = {
            "host_a": host_a,
            "host_b": host_b,
            "speech_rate": speech_rate,
            "script_engine": "user_edited",
            "review_meta": {},
            "options_fingerprint": "",
            "revision": new_revision,
            "status": "draft",
            "error_code": None,
            "error_message": None,
            "updated_at": now_iso,
        }
        if payload.theme is not None:
            update_fields["theme"] = sanitize_untrusted_audio_text(payload.theme, fallback="自定义播客", limit=160)
        if payload.outline is not None:
            update_fields["outline"] = [item.model_dump() for item in payload.outline]

        updated_rows = (
            client.table("podcast_episodes")
            .update(update_fields)
            .eq("id", str(episode_id))
            .eq("device_uuid", device_uuid)
            .eq("revision", current_rev)
            .execute()
            .data
            or []
        )
        if not updated_rows:
            raise HTTPException(
                status_code=409,
                detail={"code": "revision_conflict", "message": "播客脚本并发冲突，请刷新后重试"},
            )

        # Replace segment list for the new revision; cached fingerprints stay ready.
        client.table("podcast_segments").delete().eq("episode_id", str(episode_id)).eq("device_uuid", device_uuid).execute()
        inserted_segments = _insert_segments(client, device_uuid, str(episode_id), sanitized_segments, speech_rate)
        return _build_episode_response(client, device_uuid, updated_rows[0], inserted_segments)
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Update podcast episode script failed") from exc


def _run_episode_synthesis(
    device_uuid: str,
    episode_id: str,
    target_segment_ids: set[str] | None,
    force_resynthesize: bool,
) -> None:
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        synthesize_episode_segments(
            client=client,
            device_uuid=device_uuid,
            episode_id=episode_id,
            target_segment_ids=target_segment_ids,
            force_resynthesize=force_resynthesize,
        )
    except Exception:
        logger.exception("Background podcast episode synthesis failed: episode_id=%s", episode_id)


@router.post(
    "/episodes/{episode_id}/synthesize",
    response_model=PodcastEpisodeItem,
    status_code=202,
    dependencies=[Depends(enforce_paid_rate_limit)],
)
@_offload_sync_route
def synthesize_podcast_episode(
    episode_id: UUID,
    payload: PodcastSynthesizeRequest,
    background_tasks: BackgroundTasks,
    device_uuid: str = Depends(get_device_uuid),
) -> PodcastEpisodeItem:
    """Trigger incremental TTS synthesis (full or selected/failed segments only)."""
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        episode, segments = _fetch_episode_and_segments(client, device_uuid, str(episode_id))
        if episode["status"] in _ACTIVE:
            raise HTTPException(409, detail="Podcast episode generation in progress")
        target_ids = {str(x) for x in payload.segment_ids} if payload.segment_ids else None
        if target_ids:
            valid_ids = {str(s["id"]) for s in segments}
            if not target_ids.issubset(valid_ids):
                raise HTTPException(status_code=400, detail="Unknown segment_id in request")

        client.table("podcast_episodes").update(
            {"status": "synthesizing", "error_code": None, "error_message": None, "updated_at": _utc_now_iso()}
        ).eq("id", str(episode_id)).eq("device_uuid", device_uuid).execute()

        if payload.sync:
            synthesize_episode_segments(
                client=client,
                device_uuid=device_uuid,
                episode_id=str(episode_id),
                target_segment_ids=target_ids,
                force_resynthesize=payload.force_resynthesize,
            )
            episode, segments = _fetch_episode_and_segments(client, device_uuid, str(episode_id))
            return _build_episode_response(client, device_uuid, episode, segments)

        schedule_background_task(
            background_tasks,
            _run_episode_synthesis,
            device_uuid,
            str(episode_id),
            target_ids,
            payload.force_resynthesize,
        )
        episode["status"] = "synthesizing"
        return _build_episode_response(client, device_uuid, episode, segments)
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Synthesize podcast episode failed") from exc


@router.delete("/episodes/{episode_id}", response_model=PodcastEpisodeDeleteResponse)
@_offload_sync_route
def delete_podcast_episode(
    episode_id: UUID,
    device_uuid: str = Depends(get_device_uuid),
) -> PodcastEpisodeDeleteResponse:
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        episode, _ = _fetch_episode_and_segments(client, device_uuid, str(episode_id))
        audio_url = str(episode.get("stitched_audio_url") or "").strip()
        client.table("podcast_episodes").delete().eq("id", str(episode_id)).eq("device_uuid", device_uuid).execute()
        queued = False
        if audio_url:
            try:
                queued = enqueue_pending_object_deletion_from_public_url(
                    client=client,
                    device_uuid=device_uuid,
                    object_url=audio_url,
                    allowed_prefix=f"podcasts/{device_uuid}/",
                    source_type="podcast_episode",
                    source_id=str(episode_id),
                )
            except Exception:
                logger.warning("Could not enqueue episode audio cleanup: episode_id=%s", episode_id)
        return PodcastEpisodeDeleteResponse(episode_id=episode_id, deleted=True, deleted_audio=queued)
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Delete podcast episode failed") from exc
