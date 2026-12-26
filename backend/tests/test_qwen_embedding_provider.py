import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from app.services import vectorizer_service


class QwenEmbeddingProviderTest(unittest.TestCase):
    def test_embed_texts_uses_qwen_openai_compatible_embeddings(self):
        mock_http_client = MagicMock()
        mock_openai_client = MagicMock()
        mock_openai_client.embeddings.create.return_value = SimpleNamespace(
            data=[
                SimpleNamespace(embedding=[0.1, 0.2]),
                SimpleNamespace(embedding=[0.3, 0.4]),
            ]
        )

        with (
            patch.object(vectorizer_service.settings, "embedding_provider", "qwen"),
            patch.object(vectorizer_service.settings, "qwen_api_key", "test-key"),
            patch.object(vectorizer_service.settings, "qwen_compatible_base_url", "https://example.test/v1"),
            patch.object(vectorizer_service.settings, "qwen_embedding_model", "text-embedding-v4"),
            patch.object(vectorizer_service.settings, "qwen_embedding_dimension", 2048),
            patch.object(vectorizer_service.settings, "ai_trust_env_proxy", False),
            patch.object(vectorizer_service.httpx, "Client", return_value=mock_http_client),
            patch.object(vectorizer_service, "OpenAI", return_value=mock_openai_client) as mock_openai,
        ):
            embeddings = vectorizer_service.embed_texts(["第一段", "第二段"])

        self.assertEqual(embeddings, [[0.1, 0.2], [0.3, 0.4]])
        mock_openai.assert_called_once_with(
            api_key="test-key",
            base_url="https://example.test/v1",
            http_client=mock_http_client,
            max_retries=0,
        )
        mock_openai_client.embeddings.create.assert_called_once()
        create_kwargs = mock_openai_client.embeddings.create.call_args.kwargs
        self.assertEqual(create_kwargs["model"], "text-embedding-v4")
        self.assertEqual(create_kwargs["input"], ["第一段", "第二段"])
        self.assertEqual(create_kwargs["dimensions"], 2048)
        self.assertEqual(create_kwargs["timeout"].connect, 3.0)
        mock_http_client.close.assert_called_once()

    def test_embed_texts_batches_qwen_requests_by_provider_limit(self):
        mock_http_client = MagicMock()
        mock_openai_client = MagicMock()
        calls: list[list[str]] = []

        def fake_create(**kwargs):
            batch = list(kwargs["input"])
            calls.append(batch)
            return SimpleNamespace(
                data=[SimpleNamespace(embedding=[float(len(calls)), float(index)]) for index, _ in enumerate(batch)]
            )

        mock_openai_client.embeddings.create.side_effect = fake_create
        sentences = [f"第{index}段" for index in range(12)]

        with (
            patch.object(vectorizer_service.settings, "embedding_provider", "qwen"),
            patch.object(vectorizer_service.settings, "qwen_api_key", "test-key"),
            patch.object(vectorizer_service.settings, "qwen_compatible_base_url", "https://example.test/v1"),
            patch.object(vectorizer_service.settings, "qwen_embedding_model", "text-embedding-v4"),
            patch.object(vectorizer_service.settings, "qwen_embedding_dimension", 2048),
            patch.object(vectorizer_service.settings, "ai_trust_env_proxy", False),
            patch.object(vectorizer_service.httpx, "Client", return_value=mock_http_client),
            patch.object(vectorizer_service, "OpenAI", return_value=mock_openai_client),
        ):
            embeddings = vectorizer_service.embed_texts(sentences)

        self.assertEqual([len(batch) for batch in calls], [10, 2])
        self.assertEqual(len(embeddings), 12)
        self.assertEqual(embeddings[0], [1.0, 0.0])
        self.assertEqual(embeddings[-1], [2.0, 1.0])
        mock_http_client.close.assert_called_once()

    def test_embed_texts_retries_transient_qwen_timeout(self):
        mock_http_client = MagicMock()
        mock_openai_client = MagicMock()
        mock_openai_client.embeddings.create.side_effect = [
            vectorizer_service.httpx.TimeoutException("Request timed out"),
            SimpleNamespace(data=[SimpleNamespace(embedding=[0.5, 0.6])]),
        ]

        with (
            patch.object(vectorizer_service.settings, "embedding_provider", "qwen"),
            patch.object(vectorizer_service.settings, "qwen_api_key", "test-key"),
            patch.object(vectorizer_service.settings, "qwen_compatible_base_url", "https://example.test/v1"),
            patch.object(vectorizer_service.settings, "qwen_embedding_model", "text-embedding-v4"),
            patch.object(vectorizer_service.settings, "qwen_embedding_dimension", 2048),
            patch.object(vectorizer_service.settings, "qwen_embedding_max_retries", 2),
            patch.object(vectorizer_service.settings, "qwen_embedding_retry_base_delay_sec", 0.0),
            patch.object(vectorizer_service.settings, "ai_trust_env_proxy", False),
            patch.object(vectorizer_service.httpx, "Client", return_value=mock_http_client),
            patch.object(vectorizer_service, "OpenAI", return_value=mock_openai_client),
            patch.object(vectorizer_service.time, "sleep") as mock_sleep,
        ):
            embeddings = vectorizer_service.embed_texts(["会超时的一批"])

        self.assertEqual(embeddings, [[0.5, 0.6]])
        self.assertEqual(mock_openai_client.embeddings.create.call_count, 2)
        mock_sleep.assert_not_called()
        mock_http_client.close.assert_called_once()


if __name__ == "__main__":
    unittest.main()
