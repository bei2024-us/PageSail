"""Pure Mind Sync script generation, error classification, and response formatting."""

from __future__ import annotations

from collections import Counter
from datetime import datetime, timezone
import re

from app.schemas.mind_sync import (
    MindSyncLatestResponse,
    MindSyncTriggerResponse,
)
from app.services.prompt_safety import looks_like_prompt_injection, sanitize_untrusted_audio_text
from app.utils.oss_client import playback_url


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
