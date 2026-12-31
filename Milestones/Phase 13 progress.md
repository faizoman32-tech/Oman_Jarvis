# Phase 13 progress

Status · Local implementation complete, live integrations pending

## Delivered

- Bylaws editor with persistent API storage and model context for web and Telegram replies.
- Telegram /status, /help and /new commands.
- Local IDE with project file tree, editor tabs, save controls, and Jarvis-generated edit proposals that the user can review and apply.
- Local command panel with output and exit codes. Commands run on the API machine in the configured project folder. Interactive programs are unsupported and commands have a 60-second limit.
- One-time Telegram reminders with persistent scheduling and delivery status.

## Using the workspace

Open **IDE, terminal & reminders** in the sidebar. The default project folder is .jarvis/projects/default relative to the API working directory. Set JARVIS_WORKSPACE_DIR to use an existing project folder. The command panel executes commands on the API machine.

Set JARVIS_REMINDERS_FILE to change the reminder storage location. The API and Telegram bot must be running for delivery. Pending reminders become eligible when the bot is available. Failed deliveries are shown in the reminder list.

Bylaws are stored in .jarvis/bylaws.json by default. Set JARVIS_BYLAWS_FILE to change the location. Bylaws guide model replies and proposals. Free-text compliance is not guaranteed, and applicable safety and platform limits still apply.

## Verification

- API and assistant typechecks and production builds passed.
- Bylaws persistence, reminder persistence, project file operations and a local command test passed.
- The full workspace typecheck previously reported a Vite type mismatch in the separate mockup sandbox.

## Live dependencies and limitations

- Live Telegram delivery and AI proposals require the configured bot and AI provider. Live delivery and provider calls were not verified in this session.
- Telegram bots cannot place phone calls. Missed-call wake-ups require a separate calling provider, which has not been configured or implemented. Telegram messages are available as the implemented wake-up option.
- GitHub Pages serves the static preview. The workspace, commands and reminders require the running local API.
