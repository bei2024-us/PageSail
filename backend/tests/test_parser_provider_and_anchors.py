import json
from unittest.mock import Mock
import zipfile

import httpx
import pytest

from app.core.config import Settings, settings
from app.services import mineru_image_service as images
from app.services import mineru_parser_service as mineru
from app.services import paddleocr_parser_service as ocr
from app.services import parser_provider as providers
from app.services import vectorizer_service as vectors


CONTENT = [
    [
        {"type": "title", "content": {"title_content": [{"content": "Introduction"}]}},
        {"type": "text", "text": "First paragraph", "bbox": [0, 1, 2, 3]},
        {"type": "table", "content": {"table_body": "<table>results</table>"}},
    ],
    [
        {"type": "interline_equation", "content": {"latex": "a+b"}},
        {"type": "list", "content": {"list_items": [{"item_content": [{"content": "one"}]}, "two"]}},
        {"type": "image", "content": {"image_caption": [{"content": "Fig"}],
                                     "image_footnote": ["note"], "image_source": {"path": "a.jpg"}}},
    ],
]


def test_mineru_all_blocks():
    blocks = images.extract_block_anchors_from_content_list(CONTENT)
    assert [(b.block_type, b.page_index, b.text_excerpt) for b in blocks] == [
        ("heading", 0, "Introduction"), ("paragraph", 0, "First paragraph"),
        ("table", 0, "<table>results</table>"), ("formula", 1, "a+b"),
        ("list", 1, "one two"), ("image", 1, "Fig note"),
    ]
    assert blocks[1].bbox == [0., 1., 2., 3.]
    for value in [True, "1", None, float("nan"), float("inf"), 10**400]:
        block, = images.extract_block_anchors_from_content_list([[{"type": "paragraph", "bbox": [value, 1, 2, 3]}]])
        assert block.bbox is None
    assert images._normalize_bbox([1, 2, 3]) is None


def test_mineru_zip_and_graceful_fallback(tmp_path, monkeypatch):
    path = tmp_path / "result.zip"
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("prefix/content_list_v2.json", json.dumps(CONTENT))
    task = mineru.MinerUTaskResult("file", "local", "abc", "First paragraph", full_zip_url="mock")
    parse = Mock(return_value=task)
    monkeypatch.setattr(mineru, "parse_document", parse)
    monkeypatch.setattr(images, "_download_result_zip", Mock(return_value=path))
    monkeypatch.setattr(settings, "paddleocr_api_key", "")
    monkeypatch.setattr(settings, "baidu_api_key", "")
    result = providers.parse_with_provider("file", preferred="paddleocr", data_id="abc")
    parse.assert_called_once_with("file", data_id="abc")
    assert (result.provider, result.requested_provider, result.fallback_reason) == (
        "mineru", "paddleocr", "paddleocr_disabled")
    assert len(result.block_anchors) == 6
    assert result.block_anchors[1].to_dict()["bbox"] == [0, 1, 2, 3]
    assert result.image_assets[0]["relative_path"] == "a.jpg"
    assert not path.exists()
    degraded = providers.MinerUParserProvider().parse("file")
    assert degraded.markdown_text == task.markdown and degraded.block_anchors == []


JOBS = "https://8.8.8.8/jobs"
RESULT = "https://1.1.1.1/output"
KEY = "offline-mock-secret"
PAGE = {"markdown": {"text": "First paragraph"}, "prunedResult": {"parsing_res_list": [
    {"block_label": "text", "block_content": "First paragraph", "block_bbox": [1, 2, 3, 4], "page_index": 0}
]}}
JSONL = json.dumps({"result": {"layoutParsingResults": [PAGE]}}) + '\n' + json.dumps({
    "markdown": {"text": "second"}, "prunedResult": {"parsing_res_list": [{"block_content": "second"}]}})


def test_environment_aliases(monkeypatch):
    monkeypatch.setenv("BAIDU_API_KEY", f" {KEY} ")
    monkeypatch.setenv("BAIDU_JOB_URL", f" {JOBS} ")
    config = Settings(_env_file=None, paddleocr_api_key="", paddleocr_job_url="", unrelated="ignored")
    assert config.effective_paddleocr_api_key == KEY
    assert config.effective_paddleocr_job_url == JOBS
    config.paddleocr_api_key, config.paddleocr_job_url = "override", RESULT
    assert config.effective_paddleocr_api_key == "override"
    assert config.effective_paddleocr_job_url == RESULT
    config.paddleocr_job_url = config.baidu_job_url = ""
    assert config.effective_paddleocr_job_url == "https://paddleocr.aistudio-app.com/api/v2/ocr/jobs"


@pytest.fixture
def jobs(monkeypatch):
    for name, value in dict(baidu_api_key=KEY, baidu_job_url=JOBS, paddleocr_api_key="",
                            paddleocr_job_url="", paddleocr_poll_interval_sec=0, mineru_api_key="mock",
                            document_parser_provider="auto").items():
        monkeypatch.setattr(settings, name, value)
    client = httpx.Client
    requests = []
    responses = []

    def handle(request):
        requests.append(request)
        return responses.pop(0)

    monkeypatch.setattr(httpx, "Client", lambda **kw: client(transport=httpx.MockTransport(handle), **kw))
    responses.append(httpx.Response(200, json={"data": {"jobId": "job1"}}))
    return requests, responses


def done(**urls):
    return httpx.Response(200, json={"data": {"state": "done", "resultUrl": urls}})


def test_auto_and_fallback(jobs, monkeypatch):
    monkeypatch.delenv("DOCUMENT_PARSER_PROVIDER", raising=False)
    assert Settings(_env_file=None).document_parser_provider == "mineru"
    assert ocr.is_paddleocr_configured()
    assert providers.resolve_parser_provider(is_scanned_or_image=True)[0].name == "mineru"
    monkeypatch.setattr(settings, "mineru_api_key", "")
    monkeypatch.setattr(settings, "document_parser_provider", "paddleocr")
    for preference in (None, "paddleocr", "mineru", "auto", ""):
        provider, reason = providers.resolve_parser_provider(preference, is_scanned_or_image=True)
        assert isinstance(provider, providers.MinerUParserProvider)
        assert reason == ("paddleocr_disabled" if preference in (None, "paddleocr") else None)


def test_remote_poll_and_jsonl(jobs):
    requests, responses = jobs
    responses.extend([httpx.Response(200, json={"data": {"state": "running"}}),
                      done(jsonUrl=RESULT), httpx.Response(200, text=JSONL)])
    result = ocr.parse_document_with_paddleocr(RESULT, model="test-model")
    assert [(r.method, str(r.url)) for r in requests] == [
        ("POST", JOBS), ("GET", JOBS + "/job1"), ("GET", JOBS + "/job1"), ("GET", RESULT)]
    assert json.loads(requests[0].content) == {"fileUrl": RESULT, "model": "test-model", "optionalPayload": {}}
    assert all(r.headers["authorization"] == "bearer " + KEY for r in requests[:-1])
    assert "authorization" not in requests[-1].headers
    assert result.markdown_text == "First paragraph\n\nsecond" and result.page_count == 2
    assert result.block_anchors[0].bbox == [1, 2, 3, 4]
    assert [b.page_index for b in result.block_anchors] == [0, None]
    assert ocr._parse_paddleocr_jsonl(json.dumps(PAGE, indent=2))[0] == "First paragraph"


def test_multipart_and_markdown(jobs, tmp_path):
    requests, responses = jobs
    responses.extend([done(markdownUrl=RESULT), httpx.Response(200, text="fallback")])
    path = tmp_path / "sample.pdf"
    path.write_bytes(b"offline-file")
    result = ocr.parse_document_with_paddleocr(path)
    assert result.markdown_text == "fallback" and result.block_anchors == []
    assert requests[0].headers["content-type"].startswith("multipart/form-data")
    for token in [b'filename="sample.pdf"', b'application/pdf', b'offline-file', b'optionalPayload',
                  b'{}', settings.paddleocr_model.encode()]:
        assert token in requests[0].content
    assert "authorization" not in requests[-1].headers


@pytest.mark.parametrize("url", ["http://8.8.8.8/file", "https://127.0.0.1/file", "https://10.1.1.1/file"])
@pytest.mark.parametrize("key", ["jsonUrl", "markdownUrl"])
def test_unsafe_download(jobs, url, key):
    requests, responses = jobs
    responses.append(done(**{key: url}))
    with pytest.raises(ocr.PaddleOCRParseError):
        ocr.parse_document_with_paddleocr(RESULT)
    assert len(requests) == 2


def test_unsafe_submit(jobs, monkeypatch):
    with pytest.raises(ocr.PaddleOCRParseError):
        ocr.parse_document_with_paddleocr("https://127.0.0.1/doc")
    monkeypatch.setattr(settings, "baidu_job_url", "http://8.8.8.8/jobs")
    with pytest.raises(ocr.PaddleOCRParseError):
        ocr.parse_document_with_paddleocr(RESULT)
    assert not jobs[0]


def test_redirect_and_secret(jobs):
    requests, responses = jobs
    responses.extend([done(jsonUrl=RESULT), httpx.Response(302, headers={"location": JOBS + KEY})])
    with pytest.raises(ocr.PaddleOCRParseError) as err:
        ocr.parse_document_with_paddleocr(RESULT)
    assert KEY not in str(err.value) and len(requests) == 3


def test_failure_and_timeout(jobs, monkeypatch):
    requests, responses = jobs
    responses.append(httpx.Response(200, json={"data": {"state": "failed", "error": "Authorization: " + KEY}}))
    with pytest.raises(ocr.PaddleOCRParseError, match="failed") as err:
        ocr.parse_document_with_paddleocr(RESULT)
    assert KEY not in str(err.value) and "Authorization" not in str(err.value)
    responses.append(httpx.Response(200, json={"data": {"jobId": "new"}}))
    monkeypatch.setattr(settings, "paddleocr_poll_timeout_sec", 0)
    with pytest.raises(ocr.PaddleOCRParseError, match="timed out"):
        ocr.parse_document_with_paddleocr(RESULT)
    assert len(requests) == 3


def test_pages_and_metadata(monkeypatch):
    markdown = "First **paragraph** here\n\nOther unrelated text\n\nRepeated evidence\n\nshort"
    anchors = [providers.ParsedBlockAnchor("id", "paragraph", 0, None, "first paragraph"),
               {"page_index": 2, "text_excerpt": "Repeated evidence"},
               {"page_index": 3, "text_excerpt": "Repeated evidence"},
               {"page_index": 4, "text_excerpt": "short"}]
    anchors.extend({"page_index": p, "text_excerpt": "Other unrelated text"} for p in (True, -1, 0.1, "2", None))
    chunks = vectors.build_markdown_chunks(markdown, block_anchors=anchors)
    assert [c.page_index for c in chunks] == [0, None, None, None]
    collection = Mock()
    collection.get.return_value = {}
    monkeypatch.setattr(vectors, "get_or_create_collection", lambda: collection)
    monkeypatch.setattr(vectors, "embed_text_batches", lambda texts: [(0, [[0.1]] * len(texts))])
    vectors.chunk_and_store(markdown, "device", "doc", block_anchors=anchors)
    for call in [collection.upsert, collection.update]:
        rows = call.call_args.kwargs["metadatas"]
        assert rows[0]["page_index"] == 0 and all("page_index" not in row for row in rows[1:])
    collection.get.return_value = {"ids": ["old"], "documents": [chunks[0].text], "metadatas": rows[:1]}
    vectors.chunk_and_store(markdown, "device", "doc")
    assert len(collection.upsert.call_args.kwargs["documents"]) == 4
    assert all("page_index" not in row for row in collection.update.call_args.kwargs["metadatas"])


@pytest.mark.parametrize("body,strategy", [("Transcript " * 100, "sliding_window"),
                                           ("A short note", "atomic_note"), ("A = B\n\nC = D", "atomic_note")])
def test_synthetic_title(body, strategy):
    for title in (None, "Title"):
        chunks = vectors.build_markdown_chunks("# Title\n\n" + body, title=title)
        assert chunks and all(c.chunk_strategy == strategy and c.section_title == "Title" for c in chunks)
    nested = vectors.build_markdown_chunks("# Title\n## Section\n" + "transcript " * 100, title="Title")
    assert nested[0].chunk_strategy == "academic_parent_child" and nested[0].section_title == "Title > Section"


def test_reader_segments_and_ids():
    parts = ["开场 😀", "```python\nx = 1\n\nprint(x)\n```", "$$\na + b\n\n= c\n$$", "开场 😀"]
    for separator in ("\n\n", "\n \t\n\n", "\r\n\r\n"):
        markdown = separator.join(parts)
        assert vectors.split_markdown_block_segments(markdown) == parts
        chunks = vectors.build_markdown_chunks(markdown)
        assert [c.stable_paragraph_id for c in chunks] == [
            "rvp-016p6na", "rvp-03jhkbz", "rvp-0ywmzi9", "rvp-016p6na-2"]
    assert vectors.split_markdown_block_segments("$$x$$\n\ntext") == ["$$x$$", "text"]
    adjacent = vectors.build_markdown_chunks("intro\n> quote")
    assert len(adjacent) == 2 and adjacent[0].stable_paragraph_id == adjacent[1].stable_paragraph_id
