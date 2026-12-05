import { automationStepOptions } from "./automationStepOptions.js";
import { liveViewSessions, type LiveViewEntry } from "./liveViewSessions.js";
import { instrumentAutomationLines, createAutomationLineTracer, currentAutomationTraceLocation, type AutomationLineResult } from "./automationLineTrace.js";
import { resolveRepositoryLocator, splitRepositoryFrameLocator } from "./repositoryLocator.js";
import { completePlaywrightAction, createPlaywrightCodeBindings, runPlaywrightClick, usesExpressionParameterBindings, type PlaywrightLocatorBinding } from "./playwrightBindings.js";
import { createPlaywrightReadiness, nativeActionReadiness, observeReadiness } from "./playwrightReadiness.js";
import { recoverLegacyRecordedRequiredField } from "./legacyRecordedRequiredField.js";
import { resolveRecordedTarget } from "./recordedLocatorResolution.js";
import { normalizeAutomationAssertionTimeoutMs } from "./automationAssertionPolicy.js";
import { automationTabIdentityUrl, canonicalAutomationTabUrl, type AutomationTabIdentity } from "./automationTabIdentity.js";
import { parse } from "acorn";
import { createHash } from "node:crypto";
import { expect as playwrightExpect } from "playwright/test";
import { compressBrowserVideo, deliverEngineArtifacts } from "./engineArtifacts.js";
import { assertAutomationAsyncOwnership } from "./automationAsyncOwnership.js";
import { automationRecoveryDecision, type AutomationRecoveryReason, type AutomationRecoverySummary } from "./automationRecoveryPolicy.js";
import { classifyWebFailure, observeFailedWebPage } from "./automationFailureObservation.js";
import { createInspectionProxy } from "./inspectionProxy.js";
import { hasConfiguredInspectionOriginRoute } from "./inspectionSecurity.js";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Builder, By, Key, until, type WebDriver, type WebElement } from "selenium-webdriver";
import {
  chromium,
  errors,
  firefox,
  webkit,
  type Browser,
  type BrowserContext,
  type Frame,
  type Locator,
  type Page,
  type Video
} from "playwright";
import type { EngineArtifactRef, EngineRunEnvelope, EngineRunStep, EngineStepOutcomeStatus, EngineWebEngineProvider, HelloTestWebFailureReport, HelloTestWebReadinessWait } from "../contracts/hellotest.js";
import {
  buildInitialContext,
  interpolateText,
  normalizeKey,
  normalizeText,
  registerContextValue,
  stringifyValue,
  type RuntimeExecutionContext
} from "./runtimeContext.js";

type StepEvidence = {
  dataUrl: string;
  fileName?: string;
  mimeType?: string;
};

type WebConsoleEntry = {
  type: string;
  text: string;
  timestamp: string;
  location?: string | null;
};

type WebNetworkEntry = {
  method: string;
  url: string;
  status?: number | null;
  resource_type?: string | null;
  error?: string | null;
  timestamp: string;
};

type WebDiagnosticsMarker = {
  started_at: string;
  console_index: number;
  network_index: number;
  readiness_wait_index?: number;
};

type WebStepDetail = {
  provider: EngineWebEngineProvider;
  started_at: string;
  ended_at: string;
  duration_ms: number;
  url: string;
  console: WebConsoleEntry[];
  network: WebNetworkEntry[];
  captures: Record<string, string>;
  readiness_waits?: HelloTestWebReadinessWait[];
  capture_warnings?: string[];
  recovery?: AutomationRecoverySummary;
  first_failure?: HelloTestWebFailureReport;
};

type WebStepExecutionResult = {
  status: "passed" | "failed";
  note: string;
  captures: Record<string, string>;
  web_detail: WebStepDetail;
  line_results?: AutomationLineResult[];
  evidence?: StepEvidence | null;
  recovery_attempted: boolean;
  recovery_succeeded: boolean;
};

type StepExecutionOptions = {
  step: EngineRunStep;
  context: RuntimeExecutionContext;
  envelope: EngineRunEnvelope;
  lineResults?: AutomationLineResult[];
  attempt?: number;
};

type PageLocatorFacade = {
  click: (options?: WebElementOptions) => Promise<void>;
  fill: (value: string, options?: WebFillOptions) => Promise<void>;
  press: (key: string, options?: WebElementOptions) => Promise<void>;
  hover: (options?: WebElementOptions) => Promise<void>;
  dblclick: (options?: WebElementOptions) => Promise<void>;
  selectOption: (value: string | string[], options?: WebElementOptions) => Promise<void>;
  setInputFiles: (files: string | string[], options?: WebElementOptions) => Promise<void>;
  check: (options?: WebElementOptions) => Promise<void>;
  uncheck: (options?: WebElementOptions) => Promise<void>;
  textContent: () => Promise<string>;
  innerText: () => Promise<string>;
  inputValue: () => Promise<string>;
  isVisible: () => Promise<boolean>;
  getAttribute: (name: string) => Promise<string | null>;
  waitFor: (options?: { state?: "attached" | "detached" | "visible" | "hidden"; timeout?: number }) => Promise<void>;
  waitForActionability?: (timeoutMs: number, editable: boolean) => Promise<void>;
  first: () => PageLocatorFacade;
  nth: (index: number) => PageLocatorFacade;
  count: () => Promise<number>;
};

type PageFacade = {
  goto: (url: string, options?: WebGotoOptions) => Promise<void>;
  reload: () => Promise<void>;
  goBack: () => Promise<void>;
  goForward: () => Promise<void>;
  click: (target: string) => Promise<void>;
  fill: (target: string, value: string) => Promise<void>;
  press: (target: string, key: string) => Promise<void>;
  waitForTimeout: (ms: number) => Promise<void>;
  waitForURL: (expected: string) => Promise<void>;
  waitForLoadState: (state?: string) => Promise<void>;
  mouse: {
    wheel: (deltaX: number, deltaY: number) => Promise<void>;
  };
  waitForSelector: (target: string, options?: { state?: "attached" | "detached" | "visible" | "hidden"; timeout?: number }) => Promise<PageLocatorFacade>;
  url: () => Promise<string>;
  textContent: (target: string) => Promise<string>;
  locator: (target: string) => PageLocatorFacade;
  getByText: (target: string, options?: { exact?: boolean }) => PageLocatorFacade;
  getByLabel: (target: string, options?: { exact?: boolean }) => PageLocatorFacade;
  getByPlaceholder: (target: string, options?: { exact?: boolean }) => PageLocatorFacade;
  getByTestId: (target: string) => PageLocatorFacade;
  getByTitle: (target: string, options?: { exact?: boolean }) => PageLocatorFacade;
  getByAltText: (target: string, options?: { exact?: boolean }) => PageLocatorFacade;
  getByRole: (role: string, options?: { name?: string | RegExp; exact?: boolean }) => PageLocatorFacade;
  keyboard: {
    press: (key: string) => Promise<void>;
  };
};

type ExpectationApi = ((actual: unknown) => {
  toBe: (expected: unknown) => void;
  toContain: (expected: unknown) => void;
  toBeTruthy: () => void;
  toBeVisible: () => Promise<void>;
  toContainText: (expected: unknown) => Promise<void>;
  toHaveText: (expected: unknown) => Promise<void>;
  toHaveValue: (expected: unknown) => Promise<void>;
  toHaveURL: (expected: unknown) => Promise<void>;
}) & {
  equal: (actual: unknown, expected: unknown, label?: string) => void;
  truthy: (actual: unknown, label?: string) => void;
  contains: (actual: unknown, expected: unknown, label?: string) => void;
};

type WebExecutionBindings = {
  page: PageFacade;
  web: Record<string, unknown>;
  expect: ExpectationApi;
  params: Record<string, string>;
  capture: (parameter: string, value: unknown) => void;
  playwrightPage?: Page;
  driver?: WebDriver;
};

type WebElementOptions = {
  timeoutMs?: number;
  scroll?: "nearest" | "center" | "top" | "bottom" | "none" | boolean;
  waitFor?: "attached" | "visible" | "hidden" | "detached";
  force?: boolean;
  trial?: boolean;
  button?: "left" | "right" | "middle";
};

type WebFillOptions = WebElementOptions & {
  clear?: boolean;
  type?: "fill" | "char-by-char";
  delayMs?: number;
};

type WebGotoOptions = {
  timeoutMs?: number;
  waitUntil?: "load" | "domcontentloaded" | "networkidle" | "commit";
};

type WebLoadState = "load" | "domcontentloaded" | "networkidle" | "commit";
type RecordedTargetCondition = "attached" | "visible" | "visible-enabled" | "editable";

type WebTabTarget =
  | string
  | number
  | {
      index?: number;
      title?: string;
      url?: string;
      identity?: AutomationTabIdentity;
      opener?: "current";
      latest?: boolean;
      current?: boolean;
    };

type WebTabInfo = {
  index: number;
  title: string;
  url: string;
  active: boolean;
};

type WebScrollOptions = {
  direction?: "up" | "down" | "left" | "right";
  amount?: number;
  deltaX?: number;
  deltaY?: number;
};

type RepositoryPageContext = { url: string; ownedPopup: boolean };
type RepositoryLocatorResolution = { candidates: string[]; verifiedCandidates?: string[]; popup?: boolean };
type RepositoryLocatorResolver = (target: string, context?: RepositoryPageContext) => RepositoryLocatorResolution;

type WebSession = {
  readonly provider: EngineWebEngineProvider;
  repositoryLocators: (target: string, page?: Page) => string[];
  repositoryNativeLocator?: (target: string, page: Page) => string | PlaywrightLocatorBinding;
  start: () => Promise<void>;
  stop: (finalStatus?: EngineStepOutcomeStatus) => Promise<WebSessionArtifacts>;
  setStepTimeout?: (timeoutMs?: number) => Promise<() => Promise<void> | void> | (() => Promise<void> | void);
  getTimeoutPolicy?: () => ReturnType<typeof resolveTimeoutPolicy>;
  waitForDefaultReadiness?: (page?: Page) => Promise<void>;
  waitForActionReadiness?: (timeoutMs?: number, page?: Page) => Promise<void>;
  waitForFrameActionReadiness?: (frame: Frame, timeoutMs: number, page?: Page) => Promise<void>;
  recordReadinessWait: (wait: HelloTestWebReadinessWait) => void;
  startRetryTrace?: () => Promise<void>;
  goto: (target: string, options?: WebGotoOptions) => Promise<void>;
  reload: (options?: WebGotoOptions) => Promise<void>;
  goBack: (options?: WebGotoOptions) => Promise<void>;
  goForward: (options?: WebGotoOptions) => Promise<void>;
  waitForLoadState: (state?: WebLoadState, options?: { timeoutMs?: number }) => Promise<void>;
  openTab: (target?: string | null, options?: WebGotoOptions) => Promise<void>;
  closeTab: (target?: WebTabTarget | null) => Promise<void>;
  waitForCurrentTabClosed?: () => Promise<void>;
  switchTab: (target?: WebTabTarget | null) => Promise<void>;
  tabs: () => Promise<WebTabInfo[]>;
  click: (target: string, options?: WebElementOptions) => Promise<void>;
  hover: (target: string, options?: WebElementOptions) => Promise<void>;
  dblclick: (target: string, options?: WebElementOptions) => Promise<void>;
  rightClick: (target: string, options?: WebElementOptions) => Promise<void>;
  drag: (source: string, destination: string, options?: WebElementOptions) => Promise<void>;
  fill: (target: string, value: string, options?: WebFillOptions) => Promise<void>;
  select: (target: string, value: string, options?: WebElementOptions) => Promise<void>;
  check: (target: string, options?: WebElementOptions) => Promise<void>;
  uncheck: (target: string, options?: WebElementOptions) => Promise<void>;
  uploadFile: (target: string, files: string | string[], options?: WebElementOptions) => Promise<void>;
  uploadRemoteFile: (target: string, url: string, options?: WebElementOptions) => Promise<void>;
  press: (target: string | null, key: string, options?: WebElementOptions) => Promise<void>;
  scroll: (deltaX?: number, deltaY?: number, options?: WebScrollOptions) => Promise<void>;
  waitForTimeout: (ms: number) => Promise<void>;
  waitForSelector: (target: string, state?: "attached" | "detached" | "visible" | "hidden", timeoutMs?: number) => Promise<void>;
  waitForUrl: (expected: string, options?: { timeoutMs?: number; match?: "contains" | "equals" }) => Promise<void>;
  expectVisible: (target: string, options?: WebElementOptions) => Promise<void>;
  expectHidden: (target: string, options?: WebElementOptions) => Promise<void>;
  expectEnabled: (target: string, options?: WebElementOptions) => Promise<void>;
  expectText: (target: string | null, expected: string, options?: WebElementOptions & { match?: "contains" | "equals" }) => Promise<void>;
  expectValue: (target: string, expected: string, options?: WebElementOptions & { match?: "contains" | "equals" }) => Promise<void>;
  text: (target: string, options?: WebElementOptions & { trim?: boolean }) => Promise<string>;
  value: (target: string, options?: WebElementOptions) => Promise<string>;
  screenshot: (label: string) => Promise<StepEvidence>;
  observeFailure?: (deadline: number, stopped: () => boolean) => Promise<HelloTestWebFailureReport["page"]>;
  markDiagnostics: () => WebDiagnosticsMarker;
  collectDiagnostics: (marker: WebDiagnosticsMarker, captures: Record<string, string>, durationMs: number) => Promise<WebStepDetail>;
  bindings: () => Pick<WebExecutionBindings, "page" | "playwrightPage" | "driver">;
};

type WebSessionArtifacts = {
  capture_warnings?: string[];
  trace_path?: string | null;
  video_path?: string | null;
  artifact_refs?: EngineArtifactRef[];
};

type ParsedAction =
  | { kind: "goto"; target: string }
  | { kind: "click"; target: string }
  | { kind: "fill"; target: string; value: string }
  | { kind: "press"; target: string | null; key: string }
  | { kind: "wait"; durationMs: number }
  | { kind: "check"; target: string }
  | { kind: "uncheck"; target: string };

type ParsedExpectation =
  | { kind: "url"; expected: string }
  | { kind: "visible"; target: string }
  | { kind: "visible_many"; targets: string[] }
  | { kind: "text"; target: string | null; expected: string };

const DEFAULT_SELENIUM_GRID_URL = String(process.env.SELENIUM_GRID_URL || "http://127.0.0.1:4444/wd/hub").trim();
const ARTIFACT_ROOT = process.env.ARTIFACT_ROOT || "/artifacts";
const SELENIUM_BROWSER_MAP: Record<string, string> = {
  chromium: "chrome",
  firefox: "firefox",
  webkit: "MicrosoftEdge"
};

const AsyncFunction = Object.getPrototypeOf(async function () {
  return undefined;
}).constructor as new (...args: string[]) => (...values: unknown[]) => Promise<unknown>;

const PLAYWRIGHT_BROWSER_MAP = {
  chromium,
  firefox,
  webkit
} as const;

const normalizeProvider = (value: string | null | undefined): EngineWebEngineProvider =>
  value === "selenium" ? "selenium" : "playwright";

const normalizePositiveInteger = (value: unknown, fallback: number, min: number, max: number) => {
  const parsed =
    typeof value === "number" && Number.isFinite(value)
      ? Math.trunc(value)
      : typeof value === "string" && value.trim()
        ? Number.parseInt(value.trim(), 10)
        : Number.NaN;

  const next = Number.isFinite(parsed) ? parsed : fallback;
  return Math.max(min, Math.min(max, next));
};

const resolveTimeoutPolicy = (envelope: EngineRunEnvelope) => ({
  navigation: normalizePositiveInteger(envelope.timeouts?.navigation_timeout_ms, 30_000, 1_000, 600_000),
  action: normalizePositiveInteger(envelope.timeouts?.action_timeout_ms, 5_000, 250, 120_000),
  assertion: normalizeAutomationAssertionTimeoutMs(envelope.timeouts?.assertion_timeout_ms),
  recoveryWait: normalizePositiveInteger(envelope.timeouts?.recovery_wait_ms, 750, 100, 30_000),
  domcontentloadedWait: normalizePositiveInteger(envelope.timeouts?.domcontentloaded_wait_ms, 5_000, 0, 60_000),
  networkIdleWait: normalizePositiveInteger(envelope.timeouts?.network_idle_wait_ms, 1_500, 0, 30_000)
});

const shouldCaptureStepScreenshot = (policy: EngineRunEnvelope["artifact_policy"], status: "passed" | "failed", explicitFailure = false) => {
  if (status === "failed" && explicitFailure) return true;
  const mode = policy?.screenshot_mode;
  if (mode === "all") return true;
  if (mode === "passed") return status === "passed";
  if (mode === "failed") return status === "failed";
  if (mode === "off") return false;
  return status === "failed" ? policy?.screenshot_on_failure !== false : policy?.screenshot_on_success === true;
};

const clampTimeout = (value: unknown, fallback: number) => {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? Math.min(Math.max(250, numeric), 120_000) : fallback;
};

const normalizeElementOptions = (options?: WebElementOptions | null, fallbackTimeout = 10_000) => ({
  timeoutMs: clampTimeout(options?.timeoutMs, fallbackTimeout),
  scroll: options?.scroll ?? "nearest",
  waitFor: options?.waitFor || "visible",
  force: options?.force === true,
  trial: options?.trial === true,
  button: (options?.button === "right" || options?.button === "middle" ? options.button : "left") as "left" | "right" | "middle"
});

const normalizeLoadState = (value?: string | null): WebLoadState => {
  if (value === "networkidle" || value === "load" || value === "domcontentloaded" || value === "commit") {
    return value;
  }

  return "domcontentloaded";
};

const resolveScrollDelta = (deltaX?: number, deltaY?: number, options?: WebScrollOptions | null) => {
  const amount = Math.max(1, Math.abs(Number(options?.amount || 0)) || Math.max(Math.abs(Number(deltaY || 0)), Math.abs(Number(deltaX || 0)), 600));

  if (options?.direction === "up") {
    return { x: 0, y: -amount };
  }
  if (options?.direction === "down") {
    return { x: 0, y: amount };
  }
  if (options?.direction === "left") {
    return { x: -amount, y: 0 };
  }
  if (options?.direction === "right") {
    return { x: amount, y: 0 };
  }

  return {
    x: Number.isFinite(Number(options?.deltaX)) ? Number(options?.deltaX) : Number(deltaX || 0),
    y: Number.isFinite(Number(options?.deltaY)) ? Number(options?.deltaY) : Number(deltaY ?? 600)
  };
};

const shouldRecordVideo = (envelope: EngineRunEnvelope) => (envelope.artifact_policy?.video_mode || "off") !== "off";

const shouldLaunchHeadless = (envelope: EngineRunEnvelope) => {
  if (envelope.headless !== false) {
    return true;
  }

  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    return true;
  }

  return false;
};

const shouldAttachVideo = (envelope: EngineRunEnvelope, finalStatus?: EngineStepOutcomeStatus) => {
  const mode = envelope.artifact_policy?.video_mode || "off";

  if (mode === "off") {
    return false;
  }

  if (mode === "retain-on-failure") {
    return finalStatus === "failed" || finalStatus === "blocked";
  }

  return true;
};

export const getLiveSessionStatus = (provider: EngineWebEngineProvider = "playwright", engineRunId?: string) => liveViewSessions.status(provider, engineRunId);
export const captureLiveSessionScreenshot = (provider: EngineWebEngineProvider = "playwright", engineRunId?: string) => liveViewSessions.capture(provider, engineRunId);
const registerLiveViewSession = (entry: LiveViewEntry) => liveViewSessions.register(entry);
const unregisterLiveViewSession = (id: string | null) => liveViewSessions.unregister(id);

const normalizeBrowser = (value: string | null | undefined) => {
  const normalized = normalizeText(value)?.toLowerCase() || "chromium";

  if (normalized === "firefox") {
    return "firefox" as const;
  }

  if (normalized === "webkit" || normalized === "safari") {
    return "webkit" as const;
  }

  return "chromium" as const;
};

const stripWrappingQuotes = (value: string) => value.replace(/^["'`]+|["'`]+$/g, "").trim();

const escapeXPathLiteral = (value: string) => {
  if (!value.includes("'")) {
    return `'${value}'`;
  }

  if (!value.includes("\"")) {
    return `"${value}"`;
  }

  return `concat(${value.split("'").map((part) => `'${part}'`).join(`, "\"'\"", `)})`;
};

const extractQuotedText = (value: string) => {
  const match = value.match(/["'`](.+?)["'`]/);
  return match ? match[1].trim() : null;
};

const extractUrlCandidate = (value: string) => {
  const urlMatch = value.match(/https?:\/\/[^\s]+/i);

  if (urlMatch?.[0]) {
    return urlMatch[0];
  }

  const quotedPathMatch = value.match(/["'`](https?:\/\/[^"'`\s]+|\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+)["'`]/i);

  if (quotedPathMatch?.[1]) {
    return quotedPathMatch[1];
  }

  const pathMatch = value.match(/(?:open|navigate|goto|go|visit)\s+(?:to\s+)?(\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+)/i);
  return pathMatch?.[1] || null;
};

const titleCaseLabel = (value: string) => value.replace(/\s+/g, " ").trim();

const buildExpectApi = (): ExpectationApi => {
  const getLocatorText = async (actual: unknown) => {
    const maybeLocator = actual as Partial<PageLocatorFacade> | null;

    if (maybeLocator && typeof maybeLocator.textContent === "function") {
      return maybeLocator.textContent();
    }

    if (maybeLocator && typeof maybeLocator.innerText === "function") {
      return maybeLocator.innerText();
    }

    return stringifyValue(actual);
  };

  const api = ((actual: unknown) => ({
    toBe(expected: unknown) {
      if (actual !== expected) {
        throw new Error(`Expected ${stringifyValue(actual)} to equal ${stringifyValue(expected)}`);
      }
    },
    toContain(expected: unknown) {
      if (!String(actual ?? "").includes(String(expected ?? ""))) {
        throw new Error(`Expected ${stringifyValue(actual)} to contain ${stringifyValue(expected)}`);
      }
    },
    toBeTruthy() {
      if (!actual) {
        throw new Error(`Expected ${stringifyValue(actual)} to be truthy`);
      }
    },
    async toBeVisible() {
      const maybeLocator = actual as Partial<PageLocatorFacade> | null;

      if (!maybeLocator || typeof maybeLocator.isVisible !== "function") {
        throw new Error("Expected a page locator for toBeVisible().");
      }

      if (!await maybeLocator.isVisible()) {
        throw new Error("Expected locator to be visible.");
      }
    },
    async toContainText(expected: unknown) {
      const actualText = await getLocatorText(actual);
      if (!actualText.includes(String(expected ?? ""))) {
        throw new Error(`Expected ${stringifyValue(actualText)} to contain ${stringifyValue(expected)}`);
      }
    },
    async toHaveText(expected: unknown) {
      const actualText = await getLocatorText(actual);
      if (actualText !== String(expected ?? "")) {
        throw new Error(`Expected ${stringifyValue(actualText)} to equal ${stringifyValue(expected)}`);
      }
    },
    async toHaveValue(expected: unknown) {
      const maybeLocator = actual as Partial<PageLocatorFacade> | null;
      const actualValue =
        maybeLocator && typeof maybeLocator.inputValue === "function"
          ? await maybeLocator.inputValue()
          : stringifyValue(actual);

      if (actualValue !== String(expected ?? "")) {
        throw new Error(`Expected ${stringifyValue(actualValue)} to equal ${stringifyValue(expected)}`);
      }
    },
    async toHaveURL(expected: unknown) {
      const maybePage = actual as Partial<PageFacade> | null;
      const actualUrl =
        maybePage && typeof maybePage.url === "function"
          ? await maybePage.url()
          : stringifyValue(actual);
      const matcher = expected instanceof RegExp ? expected : null;
      const passed = matcher ? matcher.test(actualUrl) : actualUrl.includes(String(expected ?? ""));

      if (!passed) {
        throw new Error(`Expected URL ${stringifyValue(actualUrl)} to match ${stringifyValue(expected)}`);
      }
    }
  })) as ExpectationApi;

  api.equal = (actual, expected, label) => {
    if (actual !== expected) {
      throw new Error(label || `Expected ${stringifyValue(actual)} to equal ${stringifyValue(expected)}`);
    }
  };

  api.truthy = (actual, label) => {
    if (!actual) {
      throw new Error(label || `Expected ${stringifyValue(actual)} to be truthy`);
    }
  };

  api.contains = (actual, expected, label) => {
    if (!String(actual ?? "").includes(String(expected ?? ""))) {
      throw new Error(label || `Expected ${stringifyValue(actual)} to contain ${stringifyValue(expected)}`);
    }
  };

  return api;
};

const resolveNavigationTarget = (target: string, envelope: EngineRunEnvelope) => {
  const trimmed = stripWrappingQuotes(target);
  const baseUrl = normalizeText(envelope.environment?.base_url || null);

  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  if (trimmed.startsWith("/") && baseUrl) {
    return new URL(trimmed, baseUrl).toString();
  }

  if (["home", "homepage", "application", "site", "landing page"].includes(trimmed.toLowerCase()) && baseUrl) {
    return baseUrl;
  }

  return baseUrl ? new URL(trimmed, `${baseUrl.replace(/\/+$/, "")}/`).toString() : trimmed;
};

const parseActionText = (step: EngineRunStep, context: RuntimeExecutionContext): ParsedAction | null => {
  const action = interpolateText(step.action || "", context).trim();

  if (!action) {
    return null;
  }

  const normalized = action.toLowerCase();
  const urlCandidate = extractUrlCandidate(action);

  if (/^(open|navigate|goto|go|visit)\b/.test(normalized) || urlCandidate) {
    return {
      kind: "goto",
      target: urlCandidate || action.replace(/^(open|navigate|goto|go|visit)\s+(to\s+)?/i, "").trim()
    };
  }

  const fillMatch = action.match(/^(?:enter|type|fill|input|write)\s+(.+?)\s+(?:into|in|to)\s+(.+)$/i);
  if (fillMatch) {
    return {
      kind: "fill",
      value: stripWrappingQuotes(fillMatch[1]),
      target: stripWrappingQuotes(fillMatch[2])
    };
  }

  const clickMatch = action.match(/^(?:click|tap|submit|choose|select)\s+(.+)$/i);
  if (clickMatch) {
    return {
      kind: "click",
      target: stripWrappingQuotes(clickMatch[1].replace(/\s+(button|link|tab|option)$/i, ""))
    };
  }

  const waitMatch = action.match(/^wait(?: for)?\s+(\d+)\s*(ms|milliseconds|s|sec|seconds)?$/i);
  if (waitMatch) {
    const amount = Number.parseInt(waitMatch[1], 10);
    const unit = (waitMatch[2] || "ms").toLowerCase();

    return {
      kind: "wait",
      durationMs: unit.startsWith("s") ? amount * 1000 : amount
    };
  }

  const pressMatch = action.match(/^press\s+([A-Za-z0-9_]+)(?:\s+(?:on|in)\s+(.+))?$/i);
  if (pressMatch) {
    return {
      kind: "press",
      key: pressMatch[1].toUpperCase(),
      target: pressMatch[2] ? stripWrappingQuotes(pressMatch[2]) : null
    };
  }

  const checkMatch = action.match(/^(check|tick)\s+(.+)$/i);
  if (checkMatch) {
    return {
      kind: "check",
      target: stripWrappingQuotes(checkMatch[2])
    };
  }

  const uncheckMatch = action.match(/^(uncheck|untick)\s+(.+)$/i);
  if (uncheckMatch) {
    return {
      kind: "uncheck",
      target: stripWrappingQuotes(uncheckMatch[2])
    };
  }

  return null;
};

const normalizeExpectedVisibleTarget = (value: string) =>
  stripWrappingQuotes(value)
    .replace(/\b(fields?|buttons?|links?|controls?)\b/gi, "")
    .replace(/^(?:a|an|the)\s+/i, "")
    .replace(/[.。]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

const splitExpectedTargetList = (value: string) =>
  value
    .split(/\s*,\s*|\s+and\s+/i)
    .map(normalizeExpectedVisibleTarget)
    .filter((item) => item.length > 0 && !/\b(page|screen|loads?|loaded|with|visible|displayed|shown)\b/i.test(item));

const extractExpectedVisibleTargets = (expected: string) => {
  if (!/\b(visible|displayed|shown|loads?|loaded|available|appears?)\b/i.test(expected)) {
    return [];
  }

  const targets = new Set<string>();

  for (const match of expected.matchAll(/["'`](.+?)["'`]\s*(?:button|link|field|control)?/gi)) {
    const target = normalizeExpectedVisibleTarget(match[1]);
    if (target) {
      targets.add(target);
    }
  }

  const fieldListMatch =
    expected.match(/\b(?:with|showing|contains?|has)\s+(.+?)\s+fields?\b/i)
    || expected.match(/([A-Za-z0-9_,\s'"`-]+?)\s+fields?\b/i);

  if (fieldListMatch?.[1]) {
    splitExpectedTargetList(fieldListMatch[1]).forEach((target) => targets.add(target));
  }

  const buttonListMatch = expected.match(/\b(?:and|with|has|contains?)\s+(.+?)\s+buttons?\b/i);
  if (buttonListMatch?.[1]) {
    splitExpectedTargetList(buttonListMatch[1]).forEach((target) => targets.add(target));
  }

  return [...targets];
};

const parseExpectedResult = (step: EngineRunStep, context: RuntimeExecutionContext): ParsedExpectation | null => {
  const expected = interpolateText(step.expected_result || "", context).trim();

  if (!expected) {
    return null;
  }

  const visibleTargets = extractExpectedVisibleTargets(expected);
  if (visibleTargets.length > 1) {
    return {
      kind: "visible_many",
      targets: visibleTargets
    };
  }

  if (visibleTargets.length === 1) {
    return {
      kind: "visible",
      target: visibleTargets[0]
    };
  }

  const urlCandidate = extractUrlCandidate(expected);
  const explicitUrlExpectation = expected.match(/\burl\s+(?:is|should be|contains|includes|ends with|starts with)\s+(.+)$/i);
  if (urlCandidate || explicitUrlExpectation?.[1]) {
    return {
      kind: "url",
      expected: stripWrappingQuotes(urlCandidate || explicitUrlExpectation?.[1] || expected)
    };
  }

  const visibleMatch = expected.match(/(.+?)\s+(?:is|should be)\s+(?:visible|displayed|shown)$/i);
  if (visibleMatch) {
    return {
      kind: "visible",
      target: normalizeExpectedVisibleTarget(visibleMatch[1])
    };
  }

  const quoted = extractQuotedText(expected);
  if (quoted) {
    return {
      kind: "text",
      target: null,
      expected: quoted
    };
  }

  return null;
};

const candidateTokens = (target: string) => {
  const trimmed = stripWrappingQuotes(target);
  const quoted = extractQuotedText(trimmed);
  const fallback = quoted || trimmed;

  return {
    raw: trimmed,
    text: fallback
  };
};

const normalizeRepositoryKey = (value: unknown) =>
  normalizeText(typeof value === "string" ? value : null)
    ?.toLowerCase()
    .replace(/page\b/g, "")
    .replace(/[^a-z0-9.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  || "";

type ObjectRepositoryEntry = NonNullable<EngineRunEnvelope["object_repository"]>[number];
type LocatorResolutionState = "attached" | "visible";

const uniqueTextValues = (values: Array<unknown>) => {
  const seen = new Set<string>();
  const result: string[] = [];

  values.forEach((value) => {
    const normalized = normalizeText(typeof value === "string" ? value : null);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  });

  return result;
};

const normalizeRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

const locatorValueFromUnknown = (value: unknown) => {
  if (typeof value === "string") {
    return normalizeText(value);
  }

  const record = normalizeRecord(value);
  return normalizeText(
    typeof record.locator === "string"
      ? record.locator
      : typeof record.selector === "string"
        ? record.selector
        : typeof record.value === "string"
          ? record.value
          : null
  );
};

const repositoryFallbackLocators = (entry: ObjectRepositoryEntry) => {
  const record = entry as unknown as Record<string, unknown>;
  const metadata = normalizeRecord(record.metadata);
  const fallbackSources = [
    record.fallback_locators,
    metadata.fallback_locators,
    metadata.locator_candidates,
    metadata.previous_locators
  ];

  return uniqueTextValues(fallbackSources.flatMap((source) =>
    Array.isArray(source) ? source.map(locatorValueFromUnknown) : [locatorValueFromUnknown(source)]
  ));
};

const repositoryLocatorCandidatesForEntry = (entry: ObjectRepositoryEntry) => {
  const record = entry as unknown as Record<string, unknown>;
  const metadata = normalizeRecord(record.metadata);

  return uniqueTextValues([
    entry.locator,
    metadata.playwright_locator,
    metadata.primary_playwright_locator,
    metadata.locator,
    ...repositoryFallbackLocators(entry),
    ...(Array.isArray(entry.previous_locators) ? entry.previous_locators : [])
  ]);
};

const repositoryMatchKeysForEntry = (entry: ObjectRepositoryEntry) => {
  const record = entry as unknown as Record<string, unknown>;
  const metadata = normalizeRecord(record.metadata);

  return uniqueTextValues([
    entry.locator,
    entry.locator_intent,
    entry.object_name,
    entry.screen_name && entry.object_name ? `${entry.screen_name}.${entry.object_name}` : null,
    entry.page_key && entry.object_name ? `${entry.page_key}.${entry.object_name}` : null,
    entry.screen_name && entry.locator_intent ? `${entry.screen_name}.${entry.locator_intent}` : null,
    entry.page_key && entry.locator_intent ? `${entry.page_key}.${entry.locator_intent}` : null,
    metadata.object_label,
    metadata.object_name,
    metadata.playwright_locator,
    ...repositoryLocatorCandidatesForEntry(entry)
  ]).map(normalizeRepositoryKey).filter(Boolean);
};

const resolveObjectRepositoryLocatorCandidates = (envelope: EngineRunEnvelope, target: string, caseId: string | null, context?: RepositoryPageContext) => {
  const targetKey = normalizeRepositoryKey(stripWrappingQuotes(target));

  if (!targetKey || !Array.isArray(envelope.object_repository)) {
    return { candidates: [target] };
  }

  const entries = envelope.object_repository.filter(entry => !normalizeRecord(entry.metadata).merged_into_entry_id);
  const select = (candidates: ObjectRepositoryEntry[], label: string) => {
    const owned = caseId ? candidates.filter(entry => entry.test_case_id === caseId || entry.source_case_ids?.includes(caseId)) : [];
    const shared = candidates.filter(entry => !entry.test_case_id && !entry.source_case_ids?.length);
    const preferred = owned.length ? owned : shared.length ? shared : candidates;
    const references = preferred.map(entry => {
      const metadata = normalizeRecord(entry.metadata);
      return metadata.repository_page_scope === "popup"
        ? JSON.stringify([entry.locator, entry.page_url, metadata.observed_route_sha256 || null, "popup"])
        : entry.locator;
    });
    if (new Set(references).size > 1) {
      throw new Error(`This ${label} repository reference matches multiple fields. Choose a unique saved Screen.Field reference.`);
    }
    return preferred[0];
  };
  const canonical = entries.filter(entry => {
    const metadata = normalizeRecord(entry.metadata);
    const screen = normalizeText(entry.screen_name || (typeof metadata.screen_name === 'string' ? metadata.screen_name : null) || entry.page_key) || '';
    const name = normalizeText(entry.object_name || (typeof metadata.object_name === 'string' ? metadata.object_name : null) || entry.locator_intent) || '';
    const field = name.startsWith(`${screen}.`) ? name.slice(screen.length + 1) : name;
    return screen && field && normalizeRepositoryKey(`${screen}.${field}`) === targetKey;
  });
  let match = select(canonical, 'canonical');
  if (!match) {
    const aliases = entries.filter(entry => {
      const metadata = normalizeRecord(entry.metadata);
      return [...(Array.isArray(entry.reference_aliases) ? entry.reference_aliases : []), ...(Array.isArray(metadata.reference_aliases) ? metadata.reference_aliases : [])]
        .some(alias => typeof alias === 'string' && normalizeRepositoryKey(alias) === targetKey);
    });
    match = select(aliases, 'historical');
  }
  match ||= select(entries.filter(entry => {
    const metadata = normalizeRecord(entry.metadata);
    if (metadata.repository_page_scope === "popup") return [entry.object_name, metadata.object_name, entry.locator_intent].some(value => typeof value === "string" && normalizeRepositoryKey(value) === targetKey);
    return repositoryMatchKeysForEntry(entry).includes(targetKey);
  }), 'unqualified');

  if (!match) {
    return { candidates: [target] };
  }

  const metadata = normalizeRecord(match.metadata);
  if (metadata.repository_page_scope === "popup") {
    let matches = false;
    if (context?.ownedPopup && match.page_url) {
      try {
        const current = new URL(context.url);
        const saved = new URL(match.page_url);
        const digest = metadata.observed_route_sha256;
        matches = ["http:", "https:"].includes(current.protocol) && current.origin === saved.origin && current.pathname === saved.pathname
          && (!digest || typeof digest === "string" && createHash("sha256").update(current.href).digest("hex") === digest);
      } catch { /* The stored or selected URL is unavailable. */ }
    }
    if (!matches) throw new Error("This Object Repository field belongs to a captured popup. Select the matching popup before using this field.");
  }

  const candidates = uniqueTextValues([...repositoryLocatorCandidatesForEntry(match), target]);
  const recordedFallbacks = [...(match.fallback_locators || []), ...(Array.isArray(metadata.fallback_locators) ? metadata.fallback_locators : [])]
    .filter(candidate => normalizeRecord(candidate).recorded === true).map(locatorValueFromUnknown);
  const verifiedCandidates = recordedFallbacks.length && candidates[0] !== target
    ? uniqueTextValues([match.locator, ...recordedFallbacks]) : undefined;
  return { candidates, verifiedCandidates, popup: metadata.repository_page_scope === "popup" };
};

const unescapeLocatorLiteral = (value: string) => value.replace(/\\(["'`\\])/g, "$1");
const extractPlaywrightQuotedArgument = (source: string) => {
  const match = source.match(/\(\s*(["'`])((?:\\.|(?!\1)[\s\S])*?)\1/);
  return match ? unescapeLocatorLiteral(match[2]) : null;
};
const extractPlaywrightOptionName = (source: string) => {
  const match = source.match(/\bname\s*:\s*(["'`])((?:\\.|(?!\1)[\s\S])*?)\1/i);
  return match ? unescapeLocatorLiteral(match[2]) : null;
};

const buildPlaywrightLocatorCandidates = (page: Page, raw: string, text: string) => {
  const attribute = /^(id|name)=(.*)$/s.exec(raw);
  if (attribute) return [page.locator(`[${attribute[1]}=${JSON.stringify(attribute[2])}]`)];
  // Keep authored selector structure and Playwright strictness. A plain
  // instruction can also be a multi-word accessible name.
  if (/^(?:(?:page\.)?(?:getBy\w+|locator)\s*\(|[.#\[]|\/\/|[\w-]+=)|[\[>+~]|[\w-][.#:][\w-]/i.test(raw)) {
    return [resolveRepositoryLocator(page, raw)];
  }
  const semantic = [true, false].flatMap(exact => [
    page.getByLabel(text, { exact }),
    page.getByPlaceholder(text, { exact }),
    page.getByRole("button", { name: text, exact }),
    page.getByRole("link", { name: text, exact }),
    page.getByText(text, { exact })
  ]);
  if (/^[-a-z][\w-]*(?: +[-a-z][\w-]*)*$/i.test(raw)) semantic.push(page.locator(raw));
  return semantic;
};

const normalizeUploadFiles = (files: string | string[]) => {
  if (Array.isArray(files)) {
    return files.map((file) => String(file || "").trim()).filter(Boolean);
  }

  const raw = String(files || "").trim();
  if (!raw) {
    return [];
  }

  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.map((file) => String(file || "").trim()).filter(Boolean);
    }
  } catch {
    // Plain file paths are the common case.
  }

  return raw.includes("\n")
    ? raw.split(/\r?\n/).map((file) => file.trim()).filter(Boolean)
    : [raw];
};

const safeUploadFileName = (url: string, contentType?: string | null) => {
  try {
    const parsed = new URL(url);
    const fileName = path.basename(parsed.pathname).replace(/[^A-Za-z0-9._-]+/g, "-");
    if (fileName && fileName !== "." && fileName !== "/") {
      return fileName;
    }
  } catch {
    // Fall through to content-type based naming.
  }

  if (/pdf/i.test(contentType || "")) return "remote-upload.pdf";
  if (/png/i.test(contentType || "")) return "remote-upload.png";
  if (/jpe?g/i.test(contentType || "")) return "remote-upload.jpg";
  if (/json/i.test(contentType || "")) return "remote-upload.json";
  return "remote-upload.bin";
};

const downloadRemoteUploadFile = async (url: string) => {
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`Unable to download remote upload file: ${response.status} ${response.statusText}`);
  }

  const tempDir = await mkdtemp(path.join(os.tmpdir(), "hellotest-upload-"));
  const filePath = path.join(tempDir, safeUploadFileName(url, response.headers.get("content-type")));
  await writeFile(filePath, Buffer.from(await response.arrayBuffer()));

  return {
    filePath,
    cleanup: () => rm(tempDir, { recursive: true, force: true })
  };
};

const createPlaywrightLocatorFacade = (resolver: (target: string, resolutionState?: LocatorResolutionState) => Promise<Locator>, target: string, defaultWaitTimeout = 10_000): PageLocatorFacade => {
  const prepare = async (options?: WebElementOptions | null, fallbackTimeout = 10_000) => {
    const normalized = normalizeElementOptions(options, fallbackTimeout);
    const locator = await resolver(target, normalized.waitFor === "visible" ? "visible" : "attached");

    if (normalized.waitFor !== "hidden" && normalized.waitFor !== "detached") {
      await locator.waitFor({ state: normalized.waitFor, timeout: normalized.timeoutMs });
    }

    if (normalized.scroll && normalized.scroll !== "none") {
      await locator.scrollIntoViewIfNeeded({ timeout: normalized.timeoutMs }).catch(() => undefined);
    }

    return { locator, options: normalized };
  };

  return {
  click: async (options?: WebElementOptions) => {
    const prepared = await prepare(options);
    await prepared.locator.click({
      button: prepared.options.button,
      force: prepared.options.force,
      trial: prepared.options.trial,
      timeout: prepared.options.timeoutMs
    });
  },
  fill: async (value: string, options?: WebFillOptions) => {
    const prepared = await prepare(options);
    const targetLocator = prepared.locator.locator("input, textarea, select, [contenteditable=true], [role=textbox]").first();
    const targetCount = await targetLocator.count().catch(() => 0);
    const locator = targetCount > 0 ? targetLocator : prepared.locator;
    const fillOptions = {
      clear: options?.clear !== false,
      type: options?.type || "fill",
      delayMs: Math.max(0, Number(options?.delayMs || 0))
    };

    if (fillOptions.type === "char-by-char") {
      if (fillOptions.clear) {
        await locator.fill("", { timeout: prepared.options.timeoutMs });
      }
      await locator.pressSequentially(value, { delay: fillOptions.delayMs, timeout: prepared.options.timeoutMs });
      return;
    }

    await locator.fill(value, { timeout: prepared.options.timeoutMs });
  },
  press: async (key: string, options?: WebElementOptions) => {
    const prepared = await prepare(options);
    await prepared.locator.press(key, { timeout: prepared.options.timeoutMs });
  },
  hover: async (options?: WebElementOptions) => {
    const prepared = await prepare(options);
    await prepared.locator.hover({
      force: prepared.options.force,
      trial: prepared.options.trial,
      timeout: prepared.options.timeoutMs
    });
  },
  dblclick: async (options?: WebElementOptions) => {
    const prepared = await prepare(options);
    await prepared.locator.dblclick({
      force: prepared.options.force,
      trial: prepared.options.trial,
      timeout: prepared.options.timeoutMs
    });
  },
  selectOption: async (value: string | string[], options?: WebElementOptions) => {
    const prepared = await prepare(options);
    await prepared.locator.selectOption(value, { timeout: prepared.options.timeoutMs });
  },
  setInputFiles: async (files: string | string[], options?: WebElementOptions) => {
    const prepared = await prepare({ ...(options || {}), waitFor: options?.waitFor || "attached", scroll: options?.scroll ?? "none" });
    const fileInput = prepared.locator.locator("input[type=file]").first();
    const fileInputCount = await fileInput.count().catch(() => 0);
    const targetLocator = fileInputCount > 0 ? fileInput : prepared.locator;
    await targetLocator.setInputFiles(normalizeUploadFiles(files), { timeout: prepared.options.timeoutMs });
  },
  check: async (options?: WebElementOptions) => {
    const prepared = await prepare(options);
    await prepared.locator.check({
      force: prepared.options.force,
      trial: prepared.options.trial,
      timeout: prepared.options.timeoutMs
    });
  },
  uncheck: async (options?: WebElementOptions) => {
    const prepared = await prepare(options);
    await prepared.locator.uncheck({
      force: prepared.options.force,
      trial: prepared.options.trial,
      timeout: prepared.options.timeoutMs
    });
  },
  textContent: async () => {
    const locator = await resolver(target);
    return (await locator.textContent()) || "";
  },
  innerText: async () => {
    const locator = await resolver(target);
    return (await locator.innerText()) || "";
  },
  inputValue: async () => {
    const locator = await resolver(target);
    return await locator.inputValue();
  },
  isVisible: async () => {
    const locator = await resolver(target);
    return locator.isVisible();
  },
  getAttribute: async (name: string) => {
    const locator = await resolver(target);
    return locator.getAttribute(name);
  },
  waitFor: async (options) => {
    const locator = await resolver(target);
    await locator.waitFor({
      state: options?.state || "visible",
      timeout: clampTimeout(options?.timeout, defaultWaitTimeout)
    });
  },
  first: () => createPlaywrightLocatorFacade(async (value) => (await resolver(value)).first(), target, defaultWaitTimeout),
  nth: (index: number) => createPlaywrightLocatorFacade(async (value) => (await resolver(value)).nth(index), target, defaultWaitTimeout),
  count: async () => {
    const locator = await resolver(target);
    return locator.count();
  }
  };
};

class PlaywrightWebSession implements WebSession {
  readonly provider: EngineWebEngineProvider = "playwright";
  private browser: Browser | null = null;
  private originProxy?: Awaited<ReturnType<typeof createInspectionProxy>>;
  private tracing = false;
  private browserContext: BrowserContext | null = null;
  private browserPage: Page | null = null;
  private observedPages = new WeakSet<Page>();
  private readonly selectedOwnedPopups = new WeakSet<Page>();
  private ownsBrowser = true;
  private ownsContext = true;
  private consoleEntries: WebConsoleEntry[] = [];
  private networkEntries: WebNetworkEntry[] = [];
  private readinessWaits: HelloTestWebReadinessWait[] = [];
  private readonly readiness = new Map<Page, ReturnType<typeof createPlaywrightReadiness>>();
  private readinessDeadline = Number.POSITIVE_INFINITY;
  private readinessReportedIndex = 0;
  private liveSessionId: string | null = null;
  private readonly videos = new Set<Video>();
  private screenshots: EngineArtifactRef[] = [];
  private readonly pageListener = (page: Page) => this.registerPageTelemetry(page);
  private readonly baseTimeouts: ReturnType<typeof resolveTimeoutPolicy>;
  private timeouts: ReturnType<typeof resolveTimeoutPolicy>;
  private readonly repositoryBindingsByPage = new WeakMap<Page, ReturnType<typeof createPlaywrightCodeBindings>>();

  constructor(private readonly envelope: EngineRunEnvelope, private readonly lookupRepositoryLocators: RepositoryLocatorResolver) {
    this.baseTimeouts = resolveTimeoutPolicy(envelope);
    this.timeouts = this.baseTimeouts;
  }

  private repositoryLocatorResolution(target: string, page = this.pageOrThrow) {
    return this.lookupRepositoryLocators(target, { url: page.url(), ownedPopup: page === this.browserPage && this.selectedOwnedPopups.has(page) });
  }

  repositoryLocators(target: string, page = this.pageOrThrow) {
    return this.repositoryLocatorResolution(target, page).candidates;
  }

  repositoryNativeLocator(target: string, page: Page): string | PlaywrightLocatorBinding {
    const resolution = this.repositoryLocatorResolution(target, page);
    const selector = resolution.candidates[0] || target;
    if (!resolution.popup) return selector;
    return {
      selector,
      verify: () => {
        const current = this.repositoryLocatorResolution(target, page);
        if (!current.popup || current.candidates[0] !== selector) {
          throw new Error("The Object Repository reference changed. Resolve the locator again before using it.");
        }
      }
    };
  }

  private get pageOrThrow() {
    if (!this.browserPage) {
      throw new Error("Playwright page has not been initialized");
    }

    return this.browserPage;
  }

  private get contextOrThrow() {
    if (!this.browserContext) {
      throw new Error("Playwright browser context has not been initialized");
    }

    return this.browserContext;
  }

  setStepTimeout(timeoutMs?: number) {
    if (!Number.isFinite(timeoutMs) || !timeoutMs || timeoutMs < 250) return () => undefined;
    const previous = this.timeouts;
    const timeout = Math.min(120_000, Math.trunc(timeoutMs));
    this.timeouts = { ...this.baseTimeouts, action: timeout, assertion: timeout, navigation: timeout };
    this.browserContext?.setDefaultTimeout(timeout);
    this.browserContext?.setDefaultNavigationTimeout(timeout);
    if (!this.pageOrThrow.isClosed()) {
      this.pageOrThrow.setDefaultTimeout(timeout);
      this.pageOrThrow.setDefaultNavigationTimeout(timeout);
    }
    return () => {
      this.timeouts = previous;
      this.browserContext?.setDefaultTimeout(previous.action);
      this.browserContext?.setDefaultNavigationTimeout(previous.navigation);
      if (this.browserPage && !this.browserPage.isClosed()) {
        this.browserPage.setDefaultTimeout(previous.action);
        this.browserPage.setDefaultNavigationTimeout(previous.navigation);
      }
    };
  }

  async waitForDefaultReadiness(page = this.pageOrThrow) {
    await this.readiness.get(page)?.afterNavigation(Math.floor((this.readinessDeadline - Date.now()) / 2));
  }

  async waitForActionReadiness(timeoutMs = this.timeouts.action, page = this.pageOrThrow) {
    const remaining = this.readinessDeadline - Date.now();
    if (remaining <= 0) return;
    await this.readiness.get(page)?.beforeAction(Math.min(timeoutMs > 0 ? timeoutMs : this.timeouts.action, remaining));
  }

  async waitForFrameActionReadiness(frame: Frame, timeoutMs: number, page = this.pageOrThrow) {
    const remaining = this.readinessDeadline - Date.now();
    if (remaining > 0) await this.readiness.get(page)?.beforeFrameAction(frame, Math.min(remaining, timeoutMs));
  }

  recordReadinessWait = (wait: HelloTestWebReadinessWait) => {
    this.readinessWaits.push({ ...wait, ...currentAutomationTraceLocation() });
  };

  private usePage(page: Page) {
    this.browserPage = page;
    page.setDefaultTimeout(this.timeouts.action);
    page.setDefaultNavigationTimeout(this.timeouts.navigation);
    this.registerPageTelemetry(page);
  }

  private registerPageTelemetry(page: Page) {
    if (!this.readiness.has(page)) {
      const readiness = createPlaywrightReadiness(page, {
        domTimeoutMs: this.baseTimeouts.domcontentloadedWait,
        networkTimeoutMs: this.baseTimeouts.networkIdleWait,
        onWait: this.recordReadinessWait
      });
      const dispose = () => {
        page.off("close", dispose);
        readiness.dispose();
        this.readiness.delete(page);
      };
      this.readiness.set(page, { ...readiness, dispose });
      page.once("close", dispose);
    }
    if (this.observedPages.has(page)) {
      return;
    }

    this.observedPages.add(page);
    if (this.ownsContext) {
      const video = page.video();
      if (video) this.videos.add(video);
    }
    page.on("console", (message) => {
      if (this.envelope.artifact_policy?.capture_console === false || this.consoleEntries.length >= 500) return;
      const location = message.location();
      this.consoleEntries.push({
        type: message.type(),
        text: message.text(),
        timestamp: new Date().toISOString(),
        location: location.url ? `${location.url}:${location.lineNumber}:${location.columnNumber}` : null
      });
    });
    page.on("response", (response) => {
      if (this.envelope.artifact_policy?.capture_network === false || this.networkEntries.length >= 1000) return;
      const request = response.request();
      this.networkEntries.push({
        method: request.method(),
        url: response.url(),
        status: response.status(),
        resource_type: request.resourceType(),
        timestamp: new Date().toISOString()
      });
    });
    page.on("requestfailed", (request) => {
      if (this.envelope.artifact_policy?.capture_network === false || this.networkEntries.length >= 1000) return;
      this.networkEntries.push({
        method: request.method(),
        url: request.url(),
        status: null,
        resource_type: request.resourceType(),
        error: request.failure()?.errorText || "request failed",
        timestamp: new Date().toISOString()
      });
    });
  }

  private async closeOriginProxy() {
    const proxy = this.originProxy;
    this.originProxy = undefined;
    await proxy?.close().catch(() => undefined);
  }

  async start() {
    if (this.browserPage) {
      return;
    }
    this.readinessDeadline = Date.now() + Math.max(1_000, this.envelope.run_timeout_seconds * 1_000);

    const cdpEndpoint = normalizeText(this.envelope.session_policy?.web?.connect_over_cdp_endpoint || null);
    const shouldAttach = normalizeText(this.envelope.session_policy?.web?.mode || null) === "attach" && Boolean(cdpEndpoint);

    if (shouldAttach && cdpEndpoint) {
      this.browser = await chromium.connectOverCDP(cdpEndpoint);
      this.ownsBrowser = this.envelope.session_policy?.web?.close_on_finish === true;
      this.browserContext = this.browser.contexts()[0] || await this.browser.newContext({ ignoreHTTPSErrors: true });
      this.ownsContext = false;
      this.browserPage = this.browserContext.pages()[0] || await this.browserContext.newPage();
    } else {
      const browserType = PLAYWRIGHT_BROWSER_MAP[normalizeBrowser(this.envelope.browser)];
      this.ownsBrowser = true;
      this.ownsContext = true;
      if (hasConfiguredInspectionOriginRoute(this.envelope.environment?.base_url)) {
        this.originProxy = await createInspectionProxy();
      }
      try {
        this.browser = await browserType.launch({
          headless: shouldLaunchHeadless(this.envelope),
          ...(this.originProxy ? { proxy: { server: this.originProxy.server, bypass: "<-loopback>" } } : {}),
          ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } : {})
        });
        this.browserContext = await this.browser.newContext({
          ignoreHTTPSErrors: true,
          ...(shouldRecordVideo(this.envelope)
            ? {
                recordVideo: {
                  dir: path.join(ARTIFACT_ROOT, "playwright-videos", this.envelope.engine_run_id),
                  size: {
                    width: 960,
                    height: 540
                  }
                }
              }
            : {})
        });
        this.browserPage = await this.browserContext.newPage();
      } catch (error) {
        await this.browser?.close().catch(() => undefined);
        await this.closeOriginProxy();
        throw error;
      }
    }
    if (this.ownsContext) {
      this.browserContext.setDefaultTimeout(this.timeouts.action);
      this.browserContext.setDefaultNavigationTimeout(this.timeouts.navigation);
    }
    this.browserContext.pages().forEach(page => this.registerPageTelemetry(page));
    this.browserContext.on("page", this.pageListener);
    if (this.ownsContext && ["on", "retain-on-failure"].includes(this.envelope.artifact_policy?.trace_mode)) {
      await this.browserContext?.tracing.start({ screenshots: true, snapshots: true });
      this.tracing = true;
    }
    this.liveSessionId = `${this.envelope.engine_run_id}:playwright`;
    registerLiveViewSession({
      id: this.liveSessionId,
      provider: this.provider,
      startedAt: new Date().toISOString(),
      url: async () => this.browserPage?.url() || "",
      screenshot: async () => {
        if (!this.browserPage || this.browserPage.isClosed()) {
          return null;
        }

        try {
          return await this.browserPage.screenshot({
            type: "jpeg",
            quality: 45,
            timeout: 1500,
            fullPage: false,
            scale: "css",
            caret: "initial"
          });
        } catch {
          return null;
        }
      }
    });
    if (this.browserPage) {
      this.usePage(this.browserPage);
    }
  }

  async startRetryTrace() {
    if (this.ownsContext && !this.tracing && this.envelope.artifact_policy?.trace_mode === "on-first-retry") {
      await this.browserContext?.tracing.start({ screenshots: true, snapshots: true });
      this.tracing = true;
    }
  }

  async stop(finalStatus?: EngineStepOutcomeStatus) {
    const shouldAttach = shouldAttachVideo(this.envelope, finalStatus);
    const artifacts: WebSessionArtifacts = { trace_path: null, video_path: null, artifact_refs: [...this.screenshots], capture_warnings: [] };
    if (!this.ownsContext && shouldAttach) artifacts.capture_warnings?.push('Browser video cannot be finalized from an attached browser session; use a new session to record it.');
    if (this.tracing) {
      const retain = this.envelope.artifact_policy?.trace_mode !== "retain-on-failure" || finalStatus === "failed" || finalStatus === "blocked";
      const tracePath = `artifacts/${this.envelope.engine_run_id}/trace.zip`;
      const fullPath = path.join(ARTIFACT_ROOT, tracePath);
      try {
        if (retain) await mkdir(path.dirname(fullPath), { recursive: true });
        await this.browserContext?.tracing.stop(retain ? { path: fullPath } : {});
        if (retain) {
          const metadata = await stat(fullPath);
          artifacts.trace_path = tracePath;
          artifacts.artifact_refs?.push({ kind: "trace", label: "Playwright execution trace", path: tracePath, file_name: "trace.zip", content_type: "application/zip", size_bytes: metadata.size });
        }
      } catch { /* Evidence collection must not replace the actual case result. */ }
      this.tracing = false;
    }

    unregisterLiveViewSession(this.liveSessionId);
    this.browserContext?.off("page", this.pageListener);
    for (const readiness of this.readiness.values()) readiness.dispose();
    this.readiness.clear();

    if (this.ownsContext) {
      await this.browserContext?.close().catch(() => undefined);
    }
    await this.closeOriginProxy();

    let videoIndex = 0;
    for (const video of this.videos) {
      videoIndex++;
      const artifactPath = `artifacts/${this.envelope.engine_run_id}/${videoIndex === 1 ? 'video' : `video-page-${videoIndex}`}.webm`;
      const artifactFullPath = path.join(ARTIFACT_ROOT, artifactPath);
      if (shouldAttach) {
      try {
        await mkdir(path.dirname(artifactFullPath), { recursive: true });
        await video.saveAs(artifactFullPath);
        const packaged = await compressBrowserVideo(artifactFullPath, normalizePositiveInteger(this.envelope.artifact_policy?.max_video_attachment_mb,25,1,250)*1024*1024);
        const packagedPath = path.relative(ARTIFACT_ROOT, packaged).split(path.sep).join('/');
        const videoStats = await stat(packaged);
        artifacts.video_path ||= packagedPath;
        artifacts.artifact_refs = [
          ...(artifacts.artifact_refs || []),
          {
            kind: "video",
            label: packaged === artifactFullPath ? `Browser run video${videoIndex > 1 ? ` (page ${videoIndex})` : ''}` : `Compressed browser run video (page ${videoIndex})`,
            path: packagedPath,
            file_name: path.basename(packaged),
            content_type: "video/webm",
            size_bytes: videoStats.size,
            original_size_bytes: (await stat(artifactFullPath)).size,
            transcoded: packaged !== artifactFullPath
          }
        ];
      } catch {
        artifacts.capture_warnings?.push(`Browser video for page ${videoIndex} could not be finalized.`);
      }
      }
      await video.delete().catch(() => undefined);
    }
    this.videos.clear();
    this.screenshots = [];
    artifacts.artifact_refs = await deliverEngineArtifacts(this.envelope, artifacts.artifact_refs || [], finalStatus);
    for (const ref of artifacts.artifact_refs) if (ref.attachment_error) artifacts.capture_warnings?.push(`${ref.label}: ${ref.attachment_error}`);
    if (this.ownsBrowser) {
      await this.browser?.close();
    }
    this.browserContext = null;
    this.browser = null;
    this.browserPage = null;
    this.liveSessionId = null;

    return artifacts;
  }

  private repositoryBindings() {
    const page = this.pageOrThrow;
    let bindings = this.repositoryBindingsByPage.get(page);
    if (!bindings) {
      bindings = createPlaywrightCodeBindings(page, { resolveLocator: value => value, resolveUrl: value => value, interpolate: value => value,
        actionTimeout: this.baseTimeouts.action, assertionTimeout: this.baseTimeouts.assertion,
        onReadinessWait: this.recordReadinessWait,
        beforeFrameAction: (frame, timeoutMs) => this.waitForFrameActionReadiness(frame, timeoutMs, page) });
      this.repositoryBindingsByPage.set(page, bindings);
    }
    return bindings;
  }

  private locatorExpect(locator: Locator) {
    const bindings = this.repositoryBindingsByPage.get(this.pageOrThrow);
    return bindings?.owns(locator) ? bindings.expect(locator) : playwrightExpect(locator);
  }

  private async resolveLocator(target: string, timeoutMs?: number) {
    const page = this.pageOrThrow;
    const { candidates: candidateTargets, verifiedCandidates } = this.repositoryLocatorResolution(target, page);
    const repositoryReference = candidateTargets[0] !== target;
    const candidates = repositoryReference && candidateTargets.at(-1) === target ? candidateTargets.slice(0, -1) : candidateTargets;
    const framed = splitRepositoryFrameLocator(candidates[0] || target);
    if (framed) {
      const bindings = this.repositoryBindings();
      const sameScope = (verifiedCandidates || candidates).filter(candidate => JSON.stringify(splitRepositoryFrameLocator(candidate)?.path) === JSON.stringify(framed.path));
      const locators = sameScope.map(candidate => bindings.resolveScopedRepository(candidate));
      return timeoutMs !== undefined && locators.length > 1
        ? resolveRecordedTarget(locators, timeoutMs, bindings.countRecordedLocator) : locators[0];
    }
    if (timeoutMs !== undefined && verifiedCandidates && verifiedCandidates.length > 1) {
      const locators = verifiedCandidates.filter(candidate => !splitRepositoryFrameLocator(candidate))
        .map(candidate => resolveRepositoryLocator(page, candidate));
      return resolveRecordedTarget(locators, timeoutMs, locator => locator.count());
    }
    const locators = candidates.flatMap(candidate => {
      if (splitRepositoryFrameLocator(candidate)) return [];
      if (timeoutMs === undefined || repositoryReference) return [resolveRepositoryLocator(page, candidate)];
      const { raw, text } = candidateTokens(candidate);
      return buildPlaywrightLocatorCandidates(page, raw, text);
    });
    if (locators.length <= 1) return locators[0] || page.locator(target);

    // Wait for candidate attachment once under the caller's allowance. The
    // eventual action still uses the full locator and enforces strictness.
    if (timeoutMs !== undefined) {
      const any = locators.reduce((combined, locator) => combined.or(locator));
      await any.first().waitFor({ state: "attached", timeout: timeoutMs });
    }
    const counts = await Promise.all(locators.map(locator => locator.count()));
    return locators[counts.findIndex(count => count > 0)] || locators[0];
  }

  private async prepareLocator(target: string, options?: WebElementOptions | null, fallbackTimeout = this.timeouts.action) {
    const normalized = normalizeElementOptions(options, fallbackTimeout);
    const deadline = performance.now() + normalized.timeoutMs;
    const timeoutMessage = `Locator preparation: Timeout ${normalized.timeoutMs}ms exceeded.`;
    const remaining = () => {
      const ms = Math.ceil(deadline - performance.now());
      if (ms <= 0) throw new errors.TimeoutError(timeoutMessage);
      return ms;
    };
    try {
      await this.waitForActionReadiness(normalized.timeoutMs);
      const locator = await this.resolveLocator(target, remaining());
      const state = options?.waitFor;
      if (state === "attached" || state === "visible") {
        const timeout = remaining();
        await observeReadiness(state === "attached" ? "element_attached" : "element_visible", timeout,
          () => locator.waitFor({ state, timeout }), this.recordReadinessWait);
      } else if (state) await locator.waitFor({ state, timeout: remaining() });
      if (options?.scroll && options.scroll !== "none") await locator.scrollIntoViewIfNeeded({ timeout: remaining() });
      return { locator, options: normalized, remaining };
    } catch (error) {
      if (!(error instanceof errors.TimeoutError) || error.message === timeoutMessage) throw error;
      throw new errors.TimeoutError(`${timeoutMessage}\n${error.message}`);
    }
  }

  async goto(target: string, options?: WebGotoOptions) {
    await this.pageOrThrow.goto(target, {
      waitUntil: options?.waitUntil || "commit",
      timeout: clampTimeout(options?.timeoutMs, Math.min(Math.max(1_000, this.envelope.run_timeout_seconds * 1000), this.timeouts.navigation))
    });
    if (!options?.waitUntil) await this.waitForDefaultReadiness();
  }

  async reload(options?: WebGotoOptions) {
    await this.pageOrThrow.reload({
      waitUntil: options?.waitUntil ? normalizeLoadState(options.waitUntil) : "commit",
      timeout: clampTimeout(options?.timeoutMs, this.timeouts.navigation)
    });
    if (!options?.waitUntil) await this.waitForDefaultReadiness();
  }

  async goBack(options?: WebGotoOptions) {
    await this.pageOrThrow.goBack({
      waitUntil: options?.waitUntil ? normalizeLoadState(options.waitUntil) : "commit",
      timeout: clampTimeout(options?.timeoutMs, this.timeouts.navigation)
    });
    if (!options?.waitUntil) await this.waitForDefaultReadiness();
  }

  async goForward(options?: WebGotoOptions) {
    await this.pageOrThrow.goForward({
      waitUntil: options?.waitUntil ? normalizeLoadState(options.waitUntil) : "commit",
      timeout: clampTimeout(options?.timeoutMs, this.timeouts.navigation)
    });
    if (!options?.waitUntil) await this.waitForDefaultReadiness();
  }

  async waitForLoadState(state?: WebLoadState, options?: { timeoutMs?: number }) {
    const loadState = normalizeLoadState(state);
    if (loadState === "commit") {
      await this.pageOrThrow.waitForLoadState("domcontentloaded", { timeout: clampTimeout(options?.timeoutMs, this.timeouts.assertion) });
      return;
    }

    await this.pageOrThrow.waitForLoadState(loadState, { timeout: clampTimeout(options?.timeoutMs, this.timeouts.assertion) });
  }

  private async matchingTabIdentity(expected: string, opener?: Page) {
    const pages = this.contextOrThrow.pages().filter(page => !page.isClosed() && canonicalAutomationTabUrl(page.url()) === expected);
    if (!opener) return pages;
    const owners = await Promise.all(pages.map(page => page.opener().catch(() => null)));
    return pages.filter((page, index) => owners[index] === opener && !page.isClosed() && canonicalAutomationTabUrl(page.url()) === expected);
  }

  private async resolvePageTarget(target?: WebTabTarget | null) {
    if (target && typeof target === "object" && target.identity !== undefined) {
      const expected = automationTabIdentityUrl(target.identity);
      if (target.opener !== undefined && target.opener !== "current") throw new Error("Unsupported browser tab opener. No tab selection was performed.");
      const opener = target.opener === "current" ? this.pageOrThrow : undefined;
      const openerUrl = opener && canonicalAutomationTabUrl(opener.url());
      if (opener && (!openerUrl || new URL(openerUrl).origin !== new URL(expected).origin)) {
        throw new Error("The recorded popup URL does not share the opener's origin. No tab selection was performed.");
      }
      if (target.url && canonicalAutomationTabUrl(target.url) !== expected) throw new Error("Conflicting browser tab URLs. No tab selection was performed.");
      // Popup creation, commit and tab order can differ on replay. Wait for the
      // native owned Page identity and any reviewed title; an index is only a receipt.
      let reviewedPage: Page | undefined;
      try { await playwrightExpect.poll(async () => {
        const matches = await this.matchingTabIdentity(expected, opener);
        if (matches.length > 1) return "ambiguous";
        const candidate = matches[0];
        if (!candidate || target.title && !(await candidate.title().catch(() => "")).includes(target.title)) return "pending";
        reviewedPage = candidate;
        return "ready";
      }, { timeout: this.timeouts.navigation }).not.toBe("pending"); }
      catch { throw new Error("No browser tab reached its reviewed semantic identity. No tab selection was performed."); }
      const matches = await this.matchingTabIdentity(expected, opener);
      if (!reviewedPage || matches.length !== 1 || matches[0] !== reviewedPage || opener && opener !== this.browserPage) {
        throw new Error("No unique browser tab matches its reviewed semantic identity. No tab selection was performed.");
      }
      return reviewedPage;
    }
    if (target && typeof target === "object" && target.opener !== undefined) throw new Error("Browser tab opener requires a reviewed tab identity.");
    const matchesUrl = (actual: string, expected: string) => {
      if (!/^https?:\/\//i.test(expected)) return actual.includes(expected);
      try {
        const value = new URL(actual), reviewed = new URL(expected);
        return value.origin === reviewed.origin && value.pathname === reviewed.pathname
          && (!reviewed.search || value.search === reviewed.search) && (!reviewed.hash || value.hash === reviewed.hash);
      } catch { return false; }
    };
    let pages = this.contextOrThrow.pages().filter((page) => !page.isClosed());
    if (target && typeof target === "object" && Number.isSafeInteger(target.index)
      && target.index === pages.length && target.url) {
      await this.contextOrThrow.waitForEvent("page", { timeout: this.timeouts.navigation });
      pages = this.contextOrThrow.pages().filter((page) => !page.isClosed());
    }

    if (!pages.length) {
      throw new Error("No browser tabs are available");
    }
    const unique = (matches: Page[]) => {
      if (matches.length > 1) throw new Error("More than one browser tab matches. Use its reviewed URL and title, or an explicit tab index.");
      return matches[0];
    };

    if (target === undefined || target === null) {
      return this.pageOrThrow;
    }

    if (typeof target === "number") {
      const page = pages[target];
      if (!page) {
        throw new Error(`No browser tab exists at index ${target}`);
      }
      return page;
    }

    if (typeof target === "object") {
      if (target.current) {
        return this.pageOrThrow;
      }
      if (target.latest) {
        return pages[pages.length - 1];
      }
      if (typeof target.index === "number") {
        const page = pages[target.index];
        if (!page) {
          throw new Error(`No browser tab exists at index ${target.index}`);
        }
        if (target.url && page.url() === "about:blank") {
          await page.waitForURL(url => matchesUrl(url.href, target.url!), { waitUntil: "commit", timeout: this.timeouts.navigation });
        }
        if (target.url && !matchesUrl(page.url(), target.url) || target.title && !(await page.title()).includes(target.title)) {
          throw new Error(`Browser tab ${target.index} does not match its reviewed URL or title. No tab selection was performed.`);
        }
        return page;
      }
      if (target.url || target.title) {
        const matches: Page[] = [];
        for (const page of pages) {
          if ((!target.url || matchesUrl(page.url(), target.url)) && (!target.title || (await page.title().catch(() => "")).includes(target.title))) matches.push(page);
        }
        const page = unique(matches);
        if (page) return page;
        throw new Error("No browser tab matches the supplied URL and title.");
      }
    }

    const raw = stripWrappingQuotes(String(target)).trim();
    const normalized = raw.toLowerCase();

    if (!raw || normalized === "current" || normalized === "active") {
      return this.pageOrThrow;
    }
    if (normalized === "latest" || normalized === "last") {
      return pages[pages.length - 1];
    }
    if (normalized === "first") {
      return pages[0];
    }
    if (/^\d+$/.test(raw)) {
      const page = pages[Number.parseInt(raw, 10)];
      if (page) {
        return page;
      }
    }

    const matches: Page[] = [];
    const isUrl = /^https?:\/\//i.test(raw);
    for (const page of pages) if (matchesUrl(page.url(), raw) || !isUrl && (await page.title().catch(() => "")).includes(raw)) matches.push(page);
    const page = unique(matches);
    if (page) return page;

    throw new Error(`Unable to find browser tab "${raw}"`);
  }

  async openTab(target?: string | null, options?: WebGotoOptions) {
    const page = await this.contextOrThrow.newPage();
    this.usePage(page);
    await page.bringToFront().catch(() => undefined);

    const normalizedTarget = normalizeText(target || null);
    if (normalizedTarget) {
      await this.goto(normalizedTarget, options);
    }
  }

  async closeTab(target?: WebTabTarget | null) {
    const context = this.contextOrThrow;
    const page = await this.resolvePageTarget(target);
    const opener = page === this.browserPage ? await page.opener().catch(() => null) : null;
    if (!page.isClosed()) await Promise.all([
      page.waitForEvent("close", { timeout: this.timeouts.navigation }),
      page.close({ runBeforeUnload: true })
    ]);

    if (page === this.browserPage) {
      const remainingPages = context.pages().filter((candidate) => !candidate.isClosed());
      const nextPage = opener && remainingPages.includes(opener) ? opener : remainingPages.at(-1) || await context.newPage();
      this.usePage(nextPage);
      await nextPage.bringToFront().catch(() => undefined);
      await this.waitForDefaultReadiness(nextPage);
    }
  }

  async switchTab(target?: WebTabTarget | null) {
    const previous = this.browserPage;
    const page = await this.resolvePageTarget(target ?? "latest");
    const opener = await page.opener().catch(() => null);
    this.registerPageTelemetry(page);
    await this.waitForDefaultReadiness(page);
    if (page.isClosed()) throw new Error("The browser tab closed before it could be selected.");
    if (target && typeof target === "object" && target.identity) {
      const matches = await this.matchingTabIdentity(automationTabIdentityUrl(target.identity), target.opener === "current" ? previous ?? undefined : undefined);
      if (matches.length !== 1 || matches[0] !== page || previous !== this.browserPage
        || target.title && !(await page.title().catch(() => "")).includes(target.title)) {
        throw new Error("The browser tab changed its reviewed identity before it could be selected.");
      }
    }
    await page.bringToFront().catch(() => undefined);
    if (page.isClosed()) throw new Error("The browser tab closed before it could be selected.");
    this.usePage(page);
    if (opener && this.contextOrThrow.pages().includes(opener)) this.selectedOwnedPopups.add(page);
  }

  async waitForCurrentTabClosed() {
    const page = this.pageOrThrow;
    if (!this.selectedOwnedPopups.has(page)) throw new Error("Waiting for a recorded close requires the current owned popup.");
    if (page.isClosed()) return;
    const timeout = Math.max(1, Math.min(this.timeouts.navigation, this.readinessDeadline - Date.now()));
    try { await page.waitForEvent("close", { timeout }); }
    catch (error) { if (!page.isClosed()) throw error; }
  }

  async tabs() {
    const activePage = this.browserPage;
    const pages = this.contextOrThrow.pages().filter((page) => !page.isClosed());
    const tabInfos: WebTabInfo[] = [];

    for (let index = 0; index < pages.length; index += 1) {
      const page = pages[index];
      tabInfos.push({
        index,
        title: await page.title().catch(() => ""),
        url: page.url(),
        active: page === activePage
      });
    }

    return tabInfos;
  }

  async click(target: string, options?: WebElementOptions) {
    const prepared = await this.prepareLocator(target, options);
    await this.clickLocator(prepared.locator, {
      button: prepared.options.button,
      force: prepared.options.force,
      trial: prepared.options.trial,
      timeout: prepared.remaining()
    }, options);
  }

  private clickLocator(locator: Locator, settings: Parameters<Locator["click"]>[0], authored?: WebElementOptions) {
    return runPlaywrightClick(this.pageOrThrow, () => locator.click(settings), {
      navigationTimeout: this.timeouts.navigation,
      actionOptions: { timeout: authored?.timeoutMs, trial: settings?.trial },
      afterNavigation: () => this.waitForDefaultReadiness(),
      onActionOutcome: nativeActionReadiness("click", settings, this.timeouts.action, this.recordReadinessWait),
      onNavigationWait: this.recordReadinessWait
    });
  }

  private runLocatorAction<T>(name: string, settings: { timeout: number; force?: boolean }, action: () => Promise<T>) {
    return completePlaywrightAction(action, nativeActionReadiness(name, settings, this.timeouts.action, this.recordReadinessWait));
  }

  async hover(target: string, options?: WebElementOptions) {
    const prepared = await this.prepareLocator(target, options);
    const settings = {
      force: prepared.options.force,
      trial: prepared.options.trial,
      timeout: prepared.remaining()
    };
    await this.runLocatorAction("hover", settings, () => prepared.locator.hover(settings));
  }

  async dblclick(target: string, options?: WebElementOptions) {
    const prepared = await this.prepareLocator(target, options);
    const settings = {
      force: prepared.options.force,
      trial: prepared.options.trial,
      timeout: prepared.remaining()
    };
    await this.runLocatorAction("dblclick", settings, () => prepared.locator.dblclick(settings));
  }

  async rightClick(target: string, options?: WebElementOptions) {
    const prepared = await this.prepareLocator(target, options);
    await this.clickLocator(prepared.locator, {
      button: "right",
      force: prepared.options.force,
      trial: prepared.options.trial,
      timeout: prepared.remaining()
    }, options);
  }

  async drag(source: string, destination: string, options?: WebElementOptions) {
    const [preparedSource, preparedDestination] = await Promise.all([
      this.prepareLocator(source, options), this.prepareLocator(destination, options)
    ]);
    const settings = {
      force: preparedSource.options.force,
      timeout: Math.min(preparedSource.remaining(), preparedDestination.remaining())
    };
    await this.runLocatorAction("dragTo", settings, () => preparedSource.locator.dragTo(preparedDestination.locator, settings));
  }

  async fill(target: string, value: string, options?: WebFillOptions) {
    const prepared = await this.prepareLocator(target, options);
    const locator = prepared.locator;
    const attachmentTimeout = prepared.remaining();
    await observeReadiness("element_attached", attachmentTimeout,
      () => locator.waitFor({ state: "attached", timeout: attachmentTimeout }), this.recordReadinessWait);
    const editableDescendant = locator.locator("input, textarea, select, [contenteditable=true], [role=textbox]");
    const targetLocator = await editableDescendant.count() ? editableDescendant : locator;

    if (options?.type === "char-by-char") {
      if (options.clear !== false) {
        const settings = { timeout: prepared.remaining() };
        await this.runLocatorAction("fill", settings, () => targetLocator.fill("", settings));
      } else {
        // pressSequentially itself only resolves the element. Preserve fill
        // semantics for the append mode even when no initial fill is needed.
        const visibilityTimeout = prepared.remaining();
        await observeReadiness("element_visible", visibilityTimeout,
          () => targetLocator.waitFor({ state: "visible", timeout: visibilityTimeout }), this.recordReadinessWait);
        const editTimeout = prepared.remaining();
        await observeReadiness("element_editable", editTimeout,
          () => this.locatorExpect(targetLocator).toBeEditable({ timeout: editTimeout }), this.recordReadinessWait);
      }
      await targetLocator.pressSequentially(value, { delay: Math.max(0, Number(options.delayMs || 0)), timeout: prepared.remaining() });
      return;
    }
    const settings = { timeout: prepared.remaining() };
    await this.runLocatorAction("fill", settings, () => targetLocator.fill(value, settings));
  }

  async select(target: string, value: string, options?: WebElementOptions) {
    const prepared = await this.prepareLocator(target, options);
    const optionValue = (() => {
      try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed.map((entry) => String(entry)) : value;
      } catch {
        return value;
      }
    })();
    const settings = { timeout: prepared.remaining() };
    await this.runLocatorAction("selectOption", settings, () => prepared.locator.selectOption(optionValue, settings));
  }

  async check(target: string, options?: WebElementOptions) {
    const prepared = await this.prepareLocator(target, options);
    await prepared.locator.check({ force: prepared.options.force, trial: prepared.options.trial, timeout: prepared.remaining() });
  }

  async uncheck(target: string, options?: WebElementOptions) {
    const prepared = await this.prepareLocator(target, options);
    await prepared.locator.uncheck({ force: prepared.options.force, trial: prepared.options.trial, timeout: prepared.remaining() });
  }

  async uploadFile(target: string, files: string | string[], options?: WebElementOptions) {
    const normalizedFiles = normalizeUploadFiles(files);

    if (!normalizedFiles.length) {
      throw new Error(`No file path was provided for ${target}`);
    }

    const prepared = await this.prepareLocator(target, { ...options, waitFor: options?.waitFor || "attached" });
    const fileInput = prepared.locator.locator("input[type=file]");
    const targetLocator = await fileInput.count() ? fileInput : prepared.locator;
    await targetLocator.setInputFiles(normalizedFiles, { timeout: prepared.remaining() });
  }

  async uploadRemoteFile(target: string, url: string, options?: WebElementOptions) {
    const downloaded = await downloadRemoteUploadFile(url);

    try {
      await this.uploadFile(target, downloaded.filePath, options);
    } finally {
      await downloaded.cleanup().catch(() => undefined);
    }
  }

  async press(target: string | null, key: string, options?: WebElementOptions) {
    if (!target) {
      await this.waitForActionReadiness(options?.timeoutMs);
      await this.pageOrThrow.keyboard.press(key);
      return;
    }

    const prepared = await this.prepareLocator(target, { ...options, waitFor: options?.waitFor || "visible" });
    await prepared.locator.press(key, { timeout: prepared.remaining() });
  }

  async scroll(deltaX = 0, deltaY = 600, options?: WebScrollOptions) {
    const delta = resolveScrollDelta(deltaX, deltaY, options);
    await this.waitForActionReadiness();
    await this.pageOrThrow.mouse.wheel(delta.x, delta.y);
  }

  async waitForTimeout(ms: number) {
    await this.pageOrThrow.waitForTimeout(Math.max(0, ms));
  }

  async waitForSelector(target: string, state: "attached" | "detached" | "visible" | "hidden" = "visible", timeoutMs?: number) {
    if (!['attached', 'detached', 'visible', 'hidden'].includes(state)) throw new Error('Wait state must be "attached", "detached", "visible" or "hidden".');
    const locator = await this.resolveLocator(target);
    await locator.waitFor({ state, timeout: clampTimeout(timeoutMs, this.timeouts.assertion) });
  }

  async waitForUrl(expected: string, options?: { timeoutMs?: number; match?: "contains" | "equals" }) {
    const resolved = stripWrappingQuotes(expected);
    await this.pageOrThrow.waitForURL((url) => options?.match === "equals" ? url.href === resolved : url.href.includes(resolved), {
      waitUntil: "commit",
      timeout: clampTimeout(options?.timeoutMs, this.timeouts.assertion)
    });
  }

  async expectVisible(target: string, options?: WebElementOptions) {
    const locator = await this.resolveLocator(target);
    await this.locatorExpect(locator).toBeVisible({ timeout: clampTimeout(options?.timeoutMs, this.timeouts.assertion) });
  }

  async expectHidden(target: string, options?: WebElementOptions) {
    const locator = await this.resolveLocator(target);
    await this.locatorExpect(locator).toBeHidden({ timeout: clampTimeout(options?.timeoutMs, this.timeouts.assertion) });
  }

  async expectEnabled(target: string, options?: WebElementOptions) {
    const locator = await this.resolveLocator(target);
    await this.locatorExpect(locator).toBeEnabled({ timeout: clampTimeout(options?.timeoutMs, this.timeouts.assertion) });
  }

  async expectText(target: string | null, expected: string, options?: WebElementOptions & { match?: "contains" | "equals" }) {
    const normalized = normalizeElementOptions(options, this.timeouts.assertion);
    if (!target) {
      await this.pageOrThrow.getByText(expected, { exact: options?.match === "equals" }).first().waitFor({ state: "visible", timeout: normalized.timeoutMs });
      return;
    }

    const locator = await this.resolveLocator(target);
    const assertion = this.locatorExpect(locator);
    if (options?.match === "equals") await assertion.toHaveText(expected, { timeout: normalized.timeoutMs });
    else await assertion.toContainText(expected, { timeout: normalized.timeoutMs });
  }

  async expectValue(target: string, expected: string, options?: WebElementOptions & { match?: "contains" | "equals" }) {
    const locator = await this.resolveLocator(target);
    const expectedValue = options?.match === "equals" ? expected : new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    try { await this.locatorExpect(locator).toHaveValue(expectedValue, { timeout: clampTimeout(options?.timeoutMs, this.timeouts.assertion) }); }
    catch { throw new Error(`Expected ${target} value to ${options?.match === "equals" ? "equal" : "contain"} the expected value before the assertion timeout.`); }
  }

  async text(target: string, options?: WebElementOptions & { trim?: boolean }) {
    const prepared = await this.prepareLocator(target, options, this.timeouts.assertion);
    const value = (await prepared.locator.textContent({ timeout: prepared.remaining() })) || "";
    return options?.trim === false ? value : value.trim();
  }

  async value(target: string, options?: WebElementOptions) {
    const prepared = await this.prepareLocator(target, options, this.timeouts.assertion);
    return await prepared.locator.inputValue({ timeout: prepared.remaining() });
  }

  async screenshot(label: string) {
    let buffer = await this.pageOrThrow.screenshot({
      fullPage: true,
      type: "jpeg",
      timeout: Math.min(5000, this.timeouts.action),
      quality: 58
    });
    if (buffer.length > 2 * 1024 * 1024) buffer = await this.pageOrThrow.screenshot({ fullPage: false, type: 'jpeg', quality: 45, timeout: Math.min(5000, this.timeouts.action) });
    const fileName = `${label.replace(/[^a-z0-9_-]/gi, '-')}.jpg`;
    const artifactPath = `artifacts/${this.envelope.engine_run_id}/${fileName}`;
    await mkdir(path.dirname(path.join(ARTIFACT_ROOT, artifactPath)), { recursive: true });
    await writeFile(path.join(ARTIFACT_ROOT, artifactPath), buffer);
    this.screenshots.push({ kind: 'screenshot', label: `Browser ${label}`, path: artifactPath, file_name: fileName, content_type: 'image/jpeg', size_bytes: buffer.length,
      capture_outcome: /-(?:passed|recovered)$/.test(label) ? 'passed' : 'failed' });

    return {
      dataUrl: `data:image/jpeg;base64,${buffer.toString("base64")}`,
      fileName,
      mimeType: "image/jpeg"
    };
  }

  markDiagnostics() {
    return {
      started_at: new Date().toISOString(),
      console_index: this.consoleEntries.length,
      network_index: this.networkEntries.length,
      readiness_wait_index: this.readinessReportedIndex
    };
  }

  getTimeoutPolicy() { return this.timeouts; }

  observeFailure(deadline: number, stopped: () => boolean) {
    return this.browserPage ? observeFailedWebPage(this.browserPage, this.envelope.environment?.base_url || "", deadline, stopped) : Promise.resolve(undefined);
  }

  async collectDiagnostics(marker: WebDiagnosticsMarker, captures: Record<string, string>, durationMs: number) {
    const readinessWaits = this.readinessWaits.slice(Math.max(marker.readiness_wait_index ?? 0, this.readinessWaits.length - 80));
    this.readinessReportedIndex = Math.max(this.readinessReportedIndex, this.readinessWaits.length);
    return {
      provider: this.provider,
      started_at: marker.started_at,
      ended_at: new Date().toISOString(),
      duration_ms: durationMs,
      url: this.browserPage ? this.browserPage.url() : "",
      console: this.consoleEntries.slice(marker.console_index).slice(-80),
      network: this.networkEntries.slice(marker.network_index).slice(-120),
      captures,
      readiness_waits: readinessWaits
    };
  }

  bindings() {
    const pageFacade: PageFacade = {
      goto: (url: string) => this.goto(url),
      reload: () => this.reload(),
      goBack: () => this.goBack(),
      goForward: () => this.goForward(),
      click: (target: string) => this.click(target),
      fill: (target: string, value: string) => this.fill(target, value),
      press: (target: string, key: string) => this.press(target, key),
      waitForTimeout: (ms: number) => this.waitForTimeout(ms),
      waitForURL: (expected: string) => this.waitForUrl(expected),
      waitForLoadState: async (state?: string) => this.waitForLoadState(normalizeLoadState(state), { timeoutMs: this.timeouts.assertion }),
      mouse: {
        wheel: (deltaX: number, deltaY: number) => this.scroll(deltaX, deltaY)
      },
      waitForSelector: async (target: string, options) => {
        const locator = createPlaywrightLocatorFacade((value) => this.resolveLocator(value), target, this.timeouts.assertion);
        await locator.waitFor(options);
        return locator;
      },
      url: async () => this.pageOrThrow.url(),
      textContent: (target: string) => this.text(target),
      locator: (target: string) => createPlaywrightLocatorFacade((value) => this.resolveLocator(value), target, this.timeouts.assertion),
      getByText: (target: string, options) => createPlaywrightLocatorFacade((value) => Promise.resolve(this.pageOrThrow.getByText(value, options)), target, this.timeouts.assertion),
      getByLabel: (target: string, options) => createPlaywrightLocatorFacade((value) => Promise.resolve(this.pageOrThrow.getByLabel(value, options)), target, this.timeouts.assertion),
      getByPlaceholder: (target: string, options) => createPlaywrightLocatorFacade((value) => Promise.resolve(this.pageOrThrow.getByPlaceholder(value, options)), target, this.timeouts.assertion),
      getByTestId: (target: string) => createPlaywrightLocatorFacade((value) => Promise.resolve(this.pageOrThrow.getByTestId(value)), target, this.timeouts.assertion),
      getByTitle: (target: string, options) => createPlaywrightLocatorFacade((value) => Promise.resolve(this.pageOrThrow.getByTitle(value, options)), target, this.timeouts.assertion),
      getByAltText: (target: string, options) => createPlaywrightLocatorFacade((value) => Promise.resolve(this.pageOrThrow.getByAltText(value, options)), target, this.timeouts.assertion),
      getByRole: (role: string, options?: { name?: string | RegExp; exact?: boolean }) => {
        const target = options?.name === undefined ? role : String(options.name);
        return createPlaywrightLocatorFacade(
          () => Promise.resolve(this.pageOrThrow.getByRole(role as never, options as never)),
          target,
          this.timeouts.assertion
        );
      },
      keyboard: {
        press: (key: string) => this.press(null, key)
      }
    };

    return {
      page: pageFacade,
      playwrightPage: this.pageOrThrow
    };
  }
}

const createSeleniumLocatorFacade = (
  resolveElement: (target: string) => Promise<WebElement>,
  resolveActionElement: (target: string, options?: WebElementOptions, requiresEnabled?: boolean) => Promise<WebElement>,
  target: string,
  waitForTarget: (target: string, options?: { state?: "attached" | "detached" | "visible" | "hidden"; timeoutMs?: number }) => Promise<void>
): PageLocatorFacade => {
  const prepare = (options?: WebElementOptions, requiresEnabled?: boolean) => resolveActionElement(target, options, requiresEnabled);
  return {
    click: async (options?: WebElementOptions) => { await (await prepare(options)).click(); },
    fill: async (value: string, options?: WebFillOptions) => { const element = await prepare(options); await element.clear(); await element.sendKeys(value); },
    press: async (key: string, options?: WebElementOptions) => { await (await prepare(options)).sendKeys(key); },
    hover: async (options?: WebElementOptions) => { await (await prepare(options, false)).getRect(); },
    dblclick: async (options?: WebElementOptions) => { const element = await prepare(options); await element.click(); await element.click(); },
    selectOption: async (value: string | string[], options?: WebElementOptions) => { await (await prepare(options)).sendKeys(Array.isArray(value) ? value[0] || "" : value); },
    setInputFiles: async (files: string | string[], options?: WebElementOptions) => {
      const element = await prepare({ ...options, waitFor: options?.waitFor || "attached" }, false);
      const descendants = await element.findElements(By.css("input[type='file']")).catch(() => []);
      await (descendants[0] || element).sendKeys(normalizeUploadFiles(files).join("\n"));
    },
    check: async (options?: WebElementOptions) => { const element = await prepare(options); if (!await element.isSelected().catch(() => false)) await element.click(); },
    uncheck: async (options?: WebElementOptions) => { const element = await prepare(options); if (await element.isSelected().catch(() => false)) await element.click(); },
    textContent: async () => (await resolveElement(target).then(element => element.getText())) || "",
    innerText: async () => (await resolveElement(target).then(element => element.getText())) || "",
    inputValue: async () => (await resolveElement(target).then(element => element.getAttribute("value"))) || "",
    isVisible: async () => (await resolveElement(target)).isDisplayed(),
    getAttribute: async (name: string) => (await resolveElement(target)).getAttribute(name),
    waitFor: async (options) => waitForTarget(target, { state: options?.state || "visible", timeoutMs: options?.timeout }),
    waitForActionability: async (timeoutMs, editable) => {
      const deadline = performance.now() + timeoutMs;
      const element = await prepare({ timeoutMs });
      if (editable) await element.getDriver().wait(async () => !await element.getAttribute("readonly"),
        Math.max(1, Math.ceil(deadline - performance.now())), "The recorded field did not become editable.", 100);
    },
    first: () => createSeleniumLocatorFacade(resolveElement, resolveActionElement, target, waitForTarget),
    nth: () => createSeleniumLocatorFacade(resolveElement, resolveActionElement, target, waitForTarget),
    count: async () => { try { await resolveElement(target); return 1; } catch { return 0; } }
  };
};

class SeleniumWebSession implements WebSession {
  readonly provider: EngineWebEngineProvider = "selenium";
  private driverInstance: WebDriver | null = null;
  private liveSessionId: string | null = null;
  private networkEntries: WebNetworkEntry[] = [];
  private readinessWaits: HelloTestWebReadinessWait[] = [];
  private readinessDeadline = 0;
  private readonly baseTimeouts: ReturnType<typeof resolveTimeoutPolicy>;
  private timeouts: ReturnType<typeof resolveTimeoutPolicy>;

  constructor(private readonly envelope: EngineRunEnvelope, private readonly lookupRepositoryLocators: RepositoryLocatorResolver) {
    this.baseTimeouts = resolveTimeoutPolicy(envelope);
    this.timeouts = this.baseTimeouts;
  }

  repositoryLocators(target: string) { return this.lookupRepositoryLocators(target).candidates; }

  async setStepTimeout(timeoutMs?: number) {
    if (!Number.isFinite(timeoutMs) || !timeoutMs || timeoutMs < 250) return () => undefined;
    const previous = this.timeouts;
    const timeout = Math.min(120_000, Math.trunc(timeoutMs));
    this.timeouts = { ...this.baseTimeouts, action: timeout, assertion: timeout, navigation: timeout };
    const set = (value: ReturnType<typeof resolveTimeoutPolicy>) => this.driverOrThrow.manage().setTimeouts({
      implicit: value.action,
      pageLoad: Math.min(Math.max(1_000, this.envelope.run_timeout_seconds * 1000), value.navigation),
      script: value.action
    });
    await set(this.timeouts);
    return async () => { this.timeouts = previous; await set(previous).catch(() => undefined); };
  }

  private get driverOrThrow() {
    if (!this.driverInstance) {
      throw new Error("Selenium driver has not been initialized");
    }

    return this.driverInstance;
  }

  async start() {
    if (this.driverInstance) {
      return;
    }

    this.readinessDeadline = Date.now() + Math.max(1_000, this.envelope.run_timeout_seconds * 1_000);
    const seleniumBrowser = SELENIUM_BROWSER_MAP[normalizeBrowser(this.envelope.browser)] || "chrome";
    this.driverInstance = await new Builder()
      .usingServer(DEFAULT_SELENIUM_GRID_URL)
      .withCapabilities({ pageLoadStrategy: "eager" })
      .forBrowser(seleniumBrowser)
      .build();
    await this.driverInstance.manage().setTimeouts({
      implicit: this.timeouts.action,
      pageLoad: Math.min(Math.max(1_000, this.envelope.run_timeout_seconds * 1000), this.timeouts.navigation),
      script: this.timeouts.action
    });
    this.liveSessionId = `${this.envelope.engine_run_id}:selenium`;
    registerLiveViewSession({
      id: this.liveSessionId,
      provider: this.provider,
      startedAt: new Date().toISOString(),
      url: async () => this.driverInstance?.getCurrentUrl() || "",
      screenshot: async () => {
        if (!this.driverInstance) return null;
        try { return Buffer.from(await this.driverInstance.takeScreenshot(), "base64"); }
        catch { return null; }
      }
    });
  }

  async stop(_finalStatus?: EngineStepOutcomeStatus) {
    unregisterLiveViewSession(this.liveSessionId);
    this.liveSessionId = null;
    try { await this.driverInstance?.quit(); }
    finally { this.driverInstance = null; }
    return {};
  }

  private byStrategies(target: string) {
    const tokens = candidateTokens(target);
    const raw = tokens.raw.trim();
    const getByMatch = raw.match(/^(?:page\.)?(getByRole|getByLabel|getByPlaceholder|getByText|getByTestId|locator)\s*\(/i);
    const roleMatch = raw.match(/^role=([A-Za-z0-9_-]+)(?:\[name=(["']?)(.+?)\2\])?$/i);

    if (getByMatch) {
      const method = getByMatch[1].toLowerCase();
      const firstArg = extractPlaywrightQuotedArgument(raw);
      const name = extractPlaywrightOptionName(raw);

      if (method === "locator" && firstArg) {
        return [By.css(firstArg)];
      }
      if (method === "getbytestid" && firstArg) {
        const escaped = escapeXPathLiteral(firstArg);
        return [By.xpath(`//*[@data-testid=${escaped} or @data-test=${escaped} or @data-qa=${escaped}]`)];
      }
      if (method === "getbylabel" && firstArg) {
        const escaped = escapeXPathLiteral(firstArg);
        return [By.xpath(`//*[@aria-label=${escaped} or @placeholder=${escaped} or @name=${escaped}] | //label[contains(normalize-space(.), ${escaped})]/following::*[self::input or self::textarea or self::select][1]`)];
      }
      if (method === "getbyplaceholder" && firstArg) {
        return [By.xpath(`//*[@placeholder=${escapeXPathLiteral(firstArg)}]`)];
      }
      if (method === "getbyrole" && firstArg) {
        const role = escapeXPathLiteral(firstArg);
        const roleName = name ? escapeXPathLiteral(name) : null;
        return [By.xpath(roleName
          ? `//*[@role=${role} and (@aria-label=${roleName} or contains(normalize-space(.), ${roleName}))] | //*[self::button or self::a or self::input or self::select or self::textarea][@aria-label=${roleName} or contains(normalize-space(.), ${roleName})]`
          : `//*[@role=${role}]`)];
      }
      if (method === "getbytext" && firstArg) {
        return [By.xpath(`//*[contains(normalize-space(.), ${escapeXPathLiteral(firstArg)})]`)];
      }
    }

    if (roleMatch) {
      const role = escapeXPathLiteral(roleMatch[1].toLowerCase());
      const name = roleMatch[3] ? escapeXPathLiteral(unescapeLocatorLiteral(roleMatch[3])) : null;
      return [By.xpath(name
        ? `//*[@role=${role} and (@aria-label=${name} or contains(normalize-space(.), ${name}))] | //*[self::button or self::a or self::input or self::select or self::textarea][@aria-label=${name} or contains(normalize-space(.), ${name})]`
        : `//*[@role=${role}]`)];
    }

    if (tokens.raw.startsWith("css=")) {
      return [By.css(tokens.raw.slice(4))];
    }

    if (tokens.raw.startsWith("xpath=")) {
      return [By.xpath(tokens.raw.slice(6))];
    }

    if (tokens.raw.startsWith("//")) {
      return [By.xpath(tokens.raw)];
    }

    if (tokens.raw.startsWith("id=")) {
      return [By.id(tokens.raw.slice(3))];
    }

    if (tokens.raw.startsWith("name=")) {
      return [By.name(tokens.raw.slice(5))];
    }

    if (tokens.raw.startsWith("text=")) {
      const escapedText = escapeXPathLiteral(tokens.raw.slice(5));
      return [By.xpath(`//*[contains(normalize-space(.), ${escapedText})]`)];
    }

    if (tokens.raw.startsWith("label=")) {
      const escaped = escapeXPathLiteral(tokens.raw.slice(6));
      return [By.xpath(`//*[@aria-label=${escaped} or @placeholder=${escaped} or @name=${escaped}] | //label[contains(normalize-space(.), ${escaped})]/following::*[self::input or self::textarea or self::select][1]`)];
    }

    if (tokens.raw.startsWith("placeholder=")) {
      return [By.xpath(`//*[@placeholder=${escapeXPathLiteral(tokens.raw.slice(12))}]`)];
    }

    if (/^(?:testid|data-testid)=/i.test(tokens.raw)) {
      const escaped = escapeXPathLiteral(tokens.raw.replace(/^(?:testid|data-testid)=/i, ""));
      return [By.xpath(`//*[@data-testid=${escaped} or @data-test=${escaped} or @data-qa=${escaped}]`)];
    }

    const escaped = escapeXPathLiteral(tokens.text);

    return [
      By.css(tokens.raw),
      By.xpath(`//*[@id=${escaped} or @name=${escaped} or @placeholder=${escaped} or @aria-label=${escaped}]`),
      By.xpath(`//label[contains(normalize-space(.), ${escaped})]/following::*[self::input or self::textarea or self::select][1]`),
      By.xpath(`//*[self::button or self::a or @role='button' or @role='link'][contains(normalize-space(.), ${escaped})]`),
      By.xpath(`//*[contains(normalize-space(.), ${escaped})]`)
    ];
  }

  private async resolveElement(target: string) {
    const driver = this.driverOrThrow;
    const resolvedTargets = this.repositoryLocators(target);
    if (splitRepositoryFrameLocator(resolvedTargets[0] || target)) throw new Error("This Object Repository locator needs a verified iframe. Run it with Playwright.");
    let lastError: unknown = null;

    for (const resolvedTarget of resolvedTargets) {
      for (const strategy of this.byStrategies(resolvedTarget)) {
        try {
          const matches = await driver.findElements(strategy);
          const visibleMatch = matches[0];

          if (visibleMatch) {
            return visibleMatch;
          }
        } catch (error) {
          lastError = error;
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error(`Unable to locate "${target}" in Selenium`);
  }

  private async resolveActionElement(target: string, options?: WebElementOptions, requiresEnabled = true) {
    const driver = this.driverOrThrow;
    const state = options?.waitFor ?? "visible";
    if (state === "hidden" || state === "detached") await this.waitForSelector(target, state, options?.timeoutMs ?? this.timeouts.action);
    const timeout = clampTimeout(options?.timeoutMs, this.timeouts.action);
    await driver.manage().setTimeouts({ implicit: 0 });
    try {
      return await driver.wait(async () => {
        try {
          const element = await this.resolveElement(target);
          if (!options?.force && ((state !== "attached" && !await element.isDisplayed()) || (requiresEnabled && !await element.isEnabled()))) return null;
          return element;
        } catch (error) {
          if (error instanceof Error && /Unable to locate|no such element|stale element/i.test(error.message)) return null;
          throw error;
        }
      }, timeout, `Element ${target} did not become ready for the Selenium action.`, 100) as WebElement;
    } finally { await driver.manage().setTimeouts({ implicit: this.timeouts.action }).catch(() => undefined); }
  }

  private async navigate(operation: () => Promise<void>, options?: WebGotoOptions) {
    if (options?.waitUntil === "networkidle") throw new Error("The Selenium provider supports DOM and element waits. Choose the Playwright provider for an explicit networkidle wait.");
    await operation();
    if (options?.waitUntil === "load") return this.waitForLoadState("load", options);
    if (!options?.waitUntil) await this.waitForDefaultReadiness();
  }

  getTimeoutPolicy() { return this.timeouts; }

  recordReadinessWait = (wait: HelloTestWebReadinessWait) => {
    this.readinessWaits.push({ ...wait, ...currentAutomationTraceLocation() });
  };

  async waitForDefaultReadiness() {
    const timeout = Math.min(this.baseTimeouts.domcontentloadedWait, Math.floor((this.readinessDeadline - Date.now()) / 2));
    const started = Date.now();
    let status: "skipped" | "ready" | "timed_out" = "skipped";
    if (timeout >= 250) {
      try { await this.waitForLoadState("domcontentloaded", { timeoutMs: timeout }); status = "ready"; }
      catch { status = "timed_out"; }
    }
    this.recordReadinessWait({ state: "domcontentloaded", status, timeout_ms: status === "skipped" ? 0 : timeout, duration_ms: Date.now() - started, timestamp: new Date().toISOString() });
  }

  async goto(target: string, options?: WebGotoOptions) {
    await this.navigate(() => this.driverOrThrow.get(target), options);
    this.networkEntries.push({
      method: "GET",
      url: target,
      status: null,
      resource_type: "document",
      timestamp: new Date().toISOString()
    });
  }

  async reload(options?: WebGotoOptions) {
    await this.navigate(() => this.driverOrThrow.navigate().refresh(), options);
  }

  async goBack(options?: WebGotoOptions) {
    await this.navigate(() => this.driverOrThrow.navigate().back(), options);
  }

  async goForward(options?: WebGotoOptions) {
    await this.navigate(() => this.driverOrThrow.navigate().forward(), options);
  }

  async waitForLoadState(state?: WebLoadState, options?: { timeoutMs?: number }) {
    if (state === "networkidle") throw new Error("The Selenium provider supports DOM and element waits. Choose the Playwright provider for an explicit networkidle wait.");
    await this.driverOrThrow.wait(async () => {
      const readyState = await this.driverOrThrow.executeScript("return document.readyState;");
      return readyState === "complete" || state !== "load" && (readyState === "interactive" || state === "commit" && readyState === "loading");
    }, clampTimeout(options?.timeoutMs, this.timeouts.assertion));
  }

  private async resolveWindowTarget(target?: WebTabTarget | null) {
    if (target && typeof target === "object" && (target.identity !== undefined || target.opener !== undefined)) {
      throw new Error("Reviewed browser tab selection requires the Playwright provider.");
    }
    const driver = this.driverOrThrow;
    const handles = await driver.getAllWindowHandles();

    if (!handles.length) {
      throw new Error("No browser tabs are available");
    }

    if (target === undefined || target === null) {
      return driver.getWindowHandle();
    }

    if (typeof target === "number") {
      const handle = handles[target];
      if (!handle) {
        throw new Error(`No browser tab exists at index ${target}`);
      }
      return handle;
    }

    if (typeof target === "object") {
      if (target.current) {
        return driver.getWindowHandle();
      }
      if (target.latest) {
        return handles[handles.length - 1];
      }
      if (typeof target.index === "number") {
        const handle = handles[target.index];
        if (!handle) {
          throw new Error(`No browser tab exists at index ${target.index}`);
        }
        return handle;
      }
    }

    const raw = stripWrappingQuotes(String(target)).trim();
    const normalized = raw.toLowerCase();
    if (!raw || normalized === "current" || normalized === "active") {
      return driver.getWindowHandle();
    }
    if (normalized === "latest" || normalized === "last") {
      return handles[handles.length - 1];
    }
    if (normalized === "first") {
      return handles[0];
    }
    if (/^\d+$/.test(raw)) {
      const handle = handles[Number.parseInt(raw, 10)];
      if (handle) {
        return handle;
      }
    }

    const current = await driver.getWindowHandle().catch(() => "");
    for (const handle of handles) {
      await driver.switchTo().window(handle);
      const [title, url] = await Promise.all([
        driver.getTitle().catch(() => ""),
        driver.getCurrentUrl().catch(() => "")
      ]);
      if (url.includes(raw) || title.includes(raw)) {
        return handle;
      }
    }

    if (current) {
      await driver.switchTo().window(current).catch(() => undefined);
    }

    throw new Error(`Unable to find browser tab "${raw}"`);
  }

  async openTab(target?: string | null, options?: WebGotoOptions) {
    await this.driverOrThrow.switchTo().newWindow("tab");
    const normalizedTarget = normalizeText(target || null);

    if (normalizedTarget) {
      await this.goto(normalizedTarget, options);
    }
  }

  async closeTab(target?: WebTabTarget | null) {
    const driver = this.driverOrThrow;
    const handle = await this.resolveWindowTarget(target);
    await driver.switchTo().window(handle);
    await driver.close();

    const remainingHandles = await driver.getAllWindowHandles();
    if (remainingHandles.length) {
      await driver.switchTo().window(remainingHandles[remainingHandles.length - 1]);
    }
  }

  async switchTab(target?: WebTabTarget | null) {
    const handle = await this.resolveWindowTarget(target ?? "latest");
    await this.driverOrThrow.switchTo().window(handle);
  }

  async tabs() {
    const driver = this.driverOrThrow;
    const handles = await driver.getAllWindowHandles();
    const activeHandle = await driver.getWindowHandle().catch(() => "");
    const tabInfos: WebTabInfo[] = [];

    for (let index = 0; index < handles.length; index += 1) {
      const handle = handles[index];
      await driver.switchTo().window(handle);
      tabInfos.push({
        index,
        title: await driver.getTitle().catch(() => ""),
        url: await driver.getCurrentUrl().catch(() => ""),
        active: handle === activeHandle
      });
    }

    if (activeHandle) {
      await driver.switchTo().window(activeHandle).catch(() => undefined);
    }

    return tabInfos;
  }

  async click(target: string, options?: WebElementOptions) {
    const element = await this.resolveActionElement(target, options);
    await element.click();
  }

  async hover(target: string, options?: WebElementOptions) {
    const element = await this.resolveActionElement(target, options, false);
    await this.driverOrThrow.actions().move({ origin: element }).perform();
  }

  async dblclick(target: string, options?: WebElementOptions) {
    const element = await this.resolveActionElement(target, options);
    await this.driverOrThrow.actions().doubleClick(element).perform();
  }

  async rightClick(target: string, options?: WebElementOptions) {
    const element = await this.resolveActionElement(target, options);
    await this.driverOrThrow.actions().contextClick(element).perform();
  }

  async drag(source: string, destination: string, options?: WebElementOptions) {
    const sourceElement = await this.resolveActionElement(source, options);
    const destinationElement = await this.resolveActionElement(destination, options, false);
    await this.driverOrThrow.actions().dragAndDrop(sourceElement, destinationElement).perform();
  }

  async fill(target: string, value: string, options?: WebFillOptions) {
    const element = await this.resolveActionElement(target, options);
    const descendants = await element.findElements(By.css("input, textarea, select, [contenteditable='true'], [role='textbox']")).catch(() => []);
    const targetElement = descendants[0] || element;

    if (options?.clear !== false) {
      await targetElement.clear();
    }

    if (options?.type === "char-by-char") {
      const delayMs = Math.max(0, Number(options.delayMs || 0));
      for (const char of value) {
        await targetElement.sendKeys(char);
        if (delayMs) {
          await this.driverOrThrow.sleep(delayMs);
        }
      }
      return;
    }

    await targetElement.sendKeys(value);
  }

  async select(target: string, value: string, options?: WebElementOptions) {
    const element = await this.resolveActionElement(target, options);
    await this.driverOrThrow.executeScript(
      "const element = arguments[0]; const raw = arguments[1]; const values = (() => { try { const parsed = JSON.parse(String(raw)); return Array.isArray(parsed) ? parsed.map(String) : [String(raw)]; } catch { return [String(raw)]; } })(); Array.from(element.options || []).forEach((option) => { option.selected = values.includes(String(option.value)); }); if (!element.multiple) element.value = values[0] || ''; element.dispatchEvent(new Event('input', { bubbles: true })); element.dispatchEvent(new Event('change', { bubbles: true }));",
      element,
      value
    );
  }

  async check(target: string, options?: WebElementOptions) {
    const element = await this.resolveActionElement(target, options);
    const checked = await element.isSelected().catch(() => false);
    if (!checked) {
      await element.click();
    }
  }

  async uncheck(target: string, options?: WebElementOptions) {
    const element = await this.resolveActionElement(target, options);
    const checked = await element.isSelected().catch(() => false);
    if (checked) {
      await element.click();
    }
  }

  async uploadFile(target: string, files: string | string[], options?: WebElementOptions) {
    const element = await this.resolveActionElement(target, { ...options, waitFor: options?.waitFor || "attached" }, false);
    const descendants = await element.findElements(By.css("input[type='file']")).catch(() => []);
    const targetElement = descendants[0] || element;
    const normalizedFiles = normalizeUploadFiles(files);

    if (!normalizedFiles.length) {
      throw new Error(`No file path was provided for ${target}`);
    }

    await targetElement.sendKeys(normalizedFiles.join("\n"));
  }

  async uploadRemoteFile(target: string, url: string, options?: WebElementOptions) {
    const downloaded = await downloadRemoteUploadFile(url);

    try {
      await this.uploadFile(target, downloaded.filePath, options);
    } finally {
      await downloaded.cleanup().catch(() => undefined);
    }
  }

  async press(target: string | null, key: string, options?: WebElementOptions) {
    const seleniumKey = (Key as unknown as Record<string, string>)[key.toUpperCase()] || key;

    if (!target) {
      await this.driverOrThrow.actions().sendKeys(seleniumKey).perform();
      return;
    }

    const element = await this.resolveActionElement(target, options);
    await element.sendKeys(seleniumKey);
  }

  async scroll(deltaX = 0, deltaY = 600, options?: WebScrollOptions) {
    const delta = resolveScrollDelta(deltaX, deltaY, options);
    await this.driverOrThrow.executeScript("window.scrollBy(arguments[0], arguments[1]);", delta.x, delta.y);
  }

  async waitForTimeout(ms: number) {
    await this.driverOrThrow.sleep(Math.max(0, ms));
  }

  async waitForSelector(target: string, state: "attached" | "detached" | "visible" | "hidden" = "visible", timeoutMs?: number) {
    if (!['attached', 'detached', 'visible', 'hidden'].includes(state)) throw new Error('Wait state must be "attached", "detached", "visible" or "hidden".');
    const driver = this.driverOrThrow;
    const targets = this.repositoryLocators(target);
    if (splitRepositoryFrameLocator(targets[0] || target)) throw new Error("This Object Repository locator needs a verified iframe. Run it with Playwright.");
    const findMatches = async () => {
      let invalidSelector: Error | undefined;
      let queried = false;
      for (const candidate of targets) {
        for (const strategy of this.byStrategies(candidate)) {
          try {
            const matches = await driver.findElements(strategy);
            queried = true;
            if (matches.length) return matches;
          } catch (error) {
            if (!(error instanceof Error) || error.name !== "InvalidSelectorError") throw error;
            invalidSelector = error;
          }
        }
      }
      if (!queried && invalidSelector) throw invalidSelector;
      return [];
    };
    await driver.manage().setTimeouts({ implicit: 0 });
    try {
      await driver.wait(async () => {
        const matches = await findMatches();
        if (state === "attached") return matches.length > 0;
        if (state === "detached") return matches.length === 0;
        const visible = await Promise.all(matches.map(element => element.isDisplayed().catch(() => false)));
        return state === "visible" ? visible.some(Boolean) : visible.every(value => !value);
      }, clampTimeout(timeoutMs, this.timeouts.assertion));
    } finally {
      await driver.manage().setTimeouts({ implicit: this.timeouts.action }).catch(() => undefined);
    }
  }

  async waitForUrl(expected: string, options?: { timeoutMs?: number }) {
    await this.driverOrThrow.wait(until.urlContains(stripWrappingQuotes(expected)), clampTimeout(options?.timeoutMs, this.timeouts.assertion));
  }

  private async waitForAssertion(check: () => Promise<boolean>, message: string, options?: WebElementOptions) {
    const driver = this.driverOrThrow;
    // Explicit assertion polling owns the deadline; an implicit wait for every
    // candidate locator would multiply it and delay cancellation/error results.
    await driver.manage().setTimeouts({ implicit: 0 });
    try {
      await driver.wait(async () => {
        try { return await check(); }
        catch { return false; }
      }, clampTimeout(options?.timeoutMs, this.timeouts.assertion), message);
    } finally { await driver.manage().setTimeouts({ implicit: this.timeouts.action }).catch(() => undefined); }
  }

  async expectVisible(target: string, options?: WebElementOptions) {
    await this.waitForAssertion(async () => (await this.resolveElement(target)).isDisplayed(), `Expected ${target} to be visible before the assertion timeout.`, options);
  }

  async expectHidden(target: string, options?: WebElementOptions) {
    await this.waitForAssertion(async () => {
      try { return !(await (await this.resolveElement(target)).isDisplayed()); }
      catch (error) {
        // A missing or detached element is hidden. Other driver failures must
        // keep polling and eventually fail instead of becoming a false pass.
        if (error instanceof Error && /Unable to locate|no such element|stale element/i.test(error.message)) return true;
        throw error;
      }
    }, `Expected ${target} to be hidden before the assertion timeout.`, options);
  }

  async expectEnabled(target: string, options?: WebElementOptions) {
    await this.waitForAssertion(async () => (await this.resolveElement(target)).isEnabled(), `Expected ${target} to be enabled before the assertion timeout.`, options);
  }

  async expectText(target: string | null, expected: string, options?: WebElementOptions & { match?: "contains" | "equals" }) {
    await this.waitForAssertion(async () => {
      const actual = target ? await this.text(target) : await this.driverOrThrow.getPageSource();
      return options?.match === "equals" ? actual === expected : actual.includes(expected);
    }, `Expected ${target || "the page"} text to ${options?.match === "equals" ? "equal" : "contain"} the expected text before the assertion timeout.`, options);
  }

  async text(target: string, options?: WebElementOptions & { trim?: boolean }) {
    const element = await this.resolveElement(target);
    const value = (await element.getText()) || "";
    return options?.trim === false ? value : value.trim();
  }

  async value(target: string, _options?: WebElementOptions) {
    const element = await this.resolveElement(target);
    return (await element.getAttribute("value")) || "";
  }

  async expectValue(target: string, expected: string, options?: WebElementOptions & { match?: "contains" | "equals" }) {
    await this.waitForAssertion(async () => {
      const actual = String(await (await this.resolveElement(target)).getAttribute("value") ?? "");
      return options?.match === "equals" ? actual === expected : actual.includes(expected);
    }, `Expected ${target} value to ${options?.match === "equals" ? "equal" : "contain"} the expected value before the assertion timeout.`, options);
  }

  async screenshot(label: string) {
    const base64 = await this.driverOrThrow.takeScreenshot();

    return {
      dataUrl: `data:image/png;base64,${base64}`,
      fileName: `${label}.png`,
      mimeType: "image/png"
    };
  }

  markDiagnostics() {
    return {
      started_at: new Date().toISOString(),
      console_index: 0,
      network_index: this.networkEntries.length,
      readiness_wait_index: this.readinessWaits.length
    };
  }

  async collectDiagnostics(marker: WebDiagnosticsMarker, captures: Record<string, string>, durationMs: number) {
    let consoleEntries: WebConsoleEntry[] = [];

    try {
      const manager = this.driverOrThrow.manage() as unknown as {
        logs?: () => {
          get: (type: string) => Promise<Array<{ level?: { name?: string } | string; message?: string; timestamp?: number }>>;
        };
      };
      const browserLogs = await manager.logs?.().get("browser");
      consoleEntries = (browserLogs || []).slice(-80).map((entry) => ({
        type: typeof entry.level === "string" ? entry.level : entry.level?.name || "browser",
        text: String(entry.message || ""),
        timestamp: entry.timestamp ? new Date(entry.timestamp).toISOString() : new Date().toISOString()
      }));
    } catch {
      consoleEntries = [];
    }

    return {
      provider: this.provider,
      started_at: marker.started_at,
      ended_at: new Date().toISOString(),
      duration_ms: durationMs,
      url: await this.driverOrThrow.getCurrentUrl(),
      console: consoleEntries,
      network: this.networkEntries.slice(marker.network_index).slice(-120),
      readiness_waits: this.readinessWaits.slice(marker.readiness_wait_index ?? 0),
      captures
    };
  }

  bindings() {
    const waitForTarget = (target: string, options?: { state?: "attached" | "detached" | "visible" | "hidden"; timeoutMs?: number }) =>
      this.waitForSelector(target, options?.state || "visible", options?.timeoutMs);
    const locatorFor = (target: string) => createSeleniumLocatorFacade(
      value => this.resolveElement(value), (value, options, requiresEnabled) => this.resolveActionElement(value, options, requiresEnabled), target, waitForTarget
    );
    const locateAttribute = (name: string, value: string, exact?: boolean) => {
      const literal = escapeXPathLiteral(value);
      return locatorFor(`xpath=//*[@${name}=${literal}${exact === false ? ` or contains(@${name}, ${literal})` : ""}]`);
    };
    const pageFacade: PageFacade = {
      goto: (url: string, options?: WebGotoOptions) => this.goto(url, options),
      reload: () => this.reload(),
      goBack: () => this.goBack(),
      goForward: () => this.goForward(),
      click: (target: string) => this.click(target),
      fill: (target: string, value: string) => this.fill(target, value),
      press: (target: string, key: string) => this.press(target, key),
      waitForTimeout: (ms: number) => this.waitForTimeout(ms),
      waitForURL: (expected: string) => this.waitForUrl(expected),
      waitForLoadState: async (state?: string) => this.waitForLoadState(normalizeLoadState(state)),
      mouse: {
        wheel: (deltaX: number, deltaY: number) => this.scroll(deltaX, deltaY)
      },
      waitForSelector: async (target: string, options) => {
        const locator = locatorFor(target);
        await locator.waitFor({ state: options?.state, timeout: options?.timeout });
        return locator;
      },
      url: () => this.driverOrThrow.getCurrentUrl(),
      textContent: (target: string) => this.text(target),
      locator: locatorFor,
      getByText: (target: string) => locatorFor(`text=${target}`),
      getByLabel: (target: string) => locatorFor(`label=${target}`),
      getByPlaceholder: (target: string) => locatorFor(`placeholder=${target}`),
      getByTestId: (target: string) => locatorFor(`testid=${target}`),
      getByTitle: (target: string, options) => locateAttribute("title", target, options?.exact),
      getByAltText: (target: string, options) => locateAttribute("alt", target, options?.exact),
      getByRole: (_role: string, options?: { name?: string | RegExp; exact?: boolean }) => {
        const target = options?.name instanceof RegExp ? options.name.source : options?.name ? String(options.name) : _role;
        return locatorFor(target);
      },
      keyboard: {
        press: (key: string) => this.press(null, key)
      }
    };

    return {
      page: pageFacade,
      driver: this.driverOrThrow
    };
  }
}

const createWebSession = (envelope: EngineRunEnvelope, repositoryLocators: RepositoryLocatorResolver): WebSession =>
  normalizeProvider(envelope.web_engine?.active) === "selenium"
    ? new SeleniumWebSession(envelope, repositoryLocators)
    : new PlaywrightWebSession(envelope, repositoryLocators);

const applyGeneratedAction = async (
  session: WebSession,
  step: EngineRunStep,
  context: RuntimeExecutionContext,
  envelope: EngineRunEnvelope
) => {
  const action = parseActionText(step, context);

  if (!action) {
    throw new Error("No executable web automation code or recognizable step action was found.");
  }

  switch (action.kind) {
    case "goto":
      await session.goto(resolveNavigationTarget(action.target, envelope));
      return;
    case "click":
      await session.click(action.target);
      return;
    case "fill":
      await session.fill(action.target, action.value);
      return;
    case "press":
      await session.press(action.target, action.key);
      return;
    case "wait":
      await session.waitForTimeout(action.durationMs);
      return;
    case "check":
      await session.check(action.target);
      return;
    case "uncheck":
      await session.uncheck(action.target);
      return;
    default:
      return;
  }
};

const applyGeneratedExpectation = async (
  session: WebSession,
  step: EngineRunStep,
  context: RuntimeExecutionContext
) => {
  const expectation = parseExpectedResult(step, context);

  if (!expectation) {
    if (String(step.expected_result || '').trim()) throw new Error('The expected result cannot be executed as an instruction. Add an explicit assertion to the section source.');
    return;
  }

  if (expectation.kind === "url") {
    await session.waitForUrl(expectation.expected);
    return;
  }

  if (expectation.kind === "visible") {
    await session.expectVisible(expectation.target);
    return;
  }

  if (expectation.kind === "visible_many") {
    for (const target of expectation.targets) {
      await session.expectVisible(target);
    }
    return;
  }

  await session.expectText(expectation.target, expectation.expected);
};

const buildBindings = (
  session: WebSession,
  context: RuntimeExecutionContext,
  captures: Record<string, string>,
  envelope: EngineRunEnvelope,
  parameterExpressions = false,
  directRecordedLocators = false
): WebExecutionBindings => {
  const capture = (parameter: string, value: unknown) => {
    const normalizedKey = normalizeKey(parameter);

    if (!normalizedKey) {
      return;
    }

    const stringValue = stringifyValue(value);
    captures[normalizedKey] = stringValue;
    registerContextValue(context, normalizedKey, stringValue);
  };

  const expect = buildExpectApi();
  const providerBindings = session.bindings();
  const resolveTarget = (target: string) => interpolateText(target, context);
  const resolveTabTarget = (target?: WebTabTarget | null, asNavigationTarget = false): WebTabTarget | undefined => {
    if (target === undefined || target === null) {
      return undefined;
    }

    if (typeof target === "string") {
      const interpolated = interpolateText(target, context);
      return asNavigationTarget ? resolveNavigationTarget(interpolated, envelope) : interpolated;
    }

    if (typeof target === "number") {
      return target;
    }

    return {
      ...target,
      title: target.title ? interpolateText(target.title, context) : undefined,
      url: target.url ? interpolateText(target.url, context) : undefined,
      ...(target.identity ? { identity: { ...target.identity, url: interpolateText(target.identity.url, context) } } : {})
    };
  };
  const page: PageFacade = {
    goto: async (target: string, options?: WebGotoOptions) => providerBindings.page.goto(resolveNavigationTarget(interpolateText(target, context), envelope), options),
    reload: () => providerBindings.page.reload(),
    goBack: () => providerBindings.page.goBack(),
    goForward: () => providerBindings.page.goForward(),
    click: async (target: string) => providerBindings.page.click(resolveTarget(target)),
    fill: async (target: string, value: string) => providerBindings.page.fill(resolveTarget(target), interpolateText(value, context)),
    press: async (target: string, key: string) => {
      const resolvedTarget = resolveTarget(target).trim();
      return resolvedTarget ? providerBindings.page.press(resolvedTarget, interpolateText(key, context)) : providerBindings.page.keyboard.press(interpolateText(key, context));
    },
    waitForTimeout: (ms: number) => providerBindings.page.waitForTimeout(ms),
    waitForURL: async (expected: string) => providerBindings.page.waitForURL(interpolateText(expected, context)),
    waitForLoadState: (state?: string) => providerBindings.page.waitForLoadState(state),
    mouse: {
      wheel: (deltaX: number, deltaY: number) => providerBindings.page.mouse.wheel(deltaX, deltaY)
    },
    waitForSelector: async (target: string, options) => providerBindings.page.waitForSelector(resolveTarget(target), options),
    url: () => providerBindings.page.url(),
    textContent: async (target: string) => providerBindings.page.textContent(resolveTarget(target)),
    locator: (target: string) => providerBindings.page.locator(resolveTarget(target)),
    getByText: (target: string, options) => providerBindings.page.getByText(interpolateText(target, context), options),
    getByLabel: (target: string, options) => providerBindings.page.getByLabel(interpolateText(target, context), options),
    getByPlaceholder: (target: string, options) => providerBindings.page.getByPlaceholder(interpolateText(target, context), options),
    getByTestId: (target: string) => providerBindings.page.getByTestId(interpolateText(target, context)),
    getByTitle: (target: string, options) => providerBindings.page.getByTitle(interpolateText(target, context), options),
    getByAltText: (target: string, options) => providerBindings.page.getByAltText(interpolateText(target, context), options),
    getByRole: (role: string, options?: { name?: string | RegExp; exact?: boolean }) =>
      providerBindings.page.getByRole(role, {
        ...options,
        name: typeof options?.name === "string" ? interpolateText(options.name, context) : options?.name
      }),
    keyboard: {
      press: (key: string) => providerBindings.page.keyboard.press(interpolateText(key, context))
    }
  };

  const web = {
    step: async (_title: string, fn: () => Promise<unknown>) => fn(),
    aiStep: async (_instruction: string, _options?: { target?: string | null }) => {
      throw new Error("This instruction has no executable automation. Use Build with automation agent, review the generated steps, then run again.");
    },
    goto: async (target: string, options?: WebGotoOptions) => session.goto(resolveNavigationTarget(interpolateText(target, context), envelope), options),
    reload: async (options?: WebGotoOptions) => session.reload(options),
    goBack: async (options?: WebGotoOptions) => session.goBack(options),
    goForward: async (options?: WebGotoOptions) => session.goForward(options),
    waitForLoadState: async (state?: WebLoadState, options?: { timeoutMs?: number }) => session.waitForLoadState(state, options),
    waitForRecordedReadiness: async () => {
      await session.waitForDefaultReadiness?.();
      await session.waitForActionReadiness?.();
    },
    resolveRecordedTarget: async (candidates: Locator[]) => {
      if (!Array.isArray(candidates) || candidates.length < 2 || candidates.length > 4
        || candidates.some(candidate => typeof candidate?.count !== "function")) {
        throw new Error("Recorded locator resolution requires two to four captured locators.");
      }
      if (!providerBindings.playwrightPage) return candidates[0];
      const owner = nativeForCurrentPage();
      const scope = owner.recordedLocatorScope(candidates[0]);
      const timeout = session.getTimeoutPolicy?.().action ?? resolveTimeoutPolicy(envelope).action;
      return observeReadiness("locator_resolved", timeout, async () => {
        if (!scope || candidates.some(candidate => owner.recordedLocatorScope(candidate) !== scope)) {
          throw new Error("Recorded locator candidates must belong to the same document in the current browser page.");
        }
        return resolveRecordedTarget(candidates, timeout, owner.countRecordedLocator);
      }, session.recordReadinessWait, scope && scope !== "[]" ? "iframe" : undefined);
    },
    waitForRecordedTarget: async (target: PageLocatorFacade, condition: RecordedTargetCondition) => {
      if (typeof target?.waitFor !== "function" || !["attached", "visible", "visible-enabled", "editable"].includes(condition)) {
        throw new Error("Recorded target readiness requires a locator and a known action condition.");
      }
      const timeout = session.getTimeoutPolicy?.().action ?? resolveTimeoutPolicy(envelope).action;
      const deadline = performance.now() + timeout;
      const owner = nativeOwners.find(candidate => candidate.owns(target));
      const scope = owner?.recordedLocatorScope(target as unknown as Locator);
      const wait = (state: HelloTestWebReadinessWait["state"], operation: (ms: number) => Promise<unknown>) => {
        const ms = Math.max(0, Math.ceil(deadline - performance.now()));
        return observeReadiness(state, ms, async () => {
          if (ms === 0) throw new errors.TimeoutError(`The recorded target did not become ${condition} within ${timeout} ms.`);
          await operation(ms);
        }, session.recordReadinessWait, scope && scope !== "[]" ? "iframe" : undefined);
      };
      await wait("element_attached", ms => target.waitFor({ state: "attached", timeout: ms }));
      if (condition === "attached") return;
      await wait("element_visible", ms => target.waitFor({ state: "visible", timeout: ms }));
      if (condition === "visible") return;
      await wait(condition === "editable" ? "element_editable" : "element_enabled", async ms => {
        if (owner) {
          const assertion = owner.expect(target as unknown as Locator);
          return condition === "editable" ? assertion.toBeEditable({ timeout: ms }) : assertion.toBeEnabled({ timeout: ms });
        }
        if (!target.waitForActionability) throw new Error("The selected provider cannot verify readiness for this recorded locator.");
        return target.waitForActionability(ms, condition === "editable");
      });
    },
    openTab: async (target?: string | null, options?: WebGotoOptions) => session.openTab(resolveTabTarget(target, true) as string | undefined, options),
    switchTab: async (target?: WebTabTarget | null) => session.switchTab(resolveTabTarget(target)),
    closeTab: async (target?: WebTabTarget | null) => session.closeTab(resolveTabTarget(target)),
    waitForCurrentTabClosed: async () => {
      if (!session.waitForCurrentTabClosed) throw new Error("Recorded popup closure requires the Playwright provider.");
      await session.waitForCurrentTabClosed();
    },
    tabs: async () => session.tabs(),
    click: async (target: string, options?: WebElementOptions) => session.click(resolveTarget(target), options),
    hover: async (target: string, options?: WebElementOptions) => session.hover(resolveTarget(target), options),
    dblclick: async (target: string, options?: WebElementOptions) => session.dblclick(resolveTarget(target), options),
    rightClick: async (target: string, options?: WebElementOptions) => session.rightClick(resolveTarget(target), options),
    drag: async (source: string, destination: string, options?: WebElementOptions) => session.drag(resolveTarget(source), resolveTarget(destination), options),
    fill: async (target: string, value: string, options?: WebFillOptions) => session.fill(resolveTarget(target), interpolateText(value, context), options),
    clear: async (target: string, options?: WebElementOptions) => session.fill(resolveTarget(target), "", { ...(options || {}), clear: true }),
    select: async (target: string, value: string, options?: WebElementOptions) => session.select(resolveTarget(target), interpolateText(value, context), options),
    check: async (target: string, options?: WebElementOptions) => session.check(resolveTarget(target), options),
    uncheck: async (target: string, options?: WebElementOptions) => session.uncheck(resolveTarget(target), options),
    uploadFile: async (target: string, files: string | string[], options?: WebElementOptions) => {
      const resolvedFiles = Array.isArray(files)
        ? files.map((file) => interpolateText(file, context))
        : interpolateText(files, context);
      return session.uploadFile(resolveTarget(target), resolvedFiles, options);
    },
    uploadLocalFile: async (target: string, files: string | string[], options?: WebElementOptions) => {
      const resolvedFiles = Array.isArray(files)
        ? files.map((file) => interpolateText(file, context))
        : interpolateText(files, context);
      return session.uploadFile(resolveTarget(target), resolvedFiles, options);
    },
    setInputFiles: async (target: string, files: string | string[], options?: WebElementOptions) => {
      const resolvedFiles = Array.isArray(files)
        ? files.map((file) => interpolateText(file, context))
        : interpolateText(files, context);
      return session.uploadFile(resolveTarget(target), resolvedFiles, options);
    },
    uploadRemoteFile: async (target: string, url: string, options?: WebElementOptions) =>
      session.uploadRemoteFile(resolveTarget(target), interpolateText(url, context), options),
    press: async (target: string | null, key: string, options?: WebElementOptions) => {
      const resolvedTarget = target === null ? "" : resolveTarget(target).trim();
      return session.press(resolvedTarget || null, interpolateText(key, context), options);
    },
    scroll: async (deltaX?: number, deltaY?: number, options?: WebScrollOptions) => session.scroll(deltaX, deltaY, options),
    wait: async (ms: number) => session.waitForTimeout(ms),
    waitForTimeout: async (ms: number) => session.waitForTimeout(ms),
    waitForSelector: async (target: string, state?: "attached" | "detached" | "visible" | "hidden") => session.waitForSelector(resolveTarget(target), state),
    expectText: async (first: string, second?: string | null, options?: WebElementOptions & { match?: "contains" | "equals" }) => {
      if (second === undefined || second === null) {
        await session.expectText(null, interpolateText(first, context), options);
        return;
      }

      await session.expectText(resolveTarget(first), interpolateText(second, context), options);
    },
    expectVisible: async (target: string, options?: WebElementOptions) => session.expectVisible(resolveTarget(target), options),
    expectHidden: async (target: string, options?: WebElementOptions) => session.expectHidden(resolveTarget(target), options),
    expectEnabled: async (target: string, options?: WebElementOptions) => session.expectEnabled(resolveTarget(target), options),
    expectUrl: async (expected: string, options?: { timeoutMs?: number; match?: "contains" | "equals" }) => session.waitForUrl(interpolateText(expected, context), options),
    text: async (target: string, options?: WebElementOptions & { trim?: boolean }) => session.text(resolveTarget(target), options),
    value: async (target: string, options?: WebElementOptions) => session.value(resolveTarget(target), options),
    expectValue: async (target: string, expected: string, options?: WebElementOptions & { match?: "contains" | "equals" }) => {
      await session.expectValue(resolveTarget(target), interpolateText(expected, context), options);
    },
    captureText: async (target: string, parameter: string, options?: WebElementOptions & { trim?: boolean }) => {
      const captured = await session.text(resolveTarget(target), options);
      capture(parameter, captured);
      return captured;
    },
    screenshot: async (label = "screenshot") => session.screenshot(interpolateText(label, context)),
    resolve: (value: string) => interpolateText(value, context),
    capture
  };

  const nativePages = new WeakMap<Page, ReturnType<typeof createPlaywrightCodeBindings>>();
  const nativeOwners: ReturnType<typeof createPlaywrightCodeBindings>[] = [];
  const nativeForPage = (current: Page): ReturnType<typeof createPlaywrightCodeBindings> => {
    let bindings = nativePages.get(current);
    if (bindings) return bindings;
    bindings = createPlaywrightCodeBindings(current, {
    parameterExpressions,
    interpolate: (value) => interpolateText(value, context),
    // New recorder source already contains selectors verified on the actual captured target.
    // An old repository row may list the same selector among its historical candidates.
    resolveLocator: (value) => directRecordedLocators ? value
      : session.repositoryNativeLocator?.(value, current) ?? (session.repositoryLocators(value, current)[0] || value),
    resolveUrl: (value) => resolveNavigationTarget(value, envelope),
    assertionTimeout: session.getTimeoutPolicy?.().assertion ?? resolveTimeoutPolicy(envelope).assertion,
    actionTimeout: session.getTimeoutPolicy?.().action ?? resolveTimeoutPolicy(envelope).action,
    navigationTimeout: session.getTimeoutPolicy?.().navigation ?? resolveTimeoutPolicy(envelope).navigation,
    bindPage: page => nativeForPage(page).page,
    beforeAction: timeoutMs => session.waitForActionReadiness?.(timeoutMs, current) || Promise.resolve(),
    beforeFrameAction: (frame, timeoutMs) => session.waitForFrameActionReadiness?.(frame, timeoutMs, current) || Promise.resolve(),
    afterNavigation: () => session.waitForDefaultReadiness?.(current) || Promise.resolve(),
    onNavigationWait: session.recordReadinessWait,
    onReadinessWait: session.recordReadinessWait
    });
    nativePages.set(current, bindings);
    nativeOwners.push(bindings);
    return bindings;
  };
  const nativeForCurrentPage = () => {
    const current = session.bindings().playwrightPage;
    if (!current || current.isClosed()) throw new Error("The selected browser page is unavailable.");
    return nativeForPage(current);
  };
  // An observed popup can close between sections. Keep the dynamic binding
  // so the next section may await its close and select the recorded live tab.
  const initialNativeBindings = providerBindings.playwrightPage ? nativeForPage(providerBindings.playwrightPage) : null;
  // Existing locators keep their native document ownership. Fresh page queries
  // follow an explicit web.switchTab/openTab/closeTab in this same section.
  const selectedNativePage = initialNativeBindings ? new Proxy(initialNativeBindings.page, { get(_target, key) {
    const current = nativeForCurrentPage().page;
    const value = Reflect.get(current, key, current);
    return typeof value === "function" && key !== "constructor" ? value.bind(current) : value;
  } }) : undefined;
  const nativeAssertion = (args: unknown[]) => {
    const selectedPage = args[0] === selectedNativePage;
    const bindings = selectedPage ? nativeForCurrentPage()
      : nativeOwners.find(owner => owner.owns(args[0])) || nativeForCurrentPage();
    // Resolve the dynamic page once at the assertion boundary. Its owning
    // binding unwraps the actual Page while retained locators keep their owner.
    return { expect: bindings.expect, args: selectedPage ? [bindings.page, ...args.slice(1)] : args };
  };
  const nativeBindings = initialNativeBindings ? {
    page: selectedNativePage!,
    expect: new Proxy(initialNativeBindings.expect, {
      apply(_target, receiver, args) {
        const assertion = nativeAssertion(args);
        return Reflect.apply(assertion.expect, receiver, assertion.args);
      },
      get(target, key) {
        if (key === "soft") return (...args: unknown[]) => {
          const assertion = nativeAssertion(args);
          return Reflect.apply(assertion.expect.soft, assertion.expect, assertion.args);
        };
        const current = nativeForCurrentPage().expect;
        const value = Reflect.get(Reflect.has(current, key) ? current : target, key);
        return typeof value === "function" ? value.bind(current) : value;
      }
    })
  } : null;

  return {
    ...providerBindings,
    ...(nativeBindings ? { playwrightPage: nativeBindings.page } : {}),
    page: nativeBindings ? nativeBindings.page as unknown as PageFacade : page,
    web,
    expect: nativeBindings ? Object.assign(nativeBindings.expect, { equal: expect.equal, truthy: expect.truthy, contains: expect.contains }) as unknown as ExpectationApi : expect,
    // Code, helpers and @references share the current step's binding map.
    // A capture performed earlier in this same section must be immediately
    // readable through params as well as through an instruction reference.
    // Cross-section values still flow only through the explicit capture API.
    params: context.values,
    capture
  };
};

const stripTrailingTestWrapper = (source: string) => {
  if (!/\b(?:test|it)\s*\(/.test(source)) return source;
  const tree = parse(source, { ecmaVersion: "latest", sourceType: "module", allowAwaitOutsideFunction: true });
  const tests = tree.body.filter((node: any) => node.type === "ExpressionStatement" && node.expression.type === "CallExpression" && ["test", "it"].includes(node.expression.callee.name)) as any[];
  if (!tests.length) return source;
  if (tests.length !== 1) throw new Error("Each automation step supports one Playwright test body. Split multiple tests into cases or shared groups.");
  const statement = tests[0];
  const callback = statement.expression.arguments.at(-1);
  if (callback?.body?.type !== "BlockStatement") throw new Error("The Playwright test wrapper must contain a function body.");
  const blank = (value: string) => value.replace(/[^\r\n]/g, " ");
  return source.slice(0, statement.start) + blank(source.slice(statement.start, callback.body.start + 1))
    + source.slice(callback.body.start + 1, callback.body.end - 1)
    + blank(source.slice(callback.body.end - 1, statement.end)) + source.slice(statement.end);
};

const stripMarkdownFence = (source: string) => {
  const trimmed = source.trim();
  const fenceMatch = trimmed.match(/^```(?:[A-Za-z0-9_-]+)?\s*([\s\S]*?)\s*```$/);
  return fenceMatch ? fenceMatch[1].trim() : source;
};

const normalizeAutomationSource = (source: string) => {
  let withoutImports = stripMarkdownFence(source);
  if (/^\s*import\s/m.test(withoutImports)) {
    const tree = parse(withoutImports, { ecmaVersion: "latest", sourceType: "module", allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true });
    for (const declaration of [...tree.body].reverse()) {
      if (declaration.type !== "ImportDeclaration") continue;
      if (!["@playwright/test", "playwright/test"].includes(String(declaration.source.value)) || declaration.specifiers.some((item: any) => item.type !== "ImportSpecifier" || !["test", "expect"].includes(item.imported.name) || item.local.name !== item.imported.name)) {
        throw new Error("Automation steps provide page, expect and runtime helpers. Use shared groups for reusable actions; external module imports are not supported.");
      }
      withoutImports = withoutImports.slice(0, declaration.start) + withoutImports.slice(declaration.start, declaration.end).replace(/[^\r\n]/g, " ") + withoutImports.slice(declaration.end);
    }
  }
  withoutImports = withoutImports.split(/\r?\n/).map((line) => {
    const trimmed = line.trim();
    if (/^test\.(?:describe|use|beforeEach|afterEach|beforeAll|afterAll)\s*\(/.test(trimmed)) throw new Error("Configure suites and before/after hooks in the automation workspace; inline Playwright suite declarations are not supported in a step.");
    return /^const\s+\{?\s*(test|expect)\b.*require\(/.test(trimmed)
      || /^const\s+.*require\(["']@playwright\/test["']\)/.test(trimmed) ? "" : line;
  }).join("\n");
  return stripTrailingTestWrapper(withoutImports);
};

const looksLikeExecutableAutomationSource = (source: string) => {
  const trimmed = normalizeAutomationSource(source).trim();

  if (!trimmed) {
    return false;
  }

  return /^\s*(?:await|async|function|const|let|var|import|export)\b/m.test(trimmed)
    || /^\s*(?:if|for|while|switch|catch)\s*\(/m.test(trimmed)
    || /^\s*(?:try|throw|return)\b.*[;{}]/m.test(trimmed)
    || /\b(?:web|page|expect|capture|playwrightPage|driver|bindings)\s*[.(]/.test(trimmed)
    || /=>/.test(trimmed)
    || /[{};]/.test(trimmed);
};

const toAutomationFunctionExpression = (source: string) => {
  const original = source.trim().replace(/;+\s*$/, "");
  const prefix = original.match(/^(?:\s|\/\/[^\r\n]*(?:\r?\n|$)|\/\*[\s\S]*?\*\/)*/)?.[0] || '';
  let trimmed = original.slice(prefix.length);
  trimmed = trimmed
    .replace(/^export\s+default\s+/, "")
    .replace(/^module\.exports\s*=\s*/, "")
    .replace(/^exports\.default\s*=\s*/, "");

  if (/^async\s+[A-Za-z_$][\w$]*\s*\(/.test(trimmed) && !/^async\s+function\b/.test(trimmed) && !/=>/.test(trimmed)) {
    trimmed = `async function ${trimmed.slice("async ".length)}`;
  }

  const usesAwait = /\bawait\b/.test(trimmed);

  if (usesAwait && /^function\b/.test(trimmed)) {
    trimmed = `async ${trimmed}`;
  } else if (usesAwait && /^\([^)]*\)\s*=>/.test(trimmed)) {
    trimmed = `async ${trimmed}`;
  } else if (usesAwait && /^[A-Za-z_$][\w$]*\s*=>/.test(trimmed)) {
    trimmed = `async ${trimmed}`;
  }

  return prefix + trimmed;
};

const looksLikeAutomationFunction = (source: string) => {
  const trimmed = toAutomationFunctionExpression(source);
  try {
    const tree = parse(`(${trimmed})`, { ecmaVersion: "latest", sourceType: "module" }) as any;
    return tree.body.length === 1 && ["FunctionExpression", "ArrowFunctionExpression"].includes(tree.body[0].expression?.type);
  } catch {
    // A helper declaration followed by executable statements is a plain script,
    // not one reusable function expression to invoke a second time.
    return false;
  }
};

const buildAutomationInvocationSource = (source: string) => {
  const expression = toAutomationFunctionExpression(source);
  return [
    `const automation = (${expression});`,
    `if (typeof automation !== "function") { throw new Error("Automation wrapper did not evaluate to a function."); }`,
    `const hellotestBindings = { page, web, expect, params, capture, playwrightPage, driver, bindings, test };`,
    `return await (automation.length > 1`,
    `  ? automation(page, web, expect, params, capture, playwrightPage, driver, bindings)`,
    `  : automation(hellotestBindings));`
  ].join("\n");
};

const compileAutomationFunction = (source: string, forceInvocation = false) => {
  const shouldInvoke = forceInvocation || looksLikeAutomationFunction(source);
  const body = shouldInvoke ? buildAutomationInvocationSource(source) : `${source}\nreturn undefined;`;
  return new AsyncFunction(
    "page",
    "web",
    "expect",
    "params",
    "capture",
    "playwrightPage",
    "driver",
    "bindings",
    "__hellotestTrace",
    "test",
    body
  );
};

const executeAutomationCode = async (
  source: string,
  bindings: WebExecutionBindings,
  lineResults: AutomationLineResult[] = [],
  attempt = 1
) => {
  const normalizedSource = normalizeAutomationSource(source);
  const executableSource = looksLikeAutomationFunction(normalizedSource) ? toAutomationFunctionExpression(normalizedSource) : normalizedSource;
  assertAutomationAsyncOwnership(executableSource);
  const fn = compileAutomationFunction(instrumentAutomationLines(executableSource));
  const test = { step: async (_title: string, callback: () => unknown) => {
    if (typeof callback !== "function") throw new Error("test.step requires an executable callback.");
    return await callback();
  } };

  try {
    const hellotestBindings = {
      page: bindings.page,
      web: bindings.web,
      expect: bindings.expect,
      params: bindings.params,
      capture: bindings.capture,
      playwrightPage: bindings.playwrightPage,
      driver: bindings.driver,
      test
    };

    return await fn(
      bindings.page,
      bindings.web,
      bindings.expect,
      bindings.params,
      bindings.capture,
      bindings.playwrightPage,
      bindings.driver,
      hellotestBindings,
      createAutomationLineTracer(lineResults, attempt),
      test
    );
  } catch (error) {
    const stack = error instanceof Error ? error.stack || "" : "";
    const lineMatch = stack.match(/<anonymous>:(\d+):\d+/);
    if (error instanceof Error && lineMatch) {
      (error as Error & { hellotestLine?: number }).hellotestLine ??= Math.max(1, Number.parseInt(lineMatch[1], 10) - 2);
      if (!lineResults.some((result) => result.attempt === attempt && result.status === "failed")) {
        const failure: AutomationLineResult = { line: (error as Error & { hellotestLine: number }).hellotestLine, status: "failed", duration_ms: 0, attempt, error: error.message.slice(0, 2000) };
        if (lineResults.length >= 1000) lineResults[lineResults.length - 1] = failure; else lineResults.push(failure);
      }
    }
    throw error;
  }
};

const executeStepAttempt = async (
  session: WebSession,
  options: StepExecutionOptions,
  captures: Record<string, string>
) => {
  const source = normalizeText(options.step.automation_code || null);
  const directRecordedLocators = Boolean(source && /^\/\/ Keyword: /m.test(source) && /\bawait\s+web\.waitForRecordedTarget\s*\(/.test(source));
  const bindings = buildBindings(session, options.context, captures, options.envelope, usesExpressionParameterBindings(options.step.automation_code), directRecordedLocators);

  if (source && looksLikeExecutableAutomationSource(source)) {
    const page = session.bindings().playwrightPage;
    const executable = page ? await recoverLegacyRecordedRequiredField(page, source, {
      resolveRepository: target => session.repositoryLocators(target)[0] || target,
      actionTimeoutMs: session.getTimeoutPolicy?.().action
    }) : source;
    await executeAutomationCode(executable, bindings, options.lineResults, options.attempt);
  } else {
    const generatedStep = source ? { ...options.step, action: source } : options.step;
    await applyGeneratedAction(session, generatedStep, options.context, options.envelope);
    await applyGeneratedExpectation(session, generatedStep, options.context);
  }
};

const buildStepNote = ({
  step,
  provider,
  captures,
  recoveryAttempted,
  recoverySucceeded,
  recoveryBlockedReason,
  error
}: {
  step: EngineRunStep;
  provider: EngineWebEngineProvider;
  captures: Record<string, string>;
  recoveryAttempted: boolean;
  recoverySucceeded: boolean;
  recoveryBlockedReason?: AutomationRecoveryReason;
  error?: Error | null;
}) => {
  const lines = [
    `${titleCaseLabel(step.action || `Step ${step.order}`)} (${provider})`
  ];

  if (step.expected_result) {
    lines.push(`Expected: ${step.expected_result}`);
  }

  if (recoveryAttempted) {
    lines.push(recoverySucceeded
      ? "Flaky: the read-only assertion section passed after a bounded retry. The initial failure remains in the line results."
      : "Recovery: bounded read-only assertion retries did not recover the step. The initial failure remains in the line results.");
  }
  if (recoveryBlockedReason === "section_not_read_only") {
    lines.push("Recovery stopped: the section may change the application or capture data. Completed or uncertain actions were not replayed; review the failed line and repair the remaining work.");
  } else if (recoveryBlockedReason === "non_transient_failure") {
    lines.push("Recovery stopped: the failure does not establish a transient read-only timeout.");
  } else if (["run_stopped", "run_budget_exhausted"].includes(recoveryBlockedReason || "")) {
    lines.push("Recovery stopped: the run ended or its remaining time cannot contain another assertion attempt.");
  }

  Object.entries(captures).forEach(([key, value]) => {
    lines.push(`Capture ${key} = ${value}`);
  });

  if (error) {
    const hellotestLine = (error as Error & { hellotestLine?: number }).hellotestLine;
    if (hellotestLine) {
      lines.push(`Code line: ${hellotestLine}`);
    }
    lines.push(`Error: ${error.message}`);
  }

  return lines.join("\n");
};

export type EngineWebRunSession = {
  provider: EngineWebEngineProvider;
  context: RuntimeExecutionContext;
  start: (firstPendingStep?: EngineRunStep | null) => Promise<void>;
  stop: (finalStatus?: EngineStepOutcomeStatus) => Promise<WebSessionArtifacts>;
  runStep: (step: EngineRunStep) => Promise<WebStepExecutionResult>;
};

const opensEnvironmentAtEntry = (step: EngineRunStep | null | undefined, baseUrl: string, envelope: EngineRunEnvelope) => {
  if (step?.step_type !== "web" || !step.automation_code) return false;
  try {
    const program = parse(step.automation_code, { ecmaVersion: "latest", allowAwaitOutsideFunction: true });
    const first: any = program.body.find(statement => statement.type !== "EmptyStatement");
    const call = first?.type === "ExpressionStatement" && first.expression?.type === "AwaitExpression" && first.expression.argument;
    const method = call?.type === "CallExpression" && !call.optional && call.callee;
    const target = call?.arguments?.[0];
    if (method?.type !== "MemberExpression" || method.optional || method.computed || method.object?.name !== "page"
      || method.property?.name !== "goto" || target?.type !== "Literal" || typeof target.value !== "string") return false;
    if (target.value.includes("@") && !usesExpressionParameterBindings(step.automation_code)) return false;
    return new URL(resolveNavigationTarget(target.value, envelope)).href === new URL(baseUrl).href;
  } catch { return false; }
};

export const createWebRunSession = (envelope: EngineRunEnvelope, capturedValues: Record<string, string> = {}): EngineWebRunSession => {
  const ownerCaseId = envelope.hellotest_test_case_id || null;
  let repositoryCaseId = ownerCaseId;
  const session = createWebSession(envelope, (target, context) => resolveObjectRepositoryLocatorCandidates(envelope, target, repositoryCaseId, context));
  const context = buildInitialContext(envelope, capturedValues);
  let stopped = false;
  let recoveryDeadline = 0;
  const runCaptureWarnings: string[] = [];

  return {
    provider: session.provider,
    context,
    start: async (firstPendingStep) => {
      stopped = false;
      recoveryDeadline = Date.now() + Math.max(1_000, envelope.run_timeout_seconds * 1_000);
      await session.start();
      const baseUrl = normalizeText(envelope.environment?.base_url || null);
      if (baseUrl) {
        const first = firstPendingStep === undefined
          ? [...(envelope.steps || [])].sort((left, right) => Number(left.order || 0) - Number(right.order || 0))
            .find(step => !automationStepOptions(step).skip)
          : firstPendingStep;
        const startsWithNavigation = session.provider === "playwright" && (envelope.session_policy?.web?.mode ?? "new") === "new"
          && !envelope.hooks?.some(hook => hook.phase === "pre" && hook.steps.some(step => !automationStepOptions(step).skip))
          && opensEnvironmentAtEntry(first, baseUrl, envelope);
        // Codegen and Recorder already own a leading navigation to this URL.
        // Let that saved action load the page once and report its own timing.
        if (!startsWithNavigation) await session.goto(baseUrl);
      }
    },
    stop: async (finalStatus?: EngineStepOutcomeStatus) => {
      stopped = true;
      const artifacts = await session.stop(finalStatus);
      return { ...artifacts, capture_warnings: [...(artifacts.capture_warnings || []), ...runCaptureWarnings].slice(-100) };
    },
    runStep: async (inputStep: EngineRunStep) => {
      const options = automationStepOptions(inputStep);
      const restoreStepTimeout = await session.setStepTimeout?.(options.timeoutMs);
      repositoryCaseId = inputStep.source_case_id || ownerCaseId;
      try {
      // A caller changing an in-memory draft cannot replace the source whose
      // first attempt and retry eligibility belong to this execution.
      const step = { ...inputStep };
      const stepContext = buildInitialContext(envelope, context.capturedValues, step);
      const captures: Record<string, string> = {};
      const lineResults: AutomationLineResult[] = [];
      let recoveryAttempted = false;
      let recoverySucceeded = false;
      let recoveryBlockedReason: AutomationRecoveryReason | undefined;
      let retryLimit: number | undefined;
      let retriesPerformed = 0;
      let finalError: Error | null = null;
      let firstFailureReport: HelloTestWebFailureReport | undefined;
      let failurePageObservation: Promise<HelloTestWebFailureReport["page"]> | undefined;
      const diagnosticsMarker = session.markDiagnostics();
      const startedAtMs = Date.now();
      const captureWarnings: string[] = [];
      const captureEvidence = async (status: 'passed' | 'failed', suffix: string) => {
        if (!shouldCaptureStepScreenshot(envelope.artifact_policy, status, status === 'failed' && options.screenshotOnFailure)) return undefined;
        try { return await session.screenshot(`${evidenceLabel}-${suffix}`); }
        catch {
          const warning = `Screenshot for step ${step.order} (${status}) could not be captured. The browser may have closed or evidence storage is unavailable.`;
          captureWarnings.push(warning);
          if (runCaptureWarnings.length < 100) runCaptureWarnings.push(warning);
          return undefined;
        }
      };
      const collectWebDetail = async (): Promise<WebStepDetail> => {
        const firstFailure = lineResults.find(result => result.status === "failed" && result.attempt === 1);
        const page = await failurePageObservation;
        if (firstFailureReport && page) firstFailureReport.page = page;
        return { ...await session.collectDiagnostics(diagnosticsMarker, captures, Math.max(Date.now() - startedAtMs, 0)), ...(captureWarnings.length ? { capture_warnings: [...captureWarnings] } : {}), ...(firstFailureReport ? { first_failure: firstFailureReport } : {}), recovery: {
          strategy: "read_only_assertion_retry",
          status: recoverySucceeded ? "recovered" : !finalError ? "not_needed" : retriesPerformed ? "failed" : "blocked",
          attempts: retriesPerformed + 1,
          source_changed: false,
          ...(recoveryBlockedReason ? { reason: recoveryBlockedReason } : recoverySucceeded ? { reason: "read_only_assertion_timeout" as const } : {}),
          ...(retryLimit !== undefined ? { retry_limit: retryLimit } : {}),
          ...(finalError ? { first_failure_attempt: 1 as const } : {}),
          ...(firstFailure ? { first_failure_line: firstFailure.line } : {})
        } };
      };
      const evidenceLabel = `step-${step.order}-${createHash('sha256').update(step.id).digest('hex').slice(0,12)}`;

      try {
        await executeStepAttempt(session, { step, context: stepContext, envelope, lineResults, attempt: 1 }, captures);
        for (const [key, value] of Object.entries(captures)) registerContextValue(context, key, value);

        const evidence = await captureEvidence('passed', 'passed');
        return {
          status: "passed",
          note: buildStepNote({
            step,
            provider: session.provider,
            captures,
            recoveryAttempted,
            recoverySucceeded
          }),
          captures,
          web_detail: await collectWebDetail(),
          line_results: lineResults,
          evidence,
          recovery_attempted: recoveryAttempted,
          recovery_succeeded: recoverySucceeded
        };
      } catch (error) {
        finalError = error instanceof Error ? error : new Error(String(error || "Web automation step failed"));
        const trace = lineResults.find(result => result.status === "failed" && result.attempt === 1);
        // Begin observing before a retry, without making its dispatch wait on diagnostics.
        failurePageObservation = session.observeFailure?.(recoveryDeadline, () => stopped).catch(() => undefined);
        firstFailureReport = { schema: "web-failure-report/1", code: classifyWebFailure(finalError),
          ...(trace ? { line: trace.line, operation_duration_ms: trace.duration_ms } : {}) };
      }

      let completedRetries = 0;
      let recoverySource: string | null = null;
      try { recoverySource = normalizeAutomationSource(step.automation_code || ""); } catch { /* Invalid source never authorizes replay. */ }
      const baseTimeouts = resolveTimeoutPolicy(envelope);
      const timeouts = options.timeoutMs ? { ...baseTimeouts, action: options.timeoutMs, assertion: options.timeoutMs, navigation: options.timeoutMs } : baseTimeouts;
      const decideRecovery = (completed: number, waitMs: number) => automationRecoveryDecision({ source: recoverySource, error: finalError,
        requestedAttempts: envelope.max_repair_attempts || 0, completedRetries: completed,
        assertionTimeoutMs: timeouts.assertion, recoveryWaitMs: waitMs,
        remainingMs: recoveryDeadline - Date.now(), stopped });
      for (;;) {
        const decision = decideRecovery(completedRetries, timeouts.recoveryWait);
        retryLimit = decision.limit;
        if (!decision.retry) { recoveryBlockedReason = decision.reason; break; }
        recoveryAttempted = true;
        completedRetries++;

        try {
          await session.startRetryTrace?.();
          await session.waitForTimeout(decision.delay_ms);
          // Trace startup or the event loop can consume the reserved time.
          // Recheck the actual run state after the delay before another read.
          const dispatch = decideRecovery(completedRetries - 1, 0);
          if (!dispatch.retry) { recoveryBlockedReason = dispatch.reason; break; }
          retriesPerformed++;
          await executeStepAttempt(session, { step, context: stepContext, envelope, lineResults, attempt: completedRetries + 1 }, captures);
          for (const [key, value] of Object.entries(captures)) registerContextValue(context, key, value);
          recoverySucceeded = true;

          const evidence = await captureEvidence('passed', 'recovered');
          return {
            status: "passed",
            note: buildStepNote({
              step,
              provider: session.provider,
              captures,
              recoveryAttempted,
              recoverySucceeded
            }),
            captures,
            web_detail: await collectWebDetail(),
            line_results: lineResults,
            evidence,
            recovery_attempted: recoveryAttempted,
            recovery_succeeded: recoverySucceeded
          };
        } catch (error) {
          finalError = error instanceof Error ? error : new Error(String(error || "Web automation recovery failed"));
        }
      }

      const evidence = await captureEvidence('failed', 'failed');
      return {
        status: "failed",
        note: buildStepNote({
          step,
          provider: session.provider,
          captures,
          recoveryAttempted,
          recoverySucceeded,
          recoveryBlockedReason,
          error: finalError
        }),
        captures,
        web_detail: await collectWebDetail(),
        line_results: lineResults,
        evidence,
        recovery_attempted: recoveryAttempted,
        recovery_succeeded: recoverySucceeded
      };
      } finally {
        repositoryCaseId = ownerCaseId;
        await restoreStepTimeout?.();
      }
    }
  };
};
