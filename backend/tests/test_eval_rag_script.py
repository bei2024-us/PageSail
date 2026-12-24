import io
import json
from collections import Counter
from contextlib import redirect_stdout
from dataclasses import replace
from unittest.mock import patch
import tempfile
import unittest
from pathlib import Path

from scripts import eval_rag


class EvalRagScriptTest(unittest.TestCase):
    def test_load_cases_and_summarize_fixture(self):
        cases = eval_rag.load_cases(eval_rag.DEFAULT_CASES_PATH)
        summary = eval_rag.summarize_cases(cases)

        self.assertGreaterEqual(summary["total"], 8)
        self.assertIn("markdown", summary["by_type"])
        self.assertIn("web_ready", summary["by_type"])
        self.assertEqual(summary["evidence_evaluable"], summary["total"])

    def test_evaluate_response_computes_recall_and_evidence_hit(self):
        case = eval_rag.RagEvalCase(
            id="case-1",
            query="如何同步向量？",
            source_type="rag",
            difficulty="medium",
            top_k=3,
            expected_doc_ids=("doc-target",),
            evidence_keywords=("doc_ids", "向量"),
        )
        result = eval_rag.evaluate_response(
            case,
            {
                "hits": [
                    {
                        "doc_id": "doc-target",
                        "chunk_id": "chunk-1",
                        "content": "pull-delta 可以通过 doc_ids 定向同步向量。",
                    }
                ],
                "trace": {"latency_ms": 12},
            },
        )

        self.assertTrue(result.recall_hit)
        self.assertTrue(result.evidence_hit)
        self.assertEqual(result.matched_keywords, ("doc_ids", "向量"))
        self.assertEqual(result.latency_ms, 12)

    def test_compute_metrics_skips_recall_when_expected_doc_ids_are_absent(self):
        case = eval_rag.RagEvalCase(
            id="case-2",
            query="Reader QA 是什么？",
            source_type="reader_qa",
            difficulty="easy",
            top_k=3,
            expected_doc_ids=(),
            evidence_keywords=("SSE",),
        )
        result = eval_rag.evaluate_response(
            case,
            {
                "hits": [
                    {
                        "doc_id": "doc-reader",
                        "chunk_id": "chunk-2",
                        "content": "Reader QA 通过 SSE 流式返回 delta。",
                    }
                ],
            },
            fallback_latency_ms=30,
        )
        metrics = eval_rag.compute_metrics((result,))

        self.assertEqual(metrics["recall_evaluable"], 0)
        self.assertIsNone(metrics["recall_at_k"])
        self.assertEqual(metrics["evidence_evaluable"], 1)
        self.assertEqual(metrics["evidence_hit_at_k"], 1.0)
        self.assertEqual(metrics["avg_latency_ms"], 30)

    def test_build_markdown_report_lists_missed_cases(self):
        case = eval_rag.RagEvalCase(
            id="case-3",
            query="网页质量如何治理？",
            source_type="web_degraded",
            difficulty="medium",
            top_k=3,
            expected_doc_ids=("doc-web",),
            evidence_keywords=("degraded",),
        )
        result = eval_rag.evaluate_response(case, {"hits": []}, fallback_latency_ms=5)
        report = eval_rag.build_markdown_report((result,), device_uuid="device-test")

        self.assertIn("Recall@K", report)
        self.assertIn("Failed Or Missed Cases", report)
        self.assertIn("case-3", report)

    def test_trace_thresholds_add_warnings(self):
        case = eval_rag.RagEvalCase(
            id="case-4",
            query="trace 如何验收？",
            source_type="rag",
            difficulty="medium",
            top_k=3,
            expected_doc_ids=("doc-trace",),
            evidence_keywords=("trace",),
        )
        result = eval_rag.evaluate_response(
            case,
            {
                "hits": [],
                "trace": {
                    "latency_ms": 1800,
                    "candidate_count": 0,
                    "returned_count": 0,
                    "rerank_enabled": True,
                    "rerank_applied": False,
                },
            },
            thresholds=eval_rag.TraceThresholds(
                max_latency_ms=1000,
                min_candidate_count=1,
                min_returned_count=1,
                require_rerank_applied=True,
            ),
        )

        self.assertIn("latency_ms 1800 > 1000", result.trace_warnings)
        self.assertIn("candidate_count 0 < 1", result.trace_warnings)
        self.assertIn("returned_count 0 < 1", result.trace_warnings)

    def test_build_rerank_comparison_report_summarizes_both_modes(self):
        case = eval_rag.RagEvalCase(
            id="case-5",
            query="rerank 对照怎么做？",
            source_type="rag",
            difficulty="medium",
            top_k=3,
            expected_doc_ids=("doc-rerank",),
            evidence_keywords=("rerank",),
        )
        off = eval_rag.evaluate_response(
            case,
            {
                "hits": [{"doc_id": "doc-rerank", "chunk_id": "chunk-off", "content": "rerank off"}],
                "trace": {"latency_ms": 10, "candidate_count": 3, "returned_count": 1},
            },
        )
        on = eval_rag.evaluate_response(
            case,
            {
                "hits": [{"doc_id": "doc-rerank", "chunk_id": "chunk-on", "content": "rerank on"}],
                "trace": {
                    "latency_ms": 12,
                    "candidate_count": 3,
                    "returned_count": 1,
                    "rerank_applied": True,
                },
            },
        )
        report = eval_rag.build_rerank_comparison_report((off,), (on,), device_uuid="device-test")

        self.assertIn("RAG Rerank Comparison Report", report)
        self.assertIn("rerank off", report)
        self.assertIn("rerank on", report)
        self.assertIn("case-5", report)

    def test_dry_run_main_accepts_temp_fixture(self):
        fixture = {
            "default_top_k": 3,
            "cases": [
                {
                    "id": "case-temp",
                    "query": "测试问题",
                    "source_type": "text",
                    "difficulty": "easy",
                    "evidence_keywords": ["测试"],
                }
            ],
        }
        with tempfile.NamedTemporaryFile("w", suffix=".json", encoding="utf-8", delete=False) as tmp:
            import json

            json.dump(fixture, tmp)
            path = Path(tmp.name)

        self.assertEqual(eval_rag.main(["--cases", str(path), "--dry-run"]), 0)

    def test_latency_delta_pct_computes_relative_change(self):
        self.assertEqual(eval_rag._latency_delta_pct(100.0, 200.0), 100.0)
        self.assertEqual(
            eval_rag._latency_delta_pct(296.40, 570.0),
            (570.0 - 296.40) / 296.40 * 100.0,
        )
        self.assertIsNone(eval_rag._latency_delta_pct(0, 100.0))
        self.assertIsNone(eval_rag._latency_delta_pct(None, 100.0))

    def test_rerank_recommendation_uses_real_latency_pct_not_hardcoded(self):
        disabled = {"recall_at_k": 1.0, "evidence_hit_at_k": 1.0, "avg_latency_ms": 100.0}
        enabled = {"recall_at_k": 1.0, "evidence_hit_at_k": 1.0, "avg_latency_ms": 200.0}
        text = eval_rag._rerank_recommendation(disabled, enabled)

        # 真实百分比（100→200 = +100.0%），不再硬编码「超过 30%」
        self.assertIn("+100.0%", text)
        self.assertNotIn("超过 30%", text)
        # 天花板集（baseline 满分）必须显式提示质量增益不可观测
        self.assertIn("天花板集", text)
        self.assertIn("质量持平", text)

    def test_rerank_recommendation_latency_pct_tracks_input(self):
        disabled = {"recall_at_k": 1.0, "evidence_hit_at_k": 1.0, "avg_latency_ms": 296.40}
        enabled = {"recall_at_k": 1.0, "evidence_hit_at_k": 1.0, "avg_latency_ms": 570.0}
        text = eval_rag._rerank_recommendation(disabled, enabled)

        # (570-296.40)/296.40 ≈ +92.3%，证明是按输入计算而非写死
        self.assertIn("92.3%", text)
        self.assertNotIn("超过 30%", text)

    def test_rerank_recommendation_skips_ceiling_note_when_not_full(self):
        disabled = {"recall_at_k": 0.8, "evidence_hit_at_k": 0.9, "avg_latency_ms": 100.0}
        enabled = {"recall_at_k": 0.8, "evidence_hit_at_k": 0.9, "avg_latency_ms": 110.0}
        text = eval_rag._rerank_recommendation(disabled, enabled)

        self.assertNotIn("天花板集", text)
        self.assertIn("+10.0%", text)


class GoldenEvalTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.path = eval_rag.DEFAULT_CASES_PATH.with_name("golden_eval_cases.json")
        cls.fixture = eval_rag.load_fixture(cls.path)
        cls.directory = cls.path.parent / cls.fixture.docs_dir
        cls.b01 = next(c for c in cls.fixture.cases if c.id == "golden-b01-peft-en-to-zh")
        cls.negative = next(c for c in cls.fixture.cases if c.should_abstain)

    def test_original_corpus_and_labels(self):
        verified = eval_rag.validate_fixture_docs(self.fixture, self.path)
        docs = json.loads((self.directory / "manifest.json").read_text())["docs"]
        self.assertEqual(len(docs), 8)
        self.assertEqual({d["filename"] for d in docs}, {p.name for p in self.directory.glob("*.md")})
        texts = {}
        for doc in docs:
            path = self.directory / doc["filename"]
            self.assertGreaterEqual(path.stat().st_size, 5 * 1024)
            text = path.read_text().casefold()
            texts[doc["doc_id"]] = text
            self.assertTrue(doc["anchors"])
            for anchor in doc["anchors"]:
                self.assertIn(anchor.casefold(), text)
        self.assertEqual(verified["docs_verified"], 8)
        self.assertGreaterEqual(verified["total_corpus_bytes"], 65 * 1024)
        self.assertEqual(verified["total_corpus_bytes"], sum(p.stat().st_size for p in self.directory.glob("*.md")))
        self.assertNotIn("peft", texts["golden-zh-peft-lecture"])
        self.assertNotRegex(texts["golden-transcript-lecture"], r"(?m)^#")
        self.assertEqual(self.fixture.version, 2)
        self.assertEqual(len(self.fixture.cases), 30)
        self.assertEqual(Counter(c.category for c in self.fixture.cases), {
            "cross_lingual": 7, "synonym_paraphrase": 6, "formula_table_code": 6,
            "distractor_discrimination": 5, "negative_abstention": 6,
        })
        self.assertEqual(len(self.fixture.confirmed_terms), 6)
        for term in self.fixture.confirmed_terms:
            self.assertIn(f"{term.left} = {term.right}".casefold(), texts[term.source_doc_id])
        for c in self.fixture.cases:
            with self.subTest(case=c.id):
                entries = dict(c.entry_queries)
                self.assertEqual(set(entries), {"shelf_term", "shelf_natural", "reader_context"})
                self.assertTrue(all(q.strip() for q in entries.values()))
                self.assertEqual(c.should_abstain, c.category == "negative_abstention")
                for field in (c.expected_doc_ids, c.expected_anchors, c.required_fact_phrases, c.evidence_keywords):
                    self.assertEqual(bool(field), not c.should_abstain)
                if c.category == "distractor_discrimination":
                    self.assertTrue(c.forbidden_doc_ids)
                for phrase in c.expected_anchors + c.required_fact_phrases:
                    self.assertTrue(any(phrase.casefold() in texts[key] for key in c.expected_doc_ids))
                for key in c.forbidden_doc_ids:
                    for fact in c.required_fact_phrases:
                        self.assertNotIn(fact.casefold(), texts[key])

    def test_invalid_corpus_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture = replace(self.fixture, docs_dir=".", confirmed_terms=(), cases=(self.b01,))
            doc = dict(doc_id=self.b01.expected_doc_ids[0], filename="sample.md", anchors=["Title"])
            def check():
                return eval_rag.validate_fixture_docs(fixture, root / "cases.json")

            with self.assertRaises(ValueError):
                check()
            (root / "manifest.json").write_text(json.dumps({"docs": [doc]}))
            with self.assertRaises(ValueError):
                check()
            body = " ".join(self.b01.expected_anchors + self.b01.required_fact_phrases)
            for bad in ("  ", body, "Title " + self.b01.expected_anchors[0], "Title " + " ".join(self.b01.required_fact_phrases)):
                (root / "sample.md").write_text(bad)
                with self.assertRaises(ValueError):
                    check()
            (root / "sample.md").write_text("Title " + body)
            self.assertEqual(check()["docs_verified"], 1)
            fixture = replace(fixture, cases=(replace(self.b01, expected_doc_ids=("other",)),))
            with self.assertRaises(ValueError):
                check()

    def test_target_only_and_forbidden(self):
        case = replace(self.b01, forbidden_doc_ids=("bad",))
        first, second = case.required_fact_phrases
        target = {"doc_id": case.expected_doc_ids[0], "content": first}
        other = {"doc_id": "bad", "content": second, "heading": case.expected_anchors[0]}
        leak = eval_rag.evaluate_response(case, {"hits": [target, other]})
        self.assertTrue(leak.recall_hit)
        self.assertFalse(leak.anchor_hit)
        self.assertFalse(leak.fact_hit)
        self.assertEqual(leak.matched_fact_phrases, (first,))
        self.assertFalse(leak.strict_pass)
        good = dict(other, doc_id=target["doc_id"])
        passed = eval_rag.evaluate_response(case, {"hits": [target, good]})
        self.assertTrue(passed.anchor_hit and passed.fact_hit and passed.strict_pass)
        blocked = eval_rag.evaluate_response(case, {"hits": [target, good, other]})
        self.assertTrue(blocked.forbidden_hit and blocked.fact_hit)
        self.assertFalse(blocked.strict_pass)

    def test_same_document_wrong_passage_cannot_pass_on_substring(self):
        case = next(c for c in self.fixture.cases if c.id == "golden-revocable")
        hit = {"doc_id": case.expected_doc_ids[0], "content": "旧版练习合同写的是不可撤销的长期授权"}
        row = eval_rag.evaluate_response(case, {"hits": [hit]})
        self.assertTrue(row.evidence_hit)
        self.assertFalse(row.strict_pass)

    @patch.object(eval_rag, "call_inline_rag_with_testclient", return_value={"error": "unavailable"})
    def test_missing_hits_is_not_a_successful_abstention(self, call):
        rows = eval_rag.run_evaluation((self.negative,), device_uuid="test", api_base_url=None, timeout=1)
        self.assertFalse(rows[0].ok)
        self.assertIsNone(rows[0].abstention_pass)
        self.assertIsNone(eval_rag.compute_metrics(rows)["false_positive_rate"])

    @patch.object(eval_rag, "call_inline_rag_with_testclient")
    def test_malformed_hits_are_errors_not_abstentions(self, call):
        for hits in ([None], "invalid", [{}, "bad"]):
            with self.subTest(hits=hits):
                call.return_value = {"hits": hits}
                rows = eval_rag.run_evaluation((self.negative,), device_uuid="test", api_base_url=None, timeout=1)
                self.assertFalse(rows[0].ok)
                self.assertEqual(rows[0].error, "Malformed hits payload: expected list of objects")
                self.assertIsNone(rows[0].abstention_pass)
                self.assertIsNone(eval_rag.compute_metrics(rows)["false_positive_rate"])

    def test_anchor_fields_and_id_boundaries(self):
        case = replace(self.b01, expected_anchors=("P-1",), required_fact_phrases=("Fact",))
        hit = dict(doc_id=case.expected_doc_ids[0], content="a FACT", chunk_id="p-10")
        self.assertFalse(eval_rag.evaluate_response(case, {"hits": [hit]}).strict_pass)
        for key in ("chunk_id", "anchor_id", "stable_paragraph_id", "parent_chunk_id", "section_title", "heading", "content"):
            value = "title > p-1 fact" if key in ("content", "heading", "section_title") else "p-1"
            self.assertTrue(eval_rag.evaluate_response(case, {"hits": [{**hit, key: value}]}).strict_pass, key)

    def test_rank_and_mrr_include_misses_not_errors_or_negatives(self):
        hit = eval_rag.evaluate_response(self.b01, {"hits": [{}, {"doc_id": self.b01.expected_doc_ids[0]}]})
        miss = eval_rag.evaluate_response(self.b01, {"hits": []})
        self.assertEqual(hit.top_hit_rank, 2)
        self.assertIsNone(miss.top_hit_rank)
        metrics = eval_rag.compute_metrics((hit, miss, eval_rag.build_error_result(self.b01, "offline"),
                                            eval_rag.evaluate_response(self.negative, {"hits": []})))
        self.assertEqual(metrics["mrr"], 0.25)
        self.assertEqual(metrics["strict_evaluable"], 3)
        self.assertEqual(metrics["strict_pass_rate"], 0.3333)
        self.assertEqual(metrics["by_category"]["cross_lingual"]["fact_evaluable"], 2)
        self.assertEqual(metrics["anchor_hit_at_k"], 0)

    def test_abstention_and_false_positives(self):
        ok = eval_rag.evaluate_response(self.negative, {
            "hits": [], "trace": {"candidate_count": 0, "returned_count": 0, "latency_ms": 2000},
        }, thresholds=eval_rag.TraceThresholds())
        self.assertTrue(ok.strict_pass and ok.abstention_pass)
        self.assertEqual(ok.trace_warnings, ("latency_ms 2000 > 1500",))
        bad = eval_rag.evaluate_response(self.negative, {"hits": [{"doc_id": "a"}, {"doc_id": "b"}]})
        self.assertFalse(bad.strict_pass)
        self.assertFalse(bad.abstention_pass)
        metrics = eval_rag.compute_metrics((ok, bad, eval_rag.build_error_result(self.negative, "timeout")))
        self.assertEqual(metrics["false_positive_count"], 1)
        self.assertEqual(metrics["false_positive_rate"], 0.5)
        self.assertEqual(metrics["abstention_rate"], 0.5)
        self.assertIsNone(metrics["mrr"])

    def test_entry_queries_and_literal_terms(self):
        terms = self.fixture.confirmed_terms
        self.assertEqual(self.b01.query, "PEFT")
        for entry, query in self.b01.entry_queries:
            self.assertEqual(eval_rag.resolve_case_query(self.b01, entry_mode=entry, confirmed_terms=terms), (query, ()))
            self.assertEqual(eval_rag.resolve_case_query(self.b01, entry_mode=entry, terms_mode="with_terms",
                                                        confirmed_terms=terms), (query + " 参数高效微调", ("参数高效微调",)))
        for query, expected in [("XPEFT1", ()), ("PEFT_x", ()), ("(peft)", ("参数高效微调",)),
                                ("参数高效微调旨在", ("PEFT",)), ("PEFT 参数高效微调", ())]:
            _, additions = eval_rag.resolve_case_query(replace(self.b01, query=query, entry_queries=()),
                entry_mode="shelf_term", terms_mode="with_terms", confirmed_terms=terms)
            self.assertEqual(additions, expected)

    @patch.object(eval_rag.httpx, "Client")
    def test_http_payload_and_matrix_report(self, client):
        post = client.return_value.__enter__.return_value.post
        post.return_value.json.return_value = {"hits": []}
        case = replace(self.b01, scope_doc_ids=(), exclude_doc_id="old")
        rows = []
        for mode in ("without_terms", "with_terms"):
            rows.extend(eval_rag.run_evaluation((case,), device_uuid="test", timeout=1, api_base_url="http://offline",
                        entry_mode="shelf_term", terms_mode=mode, confirmed_terms=self.fixture.confirmed_terms))
        self.assertEqual(post.call_args_list[0].kwargs["json"]["current_text"], "PEFT")
        self.assertEqual(post.call_args.kwargs["json"], dict(current_text="PEFT 参数高效微调", top_k=3,
                                                              scope_doc_ids=[], exclude_doc_id="old"))
        report = eval_rag.build_matrix_markdown_report(tuple(rows), device_uuid="test")
        raw, expanded = report.split("## shelf_term / with_terms")
        self.assertIn("## shelf_term / without_terms", raw)
        self.assertNotIn("PEFT 参数高效微调", raw)
        self.assertIn("PEFT 参数高效微调", expanded)
        for section in (raw, expanded):
            self.assertIn(case.id, section)

    @patch.object(eval_rag, "run_evaluation", side_effect=AssertionError("unexpected request"))
    def test_dry_runs(self, run):
        for path in (self.path, eval_rag.DEFAULT_CASES_PATH):
            output = io.StringIO()
            with redirect_stdout(output):
                self.assertEqual(eval_rag.main(["--cases", str(path), "--entry-mode", "all", "--terms-mode", "both", "--dry-run"]), 0)
            self.assertIn("[DRY_RUN] total=", output.getvalue())
            if path == self.path:
                self.assertIn("[DRY_RUN] docs_verified=8", output.getvalue())
                self.assertIn("[DRY_RUN] negative_cases=6", output.getvalue())
        run.assert_not_called()

    @patch.object(eval_rag, "call_inline_rag_with_testclient", return_value={"hits": []})
    def test_matrix_cli_offline(self, call):
        with tempfile.TemporaryDirectory() as tmp, redirect_stdout(io.StringIO()):
            report = Path(tmp) / "test.md"
            args = ["--cases", str(self.path), "--entry-mode", "all", "--terms-mode", "both", "--limit", "1"]
            self.assertEqual(eval_rag.main([*args, "--report", str(report)]), 0)
            self.assertEqual(call.call_count, 6)
            self.assertEqual(call.call_args_list[1].kwargs["effective_query"], "PEFT 参数高效微调")
            self.assertEqual(report.read_text().count("## Judgments:"), 6)
            call.reset_mock()
            self.assertEqual(eval_rag.main([*args, "--compare-rerank", "--comparison-report", str(report)]), 0)
            self.assertEqual(call.call_count, 12)
            self.assertEqual(report.read_text().count("RAG Rerank Comparison Report"), 6)
            self.assertEqual(report.read_text().count("Strict | False positives"), 6)


if __name__ == "__main__":
    unittest.main()
