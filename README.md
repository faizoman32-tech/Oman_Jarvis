# Jarvis

## Run on this PC

From the project root, run `pnpm install` once, then `pnpm run start:local` to start both the API and web interface. Open http://localhost:5000/. Keep the terminal open while Jarvis is running and press Ctrl+C to stop it. The API uses port 5001.

The source is stored on GitHub. The GitHub Pages site is a static preview. Use the local address for chat, memory and browser controls. Configure the API's local environment file on this PC before starting.

Jarvis is a pnpm workspace for a personal assistant. The web app, API, shared packages, and project notes are kept in separate folders so you can find the right part quickly.

## Start Jarvis

From this folder, install dependencies and run the two app parts in separate terminals:

```powershell
pnpm install
pnpm --filter @workspace/api-server run dev
pnpm --filter @workspace/jarvis-assistant run dev
```

Open the local address printed by Vite (usually `http://localhost:5000`). The API uses port 5001. Configure required API secrets in the appropriate local `.env` file; never copy or share secret values.

Useful workspace commands:

```powershell
pnpm run typecheck
pnpm run build
pnpm --filter @workspace/api-server run test
pnpm --filter @workspace/jarvis-assistant run test
```

## Folder guide

| Path | What it contains |
| --- | --- |
| `artifacts/jarvis-assistant/` | Jarvis web interface (React and Vite) |
| `artifacts/api-server/` | Backend API, assistant logic, and integrations |
| `lib/db/` | Database schema, migrations, and Drizzle setup |
| `lib/api-spec/` | OpenAPI definition; the API contract source of truth |
| `lib/api-zod/` | Generated API validation types |
| `lib/api-client-react/` | Generated React API client |
| `scripts/` | Small workspace utility scripts |
| `Milestones/` | Phase notes and handoff documentation |
| `attached_assets/` | Project-provided assets |
| `artifacts/mockup-sandbox/` | Standalone UI mockup workspace |

## Copying the project

To move or back up the project, copy the project folders and configuration files together, keeping their names and relative paths. In particular, keep `artifacts/`, `lib/`, `scripts/`, `package.json`, `pnpm-workspace.yaml`, and `pnpm-lock.yaml` together. Then run `pnpm install` in the copied root folder.

Do not copy `node_modules/` (it is recreated by install), local `.env` files (they contain secrets), or temporary `artifacts/jarvis-sandbox/` files. The root `.gitignore` excludes those local and temporary files.

## Change the API contract

Edit `lib/api-spec/openapi.yaml`, then regenerate the client and validation code:

```powershell
pnpm --filter @workspace/api-spec run codegen
```

See [Milestones/HANDOFF.md](Milestones/HANDOFF.md) for development notes and [replit.md](replit.md) for the Replit setup.

## Browser tools

Phase 10 adds browser tools for Chrome, Edge, and Firefox. The browser runs on the machine hosting the API. Mobile mode uses a mobile viewport and, for Chrome and Edge, browser emulation. A phone can access Jarvis through a deployed web app, but the tools still run on the API host.

Install the chosen browser on the API host. Selenium may download the matching driver on first use. Set `JARVIS_BROWSER_HEADLESS=1` for a host without a graphical desktop. Optional browser executable paths are `JARVIS_BROWSER_CHROME_PATH`, `JARVIS_BROWSER_EDGE_PATH`, and `JARVIS_BROWSER_FIREFOX_PATH`.

Run setup on the machine hosting the API after `pnpm install`.

```powershell
pnpm --filter @workspace/api-server run browser:setup all --install-browser
```

Use `chrome`, `edge`, or `firefox` in place of `all` to prepare one browser. Setup detects installed browsers and downloads matching drivers. With `--install-browser`, Selenium Manager also attempts to download a managed browser if none is available. Without that flag, setup only prepares drivers for installed browsers. It saves paths in the API folder’s `.local/browser/browsers.json`. Rerun setup after updating a browser or moving the API to another host. Downloads require internet access and write access to the Selenium cache.

GitHub Pages can host static web files only. Jarvis also needs a running API and database. A hosted deployment needs an API host with browser and driver support. See [Phase 10](Milestones/Phase%2010.md) for verification status.
