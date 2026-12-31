# Phase 10 — Browser integration

## Implementation

Added Jarvis browser tools for opening pages, reading visible text, taking screenshots, clicking controls, typing into fields, and closing sessions. Chrome, Edge, and Firefox are selectable. Chrome and Edge support mobile emulation, while Firefox mobile mode uses a narrow window.

Clicking and typing use Jarvis approval cards. Browser sessions are managed on the API server. Screenshots can be displayed in chat.

## Deployment

The machine running the API needs the selected browser installed. Selenium may download a matching browser driver on first use. A hosted server needs a graphical display for visible browser windows, or can set `JARVIS_BROWSER_HEADLESS=1` for headless operation. Mobile users control the browser running on the API host.

Optional executable paths are `JARVIS_BROWSER_CHROME_PATH`, `JARVIS_BROWSER_EDGE_PATH`, and `JARVIS_BROWSER_FIREFOX_PATH`.

## Browser setup

On the API host, run `pnpm --filter @workspace/api-server run browser:setup all --install-browser` after installing workspace dependencies. Replace `all` with a browser name to prepare one browser. Selenium Manager downloads matching drivers and attempts a managed browser download when the browser is missing and `--install-browser` is set. Paths are saved under `artifacts/api-server/.local/browser/` and reused by the API. Rerun after browser updates or host moves.

VERIFIED: Setup completed on the Windows development machine for Chrome, Edge, and Firefox. The installed browser paths and matching drivers were found by Selenium Manager.

## Verification

- VERIFIED: API and web TypeScript checks passed.
- VERIFIED: API and web production builds passed. Vite reported a source map warning for the tooltip component.
- NOT VERIFIED: Live browser sessions and model driven approvals have not been exercised in this phase. Browser driver availability depends on the deployment host.

The workspace dependency installation was repaired after an interrupted install. Two existing UI component types were adjusted for the installed React types.
