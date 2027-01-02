from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock

from fastapi import FastAPI
from fastapi.testclient import TestClient
import httpx
import pytest

from app.api.v1 import documents as docs, study_guides as api
from app.services import academic_source_service as sources, parser_service as parser
from app.services import study_guide_service as guides, vectorizer_service as vectors
from tests.test_indexability_gate_and_cards import GateDB, GateQuery
from tests.test_source_original_and_dedup import BASE, DEVICE, DOC

URL = "https://arxiv.org/abs/2401.12345v2"
TABLE = "document_study_guides"
GUIDE = f"{BASE}/{DOC}/study-guide"
PURPOSE = f"{BASE}/{DOC}/purpose"
FORMULA = "$$\nx = 1\n\n+ 2\n$$"
TEXT = f"# Notes\n\n## Methods\n\n**CNN** 是方法。第二句！第三句。\n\nDefinition of a graph. Two. Three.\n\n{FORMULA}"
HTML = r'''<nav>skip</nav><article><h1>Paper</h1><h2>Intro</h2>
<p>inline <math><mi>skip</mi><annotation encoding="application/x-tex">x^2</annotation></math>.</p>
<div class="ltx_equation"><math><annotation encoding="application/x-tex">\frac{1}{2}</annotation></math></div>
<math display="block"><annotation encoding="application/x-tex">y</annotation></math>
<ul><li>one</li><li>two</li></ul><table><tr><td>a</td><td>b</td></tr></table>
<section id="bib">skip</section><div class="ltx_bibliography">skip</div></article>skip'''


@pytest.mark.parametrize("url,expected", [
    (URL + "?a=1#b", "2401.12345v2"), ("https://www.arxiv.org/pdf/1706.03762.pdf", "1706.03762"),
    ("https://export.arxiv.org/html/2401.12345", "2401.12345"),
    ("https://arxiv.org/pdf/hep-th/9901001v3", "hep-th/9901001v3"),
])
def test_arxiv(url, expected):
    match = sources.detect_academic_source(url)
    assert match.paper_id == expected and match.fetch_url == f"https://arxiv.org/html/{expected}"


@pytest.mark.parametrize("suffix,ref", [("", "HEAD"), ("/", "HEAD"), ("/blob/main/readme.MD", "main")])
def test_readme(monkeypatch, suffix, ref):
    fetch = Mock(return_value="# Readme\n" + TEXT * 4)
    monkeypatch.setattr(sources, "fetch_public_text", fetch)
    assert sources.fetch_academic_source_markdown("https://github.com/org/repo" + suffix) == (fetch.return_value, "github_readme")
    assert fetch.call_args.args == (f"https://raw.githubusercontent.com/org/repo/{ref}/README.md",)


@pytest.mark.parametrize("url", ["https://arxiv.org.fake/abs/2401.12345", "https://github.com/o/r/issues",
                                 "https://example.com", "https://arxiv.org/pdf/invalid"])
def test_other_urls(url):
    assert sources.detect_academic_source(url) is None


def test_tex_and_fallback(monkeypatch):
    text = sources.parse_arxiv_html_to_markdown(HTML)
    for part in ("# Paper", "## Intro", "inline $x^2$.", "$$\n\\frac{1}{2}\n$$", "$$\ny\n$$", "- one\n- two", "a | b"):
        assert part in text
    assert "skip" not in text
    fetch = Mock(return_value=HTML.replace("Paper", "Paper" * 55))
    monkeypatch.setattr(sources, "fetch_public_text", fetch)
    markdown, kind = parser.fetch_clean_markdown_with_source(URL)
    assert kind == "arxiv_html" and "$x^2$" in markdown
    assert fetch.call_args.kwargs["max_bytes"] == parser.settings.link_import_max_response_bytes
    fetch.return_value = "<main>short</main>" + " " * 300
    assert sources.fetch_academic_source_markdown(URL) is None
    fetch.side_effect = httpx.HTTPStatusError("404", request=httpx.Request("GET", URL), response=httpx.Response(404))
    assert sources.fetch_academic_source_markdown(URL) is None
    jina_response = MagicMock(status_code=200, headers={})
    jina_response.encoding = "utf-8"
    jina_response.iter_bytes.return_value = [b"Jina"]
    jina_client = MagicMock()
    jina_client.stream.return_value.__enter__.return_value = jina_response
    client_factory = MagicMock()
    client_factory.return_value.__enter__.return_value = jina_client
    monkeypatch.setattr(parser.httpx, "Client", client_factory)
    assert parser.fetch_clean_markdown_with_source(URL) == ("Jina", "web")
    assert parser.fetch_clean_markdown(URL) == "Jina"


def test_rules_and_anchors():
    text = TEXT + "\n\n## Methods"
    meta = [{"page_index": i, "text_excerpt": "Definition of a graph"} for i in (1, 2)]
    meta.append({"page_index": 0, "text_excerpt": "CNN 是方法。第二句！第三句。"})
    brief = guides.extract_l2_brief_segments(text, structured_blocks_meta=meta)
    ids = vectors._build_stable_paragraph_ids(vectors.split_markdown_block_segments(text))
    assert [s["anchor_id"] for s in brief] == ids
    assert brief[2]["heading_path"] == "Notes > Methods" and brief[2]["page_index"] == 0
    assert brief[2]["brief_text"] == "**CNN** 是方法。第二句！"
    assert brief[3]["brief_text"] == "Definition of a graph. Two." and brief[3]["page_index"] is None
    assert brief[4]["brief_text"] == FORMULA
    fallback = skeleton, items, concepts = guides.build_rule_study_guide("Notes", text)
    assert {i["level"] for i in items} == {"hard", "formula", "core"}
    assert concepts[0]["concept"] == "CNN" and all(i["anchor_id"] in ids for i in skeleton + items)
    assert guides.parse_ai_study_guide_json("not JSON", fallback=fallback) == fallback
    raw = '{"skeleton":[{"heading":42}],"difficulty_items":{},"prerequisite_concepts":[]}'
    assert guides.parse_ai_study_guide_json(raw, fallback=fallback) == (skeleton, items, [])


class GuideQuery(GateQuery):
    def upsert(self, payload, *, on_conflict):
        assert on_conflict == "device_uuid,doc_id,guide_version"
        for field in on_conflict.split(","):
            self.eq(field, payload[field])
        if any(self._matches(r) for r in self._db.tables[TABLE]):
            return self.update(payload)
        return self.insert(payload)


class GuideDB(GateDB):
    def table(self, name):
        return GuideQuery(self, name)


@pytest.fixture
def env(monkeypatch):
    db = GuideDB({TABLE: [], "documents": [dict(id=DOC, device_uuid=DEVICE, title="Notes", raw_content=TEXT,
                                              document_purpose="study", parse_status="ready")]})
    app = FastAPI()
    for module in (docs, api):
        app.include_router(module.router)
        monkeypatch.setattr(module, "get_supabase_client", lambda: db)
    app.dependency_overrides[docs.get_device_uuid] = lambda: DEVICE
    app.dependency_overrides[docs.enforce_paid_rate_limit] = lambda: None
    monkeypatch.setattr(api.settings, "qwen_api_key", "")
    monkeypatch.setattr(api, "complete_text", Mock(side_effect=AssertionError("unexpected AI")))
    monkeypatch.setattr(docs, "_vectorize_document_content", Mock(return_value=None))
    monkeypatch.setattr(docs, "_persist_upload_task", Mock())
    monkeypatch.setattr(docs, "create_background_job", Mock(return_value=None))
    monkeypatch.setattr(docs, "_run_markdown_upload_task", lambda **kw: Path(kw["local_path"]).unlink())
    article = TEXT + "\n\n" + (
        "We study how graph connectivity changes as the number of edges grows. "
        "Our experiments compare three sampling procedures on a fixed set of vertices. "
        "The first procedure samples edges independently and the second fixes the degree sequence. "
        "The final procedure preserves all distances between pairs of neighboring vertices."
    )
    monkeypatch.setattr(docs, "fetch_clean_markdown_with_source", Mock(return_value=(article, "arxiv_html")))
    with TestClient(app) as http:
        yield SimpleNamespace(http=http, db=db, doc=db.tables["documents"][0], rows=db.tables[TABLE])


def test_versions_cache_and_latest(env):
    assert env.http.get(GUIDE).status_code == 404
    first = env.http.post(GUIDE, json={}).json()
    assert first["model_name"] == "rule-v1" and first["skeleton"] and first["l2_brief"]
    assert "l2_brief" not in env.rows[0]
    assert env.http.post(GUIDE, json={"use_ai": True}).json() == first
    api.complete_text.assert_not_called()
    env.http.post(GUIDE, json={"guide_version": "v2"})
    assert env.http.get(GUIDE).json()["guide_version"] == "v2"
    env.doc["raw_content"] = "# Changed"
    assert env.http.get(GUIDE).json()["l2_brief"][0]["brief_text"] == "# Changed"
    regenerated = env.http.post(GUIDE, json={"force_regenerate": True}).json()
    assert regenerated["id"] == first["id"] and len(env.rows) == 2
    assert regenerated["skeleton"][0]["heading"] == "Changed"


def test_no_quota(env, monkeypatch):
    resolve = Mock()
    monkeypatch.setattr(api, "resolve_generative_llm_access", resolve)
    assert env.http.post(GUIDE, json={"use_ai": True}).status_code == 503
    resolve.assert_not_called()
    assert not env.rows


@pytest.mark.parametrize("platform", [True, False])
def test_ai(env, monkeypatch, platform):
    secret = "offline-only-key"
    headers = {}
    if platform:
        monkeypatch.setattr(api.settings, "qwen_api_key", secret)
        monkeypatch.setattr(api, "resolve_generative_llm_access", Mock(return_value=SimpleNamespace(byok=None)))
    else:
        monkeypatch.setattr("app.core.byok.validate_public_http_url", Mock())
        headers = {"X-LLM-Api-Key": secret, "X-LLM-Model": "test-model"}
    api.complete_text.side_effect = None
    api.complete_text.return_value = '```json\n{"skeleton":[{"heading":"AI","summary":"offline-only-key","anchor_id":"fake"}]}\n```'
    response = env.http.post(GUIDE, json={"use_ai": True}, headers=headers)
    data = response.json()
    assert secret not in response.text and data["skeleton"][0]["heading"] == "AI"
    assert data["skeleton"][0]["anchor_id"] is None and data["difficulty_items"]
    assert data["model_name"] == (api.settings.qwen_text_model if platform else "test-model")
    assert env.http.post(GUIDE, json={"use_ai": True}).json() == data
    api.complete_text.assert_called_once()
    system_prompt = api.complete_text.call_args.kwargs["system_prompt"]
    assert "LaTeX" in system_prompt
    assert "$...$" in system_prompt
    api.complete_text.side_effect = api.ByokUpstreamError()
    error = env.http.post(GUIDE, json={"use_ai": True, "force_regenerate": True}, headers=headers)
    assert error.status_code == 502 and secret not in error.text and env.http.get(GUIDE).json() == data


@pytest.mark.parametrize("status", ["pending", "degraded"])
def test_unready(env, status):
    env.doc["parse_status"] = status
    assert env.http.post(GUIDE, json={}).status_code == 409


@pytest.mark.parametrize("change", [{"device_uuid": "other"}, {"parse_status": "deleting"}])
def test_hidden(env, change):
    assert env.http.post(GUIDE, json={}).status_code == 200
    env.doc.update(change)
    assert env.http.get(GUIDE).status_code == 404
    assert env.http.post(GUIDE, json={}).status_code == 404
    assert env.http.patch(PURPOSE, json={"document_purpose": "record"}).status_code == 404


@pytest.mark.parametrize("legacy", [False, True])
def test_document_purpose(env, legacy):
    http = env.http
    if legacy:
        env.db.missing = "document_purpose"
        env.doc.pop("document_purpose")
    study = {"document_purpose": "study"}
    record = {"document_purpose": "record"}
    assert http.post(BASE + "/", json=dict(title="Test", raw_content=TEXT, **study)).status_code == 201
    link = http.post(BASE + "/import-link", json=dict(url=URL, **record))
    assert link.status_code == 201 and link.json()["document_type"] == "arxiv_html"
    upload = http.post(BASE + "/upload", files={"file": ("test.md", TEXT, "text/markdown")},
                       data=dict(retain_source="false", document_purpose=" Study "))
    assert upload.status_code == 202
    rows = env.db.tables["documents"][1:]
    assert [r.get("document_purpose") for r in rows] == ([None] * 3 if legacy else ["study", "record", "study"])
    assert FORMULA in rows[1]["raw_content"]
    assert rows[1]["document_type"] == "arxiv_html" and rows[1]["source_url"] == URL
    assert http.patch(PURPOSE, json={"document_purpose": "other"}).status_code == 422
    patch = http.patch(PURPOSE, json=record)
    if legacy:
        assert patch.status_code == 503
        assert http.post(GUIDE, json={}).status_code == 200
    else:
        assert patch.json() == dict(doc_id=DOC, **record)
        assert http.get(f"{BASE}/{DOC}").json()["document_purpose"] == "record"


def test_math_alttext_and_malformed_closing_tags():
    html = '''<article><nav></bogus>hidden</nav><p><math alttext="E=mc^2"><mi>x</math></p>
    <math display="block" alttext="block"/><math alttext="unused"><annotation encoding="application/x-tex">y</annotation></math>
    <p><b>visible</p></article>outside'''
    text = sources.parse_arxiv_html_to_markdown(html)
    assert "$E=mc^2$" in text and "$$\nblock\n$$" in text and "$y$" in text
    assert "visible" in text and all(word not in text for word in ("hidden", "unused", "outside"))


def test_adjacent_inline_math_separated_by_space():
    html = (
        '<article><p>Metric '
        '<math><annotation encoding="application/x-tex">\\textbf{D}_{5}</annotation></math>'
        '<math><annotation encoding="application/x-tex">\\downarrow</annotation></math>'
        ' and price USD$'
        '<math><annotation encoding="application/x-tex">x</annotation></math>'
        ' and display '
        '<math display="block"><annotation encoding="application/x-tex">y</annotation></math>'
        '<math><annotation encoding="application/x-tex">z</annotation></math>'
        '</p></article>'
    )
    text = sources.parse_arxiv_html_to_markdown(html)
    assert "$\\textbf{D}_{5}$ $\\downarrow$" in text
    assert "USD$ $x$" in text
    assert "$$\ny\n$$\n\n$z$" in text


def test_study_guide_preserves_long_formula_and_word_boundaries():
    long_formula = (
        "$$\n"
        r"\theta_{\text{new}}={\color[rgb]{0.25,0.1,1}\text{GradientDescent.step}}"
        r"(\theta,\frac{\partial\mathcal{L}}{\partial\theta})"
        r"=\theta-\frac{\partial\mathcal{L}}{\partial\theta}."
        "\n$$"
    )
    huge_formula = "$$\n" + ("a + b + c + " * 80) + "z\n$$"
    long_hard = (
        "- 1. Algorithm definition: we analyze orchestration behavior across "
        "multiple interdependent components with formula $W_0 + \\frac{\\alpha}{r}BA$ "
        "and additional reasoning steps for convergence."
    )
    md = (
        "# Paper\n\n"
        "## Example optimizer\n\n"
        f"{long_hard}\n\n"
        f"{long_formula}\n\n"
        f"{huge_formula}"
    )
    skeleton, items, _ = guides.build_rule_study_guide("Paper", md)
    formula_items = [item for item in items if item["level"] == "formula"]
    assert len(formula_items) == 2
    assert formula_items[0]["title"] == long_formula
    assert formula_items[0]["title"].endswith("$$")
    assert formula_items[1]["title"] == "公式 · Example optimizer"
    hard_item = next(item for item in items if item["level"] == "hard")
    assert not hard_item["title"].startswith("- ")
    assert "$W_0 + \\frac{\\alpha}{r}BA$" in hard_item["title"] or "$" not in hard_item["title"]
    assert skeleton[1]["summary"] and not skeleton[1]["summary"].endswith("orchestratin")
    assert "$" not in skeleton[1]["summary"] or skeleton[1]["summary"].count("$") % 2 == 0

    # Display formula followed by prose extracts only the balanced formula span.
    mixed_md = "# Doc\n\n## Sec\n\n$$\nx=y\n$$\nwhere y is fixed."
    _, mixed_items, _ = guides.build_rule_study_guide("Doc", mixed_md)
    f_item = next(item for item in mixed_items if item["level"] == "formula")
    assert f_item["title"] == "$$\nx=y\n$$"

    # Standalone \[...\] display formula is also classified as formula and preserved by _brief.
    bracket_formula = "\\[\nE = mc^2\n\\]"
    malformed_bracket = "\\[Note] Proof. Second. Third."
    bracket_md = f"# Doc\n\n## Energy\n\n{bracket_formula}\n\n{malformed_bracket}"
    assert guides._brief(bracket_formula) == bracket_formula
    assert guides._brief(malformed_bracket) == "\\[Note] Proof. Second."
    _, bracket_items, _ = guides.build_rule_study_guide("Doc", bracket_md)
    formula_items_b = [item for item in bracket_items if item["level"] == "formula"]
    assert len(formula_items_b) == 1
    assert formula_items_b[0]["title"] == bracket_formula


@pytest.mark.parametrize("change", ["gone", "deleting"])
def test_document_disappears_during_generation(env, monkeypatch, change):
    def generate(*args, **kwargs):
        if change == "gone":
            env.db.tables["documents"].clear()
        else:
            env.doc["parse_status"] = "deleting"
        return guides.build_study_materials(*args, **kwargs)

    monkeypatch.setattr(api, "build_study_materials", generate)
    assert env.http.post(GUIDE, json={}).status_code == 404
    assert not env.rows


def test_decoded_secret_redacted_before_storage(env, monkeypatch):
    secret = "offline-only-key"
    monkeypatch.setattr(api.settings, "qwen_api_key", secret)
    monkeypatch.setattr(api, "resolve_generative_llm_access", lambda *_: SimpleNamespace(byok=None))
    api.complete_text.side_effect = None
    api.complete_text.return_value = r'''{"skeleton":[{"heading":"AI","summary":"offline\u002donly-key"}],
        "difficulty_items":[{"title":"AI","reason":"offline\u002donly-key","level":"hard"}],
        "prerequisite_concepts":[{"concept":"AI","brief":"offline\u002donly-key"}]}'''
    response = env.http.post(GUIDE, json={"use_ai": True})
    assert response.status_code == 200 and secret not in response.text and secret not in str(env.rows)
    for group, field in [("skeleton", "summary"), ("difficulty_items", "reason"), ("prerequisite_concepts", "brief")]:
        assert env.rows[0][group][0][field] == api.sanitize_secret_text(secret, secret)


def test_delete_document_detaches_only_owned_notes(env, monkeypatch):
    monkeypatch.setattr(docs, "_delete_document_vectors", lambda **kwargs: 0)
    assert env.http.post(GUIDE, json={}).status_code == 200
    env.rows.append(dict(device_uuid="other", doc_id=DOC))
    notes = [dict(device_uuid=device, source_doc_id=DOC, content="keep", allow_rag_index=True)
             for device in (DEVICE, "other")]
    env.db.tables["learning_memories"] = notes
    assert env.http.delete(f"{BASE}/{DOC}").status_code == 200
    assert env.db.tables[TABLE] == [dict(device_uuid="other", doc_id=DOC)]
    assert notes[0]["source_doc_id"] is None and notes[0]["source_unarchived"] is True
    assert notes[0]["allow_rag_index"] is False and notes[0]["content"] == "keep" and notes[0]["updated_at"]
    assert notes[1]["source_doc_id"] == DOC and notes[1]["allow_rag_index"] is True


def test_arxiv_skips_ltx_error_and_recovers_broken_h1_from_abs(monkeypatch):
    broken_html = (
        '<article>'
        '<span class="ltx_ERROR undefined">\\checkdata</span>'
        '<h1><object type="image/svg+xml" data="logo.svg"></object>: Automatic “Differentiation” via Text</h1>'
        '<p>Author <span class="ltx_ERROR undefined">\\email</span>user@example.edu</p>'
        '<p>' + ('body content ' * 40) + '</p>'
        '</article>'
    )
    parsed = sources.parse_arxiv_html_to_markdown(broken_html)
    assert "\\checkdata" not in parsed
    assert "\\email" not in parsed
    assert parsed.startswith("# : Automatic “Differentiation” via Text")

    repaired = sources.parse_arxiv_html_to_markdown(
        broken_html,
        fallback_title='TextGrad: Automatic "Differentiation" via Text',
    )
    assert repaired.startswith('# TextGrad: Automatic "Differentiation" via Text')
    assert ": Automatic “Differentiation” via Text" not in repaired

    abs_html = '<html><head><meta name="citation_title" content="TextGrad: Automatic &#34;Differentiation&#34; via Text"></head></html>'
    calls: list[str] = []

    def _fake_fetch(url, **_kwargs):
        calls.append(url)
        if "/abs/" in url:
            return abs_html
        return broken_html

    monkeypatch.setattr(sources, "fetch_public_text", _fake_fetch)
    md, kind = sources.fetch_academic_source_markdown("https://arxiv.org/html/2406.07496")
    assert kind == "arxiv_html"
    assert md.startswith('# TextGrad: Automatic "Differentiation" via Text')
    assert calls == ["https://arxiv.org/html/2406.07496", "https://arxiv.org/abs/2406.07496"]

    # Healthy H1 must NOT trigger a second /abs/ fetch.
    healthy_html = '<article><h1>Healthy Paper Title</h1><p>' + ('body content ' * 40) + '</p></article>'
    calls.clear()
    monkeypatch.setattr(sources, "fetch_public_text", lambda url, **_kwargs: (calls.append(url) or healthy_html))
    md_ok, kind_ok = sources.fetch_academic_source_markdown("https://arxiv.org/html/2504.07079")
    assert kind_ok == "arxiv_html"
    assert md_ok.startswith("# Healthy Paper Title")
    assert calls == ["https://arxiv.org/html/2504.07079"]
