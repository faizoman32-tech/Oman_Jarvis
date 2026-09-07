---
name: Assistant provider failures
description: Reliability rule for Jarvis AI provider outages and account errors.
---

Jarvis must surface missing-key, timeout, quota, authentication, network, and empty-response failures as explicit user-visible errors; it must never invent a reply when DeepSeek is unavailable.

**Why:** A plausible fallback can make users believe an important business request was completed when no model response was produced.

**How to apply:** Keep provider error messages sanitized, retry only transient failures, and preserve the normal chat UI error/retry flow for all terminal failures.