# Telegram free job search and reminders

## Job search

Send /jobs typing centre Dubai or ask “Check current job availability of typing centre in Dubai.” Jarvis queries the public GulfJobSites UAE feed without an API key. It shows matching titles, employers, posting dates and links for listings from the past 30 days. The feed covers only part of the market. Results are filtered by title and may be empty. Check the employer's page for current availability.

## Reminders

Send “Remind me to shower at 10 am” to schedule a Telegram message. If that time has passed, the next occurrence is tomorrow. Add “daily” for a repeating reminder or “tomorrow” for the next day. Use /reminders to list pending reminders and /cancelreminder ID to cancel one.

The default time zone is Asia/Dubai. Set JARVIS_TIMEZONE to another IANA time zone if needed. The API and Telegram bot must be running for delivery. A delayed one-time reminder is sent when the bot becomes available again.

## Local voice transcription

On Windows, run scripts/voice/setup.ps1 from the project root. It installs an isolated Python environment and faster-whisper under .jarvis. The base model downloads on first use. No paid API key is required. Jarvis automatically prefers the local installation. The optional Groq integration remains available through JARVIS_TRANSCRIPTION_PROVIDER=groq.

## Verification

The public UAE feed was queried live. The typing-centre search returned no matching title in the last 30 days. Local reminder parsing, job filtering and voice tests passed. Local Whisper transcribed a synthetic voice sample successfully. Telegram delivery requires restarting the API with the updated build and has not been tested end to end.
