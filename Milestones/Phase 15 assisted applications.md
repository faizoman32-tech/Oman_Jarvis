# Phase 15 — Assisted job applications

Status · Text-field batch filling implemented

Jarvis can open a job page in the existing Chrome, Edge or Firefox browser session. For a requested application, it can read the page, ask for missing personal answers and prepare a batch of text fields. The user reviews the fields and values in one approval before they are entered.

Final submission remains a separate approval. The assistant should never invent qualifications, eligibility or salary answers. Browser actions may still require approval for navigation. Passwords, verification codes and CAPTCHA challenges must be handled by the user.

## Current limits

- Batch filling supports up to 12 single-line text fields per approval.
- File uploads, dropdowns, custom widgets, multiple pages and site-specific flows still need individual handling or further development.
- No job application was submitted during verification. Actual site compatibility remains to be tested with a user-selected page.

## Example

Send Jarvis a job link and ask “Help me apply. Ask for missing information first.” Select the browser if needed. Review the proposed answers and approve the batch, then review the application before approving submission.

## Verification

The API typecheck and mocked batch-fill tests passed, including partial completion reporting. The updated API was built and restarted under PM2.
