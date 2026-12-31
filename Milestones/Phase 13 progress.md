# Phase 13 progress

Status · In progress

## Completed

- Added a Bylaws editor in the workspace and sidebar. Rules are saved by the local API and included in Jarvis replies from the web app and Telegram.
- Added Telegram /status and updated /help. /new already starts a fresh conversation.
- Added a persistence test for Bylaws.

## Verification

- API and assistant typechecks passed individually.
- API and assistant production builds passed.
- Bylaws persistence test passed.
- The workspace-wide typecheck also encountered a Vite type mismatch in the separate mockup sandbox.

## Using Bylaws

Open Bylaws in the local workspace, enter rules, and save. By default the API stores them in .jarvis/bylaws.json relative to its working directory. Set JARVIS_BYLAWS_FILE to use another persistent location. The file is local to the API instance and is excluded from Git by default.

Bylaws are supplied to the model as preferences. Model compliance is not guaranteed, and applicable safety and platform limits still apply. Structured checks for individual actions remain to be designed.

## Remaining

- Verify live Telegram replies and status on the configured instance.
- Implement wake-up reminders and evaluate a separate calling provider for missed calls.
- Build the terminal and IDE workspace, and integrate project editing.
- Verify the complete workflow and record the results.
