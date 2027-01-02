# Phase 21 — Jarvis coding agent

## Delivered

Jarvis can plan and propose changes to multiple files in the configured workspace. It reads selected project files, generates a reviewable plan and checks that files have not changed before applying it.

Open **Builder** on the home screen or **Coding agent & IDE** in the sidebar. The panel supports plan review, applying files, dependency installation, project checks and starting or stopping a project app. Existing package scripts named start or dev are supported for running an app. Output appears in the panel.

Chat and Telegram can also request a coding task. The assistant can prepare a plan, ask for approval to apply it, and ask for approval to install, build, test or run the project. A plan ID can be loaded in the coding panel for full file review. The running app status and recent output can be requested in chat.

## Example

Ask “Build a small calculator web app in my workspace, then run its build and start it.” Review each approval. Ask for a revision if a check fails.

## Limits

The configured workspace defaults to `.jarvis/projects/default` relative to the API working directory. Set `JARVIS_WORKSPACE_DIR` to use a different project. Plans are held in API memory for 30 minutes and expire on restart. Each plan supports up to 12 text files. The existing command runner limits install and check commands to 60 seconds. App start/dev processes run until stopped or exited. Some projects will need additional setup or manual steps.

AI planning uses the configured provider and consumes its allowance. A plan typically uses two provider requests. Generated code requires review and testing.

## Verification

API and web typechecks passed. Local tests used a simulated provider to verify planning, file application, stale-file detection, project checks and app start/stop. The web tests passed. Live provider generation has not been verified in this phase.
