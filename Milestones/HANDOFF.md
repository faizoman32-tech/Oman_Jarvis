# JARVIS — Handoff for Phase 9 (2026-11-13)

## Project
- G:\JARVIS\Faiz-Jarvis-Assistant — pnpm monorepo, Windows.
  API: artifacts/api-server (Express 5, port 5001). Web: artifacts/jarvis-assistant (React/Vite, port 5000).
  DB: lib/db (Drizzle, Postgres on Neon). Spec: lib/api-spec (OpenAPI + orval → lib/api-zod, lib/api-client-react).
- Branch phase-5-security-tools. Latest commits: fc80172 Phase 7 → 1af4432 Phase 8 → c1623f3 UI fixes →
  f222bed HUD redesign → 94cab07 user is "Oman". Nothing pushed (no remote).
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
- `pnpm run typecheck` · `pnpm --filter @workspace/api-server run test` (215 passing) ·
  `pnpm --filter @workspace/jarvis-assistant run test` (5 passing) · builds: `run build` in each artifact.
- New API test files must be added to the test script in artifacts/api-server/package.json.
- Spec change: edit lib/api-spec/openapi.yaml → `pnpm --filter @workspace/api-spec run codegen`.
- DB push (from lib/db): `node --network-family-autoselection-attempt-timeout=2500 --env-file=../../artifacts/api-server/.env node_modules/drizzle-kit/bin.cjs push --config ./drizzle.config.ts`
- Live chat test: POST http://localhost:5001/api/chat with headers `Origin: http://localhost:5000`,
  `Cookie: jarvis_session=dev_session_placeholder`, body `{"message":"...","language":"en"}`; approvals:
  POST /api/approvals/:id/approve.
- Gotchas: shell heredocs halve backslashes (use Write/Edit); Windows .cmd rejects multi-line args;
  the Claude browser pane blocks microphones and window.confirm; delete temp *.tmp.ts files before typecheck.

## Architecture in one screen
- Tool registry (services/tools): strict input parsing → permission ("safe" runs; "confirmation_required" needs
  an approval bound to the exact input, 5-min expiry, one-time; "privileged" always denied) → timeout → result.
  Errors from tools reach the model; permission_denied ends the request (fails closed).
- Brain: services/ai/assistant-service.ts (system prompt, `language` en|ml, recall, tool loop, approvals resume runs).
- AI provider: OpenRouter free model (OPENROUTER_MODEL=nvidia/nemotron-3.5-super-vl:free in .env; free models are
  sometimes down/rate-limited); Claude if ANTHROPIC_API_KEY is set (not set).
- Memory (Phase 7): facts, companies, employees, applications, tasks, documents, audit events, recall search.
- Documents: services/documents — text formats + PDF (unpdf) + DOCX (mammoth); scanned PDFs reported "no text, no OCR".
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

## Open items for the user
- Delete test data: Google draft "Jarvis Phase 8 draft test", sent email "Jarvis Phase 8 send test",
  spreadsheet "Jarvis Phase 8 Test"; Memory panel: phase8-live-check.pdf/.docx, "Falcon Logistics LLC" items.
- Google email "Your Google Account was recovered successfully" (12 Nov) — check if expected.
- Voice input: use Chrome or Edge at http://localhost:5000 (not the Claude browser pane).

## Next: Phase 9 (Document Intelligence)
The user will paste the Phase 9 brief. Start by reading Milestones/Phase 8.txt and this file, investigate the
existing document pipeline (services/documents, recall, records), then plan and implement per the brief.
