import unittest
from pathlib import Path

from app.services.pdf_text_repair_service import repair_pdf_replacement_chars


class PdfTextRepairServiceTest(unittest.TestCase):
    def test_repairs_unicode_math_italic_replacement_chars(self) -> None:
        pdf_text = (
            "directory S = (𝑀, R), where 𝑀 is the root SKILL.md and R contains resources. "
            "We compare against Seq-𝐵=4 and Seq-𝐵=1 baselines. "
            "With 𝑁=128 workers and 𝐾≈70 error lessons, latency drops."
        )
        markdown = (
            "where \ufffd is the root SKILL.md and $\\mathcal{R}$ contains resources. "
            "We compare against Seq-\ufffd=4 and Seq-\ufffd=1 baselines. "
            "With \ufffd=128 workers and \ufffd≈70 error lessons, latency drops."
        )

        repaired = repair_pdf_replacement_chars(
            markdown,
            Path("/nonexistent.pdf"),
            extracted_pdf_text=pdf_text,
        )

        self.assertNotIn("\ufffd", repaired)
        self.assertIn("where M is the root SKILL.md", repaired)
        self.assertIn("Seq-B=4", repaired)
        self.assertIn("Seq-B=1", repaired)
        self.assertIn("With N=128 workers", repaired)
        self.assertIn("K≈70 error lessons", repaired)

    def test_leaves_markdown_unchanged_without_replacement_char(self) -> None:
        markdown = "Clean text without replacement symbols."
        self.assertEqual(
            repair_pdf_replacement_chars(markdown, Path("/nonexistent.pdf")),
            markdown,
        )

    def test_preserves_replacement_char_when_context_is_ambiguous(self) -> None:
        pdf_text = "alpha x beta and alpha y beta"
        markdown = "alpha \ufffd beta"
        repaired = repair_pdf_replacement_chars(
            markdown,
            Path("/nonexistent.pdf"),
            extracted_pdf_text=pdf_text,
        )
        self.assertEqual(repaired, markdown)


if __name__ == "__main__":
    unittest.main()
