# GitHub Pages deployment

The Pages workflow builds and publishes the Jarvis web interface from `main` using GitHub Actions. The project base path is `/Oman_Jarvis/`.

GitHub Pages serves the static interface. The API, database and browser automation require a separate running host. The Pages build displays a preview notice and disables chat submission.

The Pages build succeeded locally. The GitHub Actions deployment result is available in the repository's Actions tab. If Pages cannot be enabled by the workflow, select GitHub Actions under Settings → Pages.
