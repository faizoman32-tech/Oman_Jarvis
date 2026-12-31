# Telegram job search and voice notes

## Job searches

Send /jobs typing centre Dubai, or ask Jarvis to check current job vacancies. Jarvis searches the web and replies with titles, snippets and source links. /jobs without arguments searches for typing-centre jobs in Dubai. Search results can be stale, so check the listing date and application status.

The API uses BRAVE_SEARCH_API_KEY for web searches. When it is missing, the bot explains that search is unavailable.

## Voice notes

Set GROQ_API_KEY on the Jarvis API instance to enable transcription using Groq Whisper. The bot downloads the voice note from Telegram, sends its audio to Groq, replies with the transcript, then handles the text as a normal message. Review the transcript if speech recognition makes a mistake.

Both services may have usage limits or costs. Keep keys in the local environment and restart Jarvis after changing its configuration. Do not put keys in GitHub.

## Verification

Job-query recognition and transcription request handling passed local tests with a mocked provider. Live search and voice transcription require configured provider keys and have not been verified.
