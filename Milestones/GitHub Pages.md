# GitHub Pages deployment

The Pages workflow builds and publishes the Jarvis web interface from `main` using GitHub Actions. The project base path is `/Oman_Jarvis/`.

GitHub Pages serves the static interface. The API, database and browser automation require a separate running host. The Pages build displays a preview notice and disables chat submission.

The Pages build succeeded locally and on GitHub. The first workflow failed at automatic Pages enablement because the default token cannot enable Pages. The workflow now deploys directly. Select GitHub Actions under Settings → Pages if GitHub reports that Pages is disabled. Deployment results appear in the Actions tab.

The deployment run [52969353362](https://github.com/faizoman32-tech/Oman_Jarvis/actions/runs/52969353362) subsequently succeeded. The published site returned HTTP 200.
