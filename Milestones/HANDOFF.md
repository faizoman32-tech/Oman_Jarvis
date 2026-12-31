# JARVIS — Handoff for Phase 10 (2026-11-27)

## Current progress

Phases 10 and 11 are complete. Oman accepted Phase 11. Phase 12 added the local availability card for the API and Telegram. See `Milestones/Phase 12.md` for verification. The source is on GitHub and the full app runs on this PC at http://localhost:5000/.

The remaining sections preserve the earlier Phase 10 handoff for historical context.

## Project
- G:\JARVIS\Faiz-Jarvis-Assistant — pnpm monorepo, Windows.
  API: artifacts/api-server (Express 5, port 5001). Web: artifacts/jarvis-assistant (React/Vite, port 5000).
  DB: lib/db (Drizzle, Postgres on Neon). Spec: lib/api-spec (OpenAPI + orval → lib/api-zod, lib/api-client-react).
- Branch phase-5-security-tools holds Phases 5–8 (… 94cab07 user is "Oman" → 52760f4 handoff for Phase 9).
  Phase 9 is on branch phase-9-document-intelligence (from 52760f4), made in a Claude Code worktree under
  .claude/worktrees/; not yet merged into phase-5-security-tools. Nothing pushed (no remote).
- Never commit artifacts/jarvis-sandbox/, py.cmd, pymod.cmd, py_script.py.
- The user is called **Oman** (never Faiz). English UI text. Jarvis replies in English or Malayalam (app switch).

## Rules (from the user)
Inspect before editing; minimal changes; no "as any"; never weaken security/tests; never print or edit .env
(the user edits it; Claude may check setting names/validity without showing values); verify with real tests;
report VERIFIED / NOT VERIFIED / FAILED / BLOCKED; integrations and new packages need approval;
no next phase without approval; stop after the final report and wait for review.

## Run / test
- API: `pnpm --filter @workspace/api-server run dev` · Web: `pnpm --filter @workspace/jarvis-assistant run dev` → http://localhost:5000
  (.claude/launch.json has jarvis-api / jarvis-web).
- `pnpm run typecheck` · `pnpm --filter @workspace/api-server run test` (343 passing, ~10 min: OCR) ·
  `pnpm --filter @workspace/jarvis-assistant run test` (5 passing) · builds: `run build` in each artifact.
- New API test files must be added to the test script in artifacts/api-server/package.json.
- Spec change: edit lib/api-spec/openapi.yaml → `pnpm --filter @workspace/api-spec run codegen`.
- DB push (from lib/db): `node --network-family-autoselection-attempt-timeout=2500 --env-file=../../artifacts/api-server/.env node_modules/drizzle-kit/bin.cjs push --config ./drizzle.config.ts`
- Live chat test: POST http://localhost:5001/api/chat with headers `Origin: http://localhost:5000`,
  `Cookie: jarvis_session=dev_session_placeholder`, body `{"message":"...","language":"en"}`; approvals:
  POST /api/approvals/:id/approve.
- Gotchas: shell heredocs halve backslashes (use Write/Edit); Windows .cmd rejects multi-line args;
  the Claude browser pane blocks microphones and window.confirm; delete temp *.tmp.ts files before typecheck.
- Phase 9 gotchas: test files that store sensitive documents import documents/sealing-test-key.ts first (a
  throwaway JARVIS_TOKEN_KEY; tests never touch the real key). Do not load artifacts/api-server/.env into the test
  run: its OPENROUTER_MODEL breaks an assistant test that expects the default. Deleting a record needs
  `?confirm=true`. OCR language data is cached in the temp folder (JARVIS_OCR_CACHE_DIR to change); never commit
  *.traineddata. A worktree has no .env: pass the primary checkout's file with --env-file.

## Architecture in one screen
- Tool registry (services/tools): strict input parsing → permission ("safe" runs; "confirmation_required" needs
  an approval bound to the exact input, 5-min expiry, one-time; "privileged" always denied) → timeout → result.
  Errors from tools reach the model; permission_denied ends the request (fails closed).
- Brain: services/ai/assistant-service.ts (system prompt, `language` en|ml, recall, tool loop, approvals resume runs).
- AI provider: OpenRouter free model (OPENROUTER_MODEL=nvidia/nemotron-3.5-super-vl:free in .env; free models are
  sometimes down/rate-limited); Claude if ANTHROPIC_API_KEY is set (not set).
- Memory (Phase 7): facts, companies, employees, applications, tasks, documents, audit events, recall search.
- Documents (Phase 9, see Milestones/Phase 9.txt): services/documents reads text/code, PDF, DOCX, RTF, XLSX, PPTX,
  ODT/ODS, and PNG/JPEG/scanned PDFs by OCR (tesseract.js + @napi-rs/canvas, 7 script groups). intelligence/ holds
  the domain-independent engine: category registry (cues, sensitivity, field schemas, guidance), classifier, facts
  with source offsets, structured fields + missing info. storage.ts seals identity/health documents (AES-256-GCM,
  JARVIS_TOKEN_KEY) and handles retention (hourly purge in src/index.ts). Tools: document_overview, document_text,
  document_passages, summarize_document_locally, compare_documents; with approval: save_document_summary,
  link_document, set_document_retention, clear_document_text. Links: jarvis_document_links.
- Telegram: services/telegram (long polling, allowlisted user, Approve/Reject buttons, send_telegram_notification).
- Google: services/google (OAuth+PKCE, AES-256-GCM tokens in jarvis_oauth_connections, refresh, revoke) +
  tools gmail_search/read/create_draft/send_email, sheets_list/info/read/find_rows/update_cells/append_row;
  writes need approval, never retried, read back; jarvis_operation_log records every operation.
  Connected account: omanfourthmail@gmail.com (Google "Testing" mode: reconnect every 7 days via
  Tools & integrations → Reconnect Google).
- Web app: HUD theme (index.css tokens + components/hud-core.tsx), Memory panel, Tools & integrations panel,
  two-click delete (lib/two-step-confirm.ts), phone slide-in menu.
- Env in artifacts/api-server/.env: DATABASE_URL, PORT, OPENROUTER_API_KEY, OPENROUTER_MODEL, TELEGRAM_BOT_TOKEN,
  TELEGRAM_ALLOWED_USER_IDS, JARVIS_TOKEN_KEY, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET.

## Status
- Phase 7: COMPLETED (Milestones/Phase 7.txt).
- Phase 8: PARTIALLY COMPLETED (Milestones/Phase 8.txt) — verified live: Telegram notifications, PDF/DOCX reading,
  Gmail, Google Sheets, tools panel. Not done: browser automation (needs Playwright approval + allowed-site list);
  government portals BLOCKED (no public APIs; UAE PASS/OTP/CAPTCHA).
- Known small issue: sheets duplicate check runs after approval (safe, nothing written).
- Phase 9: COMPLETED (Milestones/Phase 9.txt) — universal document intelligence, all 17 criteria verified incl.
  live model run. Limits: no web-app buttons for retention/clear/links (chat + API only); old binary Office
  formats unread; mixed-script documents read with one script group.

## Open items for the user
- Delete test data: Google draft "Jarvis Phase 8 draft test", sent email "Jarvis Phase 8 send test",
  spreadsheet "Jarvis Phase 8 Test"; Memory panel: phase8-live-check.pdf/.docx, "Falcon Logistics LLC" items.
- Google email "Your Google Account was recovered successfully" (12 Nov) — check if expected.
- Voice input: use Chrome or Edge at http://localhost:5000 (not the Claude browser pane).

- Review and merge phase-9-document-intelligence into phase-5-security-tools.

## Next: Phase 10
Waiting for Oman's review of Phase 9 and the Phase 10 brief. Do not start Phase 10 without approval.
Start by reading Milestones/Phase 9.txt and this file.

Requested by Oman (2026-11-27), to include in a suitable phase: browser handling like the "Claude in Chrome"
tool - open pages, read them as text, click and type, screenshots. Not started (Phase 8 left it unimplemented).
Before building, ask Oman to approve the browser package (Playwright + ~150 MB Chromium, or driving his own
Chrome) and to list the sites Jarvis may use. Design: allowed sites only; every submit, send or payment needs an
approval card; stop and hand over at logins, OTP and CAPTCHA (never type passwords); log and screenshot each action.
Government portals stay blocked for direct login.

Also open from Phase 9: documents saved before Phase 9 have no category/sensitivity in the Memory panel (they
were never analysed; the tools analyse them on the fly). A one-time backfill was offered to Oman, not yet run.
