import json
import os
import re
import sys
import tempfile
from pathlib import Path

from faster_whisper import WhisperModel
from faster_whisper.audio import decode_audio

root = Path(__file__).resolve().parents[2]
cache = root / ".jarvis" / "voice-models"
cache.mkdir(parents=True, exist_ok=True)
audio = sys.stdin.buffer.read(20 * 1024 * 1024 + 1)
if not audio or len(audio) > 20 * 1024 * 1024:
    raise ValueError("Invalid voice note size")
format_name = sys.argv[1] if len(sys.argv) > 1 else "ogg"
if format_name not in ("ogg", "mp3", "m4a", "wav", "webm"):
    raise ValueError("Unsupported audio format")
language = sys.argv[2] if len(sys.argv) > 2 else "ml"
if not re.fullmatch(r"auto|[a-z]{2,3}", language):
    raise ValueError("Invalid voice language")
with tempfile.NamedTemporaryFile(suffix="." + format_name, delete=False) as file:
    file.write(audio)
    name = file.name
try:
    samples = decode_audio(name, sampling_rate=16000)
    if not len(samples):
        raise ValueError("Empty audio")
    model = WhisperModel(os.environ.get("JARVIS_WHISPER_MODEL", "small"),
                         device="cpu", compute_type="int8", download_root=str(cache))
    options = {"language": None if language == "auto" else language,
               "beam_size": 5, "condition_on_previous_text": False}
    segments, info = model.transcribe(samples, vad_filter=True, **options)
    text = " ".join(segment.text.strip() for segment in segments).strip()
    if not text and float(abs(samples).max()) > 0.01:
        segments, info = model.transcribe(samples, vad_filter=False, **options)
        text = " ".join(segment.text.strip() for segment in segments).strip()
    print(json.dumps({"text": text, "language": info.language}, ensure_ascii=False))
finally:
    os.unlink(name)
