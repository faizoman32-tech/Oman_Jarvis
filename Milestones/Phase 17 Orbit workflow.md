# Phase 17 — Orbit workflow

Status · Implemented locally

Use **Opportunity** for a listing and **Profile Pack** for the saved document. Telegram commands use Orbit and Pack. User-facing replies are prompted to use these terms. Exact site labels, filenames and links may still contain their original wording.

## Telegram

- Send a PDF, DOC or DOCX document with caption `/pack`. Send `/pack` alone for its saved name.
- `/orbit find typist Dubai` searches the connected public feed.
- `/orbit match typist Dubai` ranks results using local text overlap with the saved PDF or DOCX. This is a basic ranking, not a qualification assessment.
- `/orbit save company | role | https://example.com/position` saves a record.
- `/orbit list` shows saved records and IDs.
- `/orbit set ID reviewing` updates a state. States are saved, reviewing, sent, followup and closed.
- Setting a record to sent schedules a follow-up in seven days. `/orbit follow ID at 10 am tomorrow` schedules a custom reminder.
- Ask Jarvis to help with a selected link. Review the existing browser approvals before sharing details or submitting.

Records are stored locally in `.jarvis/orbits.json` or `JARVIS_ORBIT_FILE`. The Profile Pack stays local for ranking. Only the search terms you enter go to the public feed.

## Verification

Focused storage and ranking tests and API typechecking passed. The live feed, real site form submission and phone delivery need user-side verification. No external application was submitted.

The live public feed responded to a typist/Dubai query with no matching listings at the time of the check. Telegram polling and local health were confirmed. No real site submission was performed.
