# Jarvis — Current handover

## State

The documented milestones now reach Phase 23. Phase 23 adds Telegram photo text reading. Phase 22 adds Malayalam-first Telegram voice transcription. Phase 21 adds the coding agent. Phase 19 adds paginated Orbit review. Phase 20 adds an Android-installable web app. Phases 14–18 cover language preferences, assisted form filling, Profile Pack storage and sharing, Orbit matching and tracking, and guided Telegram review. Historical milestones retain the details for earlier phases.

The local API and web app run under PM2 on this Windows PC. Open http://localhost:5000/ on this PC. Telegram polling runs in the API process. GitHub Pages hosts a static preview and does not run the local API.

## Operating notes

Run commands from the Jarvis project root.

- `pnpm run pm:status` shows the local processes.
- `pnpm run pm:restart` rebuilds the API and restarts the processes.
- `pnpm --filter @workspace/api-server run typecheck` checks the API.
- `pnpm --filter @workspace/api-server run test` runs the API suite. OCR tests can take several minutes.
- `pnpm --filter @workspace/jarvis-assistant run test` runs the web tests.
- `pnpm --filter @workspace/jarvis-assistant run build` builds the web app.

Keep the PC signed in, awake and online for Telegram delivery. The Windows startup shortcut is documented in the startup milestone. Local data under .jarvis is not committed to GitHub. Back it up separately if needed.

## Telegram vocabulary and commands

Use **Opportunity** for a listing and **Profile Pack** for the saved document. Use original text for exact site labels, filenames and links when needed.

- Send a document with caption `/pack` to save the Profile Pack. `/pack` alone shows its name.
- `/orbit match typist Dubai` ranks public results by simple local word overlap.
- `/orbit find typist Dubai` searches without ranking.
- `/orbit save company | role | https://example.com/position` saves a record.
- `/orbit review` opens guided review buttons. `/orbit list` lists records.
- `/orbit set ID sent` records a submission after it has happened and schedules a seven-day reminder.
- `/orbit follow ID at 10 am tomorrow` schedules a custom reminder.

## Remaining live checks

- Check guided buttons and notification delivery from the user's phone.
- Verify a real user-selected site with the user present. Custom widgets, hidden file fields, login and multi-page flows may need manual handling. No real application was submitted during local verification.
- Calling requires a separate provider and remains unconfigured. The implemented wake-up option is Telegram reminders.
- Browser and AI availability depend on the host and configured services. Check actual results before claiming completion.

## Prompt for the next assistant

Continue the Jarvis project in the current workspace. Read this handover and the latest milestones first. The documented milestones reach Phase 21. Preserve the user's Opportunity and Profile Pack terminology in user-facing replies. Follow the user's Bylaws within applicable limits. Inspect current state before changing files, preserve existing work, and verify changes locally. Keep milestone records and report what was verified and what still needs live user interaction. Do not claim a site submission, phone delivery or provider integration without evidence. If no further phase is defined, report the remaining concrete checks and ask for the next goal. Update this handover before ending the session.

## Verification at handover

API typecheck passed. API suite passed 363 tests. Web typecheck, 5 tests and production build passed. The build emitted existing source-map and module directive warnings. Local health and Telegram polling responded. Guided review and reminder scheduling were exercised with a local Telegram simulation.

## Android

See Phase 20 Android installable workspace.md. The PWA is built locally. HTTPS hosting and a compatible live API are still needed for phone use. No cloud deployment or physical phone test was performed.

## Coding agent

See Phase 21 Coding agent.md. The agent is available in chat and the Builder panel, using the configured local workspace. Provider generation still needs a live check.
