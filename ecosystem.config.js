const path = require("node:path");
const root = __dirname;

module.exports = {
  apps: [
    {
      name: "jarvis-api",
      cwd: path.join(root, "artifacts", "api-server"),
      script: "./dist/index.mjs",
      node_args: ["--enable-source-maps"],
      exec_mode: "fork",
      instances: 1,
      autorestart: true,
      watch: false,
      env: { PORT: "5001" },
    },
    {
      name: "jarvis-web",
      cwd: path.join(root, "artifacts", "jarvis-assistant"),
      script: path.join(root, "artifacts", "jarvis-assistant", "node_modules", "vite", "bin", "vite.js"),
      args: ["--config", "vite.config.ts", "--host", "0.0.0.0"],
      exec_mode: "fork",
      instances: 1,
      autorestart: true,
      watch: false,
      env: { PORT: "5000" },
    },
  ],
};
