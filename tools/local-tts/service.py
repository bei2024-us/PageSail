"""Temporary loopback-only single-line Mandarin TTS service."""
from access import Access
import argparse
import io
import json
import os
import re
import secrets
import socket
import ssl
import struct
import sys
import time
import uuid
import wave
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

PODCAST_VOICES = ('Cherry', 'Serena', 'Elias', 'Ethan', 'Neil', 'Eldric Sage')
PODCAST_MODEL = os.getenv("PODCAST_TTS_MODEL", "qwen3-tts-flash")
TTL = 900
MAX_AUDIO = 16 * 1024 * 1024


class ProviderError(Exception):
    pass


def validate_wav(audio):
    if len(audio) > MAX_AUDIO:
        raise ValueError("audio size")
    with wave.open(io.BytesIO(audio)) as wav:
        if wav.getnframes() <= 0 or wav.getframerate() <= 0:
            raise ValueError("empty WAV")
        expected = wav.getnframes() * wav.getnchannels() * wav.getsampwidth()
        if expected > MAX_AUDIO or len(wav.readframes(wav.getnframes())) != expected:
            raise ValueError("truncated WAV")


def prepare_wav(audio):
    # Streaming encoders can leave paired RIFF/data size placeholders in PCM
    # downloads. Only repair recognized headers with a whole number of frames.
    if audio[:4] == b"RIFF" and audio[8:12] == b"WAVE" and 44 <= len(audio) <= MAX_AUDIO:
        riff_size = struct.unpack_from("<I", audio, 4)[0]
        placeholders = {0x7fffffbf: 0x7fffff9b, 0xffffffff: 0xffffffff}
        if riff_size in placeholders:
            frame_bytes = 0
            offset = 12
            while offset + 8 <= len(audio):
                tag, size = struct.unpack_from("<4sI", audio, offset)
                start = offset + 8
                if tag == b"data" and size == placeholders[riff_size]:
                    actual = len(audio) - start
                    if not frame_bytes or not actual or actual % frame_bytes:
                        raise ValueError("partial PCM frame")
                    repaired = bytearray(audio)
                    struct.pack_into("<I", repaired, 4, len(audio) - 8)
                    struct.pack_into("<I", repaired, offset + 4, actual)
                    audio = bytes(repaired)
                    break
                if start + size > len(audio):
                    break
                if tag == b"fmt " and size >= 16:
                    fmt, channels, rate, byte_rate, align, bits = struct.unpack_from("<HHIIHH", audio, start)
                    if fmt == 1 and channels and rate and bits in (8, 16, 24, 32):
                        if align == channels * (bits // 8) and byte_rate == rate * align:
                            frame_bytes = align
                offset = start + size + size % 2
    validate_wav(audio)
    return audio


def clean_api_key(value):
    key = value.strip()
    if not key or not key.isascii() or not key.isprintable() or any(c.isspace() for c in key):
        raise ValueError("DASHSCOPE_API_KEY must contain only the key, without spaces or copied commands.")
    return key


def fetch(request, stage, limit, timeout):
    try:
        with urlopen(request, timeout=timeout) as response:
            data = response.read(limit + 1)
            declared = response.headers.get("Content-Length") if hasattr(response, "headers") else None
            if declared and declared.isdecimal() and len(data) < int(declared) <= limit:
                raise ProviderError(f"{stage}_incomplete")
    except HTTPError as exc:
        raise ProviderError(f"{stage}_http_{exc.code}") from None
    except (OSError, URLError) as exc:
        reason = getattr(exc, "reason", exc)
        if isinstance(reason, ssl.SSLError):
            detail = "tls"
        elif isinstance(reason, TimeoutError):
            detail = "timeout"
        elif isinstance(reason, socket.gaierror):
            detail = "dns"
        else:
            detail = "connection"
        raise ProviderError(f"{stage}_{detail}") from None
    if len(data) > limit:
        raise ProviderError(f"{stage}_too_large")
    return data


class Cloud:
    def __init__(self, *, oss_only=False):
        names = ("DASHSCOPE_API_KEY", "OSS_ACCESS_KEY_ID", "OSS_ACCESS_KEY_SECRET", "OSS_BUCKET_NAME")
        missing = [name for name in (names[1:] if oss_only else names) if not os.getenv(name, "").strip()]
        if missing:
            raise ValueError("Missing configuration: " + ", ".join(missing))
        import oss2
        self.api_key = None if oss_only else clean_api_key(os.environ[names[0]])
        self.prefix = os.getenv("OSS_OBJECT_PREFIX", "podcast-test").strip("/")
        bucket = os.environ[names[3]].strip()
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]{1,61}[a-z0-9]", bucket):
            raise ValueError("Invalid OSS_BUCKET_NAME")
        workspace = os.getenv("DASHSCOPE_WORKSPACE_ID", "").strip()
        if workspace and not re.fullmatch(r"[a-zA-Z0-9-]+", workspace):
            raise ValueError("Invalid DASHSCOPE_WORKSPACE_ID")
        region = os.getenv("DASHSCOPE_REGION", "cn-beijing")
        if not re.fullmatch(r"[a-z0-9-]+", region):
            raise ValueError("Invalid DASHSCOPE_REGION")
        if not workspace and region != "cn-beijing" and not os.getenv("DASHSCOPE_ENDPOINT"):
            raise ValueError("Provide DASHSCOPE_ENDPOINT for this region")
        host = f"{workspace}.{region}.maas.aliyuncs.com" if workspace else "dashscope.aliyuncs.com"
        self.endpoint = f"https://{host}/api/v1/services/aigc/multimodal-generation/generation"
        self.endpoint = os.getenv("DASHSCOPE_ENDPOINT") or self.endpoint
        oss_region = os.getenv("OSS_REGION", "cn-beijing")
        oss_endpoint = os.getenv("OSS_ENDPOINT") or f"https://oss-{oss_region}.aliyuncs.com"
        for endpoint in (self.endpoint, oss_endpoint):
            parsed = urlsplit(endpoint)
            if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
                raise ValueError("Invalid provider HTTPS endpoint")
        provider = oss2.credentials.StaticCredentialsProvider(
            os.environ[names[1]], os.environ[names[2]], os.getenv("OSS_SECURITY_TOKEN", ""))
        self.bucket = oss2.Bucket(oss2.ProviderAuthV4(provider), oss_endpoint,
                                  bucket, region=oss_region, connect_timeout=30)

    def synthesize(self, text, voice="Cherry", rate="normal"):
        model = PODCAST_MODEL
        payload = {"model": model, "input": {"text": text, "voice": voice, "language_type": "Chinese"}}
        if model == "qwen3-tts-instruct-flash":
            pace = {"slow": "稍慢", "normal": "自然", "fast": "稍快"}[rate]
            payload["input"]["instructions"] = f"用标准普通话，以{pace}的语速清楚地朗读。"
        request = Request(self.endpoint, json.dumps(payload).encode(),
                          {"Authorization": f"Bearer {self.api_key}", "Content-Type": "application/json"})
        body = fetch(request, "dashscope", 1024 * 1024, 90)
        try:
            url = json.loads(body)["output"]["audio"]["url"]
            if not isinstance(url, str) or not url:
                raise ValueError()
            target = urlsplit(url)
        except (KeyError, ValueError, TypeError, UnicodeError):
            raise ProviderError("dashscope_invalid_audio_response") from None
        if (target.scheme not in ("http", "https") or not target.hostname
                or not target.hostname.endswith(".aliyuncs.com") or target.username or target.password):
            raise ProviderError("dashscope_invalid_audio_location")
        audio = fetch(target._replace(scheme="https").geturl(), "audio_download", MAX_AUDIO, 60)
        try:
            return prepare_wav(audio)
        except (wave.Error, EOFError, ValueError):
            raise ProviderError("audio_invalid_wav") from None

    def publish(self, audio):
        key = "/".join(filter(None, (self.prefix, f"{uuid.uuid4().hex}.wav")))
        try:
            self.bucket.put_object(key, audio, headers={"Content-Type": "audio/wav"})
            expires = int(time.time()) + TTL
            return self.bucket.sign_url("GET", key, TTL), expires
        except Exception as exc:
            status = getattr(exc, "status", None)
            label = f"oss_http_{status}" if isinstance(status, int) else "oss_unavailable"
            code = getattr(exc, "code", "")
            if code in {"AccessDenied", "InvalidAccessKeyId", "SignatureDoesNotMatch", "SecurityTokenExpired",
                        "InvalidSecurityToken", "AccessKeyIdAndSecurityTokenNotMatch", "RequestTimeTooSkewed",
                        "AccessForbidden", "BucketDisable", "NoSuchBucket"}:
                label += "_" + code
            raise ProviderError(label) from None


class Mock:
    def __init__(self, port):
        self.port = port
        self.files = {}

    def synthesize(self, text, voice="Cherry", rate="normal"):
        stream = io.BytesIO()
        with wave.open(stream, "wb") as wav:
            wav.setparams((1, 2, 8000, 0, "NONE", ""))
            wav.writeframes(b"\0\0" * 2000)
        return stream.getvalue()

    def publish(self, audio):
        now = int(time.time())
        self.files = {p: v for p, v in self.files.items() if v[0] > now}
        path = "/mock-audio/" + secrets.token_urlsafe(24)
        self.files[path] = (now + TTL, audio)
        return f"http://127.0.0.1:{self.port}{path}", now + TTL


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass  # Request targets can contain replayable tokens.

    def reply(self, status, body, mime="application/json"):
        data = json.dumps(body).encode() if mime == "application/json" else body
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def authorized(self, charge=False):
        store = getattr(self.server, "access", None)
        status = store.check(self.headers.get("Authorization", ""), charge) if store else 200
        if status != 200:
            self.reply(status, {"error": "access_denied" if status == 401 else "rate_limited"})
        return status == 200

    def do_GET(self):
        if self.path == "/access":
            if self.authorized():
                self.reply(200, {"ok": True})
            return
        if self.path == "/health":
            return self.reply(200, {"mode": self.server.mode, "podcast_version": 1, "podcast_model": PODCAST_MODEL,
                                    "instance": os.getenv("TTS_INSTANCE", "PageSail"),
                                    "requires_access": bool(getattr(self.server, "access", None))})
        provider = self.server.provider
        if isinstance(provider, Mock):
            file = provider.files.get(self.path)
            if file and file[0] > time.time():
                return self.reply(200, file[1], "audio/wav")
        self.reply(404, {"error": "not_found"})

    def do_POST(self):
        if self.path != "/tts":
            return self.reply(404, {"error": "not_found"})
        if not re.fullmatch(r"(?:127\.0\.0\.1|localhost)(?::[0-9]{1,5})?", self.headers.get("Host", "")):
            return self.reply(400, {"error": "invalid_host"})
        if not self.authorized():
            return
        if self.headers.get_content_type() != "application/json":
            return self.reply(415, {"error": "expected_application_json"})
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 8192:
                return self.reply(400, {"error": "invalid_body_size"})
            data = json.loads(self.rfile.read(size).decode("utf-8"))
            text = data.get("text") if isinstance(data, dict) else None
            if not isinstance(text, str) or not 0 < len(text.strip()) <= 600:
                return self.reply(400, {"error": "expected_1_to_600_characters"})
        except (ValueError, UnicodeError):
            return self.reply(400, {"error": "invalid_json"})
        voice = data.get("voice", "Cherry")
        rate = data.get("rate", "normal")
        if voice not in PODCAST_VOICES or rate not in ("slow", "normal", "fast"):
            return self.reply(400, {"error": "invalid_voice_or_rate"})
        if not self.authorized(charge=True):
            return
        try:
            provider = self.server.provider
            audio = provider.synthesize(text.strip(), voice, rate)
            url, expires = provider.publish(audio)
        except ProviderError as error:
            return self.reply(502, {"error": str(error)})
        self.reply(200, {"voice": voice, "model": PODCAST_MODEL, "mode": self.server.mode, "playback_url": url, "expires_at": datetime.fromtimestamp(expires, timezone.utc).isoformat(),
                         "expires_in_seconds": TTL, "content_type": "audio/wav"})


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--mock", action="store_true")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--check-oss", action="store_true")
    args = parser.parse_args()
    if args.check_oss:
        cloud = Cloud(oss_only=True)
        sample = Mock(0).synthesize("")
        url, _ = cloud.publish(sample)
        if fetch(url, "signed_get", MAX_AUDIO, 30) != sample:
            raise ProviderError("signed_get_content_mismatch")
        print("OSS OK: PutObject and signed GET verified (4044 bytes); no synthesis.")
        return
    provider = None if args.mock else Cloud()
    with HTTPServer(("127.0.0.1", args.port), Handler) as server:
        database = os.getenv("TTS_ACCESS_DB")
        server.access = Access(database) if database else None
        server.mode = "mock" if args.mock else "cloud"
        server.provider = provider or Mock(server.server_port)
        print(f"Listening on http://127.0.0.1:{server.server_port} ({server.mode}); Ctrl+C to stop", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
    except (ProviderError, ValueError, OSError, ImportError) as error:
        sys.exit(str(error))
