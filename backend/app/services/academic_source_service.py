"""Optional native sources for link imports."""

from dataclasses import dataclass
import html as html_lib
from html.parser import HTMLParser
import re
from typing import Literal
from urllib.parse import urlsplit

import httpx

from app.core.config import settings
from app.core.http_timeouts import upstream_timeout
from app.core.security import fetch_public_text, parse_allowed_hosts


@dataclass(frozen=True)
class AcademicSourceMatch:
    source_kind: Literal["arxiv_html", "github_readme"]
    canonical_url: str
    fetch_url: str
    paper_id: str | None = None


def detect_academic_source(url: str) -> AcademicSourceMatch | None:
    try:
        parts = urlsplit(url)
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or parts.username is not None:
        return None
    path = parts.path.removesuffix("/")
    if parts.hostname in {"arxiv.org", "www.arxiv.org", "export.arxiv.org"}:
        if path.startswith("/pdf/"):
            path = path.removesuffix(".pdf")
        match = re.fullmatch(r"/(?:abs|pdf|html)/((?:[0-9]{4}\.[0-9]{4,5}|[a-zA-Z][\w.-]*/[0-9]{7})(?:v[0-9]+)?)", path)
        if match:
            paper_id = match[1]
            return AcademicSourceMatch("arxiv_html", f"https://arxiv.org/abs/{paper_id}",
                                       f"https://arxiv.org/html/{paper_id}", paper_id)
    if parts.hostname == "github.com":
        match = re.fullmatch(r"/([\w-]+)/([\w.-]+)(?:/blob/([\w.-]+)/README\.md)?", path, re.I | re.ASCII)
        if match and not {".", ".."}.intersection(match.groups()):
            owner, repo, ref = match.groups()
            return AcademicSourceMatch("github_readme", f"https://github.com/{owner}/{repo}",
                                       f"https://raw.githubusercontent.com/{owner}/{repo}/{ref or 'HEAD'}/README.md")
    return None


_SKIP = {"head", "nav", "header", "footer", "script", "style", "noscript", "svg"}
_VOID = set("area base br col embed hr img input link meta param source track wbr".split())
_HEADINGS = {"h1", "h2", "h3", "h4"}


class _ArxivParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.tags = []
        self.stack = []
        self.parts = []
        self.regions = {}
        self.tex = []
        self._last_was_inline_math = False

    def handle_starttag(self, tag, attrs):
        if tag in _VOID:
            if tag == "br" and "skip" not in self.stack and "math" not in self.stack:
                self.parts.append("\n")
                self._last_was_inline_math = False
            return
        self.tags.append(tag)
        attr = dict(attrs)
        classes = (attr.get("class") or "").split()
        if "skip" in self.stack or tag in _SKIP or attr.get("id") == "bib" or "ltx_bibliography" in classes or "ltx_ERROR" in classes:
            self.stack.append("skip")
            return
        if tag in ("article", "main"):
            self.regions[tag] = [len(self.parts), None]
        if tag == "annotation" and attr.get("encoding") == "application/x-tex":
            tag = "tex"
        if tag == "math":
            self.tex = []
            self.alttext = (attr.get("alttext") or "").strip()
            self.display = attr.get("display") == "block" or "equation" in self.stack
        elif {"ltx_equation", "ltx_eqn_table"}.intersection(classes):
            tag = "equation"
        self.stack.append(tag)
        if "math" in self.stack:
            return
        if tag in _HEADINGS:
            self.parts.append("\n\n" + "#" * int(tag[1]) + " ")
            self._last_was_inline_math = False
        elif tag == "li":
            self.parts.append("\n- ")
            self._last_was_inline_math = False
        elif tag == "p" and "li" not in self.stack and "tr" not in self.stack:
            self.parts.append("\n\n")
            self._last_was_inline_math = False

    def handle_data(self, data):
        if "skip" in self.stack:
            return
        if "math" in self.stack:
            if "tex" in self.stack:
                self.tex.append(data)
        else:
            normalized = re.sub(r"\s+", " ", data)
            self.parts.append(normalized)
            if normalized:
                self._last_was_inline_math = False

    def handle_endtag(self, tag):
        # Match original HTML names, not semantic markers such as skip, tex or equation.
        if tag not in self.tags:
            return
        while self.tags:
            name = self.tags.pop()
            self._close_kind(self.stack.pop())
            if name == tag:
                break

    def _close_kind(self, kind):
        if kind == "skip" or "math" in self.stack:
            return
        if kind == "math":
            tex = "".join(self.tex).strip() or self.alttext
            if tex:
                if self.display:
                    self.parts.append(f"\n\n$$\n{tex}\n$$\n\n")
                    self._last_was_inline_math = False
                else:
                    # Separate adjacent inline math (e.g. $A$$B$) AND prevent literal `$` (e.g. USD$) from fusing into `$$`.
                    if self._last_was_inline_math or (self.parts and self.parts[-1].endswith("$")):
                        self.parts.append(" ")
                    self.parts.append(f"${tex}$")
                    self._last_was_inline_math = True
        elif kind in ("article", "main"):
            self.regions[kind][1] = len(self.parts)
        elif kind == "p" and "li" not in self.stack and "tr" not in self.stack:
            self.parts.append("\n\n")
            self._last_was_inline_math = False
        elif kind in _HEADINGS or kind in ("ul", "ol", "table", "div", "section"):
            self.parts.append("\n\n")
            self._last_was_inline_math = False
        elif kind in ("td", "th") and "equation" not in self.stack:
            self.parts.append(" | ")
            self._last_was_inline_math = False
        elif kind == "tr":
            if self.parts and self.parts[-1] == " | ":
                self.parts.pop()
            self.parts.append("\n")
            self._last_was_inline_math = False


_BROKEN_H1_PREFIX_RE = re.compile(r"^[:—–\-,;.]")
_CITATION_TITLE_META_RE = re.compile(
    r'<meta\s+[^>]*name=["\']citation_title["\'][^>]*content=["\']([^"\']+)["\']',
    re.IGNORECASE,
)
_HTML_TITLE_TAG_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.IGNORECASE | re.DOTALL)
_ARXIV_TITLE_ID_PREFIX_RE = re.compile(r"^\[\s*[\w./-]+\s*\]\s*")


def _find_first_h1(markdown: str, *, max_non_empty_lines: int = 30) -> tuple[int, str] | None:
    non_empty = 0
    for idx, line in enumerate(markdown.splitlines()):
        stripped = line.strip()
        if not stripped:
            continue
        non_empty += 1
        match = re.match(r"^#\s+(.+)$", stripped)
        if match:
            return idx, match.group(1).strip()
        if non_empty >= max_non_empty_lines:
            break
    return None


def _has_broken_or_missing_h1(markdown: str) -> bool:
    found = _find_first_h1(markdown)
    if found is None:
        return True
    _, h1_text = found
    return not h1_text or bool(_BROKEN_H1_PREFIX_RE.match(h1_text))


def _extract_arxiv_abs_title(paper_id: str) -> str:
    try:
        abs_html = fetch_public_text(
            f"https://arxiv.org/abs/{paper_id}",
            max_bytes=min(settings.link_import_max_response_bytes, 512_000),
            allowed_hosts=parse_allowed_hosts(settings.outbound_http_allowed_hosts),
            timeout=upstream_timeout(15.0),
        )
    except Exception:
        return ""
    meta_match = _CITATION_TITLE_META_RE.search(abs_html)
    if meta_match:
        raw_title = meta_match.group(1)
    else:
        title_match = _HTML_TITLE_TAG_RE.search(abs_html)
        if not title_match:
            return ""
        raw_title = _ARXIV_TITLE_ID_PREFIX_RE.sub("", title_match.group(1))
    cleaned = re.sub(r"\s+", " ", html_lib.unescape(raw_title)).strip()
    return cleaned


def parse_arxiv_html_to_markdown(html: str, *, fallback_title: str = "") -> str:
    parser = _ArxivParser()
    parser.feed(html)
    parser.close()
    start, end = parser.regions.get("article", parser.regions.get("main", (0, None)))
    text = "".join(parser.parts[start:end])
    text = re.sub(r" *\n *", "\n", text).strip()
    text = re.sub(r"\n{3,}", "\n\n", text)
    if fallback_title:
        found = _find_first_h1(text)
        if found is None:
            text = f"# {fallback_title}\n\n{text}".strip()
        elif not found[1] or _BROKEN_H1_PREFIX_RE.match(found[1]):
            lines = text.splitlines()
            lines[found[0]] = f"# {fallback_title}"
            text = "\n".join(lines).strip()
    return text


def fetch_academic_source_markdown(url: str) -> tuple[str, str] | None:
    match = detect_academic_source(url)
    if not match:
        return None
    try:
        raw_text = fetch_public_text(
            match.fetch_url, max_bytes=settings.link_import_max_response_bytes,
            allowed_hosts=parse_allowed_hosts(settings.outbound_http_allowed_hosts),
            timeout=upstream_timeout(30.0),
        )
        if match.source_kind == "arxiv_html":
            text = parse_arxiv_html_to_markdown(raw_text)
            if match.paper_id and _has_broken_or_missing_h1(text):
                abs_title = _extract_arxiv_abs_title(match.paper_id)
                if abs_title:
                    text = parse_arxiv_html_to_markdown(raw_text, fallback_title=abs_title)
        else:
            text = raw_text
        if len("".join(text.split())) >= 200:
            return text, match.source_kind
    except Exception:
        return None
    return None
