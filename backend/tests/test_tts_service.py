import unittest
from pathlib import Path
from unittest.mock import patch

from app.services import tts_service
from app.services.tts_service import (
    _build_qwen_tts_payload,
    _qwen_tts_length,
    _resolve_tts_speed,
    _split_text_for_tts,
)


class TtsServiceTest(unittest.TestCase):
    def test_resolve_tts_speed_maps_supported_rates(self):
        self.assertEqual(_resolve_tts_speed("slow"), 0.85)
        self.assertEqual(_resolve_tts_speed("normal"), 1.0)
        self.assertEqual(_resolve_tts_speed("fast"), 1.15)
        self.assertEqual(_resolve_tts_speed("unknown"), 1.0)
        self.assertEqual(_resolve_tts_speed(None), 1.0)

    def test_flash_payload_uses_validated_voice_and_language(self):
        payload = _build_qwen_tts_payload(
            text="测试播客语音",
            voice="Ethan",
            speech_rate="fast",
        )

        self.assertEqual(payload["input"]["text"], "测试播客语音")
        self.assertEqual(payload["input"]["voice"], "Ethan")
        self.assertEqual(payload["input"]["language_type"], "Chinese")
        self.assertNotIn("speed", payload["input"])

    def test_qwen_tts_length_counts_han_as_two(self):
        # 实测单位：汉字=2，标点/字母/数字=1（与官方 instructions 计长规则一致）。
        self.assertEqual(_qwen_tts_length("字"), 2)
        self.assertEqual(_qwen_tts_length("ab1,"), 4)
        self.assertEqual(_qwen_tts_length("你好。"), 5)  # 2 + 2 + 1
        self.assertEqual(_qwen_tts_length("字" * 300), 600)  # 实测通过的边界

    def test_split_keeps_within_limit_text_as_single_chunk(self):
        # 300 汉字 = 600 单位，正好不超 → 单块，不分。
        text = "字" * 300
        self.assertEqual(_split_text_for_tts(text, 600), [text])

    def test_split_merges_sentences_and_stays_within_limit(self):
        # 每句 100 汉字 + 句号 = 201 单位；4 句 = 804 单位，上限 600 → 应分块。
        sentence = "字" * 100 + "。"
        text = sentence * 4
        chunks = _split_text_for_tts(text, 600)
        self.assertGreater(len(chunks), 1)
        for chunk in chunks:
            self.assertLessEqual(_qwen_tts_length(chunk), 600)
        # 关键：分句不丢内容，拼回与原文一致。
        self.assertEqual("".join(chunks), text)

    def test_split_hard_splits_delimiter_free_run(self):
        # 无标点超长串（700 汉字 = 1400 单位）仍按计长硬切，每块 ≤ 上限且不丢字。
        text = "字" * 700
        chunks = _split_text_for_tts(text, 600)
        self.assertTrue(all(_qwen_tts_length(chunk) <= 600 for chunk in chunks))
        self.assertEqual("".join(chunks), text)


    def test_segment_failure_logs_and_falls_back_to_single_voice(self):
        # WC-Q1：多段合成失败时记录原始异常并回退整段合成（不再静默降级）。
        seq = [RuntimeError("segment synth boom"), (Path("/tmp/nonexistent-wcq1.wav"), "wav")]

        def fake_gen(*_args, **_kwargs):
            item = seq.pop(0)
            if isinstance(item, Exception):
                raise item
            return item

        with patch.object(tts_service, "_gen_audio_file_qwen", side_effect=fake_gen), patch(
            "app.utils.oss_client.upload_file", return_value="https://oss.example.com/fallback.wav"
        ), patch.object(tts_service.logger, "exception") as mock_log:
            url = tts_service.synthesize_podcast_to_oss(
                "主持人A：第一段内容。\n主持人B：第二段内容。",
                "device-wcq1",
            )

        self.assertEqual(url, "https://oss.example.com/fallback.wav")
        mock_log.assert_called()  # 降级被记录，不再静默

    def test_split_dialogue_keeps_inline_host_label_in_content(self):
        # WB-Q5：换行分隔说话人；正文内联出现“主持人A：”不再被误切为新段。
        script = "主持人A：本文讨论了“主持人A：”这种称呼的来源与用法。\n主持人B：确实很有意思。"
        segments = tts_service._split_dialogue_script(script)
        self.assertEqual(len(segments), 2)
        self.assertEqual(segments[0][0], "A")
        self.assertIn("这种称呼的来源", segments[0][1])
        self.assertEqual(segments[1][0], "B")


if __name__ == "__main__":
    unittest.main()
