# Phase 11 — Browser dashboard

Status · Completed and accepted by Oman.

## Completed

Added a responsive browser dashboard accessible from the Jarvis sidebar and header. It supports Chrome, Edge and Firefox selection, mobile viewport mode, opening and closing sessions, page text, screenshots and optional screenshot refresh every eight seconds.

The dashboard lists page controls and presents approval cards before clicking or typing. Recent dashboard activity is retained in the current browser tab's session storage. Active browser sessions run on the API host.

## Verification

- VERIFIED: API and web TypeScript checks and production builds passed.
- VERIFIED: Live Chrome, Edge and Firefox sessions opened a page, read its text and captured a screenshot on the Windows development machine.
- FIXED: Edge driver selection and browser script serialization failed during the first live check. Both were corrected and the check passed.
- NOT VERIFIED: Dashboard click and typing approval flows have not been exercised end to end. Mobile emulation has not been verified on a physical phone.

## Commands

Run `pnpm --filter @workspace/api-server run browser:setup all --install-browser` on the API host to prepare browsers and drivers. Run `pnpm --filter @workspace/api-server run browser:check` for a headless open, read and screenshot check. The check contacts `https://example.com/`.

The API host runs the browser. A mobile device can use the dashboard to control those sessions. Firefox mobile mode uses a narrow window. Chrome and Edge use mobile emulation.
