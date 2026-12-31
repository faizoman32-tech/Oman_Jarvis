import { isIP } from "node:net";
import { lookup } from "node:dns/promises";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { Browser, Builder, By, type WebDriver, type WebElement } from "selenium-webdriver";
import chrome from "selenium-webdriver/chrome.js";
import edge from "selenium-webdriver/edge.js";
import firefox from "selenium-webdriver/firefox.js";
import { ToolHandlerError } from "../tools/types";

export type BrowserEngine = "chrome" | "edge" | "firefox";
export type BrowserOpenInput = { url: string; engine: BrowserEngine; mobile: boolean };
export type BrowserTargetInput = { sessionId: string; expectedUrl: string; selector: string; label: string };
export type BrowserTypeInput = BrowserTargetInput & { text: string };
export type BrowserSessionView = { sessionId: string; engine: BrowserEngine; url: string; title: string; mobile: boolean };

type BrowserSession = {
  id: string;
  ownerKey: string;
  engine: BrowserEngine;
  mobile: boolean;
  driver: WebDriver;
  lastUsedAt: number;
  latestScreenshot?: Buffer;
};

const SESSION_TTL_MS = 30 * 60 * 1000;
const MAX_PAGE_TEXT = 12_000;
const MAX_LABEL = 120;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function browserFailure(message: string): ToolHandlerError {
  return new ToolHandlerError("execution_failed", message);
}

function parseUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw browserFailure("Jarvis could not open that address. Provide a complete http or https URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw browserFailure("Jarvis can open public web pages over HTTP or HTTPS only.");
  }
  if (url.username || url.password) {
    throw browserFailure("Addresses containing embedded login details are blocked.");
  }
  if (url.hostname.length === 0) throw browserFailure("That address has no website host.");
  return url;
}

function isPrivateIpv4(value: string): boolean {
  const octets = value.split(".").map(Number);
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a, b] = octets as [number, number, number, number];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19)) ||
    a >= 224;
}

function isPrivateIpv6(value: string): boolean {
  const normalized = value.toLowerCase().split("%", 1)[0] ?? "";
  if (normalized === "::1" || normalized === "::" || normalized.startsWith("fc") || normalized.startsWith("fd") || normalized.startsWith("fe8") || normalized.startsWith("fe9") || normalized.startsWith("fea") || normalized.startsWith("feb")) return true;
  const mapped = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  return mapped ? isPrivateIpv4(mapped[1]!) : false;
}

async function assertPublicWebAddress(value: string): Promise<URL> {
  const url = parseUrl(value);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    throw browserFailure("Local and private network addresses are blocked in browser sessions.");
  }
  const ipKind = isIP(host);
  if (ipKind === 4 && isPrivateIpv4(host)) throw browserFailure("Local and private network addresses are blocked in browser sessions.");
  if (ipKind === 6 && isPrivateIpv6(host)) throw browserFailure("Local and private network addresses are blocked in browser sessions.");
  if (ipKind === 0) {
    let addresses: Array<{ address: string; family: number }>;
    try {
      addresses = await lookup(host, { all: true, verbatim: true });
    } catch {
      throw browserFailure("Jarvis could not verify that website's public network address.");
    }
    if (addresses.length === 0 || addresses.some(({ address, family }) => family === 4 ? isPrivateIpv4(address) : isPrivateIpv6(address))) {
      throw browserFailure("That website resolves to a local or private network address and is blocked.");
    }
  }
  const allowed = process.env.JARVIS_BROWSER_ALLOWED_HOSTS?.trim();
  if (allowed && allowed !== "*") {
    const matches = allowed.split(",").map((entry) => entry.trim().toLowerCase()).filter(Boolean)
      .some((entry) => host === entry || (entry.startsWith("*.") && host.endsWith(entry.slice(1))));
    if (!matches) throw browserFailure("That website is not in JARVIS_BROWSER_ALLOWED_HOSTS.");
  }
  return url;
}

function managedBrowser(engine: BrowserEngine): { browserPath?: string; driverPath?: string } {
  try {
    const manifest: unknown = JSON.parse(readFileSync(path.resolve(process.cwd(), ".local", "browser", "browsers.json"), "utf8"));
    if (manifest && typeof manifest === "object" && engine in manifest) {
      const entry: unknown = (manifest as Record<string, unknown>)[engine];
      if (entry && typeof entry === "object") {
        const record = entry as Record<string, unknown>;
        return {
          ...(typeof record.browserPath === "string" && existsSync(record.browserPath) ? { browserPath: record.browserPath } : {}),
          ...(typeof record.driverPath === "string" && existsSync(record.driverPath) ? { driverPath: record.driverPath } : {}),
        };
      }
    }
  } catch {
    // Selenium can still discover an installed browser when setup has not run.
  }
  return {};
}

function executableFor(engine: BrowserEngine): string | undefined {
  const configured = process.env[`JARVIS_BROWSER_${engine.toUpperCase()}_PATH`]?.trim();
  if (configured) return configured;
  const managed = managedBrowser(engine).browserPath;
  if (managed) return managed;
  if (process.platform === "win32") {
    const candidates: Record<BrowserEngine, string[]> = {
      chrome: ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe"],
      edge: ["C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"],
      firefox: ["C:\\Program Files\\Mozilla Firefox\\firefox.exe", "C:\\Program Files (x86)\\Mozilla Firefox\\firefox.exe"],
    };
    return candidates[engine].find((candidate) => existsSync(candidate));
  }
  return undefined;
}

async function buildDriver(engine: BrowserEngine, mobile: boolean): Promise<WebDriver> {
  const headless = process.env.JARVIS_BROWSER_HEADLESS === "1";
  const builder = new Builder().forBrowser(engine === "edge" ? Browser.EDGE : engine);
  const executable = executableFor(engine);
  const driverPath = managedBrowser(engine).driverPath;
  if (engine === "chrome") {
    const options = new chrome.Options();
    if (executable) options.setChromeBinaryPath(executable);
    options.addArguments("--disable-background-networking", "--disable-extensions", "--no-first-run");
    if (headless) options.addArguments("--headless=new");
    if (mobile) options.setMobileEmulation({ width: 390, height: 844, pixelRatio: 2 });
    builder.setChromeOptions(options);
    if (driverPath) builder.setChromeService(new chrome.ServiceBuilder(driverPath));
  } else if (engine === "edge") {
    const options = new edge.Options();
    if (executable) options.setEdgeChromiumBinaryPath(executable);
    options.addArguments("--disable-background-networking", "--disable-extensions", "--no-first-run");
    if (headless) options.addArguments("--headless=new");
    if (mobile) options.setMobileEmulation({ width: 390, height: 844, pixelRatio: 2 });
    builder.setEdgeOptions(options);
    if (driverPath) builder.setEdgeService(new edge.ServiceBuilder(driverPath));
  } else {
    const options = new firefox.Options();
    if (executable) options.setBinary(executable);
    if (headless) options.addArguments("-headless");
    builder.setFirefoxOptions(options);
    if (driverPath) builder.setFirefoxService(new firefox.ServiceBuilder(driverPath));
  }
  const driver = await builder.build();
  await driver.manage().setTimeouts({ implicit: 0, pageLoad: 25_000, script: 8_000 });
  if (mobile && engine === "firefox") await driver.manage().window().setRect({ width: 390, height: 844 });
  return driver;
}

function checkIdentity(ownerKey: string, sessionId: string): void {
  if (!ownerKey) throw browserFailure("Browser sessions are available only to an authenticated Jarvis owner.");
  if (!UUID_PATTERN.test(sessionId)) throw browserFailure("A valid browser session id is required.");
}

function normalizeComparableUrl(value: string): string {
  try {
    const url = new URL(value);
    url.hash = "";
    return url.toString();
  } catch {
    return value;
  }
}

async function challengeOnPage(driver: WebDriver): Promise<string | undefined> {
  return driver.executeScript(`
  return (() => {
    const visible = (element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
    };
    const inputs = Array.from(document.querySelectorAll("input")).filter(visible);
    if (inputs.some((input) => input.getAttribute("type")?.toLowerCase() === "password" || /current-password|new-password/.test(input.getAttribute("autocomplete") ?? ""))) return "login or password form";
    const challenge = document.querySelector('iframe[src*="captcha" i], iframe[src*="recaptcha" i], iframe[src*="hcaptcha" i], [class*="captcha" i], [id*="captcha" i], [data-sitekey]');
    if (challenge && visible(challenge)) return "CAPTCHA challenge";
    const otp = inputs.some((input) => input.getAttribute("autocomplete") === "one-time-code" || /(^|[-_])(otp|code|token)([-_]|$)/i.test((input.getAttribute("name") ?? "") + " " + (input.getAttribute("id") ?? "")));
    const text = (document.body?.innerText ?? "").slice(0, 4000);
    if (otp && /one.time|verification code|security code|two.factor|authenticator/i.test(text)) return "one-time verification challenge";
    return undefined;
  })();`);
}

async function requireNoLoginChallenge(driver: WebDriver): Promise<void> {
  const challenge = await challengeOnPage(driver);
  if (challenge) throw browserFailure(`Jarvis stopped at a ${challenge}. Handle it yourself in the browser window, then ask Jarvis to continue. Jarvis will not enter passwords, verification codes, or CAPTCHA answers.`);
}

function cleanLabel(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, MAX_LABEL) || "unnamed control";
}

async function labelFromElement(element: WebElement): Promise<string> {
  if ((await element.getTagName()).toLowerCase() === "select") {
    return cleanLabel((await element.getAttribute("aria-label")) || (await element.getAttribute("name")) || "unnamed control");
  }
  return Promise.all([element.getText(), element.getAttribute("aria-label"), element.getAttribute("name"), element.getAttribute("value")])
    .then((parts) => cleanLabel(parts.find((part) => part?.trim()) ?? "unnamed control"));
}

export class BrowserAutomationService {
  private readonly sessions = new Map<string, BrowserSession>();

  async list(ownerKey: string): Promise<BrowserSessionView[]> {
    const views: BrowserSessionView[] = [];
    for (const session of this.sessions.values()) {
      if (session.ownerKey !== ownerKey) continue;
      try {
        views.push(await this.view(await this.session(ownerKey, session.id)));
      } catch {
        // A closed or expired browser is no longer available in the dashboard.
      }
    }
    return views;
  }

  private async session(ownerKey: string, sessionId: string): Promise<BrowserSession> {
    checkIdentity(ownerKey, sessionId);
    const session = this.sessions.get(sessionId);
    if (!session || session.ownerKey !== ownerKey) throw browserFailure("That browser session is unavailable or belongs to another user.");
    if (Date.now() - session.lastUsedAt > SESSION_TTL_MS) {
      this.sessions.delete(sessionId);
      await session.driver.quit().catch(() => undefined);
      throw browserFailure("That browser session expired after 30 minutes of inactivity. Open the page again.");
    }
    session.lastUsedAt = Date.now();
    return session;
  }

  async open(ownerKey: string, input: BrowserOpenInput): Promise<BrowserSessionView> {
    await assertPublicWebAddress(input.url);
    const driver = await buildDriver(input.engine, input.mobile);
    const id = randomUUID();
    const session: BrowserSession = { id, ownerKey, engine: input.engine, mobile: input.mobile, driver, lastUsedAt: Date.now() };
    this.sessions.set(id, session);
    try {
      await driver.get(input.url);
      await assertPublicWebAddress(await driver.getCurrentUrl());
      return await this.view(session);
    } catch (error) {
      this.sessions.delete(id);
      await driver.quit().catch(() => undefined);
      if (error instanceof ToolHandlerError) throw error;
      throw browserFailure("Jarvis could not open that page in the selected browser. Check that the browser is installed and try again.");
    }
  }

  async viewFor(ownerKey: string, sessionId: string): Promise<BrowserSessionView> {
    return this.view(await this.session(ownerKey, sessionId));
  }

  private async view(session: BrowserSession): Promise<BrowserSessionView> {
    return { sessionId: session.id, engine: session.engine, url: await session.driver.getCurrentUrl(), title: await session.driver.getTitle(), mobile: session.mobile };
  }

  async read(ownerKey: string, sessionId: string): Promise<{ session: BrowserSessionView; text: string; controls: Array<{ selector: string; label: string; tag: string; options?: string[] }> }> {
    const session = await this.session(ownerKey, sessionId);
    const current = await session.driver.getCurrentUrl();
    await assertPublicWebAddress(current);
    const text = await session.driver.executeScript(() => document.body?.innerText ?? "");
    const controls = await session.driver.executeScript(`return (() => {
      const elements = Array.from(document.querySelectorAll("a, button, input, textarea, select, [role=button], [contenteditable=true]"));
      return elements.filter((element) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      }).slice(0, 80).map((element) => {
        const tag = element.tagName.toLowerCase();
        const label = (tag === "select" ? [element.getAttribute("aria-label"), element.getAttribute("name")] : [element.innerText, element.getAttribute("aria-label"), element.getAttribute("name"), element.getAttribute("value")])
          .find((value) => value?.trim()) ?? "unnamed control";
        const path = [];
        let node = element;
        while (node && node !== document.documentElement) {
          const parent = node.parentElement;
          if (!parent) break;
          const index = Array.from(parent.children).indexOf(node) + 1;
          path.unshift(node.tagName.toLowerCase() + ":nth-child(" + index + ")");
          node = parent;
        }
        return { selector: "html > " + path.join(" > "), label: label.replace(/\\s+/g, " ").trim().slice(0, 120), tag, ...(tag === "select" ? { options: Array.from(element.options).slice(0, 40).map(option => option.textContent.trim().slice(0, 120)) } : {}) };
      });
    })();`) as Array<{ selector: string; label: string; tag: string; options?: string[] }>;
    return { session: await this.view(session), text: String(text).replace(/\u0000/g, "").slice(0, MAX_PAGE_TEXT), controls: controls.filter((control) => control.selector.length <= 300) };
  }

  async click(ownerKey: string, input: BrowserTargetInput): Promise<{ session: BrowserSessionView; clicked: string; destination?: string }> {
    const session = await this.session(ownerKey, input.sessionId);
    const current = await session.driver.getCurrentUrl();
    await assertPublicWebAddress(current);
    if (normalizeComparableUrl(current) !== normalizeComparableUrl(input.expectedUrl)) throw browserFailure("The page changed since Jarvis prepared this action. Read the current page and approve a fresh action.");
    await requireNoLoginChallenge(session.driver);
    const elements = await session.driver.findElements(By.css(input.selector));
    if (elements.length !== 1) throw browserFailure("Jarvis could not identify one exact control on the page. Read the page and choose a unique CSS selector.");
    const element = elements[0]!;
    const actualLabel = await labelFromElement(element);
    if (actualLabel !== cleanLabel(input.label)) throw browserFailure("The control label changed after approval. Read the page and approve the current action.");
    const tag = (await element.getTagName()).toLowerCase();
    const destinationRaw = tag === "a" ? await element.getAttribute("href") : null;
    const destination = destinationRaw ? new URL(destinationRaw, current).toString() : undefined;
    if (destination) await assertPublicWebAddress(destination);
    await element.click();
    await session.driver.sleep(350);
    const after = await session.driver.getCurrentUrl();
    await assertPublicWebAddress(after);
    return { session: await this.view(session), clicked: actualLabel, ...(destination ? { destination } : {}) };
  }

  async type(ownerKey: string, input: BrowserTypeInput): Promise<{ session: BrowserSessionView; label: string; characterCount: number }> {
    const session = await this.session(ownerKey, input.sessionId);
    const current = await session.driver.getCurrentUrl();
    await assertPublicWebAddress(current);
    if (normalizeComparableUrl(current) !== normalizeComparableUrl(input.expectedUrl)) throw browserFailure("The page changed since Jarvis prepared this action. Read the current page and approve a fresh action.");
    await requireNoLoginChallenge(session.driver);
    const elements = await session.driver.findElements(By.css(input.selector));
    if (elements.length !== 1) throw browserFailure("Jarvis could not identify one exact field on the page. Read the page and choose a unique CSS selector.");
    const element = elements[0]!;
    const tag = (await element.getTagName()).toLowerCase();
    const type = (await element.getAttribute("type") ?? "").toLowerCase();
    const autocomplete = (await element.getAttribute("autocomplete") ?? "").toLowerCase();
    const semanticLabel = `${await labelFromElement(element)} ${await element.getAttribute("placeholder") ?? ""}`;
    if (tag === "input" && (type === "password" || autocomplete.includes("password") || autocomplete === "one-time-code" || /password|one.time|verification|security code|captcha/i.test(semanticLabel))) {
      throw browserFailure("Jarvis will not type passwords, verification codes, or CAPTCHA answers. Handle those yourself in the browser window.");
    }
    if (!["input", "textarea"].includes(tag) && !(await element.getAttribute("contenteditable")) ) {
      throw browserFailure("That target is not a text field.");
    }
    await element.clear().catch(() => undefined);
    await element.sendKeys(input.text);
    return { session: await this.view(session), label: cleanLabel(input.label), characterCount: input.text.length };
  }

  private async formControl(ownerKey: string, input: BrowserTargetInput) {
    const session = await this.session(ownerKey, input.sessionId);
    const current = await session.driver.getCurrentUrl();
    await assertPublicWebAddress(current);
    if (normalizeComparableUrl(current) !== normalizeComparableUrl(input.expectedUrl)) throw browserFailure("The page changed. Read it again before continuing.");
    await requireNoLoginChallenge(session.driver);
    const elements = await session.driver.findElements(By.css(input.selector));
    if (elements.length !== 1) throw browserFailure("Could not identify one exact form control.");
    const element = elements[0]!;
    if (await labelFromElement(element) !== cleanLabel(input.label)) throw browserFailure("The control label changed. Read the page again.");
    return { session, element };
  }

  async selectOption(ownerKey: string, input: BrowserTargetInput & { option: string }) {
    const { session, element } = await this.formControl(ownerKey, input);
    if ((await element.getTagName()).toLowerCase() !== "select") throw browserFailure("The control is not a dropdown.");
    const options = await element.findElements(By.css("option"));
    const matches: WebElement[] = [];
    for (const option of options) if (cleanLabel(await option.getText()) === cleanLabel(input.option)) matches.push(option);
    if (matches.length !== 1 || !await matches[0]!.isEnabled()) throw browserFailure("The requested option is unavailable or ambiguous.");
    await matches[0]!.click();
    return { session: await this.view(session), selected: input.option };
  }

  async uploadResume(ownerKey: string, input: BrowserTargetInput, filePath: string) {
    const { session, element } = await this.formControl(ownerKey, input);
    if ((await element.getTagName()).toLowerCase() !== "input" || (await element.getAttribute("type") ?? "").toLowerCase() !== "file") {
      throw browserFailure("The control is not a file upload field.");
    }
    await element.sendKeys(filePath);
    return { session: await this.view(session), uploaded: true };
  }

  async screenshot(ownerKey: string, sessionId: string): Promise<{ session: BrowserSessionView; imageUrl: string }> {
    const session = await this.session(ownerKey, sessionId);
    await assertPublicWebAddress(await session.driver.getCurrentUrl());
    await requireNoLoginChallenge(session.driver);
    session.latestScreenshot = Buffer.from(await session.driver.takeScreenshot(), "base64");
    return { session: await this.view(session), imageUrl: `/api/browser/sessions/${session.id}/screenshot` };
  }

  screenshotFor(ownerKey: string, sessionId: string): Buffer | undefined {
    const session = this.sessions.get(sessionId);
    if (!session || session.ownerKey !== ownerKey || Date.now() - session.lastUsedAt > SESSION_TTL_MS) return undefined;
    session.lastUsedAt = Date.now();
    return session.latestScreenshot;
  }

  async close(ownerKey: string, sessionId: string): Promise<{ closed: true }> {
    const session = await this.session(ownerKey, sessionId);
    this.sessions.delete(sessionId);
    await session.driver.quit().catch(() => undefined);
    return { closed: true };
  }
}

export const browserAutomationService = new BrowserAutomationService();

export function isBrowserEngine(value: unknown): value is BrowserEngine {
  return value === "chrome" || value === "edge" || value === "firefox";
}

export function validateBrowserUrl(value: string): URL {
  return parseUrl(value);
}

export function isValidBrowserSessionId(value: string): boolean {
  return UUID_PATTERN.test(value);
}
