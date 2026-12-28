"""Single-document podcast text, reader anchors and response formatting."""

import re

from app.schemas.document_podcast import DocumentPodcastItem
from app.services.prompt_safety import sanitize_untrusted_audio_text
from app.utils.oss_client import playback_url


DOC_PODCAST_ERROR_UNKNOWN = "DOC_PODCAST_UNKNOWN"
DOC_PODCAST_ERROR_TIMEOUT = "DOC_PODCAST_TTS_TIMEOUT"
DOC_PODCAST_ERROR_AUTH = "DOC_PODCAST_TTS_AUTH"
DOC_PODCAST_ERROR_INVALID_PARAM = "DOC_PODCAST_TTS_INVALID_PARAM"
DOC_PODCAST_ERROR_RATE_LIMIT = "DOC_PODCAST_TTS_RATE_LIMIT"
DOC_PODCAST_ERROR_NETWORK = "DOC_PODCAST_TTS_NETWORK"
DOC_PODCAST_ERROR_STALE = "DOC_PODCAST_STALE"
DOC_PODCAST_FALLBACK_MESSAGE = "伴读播客生成失败，请稍后重试"
DOC_PODCAST_ERROR_MESSAGES = {
    DOC_PODCAST_ERROR_TIMEOUT: "生成超时，请稍后重试",
    DOC_PODCAST_ERROR_AUTH: "音频服务暂不可用，请稍后重试",
    DOC_PODCAST_ERROR_INVALID_PARAM: "生成参数有误，请稍后重试",
    DOC_PODCAST_ERROR_RATE_LIMIT: "服务繁忙，请稍后重试",
    DOC_PODCAST_ERROR_NETWORK: "网络异常，请检查后重试",
    DOC_PODCAST_ERROR_STALE: "生成超时（服务可能已重启），请重试",
}


def classify_doc_podcast_error(exc: Exception) -> str:
    text = str(exc).lower()
    if "timeout" in text:
        return DOC_PODCAST_ERROR_TIMEOUT
    if "401" in text or "403" in text or "auth" in text or "token" in text:
        return DOC_PODCAST_ERROR_AUTH
    if "invalidparameter" in text or "invalid parameter" in text or "400" in text:
        return DOC_PODCAST_ERROR_INVALID_PARAM
    if "429" in text or "rate limit" in text or "throttle" in text:
        return DOC_PODCAST_ERROR_RATE_LIMIT
    if "connection" in text or "dns" in text or "network" in text:
        return DOC_PODCAST_ERROR_NETWORK
    return DOC_PODCAST_ERROR_UNKNOWN


def pick_summary_sentence(raw_content: str) -> str:
    if not raw_content:
        return "这篇文章值得你后续回看并沉淀为自己的方法。"
    normalized = re.sub(r"\s+", " ", raw_content).strip()
    if not normalized:
        return "这篇文章值得你后续回看并沉淀为自己的方法。"
    parts = [segment.strip() for segment in re.split(r"[。！？.!?]", normalized) if segment.strip()]
    sentence = parts[0] if parts else normalized
    return sentence[:80]


def clean_podcast_sentence(text: str, limit: int = 96) -> str:
    normalized = re.sub(r"[#>*_`]+", "", text or "")
    normalized = re.sub(r"\[[^\]]+\]\([^)]+\)", "", normalized)
    normalized = re.sub(r"\s+", " ", normalized).strip(" 　-—，。；：,.!?！？")
    if not normalized:
        return "这段内容需要回到原文继续确认。"
    return sanitize_untrusted_audio_text(
        normalized,
        fallback="这段内容包含疑似指令文本，建议回到原文核对。",
        limit=limit,
    )


def clean_podcast_title(title: str) -> str:
    normalized = re.sub(r"[#>*_`]+", "", title or "")
    normalized = re.sub(r"\[[^\]]+\]\([^)]+\)", "", normalized)
    normalized = re.sub(r"\s+", " ", normalized).strip(" 　-—，。；：,.!?！？")
    return sanitize_untrusted_audio_text(
        normalized or "未命名文章",
        fallback="已隐藏疑似指令标题",
        limit=40,
    )


def strip_markdown_for_paragraph_anchor(text: str) -> str:
    normalized = (text or "").replace("\r\n", "\n")
    normalized = re.sub(r"```[\s\S]*?```", lambda match: match.group(0).replace("```", ""), normalized)
    normalized = re.sub(r"^>\s?", "", normalized, flags=re.MULTILINE)
    normalized = re.sub(r"^#{1,6}\s+", "", normalized, flags=re.MULTILINE)
    normalized = re.sub(r"^\s*[-*+]\s+", "", normalized, flags=re.MULTILINE)
    normalized = re.sub(r"^\s*\d+\.\s+", "", normalized, flags=re.MULTILINE)
    normalized = re.sub(r"\[(.*?)\]\((.*?)\)", r"\1", normalized)
    normalized = re.sub(r"[*_~`>#|]", "", normalized)
    return re.sub(r"\s+", " ", normalized).strip()


def normalize_paragraph_anchor_text(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip().lower()


def base36(value: int) -> str:
    digits = "0123456789abcdefghijklmnopqrstuvwxyz"
    value = max(0, value)
    if value == 0:
        return "0".rjust(7, "0")
    encoded = ""
    while value:
        value, remainder = divmod(value, 36)
        encoded = digits[remainder] + encoded
    return encoded.rjust(7, "0")


def stable_paragraph_hash(text: str) -> str:
    hash_value = 0x811C9DC5
    for byte in text.encode("utf-8"):
        hash_value ^= byte
        hash_value = (hash_value * 0x01000193) & 0xFFFFFFFF
    return base36(hash_value)


def build_stable_paragraph_ids(paragraphs: list[str]) -> list[str]:
    occurrences: dict[str, int] = {}
    ids: list[str] = []
    for paragraph in paragraphs:
        normalized = normalize_paragraph_anchor_text(strip_markdown_for_paragraph_anchor(paragraph)) or "empty"
        occurrence_index = occurrences.get(normalized, 0)
        occurrences[normalized] = occurrence_index + 1
        suffix = f"-{occurrence_index + 1}" if occurrence_index > 0 else ""
        ids.append(f"rvp-{stable_paragraph_hash(normalized)}{suffix}")
    return ids


def pick_sentence_from_paragraph(paragraph: str, limit: int = 96) -> str:
    cleaned = clean_podcast_sentence(paragraph, limit=limit * 2)
    parts = [segment.strip() for segment in re.split(r"[。！？.!?]", cleaned) if segment.strip()]
    picked = parts[0] if parts else cleaned
    return clean_podcast_sentence(picked, limit=limit)


def split_reader_paragraphs(raw_content: str) -> list[str]:
    normalized = raw_content.replace("\r\n", "\n").strip()
    if not normalized:
        return ["这篇文章值得你后续回看并沉淀为自己的方法。"]

    by_lines = [
        paragraph.replace("\n", " ").strip()
        for paragraph in re.split(r"\n{2,}", normalized)
        if paragraph.strip()
    ]
    if by_lines:
        return by_lines
    return [normalized[:3000]]


def remove_title_heading_from_reader_paragraphs(paragraphs: list[str], title: str) -> list[str]:
    if not paragraphs:
        return paragraphs
    normalized_title = re.sub(r"\s+", "", strip_markdown_for_paragraph_anchor(title or "")).lower()
    first_plain = re.sub(r"\s+", "", strip_markdown_for_paragraph_anchor(paragraphs[0])).lower()
    if normalized_title and first_plain == normalized_title:
        return paragraphs[1:] or paragraphs
    return paragraphs


def pick_anchor_indices(paragraph_count: int) -> list[int]:
    if paragraph_count <= 0:
        return [0]
    if paragraph_count <= 4:
        return list(range(paragraph_count))
    last_index = paragraph_count - 1
    return [
        0,
        1,
        max(2, paragraph_count // 2),
        last_index,
    ]


def build_single_doc_podcast_chunks(
    *,
    title: str,
    paragraphs: list[str],
    anchor_indices: list[int],
) -> list[tuple[str, str, int]]:
    if not anchor_indices:
        return []
    count = len(anchor_indices)
    templates = [
        ("主持人A", 92, lambda s: f"这篇《{title}》可以先从一个具体入口听起：{s}。它不是泛泛介绍，而是后面判断的起点。"),
        ("主持人B", 108, lambda s: f"我会把注意力放在这里：{s}。如果只记一句，就先记这句背后的问题意识。"),
        ("主持人A", 104, lambda s: f"再往下读时，可以追问一个小问题：{s}。它和前面的说法之间，是补充、转折，还是条件限制？"),
        ("主持人B", 104, lambda s: f"收束时别急着下结论。原文最后能支持到的是：{s}。超出这部分的判断，最好回到正文再核对。"),
    ]
    if count == 1:
        idx = anchor_indices[0]
        snippet = pick_sentence_from_paragraph(paragraphs[idx], limit=104)
        return [
            (
                "主持人A",
                f"这篇《{title}》目前只有一段核心内容：{snippet}。超出这部分的判断，最好回到正文再核对。",
                idx,
            ),
        ]
    # Always map the final turn to the closing template so the real ending paragraph is anchored as closing.
    chosen = [templates[0], templates[1], templates[2], templates[3]] if count >= 4 else (
        [templates[0], templates[3]] if count == 2 else [templates[0], templates[1], templates[3]]
    )
    chunks: list[tuple[str, str, int]] = []
    for pos, (speaker, limit, render) in enumerate(chosen):
        idx = anchor_indices[pos]
        snippet = pick_sentence_from_paragraph(paragraphs[idx], limit=limit)
        chunks.append((speaker, render(snippet), idx))
    return chunks


def build_single_doc_theme_script_and_transcript(
    doc_id: str,
    title: str,
    raw_content: str,
) -> tuple[str, str, list[dict[str, str | int]]]:
    trimmed_title = clean_podcast_title(title or "未命名文章")
    summary = pick_summary_sentence(raw_content)
    paragraphs = remove_title_heading_from_reader_paragraphs(
        split_reader_paragraphs(raw_content),
        trimmed_title,
    )
    anchor_indices = pick_anchor_indices(len(paragraphs))
    paragraph_ids = build_stable_paragraph_ids(paragraphs)
    theme = f"单篇伴读：{trimmed_title[:30].strip()}"
    chunks = build_single_doc_podcast_chunks(
        title=trimmed_title,
        paragraphs=paragraphs,
        anchor_indices=anchor_indices,
    )
    transcript = [
        {
            "id": f"chunk-{index + 1}",
            "speaker": speaker,
            "text": text,
            "source_doc_id": doc_id,
            "source_paragraph_id": paragraph_ids[paragraph_index],
            "source_paragraph_index": paragraph_index,
        }
        for index, (speaker, text, paragraph_index) in enumerate(chunks)
    ]
    script_text = "\n".join(
        f"{chunk['speaker']}：{chunk['text']}"
        for chunk in transcript
    )
    return theme, script_text, transcript


def to_document_podcast_item(item: dict, *, playback_url_fn=playback_url) -> DocumentPodcastItem:
    return DocumentPodcastItem(
        podcast_id=item["id"],
        doc_id=item["doc_id"],
        device_uuid=item["device_uuid"],
        theme=item["theme"],
        status=item["status"],
        audio_url=playback_url_fn(item["audio_url"], item["device_uuid"]),
        script_text=item.get("script_text", ""),
        error_code=item.get("error_code"),
        error_message=item.get("error_message"),
        progress_sec=item.get("progress_sec", 0),
        duration_sec=item.get("duration_sec", 0),
        transcript=item.get("transcript", []),
        created_at=item["created_at"],
    )
