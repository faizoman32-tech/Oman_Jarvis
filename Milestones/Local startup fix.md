# Local startup fix

The development server returned the HTML shell but failed to compile `main.tsx` because the React Babel plugin could not load a dependency. The Jarvis Vite configuration now uses Vite's built-in automatic JSX transform.

The web entry, app module, browser dashboard module and stylesheet returned HTTP 200 after the server restarted. The API health endpoint also returned HTTP 200. Built-in browser inspection was unavailable in this chat, so visual rendering remains unverified.

The built-in transform does not provide React Fast Refresh. Reload the page after editing components during development.
