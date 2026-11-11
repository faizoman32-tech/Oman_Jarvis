# JARVIS — Handoff brief (2026-11-06)

Paste this into a new chat to continue.

## Project
- Path: `G:\JARVIS\Faiz-Jarvis-Assistant` (pnpm monorepo, Windows).
- `artifacts/api-server` (Express 5, port 5001), `artifacts/jarvis-assistant` (React/Vite, port 5000, proxies `/api`),
  `lib/db` (Drizzle/Postgres on Neon), `lib/api-spec` (OpenAPI → orval → `lib/api-client-react`, `lib/api-zod`).
- Branch: `phase-5-security-tools` (not merged to main, nothing pushed; no GitHub remote — build locally only).
- Commits: `cba5e75` Phase 5 → `8c3163e` Phase 6 → `76d30d8` Claude provider. **Phase 7 + Telegram work is UNCOMMITTED.**
- Git author set per-repo: `faizoman32 <faizoma32@gmail.com>`. Never commit `artifacts/jarvis-sandbox/`, `py.cmd`, `pymod.cmd`, `py_script.py`.

## User rules (always)
Inspect before editing; minimal changes; no `as any`; never weaken auth/validation/tests; never print or edit `.env`
(user edits it); never expose keys; verify with real tests before claiming success; report VERIFIED / NOT VERIFIED /
FAILED / BLOCKED; integrations need explicit approval; don't start the next phase without approval.

## How to run / test
- Servers: `pnpm --filter @workspace/api-server run dev` and `pnpm --filter @workspace/jarvis-assistant run dev`, then http://localhost:5000.
- Typecheck: `pnpm run typecheck`. Tests: `pnpm --filter @workspace/api-server run test` (146 passing at end of Phase 7),
  `pnpm --filter @workspace/jarvis-assistant run test` (5 passing). Builds: `run build` for each.
- The api-server test script lists test files explicitly in `artifacts/api-server/package.json` — add new test files there.
- DB schema changes: edit `lib/db/src/schema/*.ts`, then from `lib/db`:
  `node --network-family-autoselection-attempt-timeout=2500 --env-file=../../artifacts/api-server/.env node_modules/drizzle-kit/bin.cjs push --config ./drizzle.config.ts`
  (the timeout flag is required: Neon handshakes exceed Node's 250 ms default).
- Tooling gotcha: inline heredocs in the Bash tool halve backslashes (`\b` became a backspace byte). Use the Write/Edit
  tools or script files for any code containing backslashes.

## What each phase delivered
- **Phase 5**: auth (API key / session / dev-only local trust with Origin + Host checks), CORS limited to the app,
  rate limits, sandboxed `file_ops`, Brave `web_search` (needs `BRAVE_SEARCH_API_KEY`), conversations API.
- **Phase 6**: agent loop recovery (tool errors back to the model, budgets, no duplicate calls), approvals that resume
  the task (chained approvals), task runs table + streaming `/api/chat/stream` (SSE) + cancel + idempotent `clientRequestId`,
  frontend live steps / Stop / approval countdown & restore.
- **Claude provider**: `services/ai/anthropic.ts` (official SDK), used when `ANTHROPIC_API_KEY` is set, else OpenRouter
  (free tier: 50 req/day, resets 00:00 UTC = 04:00 user time). No Anthropic key added yet.
- **Phase 7 (memory)**: tables companies/employees/applications/tasks/documents/memory_events (+ facts archive);
  services `records/`, `documents/`, `recall/`, `security/secrets.ts`; server-built chat history (other owner's
  conversation → 404); automatic grounded retrieval + tools `recall`, `get_record_history`, `save_company`,
  `save_employee`, `save_application`, `save_task`; `/api/records/*`, `/api/documents`, `/api/recall`, facts archive in
  OpenAPI; Memory panel now opens (sidebar + header) with sections, history, correction, archive, delete, upload.
  Report: `Milestones/Phase 7.txt`. Status: **PARTIALLY COMPLETED — only Telegram missing**.

## Current task: Telegram integration (user approved "Build Telegram")
Done (typecheck passes, NOT yet tested):
- `lib/db/src/schema/channels.ts` — `jarvis_channel_links` (applied to DB with push).
- `artifacts/api-server/src/services/telegram/client.ts` — Bot API over fetch (getMe, getUpdates, sendMessage with
  4096-char splitting, sendChatAction, answerCallbackQuery, editMessageReplyMarkup); token never logged.
- `services/telegram/bot.ts` — long polling; allowlist by Telegram user id, private chats only; acts as client
  `jarvis-local` (shares memory + conversations with the web app); one conversation per chat via channel links;
  `/new`, `/help`; per-user 20 msg/min; dedupe via `clientRequestId = telegram-<update_id>`; approvals as inline
  Approve/Reject buttons (`ap:<uuid>:a|r`), reject settles the run; 401 stops polling, 409/network back off.
- `services/telegram/index.ts` (start/stop/status), `services/integrations/index.ts` (live connected list),
  `routes/integrations.ts` (`GET /api/integrations/telegram`), startup in `src/index.ts`.
- Env (user adds to `artifacts/api-server/.env`): `TELEGRAM_BOT_TOKEN` (from @BotFather),
  `TELEGRAM_ALLOWED_USER_IDS` (comma-separated ids, from @userinfobot). Optional `TELEGRAM_API_BASE` (tests).

Remaining:
1. Write `artifacts/api-server/src/services/telegram/telegram.test.ts` against a local fake Bot API server
   (allowed user reply + persistence + history; strangers/group ignored with no model call; duplicate update runs
   once; /new, /help; approve/reject buttons incl. stranger pressing; long-reply split; provider error message;
   401 stops polling; token never in status/logs; config parsing; non-text message). Register it in package.json.
2. Full regression: typecheck, all tests, both builds.
3. User adds token + allowed id, restart API, check `GET /api/integrations/telegram`, send real Telegram messages
   (normal question, memory question shared with web, an approval), verify.
4. Update `Milestones/Phase 7.txt` (criterion 7 → VERIFIED, status COMPLETED if live check passes), add
   Telegram env vars to `replit.md`, commit with Co-Authored-By line.

## Open items for the user
- Delete Phase 7 live-test data from the Memory panel / sidebar: company "Falcon Logistics LLC" (+ its application,
  task "Get MOA attested for Falcon", document `fta-notice-phase7.txt`) and four "Phase 7 live check" conversations
  (the agent was not permitted to delete them).
- Optional: Brave key (web search), Anthropic key (Claude), chat Markdown rendering, PDF/DOCX text extraction.
