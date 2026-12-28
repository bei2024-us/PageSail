"""Document podcast orchestration with runtime collaborators supplied by the API."""

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import hashlib
import json
import logging
from typing import Any, Callable
from uuid import UUID

from fastapi import BackgroundTasks, HTTPException

from app.core.config import Settings
from app.schemas.document_podcast import (
    DocumentPodcastGenerateRequest,
    DocumentPodcastItem,
    DocumentPodcastProgressUpdateRequest,
    DocumentPodcastProgressUpdateResponse,
)


@dataclass(frozen=True)
class DocumentPodcastDeps:
    claim_stale_background_jobs_for_replay: Callable[..., Any]
    create_background_job: Callable[..., Any]
    datetime: type[datetime]
    get_supabase_client: Callable[..., Any]
    has_active_fresh_background_job: Callable[..., Any]
    internal_error: Callable[..., Any]
    is_stale_resource: Callable[..., Any]
    logger: logging.Logger
    mark_background_job_failed: Callable[..., Any]
    mark_background_job_processing: Callable[..., Any]
    mark_background_job_ready: Callable[..., Any]
    mark_stale_background_jobs_failed: Callable[..., Any]
    schedule_background_task: Callable[..., Any]
    scoped_client: Callable[..., Any]
    settings: Settings
    synthesize_measured_podcast: Callable[..., Any]
    synthesize_podcast_to_oss: Callable[..., Any]
    delete_or_queue_public_object: Callable[..., bool]
    background_job_document_podcast: str
    doc_podcast_error_messages: dict[str, str]
    doc_podcast_error_stale: str
    doc_podcast_fallback_message: str
    doc_podcast_stale_minutes: int
    build_single_doc_theme_script_and_transcript: Callable[..., Any]
    classify_doc_podcast_error: Callable[..., Any]
    has_missing_transcript_column: Callable[..., Any]
    normalize_idempotency_key: Callable[..., Any]
    fetch_document_podcast_details: Callable[..., list[dict]]
    generate_audio_and_update_document_podcast: Callable[..., None]
    reap_stale_document_podcasts: Callable[..., set[str]]
    recover_stale_document_podcast_jobs: Callable[..., set[str]]
    to_document_podcast_item: Callable[..., DocumentPodcastItem]


def fetch_document_podcast_details(
    deps: DocumentPodcastDeps,
    *,
    client,
    filters: list[tuple[str, str]],
    order_latest: bool = False,
    limit: int = 1,
) -> list[dict]:
    fields_with_transcript = (
        "id, doc_id, device_uuid, theme, status, audio_url, script_text, "
        "error_code, error_message, progress_sec, duration_sec, transcript, created_at"
    )
    fields_legacy = (
        "id, doc_id, device_uuid, theme, status, audio_url, script_text, "
        "error_code, error_message, progress_sec, duration_sec, created_at"
    )

    def _run_select(fields: str) -> list[dict]:
        query = client.table("document_podcasts").select(fields)
        for column, value in filters:
            query = query.eq(column, value)
        if order_latest:
            query = query.order("created_at", desc=True)
        if limit > 0:
            query = query.limit(limit)
        result = query.execute()
        return result.data or []

    try:
        return _run_select(fields_with_transcript)
    except Exception as exc:
        if not deps.has_missing_transcript_column(exc):
            raise
        deps.logger.warning(
            "document_podcasts.transcript column missing, falling back to legacy select. "
            "Run migration 006_add_document_podcasts_transcript.sql to finish Quest 4.4."
        )
        return _run_select(fields_legacy)


def recover_stale_document_podcast_jobs(
    deps: DocumentPodcastDeps,
    *,
    client,
    device_uuid: str,
    background_tasks: BackgroundTasks,
) -> set[str]:
    recovered: set[str] = set()
    claimed = deps.claim_stale_background_jobs_for_replay(
        client=client,
        device_uuid=device_uuid,
        job_type=deps.background_job_document_podcast,
        stale_minutes=deps.doc_podcast_stale_minutes,
        limit=5,
    )
    for job in claimed:
        podcast_id = str(job.get("resource_id") or "").strip()
        job_id = str(job.get("id") or "").strip() or None
        metadata = job.get("metadata") if isinstance(job.get("metadata"), dict) else {}
        if not podcast_id:
            continue
        try:
            rows = deps.fetch_document_podcast_details(
                client=client,
                filters=[("id", podcast_id), ("device_uuid", device_uuid)],
                limit=1,
            )
            if not rows:
                deps.mark_background_job_failed(
                    client=client,
                    device_uuid=device_uuid,
                    job_id=job_id,
                    job_type=deps.background_job_document_podcast,
                    resource_id=podcast_id,
                    error_code=deps.doc_podcast_error_stale,
                    error_message=deps.doc_podcast_error_messages[deps.doc_podcast_error_stale],
                    metadata=metadata,
                )
                continue

            podcast = rows[0]
            status = str(podcast.get("status") or "").strip().lower()
            if status == "ready":
                deps.mark_background_job_ready(
                    client=client,
                    device_uuid=device_uuid,
                    job_id=job_id,
                    job_type=deps.background_job_document_podcast,
                    resource_id=podcast_id,
                    metadata={"audio_url": podcast.get("audio_url")},
                )
                continue
            if status not in {"pending", "processing"}:
                deps.mark_background_job_failed(
                    client=client,
                    device_uuid=device_uuid,
                    job_id=job_id,
                    job_type=deps.background_job_document_podcast,
                    resource_id=podcast_id,
                    error_code=podcast.get("error_code") or deps.doc_podcast_error_stale,
                    error_message=podcast.get("error_message") or deps.doc_podcast_error_messages[deps.doc_podcast_error_stale],
                    metadata=metadata,
                )
                continue

            deps.schedule_background_task(background_tasks,
                deps.generate_audio_and_update_document_podcast,
                podcast_id,
                device_uuid,
                podcast.get("script_text", ""),
                metadata.get("tts_voice"),
                metadata.get("speech_rate"),
                job_id,
                *([metadata["hosts"]] if metadata.get("hosts") else []),
            )
            recovered.add(podcast_id)
        except Exception:
            deps.logger.exception("Recover stale document podcast job failed: podcast_id=%s", podcast_id)
    return recovered


def reap_stale_document_podcasts(
    deps: DocumentPodcastDeps,
    client,
    device_uuid: str,
    doc_id: str | None = None,
    background_tasks: BackgroundTasks | None = None,
) -> set[str]:
    """Replay recoverable podcast jobs, otherwise mark lost tasks as failed."""
    recovered = (
        deps.recover_stale_document_podcast_jobs(
            client=client,
            device_uuid=device_uuid,
            background_tasks=background_tasks,
        )
        if background_tasks is not None
        else set()
    )
    try:
        cutoff = deps.datetime.now(timezone.utc) - timedelta(minutes=deps.doc_podcast_stale_minutes)
        for status in ("pending", "processing"):
            stale_query = (
                client.table("document_podcasts")
                .select("id, status, updated_at, created_at")
                .eq("device_uuid", device_uuid)
                .eq("status", status)
            )
            if doc_id:
                stale_query = stale_query.eq("doc_id", doc_id)
            for row in stale_query.execute().data or []:
                podcast_id = str(row.get("id") or "").strip()
                if (
                    podcast_id in recovered
                    or not deps.is_stale_resource(row, cutoff)
                    or deps.has_active_fresh_background_job(
                        client=client,
                        device_uuid=device_uuid,
                        job_type=deps.background_job_document_podcast,
                        resource_id=podcast_id,
                        cutoff=cutoff,
                    )
                ):
                    continue
                update = (
                    client.table("document_podcasts")
                    .update(
                        {
                            "status": "failed",
                            "error_code": deps.doc_podcast_error_stale,
                            "error_message": deps.doc_podcast_error_messages[deps.doc_podcast_error_stale],
                            "updated_at": deps.datetime.now(timezone.utc).isoformat(),
                        }
                    )
                    .eq("id", podcast_id)
                    .eq("device_uuid", device_uuid)
                    .eq("status", status)
                )
                if row.get("updated_at"):
                    update = update.eq("updated_at", row["updated_at"])
                update.execute()
        deps.mark_stale_background_jobs_failed(
            client=client,
            device_uuid=device_uuid,
            job_type=deps.background_job_document_podcast,
            stale_minutes=deps.doc_podcast_stale_minutes,
            error_code=deps.doc_podcast_error_stale,
            error_message=deps.doc_podcast_error_messages[deps.doc_podcast_error_stale],
        )
    except Exception:
        deps.logger.exception(
            "Reap stale document podcasts failed: device_uuid=%s doc_id=%s",
            device_uuid,
            doc_id,
        )
    return recovered


def generate_audio_and_update_document_podcast(
    deps: DocumentPodcastDeps,
    podcast_id: str,
    device_uuid: str,
    script_text: str,
    tts_voice: str | None = None,
    speech_rate: str | None = None,
    background_job_id: str | None = None,
    hosts: list[str] | None = None,
) -> None:
    client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
    deps.mark_background_job_processing(
        client=client,
        device_uuid=device_uuid,
        job_id=background_job_id,
        job_type=deps.background_job_document_podcast,
        resource_id=podcast_id,
    )
    audio_url: str | None = None
    persisted = False
    try:
        measured = {}
        if hosts:
            audio_url, lines = deps.synthesize_measured_podcast(script_text, device_uuid, hosts, speech_rate)
            rows = deps.fetch_document_podcast_details(client=client, filters=[("id", podcast_id), ("device_uuid", device_uuid)])
            anchors = rows[0]["transcript"] if rows else []
            if len(anchors) != len(lines):
                raise ValueError("Missing source anchors for synthesized transcript")
            lines = [dict(anchor, **timing) for anchor, timing in zip(anchors, lines)]
            measured = {"transcript": lines, "duration_sec": round(lines[-1]["endTime"])}
        else:
            audio_url = deps.synthesize_podcast_to_oss(script_text=script_text, device_uuid=device_uuid,
                                                  vcn=tts_voice, speech_rate=speech_rate)
        result = (
            client.table("document_podcasts")
            .update(
                {
                    **measured,
                    "audio_url": audio_url,
                    "status": "ready",
                    "error_code": None,
                    "error_message": None,
                    "updated_at": deps.datetime.now(timezone.utc).isoformat(),
                }
            )
            .eq("id", podcast_id)
            .eq("device_uuid", device_uuid)
            .execute()
        )
        if not result.data:
            raise RuntimeError("Podcast disappeared during synthesis")
        persisted = True
        deps.mark_background_job_ready(
            client=client,
            device_uuid=device_uuid,
            job_id=background_job_id,
            job_type=deps.background_job_document_podcast,
            resource_id=podcast_id,
            metadata={"audio_url": audio_url},
        )
    except Exception as exc:
        deps.logger.exception("Document podcast generation failed: podcast_id=%s", podcast_id)
        if audio_url and not persisted:
            try:
                deps.delete_or_queue_public_object(
                    client=client, device_uuid=device_uuid, object_url=audio_url,
                    allowed_prefix=f"podcasts/{device_uuid}/", source_type="document_podcast", source_id=podcast_id,
                )
            except Exception:
                deps.logger.warning("Could not clean up unpersisted podcast audio: podcast_id=%s", podcast_id)
        error_code = deps.classify_doc_podcast_error(exc)
        (
            client.table("document_podcasts")
            .update(
                {
                    "status": "failed",
                    "error_code": error_code,
                    "error_message": deps.doc_podcast_error_messages.get(error_code, deps.doc_podcast_fallback_message),
                    "updated_at": deps.datetime.now(timezone.utc).isoformat(),
                }
            )
            .eq("id", podcast_id)
            .eq("device_uuid", device_uuid)
            .execute()
        )
        deps.mark_background_job_failed(
            client=client,
            device_uuid=device_uuid,
            job_id=background_job_id,
            job_type=deps.background_job_document_podcast,
            resource_id=podcast_id,
            error_code=error_code,
            error_message=deps.doc_podcast_error_messages.get(error_code, deps.doc_podcast_fallback_message),
        )


def get_latest_document_podcast(
    deps: DocumentPodcastDeps,
    doc_id: UUID,
    background_tasks: BackgroundTasks,
    device_uuid: str,
) -> DocumentPodcastItem:
    """Get latest single-document podcast for this doc and device."""
    try:
        client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
        doc_result = (
            client.table("documents")
            .select("id")
            .eq("id", str(doc_id))
            .eq("device_uuid", device_uuid)
            .limit(1)
            .execute()
        )
        if not (doc_result.data or []):
            raise HTTPException(status_code=404, detail="Document not found")

        deps.reap_stale_document_podcasts(client, device_uuid, str(doc_id), background_tasks=background_tasks)
        data = deps.fetch_document_podcast_details(
            client=client,
            filters=[("doc_id", str(doc_id)), ("device_uuid", device_uuid)],
            order_latest=True,
            limit=1,
        )
        if not data:
            raise HTTPException(status_code=404, detail="No document podcast found")
        return deps.to_document_podcast_item(data[0])
    except HTTPException:
        raise
    except Exception as exc:
        raise deps.internal_error(exc, label="Get document podcast failed") from exc


def _podcast_idempotency_fingerprint(doc_id: str, payload: DocumentPodcastGenerateRequest) -> str:
    canonical = json.dumps(
        {
            "operation": "generate_document_podcast",
            "payload": {
                "doc_id": doc_id,
                "force_regenerate": bool(payload.force_regenerate),
                "host_a": payload.host_a,
                "host_b": payload.host_b,
                "tts_voice": payload.tts_voice,
                "speech_rate": payload.speech_rate,
                "mode": payload.mode,
                "focus_topic": " ".join((payload.focus_topic or "").split()).lower(),
                "target_length": payload.target_length,
                "density": payload.density,
            },
        },
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _podcast_options_fingerprint(doc_id: str, payload: DocumentPodcastGenerateRequest) -> str:
    from app.services.podcast_planner_service import compute_options_fingerprint

    return compute_options_fingerprint(
        scope="single_doc",
        source_doc_ids=[doc_id],
        mode=payload.mode,
        focus_topic=payload.focus_topic,
        target_length=payload.target_length,
        density=payload.density,
        host_a=payload.host_a or "Cherry",
        host_b=payload.host_b or "Ethan",
        speech_rate=payload.speech_rate,
    )


def _has_non_default_podcast_options(payload: DocumentPodcastGenerateRequest) -> bool:
    return (
        payload.mode != "overview"
        or bool((payload.focus_topic or "").strip())
        or payload.target_length != "medium"
        or payload.density != "balanced"
    )


def _is_missing_podcast_options_column(exc: Exception) -> bool:
    message = str(exc).lower()
    return "options_fingerprint" in message or "episode_id" in message


def _is_missing_podcast_idempotency_metadata_column(exc: Exception) -> bool:
    message = str(exc).lower()
    return "idempotency_operation" in message or "idempotency_fingerprint" in message


def _find_idempotent_podcast(client, device_uuid: str, key: str, fingerprint: str) -> dict | None:
    try:
        replay = (
            client.table("document_podcasts")
            .select("id, idempotency_operation, idempotency_fingerprint")
            .eq("device_uuid", device_uuid)
            .eq("idempotency_key", key)
            .limit(1)
            .execute()
        )
    except Exception as exc:
        if not _is_missing_podcast_idempotency_metadata_column(exc):
            raise
        replay = (
            client.table("document_podcasts")
            .select("id")
            .eq("device_uuid", device_uuid)
            .eq("idempotency_key", key)
            .limit(1)
            .execute()
        )
    row = (replay.data or [None])[0]
    if not row:
        return None
    stored_op = row.get("idempotency_operation")
    stored_fp = row.get("idempotency_fingerprint")
    if (stored_op is not None and stored_op != "generate_document_podcast") or (
        stored_fp is not None and stored_fp != fingerprint
    ):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "idempotency_key_conflict",
                "message": "Idempotency key already used with different request payload",
            },
        )
    return row


def generate_document_podcast(
    deps: DocumentPodcastDeps,
    doc_id: UUID,
    payload: DocumentPodcastGenerateRequest,
    background_tasks: BackgroundTasks,
    device_uuid: str,
    idempotency_key: str | None,
) -> DocumentPodcastItem:
    """Generate a single-document podcast in isolated table (not mind sync archive)."""
    try:
        key = deps.normalize_idempotency_key(idempotency_key)
        fingerprint = _podcast_idempotency_fingerprint(str(doc_id), payload)
        client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
        doc_result = (
            client.table("documents")
            .select("id, title, raw_content")
            .eq("id", str(doc_id))
            .eq("device_uuid", device_uuid)
            .limit(1)
            .execute()
        )
        docs = doc_result.data or []
        if not docs:
            raise HTTPException(status_code=404, detail="Document not found")
        doc = docs[0]

        if key:
            replay_row = _find_idempotent_podcast(client, device_uuid, key, fingerprint)
            if replay_row:
                details = deps.fetch_document_podcast_details(
                    client=client,
                    filters=[("id", replay_row["id"]), ("device_uuid", device_uuid)],
                    limit=1,
                )
                if details:
                    return deps.to_document_podcast_item(details[0])

        deps.reap_stale_document_podcasts(
            client,
            device_uuid,
            str(doc_id),
            background_tasks=background_tasks,
        )
        options_fp = _podcast_options_fingerprint(str(doc_id), payload)
        try:
            latest_result = (
                client.table("document_podcasts")
                .select("id, status, audio_url, options_fingerprint")
                .eq("doc_id", str(doc_id))
                .eq("device_uuid", device_uuid)
                .order("created_at", desc=True)
                .limit(1)
                .execute()
            )
        except Exception as exc:
            if not _is_missing_podcast_options_column(exc):
                raise
            latest_result = (
                client.table("document_podcasts")
                .select("id, status, audio_url")
                .eq("doc_id", str(doc_id))
                .eq("device_uuid", device_uuid)
                .order("created_at", desc=True)
                .limit(1)
                .execute()
            )
        latest = (latest_result.data or [])
        if latest:
            latest_item = latest[0]
            if latest_item.get("status") in {"pending", "processing"}:
                in_progress = deps.fetch_document_podcast_details(
                    client=client,
                    filters=[("id", latest_item["id"]), ("device_uuid", device_uuid)],
                    limit=1,
                )
                if in_progress:
                    return deps.to_document_podcast_item(in_progress[0])
            stored_options_fp = latest_item.get("options_fingerprint")
            options_match = (
                stored_options_fp == options_fp
                if stored_options_fp is not None
                else not _has_non_default_podcast_options(payload)
            )
            if (
                not payload.force_regenerate
                and options_match
                and latest_item.get("status") == "ready"
                and latest_item.get("audio_url")
            ):
                ready_data = deps.fetch_document_podcast_details(
                    client=client,
                    filters=[("id", latest_item["id"]), ("device_uuid", device_uuid)],
                    limit=1,
                )
                if ready_data:
                    return deps.to_document_podcast_item(ready_data[0])

        if _has_non_default_podcast_options(payload):
            from app.services.podcast_planner_service import plan_podcast_episode

            plan = plan_podcast_episode(
                docs=[{"id": str(doc_id), "title": doc.get("title", "未命名文章"), "raw_content": doc.get("raw_content", "")}],
                scope="single_doc",
                mode=payload.mode,
                focus_topic=payload.focus_topic,
                target_length=payload.target_length,
                density=payload.density,
                host_a=payload.host_a or deps.settings.qwen_tts_voice_a,
                host_b=payload.host_b or deps.settings.qwen_tts_voice_b,
                speech_rate=payload.speech_rate,
                use_llm=False,
            )
            theme = plan.theme
            transcript = []
            for idx, seg in enumerate(plan.segments):
                refs = [ref.model_dump() for ref in seg.evidence_refs]
                primary = refs[0] if refs else {}
                transcript.append(
                    {
                        "id": f"chunk-{idx + 1}",
                        "speaker": seg.speaker,
                        "text": seg.text,
                        "source_doc_id": str(primary.get("doc_id") or doc_id),
                        "source_paragraph_id": primary.get("paragraph_id"),
                        "source_paragraph_index": int(primary["paragraph_index"]) if isinstance(primary.get("paragraph_index"), int) else 0,
                        "evidence_refs": refs,
                    }
                )
            script_text = "\n".join(f"{chunk['speaker']}：{chunk['text']}" for chunk in transcript)
        else:
            theme, script_text, transcript = deps.build_single_doc_theme_script_and_transcript(
                str(doc_id),
                doc.get("title", "未命名文章"),
                doc.get("raw_content", ""),
            )
        deps.logger.info("Document podcast anchors generated: %s turns", len(transcript))
        insert_payload = {
            "doc_id": str(doc_id),
            "device_uuid": device_uuid,
            "theme": theme,
            "script_text": script_text,
            "audio_url": "",
            "status": "pending",
            "error_code": None,
            "error_message": None,
            "progress_sec": 0,
            "duration_sec": 0,
            "transcript": transcript,
            "options_fingerprint": options_fp,
            **(
                {
                    "idempotency_key": key,
                    "idempotency_operation": "generate_document_podcast",
                    "idempotency_fingerprint": fingerprint,
                }
                if key
                else {}
            ),
        }
        try:
            create_result = client.table("document_podcasts").insert(insert_payload).execute()
        except Exception as exc:
            if (
                not deps.has_missing_transcript_column(exc)
                and not _is_missing_podcast_idempotency_metadata_column(exc)
                and not _is_missing_podcast_options_column(exc)
            ):
                raise
            if deps.has_missing_transcript_column(exc):
                deps.logger.warning(
                    "document_podcasts.transcript column missing, storing legacy payload only. "
                    "Run migration 006_add_document_podcasts_transcript.sql to finish Quest 4.4."
                )
                insert_payload.pop("transcript", None)
            if _is_missing_podcast_idempotency_metadata_column(exc):
                insert_payload.pop("idempotency_operation", None)
                insert_payload.pop("idempotency_fingerprint", None)
            if _is_missing_podcast_options_column(exc):
                insert_payload.pop("options_fingerprint", None)
            create_result = client.table("document_podcasts").insert(insert_payload).execute()
        data = create_result.data or []
        if not data:
            raise HTTPException(status_code=500, detail="Failed to create document podcast")

        created = data[0]
        created.setdefault("transcript", transcript)
        hosts = [payload.host_a or deps.settings.qwen_tts_voice_a, payload.host_b or deps.settings.qwen_tts_voice_b] if payload.host_a or payload.host_b else None
        background_job_id = deps.create_background_job(
            client=client,
            device_uuid=device_uuid,
            job_type=deps.background_job_document_podcast,
            resource_id=str(created["id"]),
            metadata={
                "doc_id": str(doc_id),
                "theme": theme,
                "hosts": hosts,
                "tts_voice": payload.tts_voice,
                "speech_rate": payload.speech_rate,
            },
        )
        deps.schedule_background_task(background_tasks,
            deps.generate_audio_and_update_document_podcast,
            str(created["id"]),
            device_uuid,
            script_text,
            payload.tts_voice,
            payload.speech_rate,
            background_job_id,
            *([hosts] if hosts else []),
        )
        return deps.to_document_podcast_item(created)
    except HTTPException:
        raise
    except Exception as exc:
        if "document_podcasts_device_idempotency_key" in str(exc) or (
            "23505" in str(exc) and "document_podcasts" in str(exc)
        ):
            try:
                if key:
                    replay_row = _find_idempotent_podcast(client, device_uuid, key, fingerprint)
                    if replay_row:
                        details = deps.fetch_document_podcast_details(
                            client=client,
                            filters=[("id", replay_row["id"]), ("device_uuid", device_uuid)],
                            limit=1,
                        )
                        if details:
                            return deps.to_document_podcast_item(details[0])
            except HTTPException:
                raise
            except Exception:
                deps.logger.exception("Failed to recover idempotent podcast: doc_id=%s", doc_id)
        if "document_podcasts_one_active_per_document" in str(exc) or (
            "23505" in str(exc) and "document_podcasts" in str(exc)
        ):
            try:
                existing = (
                    client.table("document_podcasts")
                    .select("id")
                    .eq("doc_id", str(doc_id))
                    .eq("device_uuid", device_uuid)
                    .in_("status", ["pending", "processing"])
                    .order("created_at", desc=True)
                    .limit(1)
                    .execute()
                )
                if existing.data:
                    details = deps.fetch_document_podcast_details(
                        client=client,
                        filters=[("id", existing.data[0]["id"]), ("device_uuid", device_uuid)],
                        limit=1,
                    )
                    if details:
                        return deps.to_document_podcast_item(details[0])
            except Exception:
                deps.logger.exception("Failed to recover concurrently created podcast: doc_id=%s", doc_id)
        raise deps.internal_error(exc, label="Generate document podcast failed") from exc


def update_document_podcast_progress(
    deps: DocumentPodcastDeps,
    doc_id: UUID,
    podcast_id: UUID,
    payload: DocumentPodcastProgressUpdateRequest,
    device_uuid: str,
) -> DocumentPodcastProgressUpdateResponse:
    """Update playback progress of a single-document podcast."""
    if payload.progress_sec < 0:
        raise HTTPException(status_code=400, detail="progress_sec must be >= 0")
    if payload.duration_sec < 0:
        raise HTTPException(status_code=400, detail="duration_sec must be >= 0")

    try:
        client = deps.scoped_client(deps.get_supabase_client(), device_uuid)
        result = (
            client.table("document_podcasts")
            .update(
                {
                    "progress_sec": payload.progress_sec,
                    "duration_sec": payload.duration_sec,
                    "updated_at": deps.datetime.now(timezone.utc).isoformat(),
                }
            )
            .eq("id", str(podcast_id))
            .eq("doc_id", str(doc_id))
            .eq("device_uuid", device_uuid)
            .execute()
        )
        data = result.data or []
        if not data:
            raise HTTPException(status_code=404, detail="Document podcast not found")
        item = data[0]
        return DocumentPodcastProgressUpdateResponse(
            podcast_id=item["id"],
            doc_id=item["doc_id"],
            device_uuid=item["device_uuid"],
            progress_sec=item.get("progress_sec", 0),
            duration_sec=item.get("duration_sec", 0),
            updated_at=item["updated_at"],
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise deps.internal_error(exc, label="Update document podcast progress failed") from exc
