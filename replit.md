# Jarvis Assistant

Jarvis is Faiz's mobile-first personal assistant for bilingual chat, browser voice controls, and practical typing centre support.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server (port 5001)
- `pnpm --filter @workspace/jarvis-assistant run dev` — run the Jarvis web app (port 5000)
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- Required secret: `OPENROUTER_API_KEY` — server-side OpenRouter key for free-tier models; when absent, chat returns a clear configuration error
- Optional env: `OPENROUTER_MODEL` — must end in `:free`; defaults to the catalog-verified `nvidia/nemotron-3-ultra-550b-a55b:free`
- AI provider: Claude (Anthropic API, official `@anthropic-ai/sdk`) is used when `ANTHROPIC_API_KEY` is set; otherwise OpenRouter. Force one with `JARVIS_AI_PROVIDER=anthropic|openrouter`. Optional `ANTHROPIC_MODEL` (default `claude-opus-5-5`; e.g. `claude-sonnet-5-5` or `claude-haiku-5-5` for lower cost). Claude requests opt into server-side refusal fallback (`fallbacks: "default"`) on models that support it. Anthropic usage is paid per token.
- Optional env: `BRAVE_SEARCH_API_KEY` — server-side Brave Search API key; when absent, the `web_search` tool is not offered to the model
- Optional env: `TELEGRAM_BOT_TOKEN` (from @BotFather) and `TELEGRAM_ALLOWED_USER_IDS` (comma-separated numeric Telegram user ids, from @userinfobot) — when both are set, the API long-polls Telegram (no public URL needed) and answers those users' private chats as the local owner, sharing memory and conversations with the web app; everyone else is ignored. Status: `GET /api/integrations/telegram`. Optional `TELEGRAM_API_BASE` (default `https://api.telegram.org`). Only one program may poll a bot token at a time.
- Optional env: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (a Google Cloud OAuth client of type "Web application" with redirect URI `http://localhost:5001/api/integrations/google/callback`) and `JARVIS_TOKEN_KEY` (32 random bytes, base64: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`) — enable Gmail and Google Sheets tools. Connect from the web app (Tools & integrations → Connect Google). Tokens are stored AES-256-GCM-encrypted in `jarvis_oauth_connections`; changing `JARVIS_TOKEN_KEY` requires reconnecting. Reading runs automatically; drafts, sheet changes and sending email need approval. In Google's "Testing" mode access ends every 7 days (reconnect). Optional `GOOGLE_REDIRECT_URI`.
- Streaming chat: `POST /api/chat/stream` (Server-Sent Events) with task tracking in `jarvis_agent_runs`; `GET /api/runs/:id`, `GET /api/runs?conversationId=`, `POST /api/runs/:id/cancel`. See `Milestones/Phase 6.txt`.

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5
- DB: PostgreSQL + Drizzle ORM
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec)
- Build: esbuild (CJS bundle)

## Where things live

- `artifacts/jarvis-assistant/src/App.tsx` — responsive chat shell, browser speech recognition, and speech synthesis
- `artifacts/jarvis-assistant/src/index.css` — Jarvis visual system and responsive styling
- `artifacts/api-server/src/routes/assistant.ts` — request validation and assistant API boundary
- `artifacts/api-server/src/services/ai/` — provider abstraction, OpenRouter free-tier transport, and tool-aware assistant orchestration
- `artifacts/api-server/src/services/tools/` — explicit Tool Registry and safe tool implementations
- `artifacts/api-server/src/services/conversation/` — conversation sanitization and provider message construction
- `artifacts/api-server/src/services/memory/` — request-scoped memory seam for future durable memory
- `artifacts/api-server/src/services/integrations/` — empty integration seam; no external services connected
- `artifacts/api-server/src/services/audit/` — sanitized activity/audit logging
- `lib/api-spec/openapi.yaml` — source of truth for the assistant chat contract

## Architecture decisions

- The browser never receives `OPENROUTER_API_KEY`; all model calls go through the shared API server.
- OpenRouter is restricted to model IDs ending in `:free`; there is no paid-model or DeepSeek fallback.
- The assistant sends recent conversation history with each request and stores the active conversation in versioned browser storage so it survives refreshes.
- AI orchestration may execute only tools exposed by the server-side Tool Registry; it never accepts arbitrary operating-system commands.
- Tools declare a name, description, input schema, execution function, and permission level. Confirmation-required tools are blocked until explicitly confirmed.
- Voice input/output use browser-native APIs so the first version needs no audio storage or third-party voice service.
- Missing keys and AI provider failures return explicit, safe API errors; the client never turns provider failures into fabricated assistant replies.

## Product

- English and Malayalam chat with a practical, business-focused Jarvis personality
- Safe `get_current_time` tool with provider-neutral function-calling round trips
- Text input plus browser SpeechRecognition microphone input
- Browser SpeechSynthesis voice replies with per-message speak controls
- Responsive mobile/desktop console with starter prompts, retry, copy, and new conversation controls

## User preferences

- The user requested a dark Jarvis/Iron Man inspired interface and a practical typing-centre focus.

## Gotchas

- Live OpenRouter responses depend on the configured key and the selected free model's availability/rate limits; upstream failures are retried when transient and then shown as a real error.
- SpeechRecognition support varies by browser; the composer remains available everywhere.

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
