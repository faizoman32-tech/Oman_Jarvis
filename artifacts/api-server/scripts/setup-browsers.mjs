import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const packageDir = path.dirname(require.resolve("selenium-webdriver/package.json"));
const platform = { win32: "windows", darwin: "macos", linux: process.arch === "arm64" ? "linux-arm64" : "linux-x86_64" }[process.platform];
if (!platform) throw new Error(`Unsupported platform: ${process.platform}`);
const manager = path.join(packageDir, "bin", platform, process.platform === "win32" ? "selenium-manager.exe" : "selenium-manager");
const engines = ["chrome", "edge", "firefox"];
const args = process.argv.slice(2);
const installBrowser = args.includes("--install-browser");
const requested = args.filter((arg) => arg !== "--install-browser");
const selected = requested.length === 0 ? ["chrome"] : requested.includes("all") ? engines : [...new Set(requested)];
if (selected.some((engine) => !engines.includes(engine))) {
  console.error("Usage: node scripts/setup-browsers.mjs [chrome|edge|firefox|all] [--install-browser]");
  process.exit(1);
}
if (!existsSync(manager)) throw new Error(`Selenium Manager is missing. Run pnpm install first. Expected ${manager}`);

const configDir = path.resolve(process.cwd(), ".local", "browser");
const manifestPath = path.join(configDir, "browsers.json");
let manifest = {};
try { manifest = JSON.parse(await readFile(manifestPath, "utf8")); } catch (error) {
  if (error?.code !== "ENOENT") throw error;
}

function runManager(engine, extra) {
  return new Promise((resolve, reject) => {
    const child = spawn(manager, ["--browser", engine, "--output", "json", "--avoid-stats", "--timeout", "300", ...extra], { windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => {
      try {
        const output = JSON.parse(stdout);
        const result = output.result;
        if (code !== 0 || !result?.driver_path || !result?.browser_path) throw new Error(result?.message || stderr || `Selenium Manager exited with ${code}`);
        resolve({ browserPath: result.browser_path, driverPath: result.driver_path, updatedAt: new Date().toISOString() });
      } catch (error) { reject(error); }
    });
  });
}

let failed = false;
for (const engine of selected) {
  console.log(`Preparing ${engine}...`);
  try {
    const configured = process.env[`JARVIS_BROWSER_${engine.toUpperCase()}_PATH`]?.trim();
    const extra = configured ? ["--browser-path", configured] : [];
    let result;
    try { result = await runManager(engine, [...extra, "--avoid-browser-download"]); }
    catch (error) {
      if (!installBrowser || configured) throw error;
      console.log(`Installing managed ${engine} browser and driver...`);
      result = await runManager(engine, ["--browser-version", "stable", "--force-browser-download"]);
    }
    manifest[engine] = result;
    console.log(`${engine} ready: ${result.browserPath}`);
  } catch (error) {
    failed = true;
    console.error(`${engine} setup failed: ${error instanceof Error ? error.message : String(error)}`);
    if (!installBrowser) console.error("Install the browser on this host or rerun with --install-browser.");
  }
}
await mkdir(configDir, { recursive: true });
const tempPath = `${manifestPath}.tmp`;
await writeFile(tempPath, `${JSON.stringify(manifest, null, 2)}\n`);
await rename(tempPath, manifestPath);
if (failed) process.exitCode = 1;
