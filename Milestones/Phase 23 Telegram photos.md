# Phase 23 — Telegram photo text reading

Telegram photos and PNG/JPEG files now use local OCR. Jarvis returns the extracted text in the same chat. If a caption is included, Jarvis can respond to it using the extracted text. OCR can make mistakes and does not describe objects in photos.

Voice notes show a progress message while local transcription runs. Android keyboard dictation sends text directly and does not use the voice-note recognizer. Use /voice ml, /voice en, or /voice auto to choose voice-note language.

An integration test passed using a real text image and a simulated Telegram client. API typechecking passed. The local services were rebuilt and restarted. A fresh Malayalam voice note from the user is still needed to verify accuracy.
