import unittest

from app.services.web_content_cleaner_service import (
    is_low_signal_web_title,
    normalize_web_document_title,
)


class WebTitleNormalizationTest(unittest.TestCase):
    def test_removes_markdown_image_and_navigation_noise(self):
        self.assertEqual(
            normalize_web_document_title(
                "![Image 1](https://example.com/logo.png) [跳至主要内容](#main) SQLite",
                "https://sqlite.org/lang.html",
            ),
            "SQLite",
        )

    def test_falls_back_to_host_and_path_for_empty_or_unsafe_title(self):
        self.assertEqual(
            normalize_web_document_title(
                "[](javascript:void(0))",
                "https://developer.android.com/develop/ui",
            ),
            "Android Developers · develop",
        )

    def test_skips_standalone_image_noise(self):
        self.assertEqual(
            normalize_web_document_title("Image 12", "https://sqlite.org/lang.html"),
            "SQLite · lang",
        )

    def test_preserves_intra_word_hyphens_and_splits_spaced_separators(self):
        self.assertEqual(
            normalize_web_document_title(
                "Evo-Memory: Benchmarking LLM Agent Test-time Learning with Self-Evolving Memory",
                "https://arxiv.org/html/2511.20857",
            ),
            "Evo-Memory: Benchmarking LLM Agent Test-time Learning with Self-Evolving Memory",
        )
        self.assertEqual(
            normalize_web_document_title(
                "A-Mem: Agentic Self-Improve - Example Docs | SQLite",
                "https://example.com/a-mem",
            ),
            "A-Mem: Agentic Self-Improve · Example Docs · SQLite",
        )

    def test_is_low_signal_rejects_url_badges_and_broken_prefixes(self):
        self.assertTrue(is_low_signal_web_title(": Automatic “Differentiation” via Text"))
        self.assertTrue(is_low_signal_web_title("[ Code]https://github.com/bingreeky/MemEvolve"))
        self.assertFalse(is_low_signal_web_title("MemEvolve: Meta-Evolution of Agent Memory Systems"))


if __name__ == "__main__":
    unittest.main()
