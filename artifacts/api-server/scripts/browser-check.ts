import { browserAutomationService, type BrowserEngine } from "../src/services/browser/service";

process.env.JARVIS_BROWSER_HEADLESS = "1";
const engines: BrowserEngine[] = ["chrome", "edge", "firefox"];
let failed = false;
for (const engine of engines) {
  let sessionId: string | undefined;
  try {
    const session = await browserAutomationService.open("local-browser-check", { url: "https://example.com/", engine, mobile: false });
    sessionId = session.sessionId;
    const page = await browserAutomationService.read("local-browser-check", sessionId);
    if (page.session.title !== "Example Domain" || !page.text.trim()) throw new Error(`Expected page content was not found. Title: ${page.session.title}; URL: ${page.session.url}`);
    await browserAutomationService.screenshot("local-browser-check", sessionId);
    if (!browserAutomationService.screenshotFor("local-browser-check", sessionId)?.length) throw new Error("Screenshot was empty.");
    console.log(`${engine}: open, read and screenshot succeeded`);
  } catch (error) {
    failed = true;
    console.error(`${engine}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    if (sessionId) await browserAutomationService.close("local-browser-check", sessionId).catch(() => undefined);
  }
}
if (failed) process.exitCode = 1;
