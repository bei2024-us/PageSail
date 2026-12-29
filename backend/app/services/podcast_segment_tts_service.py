"""Segment-level fingerprinted TTS synthesis, caching, partial retry, and WAV stitching."""

from __future__ import annotations

from datetime import datetime, timezone
import logging
from pathlib import Path
import tempfile
from typing import Any, Callable
import uuid
import wave

import httpx

from app.core.http_timeouts import read_limited_bytes, upstream_timeout
from app.services.document_podcast_script import (
    DOC_PODCAST_ERROR_MESSAGES,
    DOC_PODCAST_FALLBACK_MESSAGE,
    classify_doc_podcast_error,
)
from app.services.object_deletion_service import enqueue_pending_object_deletion_from_public_url
from app.services.podcast_pcm import MAX_AUDIO
from app.services.podcast_planner_service import compute_segment_fingerprint
from app.services.tts_service import _concat_wav_files, _gen_audio_file_qwen
from app.utils.oss_client import playback_url, upload_file

logger = logging.getLogger(__name__)


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _measure_wav_duration_ms(path: Path) -> int:
    with wave.open(str(path), "rb") as src:
        rate = src.getframerate()
        if rate <= 0:
            return 0
        return max(0, int(round((src.getnframes() / rate) * 1000)))


def _default_download_segment(url: str, device_uuid: str, dest_path: Path) -> None:
    signed_url = playback_url(url, device_uuid)
    with httpx.stream("GET", signed_url, timeout=upstream_timeout(30.0), follow_redirects=False) as resp:
        if resp.status_code != 200:
            raise RuntimeError(f"Failed to download cached segment audio (status={resp.status_code})")
        data = read_limited_bytes(resp, max_bytes=MAX_AUDIO, label="Cached podcast segment WAV")
    dest_path.write_bytes(data)


def load_assets_by_fingerprint(
    client,
    device_uuid: str,
    fingerprints: list[str],
) -> dict[str, dict[str, Any]]:
    unique_fps = sorted({fp for fp in fingerprints if fp})
    if not unique_fps:
        return {}
    rows = (
        client.table("podcast_audio_assets")
        .select("id, device_uuid, content_fingerprint, voice, speech_rate, audio_url, duration_ms, byte_size")
        .eq("device_uuid", device_uuid)
        .in_("content_fingerprint", unique_fps)
        .execute()
        .data
        or []
    )
    return {str(row["content_fingerprint"]): row for row in rows if row.get("content_fingerprint")}


def _insert_or_fetch_asset(
    client,
    *,
    device_uuid: str,
    content_fingerprint: str,
    voice: str,
    speech_rate: str,
    audio_url: str,
    duration_ms: int,
    byte_size: int,
) -> dict[str, Any]:
    now_iso = _utc_now_iso()
    payload = {
        "device_uuid": device_uuid,
        "content_fingerprint": content_fingerprint,
        "voice": voice,
        "speech_rate": speech_rate,
        "audio_url": audio_url,
        "duration_ms": max(0, int(duration_ms)),
        "byte_size": max(0, int(byte_size)),
        "created_at": now_iso,
        "last_used_at": now_iso,
    }
    try:
        rows = client.table("podcast_audio_assets").insert(payload).execute().data or []
        if rows:
            return rows[0]
    except Exception as exc:
        if "23505" not in str(exc) and "podcast_audio_assets_device_fingerprint_unique" not in str(exc):
            raise
    existing = load_assets_by_fingerprint(client, device_uuid, [content_fingerprint])
    row = existing.get(content_fingerprint)
    if not row:
        raise RuntimeError("Failed to persist podcast audio asset")
    return row


def _build_measured_transcript(segments: list[dict[str, Any]]) -> tuple[str, list[dict[str, Any]]]:
    transcript: list[dict[str, Any]] = []
    script_lines: list[str] = []
    for idx, seg in enumerate(segments):
        speaker = str(seg.get("speaker") or "主持人A")
        text = str(seg.get("text") or "")
        refs = seg.get("evidence_refs") if isinstance(seg.get("evidence_refs"), list) else []
        primary = refs[0] if refs and isinstance(refs[0], dict) else {}
        start_ms = seg.get("start_ms")
        end_ms = seg.get("end_ms")
        transcript.append(
            {
                "id": f"chunk-{idx + 1}",
                "speaker": speaker,
                "text": text,
                "voice": seg.get("voice"),
                "startTime": (start_ms / 1000.0) if isinstance(start_ms, (int, float)) else None,
                "endTime": (end_ms / 1000.0) if isinstance(end_ms, (int, float)) else None,
                "measuredTiming": start_ms is not None and end_ms is not None,
                "source_doc_id": str(primary.get("doc_id") or ""),
                "source_paragraph_id": primary.get("paragraph_id"),
                "source_paragraph_index": int(primary["paragraph_index"]) if isinstance(primary.get("paragraph_index"), int) else 0,
                "evidence_refs": refs,
            }
        )
        script_lines.append(f"{speaker}：{text}")
    return "\n".join(script_lines), transcript


def synthesize_episode_segments(
    *,
    client,
    device_uuid: str,
    episode_id: str,
    target_segment_ids: set[str] | None = None,
    force_resynthesize: bool = False,
    synthesize_segment_fn: Callable[[str, str, str], tuple[Path, str]] = _gen_audio_file_qwen,
    upload_file_fn: Callable[[Path, str], str] = upload_file,
    download_segment_fn: Callable[[str, str, Path], None] = _default_download_segment,
) -> dict[str, Any]:
    """Synthesize missing/failed segments with fingerprint cache reuse, then stitch WAV."""
    ep_rows = (
        client.table("podcast_episodes")
        .select("*")
        .eq("id", episode_id)
        .eq("device_uuid", device_uuid)
        .limit(1)
        .execute()
        .data
        or []
    )
    if not ep_rows:
        raise ValueError("Podcast episode not found")
    episode = ep_rows[0]
    old_stitched_url = str(episode.get("stitched_audio_url") or "").strip()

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
    if not segments:
        now_iso = _utc_now_iso()
        client.table("podcast_episodes").update(
            {"status": "failed", "error_code": "NO_SEGMENTS", "error_message": "播客脚本为空，无法合成", "updated_at": now_iso}
        ).eq("id", episode_id).eq("device_uuid", device_uuid).execute()
        return {"status": "failed", "reused_segments": 0, "synthesized_segments": 0, "failed_segments": 0}

    client.table("podcast_episodes").update(
        {"status": "synthesizing", "error_code": None, "error_message": None, "updated_at": _utc_now_iso()}
    ).eq("id", episode_id).eq("device_uuid", device_uuid).execute()

    fingerprints = [
        str(
            seg.get("content_fingerprint")
            or compute_segment_fingerprint(
                text=str(seg.get("text") or ""),
                voice=str(seg.get("voice") or episode.get("host_a") or "Cherry"),
                speech_rate=str(seg.get("speech_rate") or episode.get("speech_rate") or "normal"),
            )
        )
        for seg in segments
    ]
    asset_cache = load_assets_by_fingerprint(client, device_uuid, fingerprints)

    reused_count = 0
    synthesized_count = 0
    failed_count = 0
    local_temp_files: dict[str, Path] = {}
    asset_url_by_seg_id: dict[str, str] = {}

    try:
        for seg, fp in zip(segments, fingerprints):
            seg_id = str(seg["id"])
            voice = str(seg.get("voice") or episode.get("host_a") or "Cherry")
            speech_rate = str(seg.get("speech_rate") or episode.get("speech_rate") or "normal")
            in_target = target_segment_ids is None or seg_id in target_segment_ids

            cached = None if (force_resynthesize and in_target) else asset_cache.get(fp)
            if cached is not None:
                duration_ms = int(cached.get("duration_ms") or seg.get("duration_ms") or 0)
                client.table("podcast_segments").update(
                    {
                        "content_fingerprint": fp,
                        "status": "ready",
                        "audio_asset_id": cached["id"],
                        "duration_ms": duration_ms,
                        "error_code": None,
                        "error_message": None,
                        "updated_at": _utc_now_iso(),
                    }
                ).eq("id", seg_id).eq("device_uuid", device_uuid).execute()
                seg["status"] = "ready"
                seg["audio_asset_id"] = cached["id"]
                seg["duration_ms"] = duration_ms
                asset_url_by_seg_id[seg_id] = str(cached["audio_url"])
                reused_count += 1
                continue

            if not in_target and str(seg.get("status") or "") == "ready" and seg.get("audio_asset_id"):
                reused_count += 1
                continue

            client.table("podcast_segments").update(
                {"status": "synthesizing", "error_code": None, "error_message": None, "updated_at": _utc_now_iso()}
            ).eq("id", seg_id).eq("device_uuid", device_uuid).execute()

            try:
                audio_path, ext = synthesize_segment_fn(str(seg.get("text") or ""), voice, speech_rate)
                if ext != "wav":
                    audio_path.unlink(missing_ok=True)
                    raise RuntimeError("Segmented podcast synthesis requires PCM WAV")
                duration_ms = _measure_wav_duration_ms(audio_path)
                byte_size = audio_path.stat().st_size
                # Keep flat key under podcasts/{device_uuid}/ to match oss_client.playback_url allowlist.
                object_key = f"podcasts/{device_uuid}/seg-{fp[:24]}.wav"
                audio_url = upload_file_fn(audio_path, object_key)
                asset = _insert_or_fetch_asset(
                    client,
                    device_uuid=device_uuid,
                    content_fingerprint=fp,
                    voice=voice,
                    speech_rate=speech_rate,
                    audio_url=audio_url,
                    duration_ms=duration_ms,
                    byte_size=byte_size,
                )
                asset_cache[fp] = asset
                client.table("podcast_segments").update(
                    {
                        "content_fingerprint": fp,
                        "status": "ready",
                        "audio_asset_id": asset["id"],
                        "duration_ms": duration_ms,
                        "error_code": None,
                        "error_message": None,
                        "updated_at": _utc_now_iso(),
                    }
                ).eq("id", seg_id).eq("device_uuid", device_uuid).execute()
                seg["status"] = "ready"
                seg["audio_asset_id"] = asset["id"]
                seg["duration_ms"] = duration_ms
                local_temp_files[seg_id] = audio_path
                asset_url_by_seg_id[seg_id] = str(asset["audio_url"])
                synthesized_count += 1
            except Exception as exc:
                logger.exception("Segment TTS synthesis failed: episode_id=%s seg_id=%s", episode_id, seg_id)
                error_code = classify_doc_podcast_error(exc)
                error_message = DOC_PODCAST_ERROR_MESSAGES.get(error_code, DOC_PODCAST_FALLBACK_MESSAGE)
                client.table("podcast_segments").update(
                    {
                        "status": "failed",
                        "error_code": error_code,
                        "error_message": error_message,
                        "updated_at": _utc_now_iso(),
                    }
                ).eq("id", seg_id).eq("device_uuid", device_uuid).execute()
                seg["status"] = "failed"
                seg["error_code"] = error_code
                seg["error_message"] = error_message
                failed_count += 1

        # Refresh asset URLs for segments that stayed ready outside target_segment_ids.
        missing_asset_ids = [
            str(seg["audio_asset_id"])
            for seg in segments
            if str(seg.get("status") or "") == "ready"
            and seg.get("audio_asset_id")
            and str(seg["id"]) not in asset_url_by_seg_id
        ]
        if missing_asset_ids:
            fetched_assets = (
                client.table("podcast_audio_assets")
                .select("id, audio_url, duration_ms")
                .eq("device_uuid", device_uuid)
                .in_("id", missing_asset_ids)
                .execute()
                .data
                or []
            )
            by_asset_id = {str(r["id"]): r for r in fetched_assets}
            for seg in segments:
                sid = str(seg["id"])
                aid = str(seg.get("audio_asset_id") or "")
                if sid not in asset_url_by_seg_id and aid in by_asset_id:
                    asset_url_by_seg_id[sid] = str(by_asset_id[aid]["audio_url"])

        if failed_count > 0 or any(str(seg.get("status") or "") != "ready" for seg in segments):
            status = "partial_failed" if any(str(seg.get("status") or "") == "ready" for seg in segments) else "failed"
            error_msg = "部分片段合成失败，已保留成功片段，可一键仅重试失败段" if status == "partial_failed" else DOC_PODCAST_FALLBACK_MESSAGE
            client.table("podcast_episodes").update(
                {
                    "status": status,
                    "error_code": "PARTIAL_SEGMENT_FAILED" if status == "partial_failed" else "ALL_SEGMENTS_FAILED",
                    "error_message": error_msg,
                    "updated_at": _utc_now_iso(),
                }
            ).eq("id", episode_id).eq("device_uuid", device_uuid).execute()
            return {
                "status": status,
                "reused_segments": reused_count,
                "synthesized_segments": synthesized_count,
                "failed_segments": failed_count,
            }

        # All segments ready: stitch into one compatible full WAV and update exact measured timings.
        with tempfile.TemporaryDirectory() as tmpdir:
            part_paths: list[Path] = []
            elapsed_ms = 0
            for idx, seg in enumerate(segments):
                sid = str(seg["id"])
                if sid in local_temp_files and local_temp_files[sid].exists():
                    part_path = local_temp_files[sid]
                else:
                    part_path = Path(tmpdir) / f"part-{idx}.wav"
                    seg_url = asset_url_by_seg_id.get(sid) or ""
                    if not seg_url:
                        raise RuntimeError(f"Missing cached audio URL for segment {sid}")
                    download_segment_fn(seg_url, device_uuid, part_path)
                dur_ms = _measure_wav_duration_ms(part_path)
                start_ms = elapsed_ms
                end_ms = elapsed_ms + dur_ms
                elapsed_ms = end_ms
                seg["duration_ms"] = dur_ms
                seg["start_ms"] = start_ms
                seg["end_ms"] = end_ms
                part_paths.append(part_path)
                client.table("podcast_segments").update(
                    {"duration_ms": dur_ms, "start_ms": start_ms, "end_ms": end_ms, "updated_at": _utc_now_iso()}
                ).eq("id", sid).eq("device_uuid", device_uuid).execute()

            merged_path = Path(tmpdir) / "episode.wav"
            _concat_wav_files(part_paths, merged_path, silence_sec=0)
            stitched_url = upload_file_fn(merged_path, f"podcasts/{device_uuid}/{uuid.uuid4().hex}.wav")

        duration_sec = int(round(elapsed_ms / 1000.0))
        client.table("podcast_episodes").update(
            {
                "status": "ready",
                "stitched_audio_url": stitched_url,
                "duration_sec": duration_sec,
                "error_code": None,
                "error_message": None,
                "updated_at": _utc_now_iso(),
            }
        ).eq("id", episode_id).eq("device_uuid", device_uuid).execute()

        # Sync legacy link table rows if linked.
        legacy_doc_podcast_id = episode.get("legacy_document_podcast_id")
        legacy_mind_sync_id = episode.get("legacy_mind_sync_archive_id")
        if legacy_doc_podcast_id or legacy_mind_sync_id:
            script_text, transcript = _build_measured_transcript(segments)
        if legacy_doc_podcast_id:
            client.table("document_podcasts").update(
                {
                    "audio_url": stitched_url,
                    "script_text": script_text,
                    "transcript": transcript,
                    "duration_sec": duration_sec,
                    "status": "ready",
                    "error_code": None,
                    "error_message": None,
                    "updated_at": _utc_now_iso(),
                }
            ).eq("id", str(legacy_doc_podcast_id)).eq("device_uuid", device_uuid).execute()

        if legacy_mind_sync_id:
            client.table("mind_sync_archives").update(
                {
                    "audio_url": stitched_url,
                    "script_text": script_text,
                    "transcript": transcript,
                    "duration_sec": duration_sec,
                    "status": "ready",
                    "error_code": None,
                    "error_message": None,
                    "updated_at": _utc_now_iso(),
                }
            ).eq("id", str(legacy_mind_sync_id)).eq("device_uuid", device_uuid).execute()

        if old_stitched_url and old_stitched_url != stitched_url:
            try:
                enqueue_pending_object_deletion_from_public_url(
                    client=client,
                    device_uuid=device_uuid,
                    object_url=old_stitched_url,
                    allowed_prefix=f"podcasts/{device_uuid}/",
                    source_type="podcast_episode",
                    source_id=episode_id,
                )
            except Exception:
                logger.warning("Could not enqueue old stitched podcast audio cleanup: episode_id=%s", episode_id)

        return {
            "status": "ready",
            "stitched_audio_url": stitched_url,
            "duration_sec": duration_sec,
            "reused_segments": reused_count,
            "synthesized_segments": synthesized_count,
            "failed_segments": 0,
        }
    finally:
        for path in local_temp_files.values():
            path.unlink(missing_ok=True)
