# Windows sign-in startup

Jarvis starts its API and web processes through PM2 when the current Windows user signs in. The shortcut is named Jarvis PM2 in the user Startup folder. It points to the installed Node executable, project PM2 CLI and ecosystem.config.js.

Run pnpm run pm:startup from the project root to recreate the shortcut if the project moves. To disable automatic startup, open shell:startup and remove the Jarvis PM2 shortcut. PM2 can still be started manually with pnpm run pm:start.

The shortcut and its paths were verified on this PC. A full Windows sign-out or reboot was not performed. The PC must be signed in and awake for Telegram delivery.
