"""Reading-focus cleaner for imported web Markdown."""

from __future__ import annotations

from dataclasses import dataclass, field
import logging
import re
from urllib.parse import urlparse

logger = logging.getLogger(__name__)


COMMENT_HEADING_PATTERNS: tuple[str, ...] = (
    r"^(网友)?评论区?$",
    r"^热门评论$",
    r"^全部评论$",
    r"^最新评论$",
    r"^精选评论$",
    r"^用户评论$",
    r"^评论\s*\d*$",
    r"^comments?$",
    r"^最新回复$",
    r"^我要评论$",
)

PROMOTION_PATTERNS: tuple[str, ...] = (
    r"二维码",
    r"qr\s*code",
    r"qrcode",
    r"扫码",
    r"扫描.*码",
    r"长按识别",
    r"关注公众号",
    r"公众号",
    r"视频号",
    r"抖音",
    r"快手",
    r"小红书",
    r"b站",
    r"小宇宙",
    r"微信公众号",
    r"wechat",
    r"weixin",
    r"mp\.weixin",
    r"加微信",
    r"微信群",
    r"加入.*群",
    r"下载\s*(app|客户端)",
    r"打开\s*(app|客户端)",
    r"移动客户端",
    r"新浪新闻客户端",
    r"下载豆瓣客户端",
    r"豆瓣客户端",
    r"下载客户端",
    r"打开客户端",
    r"关注我们",
    r"关注作者",
    r"关注博主",
    r"点击任意位置关闭",
    r"阅读全文请",
    r"回复.*获取",
    r"分享到朋友圈",
)

INTERACTION_PATTERNS: tuple[str, ...] = (
    r"点赞",
    r"收藏",
    r"转发",
    r"分享",
    r"举报",
    r"写评论",
    r"发表评论",
    r"查看全部评论",
)

LOGIN_PATTERNS: tuple[str, ...] = (
    r"换个账号登录",
    r"下次自动登录",
    r"忘记密码",
    r"立即注册",
    r"使用qq登录",
    r"扫描成功",
    r"确认即可登录",
    r"看不清.*换一换",
    r"登录后.*查看",
    r"扫码登录",
)

ARTICLE_END_PATTERNS: tuple[str, ...] = (
    r"责任编辑[:：]",
)

# StackOverflow 等问答站的界面噪声块（投票/分享/签名/排序控件）。
QA_SHELL_PATTERNS: tuple[str, ...] = (
    r"^ask question$",
    r"asked\s+\d+\s+(?:years?|months?|days?)\s+ago",
    r"modified\s+\d+\s+(?:years?|months?|days?)\s+ago",
    r"viewed\s+[\d.,]+\s*[km]?\s+times",
    r"share\s+improve this (?:answer|question)",
    r"^add a comment",
    r"^sorted by[:：]",
    r"highest score \(default\)",
    r"^highly active question",
    r"reputation to answer this question",
    r"^\d+\s+answers?$",
    r"earn\s+\d+\s+reputation",
)

# 命中后整段截尾：问答页正文之后的「Your Answer / 相关问题」等推荐区。
QA_TAIL_PATTERNS: tuple[str, ...] = (
    r"^your answer$",
    r"^post your answer",
    r"^not the answer you'?re looking for",
    r"^browse other questions tagged",
    r"^related questions?$",
    r"^linked$",
    r"^hot network questions$",
)

# 维基百科 / 百度百科等百科站点的站点壳与页脚噪声。
ENCYCLOPEDIA_SHELL_PATTERNS: tuple[str, ...] = (
    r"^跳转到内容$",
    r"^维基百科，自由的百科全书$",
    r"^导航菜单",
    r"^查\s*·?\s*论\s*·?\s*编$",
    r"本页面最后(?:修订|编辑)于",
    r"^取自[“\"]",
    r"^(?:隐藏)?分类[:：]",
    r"^百度首页$",
    r"^进入词条$",
    r"^全站搜索$",
    r"^秒懂百科",
    r"^播报\s*编辑",
    r"^词条图册",
    r"^词条统计",
    r"浏览次数[:：]",
    r"编辑次数[:：]",
    r"使用百度前必读",
    r"百科协议",
    r"京icp证",
    r"©\s*\d{4}\s*baidu",
    r"^权威合作",
)

WIKI_EDIT_LINK_RE = re.compile(r"\s*\[\s*(?:编辑|edit)\s*\](?:\([^)]*\))?", re.IGNORECASE)
CODE_FENCE_RE = re.compile(r"^\s*(?:```|~~~)", re.MULTILINE)

IMAGE_MARKDOWN_RE = re.compile(r"!\[([^\]]*)\]\(([^)]+)\)")
MARKDOWN_LINK_RE = re.compile(r"\[[^\]]+\]\([^)]+\)")
HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*$")
EMOJI_NOISE_RE = re.compile(r"^[\s!！?？。.,，、~～…·:：;；()\[\]{}<>《》\"'“”‘’\-_—=+*/\\|×😀-🙏🌀-🗿🚀-🛿☀-⛿✀-➿]+$")
JINA_METADATA_PREFIXES = ("title:", "url source:", "published time:", "markdown content:")
GENERIC_NAV_VISIBLE_TEXTS = {
    "新闻",
    "图片",
    "视频",
    "更多",
    "正文",
    "新闻中心",
    "国内新闻 正文",
    "×",
    "首页",
    "目录",
    "写文章",
    "我的消息",
    "消息",
    "动态",
    "收藏",
    "关注",
    "登录",
    "注册",
    "返回主页",
    "ta的精选",
}

TITLE_NOISE_PATTERN = re.compile(
    r"^(?:跳至主要内容|跳转到主要内容|skip\s+to\s+main\s+content|关闭|close|logo|image\s*\d*|图片\s*\d*)$",
    re.IGNORECASE,
)
TITLE_IMAGE_RE = re.compile(r"!\[[^\]]*\]\([^)]*\)")
TITLE_EMPTY_LINK_RE = re.compile(r"\[\s*\]\([^)]*\)")
TITLE_LINK_RE = re.compile(r"\[([^\]]+)\]\((?:javascript:void\(0\)|[^)]*)\)", re.IGNORECASE)


@dataclass(frozen=True)
class WebContentCleanResult:
    clean_markdown: str
    original_blocks_count: int
    kept_blocks_count: int
    removed_blocks_count: int
    removed_reason_counts: dict[str, int] = field(default_factory=dict)

    @property
    def has_removed_content(self) -> bool:
        return self.removed_blocks_count > 0


def build_readable_web_title_fallback(source_url: str) -> str:
    parsed = urlparse(source_url)
    host = (parsed.hostname or "网页").removeprefix("www.")
    if host == "sqlite.org" or host.endswith(".sqlite.org"):
        host_label = "SQLite"
    elif host == "developer.android.com":
        host_label = "Android Developers"
    else:
        host_label = host.split(".")[0].replace("-", " ").strip().title() or host
    path_segments = [
        re.sub(r"\.(?:html?|shtml)$", "", re.sub(r"[-_]+", " ", segment), flags=re.IGNORECASE).strip()
        for segment in parsed.path.split("/")
        if segment.strip() and segment.lower() not in {"index.html", "index.htm"}
    ]
    path_summary = next((segment for segment in path_segments if segment), "")
    return f"{host_label} · {path_summary}"[:120] if path_summary else host[:120] or "网页"


_BARE_ARXIV_ID_RE = re.compile(r"^\d{4}\.\d{4,5}(?:v\d+)?$", re.IGNORECASE)
_BARE_DATE_TITLE_RE = re.compile(
    r"^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{1,2},?\s+\d{4}$",
    re.IGNORECASE,
)
_RAW_LATEX_TITLE_RE = re.compile(r"^\\[a-zA-Z]+")


def is_low_signal_web_title(title: str | None) -> bool:
    cleaned = re.sub(r"\s+", " ", str(title or "")).strip()
    if not cleaned:
        return True
    if _BARE_ARXIV_ID_RE.fullmatch(cleaned):
        return True
    if _BARE_DATE_TITLE_RE.fullmatch(cleaned):
        return True
    if _RAW_LATEX_TITLE_RE.match(cleaned):
        return True
    if re.search(r"https?://", cleaned, re.IGNORECASE):
        return True
    if re.match(r"^[:—–\-,;.]", cleaned):
        return True
    return False


def extract_jina_title(markdown_text: str) -> str | None:
    """Capture Title: from leading Jina Reader metadata before block cleaning removes it."""
    for raw_line in (markdown_text or "").replace("\r\n", "\n").replace("\r", "\n").splitlines()[:20]:
        line = raw_line.strip()
        if not line:
            continue
        lower = line.lower()
        if lower.startswith("title:"):
            candidate = line.split(":", 1)[1].strip()
            candidate = re.sub(r"\s*[|｜]\s*arXiv\s*$", "", candidate, flags=re.IGNORECASE).strip()
            candidate = re.sub(r"^\[\d{4}\.\d{4,5}(?:v\d+)?\]\s*", "", candidate).strip()
            return candidate if candidate and not is_low_signal_web_title(candidate) else None
        if not lower.startswith(JINA_METADATA_PREFIXES):
            break
    return None


def normalize_web_document_title(extracted_title: str, source_url: str) -> str:
    """Remove Markdown/navigation noise and return a compact human-readable web title."""
    title = TITLE_IMAGE_RE.sub("", extracted_title or "")
    title = re.sub(r"\[\s*\]\(\s*javascript:void\(0\)\s*\)", "", title, flags=re.IGNORECASE)
    title = TITLE_EMPTY_LINK_RE.sub("", title)
    title = TITLE_LINK_RE.sub(r"\1", title)
    title = re.sub(r"^#{1,6}\s*", "", title)
    title = re.sub(r"[*_`<>]+", " ", title)
    title = re.sub(
        r"(?:跳至主要内容|跳转到主要内容|skip\s+to\s+main\s+content)",
        " ",
        title,
        flags=re.IGNORECASE,
    )
    title = re.sub(r"\s+", " ", title).strip(" \t\r\n-|·")
    noise_tokens = [
        token.strip()
        for token in re.split(r"(?:[|｜·]+|\s+[—–-]+\s+)", title)
        if token.strip() and not TITLE_NOISE_PATTERN.fullmatch(token.strip())
    ]
    cleaned = " · ".join(noise_tokens).strip()
    if (
        not cleaned
        or TITLE_NOISE_PATTERN.fullmatch(cleaned)
        or "javascript:void(0)" in cleaned.lower()
        or cleaned.count("http") >= 2
    ):
        return build_readable_web_title_fallback(source_url)
    return cleaned[:120]


def _split_markdown_blocks(markdown_text: str) -> list[str]:
    blocks: list[str] = []
    current: list[str] = []
    in_code_fence = False
    lines = markdown_text.replace("\r\n", "\n").replace("\r", "\n").splitlines()
    # 奇数个栅栏 = 存在未闭合：关闭 fence 感知。否则一条野生的未闭合 ``` 会让其后
    # 整篇正文/评论/导航被并成一个“代码块”而整体保留、跳过所有降噪（全文降噪失效）。
    fence_aware = sum(1 for ln in lines if ln.strip().startswith(("```", "~~~"))) % 2 == 0
    for raw_line in lines:
        line = raw_line.rstrip()
        stripped = line.strip()
        if fence_aware and stripped.startswith(("```", "~~~")):
            in_code_fence = not in_code_fence
            current.append(line)
            continue
        if not stripped:
            # 代码栅栏内的空行不切块，保证含空行的代码块完整保留。
            if in_code_fence:
                current.append(line)
                continue
            if current:
                blocks.append("\n".join(current).strip())
                current = []
            continue
        current.append(line)
    if current:
        blocks.append("\n".join(current).strip())
    return blocks


def _compact_block_text(block: str) -> str:
    text = IMAGE_MARKDOWN_RE.sub(lambda match: f"{match.group(1)} {match.group(2)}", block)
    text = re.sub(r"\[[^\]]+\]\(([^)]+)\)", r"\1", text)
    text = re.sub(r"[#>*_`|\\-]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def _visible_block_text(block: str) -> str:
    text = IMAGE_MARKDOWN_RE.sub(lambda match: match.group(1), block)
    text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    text = re.sub(r"[#>*_`|\\-]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def _heading_text(block: str) -> str | None:
    first_line = block.strip().splitlines()[0] if block.strip() else ""
    match = HEADING_RE.match(first_line)
    if not match:
        return None
    return match.group(2).strip()


def _matches_any(text: str, patterns: tuple[str, ...]) -> bool:
    return any(re.search(pattern, text, re.IGNORECASE) for pattern in patterns)


def _is_jina_metadata_block(block: str) -> bool:
    lines = [line.strip().lower() for line in block.splitlines() if line.strip()]
    return bool(lines) and all(line.startswith(JINA_METADATA_PREFIXES) for line in lines)


def _is_comment_heading(block: str) -> bool:
    heading = _heading_text(block)
    if not heading:
        return False
    normalized = re.sub(r"\s+", "", heading).strip()
    return _matches_any(normalized, COMMENT_HEADING_PATTERNS)


def _is_comment_start_block(block: str) -> bool:
    compact = _compact_block_text(block)
    return bool(
        re.search(r"\d+\s*条评论", compact)
        or re.search(r"网友评论", compact)
        or re.search(r"最热评论", compact)
        or re.search(r"查看全部评论", compact)
    )


def _is_comment_meta_block(block: str) -> bool:
    visible = _visible_block_text(block)
    return len(visible) <= 80 and bool(
        re.search(r"评论\s*[-–—]?\s*\d+", visible)
        and re.search(r"阅读\s*[-–—]?\s*\d+", visible)
    )


def _is_comment_reply_block(block: str) -> bool:
    visible = _visible_block_text(block)
    return len(visible) <= 160 and bool(re.match(r"网友\s*\w*[:：]", visible))


def _is_article_end_block(block: str) -> bool:
    compact = _compact_block_text(block)
    return _matches_any(compact, ARTICLE_END_PATTERNS)


def _contains_code_fence(block: str) -> bool:
    return bool(CODE_FENCE_RE.search(block))


def _is_qa_shell_block(block: str) -> bool:
    visible = _visible_block_text(block)
    return len(visible) <= 200 and _matches_any(visible, QA_SHELL_PATTERNS)


def _is_qa_tail_start_block(block: str) -> bool:
    heading = _heading_text(block)
    candidates = [heading] if heading else []
    visible = _visible_block_text(block)
    if len(visible) <= 200:
        candidates.append(visible)
    return any(
        candidate and _matches_any(candidate.strip(), QA_TAIL_PATTERNS)
        for candidate in candidates
    )


def _is_encyclopedia_shell_block(block: str) -> bool:
    visible = _visible_block_text(block)
    if not visible or len(visible) > 200:
        return False
    heading = _heading_text(block)
    candidates = [visible] + ([heading] if heading else [])
    return any(_matches_any(candidate, ENCYCLOPEDIA_SHELL_PATTERNS) for candidate in candidates)


def _link_text_ratio(block: str) -> float:
    """Approximate how much of the visible text belongs to link anchors."""
    visible = _visible_block_text(block)
    total_chars = len(re.sub(r"\s+", "", visible))
    if total_chars <= 0:
        return 1.0
    link_texts = re.findall(r"\[([^\]]+)\]\([^)]+\)", block)
    link_chars = sum(len(re.sub(r"\s+", "", text)) for text in link_texts)
    return min(1.0, link_chars / total_chars)


def _link_count(block: str) -> int:
    return len(MARKDOWN_LINK_RE.findall(block))


def _is_navigation_block(block: str) -> bool:
    compact = _compact_block_text(block)
    visible = _visible_block_text(block)
    normalized_visible = visible.lower()
    if not compact:
        return False
    if normalized_visible in GENERIC_NAV_VISIBLE_TEXTS:
        return True
    if visible in {"移动客户端", "我的收藏", "注册"}:
        return True
    if re.fullmatch(r"国内新闻>?正文", visible):
        return True
    if len(visible) <= 120 and re.search(r"(csdn首页|搜索 ai 搜索|稀土掘金|豆瓣 6\.0|返回主页)", visible, re.IGNORECASE):
        return True
    link_count = _link_count(block)
    lines = [line.strip() for line in block.splitlines() if line.strip()]
    list_link_lines = [
        line
        for line in lines
        if line.startswith(("*", "-", "+")) and MARKDOWN_LINK_RE.search(line)
    ]
    if link_count >= 4 and len(compact) <= 500 and _link_text_ratio(block) >= 0.7:
        return True
    if lines and len(list_link_lines) / len(lines) >= 0.7 and link_count >= 2:
        return True
    if link_count >= 2 and re.search(r"(分享到|腾讯QQ|QQ空间|微博|微信)", visible, re.IGNORECASE):
        return True
    if len(visible) <= 120 and _matches_any(visible, INTERACTION_PATTERNS) and link_count >= 1:
        return True
    return False


def _is_login_block(block: str) -> bool:
    compact = _compact_block_text(block)
    visible = _visible_block_text(block)
    if not compact:
        return False
    if _matches_any(compact, LOGIN_PATTERNS) or _matches_any(visible, LOGIN_PATTERNS):
        return True
    if len(visible) <= 120 and ("登录" in visible or "注册" in visible):
        return True
    if len(visible) <= 180 and re.search(r"(复制代码|一键运行|解锁海量|深度互动|前沿技术资讯)", visible):
        return True
    if IMAGE_MARKDOWN_RE.search(block) and re.search(r"(sso\.sina|/login/|thumb_default|pre_loading|weibo_how)", block):
        return True
    return len(visible) <= 220 and "登录" in visible and ("注册" in visible or "验证码" in visible)


def _is_qr_or_promo_image(block: str) -> bool:
    matches = IMAGE_MARKDOWN_RE.findall(block)
    if not matches:
        return False
    if all(re.search(r"\.(shtml|html?)($|\?)", src, re.IGNORECASE) for _, src in matches):
        return True
    image_text = " ".join(f"{alt} {urlparse(src).path} {src}" for alt, src in matches)
    if _matches_any(image_text, PROMOTION_PATTERNS):
        return True
    compact = _compact_block_text(block)
    return _matches_any(compact, PROMOTION_PATTERNS)


def _is_source_widget_block(block: str) -> bool:
    visible = _visible_block_text(block)
    return len(visible) <= 220 and bool(
        re.search(
            r"(avatar|thumb_default|官方账号|toutiao\.com|red\.png|csdn首页|返回主页|logo\.gif|用户头像)",
            f"{block} {visible}",
            re.IGNORECASE,
        )
    )


def _is_promotion_block(block: str) -> bool:
    compact = _compact_block_text(block)
    visible = _visible_block_text(block)
    if not compact:
        return False
    if len(visible) <= 160 and _matches_any(visible, PROMOTION_PATTERNS):
        return True
    return len(visible) <= 80 and _matches_any(visible, INTERACTION_PATTERNS)


def _is_emoji_noise_block(block: str) -> bool:
    compact = _compact_block_text(block)
    if not compact or len(compact) > 48:
        return False
    return bool(EMOJI_NOISE_RE.fullmatch(compact))


def _clean_heading_suffix(text: str) -> str:
    text = re.sub(r"_新浪新闻\s*$", "", text)
    text = re.sub(r"[-_|｜]\s*新浪新闻\s*$", "", text)
    return text.strip()


def _clean_kept_block(block: str) -> str:
    lines = [
        line
        for line in block.splitlines()
        if not line.strip().lower().startswith(JINA_METADATA_PREFIXES)
    ]
    if len(lines) == 1:
        match = HEADING_RE.match(lines[0].strip())
        if match:
            return f"{match.group(1)} {_clean_heading_suffix(WIKI_EDIT_LINK_RE.sub('', match.group(2)))}".strip()
    cleaned_lines: list[str] = []
    for line in lines:
        match = HEADING_RE.match(line.strip())
        if match:
            cleaned_lines.append(
                f"{match.group(1)} {_clean_heading_suffix(WIKI_EDIT_LINK_RE.sub('', match.group(2)))}".strip()
            )
        else:
            cleaned_lines.append(line)
    return "\n".join(cleaned_lines).strip()


def _title_identity(block: str) -> str | None:
    compact = _compact_block_text(_clean_kept_block(block))
    compact = re.sub(r"^(新闻中心|国内新闻|新闻|图片|视频)$", "", compact).strip()
    if not compact or len(compact) > 120:
        return None
    if compact.startswith("#"):
        compact = compact.lstrip("#").strip()
    if any(mark in compact for mark in ("？", "?", "！", "!", "：", ":")) or len(compact) >= 8:
        return compact.lower()
    return None


def _normalize_clean_markdown(blocks: list[str]) -> str:
    text = "\n\n".join(block.strip() for block in blocks if block.strip()).strip()
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text


def clean_web_markdown(markdown_text: str) -> WebContentCleanResult:
    """Remove comments, QR codes, app prompts and social noise from imported Markdown."""
    blocks = _split_markdown_blocks(markdown_text)
    kept_blocks: list[str] = []
    reason_counts: dict[str, int] = {}
    skipping_comment_section = False
    reached_article_end = False
    tail_skip_reason = "comment_section"
    seen_title_identities: set[str] = set()
    tail_dropped_count = 0
    tail_trigger_preview = ""

    def remove(reason: str) -> None:
        reason_counts[reason] = reason_counts.get(reason, 0) + 1

    for block in blocks:
        if skipping_comment_section or reached_article_end:
            remove(tail_skip_reason)
            tail_dropped_count += 1
            continue

        if _is_jina_metadata_block(block):
            remove("metadata_wrapper")
            continue

        if _is_comment_heading(block) or _is_comment_start_block(block):
            skipping_comment_section = True
            tail_trigger_preview = tail_trigger_preview or _visible_block_text(block)[:40]
            remove("comment_section")
            continue

        # 含代码栅栏的块视为正文证据（问答页核心回答常带代码），跳过降噪规则。
        if _contains_code_fence(block):
            kept_blocks.append(_clean_kept_block(block) or block.strip())
            continue

        if _is_qa_tail_start_block(block):
            reached_article_end = True
            tail_skip_reason = "qa_shell"
            tail_trigger_preview = tail_trigger_preview or _visible_block_text(block)[:40]
            remove("qa_shell")
            continue

        if _is_qa_shell_block(block):
            remove("qa_shell")
            continue

        if _is_encyclopedia_shell_block(block):
            remove("encyclopedia_shell")
            continue

        if _is_comment_meta_block(block) or _is_comment_reply_block(block):
            remove("comment_section")
            continue

        if _is_navigation_block(block):
            remove("navigation")
            continue

        if _is_login_block(block):
            remove("login_widget")
            continue

        if _is_qr_or_promo_image(block):
            remove("qr_or_promotion_image")
            continue

        if _is_source_widget_block(block):
            remove("source_widget")
            continue

        if _is_promotion_block(block):
            remove("promotion")
            continue

        if _is_emoji_noise_block(block):
            remove("emoji_noise")
            continue

        cleaned_block = _clean_kept_block(block)
        if not cleaned_block:
            remove("metadata_wrapper")
            continue
        title_identity = _title_identity(cleaned_block)
        if title_identity and title_identity in seen_title_identities:
            remove("duplicate_title")
            continue
        if title_identity:
            seen_title_identities.add(title_identity)

        kept_blocks.append(cleaned_block)

        if _is_article_end_block(cleaned_block):
            reached_article_end = True
            tail_trigger_preview = tail_trigger_preview or _visible_block_text(cleaned_block)[:40]

    if tail_dropped_count:
        # 截尾不再静默：记录因尾区截断丢弃的块数与首个触发块，便于复盘“正文被腰斩”。
        logger.info(
            "web cleaner tail-truncated %d block(s) after %r (reason=%s)",
            tail_dropped_count,
            tail_trigger_preview,
            tail_skip_reason,
        )

    clean_markdown = _normalize_clean_markdown(kept_blocks)
    return WebContentCleanResult(
        clean_markdown=clean_markdown,
        original_blocks_count=len(blocks),
        kept_blocks_count=len(kept_blocks),
        removed_blocks_count=sum(reason_counts.values()),
        removed_reason_counts=reason_counts,
    )
