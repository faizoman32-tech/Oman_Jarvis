# Phase 18 — Guided Orbit review

Status · Implemented

Send `/orbit review` in Telegram to choose from the eight most recently updated open Opportunities. Use `/orbit review ID` to open a specific record. The review shows the saved link and available state actions as buttons.

Buttons can mark reviewing, mark follow-up or close a record where applicable. Old buttons cannot repeat an unavailable transition. Mark sent explicitly with `/orbit set ID sent` only after submission. That command schedules the existing seven-day reminder. Use `/orbit follow ID at 10 am tomorrow` for a custom reminder.

The review flow does not open a site or submit anything automatically. Ask Jarvis about the saved link for assisted browser work and review its approvals.

## Verification

The local Telegram simulation passed selection, state updates and stale-button handling. Orbit storage and matching tests passed. The API typecheck passed. Live button delivery on your phone remains to be checked.
