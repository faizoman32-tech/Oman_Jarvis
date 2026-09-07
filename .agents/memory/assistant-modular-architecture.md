---
name: Assistant modular architecture
description: Boundary decisions for extending Jarvis with tools and integrations safely.
---

Jarvis provider calls, assistant orchestration, tools, conversation history, memory, integrations, and activity logging are separate server-side seams; tools are allowlisted and permission-gated.

**Why:** Future integrations should be added behind explicit boundaries without giving model output direct operating-system or credential access.

**How to apply:** Add new capabilities through the Tool Registry or Integration Registry, keep provider transport unaware of business actions, and audit only sanitized metadata.