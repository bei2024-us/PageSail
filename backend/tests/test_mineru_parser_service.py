import unittest
from unittest.mock import patch

import httpx

from app.services import mineru_parser_service


class _FakeMinerUClient:
    calls = 0
    failures_before_success = 0

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, traceback):
        return False

    def request(self, method: str, url: str, **kwargs) -> httpx.Response:
        del method, url, kwargs
        type(self).calls += 1
        if type(self).calls <= type(self).failures_before_success:
            raise httpx.ConnectError("ssl eof")
        return httpx.Response(200, json={"ok": True}, request=httpx.Request("GET", "https://mineru.example"))


class MinerUParserServiceTest(unittest.TestCase):
    def setUp(self) -> None:
        _FakeMinerUClient.calls = 0
        _FakeMinerUClient.failures_before_success = 0

    def test_request_with_retry_recovers_from_transient_http_error(self) -> None:
        _FakeMinerUClient.failures_before_success = 1

        with (
            patch.object(mineru_parser_service.settings, "mineru_http_max_retries", 2),
            patch.object(mineru_parser_service.settings, "mineru_http_retry_base_delay_sec", 0.0),
            patch.object(mineru_parser_service, "_http_client", return_value=_FakeMinerUClient()),
        ):
            response = mineru_parser_service._request_with_retry(
                "GET",
                "https://mineru.example/result.zip",
                operation="download result zip",
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(_FakeMinerUClient.calls, 2)

    def test_request_with_retry_reports_operation_after_exhaustion(self) -> None:
        _FakeMinerUClient.failures_before_success = 3

        with (
            patch.object(mineru_parser_service.settings, "mineru_http_max_retries", 1),
            patch.object(mineru_parser_service.settings, "mineru_http_retry_base_delay_sec", 0.0),
            patch.object(mineru_parser_service, "_http_client", return_value=_FakeMinerUClient()),
        ):
            with self.assertRaisesRegex(
                mineru_parser_service.MinerUParseError,
                "MinerU request local upload batch request failed after 2 attempts",
            ):
                mineru_parser_service._request_with_retry(
                    "POST",
                    "https://mineru.example/file-urls",
                    operation="request local upload batch",
                )

        self.assertEqual(_FakeMinerUClient.calls, 2)

    def test_extract_title_dehyphenates_wraps_and_skips_latex_or_dates(self) -> None:
        md1 = "# GEPA: REFLECTIVE PROMPT EVOLUTION CAN OUTPER-FORM REINFORCEMENT LEARNING\n\nBody"
        self.assertEqual(
            mineru_parser_service.extract_title_from_markdown(md1, "fallback"),
            "GEPA: REFLECTIVE PROMPT EVOLUTION CAN OUTPERFORM REINFORCEMENT LEARNING",
        )
        md2 = "# EVOPROMPT: CONNECTING LLMS WITH EVOLUTION-ARY ALGORITHMS YIELDS POWERFUL PROMPT OPTI-MIZERS\n\nBody"
        self.assertEqual(
            mineru_parser_service.extract_title_from_markdown(md2, "fallback"),
            "EVOPROMPT: CONNECTING LLMS WITH EVOLUTIONARY ALGORITHMS YIELDS POWERFUL PROMPT OPTIMIZERS",
        )
        md3 = "# A-MEM: SELF-EVOLUTION & EVO-MEMORY TEST-TIME AGENTS\n\nBody"
        self.assertEqual(
            mineru_parser_service.extract_title_from_markdown(md3, "fallback"),
            "A-MEM: SELF-EVOLUTION & EVO-MEMORY TEST-TIME AGENTS",
        )
        md4 = "\\reportnumber\nAugust 24, 2026\n# Real Paper Title\n\nBody"
        self.assertEqual(
            mineru_parser_service.extract_title_from_markdown(md4, "fallback"),
            "Real Paper Title",
        )
        md5 = (
            "\\checkdata\n\n"
            "[   Code]https://github.com/bingreeky/MemEvolve\n\n"
            "# MemEvolve: Meta-Evolution of Agent Memory Systems\n\n"
            "August 24, 2026\n\nAbstract"
        )
        self.assertEqual(
            mineru_parser_service.extract_title_from_markdown(md5, "fallback"),
            "MemEvolve: Meta-Evolution of Agent Memory Systems",
        )
        md6 = ": Broken Leading Punctuation\n\n# Proper Heading After Broken Line\n\nBody"
        self.assertEqual(
            mineru_parser_service.extract_title_from_markdown(md6, "fallback"),
            "Proper Heading After Broken Line",
        )


if __name__ == "__main__":
    unittest.main()
