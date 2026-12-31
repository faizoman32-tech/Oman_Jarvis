# Phase 14 — Telegram language preferences

Status · Implemented

Use /language to view the current reply language. Send /language ml or /language Malayalam to choose Malayalam, /language en for English, and /language auto to return to automatic matching.

Preferences are saved per Telegram chat on the API host. Set JARVIS_TELEGRAM_LANGUAGE_FILE to change the storage location. The default is .jarvis/telegram-language.json relative to the API working directory.

The language preference guides model replies. Names, codes and technical terms may remain in their original form. Transcription accuracy depends on the audio and language.

The persistence test and API typecheck passed. PM2 restarted the updated services.
