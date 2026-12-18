"""Validate and normalize provider PCM files before measuring subtitle boundaries."""
import io
import struct
import wave

MAX_AUDIO = 16 * 1024 * 1024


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
