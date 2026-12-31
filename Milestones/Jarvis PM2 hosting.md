# Jarvis PM2 hosting

Jarvis runs under PM2 as jarvis-api and jarvis-web. The API uses the local artifacts/api-server/.env file. Telegram polling runs in the single API process.

From the project root:

- pnpm run pm:start builds the API and starts or restarts the two Jarvis processes.
- pnpm run pm:restart rebuilds and restarts them.
- pnpm run pm:status shows PM2 status.
- pnpm run pm:logs shows API logs.
- pnpm run pm:stop stops the two Jarvis processes.

The PM2 process list was saved on this PC. Windows startup after a reboot is not configured by this change. After reboot, run pnpm run pm:start to start Jarvis again.

The website is at http://localhost:5000 and the API is on port 5001. The web process runs Vite for local use.

Verification: PM2 reported both processes online, the API health endpoint responded, and the web page returned HTTP 200. Telegram connection was checked after startup.
