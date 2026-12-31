# Phase 13 — Telegram and local assistant experience

Status · Local implementation complete. See Phase 13 progress.md for live verification and calling limitations.

1. Add `/status` to show Jarvis and Telegram availability.
2. Update `/help` and `/new` for commands and fresh conversations.
3. Show task progress and clear replies when the AI provider is unavailable.
4. Plan scheduled wake-up missed calls to the user's phone. Telegram's Bot API cannot place missed calls. A separate calling service would be needed. Review availability and cost before choosing one. Telegram reminder messages can also be offered.
5. Add a local terminal panel where the user can enter commands and view their output on the PC running Jarvis.
6. Create an IDE workspace with a project file tree, code editor, tabs, save controls and a terminal panel.
7. Let Jarvis help create apps and code in a selected project, explain changes and show proposed edits for review. The user can request commands and see their output in the terminal.
8. Verify the Telegram commands, wake-up options, terminal and IDE experience, then record results in the Phase 13 milestone.

## Product goal

Make Jarvis a practical personal assistant in the spirit of the fictional Jarvis, helping Oman plan work, write code, build applications and manage projects. The user stays in control of project changes and terminal commands.

Oman's rules are called **Bylaws**. Jarvis should follow active Bylaws across chat, coding and terminal workflows, and surface conflicts before acting. Bylaws guide Jarvis's decisions within applicable safety and platform limits. Jarvis must not silently change or ignore them.
