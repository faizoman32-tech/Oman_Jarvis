"""Transcribe a Telegram voice note from stdin using a local Whisper model."""
import json
import os
import sys
import tempfile
from pathlib import Path

from faster_whisper import WhisperModel

root = Path(__file__).resolve().parents[2]
cache = root / ".jarvis" / "voice-models"
cache.mkdir(parents=True, exist_ok=True)
audio = sys.stdin.buffer.read(20 * 1024 * 1024 + 1)
if not audio or len(audio) > 20 * 1024 * 1024:
    raise ValueError("Invalid voice note size")
format_name = sys.argv[1] if len(sys.argv) > 1 else "ogg"
if format_name not in ("ogg", "mp3", "m4a", "wav", "webm"):
    raise ValueError("Unsupported audio format")
with tempfile.NamedTemporaryFile(suffix="." + format_name, delete=False) as file:
    file.write(audio)
    name = file.name
try:
    model = WhisperModel(os.environ.get("JARVIS_WHISPER_MODEL", "base"),
                         device="cpu", compute_type="int8", download_root=str(cache))
    segments, info = model.transcribe(name, vad_filter=True)
    text = " ".join(segment.text.strip() for segment in segments).strip()
    print(json.dumps({"text": text, "language": info.language}, ensure_ascii=False))
finally:
    os.unlink(name)
