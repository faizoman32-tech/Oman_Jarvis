---
name: Client disconnect detection
description: Node request lifecycle signals to use when cancelling work after an HTTP client leaves.
---

Treat `IncomingMessage.destroyed` as an unreliable disconnect indicator after request-body parsing; it can be true while the client is still waiting for the response.

**Why:** Using that property as an initial or catch-path disconnect check caused legitimate assistant requests to skip their responses.

**How to apply:** Track `req`'s `aborted` event and the response's `close` event, and guard response work with the tracked disconnect state plus response writability.