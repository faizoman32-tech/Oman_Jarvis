# Phase 16 — CV and application dropdowns

Status · Implemented and running locally

Send a PDF, DOC or DOCX to the Jarvis Telegram bot as a document with caption `/resume`. Send `/resume` alone to see the saved filename. Sending another document replaces the saved CV. The limit is 10 MB.

For a requested application, Jarvis can select an exact option in a native dropdown and upload the saved CV to a file input after the user approves each action. The approval shows the destination and selected option or filename. Final submission remains a separate approval.

The CV is stored locally under `.jarvis/resume` relative to the API working directory, or at `JARVIS_RESUME_DIR` if configured. Keep that directory private and back it up separately if needed.

## Verification and limits

The API typecheck and focused tests passed for CV storage, replacement, validation and tool approval requirements. The API and web app were rebuilt or restarted with PM2. The local health endpoint and web page responded.

Real job-site uploads and dropdowns have not been verified. Custom widgets, hidden file fields, login challenges and multi-page flows can still require manual handling. No application was submitted during testing.
