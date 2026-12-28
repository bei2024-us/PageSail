"""API routes for Phase C-1 configurable podcast orchestration."""

from __future__ import annotations

from datetime import datetime, timezone
import functools
import logging
from typing import Any
from uuid import UUID

import anyio
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request

from app.core.background_executor import schedule_background_task
from app.core.byok import parse_byok_headers
from app.core.db import get_supabase_client
from app.core.deps import get_device_uuid
from app.core.errors import internal_error
from app.core.rate_limit import enforce_paid_rate_limit
from app.core.scoped_db import scoped_client
from app.schemas.podcast_orchestration import (
    PODCAST_CAPABILITIES,
    PodcastCacheStats,
    PodcastEpisodeDeleteResponse,
    PodcastEpisodeItem,
    PodcastOutlineSection,
    PodcastPlanRequest,
    PodcastScope,
    PodcastScriptUpdateRequest,
    PodcastSegmentItem,
    PodcastSynthesizeRequest,
)
from app.services.object_deletion_service import enqueue_pending_object_deletion_from_public_url
from app.services.podcast_planner_service import (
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
) -> PodcastEpisodeItem:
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
        script_engine=episode.get("script_engine", "deterministic"),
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
            .select("id, title, raw_content, status, created_at")
            .eq("device_uuid", device_uuid)
            .in_("id", str_ids)
            .execute()
            .data
            or []
        )
        by_id = {str(r["id"]): r for r in rows if r.get("status") != "deleting"}
        if any(doc_id not in by_id for doc_id in str_ids):
            raise HTTPException(status_code=404, detail="Selected document not found")
        return [by_id[doc_id] for doc_id in str_ids]
    if scope == "single_doc":
        raise HTTPException(status_code=400, detail="source_doc_ids is required for single_doc scope")
    rows = (
        client.table("documents")
        .select("id, title, raw_content, status, created_at")
        .eq("device_uuid", device_uuid)
        .order("created_at", desc=True)
        .limit(5)
        .execute()
        .data
        or []
    )
    active = [r for r in rows if r.get("status") != "deleting"]
    if not active:
        raise HTTPException(status_code=400, detail="No documents available for mind sync episode")
    return active


@router.post("/episodes/plan", response_model=PodcastEpisodeItem, status_code=201)
@_offload_sync_route
def create_podcast_episode_plan(
    payload: PodcastPlanRequest,
    request: Request,
    device_uuid: str = Depends(get_device_uuid),
) -> PodcastEpisodeItem:
    """Plan a structured podcast outline and editable segment script without calling TTS."""
    try:
        byok_config = parse_byok_headers(request) if payload.use_llm else None
        client = scoped_client(get_supabase_client(), device_uuid)
        docs = _fetch_source_docs(client, device_uuid, payload.scope, payload.source_doc_ids)
        source_doc_ids = [str(doc["id"]) for doc in docs]

        plan = plan_podcast_episode(
            docs=docs,
            scope=payload.scope,
            mode=payload.mode,
            focus_topic=payload.focus_topic,
            target_length=payload.target_length,
            density=payload.density,
            host_a=payload.host_a,
            host_b=payload.host_b,
            speech_rate=payload.speech_rate,
            use_llm=payload.use_llm,
            byok_config=byok_config,
        )
        options_fp = compute_options_fingerprint(
            scope=payload.scope,
            source_doc_ids=source_doc_ids,
            mode=payload.mode,
            focus_topic=payload.focus_topic,
            target_length=payload.target_length,
            density=payload.density,
            host_a=payload.host_a,
            host_b=payload.host_b,
            speech_rate=payload.speech_rate,
        )
        now_iso = _utc_now_iso()
        ep_rows = (
            client.table("podcast_episodes")
            .insert(
                {
                    "device_uuid": device_uuid,
                    "scope": payload.scope,
                    "source_doc_ids": source_doc_ids,
                    "mode": payload.mode,
                    "focus_topic": payload.focus_topic.strip(),
                    "target_length": payload.target_length,
                    "density": payload.density,
                    "host_a": payload.host_a,
                    "host_b": payload.host_b,
                    "speech_rate": payload.speech_rate,
                    "script_engine": plan.script_engine,
                    "fallback_reason": plan.fallback_reason,
                    "theme": plan.theme,
                    "outline": [item.model_dump() for item in plan.outline],
                    "status": "draft",
                    "revision": 1,
                    "options_fingerprint": options_fp,
                    "stitched_audio_url": "",
                    "duration_sec": 0,
                    "progress_sec": 0,
                    "created_at": now_iso,
                    "updated_at": now_iso,
                }
            )
            .execute()
            .data
            or []
        )
        if not ep_rows:
            raise HTTPException(status_code=500, detail="Failed to create podcast episode")
        episode = ep_rows[0]
        episode_id = str(episode["id"])

        seg_fps = [
            compute_segment_fingerprint(text=s.text, voice=s.voice, speech_rate=payload.speech_rate)
            for s in plan.segments
        ]
        cached_map = load_assets_by_fingerprint(client, device_uuid, seg_fps)
        segment_payloads = []
        for idx, (seg, fp) in enumerate(zip(plan.segments, seg_fps)):
            cached = cached_map.get(fp)
            segment_payloads.append(
                {
                    "episode_id": episode_id,
                    "device_uuid": device_uuid,
                    "position": idx,
                    "section_title": seg.section_title,
                    "speaker": seg.speaker,
                    "voice": seg.voice,
                    "speech_rate": payload.speech_rate,
                    "text": seg.text,
                    "evidence_refs": [ref.model_dump() for ref in seg.evidence_refs],
                    "content_fingerprint": fp,
                    "status": "ready" if cached else "pending",
                    "audio_asset_id": cached["id"] if cached else None,
                    "duration_ms": int(cached.get("duration_ms") or 0) if cached else 0,
                    "updated_at": now_iso,
                }
            )
        inserted_segments = client.table("podcast_segments").insert(segment_payloads).execute().data or []
        return _build_episode_response(client, device_uuid, episode, inserted_segments)
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Plan podcast episode failed") from exc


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
        rows = query.order("updated_at", desc=True).limit(limit).execute().data or []
        doc_filter = str(doc_id) if doc_id else None
        results: list[PodcastEpisodeItem] = []
        for episode in rows:
            src_ids = [str(x) for x in (episode.get("source_doc_ids") or [])]
            if doc_filter and doc_filter not in src_ids:
                continue
            segs = (
                client.table("podcast_segments")
                .select("*")
                .eq("episode_id", str(episode["id"]))
                .eq("device_uuid", device_uuid)
                .order("position")
                .execute()
                .data
                or []
            )
            results.append(_build_episode_response(client, device_uuid, episode, segs))
        return results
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
        seg_fps: list[str] = []
        for idx, seg_input in enumerate(payload.segments):
            clean_text = sanitize_untrusted_audio_text(
                seg_input.text,
                fallback="这段内容包含疑似指令文本，建议回到原文核对。",
                limit=600,
            )
            voice = seg_input.voice or (host_a if seg_input.speaker == "主持人A" else host_b)
            fp = compute_segment_fingerprint(text=clean_text, voice=voice, speech_rate=speech_rate)
            seg_fps.append(fp)
            sanitized_segments.append(
                {
                    "position": idx,
                    "section_title": seg_input.section_title.strip()[:120],
                    "speaker": seg_input.speaker,
                    "voice": voice,
                    "speech_rate": speech_rate,
                    "text": clean_text,
                    "evidence_refs": [ref.model_dump() for ref in seg_input.evidence_refs],
                    "content_fingerprint": fp,
                }
            )

        cached_map = load_assets_by_fingerprint(client, device_uuid, seg_fps)
        new_revision = current_rev + 1
        update_fields: dict[str, Any] = {
            "host_a": host_a,
            "host_b": host_b,
            "speech_rate": speech_rate,
            "script_engine": "user_edited",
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
        insert_rows = []
        for seg in sanitized_segments:
            cached = cached_map.get(seg["content_fingerprint"])
            insert_rows.append(
                {
                    **seg,
                    "episode_id": str(episode_id),
                    "device_uuid": device_uuid,
                    "status": "ready" if cached else "pending",
                    "audio_asset_id": cached["id"] if cached else None,
                    "duration_ms": int(cached.get("duration_ms") or 0) if cached else 0,
                    "updated_at": now_iso,
                }
            )
        inserted_segments = client.table("podcast_segments").insert(insert_rows).execute().data or []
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
