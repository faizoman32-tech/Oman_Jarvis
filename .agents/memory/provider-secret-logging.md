---
name: Provider secret logging
description: Security rule for logging failures from server-side provider API calls.
---

Never log raw exception messages or upstream response bodies from credentialed provider requests. Log only sanitized status, error type, or a fixed failure label.

**Why:** Network and provider errors can include authorization headers, API keys, or echoed request details; those values must not reach application logs or client responses.

**How to apply:** When adding or changing a provider proxy, keep credentialed request construction server-side and make every error path return the normal safe fallback while logging only allowlisted metadata.