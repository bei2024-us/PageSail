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

    def test_repairs_single_and_paired_symbols_adjacent_to_sub_sup_tags(self) -> None:
        pdf_text = (
            "The agent 𝜋𝜃 operates under the following system prompt. "
            "from the final consolidated patch 𝑝∗ produced after four levels. "
            "The JSON patch 𝑝∗ produced by Stage 3 is translated."
        )
        markdown = (
            "The agent \ufffd<sub>\ufffd</sub> operates under the following system prompt. "
            "from the final consolidated patch \ufffd<sup>∗</sup> produced after four levels. "
            "The JSON patch \ufffd<sup>∗</sup> produced by Stage 3 is translated."
        )
        repaired = repair_pdf_replacement_chars(
            markdown,
            Path("/nonexistent.pdf"),
            extracted_pdf_text=pdf_text,
        )
        self.assertNotIn("\ufffd", repaired)
        self.assertIn("The agent π<sub>θ</sub> operates under the following", repaired)
        self.assertIn("patch p<sup>∗</sup> produced after four", repaired)
        self.assertIn("patch p<sup>∗</sup> produced by Stage 3", repaired)


if __name__ == "__main__":
    unittest.main()
