import Fastify from "fastify";
import { createExecutionSessions } from "./executionSessions.js";
import { buildCapabilities, resolveMobilePlatform } from "./mobileCapabilities.js";
import { remote } from "webdriverio";
import { randomUUID } from "crypto";
import { readFile } from "fs/promises";
import { resolve } from "path";
import { fileURLToPath } from "url";
import {
  buildMobileParameterValues,
  interpolateMobileText,
  interpolateMobileValue,
  normalizeMobileParameterKey
} from "./parameters.js";
import {
  createGracefulShutdown,
  probeProviderReadiness,
  remoteFileToBase64,
  resolveOperationalLimits
} from "./operational.js";
import {
  createMobileEngineRouteGuard,
  digestRecorderSessionToken,
  generateRecorderSessionToken,
  MOBILE_SESSION_TOKEN_HEADER,
  resolveMobileEngineSecurity
} from "./security.js";

const port = Number(process.env.PORT || 4312);
const sessions = new Map();
const pendingScreenshots = new WeakMap();
const lifecycleState = { shuttingDown: false };
const requiresProviderReadiness = () => ["1", "true", "yes", "on"]
  .includes(String(process.env.MOBILE_REQUIRE_PROVIDER_READY || "false").trim().toLowerCase());

const mobileEngineSecurity = resolveMobileEngineSecurity();
const app = Fastify({
  genReqId: (request) => {
    const supplied = request.headers["x-request-id"];
    return typeof supplied === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(supplied) ? supplied : randomUUID();
  },
  logger: {
    level: process.env.LOG_LEVEL || "info",
    serializers: {
      req: (request) => ({
        method: request.method,
        url: String(request.url || "").split("?", 1)[0],
        hostname: request.headers?.host,
        remoteAddress: request.socket?.remoteAddress,
        remotePort: request.socket?.remotePort
      })
    }
  }
});

const normalizeText = (value) => String(value || "").trim();
const nowIso = () => new Date().toISOString();
const escapeUiSelectorText = (value) => String(value || "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');

const resolveRecorderSessionId = (request) => {
  const configured = normalizeText(request.params?.id);
  if (configured) return configured;
  const path = String(request.raw?.url || request.url || "").split("?", 1)[0];
  const match = path.match(/^\/api\/v1\/mobile\/recorder\/sessions\/([^/]+)/);
  if (!match) return "";
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return "";
  }
};

app.addHook("onRequest", async (request, reply) => { reply.header("x-request-id", request.id); });
app.addHook("onRequest", createMobileEngineRouteGuard({
  security: mobileEngineSecurity,
  resolveSessionTokenDigest: (request) => sessions.get(resolveRecorderSessionId(request))?.sessionTokenDigest
}));

const buildRecorderSessionResponse = (session, sessionToken = "") => {
  const { driver, sessionTokenDigest, ...serializableSession } = session;
  const tokenQuery = sessionToken ? `?session_token=${encodeURIComponent(sessionToken)}` : "";
  return {
    ...serializableSession,
    status_url: `/api/v1/mobile/recorder/sessions/${encodeURIComponent(session.id)}${tokenQuery}`,
    live_view_url: `/api/v1/mobile/recorder/sessions/${encodeURIComponent(session.id)}/live${tokenQuery}`
  };
};

async function localFileToBase64(value) {
  const normalized = normalizeText(value);
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(normalized) && normalized.length > 64) {
    return normalized;
  }
  return (await readFile(normalized)).toString("base64");
}

const KEYWORDS = [
  "step",
  "tap",
  "tapPoint",
  "doubleTap",
  "longPress",
  "type",
  "clear",
  "hideKeyboard",
  "swipe",
  "waitForDisplayed",
  "waitForExist",
  "waitForEnabled",
  "tapByText",
  "expectText",
  "expectDisplayed",
  "expectNotDisplayed",
  "expectEnabled",
  "expectValue",
  "captureText",
  "screenshot",
  "scrollIntoView",
  "pushFile",
  "pushRemoteFile",
  "pullFile",
  "installApp",
  "removeApp",
  "startActivity",
  "openDeepLink",
  "deepLink",
  "pressBack",
  "pressKeyCode",
  "backgroundApp",
  "activateApp",
  "terminateApp",
  "setOrientation",
  "pause"
];

async function createSessionDriver(input) {
  const { appiumServerUrl, capabilities } = buildCapabilities(input);
  const parsed = new URL(appiumServerUrl);
  return remote({
    logLevel: "silent",
    protocol: parsed.protocol.replace(":", ""),
    hostname: parsed.hostname,
    port: Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80)),
    path: parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "/",
    capabilities
  });
}

function recordAction(session, action) {
  const next = {
    index: session.actions.length + 1,
    timestamp: nowIso(),
    ...action
  };
  session.actions.push(next);
  session.action_count = session.actions.length;
  session.last_activity_at = next.timestamp;
  sessions.set(session.id, session);
  return next;
}

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

function parsePoint(value) {
  const normalized = normalizeText(value).replace(/^point:/i, "");
  const [x, y] = normalized.split(",").map((item) => Number(item.trim()) || 0);
  return { x, y };
}

const numericArgument = (value, fallback) => {
  if (value === null || value === undefined || String(value).trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

function normalizeRepositoryKey(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/page\b/g, "")
    .replace(/[^a-z0-9.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function buildRepositoryResolver(entries = []) {
  const locatorValue = (value) => {
    if (typeof value === "string") return normalizeText(value);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return normalizeText(value.locator || value.selector || value.value);
    }
    return "";
  };
  const normalizedEntries = (Array.isArray(entries) ? entries : [])
    .filter((entry) => entry && typeof entry === "object" && !Array.isArray(entry))
    .filter((entry) => !entry.metadata?.merged_into_entry_id)
    .map((entry) => {
      const metadata = entry.metadata && typeof entry.metadata === "object" && !Array.isArray(entry.metadata) ? entry.metadata : {};
      const screen = normalizeText(entry.screen_name || metadata.screen_name || entry.page_key);
      const name = normalizeText(entry.object_name || metadata.object_name || entry.locator_intent);
      const field = name.startsWith(`${screen}.`) ? name.slice(screen.length + 1) : name;
      const fallbackLocators = [
        ...(Array.isArray(entry.fallback_locators) ? entry.fallback_locators : []),
        ...(Array.isArray(metadata.fallback_locators) ? metadata.fallback_locators : []),
        ...(Array.isArray(metadata.locator_candidates) ? metadata.locator_candidates : [])
      ].map(locatorValue).filter(Boolean);
      return {
        locator: normalizeText(entry.locator),
        canonical: screen && field ? normalizeRepositoryKey(`${screen}.${field}`) : "",
        aliases: [...(Array.isArray(entry.reference_aliases) ? entry.reference_aliases : []), ...(Array.isArray(metadata.reference_aliases) ? metadata.reference_aliases : [])].filter(alias => typeof alias === "string").map(normalizeRepositoryKey).filter(Boolean),
        candidates: [
          entry.locator,
          entry.locator_intent,
          entry.object_name,
          entry.screen_name && entry.object_name ? `${entry.screen_name}.${entry.object_name}` : null,
          entry.page_key && entry.object_name ? `${entry.page_key}.${entry.object_name}` : null,
          entry.screen_name && entry.locator_intent ? `${entry.screen_name}.${entry.locator_intent}` : null,
          entry.page_key && entry.locator_intent ? `${entry.page_key}.${entry.locator_intent}` : null,
          ...(Array.isArray(entry.previous_locators) ? entry.previous_locators : []),
          ...fallbackLocators
        ].map(normalizeRepositoryKey).filter(Boolean)
      };
    })
    .filter((entry) => entry.locator);

  return (selector) => {
    const raw = String(selector || "");
    const key = normalizeRepositoryKey(raw);
    let match = normalizedEntries.find(entry => entry.canonical === key);
    if (!match) {
      const aliases = normalizedEntries.filter(entry => entry.aliases.includes(key));
      if (new Set(aliases.map(entry => entry.locator)).size > 1) throw new Error("This historical repository reference matches multiple fields. Use a unique canonical Screen.Field reference.");
      match = aliases[0];
    }
    match ||= normalizedEntries.find(entry => entry.candidates.includes(key));
    return match?.locator || raw;
  };
}

function createDriverFacade(driver, resolveSelector) {
  return new Proxy(driver, {
    get(target, prop) {
      if (prop === "$") {
        return (selector) => target.$(resolveSelector(selector));
      }
      const value = target[prop];
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
}

async function tapPoint(driver, point) {
  await driver.action("pointer").move(point).down().up().perform();
}

async function nativeElementForAction(driver, selector, actionTimeoutMs) {
  const element = await driver.$(String(selector));
  if (typeof element.waitForDisplayed !== "function") return element;

  const timeout = Math.min(750, actionTimeoutMs);
  const deadline = performance.now() + timeout;
  try {
    await element.waitForDisplayed({ timeout, interval: 75 });
    const remaining = Math.floor(deadline - performance.now());
    if (remaining > 0 && typeof element.isEnabled === "function" && typeof driver.waitUntil === "function") {
      await driver.waitUntil(() => element.isEnabled(), { timeout: remaining, interval: 75 });
    }
  } catch {
    // The native action and authored assertions supply the execution outcome.
  }
  return element;
}

async function resolveElementCenter(driver, selector, actionTimeoutMs) {
  if (String(selector).startsWith("point:")) {
    return parsePoint(selector);
  }

  const element = await nativeElementForAction(driver, selector, actionTimeoutMs);
  const location = await element.getLocation();
  const size = await element.getSize();
  return {
    x: Math.round(location.x + size.width / 2),
    y: Math.round(location.y + size.height / 2),
    element
  };
}

async function executeCodedMobileScript(driver, source, resolveSelector, params, platform, timeoutMs = 10000) {
  const driverFacade = createDriverFacade(driver, (selector) => resolveSelector(interpolateMobileText(selector, params)));
  const $ = (selector) => driverFacade.$(selector);
  const fn = new AsyncFunction("android", "ios", "mobile", "driver", "browser", "$", "params", "capture", source);
  const captures = {};
  const capture = (key, value) => {
    const normalizedKey = normalizeMobileParameterKey(key) || `capture_${Object.keys(captures).length + 1}`;
    const normalizedValue = String(value ?? "");
    captures[normalizedKey] = normalizedValue;
    params[normalizedKey] = normalizedValue;
    if (!normalizedKey.includes(".")) params[`t.${normalizedKey}`] = normalizedValue;
  };
  const mobile = buildMobileApi(driver, resolveSelector, params, platform, capture, timeoutMs);
  await fn(mobile, mobile, mobile, driverFacade, driverFacade, $, params, capture);
  return captures;
}

async function waitForNativeAssertion(driver, check, timeoutMs, message, restoreTimeoutMs = timeoutMs) {
  const timeout = Math.max(250, Math.min(120000, Number(timeoutMs) || 10000));
  const deadline = Date.now() + timeout;
  await driver.setTimeout?.({ implicit: 0 });
  try {
    do {
      try { if (await check()) return; } catch { /* The element can appear or be replaced while the UI settles. */ }
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await new Promise(resolve => setTimeout(resolve, Math.min(100, remaining)));
    } while (Date.now() <= deadline);
    throw new Error(message);
  } finally { await driver.setTimeout?.({ implicit: restoreTimeoutMs }).catch(() => {}); }
}

async function executeKeyword(driver, command, resolveSelector = (value) => value, platform = "android", defaultTimeoutMs = 10000) {
  if (platform === "ios" && ["pressBack", "pressKeyCode", "startActivity", "openDeepLink", "deepLink"].includes(command.keyword)) throw new Error(`${command.keyword} is Android-only. Use an iOS locator or driver command.`);
  const [selector, value, extra] = command.args;
  const resolvedSelector = selector !== undefined && selector !== null ? resolveSelector(selector) : selector;
  const actionTarget = (target = resolvedSelector) => nativeElementForAction(driver, target, defaultTimeoutMs);
  switch (command.keyword) {
    case "step":
      if (typeof value === "function") {
        await value();
      }
      return { status: "passed", note: `Completed Android step ${selector || ""}`.trim() };
    case "aiStep":
      throw new Error("This instruction has no executable automation. Use Build with automation agent, review the generated steps, then run again.");
    case "tap":
      if (String(resolvedSelector).startsWith("point:")) {
        await tapPoint(driver, parsePoint(resolvedSelector));
      } else {
        await (await actionTarget()).click();
      }
      return { status: "passed", note: `Tapped ${selector}` };
    case "tapByText": {
      const text = String(selector || value || "");
      const selectorText = platform === "ios"
        ? `-ios predicate string:label CONTAINS ${JSON.stringify(text)}`
        : `android=new UiSelector().textContains("${escapeUiSelectorText(text)}")`;
      await (await actionTarget(selectorText)).click();
      return { status: "passed", note: `Tapped text ${text}` };
    }
    case "tapPoint":
      await tapPoint(driver, parsePoint(resolvedSelector));
      return { status: "passed", note: `Tapped point ${selector}` };
    case "doubleTap":
      if (String(resolvedSelector).startsWith("point:")) {
        const point = parsePoint(resolvedSelector);
        await tapPoint(driver, point);
        await driver.pause(80);
        await tapPoint(driver, point);
      } else {
        const element = await actionTarget();
        await element.click();
        await driver.pause(80);
        await element.click();
      }
      return { status: "passed", note: `Double tapped ${selector}` };
    case "longPress": {
      const resolved = await resolveElementCenter(driver, resolvedSelector, defaultTimeoutMs);
      await driver.action("pointer").move({ x: resolved.x, y: resolved.y }).down().pause(numericArgument(value, 800)).up().perform();
      return { status: "passed", note: `Long pressed ${selector}` };
    }
    case "type":
      if (String(selector) === "focused") {
        await driver.keys(String(value || ""));
      } else {
        await (await actionTarget()).setValue(String(value ?? ""));
      }
      return { status: "passed", note: `Typed into ${selector}` };
    case "clear":
      await (await actionTarget()).clearValue();
      return { status: "passed", note: `Cleared ${selector}` };
    case "hideKeyboard":
      await driver.hideKeyboard().catch(() => undefined);
      return { status: "passed", note: "Keyboard hidden" };
    case "waitForDisplayed":
      await driver.$(String(resolvedSelector)).waitForDisplayed({ timeout: numericArgument(value, defaultTimeoutMs) });
      return { status: "passed", note: `${selector} displayed` };
    case "waitForExist":
      await driver.$(String(resolvedSelector)).waitForExist({ timeout: numericArgument(value, defaultTimeoutMs) });
      return { status: "passed", note: `${selector} exists` };
    case "waitForEnabled": {
      const element = await driver.$(String(resolvedSelector));
      await driver.waitUntil(async () => element.isEnabled(), {
        timeout: numericArgument(value, defaultTimeoutMs),
        timeoutMsg: `${selector} was not enabled`
      });
      return { status: "passed", note: `${selector} enabled` };
    }
    case "expectText": {
      const expected = String(value ?? "");
      await waitForNativeAssertion(driver, async () => {
        const actual = String(await driver.$(String(resolvedSelector)).getText());
        return extra?.match === "equals" ? actual === expected : actual.includes(expected);
      }, extra?.timeoutMs || defaultTimeoutMs, `Expected ${selector} text to ${extra?.match === "equals" ? "equal" : "contain"} the expected text before the assertion timeout.`, defaultTimeoutMs);
      return { status: "passed", note: `${selector} text matched` };
    }
    case "expectDisplayed": {
      await waitForNativeAssertion(driver, async () => driver.$(String(resolvedSelector)).isDisplayed(), value?.timeoutMs || defaultTimeoutMs, `Expected ${selector} to be displayed before the assertion timeout.`, defaultTimeoutMs);
      return { status: "passed", note: `${selector} is displayed` };
    }
    case "expectNotDisplayed": {
      const element = await driver.$(String(resolvedSelector));
      await element.waitForDisplayed({ timeout: numericArgument(value?.timeoutMs ?? value, defaultTimeoutMs), reverse: true });
      return { status: "passed", note: `${selector} is not displayed` };
    }
    case "expectEnabled": {
      await waitForNativeAssertion(driver, async () => driver.$(String(resolvedSelector)).isEnabled(), value?.timeoutMs || defaultTimeoutMs, `Expected ${selector} to be enabled before the assertion timeout.`, defaultTimeoutMs);
      return { status: "passed", note: `${selector} is enabled` };
    }
    case "expectValue": {
      const expected = String(value ?? "");
      await waitForNativeAssertion(driver, async () => {
        const element = await driver.$(String(resolvedSelector));
        const attribute = await element.getAttribute("value").catch(() => null);
        const actual = String(attribute ?? await element.getText().catch(() => ""));
        return extra?.match === "equals" ? actual === expected : actual.includes(expected);
      }, extra?.timeoutMs || defaultTimeoutMs, `Expected ${selector} value to ${extra?.match === "equals" ? "equal" : "contain"} the expected value before the assertion timeout.`, defaultTimeoutMs);
      return { status: "passed", note: `${selector} value matched` };
    }
    case "swipe":
      {
        const [startX, startY, endX, endY, duration] = command.args;
        await driver.touchAction([
          { action: "press", x: numericArgument(startX, 500), y: numericArgument(startY, 1500) },
          { action: "wait", ms: numericArgument(duration, 300) },
          { action: "moveTo", x: numericArgument(endX, 500), y: numericArgument(endY, 500) },
          "release"
        ]);
      }
      return { status: "passed", note: "Swipe completed" };
    case "scrollIntoView": {
      const direction = /^(up|left)$/i.test(String(value || "")) ? "up" : "down";
      const maxScrolls = Number(extra?.maxScrolls || extra) || 6;
      for (let index = 0; index < maxScrolls; index += 1) {
        const element = await driver.$(String(resolvedSelector));
        if (await element.isDisplayed().catch(() => false)) {
          return { status: "passed", note: `${selector} scrolled into view` };
        }
        const size = await driver.getWindowSize();
        const startY = direction === "down" ? Math.round(size.height * 0.75) : Math.round(size.height * 0.25);
        const endY = direction === "down" ? Math.round(size.height * 0.25) : Math.round(size.height * 0.75);
        await driver.touchAction([
          { action: "press", x: Math.round(size.width / 2), y: startY },
          { action: "wait", ms: 250 },
          { action: "moveTo", x: Math.round(size.width / 2), y: endY },
          "release"
        ]);
      }
      throw new Error(`Unable to scroll ${selector} into view`);
    }
    case "pushFile": {
      const remotePath = String(selector || "");
      const base64 = await localFileToBase64(value);
      await driver.pushFile(remotePath, base64);
      return { status: "passed", note: `Pushed file to ${remotePath}` };
    }
    case "pushRemoteFile": {
      const remotePath = String(selector || "");
      const base64 = await remoteFileToBase64(value);
      await driver.pushFile(remotePath, base64);
      return { status: "passed", note: `Pushed remote file to ${remotePath}` };
    }
    case "pullFile": {
      const remotePath = String(selector || "");
      const content = await driver.pullFile(remotePath);
      return { status: "passed", note: `Pulled file ${remotePath}`, value: content };
    }
    case "installApp":
      await driver.installApp(String(selector || value || ""));
      return { status: "passed", note: `Installed app ${selector || value}` };
    case "removeApp":
      await driver.removeApp(String(selector || value || ""));
      return { status: "passed", note: `Removed app ${selector || value}` };
    case "startActivity": {
      const appPackage = String(selector || extra?.appPackage || "");
      const appActivity = String(value || extra?.appActivity || "");
      if (typeof driver.startActivity === "function") {
        await driver.startActivity(appPackage, appActivity);
      } else {
        await driver.execute("mobile: startActivity", { appPackage, appActivity });
      }
      return { status: "passed", note: `Started activity ${appPackage}/${appActivity}` };
    }
    case "openDeepLink":
    case "deepLink": {
      const url = String(selector || "");
      const appPackage = String(value || extra?.package || extra?.appPackage || "");
      try {
        await driver.execute("mobile: deepLink", { url, package: appPackage || undefined });
      } catch {
        await driver.url(url);
      }
      return { status: "passed", note: `Opened deep link ${url}` };
    }
    case "pressBack":
      await driver.back();
      return { status: "passed", note: "Pressed Android back" };
    case "pressKeyCode":
      await driver.pressKeyCode(Number(selector) || Number(value) || 0);
      return { status: "passed", note: `Pressed Android key code ${selector || value}` };
    case "backgroundApp":
      await driver.background(numericArgument(selector ?? value, 3));
      return { status: "passed", note: "Backgrounded app" };
    case "activateApp":
      await driver.activateApp(String(selector));
      return { status: "passed", note: `Activated app ${selector}` };
    case "terminateApp":
      await driver.terminateApp(String(selector));
      return { status: "passed", note: `Terminated app ${selector}` };
    case "setOrientation":
      await driver.setOrientation(/landscape/i.test(String(selector)) ? "LANDSCAPE" : "PORTRAIT");
      return { status: "passed", note: `Set orientation ${selector}` };
    case "pause":
      await driver.pause(numericArgument(selector, 1000));
      return { status: "passed", note: "Pause completed" };
    default:
      throw new Error(`Unsupported Android keyword ${command.keyword}`);
  }
}

function buildMobileApi(driver, resolveSelector, params, platform, capture, timeoutMs = 10000) {
  const run = (keyword, args) => executeKeyword(driver, {
    keyword,
    args: args.map((value) => interpolateMobileValue(value, params))
    }, resolveSelector, platform, timeoutMs);
  return {
    step: async (_name, fn) => { if (typeof fn !== "function") throw new Error("A mobile step needs an executable callback."); return fn(); },
    aiStep: (instruction, options) => run("aiStep", [instruction, options]),
    tap: (selector, options) => run("tap", [selector, options]),
    tapByText: (text, options) => run("tapByText", [text, options]),
    tapPoint: (point, options) => run("tapPoint", [point, options]),
    doubleTap: (selector, options) => run("doubleTap", [selector, options]),
    longPress: (selector, durationMs, options) => run("longPress", [selector, durationMs, options]),
    type: (selector, value, options) => run("type", [selector, value, options]),
    clear: (selector, options) => run("clear", [selector, options]),
    hideKeyboard: () => run("hideKeyboard", []),
    waitForDisplayed: (selector, timeoutMs, options) => run("waitForDisplayed", [selector, timeoutMs, options]),
    waitForExist: (selector, timeoutMs, options) => run("waitForExist", [selector, timeoutMs, options]),
    waitForEnabled: (selector, timeoutMs, options) => run("waitForEnabled", [selector, timeoutMs, options]),
    expectText: (selector, value, options) => run("expectText", [selector, value, options]),
    expectDisplayed: (selector, options) => run("expectDisplayed", [selector, options]),
    expectNotDisplayed: (selector, timeoutMs) => run("expectNotDisplayed", [selector, timeoutMs]),
    expectEnabled: (selector, options) => run("expectEnabled", [selector, options]),
    expectValue: (selector, value, options) => run("expectValue", [selector, value, options]),
    swipe: (startX, startY, endX, endY, durationMs) => run("swipe", [startX, startY, endX, endY, durationMs]),
    scrollIntoView: (selector, options) => run("scrollIntoView", [selector, options?.direction, options]),
    pushFile: (remotePath, localPathOrBase64, options) => run("pushFile", [remotePath, localPathOrBase64, options]),
    pushRemoteFile: (remotePath, url, options) => run("pushRemoteFile", [remotePath, url, options]),
    pullFile: (remotePath, options) => run("pullFile", [remotePath, options]),
    installApp: (appPath) => run("installApp", [appPath]),
    removeApp: (appId) => run("removeApp", [appId]),
    startActivity: (appPackage, appActivity, options) => run("startActivity", [appPackage, appActivity, options]),
    openDeepLink: (url, appPackage, options) => run("openDeepLink", [url, appPackage, options]),
    deepLink: (url, appPackage, options) => run("deepLink", [url, appPackage, options]),
    pressBack: () => run("pressBack", []),
    pressKeyCode: (code) => run("pressKeyCode", [code]),
    backgroundApp: (seconds) => run("backgroundApp", [seconds]),
    activateApp: (appId) => run("activateApp", [appId]),
    terminateApp: (appId) => run("terminateApp", [appId]),
    setOrientation: (orientation) => run("setOrientation", [orientation]),
    pause: (ms) => run("pause", [ms]),
    expectVisible: (selector) => run("expectDisplayed", [selector]),
    expectHidden: (selector, timeoutMs) => run("expectNotDisplayed", [selector, timeoutMs]),
    captureText: async (selector, key) => {
      const value = await driver.$(resolveSelector(interpolateMobileText(selector, params))).getText();
      if (key) capture(key, value);
      return value;
    },
    screenshot: () => driver.takeScreenshot()
  };
}

const compatibleHealth = () => ({
  ok: true,
  service: "hellotest-mobile-engine",
  runner: "webdriverio+appium"
});

app.get("/health", async (_request, reply) => {
  reply.header("cache-control", "no-store");
  return compatibleHealth();
});

app.get("/health/live", async (_request, reply) => {
  reply.header("cache-control", "no-store");
  return {
    ...compatibleHealth(),
    status: lifecycleState.shuttingDown ? "stopping" : "live"
  };
});

app.get("/health/ready", async (_request, reply) => {
  reply.header("cache-control", "no-store");
  const { provider, appiumServerUrl } = buildCapabilities();
  if (lifecycleState.shuttingDown) {
    reply.code(503);
    return {
      ...compatibleHealth(),
      ok: false,
      status: "not_ready",
      provider,
      checks: {
        lifecycle: { required: true, status: "stopping" }
      }
    };
  }

  const readiness = await probeProviderReadiness(
    { provider, appiumServerUrl },
    { timeoutMs: resolveOperationalLimits().readinessTimeoutMs }
  );
  const providerRequired = requiresProviderReadiness();
  const serviceReady = readiness.ok || !providerRequired;
  reply.code(serviceReady ? 200 : 503);
  return {
    ...compatibleHealth(),
    ok: serviceReady,
    status: readiness.ok ? "ready" : (serviceReady ? "degraded" : readiness.status),
    provider: readiness.provider,
    checks: {
      provider: {
        ...readiness.dependency,
        required: providerRequired
      }
    }
  };
});

app.get("/api/v1/capabilities", async () => ({
  runner: "mobile",
  supported_platforms: ["android", "ios"],
  supported_engines: ["webdriverio", "appium"],
  supported_providers: ["local-appium", "saucelabs", "lambdatest", "browserstack", "crossbrowser", "other"],
  android_keywords: KEYWORDS,
  ios_keywords: KEYWORDS.filter((keyword) => !["pressBack", "pressKeyCode", "startActivity", "openDeepLink", "deepLink", "aiStep"].includes(keyword)),
  recorder_modes: ["local", "remote"]
}));

const executionSessions = createExecutionSessions({ createDriver: createSessionDriver, onCloseError: (details) => app.log.warn(details, "Mobile execution session cleanup failed") });
app.addHook("onClose", () => executionSessions.dispose());
app.delete("/api/v1/mobile/execution-sessions/:id", async (request) => {
  await executionSessions.close(request.params.id);
  return { status: "closed" };
});
app.post("/api/v1/mobile/execute", async (request) => {
  const payload = request.body || {};
  const platform = resolveMobilePlatform(payload);
  const key = payload.execution_session_key || randomUUID();
  try { return await executionSessions.execute(key, platform, payload, (driver) => executeMobileStepsWithDriver(driver, payload)); }
  finally { if (!payload.execution_session_key) await executionSessions.close(key); }
});

export async function executeMobileStepsWithDriver(driver, payload = {}) {
  const platform = resolveMobilePlatform(payload);
  const label = platform === "ios" ? "iOS" : "Android";
  const steps = Array.isArray(payload.steps) ? payload.steps : [];
  let params = buildMobileParameterValues(payload.parameter_values);
  const capturedValues = {};
  const repositoryResolver = buildRepositoryResolver(payload.object_repository || payload.objectRepository || []);
  const resolveSelector = (selector) => {
    const resolved = repositoryResolver(selector);
    return resolved === String(selector || "") ? resolved : interpolateMobileText(resolved, params);
  };
  const results = [];
  const captureWarnings = [];
  let screenshotBytes = 0;
  const maxScreenshotBytes = 8 * 1024 * 1024;
  const actionTimeoutMs = Math.max(250, Math.min(120000, Number(payload.timeouts?.action_timeout_ms) || 10000));
  const screenshotMode = payload.artifact_policy?.screenshot_mode;
  const shouldCaptureScreenshot = (status, source) => {
    if (status === "failed" && /^\s*\/\/\s*@hellotest-options\s+[^\r\n]*\bscreenshotOnFailure\b/i.test(source)) return true;
    if (["off", "all", "passed", "failed"].includes(screenshotMode)) return screenshotMode === "all" || screenshotMode === status;
    return status === "failed" ? payload.artifact_policy?.screenshot_on_failure !== false : payload.artifact_policy?.screenshot_on_success === true;
  };
  const captureScreenshot = async fileName => {
    const unavailable = reason => {
      const warning = `Screenshot ${fileName} was not retained: ${reason}. Device execution results are preserved.`;
      if (captureWarnings.length < 20) captureWarnings.push(warning);
      return { evidence: null, evidence_warning: warning };
    };
    if (screenshotBytes >= maxScreenshotBytes) return unavailable('the execution evidence budget was reached');
    try {
      const image = await driver.takeScreenshot();
      if (typeof image !== 'string' || !image.length || image.length >= 4 * 1024 * 1024) return unavailable('the image exceeded the per-screenshot limit or was empty');
      if (screenshotBytes + image.length > maxScreenshotBytes) return unavailable('the execution evidence budget was reached');
      screenshotBytes += image.length;
      return { evidence: { dataUrl: `data:image/png;base64,${image}`, fileName, mimeType: "image/png" } };
    } catch { return unavailable('the device could not capture an image'); }
  };

  for (const step of steps) {
    const startedAt = Date.now();
    params = buildMobileParameterValues({ ...payload.parameter_values, ...step.parameter_values, ...capturedValues });
    const source = String(step.automation_code || "").trim();
    const optionDirective = source.match(/^\s*\/\/\s*@hellotest-options\s+([^\r\n]*)/i)?.[1] || "";
    const timeoutMatch = optionDirective.match(/(?:^|\s)timeoutMs=(\d+)(?:\s|$)/i);
    const timeoutOverride = timeoutMatch ? Number(timeoutMatch[1]) : 0;
    const timeoutMs = Number.isInteger(timeoutOverride) && timeoutOverride >= 250 && timeoutOverride <= 120000 ? timeoutOverride : actionTimeoutMs;
    if (!source) {
      results.push({
        step_id: step.id,
        status: "blocked",
        note: `${label} step has no executable script.`
      });
      break;
    }

    try {
      await driver.setTimeout?.({ implicit: timeoutMs });
      const captures = await executeCodedMobileScript(driver, source, resolveSelector, params, platform, timeoutMs);
      Object.assign(capturedValues, captures);
      const evidence = shouldCaptureScreenshot("passed", source) ? await captureScreenshot(`mobile-${step.id}-passed.png`) : {};
      results.push({ step_id: step.id, status: "passed", note: `${label} step completed.`, captures, duration_ms: Date.now() - startedAt, ...evidence });
    } catch (error) {
      const evidence = shouldCaptureScreenshot("failed", source) ? await captureScreenshot(`mobile-${step.id}-failed.png`) : { evidence: null };
      results.push({
        step_id: step.id,
        status: "failed",
        duration_ms: Date.now() - startedAt,
        ...evidence,
        note: error instanceof Error ? error.message : `${label} step failed.`
      });
      break;
    } finally {
      try { await driver.setTimeout?.({ implicit: actionTimeoutMs }); } catch { /* Restore the engine default best-effort. */ }
    }
  }

  return { status: results.some((item) => item.status === "failed") ? "failed" : results.some((item) => item.status === "blocked") ? "blocked" : "passed", results, ...(captureWarnings.length ? { capture_warnings: captureWarnings } : {}) };
}

export const executeAndroidStepsWithDriver = executeMobileStepsWithDriver;

app.post("/api/v1/mobile/recorder/sessions", async (request) => {
  const payload = request.body || {};
  const id = randomUUID();
  const sessionToken = generateRecorderSessionToken();
  const mode = normalizeText(payload.recorder_mode) === "remote" ? "remote" : "local";
  const session = {
    id,
    status: "running",
    recorder_mode: mode,
    platform: resolveMobilePlatform(payload),
    display_mode: mode === "remote" ? "cloud-device" : "local-device",
    action_count: 0,
    network_count: 0,
    actions: [],
    started_at: nowIso(),
    last_activity_at: nowIso(),
    sessionTokenDigest: digestRecorderSessionToken(sessionToken),
    driver: null,
    driver_error: null
  };
  sessions.set(id, session);
  createSessionDriver(payload)
    .then((driver) => {
      const current = sessions.get(id);
      if (!current || current.status !== "running") {
        return driver.deleteSession().catch(() => undefined);
      }
      current.driver = driver;
      current.last_activity_at = nowIso();
      sessions.set(id, current);
    })
    .catch((error) => {
      const current = sessions.get(id);
      if (!current) return;
      current.driver_error = error instanceof Error ? error.message : "Unable to connect to Appium.";
      current.last_activity_at = nowIso();
      sessions.set(id, current);
    });
  return buildRecorderSessionResponse(session, sessionToken);
});

app.get("/api/v1/mobile/recorder/sessions/:id", async (request, reply) => {
  const session = sessions.get(request.params.id);
  if (!session) {
    reply.code(404);
    return { message: "Mobile recorder session not found" };
  }
  return buildRecorderSessionResponse(session, normalizeText(request.query?.session_token));
});

app.get("/api/v1/mobile/recorder/sessions/:id/live", async (request, reply) => {
  const session = sessions.get(request.params.id);
  if (!session) {
    reply.code(404);
    return "Mobile recorder session not found";
  }
  const sessionToken = normalizeText(
    request.headers?.[MOBILE_SESSION_TOKEN_HEADER]
    || request.query?.session_token
  );
  reply
    .header("content-type", "text/html; charset=utf-8")
    .header("cache-control", "no-store")
    .header("referrer-policy", "no-referrer");
  return `<!doctype html><html><head><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1"><title>HelloTest Mobile Recorder</title><style>body{margin:0;background:#101827;color:#f8fafc;font-family:Inter,system-ui,sans-serif}.bar{padding:12px 14px;background:#172033;border-bottom:1px solid rgba(255,255,255,.14);display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap}.stage{min-height:calc(100vh - 58px);display:grid;place-items:center;padding:18px}.device{width:min(390px,94vw);aspect-ratio:9/19.5;border:10px solid #263246;border-radius:34px;background:#0b1220;display:grid;place-items:center;box-shadow:0 24px 80px rgba(0,0,0,.45);overflow:hidden;position:relative}.device img{width:100%;height:100%;object-fit:contain;background:#000}.empty{padding:22px;text-align:center;color:#cbd5e1}.controls{position:fixed;left:0;right:0;bottom:0;display:flex;gap:8px;padding:10px;background:rgba(16,24,39,.92);border-top:1px solid rgba(255,255,255,.14)}input{flex:1;min-width:0;border:1px solid rgba(255,255,255,.18);border-radius:8px;background:#0b1220;color:#fff;padding:10px}button{border:1px solid rgba(255,255,255,.18);border-radius:8px;background:#2563eb;color:#fff;padding:10px 12px;font-weight:700}code{color:#8bd3ff}</style></head><body><div class="bar"><strong>HelloTest Mobile Recorder</strong><span>${session.display_mode} · <code>${session.id}</code></span></div><div class="stage"><div class="device" id="device"><img id="screen" alt="" /><div class="empty" id="empty">Connecting to Appium/scrcpy-style browser view...</div></div></div><div class="controls"><input id="text" placeholder="Type text on focused field" /><button id="type">Type</button><button id="back">Back</button></div><script>
const sessionId=${JSON.stringify(session.id)};
const sessionToken=${JSON.stringify(sessionToken)};
const sessionHeaders={"${MOBILE_SESSION_TOKEN_HEADER}":sessionToken};
const screen=document.getElementById("screen");
const empty=document.getElementById("empty");
const device=document.getElementById("device");
const withPath=(path)=>"/api/v1/mobile/recorder/sessions/"+encodeURIComponent(sessionId)+path;
async function refresh(){try{const response=await fetch(withPath("/screenshot")+"?t="+Date.now(),{cache:"no-store",headers:sessionHeaders});if(!response.ok)throw new Error(await response.text());const blob=await response.blob();const previous=screen.src;screen.src=URL.createObjectURL(blob);if(previous.startsWith("blob:"))URL.revokeObjectURL(previous);screen.style.display="block";empty.style.display="none";}catch(error){screen.style.display="none";empty.style.display="block";empty.textContent=String(error.message||error||"Waiting for device screenshot");}}
async function send(payload){const response=await fetch(withPath("/input"),{method:"POST",headers:{"Content-Type":"application/json",...sessionHeaders},body:JSON.stringify(payload)});if(!response.ok){const error=await response.json();empty.style.display="block";empty.textContent=error.message||"Input failed";}}
device.addEventListener("click",(event)=>{const rect=device.getBoundingClientRect();send({type:"tap",x:Math.round(event.clientX-rect.left),y:Math.round(event.clientY-rect.top),width:Math.round(rect.width),height:Math.round(rect.height)});});
document.getElementById("type").addEventListener("click",()=>{const value=document.getElementById("text").value;send({type:"type",value});});
document.getElementById("back").addEventListener("click",()=>send({type:"pressBack"}));
document.getElementById("back").hidden=${JSON.stringify(session.platform === "ios")};
async function poll(){await refresh();setTimeout(poll,1000);}poll();
</script></body></html>`;
});

app.get("/api/v1/mobile/recorder/sessions/:id/screenshot", async (request, reply) => {
  reply.header("cache-control", "no-store");
  const session = sessions.get(request.params.id);
  if (!session) {
    reply.code(404);
    return "Mobile recorder session not found";
  }
  if (!session.driver) {
    reply.code(503);
    return session.driver_error || "Waiting for Appium device connection";
  }
  try {
    // Multiple live viewers share an in-flight capture for this driver only.
    // Do not retain completed frames or mix captures across recorder sessions.
    const driver = session.driver;
    let capture = pendingScreenshots.get(driver);
    if (!capture) {
      capture = Promise.resolve().then(() => driver.takeScreenshot());
      pendingScreenshots.set(driver, capture);
      const clear = () => { if (pendingScreenshots.get(driver) === capture) pendingScreenshots.delete(driver); };
      void capture.then(clear, clear);
    }
    const image = await capture;
    reply.header("content-type", "image/png");
    return Buffer.from(image, "base64");
  } catch (error) {
    reply.code(500);
    return error instanceof Error ? error.message : "Unable to capture screenshot";
  }
});

app.post("/api/v1/mobile/recorder/sessions/:id/input", async (request, reply) => {
  const session = sessions.get(request.params.id);
  if (!session) {
    reply.code(404);
    return { message: "Mobile recorder session not found" };
  }
  const payload = request.body || {};
  if (session.status !== "running" || !session.driver) {
    reply.code(409);
    return { message: session.driver_error || "Wait for a connected device before recording actions." };
  }
  if (session.platform === "ios" && payload.type === "pressBack") {
    reply.code(400);
    return { message: "Use the app’s back control on iOS." };
  }
  try {
    if (payload.type === "tap") {
      const size = session.driver ? await session.driver.getWindowSize().catch(() => null) : null;
      const x = Math.round(Number(payload.x) * (Number(size?.width) || Number(payload.width) || 1) / (Number(payload.width) || 1));
      const y = Math.round(Number(payload.y) * (Number(size?.height) || Number(payload.height) || 1) / (Number(payload.height) || 1));
      if (session.driver) {
        await session.driver.action("pointer").move({ x, y }).down().up().perform();
      }
      return { action: recordAction(session, { type: "tap", x, y, locator: `point:${x},${y}` }) };
    }
    if (payload.type === "type") {
      const value = String(payload.value || "");
      if (session.driver) {
        await session.driver.keys(value);
      }
      return { action: recordAction(session, { type: "type", value }) };
    }
    if (payload.type === "pressBack") {
      if (session.driver) {
        await session.driver.back();
      }
      return { action: recordAction(session, { type: "pressBack" }) };
    }
    reply.code(400);
    return { message: "Unsupported mobile recorder input type" };
  } catch (error) {
    reply.code(500);
    return { message: error instanceof Error ? error.message : "Unable to send mobile recorder input" };
  }
});

app.post("/api/v1/mobile/recorder/sessions/:id/stop", async (request, reply) => {
  const session = sessions.get(request.params.id);
  if (!session) {
    reply.code(404);
    return { message: "Mobile recorder session not found" };
  }
  session.status = "stopped";
  session.last_activity_at = nowIso();
  session.sessionTokenDigest = null;
  await session.driver?.deleteSession().catch(() => undefined);
  session.driver = null;
  sessions.set(session.id, session);
  return buildRecorderSessionResponse(session);
});

export const shutdown = createGracefulShutdown({
  app,
  sessions,
  state: lifecycleState,
  timeoutMs: resolveOperationalLimits().shutdownTimeoutMs
});

let signalHandlersInstalled = false;
export const installSignalHandlers = () => {
  if (signalHandlersInstalled) return;
  signalHandlersInstalled = true;
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.once(signal, () => {
      shutdown(signal)
        .then((result) => app.log.info(result, "Mobile engine stopped gracefully"))
        .catch((error) => {
          app.log.error({ error, signal }, "Mobile engine graceful shutdown failed");
          process.exitCode = 1;
          setImmediate(() => process.exit(1));
        });
    });
  }
};

export const startMobileEngine = async () => {
  installSignalHandlers();
  return app.listen({ port, host: "0.0.0.0" });
};

export { app, buildCapabilities, lifecycleState, sessions };

const isMainModule = process.argv[1]
  && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  startMobileEngine().catch((error) => {
    app.log.error({ error }, "Unable to start mobile engine");
    process.exitCode = 1;
  });
}
