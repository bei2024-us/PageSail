"""Offline HTTP integration tests, including the cloud adapter with fake transports."""
import io
import json
import struct
import threading
import time
import unittest
from contextlib import contextmanager
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from unittest.mock import Mock as Stub, patch

import service


@contextmanager
def running(provider):
    server = service.HTTPServer(("127.0.0.1", 0), service.Handler)
    server.mode = "test"
    server.provider = provider
    worker = threading.Thread(target=server.serve_forever)
    worker.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}"
    finally:
        server.shutdown()
        server.server_close()
        worker.join()


def post(base, text):
    request = Request(base + "/tts", json.dumps({"text": text}).encode(), {"Content-Type": "application/json"})
    with urlopen(request, timeout=5) as response:
        return json.load(response)


class IntegrationTests(unittest.TestCase):
    def setUp(self):
        self.cloud = service.Cloud.__new__(service.Cloud)
        self.cloud.endpoint = "https://example.invalid/tts"
        self.cloud.api_key = "unit-test-placeholder"
        self.cloud.bucket = Stub()
        self.cloud.prefix = "podcast-test"
        self.audio = service.Mock(0).synthesize("样本")

    def test_cloud_sequence(self):
        result = {"output": {"audio": {"url": "http://example.oss-cn-beijing.aliyuncs.com/result.wav"}}}
        self.cloud.bucket.sign_url.return_value = "https://example.invalid/audio"
        with running(self.cloud) as base, patch("service.urlopen", side_effect=[
            io.BytesIO(json.dumps(result).encode()), io.BytesIO(self.audio)]) as upstream:
            reply = post(base, "  测试。  ")
        sent = json.loads(upstream.call_args_list[0].args[0].data)
        self.assertEqual(sent, {"model": "qwen3-tts-flash",
                                "input": {"text": "测试。", "voice": "Cherry", "language_type": "Chinese"}})
        self.assertTrue(upstream.call_args_list[1].args[0].startswith("https://"))
        key, data = self.cloud.bucket.put_object.call_args.args
        self.assertTrue(key.startswith("podcast-test/"))
        self.assertEqual(data, self.audio)
        self.cloud.bucket.sign_url.assert_called_once_with("GET", key, service.TTL)
        self.assertEqual(reply["playback_url"], self.cloud.bucket.sign_url.return_value)
        self.assertEqual(reply["expires_in_seconds"], service.TTL)

    def test_streaming_wav_published_with_exact_sizes(self):
        stream = bytearray(self.audio)
        struct.pack_into("<I", stream, 4, 0x7fffffbf)
        struct.pack_into("<I", stream, 40, 0x7fffff9b)
        result = {"output": {"audio": {"url": "https://example.aliyuncs.com/result.wav"}}}
        self.cloud.bucket.sign_url.return_value = "https://example.invalid/audio"
        with running(self.cloud) as base, patch("service.urlopen", side_effect=[
                io.BytesIO(json.dumps(result).encode()), io.BytesIO(stream)]):
            post(base, "测试")
        self.assertEqual(self.cloud.bucket.put_object.call_args.args[1], self.audio)
        with self.assertRaises(ValueError):
            service.prepare_wav(stream[:-1])

    def test_truncated_regular_wav_rejected(self):
        with self.assertRaises(ValueError):
            service.prepare_wav(self.audio[:-2])

    def test_role_voices_reach_upstream_and_are_acknowledged(self):
        for voice in ("Cherry", "Serena", "Elias", "Ethan", "Neil", "Eldric Sage"):
            result = {"output": {"audio": {"url": "https://example.aliyuncs.com/test.wav"}}}
            self.cloud.bucket.sign_url.return_value = "https://example.invalid/audio"
            with self.subTest(voice=voice), running(self.cloud) as base, patch("service.urlopen", side_effect=[
                    io.BytesIO(json.dumps(result).encode()), io.BytesIO(self.audio)]) as upstream:
                req = Request(base + "/tts", json.dumps({"text": "你好", "voice": voice}).encode(),
                              {"Content-Type": "application/json"})
                with urlopen(req) as response:
                    reply = json.load(response)
                payload = json.loads(upstream.call_args_list[0].args[0].data)
                self.assertEqual(payload["input"]["voice"], voice)
                self.assertEqual(payload["input"]["language_type"], "Chinese")
                self.assertEqual(reply["voice"], voice)
                self.assertEqual(payload["model"], reply["model"])

    def test_blank_skips_providers(self):
        with running(self.cloud) as base, patch("service.urlopen") as upstream:
            with self.assertRaises(HTTPError) as ctx:
                post(base, "  ")
            self.assertEqual(ctx.exception.code, 400)
            upstream.assert_not_called()
            self.cloud.bucket.put_object.assert_not_called()

    def test_provider_failure_is_redacted(self):
        with running(self.cloud) as base, patch("service.urlopen", side_effect=OSError("sensitive upstream detail")):
            with self.assertRaises(HTTPError) as ctx:
                post(base, "测试")
            self.assertEqual(ctx.exception.code, 502)
            self.assertEqual(json.load(ctx.exception), {"error": "dashscope_connection"})
            self.cloud.bucket.put_object.assert_not_called()

    def test_download_stage_is_identifiable(self):
        result = {"output": {"audio": {"url": "https://test.aliyuncs.com/result.wav"}}}
        for response, expected in [(TimeoutError(), "audio_download_timeout"),
                                   (io.BytesIO(b"invalid"), "audio_invalid_wav")]:
            with self.subTest(expected=expected), running(self.cloud) as base, patch("service.urlopen",
                    side_effect=[io.BytesIO(json.dumps(result).encode()), response]):
                with self.assertRaises(HTTPError) as ctx:
                    post(base, "测试")
                self.assertEqual(json.load(ctx.exception), {"error": expected})
                self.cloud.bucket.put_object.assert_not_called()

    def test_invalid_key_rejected_without_echo(self):
        self.assertEqual(service.clean_api_key("  example  "), "example")
        with self.assertRaises(ValueError) as ctx:
            service.clean_api_key("复制的命令 secret-example")
        self.assertNotIn("secret-example", str(ctx.exception))

    def test_upload_failure_skips_signing(self):
        self.cloud.bucket.put_object.side_effect = ValueError("sensitive upstream detail")
        with running(self.cloud) as base, patch.object(self.cloud, "synthesize", return_value=self.audio):
            with self.assertRaises(HTTPError) as ctx:
                post(base, "测试")
            self.assertEqual(ctx.exception.code, 502)
            self.assertEqual(json.load(ctx.exception), {"error": "oss_unavailable"})
            self.cloud.bucket.sign_url.assert_not_called()

    def test_oss_403_reports_safe_code_and_uses_selected_prefix(self):
        failure = RuntimeError("private upstream details")
        failure.status, failure.code = 403, "AccessDenied"
        self.cloud.prefix = "authorized/test"
        self.cloud.bucket.put_object.side_effect = failure
        with self.assertRaises(service.ProviderError) as error:
            self.cloud.publish(self.audio)
        self.assertEqual(str(error.exception), "oss_http_403_AccessDenied")
        self.assertTrue(self.cloud.bucket.put_object.call_args.args[0].startswith("authorized/test/"))
        self.cloud.bucket.sign_url.assert_not_called()

    def test_expired_mock_url(self):
        provider = service.Mock(0)
        with running(provider) as base:
            provider.port = int(base.rsplit(":", 1)[1])
            link = post(base, "测试")["playback_url"]
            with urlopen(link) as response:
                service.validate_wav(response.read())
            with patch("service.time.time", return_value=time.time() + service.TTL + 1):
                with self.assertRaises(HTTPError) as ctx:
                    urlopen(link)
                self.assertEqual(ctx.exception.code, 404)


if __name__ == "__main__":
    unittest.main()
