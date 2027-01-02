"""Quality gate helpers for imported web page content."""

from __future__ import annotations

from dataclasses import dataclass, field
import re
from urllib.parse import urlparse


PROTECTED_PAGE_PATTERNS: tuple[tuple[str, str], ...] = (
    ("login_required", r"(登录后查看|请先登录|sign in|log in|login required|需要登录)"),
    ("captcha_required", r"(验证码|人机验证|安全验证|captcha|verify you are human|robot check)"),
    ("access_denied", r"(访问受限|访问被拒绝|暂无权限|权限不足|403 forbidden|access denied)"),
    ("not_found", r"(404 not found|页面不存在|内容不存在|not found|page not found)"),
    ("javascript_shell", r"(请开启javascript|enable javascript|requires javascript|需要启用 javascript)"),
    ("anti_bot", r"(cloudflare|cf-ray|checking your browser|ddos-guard|安全检查中)"),
)

UPSTREAM_ERROR_PATTERNS: tuple[tuple[str, str, str], ...] = (
    ("upstream_rate_limited", r"warning:\s*target url returned error\s*429", "目标站点限流，当前抓取结果不是有效正文。"),
    ("access_denied", r"warning:\s*target url returned error\s*403", "目标站点拒绝访问，当前抓取结果不是有效正文。"),
    ("not_found", r"warning:\s*target url returned error\s*404", "目标网页不存在，当前抓取结果不是有效正文。"),
    ("upstream_server_error", r"warning:\s*target url returned error\s*5\d\d", "目标站点服务异常，当前抓取结果不是有效正文。"),
)

BOILERPLATE_PATTERNS: tuple[str, ...] = (
    r"登录",
    r"注册",
    r"下载\s*app",
    r"打开\s*app",
    r"相关推荐",
    r"为你推荐",
    r"评论",
    r"点赞",
    r"收藏",
    r"分享",
    r"广告",
)

MIN_MEANINGFUL_CHARS = 180
MAX_BOILERPLATE_RATIO = 0.34
MAX_DUPLICATE_LINE_RATIO = 0.55


@dataclass(frozen=True)
class WebContentQualityResult:
    status: str
    reason_code: str | None = None
    reason: str | None = None
    text_length: int = 0
    boilerplate_score: float = 0.0
    duplicate_line_ratio: float = 0.0
    matched_patterns: list[str] = field(default_factory=list)

    @property
    def is_degraded(self) -> bool:
        return self.status == "degraded"


def _strip_markdown_noise(markdown_text: str) -> list[str]:
    lines: list[str] = []
    for raw_line in markdown_text.replace("\r\n", "\n").replace("\r", "\n").splitlines():
        line = raw_line.strip()
        if not line:
            continue
        lowered = line.lower()
        if lowered.startswith(("url source:", "markdown content:", "title:")):
            continue
        if re.fullmatch(r"!\[[^\]]*\]\([^)]+\)", line):
            continue
        lines.append(line)
    return lines


def _compact_text(lines: list[str]) -> str:
    text = "\n".join(lines)
    text = re.sub(r"\[[^\]]+\]\([^)]+\)", "", text)
    text = re.sub(r"[#>*_`|\\-]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def _duplicate_line_ratio(lines: list[str]) -> float:
    normalized_lines = [
        re.sub(r"\s+", " ", line).strip().lower()
        for line in lines
        if len(re.sub(r"\s+", "", line)) >= 4
    ]
    if len(normalized_lines) < 4:
        return 0.0
    unique_count = len(set(normalized_lines))
    return 1.0 - (unique_count / len(normalized_lines))


def _boilerplate_score(text: str) -> tuple[float, list[str]]:
    if not text:
        return 0.0, []
    matches: list[str] = []
    for pattern in BOILERPLATE_PATTERNS:
        if re.search(pattern, text, re.IGNORECASE):
            matches.append(pattern)
    score = min(1.0, len(matches) / max(1, len(BOILERPLATE_PATTERNS)))
    return score, matches


def _protected_match(text: str) -> tuple[str | None, str | None]:
    for code, pattern in PROTECTED_PAGE_PATTERNS:
        if re.search(pattern, text, re.IGNORECASE):
            return code, pattern
    return None, None


def _upstream_error_match(text: str) -> tuple[str | None, str | None, str | None]:
    for code, pattern, reason in UPSTREAM_ERROR_PATTERNS:
        if re.search(pattern, text, re.IGNORECASE):
            return code, pattern, reason
    return None, None, None


def inspect_web_markdown(markdown_text: str, source_url: str) -> WebContentQualityResult:
    """Classify imported web Markdown as ready or degraded before normal use."""
    lines = _strip_markdown_noise(markdown_text)
    compact_text = _compact_text(lines)
    text_length = len(compact_text)
    boilerplate_score, boilerplate_matches = _boilerplate_score(compact_text)
    duplicate_ratio = _duplicate_line_ratio(lines)
    upstream_code, upstream_pattern, upstream_reason = _upstream_error_match(compact_text)
    protected_code, protected_pattern = _protected_match(compact_text)

    if upstream_code:
        return WebContentQualityResult(
            status="degraded",
            reason_code=upstream_code,
            reason=upstream_reason,
            text_length=text_length,
            boilerplate_score=boilerplate_score,
            duplicate_line_ratio=duplicate_ratio,
            matched_patterns=[upstream_pattern] if upstream_pattern else [],
        )

    if protected_code:
        return WebContentQualityResult(
            status="degraded",
            reason_code=protected_code,
            reason="疑似需要登录、验证或访问受限的页面，仅保留了抓取记录。",
            text_length=text_length,
            boilerplate_score=boilerplate_score,
            duplicate_line_ratio=duplicate_ratio,
            matched_patterns=[protected_pattern] if protected_pattern else [],
        )

    if text_length < MIN_MEANINGFUL_CHARS:
        return WebContentQualityResult(
            status="degraded",
            reason_code="too_short",
            reason="抓到的文字过短，可能不是完整正文，仅保留了抓取记录。",
            text_length=text_length,
            boilerplate_score=boilerplate_score,
            duplicate_line_ratio=duplicate_ratio,
            matched_patterns=[],
        )

    if boilerplate_score >= MAX_BOILERPLATE_RATIO:
        return WebContentQualityResult(
            status="degraded",
            reason_code="boilerplate_heavy",
            reason="页面导航或推荐内容较多，疑似非正文，仅保留了抓取记录。",
            text_length=text_length,
            boilerplate_score=boilerplate_score,
            duplicate_line_ratio=duplicate_ratio,
            matched_patterns=boilerplate_matches,
        )

    if duplicate_ratio >= MAX_DUPLICATE_LINE_RATIO:
        return WebContentQualityResult(
            status="degraded",
            reason_code="duplicate_lines",
            reason="页面重复内容较多，疑似非正文，仅保留了抓取记录。",
            text_length=text_length,
            boilerplate_score=boilerplate_score,
            duplicate_line_ratio=duplicate_ratio,
            matched_patterns=[],
        )

    return WebContentQualityResult(
        status="ready",
        text_length=text_length,
        boilerplate_score=boilerplate_score,
        duplicate_line_ratio=duplicate_ratio,
        matched_patterns=boilerplate_matches,
    )


def build_degraded_web_markdown(
    *,
    source_url: str,
    title: str,
    quality: WebContentQualityResult,
) -> str:
    host = urlparse(source_url).netloc or source_url
    return "\n".join(
        [
            f"# {title or '网页导入需手动处理'}",
            "",
            "未能抓取完整网页正文，仅保留了抓取记录。",
            "",
            f"- 来源：{source_url}",
            f"- 站点：{host}",
            f"- 原因：{quality.reason or '疑似非正文内容'}",
            f"- 原因码：{quality.reason_code or 'unknown'}",
            f"- 正文长度：{quality.text_length}",
            f"- 样板信息分数：{quality.boilerplate_score:.2f}",
            f"- 重复行比例：{quality.duplicate_line_ratio:.2f}",
            "",
            "请打开原网页确认内容后，再尝试重新导入或手动保存正文。",
        ]
    )
