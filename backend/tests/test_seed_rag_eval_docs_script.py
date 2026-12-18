import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from scripts import seed_rag_eval_docs


class SeedRagEvalDocsScriptTest(unittest.TestCase):
    def test_load_seed_docs_fixture(self):
        docs = seed_rag_eval_docs.load_seed_docs(seed_rag_eval_docs.DEFAULT_SEED_DOCS_PATH)

        self.assertEqual(len(docs), 10)
        self.assertEqual(docs[0].doc_id, "rag-eval-qwen-provider")
        self.assertIn("Qwen", docs[0].markdown)

    def test_load_seed_docs_rejects_duplicate_doc_id(self):
        fixture = {
            "docs": [
                {
                    "doc_id": "same",
                    "title": "A",
                    "markdown": "# A\n\ncontent",
                    "source_url": "local://a",
                },
                {
                    "doc_id": "same",
                    "title": "B",
                    "markdown": "# B\n\ncontent",
                    "source_url": "local://b",
                },
            ]
        }
        with tempfile.NamedTemporaryFile("w", suffix=".json", encoding="utf-8", delete=False) as tmp:
            import json

            json.dump(fixture, tmp)
            path = Path(tmp.name)

        with self.assertRaisesRegex(ValueError, "Duplicate seed doc_id"):
            seed_rag_eval_docs.load_seed_docs(path)

    @patch("app.services.vectorizer_service.embed_text_batches")
    @patch("app.services.vectorizer_service.get_or_create_collection")
    @patch("app.utils.chroma_client.get_or_create_collection")
    def test_seed_docs_resets_and_upserts_seed_vectors(
        self,
        mock_chroma_get_collection,
        mock_vectorizer_get_collection,
        mock_embed_texts,
    ):
        collection = MagicMock()
        collection.get.return_value = {
            "ids": ["rag-eval-test_chunk_0", "other_chunk_0"],
            "metadatas": [
                {"device_uuid": "device-test", "doc_id": "rag-eval-test"},
                {"device_uuid": "device-test", "doc_id": "other"},
            ],
        }
        collection.count.return_value = 1
        mock_chroma_get_collection.return_value = collection
        mock_vectorizer_get_collection.return_value = collection
        mock_embed_texts.return_value = [(0, [[0.1, 0.2, 0.3]])]

        result = seed_rag_eval_docs.seed_docs(
            docs=(
                seed_rag_eval_docs.RagEvalSeedDoc(
                    doc_id="rag-eval-test",
                    title="Seed Test",
                    markdown="# Seed Test\n\nQwen 向量化测试。",
                    source_url="local://rag_eval/test",
                ),
            ),
            device_uuid="device-test",
            reset=True,
        )

        self.assertEqual(result["docs"], 1)
        self.assertEqual(result["chunks"], 1)
        self.assertEqual(result["deleted_chunks"], 1)
        collection.delete.assert_any_call(ids=["rag-eval-test_chunk_0"])
        collection.upsert.assert_called_once()


if __name__ == "__main__":
    unittest.main()
