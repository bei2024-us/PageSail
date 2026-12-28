"""Mind sync APIs for Quest 3.4."""

import logging
import threading
from weakref import WeakValueDictionary
import functools
import re
import anyio
from collections import Counter
from uuid import UUID
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query

from app.core.background_executor import schedule_background_task
from app.core.db import get_supabase_client
from app.core.config import settings
from app.utils.oss_client import playback_url
from app.core.deps import get_device_uuid
from app.core.errors import internal_error
from app.core.rate_limit import enforce_paid_rate_limit
from app.core.scoped_db import scoped_client
from app.schemas.mind_sync import (
    MindSyncAutoTriggerRequest,
    MindSyncAutoTriggerResponse,
    MindSyncDeleteResponse,
    MindSyncLatestResponse,
    MindSyncProgressUpdateRequest,
    MindSyncProgressUpdateResponse,
    MindSyncTriggerRequest,
    MindSyncTriggerResponse,
)
from app.services.background_job_service import (
    claim_stale_background_jobs_for_replay,
    create_background_job,
    has_active_fresh_background_job,
    is_stale_resource,
    mark_background_job_failed,
    mark_background_job_processing,
    mark_background_job_ready,
    mark_stale_background_jobs_failed,
)
from app.services.object_deletion_service import enqueue_pending_object_deletion_from_public_url
from app.services.prompt_safety import looks_like_prompt_injection, sanitize_untrusted_audio_text
from app.services.tts_service import synthesize_measured_podcast, synthesize_podcast_to_oss
from app.utils.oss_client import delete_file_by_public_url

router = APIRouter(prefix="/api/v1/mind-sync", tags=["Mind Sync"])
logger = logging.getLogger(__name__)

_locks = WeakValueDictionary()
_locks_guard = threading.Lock()


def _get_mind_sync_lock(device_uuid: str) -> threading.Lock:
    with _locks_guard:
        lock = _locks.get(device_uuid)
        if lock is None:
            lock = _locks[device_uuid] = threading.Lock()
        return lock


def _offload_sync_route(fn):
    @functools.wraps(fn)
    async def wrapper(*args, **kwargs):
        return await anyio.to_thread.run_sync(functools.partial(fn, *args, **kwargs))

    return wrapper

_CN_STOPWORDS = {
    "我们",
    "你们",
    "他们",
    "这个",
    "那个",
    "一种",
    "以及",
    "进行",
    "相关",
    "通过",
    "可能",
    "已经",
    "如何",
    "什么",
    "因为",
    "如果",
    "没有",
    "可以",
    "需要",
    "作为",
    "对于",
    "这样",
    "就是",
    "内容",
    "文章",
    "阅读",
    "观点",
}

_EN_STOPWORDS = {
    "the",
    "and",
    "that",
    "with",
    "from",
    "this",
    "have",
    "will",
    "your",
    "about",
    "into",
    "article",
    "readverse",
}

_MIND_SYNC_ERROR_UNKNOWN = "MIND_SYNC_UNKNOWN"
_MIND_SYNC_ERROR_TIMEOUT = "MIND_SYNC_TTS_TIMEOUT"
_MIND_SYNC_ERROR_AUTH = "MIND_SYNC_TTS_AUTH"
_MIND_SYNC_ERROR_INVALID_PARAM = "MIND_SYNC_TTS_INVALID_PARAM"
_MIND_SYNC_ERROR_RATE_LIMIT = "MIND_SYNC_TTS_RATE_LIMIT"
_MIND_SYNC_ERROR_NETWORK = "MIND_SYNC_TTS_NETWORK"
_MIND_SYNC_ERROR_STALE = "MIND_SYNC_STALE_TIMEOUT"
_BACKGROUND_JOB_MIND_SYNC = "mind_sync"


def _classify_mind_sync_error(exc: Exception) -> str:
    # 启发式分类：对异常文本做关键字 / 状态码子串匹配，依赖上游（DashScope / httpx）当前的报错措辞——
    # 属脆弱假设，措辞变化可能落到 UNKNOWN（只影响给用户的归类文案，不影响重试 / 对账逻辑）。
    # 顺序敏感：自上而下首个命中即返回，故更具体的码（401/403、400、429）须排在通用 network 之前。
    text = str(exc).lower()
    if "timeout" in text:
        return _MIND_SYNC_ERROR_TIMEOUT
    if "401" in text or "403" in text or "auth" in text or "token" in text:
        return _MIND_SYNC_ERROR_AUTH
    if "invalidparameter" in text or "invalid parameter" in text or "400" in text:
        return _MIND_SYNC_ERROR_INVALID_PARAM
    if "429" in text or "rate limit" in text or "throttle" in text:
        return _MIND_SYNC_ERROR_RATE_LIMIT
    if "connection" in text or "dns" in text or "network" in text:
        return _MIND_SYNC_ERROR_NETWORK
    return _MIND_SYNC_ERROR_UNKNOWN


_MIND_SYNC_FALLBACK_MESSAGE = "复盘音频生成失败，请稍后重试"
# 落库的 error_message 只用友好文案（按 error_code 映射）；原始异常仅进日志，不回传前端。
_MIND_SYNC_ERROR_MESSAGES = {
    _MIND_SYNC_ERROR_TIMEOUT: "生成超时，请稍后重试",
    _MIND_SYNC_ERROR_AUTH: "音频服务暂不可用，请稍后重试",
    _MIND_SYNC_ERROR_INVALID_PARAM: "生成参数有误，请稍后重试",
    _MIND_SYNC_ERROR_RATE_LIMIT: "服务繁忙，请稍后重试",
    _MIND_SYNC_ERROR_NETWORK: "网络异常，请检查后重试",
    _MIND_SYNC_ERROR_STALE: "生成超时（服务可能已重启），请重试",
}


# 后台任务仍由 FastAPI BackgroundTasks 执行；background_jobs 负责在用户重新进入页面时
# 认领并重放可恢复任务，无法恢复的旧 pending 才标记为 failed。
_STALE_PENDING_MINUTES = 10
_MIND_SYNC_TRIGGER_SELECT = (
    "id, device_uuid, theme, status, audio_url, script_text, "
    "error_code, error_message, source_doc_ids, created_at"
)


def _recover_stale_mind_sync_jobs(
    *,
    client,
    device_uuid: str,
    background_tasks: BackgroundTasks,
) -> set[str]:
    recovered: set[str] = set()
    claimed = claim_stale_background_jobs_for_replay(
        client=client,
        device_uuid=device_uuid,
        job_type=_BACKGROUND_JOB_MIND_SYNC,
        stale_minutes=_STALE_PENDING_MINUTES,
        limit=5,
    )
    for job in claimed:
        archive_id = str(job.get("resource_id") or "").strip()
        job_id = str(job.get("id") or "").strip() or None
        metadata = job.get("metadata") if isinstance(job.get("metadata"), dict) else {}
        if not archive_id:
            continue
        try:
            result = (
                client.table("mind_sync_archives")
                .select(_MIND_SYNC_TRIGGER_SELECT)
                .eq("id", archive_id)
                .eq("device_uuid", device_uuid)
                .limit(1)
                .execute()
            )
            rows = result.data or []
            if not rows:
                mark_background_job_failed(
                    client=client,
                    device_uuid=device_uuid,
                    job_id=job_id,
                    job_type=_BACKGROUND_JOB_MIND_SYNC,
                    resource_id=archive_id,
                    error_code=_MIND_SYNC_ERROR_STALE,
                    error_message=_MIND_SYNC_ERROR_MESSAGES[_MIND_SYNC_ERROR_STALE],
                    metadata=metadata,
                )
                continue

            archive = rows[0]
            status = str(archive.get("status") or "").strip().lower()
            if status == "ready":
                mark_background_job_ready(
                    client=client,
                    device_uuid=device_uuid,
                    job_id=job_id,
                    job_type=_BACKGROUND_JOB_MIND_SYNC,
                    resource_id=archive_id,
                    metadata={"audio_url": archive.get("audio_url")},
                )
                continue
            if status != "pending":
                mark_background_job_failed(
                    client=client,
                    device_uuid=device_uuid,
                    job_id=job_id,
                    job_type=_BACKGROUND_JOB_MIND_SYNC,
                    resource_id=archive_id,
                    error_code=archive.get("error_code") or _MIND_SYNC_ERROR_STALE,
                    error_message=archive.get("error_message") or _MIND_SYNC_ERROR_MESSAGES[_MIND_SYNC_ERROR_STALE],
                    metadata=metadata,
                )
                continue

            schedule_background_task(background_tasks,
                _generate_audio_and_update_archive,
                archive_id,
                device_uuid,
                archive.get("script_text", ""),
                metadata.get("tts_voice"),
                metadata.get("speech_rate"),
                job_id,
                *([metadata["hosts"]] if metadata.get("hosts") else []),
            )
            recovered.add(archive_id)
        except Exception:
            logger.exception("Recover stale mind-sync job failed: archive_id=%s", archive_id)
    return recovered


def _reap_stale_pending(
    client,
    device_uuid: str,
    background_tasks: BackgroundTasks | None = None,
) -> set[str]:
    recovered = (
        _recover_stale_mind_sync_jobs(
            client=client,
            device_uuid=device_uuid,
            background_tasks=background_tasks,
        )
        if background_tasks is not None
        else set()
    )
    try:
        cutoff = datetime.now(timezone.utc) - timedelta(minutes=_STALE_PENDING_MINUTES)
        stale_rows = (
            client.table("mind_sync_archives")
            .select("id, status, updated_at, created_at")
            .eq("device_uuid", device_uuid)
            .eq("status", "pending")
            .execute()
            .data
            or []
        )
        for row in stale_rows:
            archive_id = str(row.get("id") or "").strip()
            if (
                archive_id in recovered
                or not is_stale_resource(row, cutoff)
                or has_active_fresh_background_job(
                    client=client,
                    device_uuid=device_uuid,
                    job_type=_BACKGROUND_JOB_MIND_SYNC,
                    resource_id=archive_id,
                    cutoff=cutoff,
                )
            ):
                continue
            update = (
                client.table("mind_sync_archives")
                .update(
                    {
                        "status": "failed",
                        "error_code": _MIND_SYNC_ERROR_STALE,
                        "error_message": _MIND_SYNC_ERROR_MESSAGES[_MIND_SYNC_ERROR_STALE],
                        "updated_at": datetime.now(timezone.utc).isoformat(),
                    }
                )
                .eq("id", archive_id)
                .eq("device_uuid", device_uuid)
                .eq("status", "pending")
            )
            if row.get("updated_at"):
                update = update.eq("updated_at", row["updated_at"])
            update.execute()
        mark_stale_background_jobs_failed(
            client=client,
            device_uuid=device_uuid,
            job_type=_BACKGROUND_JOB_MIND_SYNC,
            stale_minutes=_STALE_PENDING_MINUTES,
            error_code=_MIND_SYNC_ERROR_STALE,
            error_message=_MIND_SYNC_ERROR_MESSAGES[_MIND_SYNC_ERROR_STALE],
        )
    except Exception:
        logger.exception("Reap stale pending mind-sync failed: device_uuid=%s", device_uuid)
    return recovered


def _normalize_term(term: str) -> str:
    raw = term.strip().lower()
    if not raw:
        return ""
    if looks_like_prompt_injection(raw):
        return ""

    if re.search(r"[\u4e00-\u9fff]", raw):
        # Prefer readable Chinese phrase segments and avoid function-word fragments.
        parts = [p for p in re.split(r"[的在与及和并对将为了]", raw) if len(p) >= 2]
        if parts:
            raw = max(parts, key=len)
        raw = raw.strip("，。；：、（）《》【】“”‘’ ")
        if len(raw) < 2 or len(raw) > 14:
            return ""
    else:
        if len(raw) < 4 or len(raw) > 20:
            return ""
        if raw in _EN_STOPWORDS:
            return ""
    return raw


def _extract_terms(text: str) -> list[str]:
    cn_tokens = re.findall(r"[\u4e00-\u9fff]{2,12}", text)
    en_tokens = re.findall(r"[a-zA-Z]{4,16}", text)
    terms: list[str] = []

    for token in cn_tokens:
        normalized = _normalize_term(token)
        if normalized and normalized not in _CN_STOPWORDS:
            terms.append(normalized)
    for token in en_tokens:
        normalized = _normalize_term(token)
        if normalized:
            terms.append(normalized)

    return terms


def _strip_inline_markdown(text: str) -> str:
    text = re.sub(r"!\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"(\*\*|__)(.*?)\1", r"\2", text)
    text = re.sub(r"(\*|_)(.*?)\1", r"\2", text)
    text = re.sub(r"`([^`]+)`", r"\1", text)
    return text


def _normalize_comparable(text: str) -> str:
    return re.sub(r"[\s，。！？；：、“”‘’（）《》【】,.!?;:()\[\]\-—…·`*_~#>|]", "", text).lower()


def _pick_summary_sentence(raw_content: str, title: str = "") -> str:
    fallback = "该文以问题拆解为主，值得后续复盘。"
    if not raw_content:
        return fallback

    comparable_title = _normalize_comparable(title)
    heading_candidates: list[str] = []
    body_candidates: list[str] = []
    for raw_line in raw_content.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        is_heading = bool(re.match(r"^#{1,6}\s+", line))
        cleaned = re.sub(r"^#{1,6}\s+", "", line)
        cleaned = re.sub(r"^>\s*", "", cleaned)
        cleaned = re.sub(r"^[-*+]\s+", "", cleaned)
        cleaned = re.sub(r"^\d+\.\s+", "", cleaned)
        cleaned = re.sub(r"\s+", " ", _strip_inline_markdown(cleaned)).strip()
        if not cleaned:
            continue
        if is_heading:
            if not comparable_title or _normalize_comparable(cleaned) != comparable_title:
                heading_candidates.append(cleaned)
        else:
            body_candidates.append(cleaned)

    normalized = " ".join(body_candidates) or " ".join(heading_candidates)
    if not normalized:
        return fallback

    parts = [segment.strip() for segment in re.split(r"[。！？.!?]", normalized) if segment.strip()]
    sentence = parts[0] if parts else normalized
    return sanitize_untrusted_audio_text(
        sentence,
        fallback="该段包含疑似指令文本，建议回到原文核对。",
        limit=60,
    )


def _safe_script_title(title: str) -> str:
    return sanitize_untrusted_audio_text(
        title or "未命名文章",
        fallback="已隐藏疑似指令标题",
        limit=80,
    )


def _build_theme_and_script(docs: list[dict], force_regenerate: bool) -> tuple[str, str]:
    doc_count = len(docs)
    if doc_count == 0:
        return (
            "阅读空窗期回顾（0篇）",
            "\n".join(
                [
                    "主持人A：欢迎收听页航 PageSail 的思想织锦。",
                    "主持人B：你最近还没有新增阅读记录。",
                    "主持人A：建议先导入一篇长文，我们会在下一期生成真正的思想织锦。",
                ]
            ),
        )

    theme_prefix = "强制重算" if force_regenerate else "自动汇总"
    term_counter: Counter[str] = Counter()
    doc_term_sets: list[tuple[str, set[str]]] = []
    for item in docs:
        title = item.get("title", "")
        body = item.get("raw_content", "")

        # Title phrases have higher semantic weight than body snippets.
        title_terms = _extract_terms(title)
        body_terms = _extract_terms(body[:1200])
        term_counter.update(title_terms)
        for term in title_terms:
            term_counter[term] += 2

        term_counter.update(body_terms)
        doc_term_sets.append((_safe_script_title(title or "未命名文章"), set(title_terms) | set(body_terms)))

    keywords = [term for term, _ in term_counter.most_common(3)]
    if not keywords:
        keywords = [_normalize_term(item.get("title", "")) for item in docs[:3]]
        keywords = [term for term in keywords if term]
    while len(keywords) < 3:
        keywords.append("思考")

    shared_titles = [
        doc_title
        for doc_title, terms in doc_term_sets
        if keywords[0] in terms and keywords[1] in terms
    ]
    if shared_titles:
        synthesis_line = (
            f"主持人A：从词频共现看，{keywords[0]}与{keywords[1]}同时出现在《{shared_titles[0]}》等材料中，建议结合原文核对两者关系。"
        )
    else:
        synthesis_line = (
            f"主持人A：近期阅读横跨了{keywords[0]}与{keywords[1]}两个方向，暂未发现明显共现，可以对比它们的适用边界。"
        )

    theme = f"{theme_prefix}认知主题：{keywords[0]}、{keywords[1]}、{keywords[2]}"

    top_titles = [_safe_script_title(item.get("title", "未命名文章")) for item in docs[:3]]
    title_line = "；".join(top_titles)
    highlight_line = "；".join(
        f"{_safe_script_title(item.get('title', '未命名文章'))}：{_pick_summary_sentence(item.get('raw_content', ''), item.get('title', ''))}"
        for item in docs[:2]
    )

    script_text = "\n".join(
        [
            "主持人A：欢迎收听页航 PageSail 的思想织锦。",
            f"主持人B：我们聚合了最近的{doc_count}篇阅读，主题聚焦在{keywords[0]}、{keywords[1]}与{keywords[2]}。",
            f"主持人A：高频出现的文章包括：{title_line}。",
            f"主持人B：关键洞察可以浓缩为：{highlight_line}。",
            synthesis_line,
            f"主持人B：建议下一步围绕{keywords[2]}补一篇对照材料，形成闭环。",
        ]
    )
    return theme, script_text


def _to_trigger_response(item: dict) -> MindSyncTriggerResponse:
    from app.schemas.podcast_orchestration import PODCAST_CAPABILITIES

    source_doc_ids_raw = item.get("source_doc_ids") or []
    source_doc_ids = [str(doc_id) for doc_id in source_doc_ids_raw]
    return MindSyncTriggerResponse(
        archive_id=item["id"],
        device_uuid=item["device_uuid"],
        theme=item["theme"],
        status=item["status"],
        audio_url=playback_url(item["audio_url"], item["device_uuid"]),
        script_text=item.get("script_text", ""),
        error_code=item.get("error_code"),
        error_message=item.get("error_message"),
        transcript=item.get("transcript") or [],
        source_doc_ids=source_doc_ids,
        episode_id=item.get("episode_id"),
        capabilities=list(PODCAST_CAPABILITIES),
        created_at=item["created_at"],
    )


def _to_latest_response(item: dict) -> MindSyncLatestResponse:
    from app.schemas.podcast_orchestration import PODCAST_CAPABILITIES

    source_doc_ids_raw = item.get("source_doc_ids") or []
    source_doc_ids = [str(doc_id) for doc_id in source_doc_ids_raw]
    return MindSyncLatestResponse(
        archive_id=item["id"],
        device_uuid=item["device_uuid"],
        theme=item["theme"],
        status=item["status"],
        audio_url=playback_url(item["audio_url"], item["device_uuid"]),
        script_text=item.get("script_text", ""),
        error_code=item.get("error_code"),
        error_message=item.get("error_message"),
        transcript=item.get("transcript") or [],
        source_doc_ids=source_doc_ids,
        progress_sec=item.get("progress_sec", 0),
        duration_sec=item.get("duration_sec", 0),
        episode_id=item.get("episode_id"),
        capabilities=list(PODCAST_CAPABILITIES),
        created_at=item["created_at"],
    )


def _generate_audio_and_update_archive(
    archive_id: str,
    device_uuid: str,
    script_text: str,
    tts_voice: str | None = None,
    speech_rate: str | None = None,
    background_job_id: str | None = None,
    hosts: list[str] | None = None,
) -> None:
    """Background worker: generate audio then update pending archive status."""
    client = scoped_client(get_supabase_client(), device_uuid)
    mark_background_job_processing(
        client=client,
        device_uuid=device_uuid,
        job_id=background_job_id,
        job_type=_BACKGROUND_JOB_MIND_SYNC,
        resource_id=archive_id,
    )
    try:
        measured = {}
        if hosts:
            audio_url, lines = synthesize_measured_podcast(script_text, device_uuid, hosts, speech_rate)
            measured = {"transcript": lines, "duration_sec": round(lines[-1]["endTime"])}
        else:
            audio_url = synthesize_podcast_to_oss(script_text=script_text, device_uuid=device_uuid,
                                                  vcn=tts_voice, speech_rate=speech_rate)
        (
            client.table("mind_sync_archives")
            .update(
                {
                    **measured,
                    "audio_url": audio_url,
                    "status": "ready",
                    "error_code": None,
                    "error_message": None,
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                }
            )
            .eq("id", archive_id)
            .eq("device_uuid", device_uuid)
            .execute()
        )
        mark_background_job_ready(
            client=client,
            device_uuid=device_uuid,
            job_id=background_job_id,
            job_type=_BACKGROUND_JOB_MIND_SYNC,
            resource_id=archive_id,
            metadata={"audio_url": audio_url},
        )
    except Exception as exc:
        logger.exception("Mind sync background generation failed: archive_id=%s", archive_id)
        error_code = _classify_mind_sync_error(exc)
        (
            client.table("mind_sync_archives")
            .update(
                {
                    "status": "failed",
                    "error_code": error_code,
                    "error_message": _MIND_SYNC_ERROR_MESSAGES.get(error_code, _MIND_SYNC_FALLBACK_MESSAGE),
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                }
            )
            .eq("id", archive_id)
            .eq("device_uuid", device_uuid)
            .execute()
        )
        mark_background_job_failed(
            client=client,
            device_uuid=device_uuid,
            job_id=background_job_id,
            job_type=_BACKGROUND_JOB_MIND_SYNC,
            resource_id=archive_id,
            error_code=error_code,
            error_message=_MIND_SYNC_ERROR_MESSAGES.get(error_code, _MIND_SYNC_FALLBACK_MESSAGE),
        )


def _delete_mind_sync_audio_object(
    *,
    client,
    device_uuid: str,
    archive_id: str,
    audio_url: str,
) -> bool:
    audio_url = audio_url.strip()
    if not audio_url:
        return False
    allowed_prefix = f"podcasts/{device_uuid}/"
    try:
        return delete_file_by_public_url(audio_url, allowed_prefix=allowed_prefix)
    except Exception as exc:
        logger.warning(
            "Mind sync audio OSS deletion failed: archive_id=%s",
            archive_id,
            exc_info=True,
        )
        try:
            enqueued = enqueue_pending_object_deletion_from_public_url(
                client=client,
                device_uuid=device_uuid,
                object_url=audio_url,
                allowed_prefix=allowed_prefix,
                source_type="mind_sync_archive",
                source_id=archive_id,
                last_error=exc,
            )
            if enqueued:
                logger.info("Enqueued pending mind sync audio deletion: archive_id=%s", archive_id)
        except Exception:
            logger.warning(
                "Pending mind sync audio deletion enqueue failed: archive_id=%s",
                archive_id,
                exc_info=True,
            )
        return False


def _delete_background_jobs_for_archive(*, client, device_uuid: str, archive_id: str) -> None:
    try:
        (
            client.table("background_jobs")
            .delete()
            .eq("job_type", _BACKGROUND_JOB_MIND_SYNC)
            .eq("resource_id", archive_id)
            .eq("device_uuid", device_uuid)
            .execute()
        )
    except Exception:
        logger.warning("Background job cleanup skipped for deleted mind sync archive: archive_id=%s", archive_id, exc_info=True)


def _parse_archive_datetime(value: object) -> datetime | None:
    if isinstance(value, datetime):
        parsed = value
    elif isinstance(value, str) and value.strip():
        try:
            parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
        except ValueError:
            return None
    else:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _fetch_pending_mind_sync_archive(client, device_uuid: str) -> dict | None:
    result = (
        client.table("mind_sync_archives")
        .select(_MIND_SYNC_TRIGGER_SELECT)
        .eq("device_uuid", device_uuid)
        .eq("status", "pending")
        .order("created_at", desc=True)
        .limit(1)
        .execute()
    )
    data = result.data or []
    return data[0] if data else None


def _fetch_latest_mind_sync_archive(client, device_uuid: str, *, ready_only: bool = False) -> dict | None:
    query = (
        client.table("mind_sync_archives")
        .select(_MIND_SYNC_TRIGGER_SELECT)
        .eq("device_uuid", device_uuid)
    )
    if ready_only:
        query = query.eq("status", "ready")
    result = query.order("created_at", desc=True).limit(1).execute()
    data = result.data or []
    return data[0] if data else None


def _fetch_recent_mind_sync_documents(client, device_uuid: str, limit: int) -> list[dict]:
    result = (
        client.table("documents")
        .select("id, title, raw_content, created_at")
        .eq("device_uuid", device_uuid)
        .order("created_at", desc=True)
        .limit(limit)
        .execute()
    )
    return result.data or []


def _count_mind_sync_new_documents(
    client,
    device_uuid: str,
    latest_archive_at: datetime | None,
) -> int:
    query = (
        client.table("documents")
        .select("id, created_at")
        .eq("device_uuid", device_uuid)
    )
    if latest_archive_at is not None:
        query = query.gt("created_at", latest_archive_at.isoformat())
    result = query.execute()
    return len(result.data or [])


def _create_mind_sync_archive(
    *,
    client,
    background_tasks: BackgroundTasks,
    device_uuid: str,
    docs: list[dict],
    force_regenerate: bool,
    tts_voice: str | None,
    speech_rate: str | None,
    trigger_source: str,
    hosts: list[str] | None = None,
    mode: str = "overview",
    focus_topic: str = "",
    target_length: str = "medium",
    density: str = "balanced",
) -> MindSyncTriggerResponse:
    source_doc_ids = [str(item["id"]) for item in docs]
    has_custom_options = (
        mode != "overview"
        or bool((focus_topic or "").strip())
        or target_length != "medium"
        or density != "balanced"
    )
    if has_custom_options and docs:
        from app.services.podcast_planner_service import plan_podcast_episode

        plan = plan_podcast_episode(
            docs=docs,
            scope="mind_sync",
            mode=mode,  # type: ignore[arg-type]
            focus_topic=focus_topic,
            target_length=target_length,  # type: ignore[arg-type]
            density=density,  # type: ignore[arg-type]
            host_a=(hosts[0] if hosts else settings.qwen_tts_voice_a),
            host_b=(hosts[1] if hosts and len(hosts) > 1 else settings.qwen_tts_voice_b),
            speech_rate=(speech_rate or "normal"),  # type: ignore[arg-type]
            use_llm=False,
        )
        theme = plan.theme
        script_text = "\n".join(f"{seg.speaker}：{seg.text}" for seg in plan.segments)
    else:
        theme, script_text = _build_theme_and_script(docs, force_regenerate)

    result = (
        client.table("mind_sync_archives")
        .insert(
            {
                "device_uuid": device_uuid,
                "theme": theme,
                "script_text": script_text,
                "audio_url": "",
                "status": "pending",
                "error_code": None,
                "error_message": None,
                "progress_sec": 0,
                "duration_sec": 0,
                "source_doc_ids": source_doc_ids,
            }
        )
        .execute()
    )

    data = result.data or []
    if not data:
        raise HTTPException(status_code=500, detail="Failed to create mind sync archive")

    created = data[0]
    background_job_id = create_background_job(
        client=client,
        device_uuid=device_uuid,
        job_type=_BACKGROUND_JOB_MIND_SYNC,
        resource_id=str(created["id"]),
        metadata={
            "theme": theme,
            "source_doc_ids": source_doc_ids,
            "trigger_source": trigger_source,
            "hosts": hosts,
            "tts_voice": tts_voice,
            "speech_rate": speech_rate,
        },
    )
    schedule_background_task(background_tasks,
        _generate_audio_and_update_archive,
        str(created["id"]),
        device_uuid,
        script_text,
        tts_voice,
        speech_rate,
        background_job_id,
        *([hosts] if hosts else []),
    )
    return _to_trigger_response(created)


@router.post("/trigger", response_model=MindSyncTriggerResponse, status_code=201, dependencies=[Depends(enforce_paid_rate_limit)])
@_offload_sync_route
def trigger_mind_sync(
    payload: MindSyncTriggerRequest,
    background_tasks: BackgroundTasks,
    device_uuid: str = Depends(get_device_uuid),
) -> MindSyncTriggerResponse:
    """Manual trigger endpoint for latest mind sync archive generation."""
    with _get_mind_sync_lock(device_uuid):
        return _trigger_mind_sync_sync(payload, background_tasks, device_uuid)


def _trigger_mind_sync_sync(
    payload: MindSyncTriggerRequest, background_tasks: BackgroundTasks, device_uuid: str,
) -> MindSyncTriggerResponse:
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        _reap_stale_pending(client, device_uuid, background_tasks=background_tasks)
        # 去重：已有在途 pending 时直接返回它，不再重复生成（防刷接口堆积 pending）。
        existing_pending = _fetch_pending_mind_sync_archive(client, device_uuid)
        if existing_pending:
            return _to_trigger_response(existing_pending)
        if payload.source_doc_ids is None:
            docs = _fetch_recent_mind_sync_documents(client, device_uuid, 5)
        else:
            source_ids = [str(value) for value in payload.source_doc_ids]
            docs = (client.table("documents").select("id,title,raw_content,created_at")
                    .in_("id", source_ids).execute().data or []) if source_ids else []
            by_id = {str(row["id"]): row for row in docs}
            if any(doc_id not in by_id for doc_id in source_ids):
                raise HTTPException(status_code=404, detail="本期来源文档未同步到当前设备的业务账户")
            docs = [by_id[doc_id] for doc_id in source_ids]
        return _create_mind_sync_archive(
            client=client,
            device_uuid=device_uuid,
            background_tasks=background_tasks,
            docs=docs,
            force_regenerate=payload.force_regenerate,
            tts_voice=payload.tts_voice,
            speech_rate=payload.speech_rate,
            trigger_source="manual",
            hosts=[payload.host_a or settings.qwen_tts_voice_a, payload.host_b or settings.qwen_tts_voice_b] if payload.host_a or payload.host_b else None,
            mode=payload.mode,
            focus_topic=payload.focus_topic,
            target_length=payload.target_length,
            density=payload.density,
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Mind sync trigger failed") from exc


@router.post(
    "/auto-trigger-if-needed",
    response_model=MindSyncAutoTriggerResponse,
    dependencies=[Depends(enforce_paid_rate_limit)],
)
@_offload_sync_route
def auto_trigger_mind_sync_if_needed(
    payload: MindSyncAutoTriggerRequest,
    background_tasks: BackgroundTasks,
    device_uuid: str = Depends(get_device_uuid),
) -> MindSyncAutoTriggerResponse:
    """Lightweight entry-time auto trigger for periodic mind sync archives."""
    if not payload.enabled:
        return MindSyncAutoTriggerResponse(
            status="skipped",
            reason="disabled",
            period_days=payload.period_days,
            min_new_docs=payload.min_new_docs,
        )

    with _get_mind_sync_lock(device_uuid):
        return _auto_trigger_mind_sync_if_needed_sync(payload, background_tasks, device_uuid)


def _auto_trigger_mind_sync_if_needed_sync(
    payload: MindSyncAutoTriggerRequest, background_tasks: BackgroundTasks, device_uuid: str,
) -> MindSyncAutoTriggerResponse:
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        _reap_stale_pending(client, device_uuid, background_tasks=background_tasks)
        pending = _fetch_pending_mind_sync_archive(client, device_uuid)
        if pending:
            pending_at = _parse_archive_datetime(pending.get("created_at"))
            next_at = pending_at + timedelta(days=payload.period_days) if pending_at else None
            return MindSyncAutoTriggerResponse(
                status="skipped",
                reason="pending_exists",
                archive=None,
                latest_archive_at=pending_at,
                next_eligible_at=next_at,
                new_doc_count=0,
                period_days=payload.period_days,
                min_new_docs=payload.min_new_docs,
            )

        latest_archive = _fetch_latest_mind_sync_archive(client, device_uuid, ready_only=True)
        latest_archive_at = _parse_archive_datetime(latest_archive.get("created_at")) if latest_archive else None
        next_eligible_at = (
            latest_archive_at + timedelta(days=payload.period_days)
            if latest_archive_at
            else None
        )
        docs = _fetch_recent_mind_sync_documents(client, device_uuid, payload.max_source_docs)
        if not docs:
            return MindSyncAutoTriggerResponse(
                status="skipped",
                reason="no_documents",
                archive=None,
                latest_archive_at=latest_archive_at,
                next_eligible_at=next_eligible_at,
                new_doc_count=0,
                period_days=payload.period_days,
                min_new_docs=payload.min_new_docs,
            )

        now = datetime.now(timezone.utc)
        if latest_archive_at and next_eligible_at and now < next_eligible_at:
            return MindSyncAutoTriggerResponse(
                status="skipped",
                reason="not_due",
                archive=None,
                latest_archive_at=latest_archive_at,
                next_eligible_at=next_eligible_at,
                new_doc_count=_count_mind_sync_new_documents(client, device_uuid, latest_archive_at),
                period_days=payload.period_days,
                min_new_docs=payload.min_new_docs,
            )

        new_doc_count = _count_mind_sync_new_documents(client, device_uuid, latest_archive_at)
        if new_doc_count < payload.min_new_docs:
            return MindSyncAutoTriggerResponse(
                status="skipped",
                reason="not_enough_new_docs",
                archive=None,
                latest_archive_at=latest_archive_at,
                next_eligible_at=next_eligible_at,
                new_doc_count=new_doc_count,
                period_days=payload.period_days,
                min_new_docs=payload.min_new_docs,
            )

        if payload.dry_run:
            return MindSyncAutoTriggerResponse(
                status="skipped",
                reason="dry_run",
                archive=None,
                latest_archive_at=latest_archive_at,
                next_eligible_at=next_eligible_at,
                new_doc_count=new_doc_count,
                period_days=payload.period_days,
                min_new_docs=payload.min_new_docs,
            )

        archive = _create_mind_sync_archive(
            client=client,
            background_tasks=background_tasks,
            device_uuid=device_uuid,
            docs=docs,
            force_regenerate=False,
            tts_voice=None,
            speech_rate="normal",
            trigger_source="auto",
            hosts=[payload.host_a or settings.qwen_tts_voice_a, payload.host_b or settings.qwen_tts_voice_b] if payload.host_a or payload.host_b else None,
        )
        return MindSyncAutoTriggerResponse(
            status="triggered",
            reason="triggered",
            archive=archive,
            latest_archive_at=latest_archive_at,
            next_eligible_at=next_eligible_at,
            new_doc_count=new_doc_count,
            period_days=payload.period_days,
            min_new_docs=payload.min_new_docs,
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Mind sync auto trigger failed") from exc


@router.get("/latest", response_model=MindSyncLatestResponse | None)
@_offload_sync_route
def get_latest_mind_sync(
    background_tasks: BackgroundTasks,
    device_uuid: str = Depends(get_device_uuid),
) -> MindSyncLatestResponse | None:
    """Return latest mind sync archive for current anonymous device, or null if none exists."""
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        _reap_stale_pending(client, device_uuid, background_tasks=background_tasks)
        result = (
            client.table("mind_sync_archives")
            .select("id, device_uuid, theme, status, audio_url, script_text, error_code, error_message, source_doc_ids, transcript, progress_sec, duration_sec, created_at")
            .eq("device_uuid", device_uuid)
            .order("created_at", desc=True)
            .limit(1)
            .execute()
        )
        data = result.data or []
        if not data:
            return None
        return _to_latest_response(data[0])
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Get latest mind sync failed") from exc


@router.get("/archives", response_model=list[MindSyncLatestResponse])
@_offload_sync_route
def list_mind_sync_archives(
    background_tasks: BackgroundTasks,
    device_uuid: str = Depends(get_device_uuid),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> list[MindSyncLatestResponse]:
    """Return latest archives list for current anonymous device."""
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        _reap_stale_pending(client, device_uuid, background_tasks=background_tasks)
        result = (
            client.table("mind_sync_archives")
            .select("id, device_uuid, theme, status, audio_url, script_text, error_code, error_message, source_doc_ids, transcript, progress_sec, duration_sec, created_at")
            .eq("device_uuid", device_uuid)
            .order("created_at", desc=True)
            .range(offset, offset + limit - 1)
            .execute()
        )
        data = result.data or []
        return [_to_latest_response(item) for item in data]
    except Exception as exc:
        raise internal_error(exc, label="List mind sync archives failed") from exc


@router.delete("/{archive_id}", response_model=MindSyncDeleteResponse)
@_offload_sync_route
def delete_mind_sync_archive(
    archive_id: UUID,
    device_uuid: str = Depends(get_device_uuid),
) -> MindSyncDeleteResponse:
    """Delete one mind-sync archive and its cloud audio for this device."""
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        result = (
            client.table("mind_sync_archives")
            .select("id, device_uuid, audio_url, status")
            .eq("id", str(archive_id))
            .eq("device_uuid", device_uuid)
            .limit(1)
            .execute()
        )
        data = result.data or []
        if not data:
            raise HTTPException(status_code=404, detail="Mind sync archive not found")

        archive = data[0]
        if archive.get("status") == "pending":
            raise HTTPException(status_code=409, detail="Archive generation is still in progress")

        deleted_audio = _delete_mind_sync_audio_object(
            client=client,
            device_uuid=device_uuid,
            archive_id=str(archive_id),
            audio_url=str(archive.get("audio_url") or ""),
        )
        _delete_background_jobs_for_archive(
            client=client,
            device_uuid=device_uuid,
            archive_id=str(archive_id),
        )
        (
            client.table("mind_sync_archives")
            .delete()
            .eq("id", str(archive_id))
            .eq("device_uuid", device_uuid)
            .execute()
        )
        return MindSyncDeleteResponse(
            archive_id=archive_id,
            deleted=True,
            deleted_audio=deleted_audio,
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Delete mind sync archive failed") from exc


@router.post("/{archive_id}/retry", response_model=MindSyncTriggerResponse, dependencies=[Depends(enforce_paid_rate_limit)])
@_offload_sync_route
def retry_mind_sync_archive(
    archive_id: UUID,
    background_tasks: BackgroundTasks,
    payload: MindSyncTriggerRequest | None = None,
    device_uuid: str = Depends(get_device_uuid),
) -> MindSyncTriggerResponse:
    """Retry failed mind sync archive generation for current device."""
    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        query_result = (
            client.table("mind_sync_archives")
            .select("id, device_uuid, theme, script_text, status, audio_url, error_code, error_message, source_doc_ids, created_at")
            .eq("id", str(archive_id))
            .eq("device_uuid", device_uuid)
            .limit(1)
            .execute()
        )
        existing = (query_result.data or [])
        if not existing:
            raise HTTPException(status_code=404, detail="Mind sync archive not found")

        archive = existing[0]
        if archive.get("status") != "failed":
            raise HTTPException(status_code=400, detail="Only failed archive can be retried")

        update_result = (
            client.table("mind_sync_archives")
            .update(
                {
                    "status": "pending",
                    "audio_url": "",
                    "error_code": None,
                    "error_message": None,
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                }
            )
            .eq("id", str(archive_id))
            .eq("device_uuid", device_uuid)
            .eq("status", "failed")
            .execute()
        )
        updated = (update_result.data or [])
        if not updated:
            # CAS：状态已不是 failed（多为另一并发 retry 抢先翻成 pending）→ 不重复派发。
            raise HTTPException(status_code=409, detail="Archive not in retryable state")

        hosts = ([payload.host_a or settings.qwen_tts_voice_a, payload.host_b or settings.qwen_tts_voice_b] if payload.host_a or payload.host_b else None) if payload else None
        background_job_id = create_background_job(
            client=client,
            device_uuid=device_uuid,
            job_type=_BACKGROUND_JOB_MIND_SYNC,
            resource_id=str(archive_id),
            metadata={
                "theme": archive.get("theme"),
                "source_doc_ids": archive.get("source_doc_ids") or [],
                "retry": True,
                "hosts": hosts,
                "tts_voice": payload.tts_voice if payload else None,
                "speech_rate": payload.speech_rate if payload else None,
            },
        )
        schedule_background_task(background_tasks,
            _generate_audio_and_update_archive,
            str(archive_id),
            device_uuid,
            archive.get("script_text", ""),
            payload.tts_voice if payload else None,
            payload.speech_rate if payload else None,
            background_job_id,
            *([hosts] if hosts else []),
        )
        return _to_trigger_response(updated[0])
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Retry mind sync failed") from exc


@router.put("/{archive_id}/progress", response_model=MindSyncProgressUpdateResponse)
@_offload_sync_route
def update_mind_sync_progress(
    archive_id: UUID,
    payload: MindSyncProgressUpdateRequest,
    device_uuid: str = Depends(get_device_uuid),
) -> MindSyncProgressUpdateResponse:
    """Update playback progress for a specific archive of current device."""
    if payload.progress_sec < 0:
        raise HTTPException(status_code=400, detail="progress_sec must be >= 0")
    if payload.duration_sec < 0:
        raise HTTPException(status_code=400, detail="duration_sec must be >= 0")

    try:
        client = scoped_client(get_supabase_client(), device_uuid)
        result = (
            client.table("mind_sync_archives")
            .update(
                {
                    "progress_sec": payload.progress_sec,
                    "duration_sec": payload.duration_sec,
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                }
            )
            .eq("id", str(archive_id))
            .eq("device_uuid", device_uuid)
            .execute()
        )

        data = result.data or []
        if not data:
            raise HTTPException(status_code=404, detail="Mind sync archive not found")

        item = data[0]
        return MindSyncProgressUpdateResponse(
            archive_id=item["id"],
            device_uuid=item["device_uuid"],
            progress_sec=item.get("progress_sec", 0),
            duration_sec=item.get("duration_sec", 0),
            updated_at=item["updated_at"],
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise internal_error(exc, label="Update mind sync progress failed") from exc
