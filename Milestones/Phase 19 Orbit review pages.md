# Phase 19 — Orbit review pages

Status · Implemented

`/orbit review` now includes Previous and Next buttons when more than eight open Opportunities exist. Pages are ordered by most recent update, with a stable tie-breaker. A stale page number is clamped to the available range.

Reviewing an item and its state actions work as before. The page buttons do not change record states.

## Verification

API typecheck and local Telegram simulation passed. The simulation covered two pages, navigation in both directions and an out-of-range page. Live phone interaction remains unverified.
