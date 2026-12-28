"""Cross-language golden parity tests for paragraph_anchors.py and EvidenceRef."""

import pytest
from pydantic import ValidationError

from app.schemas.evidence import EvidenceRef, build_evidence_ref_from_paragraph
from app.services import document_podcast_script, vectorizer_service
from app.services.paragraph_anchors import (
    build_stable_paragraph_ids,
    extract_reader_paragraphs,
    find_paragraph,
    split_markdown_block_segments,
    strip_markdown_for_paragraph_anchor,
)


def test_golden_m04_segments_and_ids_match_frontend():
    markdown = "\n".join(
        [
            "开场 😀",
            "",
            "```python",
            "x = 1",
            "",
            "print(x)",
            "```",
            "",
            "$$",
            "a + b",
            "",
            "= c",
            "$$",
            "",
            "开场 😀",
        ]
    )
    segments = split_markdown_block_segments(markdown)
    assert len(segments) == 4
    expected_ids = ["rvp-016p6na", "rvp-03jhkbz", "rvp-0ywmzi9", "rvp-016p6na-2"]
    assert build_stable_paragraph_ids([strip_markdown_for_paragraph_anchor(s) for s in segments]) == expected_ids
    assert vectorizer_service._build_stable_paragraph_ids(segments) == expected_ids
    assert document_podcast_script.build_stable_paragraph_ids(segments) == expected_ids


def test_golden_math_span_preservation_matches_frontend():
    sample = "公式 $W_0$ 与 $a_i * b_j > c$"
    assert strip_markdown_for_paragraph_anchor(sample) == sample
    assert build_stable_paragraph_ids([sample]) == build_stable_paragraph_ids(
        [strip_markdown_for_paragraph_anchor(sample)]
    )


def test_golden_html_algorithm_block_kept_intact():
    markdown = "\n".join(
        [
            "Before paragraph.",
            "",
            '<div class="mineru-algorithm" style="white-space: pre-wrap;">',
            "Input: D",
            "",
            "Output: S",
            "</div>",
            "",
            "After paragraph.",
        ]
    )
    segments = split_markdown_block_segments(markdown)
    assert len(segments) == 3
    assert segments[0] == "Before paragraph."
    assert "Input: D\n\nOutput: S" in segments[1]
    assert segments[2] == "After paragraph."


def test_extract_reader_paragraphs_title_stripping_rules():
    doc = "# 研究标题\n\n第一段包含 $W_0 + \\Delta W$。\n\n第二段结论。"
    paras = extract_reader_paragraphs(doc, "研究标题", strip_matching_title=True)
    assert len(paras) == 2
    assert paras[0].index == 0
    assert "$W_0 + \\Delta W$" in paras[0].plain_text
    assert find_paragraph(paras, paragraph_id=paras[1].paragraph_id) == paras[1]
    assert find_paragraph(paras, paragraph_index=0) == paras[0]
    assert find_paragraph(paras, paragraph_index=99) is None

    single = extract_reader_paragraphs("# 研究标题", "研究标题", strip_matching_title=True)
    assert len(single) == 1
    assert single[0].plain_text == "研究标题"


def test_evidence_ref_validation_and_factory():
    paras = extract_reader_paragraphs("# T\n\n核心结论在这里。")
    ref = build_evidence_ref_from_paragraph(
        doc_id="doc-1",
        doc_title="T",
        paragraph=paras[0],
        confidence=0.88,
    )
    assert ref.doc_id == "doc-1"
    assert ref.paragraph_id == paras[0].paragraph_id
    assert ref.paragraph_index == 0
    assert ref.source_kind == "document"
    assert ref.confidence == 0.88

    with pytest.raises(ValidationError):
        EvidenceRef(doc_id="doc-1", paragraph_index=-1)
    with pytest.raises(ValidationError):
        EvidenceRef(doc_id="doc-1", confidence=1.5)
    with pytest.raises(ValidationError):
        EvidenceRef(doc_id="")
