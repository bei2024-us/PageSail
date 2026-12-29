"""WA-Q4 回归测试：租户作用域客户端强制多租户隔离。

复现的问题：业务查询若漏写 `.eq("device_uuid", ...)`，会读到/写到别的设备的数据。
作用域客户端把设备过滤变成结构性强制——即便业务层完全不写设备过滤，也不会跨租户。
"""

import unittest

from app.core.scoped_db import TENANT_TABLES, scoped_client


_DEV_A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
_DEV_B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"


class _FakeResult:
    def __init__(self, data):
        self.data = data


class _FakeBuilder:
    """最小可用的 PostgREST 风格构造器，execute 时按 eq/in 过滤，能体现跨租户隔离。"""

    def __init__(self, db, table):
        self._db = db
        self._table = table
        self._op = None
        self._payload = None
        self._eq = []
        self._in = []

    def select(self, *_a, **_k):
        self._op = "select"
        return self

    def insert(self, payload, *_a, **_k):
        self._op = "insert"
        self._payload = payload
        return self

    def update(self, payload, *_a, **_k):
        self._op = "update"
        self._payload = payload
        return self

    def delete(self, *_a, **_k):
        self._op = "delete"
        return self

    def eq(self, column, value):
        self._eq.append((column, value))
        return self

    def in_(self, column, values):
        self._in.append((column, list(values)))
        return self

    def order(self, *_a, **_k):
        return self

    def limit(self, *_a, **_k):
        return self

    def _match(self, row):
        if any(str(row.get(c)) != str(v) for c, v in self._eq):
            return False
        if any(row.get(c) not in vals for c, vals in self._in):
            return False
        return True

    def execute(self):
        rows = self._db.tables.setdefault(self._table, [])
        if self._op == "select":
            return _FakeResult([dict(r) for r in rows if self._match(r)])
        if self._op == "insert":
            payloads = self._payload if isinstance(self._payload, list) else [self._payload]
            inserted = [dict(p) for p in payloads]
            rows.extend(inserted)
            return _FakeResult([dict(p) for p in inserted])
        if self._op == "update":
            updated = []
            for r in rows:
                if self._match(r):
                    r.update(self._payload)
                    updated.append(dict(r))
            return _FakeResult(updated)
        if self._op == "delete":
            removed = [dict(r) for r in rows if self._match(r)]
            self._db.tables[self._table] = [r for r in rows if not self._match(r)]
            return _FakeResult(removed)
        return _FakeResult([])


class _FakeDB:
    def __init__(self, seed=None):
        self.tables = {k: [dict(r) for r in v] for k, v in (seed or {}).items()}

    def table(self, name):
        return _FakeBuilder(self, name)


def _seeded_docs():
    return _FakeDB(
        {
            "documents": [
                {"id": "d1", "device_uuid": _DEV_A, "title": "A1"},
                {"id": "d2", "device_uuid": _DEV_B, "title": "B1"},
            ]
        }
    )


class ScopedClientIsolationTest(unittest.TestCase):
    def test_select_isolates_by_device_even_without_manual_filter(self):
        db = _seeded_docs()
        client = scoped_client(db, _DEV_A)
        # 故意不写任何设备过滤——作用域客户端必须自动加上。
        rows = client.table("documents").select("*").execute().data
        self.assertEqual({r["title"] for r in rows}, {"A1"})
        self.assertNotIn("B1", {r["title"] for r in rows})

    def test_select_with_id_cannot_reach_other_tenant_row(self):
        db = _seeded_docs()
        client = scoped_client(db, _DEV_A)
        # 即便按 id 精确查 B 的文档，设备作用域也让它查不到。
        rows = client.table("documents").select("*").eq("id", "d2").execute().data
        self.assertEqual(rows, [])

    def test_insert_injects_device_uuid_when_missing(self):
        db = _FakeDB({"documents": []})
        client = scoped_client(db, _DEV_A)
        client.table("documents").insert({"id": "d9", "title": "new"}).execute()
        self.assertEqual(db.tables["documents"][0]["device_uuid"], _DEV_A)

    def test_insert_cannot_spoof_another_tenant(self):
        db = _FakeDB({"documents": []})
        client = scoped_client(db, _DEV_A)
        # 即使 payload 声称属于 B，也会被强制改写为当前设备 A。
        client.table("documents").insert({"id": "d9", "device_uuid": _DEV_B, "title": "x"}).execute()
        self.assertEqual(db.tables["documents"][0]["device_uuid"], _DEV_A)

    def test_update_cannot_touch_other_tenant_row(self):
        db = _seeded_docs()
        client = scoped_client(db, _DEV_A)
        result = client.table("documents").update({"title": "hacked"}).eq("id", "d2").execute()
        self.assertEqual(result.data, [])  # 未命中 B 的行
        b_row = next(r for r in db.tables["documents"] if r["id"] == "d2")
        self.assertEqual(b_row["title"], "B1")  # B 的数据原封不动

    def test_delete_cannot_touch_other_tenant_row(self):
        db = _seeded_docs()
        client = scoped_client(db, _DEV_A)
        removed = client.table("documents").delete().eq("id", "d2").execute()
        self.assertEqual(removed.data, [])
        self.assertTrue(any(r["id"] == "d2" for r in db.tables["documents"]))

    def test_non_tenant_table_passthrough_no_injection(self):
        db = _FakeDB({"some_other_table": []})
        client = scoped_client(db, _DEV_A)
        client.table("some_other_table").insert({"id": 1}).execute()
        self.assertNotIn("device_uuid", db.tables["some_other_table"][0])

    def test_empty_or_missing_device_uuid_rejected(self):
        with self.assertRaises(ValueError):
            scoped_client(_FakeDB(), "")
        with self.assertRaises(ValueError):
            scoped_client(_FakeDB(), None)
        with self.assertRaises(ValueError):
            scoped_client(_FakeDB(), "   ")

    def test_learning_memories_injects_and_filters_device(self):
        db = _FakeDB({"learning_memories": [{"id": "other", "device_uuid": _DEV_B}]})
        client = scoped_client(db, _DEV_A)
        client.table("learning_memories").insert({"id": "mine", "memory_type": "note"}).execute()
        rows = client.table("learning_memories").select("*").execute().data
        self.assertEqual(rows, [{"id": "mine", "memory_type": "note", "device_uuid": _DEV_A}])

    def test_tenant_tables_align_with_device_scoped_schema(self):
        # 与 migrations 001/002/005/011/012/018/019/024/025/026 中含 device_uuid 的表对齐。
        self.assertEqual(
            set(TENANT_TABLES),
            {
                "documents",
                "mind_sync_archives",
                "document_podcasts",
                "pending_object_deletions",
                "background_jobs",
                "document_study_guides",
                "document_translations",
                "handwritten_index_cards",
                "learning_memories",
                "memory_links",
                "document_digests",
                "podcast_episodes",
                "podcast_segments",
                "podcast_audio_assets",
                "knowledge_nodes",
                "knowledge_aliases",
                "knowledge_mentions",
                "knowledge_edges",
                "knowledge_evidence",
            },
        )


if __name__ == "__main__":
    unittest.main()
