# Phase 22 — Malayalam Telegram voice notes

Telegram voice transcription now defaults to Malayalam. Use /voice ml to select Malayalam, /voice auto for detection, or /voice en for English. The choice is saved per chat and is separate from /language, which controls replies.

Local transcription uses the multilingual Whisper small model by default. The model is installed under .jarvis/voice-models on this PC. scripts/voice/setup.ps1 prepares the model on another Windows server. Local processing does not require an AI API key.

The Telegram path passes the selected language to the transcription engine and preserves UTF-8 output across process chunks. Short notes get a second pass when voice activity filtering finds no text.

Verification included API typechecking, focused automated tests and a local model smoke test with silent audio. The API was rebuilt and restarted and Telegram connected. A real Malayalam voice note has not yet been verified end to end. Send a fresh voice note to confirm recognition quality.
