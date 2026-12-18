import tempfile
import unittest
import uuid
import wave
from pathlib import Path
from unittest.mock import Mock, patch

from app.services import tts_service
from app.utils import oss_client


class BusinessPodcastAudioTest(unittest.TestCase):
    def test_turns_use_selected_voices_and_real_frames(self):
        with tempfile.TemporaryDirectory() as temp:
            voices = []
            def segment(text, voice, rate):
                voices.append(voice)
                path = Path(temp) / (str(len(voices)) + ".wav")
                with wave.open(str(path), "wb") as out:
                    out.setparams((1, 2, 8000, 0, "NONE", ""))
                    out.writeframes(bytes(8000 * len(voices)))
                return path, "wav"

            def upload(path, key):
                with wave.open(str(path)) as merged:
                    self.assertEqual(merged.getnframes(), 12000)
                return key

            with patch.object(tts_service, "_gen_audio_file_qwen", side_effect=segment), patch.object(
                oss_client, "upload_file", side_effect=upload
            ):
                key, lines = tts_service.synthesize_measured_podcast(
                    "主持人A：第一句。\n主持人B：第二句。", "fixture", ["Cherry", "Neil"])
            self.assertTrue(key.startswith("podcasts/fixture/"))
            self.assertEqual(voices, ["Cherry", "Neil"])
            self.assertEqual([(x["startTime"], x["endTime"]) for x in lines], [(0, .5), (.5, 1.5)])

    def test_signatures_refreshed_and_scoped_with_encoded_slashes(self):
        owner = str(uuid.uuid4())
        key = f"podcasts/{owner}/example.wav"
        bucket = Mock()
        bucket.sign_url.side_effect = ["first", "second"]
        with patch.object(oss_client.settings, "oss_bucket", "fixture"), patch.object(
            oss_client.settings, "oss_endpoint", "oss-cn-beijing.aliyuncs.com"
        ), patch.object(oss_client, "_bucket", return_value=bucket):
            url = "https://fixture.oss-cn-beijing.aliyuncs.com/" + key.replace("/", "%2F") + "?Expires=1"
            self.assertEqual(oss_client.playback_url(url, owner), "first")
            self.assertEqual(oss_client.playback_url(url, owner), "second")
            with self.assertRaises(PermissionError):
                oss_client.playback_url(url, str(uuid.uuid4()))
            self.assertEqual(bucket.sign_url.call_count, 2)
            bucket.sign_url.assert_called_with("GET", key, 900, slash_safe=True)
