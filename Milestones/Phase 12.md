# Phase 12 — Local availability

Status · Completed.

## Changes

Added a Local availability card to Tools & integrations. It reports API reachability, process uptime, Telegram state and the time of the last successful poll. The card refreshes every 15 seconds while visible and reports an unavailable API when the request fails.

The API classifies a Telegram poll older than 90 seconds as delayed. Telegram still requires the PC to remain awake, connected and running the Jarvis API.

## Verification

- VERIFIED: API and web TypeScript checks and production builds passed.
- VERIFIED: The local `/api/availability` endpoint responded after the API restart and reported Telegram available.
- VERIFIED: Telegram connected when the API restarted.
- NOT VERIFIED: The card has not been visually inspected in the built-in browser.
