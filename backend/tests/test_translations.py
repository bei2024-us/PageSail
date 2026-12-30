import json
import re
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1 import documents as docs, translations as api
from app.services import translation_service as service
from app.utils import chroma_client
from tests.test_source_original_and_dedup import BASE, DEVICE, DOC, DB, Query

TABLE = "document_translations"
PATH = f"{BASE}/{DOC}/translations"
BATCH = PATH + "/batch"
SEARCH = "/api/v1/translations/search"
TEMP = "/api/v1/translations/ephemeral"
SECRET = "offline-test-secret"
HEADERS = {"X-LLM-Api-Key": SECRET, "X-LLM-Model": "model-a"}
A = {"anchor_id": "a", "text": "Source $x$"}
B = {"anchor_id": "b", "text": "More"}
BODY = {"target_lang": "zh-CN", "anchors": [A]}


class TranslationQuery(Query):
    def range(self, start, stop):
        self._offset = start
        return self.limit(stop + 1)

    def execute(self):
        result = super().execute()
        if hasattr(self, "_offset"):
            result.data = result.data[self._offset:]
        return result

    def upsert(self, payload, *, on_conflict):
        assert on_conflict == "device_uuid,doc_id,anchor_id,target_lang,model_version"
        for field in on_conflict.split(","):
            self.eq(field, payload[field])
        if any(self._matches(row) for row in self._db.tables[TABLE]):
            return self.update(payload)
        return self.insert(payload)

    def ilike(self, column, pattern):
        assert column == "translated_text" and pattern.startswith("%") and pattern.endswith("%")
        literal = re.sub(r"\\([%_\\])", "", pattern[1:-1])
        assert not set(literal).intersection("%_\\")
        self.needle = re.sub(r"\\(.)", r"\1", pattern[1:-1]).casefold()
        return self

    def _matches(self, row):
        return super()._matches(row) and (not hasattr(self, "needle") or self.needle in row["translated_text"].casefold())


class TranslationDB(DB):
    def table(self, name):
        return TranslationQuery(self, name)


def row(**kwargs):
    return dict(device_uuid=DEVICE, doc_id=DOC, anchor_id="a", target_lang="zh-CN", model_version="model-a",
                translated_text="Result", updated_at="2026-01-01") | kwargs


@pytest.fixture
def env(monkeypatch):
    db = TranslationDB({TABLE: [], "documents": [dict(id=DOC, device_uuid=DEVICE, parse_status="ready", raw_content="original")]})
    app = FastAPI()
    get_db = Mock(return_value=db)
    for module in (docs, api):
        app.include_router(module.router)
        monkeypatch.setattr(module, "get_supabase_client", get_db)
    monkeypatch.setattr("app.core.deps.get_supabase_client", get_db)
    monkeypatch.setattr(api.settings, "device_secret_auth_required", False)
    monkeypatch.setattr(api.settings, "qwen_api_key", "")
    monkeypatch.setattr(api.settings, "byok_platform_free_daily_quota", -1)
    monkeypatch.setattr("app.core.byok.validate_public_http_url", Mock())
    monkeypatch.setattr(docs, "_delete_document_vectors", Mock(return_value=0))
    monkeypatch.setattr(docs, "_delete_document_source_objects", Mock())
    resolve = Mock(wraps=api.resolve_generative_llm_access)
    monkeypatch.setattr(api, "resolve_generative_llm_access", resolve)
    llm = Mock(return_value='{"translations":{"a":"译文 $x$","b":"更多"}}')
    monkeypatch.setattr(service, "complete_text", llm)
    with TestClient(app, headers={"X-Device-UUID": DEVICE}) as http:
        yield SimpleNamespace(http=http, tables=db.tables, doc=db.tables["documents"][0], get_db=get_db,
                              llm=llm, resolve=resolve)


def test_translation_paths_never_write_vectors(env, monkeypatch):
    collection = Mock()
    client = Mock()
    client.get_or_create_collection.return_value = collection
    client.get_collection.return_value = collection
    monkeypatch.setattr(chroma_client, "get_chroma_client", Mock(return_value=client))

    assert env.http.post(BATCH, headers=HEADERS, json=BODY).json()["translated_count"] == 1
    assert env.http.post(BATCH, headers=HEADERS, json=BODY).json()["cached_count"] == 1
    env.llm.assert_called_once()
    assert env.http.get(SEARCH, params={"q": "译文"}).json()["hits"][0]["doc_id"] == DOC
    assert env.http.delete(PATH).json()["deleted"]
    env.llm.return_value = "临时译文"
    body = dict(text="selection", target_lang="zh-CN")
    assert env.http.post(TEMP, headers=HEADERS, json=body).json()["translated_text"] == "临时译文"
    assert not env.tables[TABLE]
    for method in (collection.add, collection.upsert, collection.update, collection.delete,
                   client.delete_collection, docs._delete_document_vectors):
        method.assert_not_called()


def test_math_instructions():
    prompt = service._instructions("zh-CN")
    assert "NEVER wrap mathematical equations or LaTeX expressions in inline code backticks" in prompt
    assert "Preserve or emit math using $...$ for inline math and $$...$$ for display math" in prompt


def test_batch_cache_and_force(env):
    def post(**kwargs):
        return env.http.post(BATCH, headers=HEADERS, json=BODY | kwargs).json()

    first = post(anchors=[A, A | {"text": "duplicate"}])
    assert first["translated_count"] == 1 and not first["items"][0]["cached"]
    assert json.loads(env.llm.call_args.kwargs["user_prompt"])["anchors"] == [A]
    env.resolve.reset_mock()
    env.llm.reset_mock()
    again = post()
    assert again["cached_count"] == 1 and again["items"][0]["cached"] and again["translated_count"] == 0
    env.llm.assert_not_called()
    env.resolve.assert_not_called()
    env.llm.return_value = '```json\n{"translations":{"a":"new","b":"more"}}\n```'
    assert post(force_regenerate=True)["items"][0]["translated_text"] == "new"
    env.llm.assert_called_once()
    assert len(env.tables[TABLE]) == 1 and env.tables[TABLE][0]["translated_text"] == "new"
    mixed = post(anchors=[B, dict(anchor_id="math", text="$$a$$"), A])
    assert [i["anchor_id"] for i in mixed["items"]] == ["b", "math", "a"]
    assert mixed["translated_count"] == mixed["skipped_count"] == mixed["cached_count"] == 1
    assert json.loads(env.llm.call_args.kwargs["user_prompt"])["anchors"] == [B]
    assert env.doc["raw_content"] == "original"


@pytest.mark.parametrize("change", [dict(model_version="other"), dict(target_lang="ja"), dict(anchor_id="b"),
                                    dict(doc_id=str(uuid4())), dict(device_uuid=str(uuid4()))])
def test_cache_key(env, change):
    env.tables[TABLE].append(row(**change))
    assert env.http.post(BATCH, json=BODY, headers=HEADERS).json()["translated_count"] == 1
    assert len(env.tables[TABLE]) == 2


def test_skip(env):
    texts = ["$$\nx=1\n$$", r"\[a+b\]", "```py\nprint(1)\n```", "![fig](a.png)", "123，!!!∑", "  "]
    anchors = [dict(anchor_id=str(i), text=t) for i, t in enumerate(texts)]
    result = env.http.post(BATCH, json=BODY | dict(anchors=anchors)).json()
    assert result["skipped_count"] == len(texts) and all(i["skipped"] for i in result["items"])
    assert [i["translated_text"] for i in result["items"]] == texts
    assert not env.tables[TABLE]
    env.resolve.assert_not_called()
    env.llm.assert_not_called()


@pytest.mark.parametrize("raw,expected", [("oops", ["one", "two"]), ('{"translations":{"a":"ok"}}', ["ok", "one"]),
                                          ('{"translations":{"a":3,"b":" "}}', ["one", "two"])])
def test_fallback(env, raw, expected):
    env.llm.side_effect = [raw, "one" + SECRET, "two"]
    result = env.http.post(BATCH, headers=HEADERS, json=BODY | dict(anchors=[A, B])).json()
    assert [i["translated_text"] for i in result["items"]] == [s.replace("one", "one[REDACTED]") for s in expected]
    assert env.llm.call_count == (2 if expected[0] == "ok" else 3)


@pytest.mark.parametrize("protocol", ["openai_chat", "anthropic_messages"])
def test_byok(env, protocol, caplog):
    headers = HEADERS | {"X-LLM-Protocol": protocol, "X-LLM-Model": "model-" + SECRET}
    env.llm.return_value = json.dumps({"translations": {"a": "translated " + SECRET}})
    response = env.http.post(BATCH, headers=headers, json=BODY)
    assert response.json()["model_version"] == "model-[REDACTED]"
    assert env.llm.call_args.args[0].protocol == protocol
    assert SECRET not in response.text + str(env.tables[TABLE]) + caplog.text
    assert "translated [REDACTED]" in response.text
    assert A["text"] not in caplog.text and "translated" not in caplog.text


@pytest.mark.parametrize("path,body", [(BATCH, BODY), (TEMP, dict(text="hello", target_lang="en"))])
def test_ai_failures(env, path, body):
    assert env.http.post(path, json=body).status_code == 503
    env.resolve.assert_not_called()
    env.llm.side_effect = api.ByokUpstreamError(message=SECRET)
    response = env.http.post(path, headers=HEADERS, json=body)
    assert response.status_code == 502 and response.json() == {"detail": "Translation AI request failed"}
    assert not env.tables[TABLE]
    if path == TEMP:
        env.get_db.assert_not_called()


def test_platform_cache_without_credentials(env, monkeypatch):
    monkeypatch.setattr(api.settings, "qwen_api_key", SECRET)
    assert env.http.post(BATCH, json=BODY).json()["translated_count"] == 1
    assert env.llm.call_args.args[0].model == api.settings.qwen_text_model
    monkeypatch.setattr(api.settings, "qwen_api_key", "")
    assert env.http.post(BATCH, json=BODY).json()["cached_count"] == 1
    env.resolve.assert_called_once()


@pytest.mark.parametrize("status,code", [("pending", 409), ("deleting", 404), ("missing", 404), ("foreign", 404)])
def test_ownership(env, status, code):
    if status == "missing":
        env.tables["documents"].clear()
    elif status == "foreign":
        env.doc["device_uuid"] = str(uuid4())
    else:
        env.doc["parse_status"] = status
    assert env.http.post(BATCH, json=BODY).status_code == code
    if code == 404:
        assert env.http.get(PATH).status_code == env.http.delete(PATH).status_code == 404
    env.resolve.assert_not_called()


@pytest.mark.parametrize("removed", [True, False])
def test_disappears(env, removed):
    def generate(*args, **kwargs):
        if removed:
            env.tables["documents"].clear()
        else:
            env.doc["parse_status"] = "deleting"
        return env.llm.return_value

    env.llm.side_effect = generate
    assert env.http.post(BATCH, json=BODY, headers=HEADERS).status_code == 404
    assert not env.tables[TABLE]


@pytest.mark.parametrize("completed", [0, 1])
def test_delete_before_each_anchor_upsert(env, monkeypatch, completed):
    fetch = api._fetch_owned_doc
    upsert = TranslationQuery.upsert
    attempted = []

    def fetch_during_delete(*args):
        if env.llm.called and len(env.tables[TABLE]) == completed:
            env.tables["documents"].clear()
        return fetch(*args)

    def record_upsert(query, payload, **kwargs):
        attempted.append(payload["anchor_id"])
        return upsert(query, payload, **kwargs)

    monkeypatch.setattr(api, "_fetch_owned_doc", fetch_during_delete)
    monkeypatch.setattr(TranslationQuery, "upsert", record_upsert)
    response = env.http.post(BATCH, headers=HEADERS, json=BODY | dict(anchors=[A, B]))
    assert response.status_code == 404
    assert response.json() == {"detail": "Document not found"}
    assert attempted == ["a"][:completed]
    assert [item["anchor_id"] for item in env.tables[TABLE]] == attempted


def test_latest_and_delete(env):
    foreign = row(device_uuid=str(uuid4()))
    japanese = row(target_lang="ja")
    env.tables[TABLE].extend([row(), row(model_version="new", updated_at="2026-02-01"), japanese, foreign])
    assert [i["model_version"] for i in env.http.get(PATH).json()["items"]] == ["new"]
    assert env.http.delete(PATH, params={"target_lang": "zh-CN"}).json() == {"doc_id": DOC, "deleted": True}
    assert env.tables[TABLE] == [japanese, foreign]
    assert env.http.delete(PATH).status_code == 200
    assert env.tables[TABLE] == [foreign]


def test_document_delete(env):
    other = row(doc_id=str(uuid4()))
    env.tables[TABLE].extend([row(), other, row(target_lang="ja")])
    assert env.http.delete(f"{BASE}/{DOC}").status_code == 200
    assert env.tables[TABLE] == [other]


def test_search_scope(env):
    env.tables[TABLE].append(row())
    for scope in ("", " , "):
        assert env.http.get(SEARCH, params=dict(q="Result", scope_doc_ids=scope)).json()["hits"] == []
    assert env.http.get(SEARCH, params=dict(q=" ")).json() == {"query": "", "hits": []}
    assert env.http.get(SEARCH, params=dict(q="Result", scope_doc_ids="invalid")).status_code == 400
    env.get_db.assert_not_called()


def test_search_scope_limit(env):
    env.tables[TABLE].append(row())
    scope = ",".join([str(uuid4()) for _ in range(499)] + [DOC])
    response = env.http.get(SEARCH, params=dict(q="Result", scope_doc_ids=scope))
    assert response.status_code == 200
    assert response.json()["hits"][0]["doc_id"] == DOC
    response = env.http.get(SEARCH, params=dict(q="Result", scope_doc_ids=f"{uuid4()},{scope}"))
    assert response.status_code == 422
    assert response.json() == {"detail": "scope_doc_ids cannot exceed 500 items"}


def test_search_query_limit(env):
    query = "译" * 500
    env.tables[TABLE].append(row(translated_text=query))
    response = env.http.get(SEARCH, params={"q": query})
    assert response.status_code == 200
    assert response.json()["hits"][0]["doc_id"] == DOC
    assert env.http.get(SEARCH, params={"q": query + "文"}).status_code == 422


def test_search_latest(env):
    other = str(uuid4())
    env.tables["documents"].append(env.doc | dict(id=other))
    env.tables[TABLE].extend([row(), row(model_version="new", updated_at="2026-02-01"),
                              row(doc_id=other, target_lang="ja"), row(device_uuid=str(uuid4()), anchor_id="private")])
    for status in ("pending", "deleting", "foreign"):
        doc = env.doc | dict(id=str(uuid4()), parse_status=status)
        if status == "foreign":
            doc.update(device_uuid=str(uuid4()), parse_status="ready")
        env.tables["documents"].append(doc)
        env.tables[TABLE].append(row(doc_id=doc["id"]))

    def search(**params):
        return env.http.get(SEARCH, params=dict(q=" result ", **params)).json()["hits"]

    hits = search()
    assert [hit["doc_id"] for hit in hits] == [DOC, other]
    assert hits[0]["model_version"] == "new" and hits[0]["matched_excerpt"] == "Result"
    assert search(limit=1) == hits[:1]
    assert search(target_lang="ja") == search(scope_doc_ids=f", {other} ,") == hits[1:]


@pytest.mark.parametrize("query", ["%", "_", "\\"])
def test_literal_excerpt(env, query):
    text = "x" * 300 + "HELLO" + query + "y" * 300
    env.tables[TABLE].extend([row(translated_text=text), row(anchor_id="b", translated_text="helloX")])
    hits = env.http.get(SEARCH, params=dict(q="hello" + query)).json()["hits"]
    assert len(hits) == 1
    excerpt = hits[0]["matched_excerpt"]
    assert len(excerpt) <= 240 and "HELLO" + query in excerpt and excerpt.startswith("…") and excerpt.endswith("…")


def test_ephemeral(env):
    body = dict(text="$$x$$", target_lang="ja")
    assert env.http.post(TEMP, json=body).json()["translated_text"] == body["text"]
    env.llm.assert_not_called()
    env.resolve.assert_not_called()
    env.llm.return_value = " 式 $x$ " + SECRET
    body.update(text="formula $x$", context_snippet="context only")
    response = env.http.post(TEMP, headers=HEADERS, json=body)
    assert response.json()["translated_text"] == "式 $x$ [REDACTED]"
    assert SECRET not in response.text
    prompt = env.llm.call_args.kwargs
    assert "日本語" in prompt["system_prompt"] and "LaTeX" in prompt["system_prompt"]
    assert json.loads(prompt["user_prompt"])["context_snippet"] == body["context_snippet"]
    env.get_db.assert_not_called()


@pytest.mark.parametrize("path,body", [(TEMP, dict(text="x" * 3001, target_lang="ja")),
                                      (BATCH, BODY | dict(anchors=[A] * 9)), (BATCH, BODY | dict(target_lang="fr"))])
def test_validation(env, path, body):
    assert env.http.post(path, json=body).status_code == 422
    env.get_db.assert_not_called()
    env.llm.assert_not_called()


@pytest.mark.parametrize("target_lang,text", [
    ("zh-CN", "这是一个关于知识图谱与检索增强生成的中文段落。"),
    ("zh-CN", "通过参数高效微调技术 LoRA 与 Qwen 可以明显降低显存开销，公式为 $W = W_0 + BA$。"),
    ("en", "This paragraph discusses parameter-efficient fine-tuning with $W_0$ and `torch.nn`."),
    ("ja", "これは自然言語処理の論文を要約するテスト文章です。"),
])
def test_batch_skips_same_language_blocks(env, target_lang, text):
    result = env.http.post(BATCH, headers=HEADERS, json=dict(
        target_lang=target_lang,
        anchors=[dict(anchor_id="same", text=text)],
    )).json()
    assert result["skipped_count"] == 1
    assert result["translated_count"] == 0
    assert result["items"][0]["skipped"] is True
    assert result["items"][0]["translated_text"] == text
    assert not env.tables[TABLE]
    env.resolve.assert_not_called()
    env.llm.assert_not_called()


@pytest.mark.parametrize("target_lang,text", [
    ("zh-CN", "这里引用了一句英文原文：Attention is all you need for sequence modeling tasks."),
    ("en", "This English note quotes 中文结论 inside the paragraph."),
    ("ja", "自然言語処理研究"),
    ("en", "Les modèles génératifs sont très efficaces pour résumé."),
])
def test_batch_translates_mixed_or_non_matching_language_blocks(env, target_lang, text):
    env.llm.return_value = json.dumps({"translations": {"mixed": "translated"}})
    result = env.http.post(BATCH, headers=HEADERS, json=dict(
        target_lang=target_lang,
        anchors=[dict(anchor_id="mixed", text=text)],
    )).json()
    assert result["skipped_count"] == 0
    assert result["translated_count"] == 1
    assert result["items"][0]["skipped"] is False
    env.llm.assert_called_once()
