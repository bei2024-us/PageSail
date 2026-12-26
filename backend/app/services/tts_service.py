"""Quest 3.3 TTS service using Qwen (DashScope) API, then upload to OSS."""

from __future__ import annotations

import base64
from datetime import datetime, timezone
import json
import logging
from pathlib import Path
import re
import tempfile
from urllib.parse import urlsplit
import uuid
import wave

import httpx

from app.core.config import settings
from app.core.http_timeouts import upstream_timeout
from app.core.http_timeouts import read_limited_bytes
from app.services.podcast_pcm import MAX_AUDIO, prepare_wav

logger = logging.getLogger(__name__)


def _split_dialogue_script(script_text: str) -> list[tuple[str, str]]:
    """Split script into [(speaker, text)] by 主持人A/主持人B markers."""
    normalized = script_text.strip()
    if not normalized:
        return []

    # 说话人换行分隔：只在「换行 + 主持人X：」处切段，正文内联出现“主持人A：”不再误切。
    chunks = re.split(r"\n(?=主持人[AB][:：])", normalized)
    parsed: list[tuple[str, str]] = []
    for raw in chunks:
        segment = raw.strip()
        if not segment:
            continue
        matched = re.match(r"^主持人([AB])[:：]\s*(.+)$", segment, flags=re.S)
        if matched:
            parsed.append((matched.group(1), matched.group(2).strip()))
        else:
            # Unlabeled segment, keep as neutral so it can still be synthesized.
            parsed.append(("N", segment))
    return parsed


# Han ideograph code-point ranges. DashScope qwen-tts counts each Han character
# as 2 "length units" and everything else (punctuation, latin, digits, kana,
# hangul) as 1; the per-call cap is 600 units. Empirically verified against the
# live API: 300 Han chars = 600 units OK, 310 = 620 units -> HTTP 400
# "Range of input length should be [0, 600]". Truncating by bytes (the old bug)
# cut Chinese to ~200 chars ("说一半没了"); the fix is to split, not truncate.
_HAN_RANGES = (
    (0x4E00, 0x9FFF),
    (0x3400, 0x4DBF),
    (0xF900, 0xFAFF),
    (0x20000, 0x2FA1F),
)

_SENTENCE_SPLIT_RE = re.compile(r"[^。！？!?；;…\n]*[。！？!?；;…\n]+|[^。！？!?；;…\n]+")


def _qwen_tts_length(text: str) -> int:
    """Length in DashScope qwen-tts units (Han char = 2, everything else = 1)."""
    total = 0
    for ch in text:
        cp = ord(ch)
        total += 2 if any(lo <= cp <= hi for lo, hi in _HAN_RANGES) else 1
    return total


def _hard_split_by_length(piece: str, max_units: int) -> list[str]:
    """Last-resort split of an over-long, delimiter-free run, by length units."""
    out: list[str] = []
    cur = ""
    cur_len = 0
    for ch in piece:
        ch_len = _qwen_tts_length(ch)
        if cur and cur_len + ch_len > max_units:
            out.append(cur)
            cur, cur_len = "", 0
        cur += ch
        cur_len += ch_len
    if cur:
        out.append(cur)
    return out


def _split_text_for_tts(text: str, max_units: int) -> list[str]:
    """Split text into chunks each within ``max_units`` qwen-tts length units.

    Breaks on sentence punctuation first so each synthesized chunk stays natural,
    falling back to a hard length split only for delimiter-free runs. Unlike
    byte/char truncation this loses no content -- the caller concatenates the
    per-chunk audio back together.
    """
    text = text.strip()
    if not text:
        return []
    if _qwen_tts_length(text) <= max_units:
        return [text]

    chunks: list[str] = []
    cur = ""
    cur_len = 0
    for piece in _SENTENCE_SPLIT_RE.findall(text):
        if not piece:
            continue
        piece_len = _qwen_tts_length(piece)
        if piece_len > max_units:
            if cur:
                chunks.append(cur)
                cur, cur_len = "", 0
            chunks.extend(_hard_split_by_length(piece, max_units))
            continue
        if cur and cur_len + piece_len > max_units:
            chunks.append(cur)
            cur, cur_len = "", 0
        cur += piece
        cur_len += piece_len
    if cur:
        chunks.append(cur)
    return [c.strip() for c in chunks if c.strip()]


def _concat_wav_files(input_paths: list[Path], output_path: Path, silence_sec: float = 0.2) -> None:
    if not input_paths:
        raise ValueError("input_paths cannot be empty")

    base_params = None
    with wave.open(str(output_path), "wb") as target:
        for idx, path in enumerate(input_paths):
            with wave.open(str(path), "rb") as src:
                params = src.getparams()
                if base_params is None:
                    base_params = params
                    target.setparams(params)
                else:
                    if (
                        params.nchannels != base_params.nchannels
                        or params.sampwidth != base_params.sampwidth
                        or params.framerate != base_params.framerate
                    ):
                        raise RuntimeError("WAV segments have inconsistent params")

                target.writeframes(src.readframes(src.getnframes()))

                if idx != len(input_paths) - 1 and silence_sec > 0:
                    silence_frames = int(base_params.framerate * silence_sec)
                    silence_bytes = b"\x00" * silence_frames * base_params.nchannels * base_params.sampwidth
                    target.writeframes(silence_bytes)


def _concat_mp3_files(input_paths: list[Path], output_path: Path) -> None:
    """Best-effort MP3 concatenation by binary append.

    注：二进制拼接会保留多份头、可能导致时长显示/拖动异常。Qwen TTS 实际返回 WAV
    （走 _concat_wav_files 精确拼接），此路径仅为罕见 MP3 回退；精确重封装需 ffmpeg。
    """
    logger.warning(
        "MP3 segments concatenated by binary append (%d parts); duration may be imprecise",
        len(input_paths),
    )
    with output_path.open("wb") as dst:
        for path in input_paths:
            with path.open("rb") as src:
                while True:
                    chunk = src.read(64 * 1024)
                    if not chunk:
                        break
                    dst.write(chunk)


def _pick_segment_voice(speaker: str, fallback_voice: str | None = None) -> str | None:
    if fallback_voice:
        return fallback_voice

    if speaker == "A":
        return settings.qwen_tts_voice_a or settings.qwen_tts_voice
    if speaker == "B":
        return settings.qwen_tts_voice_b or settings.qwen_tts_voice
    return settings.qwen_tts_voice


def _resolve_tts_speed(speech_rate: str | None) -> float:
    if speech_rate == "slow":
        return 0.85
    if speech_rate == "fast":
        return 1.15
    return 1.0


def _build_qwen_tts_payload(*, text: str, voice: str, speech_rate: str | None) -> dict:
    if settings.qwen_tts_model == "qwen3-tts-flash":
        return {"model": settings.qwen_tts_model, "input": {"text": text, "voice": voice, "language_type": "Chinese"}}
    speed = _resolve_tts_speed(speech_rate)
    return {
        "model": settings.qwen_tts_model,
        "input": {
            "text": text,
            "voice": voice,
            "speed": speed,
        },
        # Some DashScope variants expect voice/speed under parameters.
        "parameters": {
            "voice": voice,
            "speed": speed,
        },
    }


def _download_audio_from_url_to_file(url: str) -> tuple[Path, str]:
    with httpx.Client(timeout=upstream_timeout(90.0), trust_env=settings.ai_trust_env_proxy) as client:
        with client.stream("GET", url) as response:
            response.raise_for_status()
            ext = "mp3" if ".mp3" in url.lower() else "wav"
            content_type = response.headers.get("content-type", "").lower()
            if "audio/wav" in content_type:
                ext = "wav"
            elif "audio/mpeg" in content_type or "audio/mp3" in content_type:
                ext = "mp3"

            tmp_audio = tempfile.NamedTemporaryFile(suffix=f".{ext}", delete=False)
            tmp_path = Path(tmp_audio.name)
            try:
                with tmp_audio:
                    for chunk in response.iter_bytes(chunk_size=64 * 1024):
                        if tmp_audio.tell() + len(chunk) > MAX_AUDIO:
                            raise ValueError("TTS segment too large")
                        tmp_audio.write(chunk)
                if ext == "wav":
                    tmp_path.write_bytes(prepare_wav(tmp_path.read_bytes()))
            except Exception:
                tmp_path.unlink(missing_ok=True)
                raise
            return tmp_path, ext


def _synthesize_one_chunk(text: str, voice: str, speech_rate: str | None) -> tuple[Path, str]:
    """One Qwen TTS call for a single chunk already within the length limit."""
    endpoint = urlsplit(settings.qwen_tts_endpoint)
    if endpoint.scheme != "https" or not endpoint.hostname or endpoint.username or endpoint.password:
        raise ValueError("QWEN_TTS_ENDPOINT requires HTTPS")
    headers = {
        "Authorization": f"Bearer {settings.qwen_api_key}",
        "Content-Type": "application/json",
    }
    text_units = _qwen_tts_length(text)
    payload = _build_qwen_tts_payload(text=text, voice=voice, speech_rate=speech_rate)
    with httpx.Client(timeout=upstream_timeout(90.0), trust_env=settings.ai_trust_env_proxy) as client:
        with client.stream(
            "POST", settings.qwen_tts_endpoint, headers=headers, json=payload,
        ) as response:
            if response.status_code >= 400:
                logger.error(
                    "Qwen TTS request failed: status=%s model=%s voice=%s text_units=%s",
                    response.status_code,
                    settings.qwen_tts_model,
                    voice,
                    text_units,
                )
                raise RuntimeError(f"Qwen TTS request failed (status={response.status_code})")
            result = json.loads(read_limited_bytes(
                response, max_bytes=20 * 1024 * 1024, label="Qwen TTS response"
            ))

    output = result.get("output", {})
    audio_obj = output.get("audio", {})
    if isinstance(audio_obj, dict):
        audio_url = audio_obj.get("url", "")
        if audio_url:
            target = urlsplit(audio_url)
            if target.scheme not in ("https", "http") or not (target.hostname or "").endswith(".aliyuncs.com") or target.username or target.password:
                raise ValueError("Unexpected TTS audio location")
            audio_url = target._replace(scheme="https").geturl()
            return _download_audio_from_url_to_file(audio_url)
        audio_data = audio_obj.get("data", "")
        if audio_data:
            if len(audio_data) > 4 * ((MAX_AUDIO + 2) // 3):
                raise ValueError("TTS segment too large")
            pcm = prepare_wav(base64.b64decode(audio_data, validate=True))
            tmp_audio = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
            tmp_path = Path(tmp_audio.name)
            with tmp_audio:
                tmp_audio.write(pcm)
            return tmp_path, "wav"

    raise RuntimeError("Qwen TTS response missing audio field")


def _gen_audio_file_qwen(
    script_text: str,
    vcn: str | None = None,
    speech_rate: str | None = None,
) -> tuple[Path, str]:
    if not settings.qwen_api_key:
        raise ValueError("QWEN_API_KEY is required when TTS_PROVIDER=qwen")

    text = script_text.strip()
    if not text:
        raise ValueError("script_text cannot be empty")

    voice = vcn or settings.qwen_tts_voice
    max_units = max(1, settings.qwen_tts_max_input_length)
    chunks = _split_text_for_tts(text, max_units)

    if len(chunks) <= 1:
        return _synthesize_one_chunk(chunks[0] if chunks else text, voice, speech_rate)

    # Text exceeds the per-call limit: synthesize each chunk and concatenate, so
    # long Chinese text is no longer truncated (the WB-Q1 root cause).
    logger.info(
        "TTS text over %d-unit limit; split into %d chunks for synthesis",
        max_units,
        len(chunks),
    )
    part_files: list[Path] = []
    part_exts: list[str] = []
    try:
        for chunk in chunks:
            path, ext = _synthesize_one_chunk(chunk, voice, speech_rate)
            part_files.append(path)
            part_exts.append(ext)

        unique_exts = set(part_exts)
        if unique_exts == {"wav"}:
            merged = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
            merged_path = Path(merged.name)
            merged.close()
            _concat_wav_files(part_files, merged_path)
            return merged_path, "wav"
        if unique_exts == {"mp3"}:
            merged = tempfile.NamedTemporaryFile(suffix=".mp3", delete=False)
            merged_path = Path(merged.name)
            merged.close()
            _concat_mp3_files(part_files, merged_path)
            return merged_path, "mp3"
        raise RuntimeError(f"Unsupported mixed chunk formats: {sorted(unique_exts)}")
    finally:
        for part in part_files:
            part.unlink(missing_ok=True)


def synthesize_measured_podcast(script_text, device_uuid, hosts, speech_rate=None):
    """Render each turn once and measure the PCM used in the published file."""
    from app.utils.oss_client import upload_file

    lines = []
    parts = []
    elapsed = 0.0
    try:
        for index, (speaker, text) in enumerate(_split_dialogue_script(script_text)):
            if speaker not in ("A", "B"):
                raise ValueError("Expected a labeled podcast turn")
            voice = hosts[0 if speaker == "A" else 1]
            path, ext = _gen_audio_file_qwen(text, voice, speech_rate)
            parts.append(path)
            if ext != "wav":
                raise ValueError("Measured podcast requires PCM WAV")
            with wave.open(str(path), "rb") as source:
                end = elapsed + source.getnframes() / source.getframerate()
            lines.append({"id": f"chunk-{index+1}", "speaker": f"主持人{speaker}", "text": text,
                          "voice": voice, "startTime": elapsed, "endTime": end, "measuredTiming": True})
            elapsed = end
        with tempfile.TemporaryDirectory() as directory:
            merged = Path(directory) / "podcast.wav"
            _concat_wav_files(parts, merged, silence_sec=0)
            url = upload_file(merged, f"podcasts/{device_uuid}/{uuid.uuid4().hex}.wav")
        return url, lines
    finally:
        for path in parts:
            path.unlink(missing_ok=True)


def synthesize_podcast_to_oss(
    script_text: str,
    device_uuid: str,
    vcn: str | None = None,
    speech_rate: str | None = None,
) -> str:
    """Generate audio with Qwen TTS, stream to temp file, then upload to OSS."""
    if not device_uuid.strip():
        raise ValueError("device_uuid cannot be empty")

    provider = settings.tts_provider.strip().lower()
    if provider != "qwen":
        raise ValueError(
            f"Unsupported TTS_PROVIDER: {settings.tts_provider}. Only 'qwen' is supported."
        )

    segments = _split_dialogue_script(script_text)

    # If no explicit A/B dialogue found, keep existing single-voice behavior.
    if len(segments) <= 1:
        audio_path, ext = _gen_audio_file_qwen(
            script_text=script_text,
            vcn=vcn,
            speech_rate=speech_rate,
        )
    else:
        segment_files: list[Path] = []
        segment_exts: list[str] = []
        try:
            for speaker, text in segments:
                voice = _pick_segment_voice(speaker=speaker, fallback_voice=vcn)
                path, ext = _gen_audio_file_qwen(
                    script_text=text,
                    vcn=voice,
                    speech_rate=speech_rate,
                )
                segment_files.append(path)
                segment_exts.append(ext)

            unique_exts = set(segment_exts)
            if unique_exts == {"wav"}:
                merged = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
                merged_path = Path(merged.name)
                merged.close()
                _concat_wav_files(segment_files, merged_path)
                audio_path, ext = merged_path, "wav"
            elif unique_exts == {"mp3"}:
                merged = tempfile.NamedTemporaryFile(suffix=".mp3", delete=False)
                merged_path = Path(merged.name)
                merged.close()
                _concat_mp3_files(segment_files, merged_path)
                audio_path, ext = merged_path, "mp3"
            else:
                raise RuntimeError(f"Unsupported mixed segment formats: {sorted(unique_exts)}")
        except Exception:
            # 多段合成 / 拼接失败：先记录原始异常再回退整段单声道合成（回退路径经 WB-Q1
            # 已按字符分句，不再被截断），保证服务可用且降级可观测、不再静默。
            logger.exception("Segment TTS/concat failed; falling back to single-voice synthesis")
            audio_path, ext = _gen_audio_file_qwen(
                script_text=script_text,
                vcn=vcn,
                speech_rate=speech_rate,
            )
        finally:
            for segment_file in segment_files:
                segment_file.unlink(missing_ok=True)

    now = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    uid = uuid.uuid4().hex[:10]
    object_key = f"podcasts/{device_uuid}/{now}-{uid}.{ext}"

    try:
        from app.utils.oss_client import upload_file

        return upload_file(audio_path, object_key)
    finally:
        audio_path.unlink(missing_ok=True)
