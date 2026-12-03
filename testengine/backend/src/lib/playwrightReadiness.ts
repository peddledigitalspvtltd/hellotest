import type { Frame, Page, Request } from "playwright";
import type { HelloTestWebReadinessWait } from "../contracts/hellotest.js";

const MAX_ACTION_PROBE_MS = 500;
const ACTIVE_NETWORK_QUIET_MS = 50;
const busyApplication = ':root[aria-busy="true"], body[aria-busy="true"], main[aria-busy="true"], [role="main"][aria-busy="true"]';
const relevantRequests = new Set(["document", "fetch", "xhr"]);

export type PlaywrightReadinessWait = {
  state: "domcontentloaded" | "application_busy" | "application_requests";
  status: "ready" | "timed_out" | "skipped";
  timeout_ms: number;
  duration_ms: number;
  timestamp: string;
  scope?: "iframe";
  message?: string;
};

export type ReportReadiness = (wait: HelloTestWebReadinessWait) => void;

/** Observe an existing condition without changing its timeout or adding a second probe. */
export async function observeReadiness<T>(
  state: HelloTestWebReadinessWait["state"],
  timeoutMs: number,
  operation: () => Promise<T>,
  report?: ReportReadiness,
  scope?: HelloTestWebReadinessWait["scope"]
): Promise<T> {
  if (!report) return operation();
  const started = Date.now();
  let status: HelloTestWebReadinessWait["status"] = "ready";
  try {
    return await operation();
  } catch (error) {
    status = error instanceof Error && (error.name === "TimeoutError" || /\b(?:timeout|timed out)\b/i.test(error.message))
      ? "timed_out" : "failed";
    throw error;
  } finally {
    report({ state, status, timeout_ms: timeoutMs, duration_ms: Date.now() - started,
      timestamp: new Date().toISOString(), ...(scope && { scope }) });
  }
}

type Check = NonNullable<HelloTestWebReadinessWait["checks"]>[number];
const attachmentCheck: Check[] = ["attached"];
const pointerChecks: Check[] = ["attached", "visible", "stable", "receives_events"];
const enabledPointerChecks: Check[] = [...pointerChecks, "enabled"];
const editChecks: Check[] = ["attached", "visible", "enabled", "editable"];
const actionChecks = new Map<string, Check[]>([
  ...["click", "dblclick", "tap"].map(name => [name, enabledPointerChecks] as const),
  ...["hover", "dragAndDrop", "dragTo"].map(name => [name, pointerChecks] as const),
  ["fill", editChecks], ["clear", editChecks],
  ["selectOption", ["attached", "visible", "enabled"]],
  ["selectText", ["attached", "visible"]],
  ["scrollIntoViewIfNeeded", ["attached", "stable"]],
  ...["check", "uncheck", "setChecked", "focus", "blur", "press", "type", "pressSequentially", "setInputFiles", "dispatchEvent"]
    .map(name => [name, attachmentCheck] as const)
]);

export function nativeActionReadiness(name: string, settings: unknown, timeoutMs: number,
  report?: ReportReadiness, scope?: HelloTestWebReadinessWait["scope"]) {
  const checks = actionChecks.get(name);
  const authored = settings as { force?: boolean; timeout?: number } | undefined;
  if (!report || !checks || authored?.force) return;
  const started = Date.now();
  // Playwright reports readiness through the action itself. A second actionability
  // round can scroll the target or race with the action on a re-render.
  return (status: "ready" | "timed_out") => report({ state: "actionability", status,
    ...(status === "ready" && { checks }), timeout_ms: authored?.timeout ?? timeoutMs,
    duration_ms: Date.now() - started, timestamp: new Date().toISOString(), ...(scope && { scope }),
    message: status === "ready" ? "Checks completed during the Playwright action."
      : "Playwright did not complete the action within its timeout. Review the step error for details." });
}

/** Advisory application readiness. Native locators and authored waits still
 * control actionability, assertions, and the result of each instruction. */
export function createPlaywrightReadiness(page: Page, settings: {
  domTimeoutMs: number;
  networkTimeoutMs: number;
  onWait?: (wait: PlaywrightReadinessWait) => void;
}) {
  const requests = new Map<Request, number>();
  const observers = new Set<() => void>();
  const frameVersions = new WeakMap<Frame, number>();
  const observedFrames = new WeakMap<Frame, number>();
  let documentVersion = 0;
  let observedDocument = -1;
  let trafficVersion = 0;
  let observedTraffic = 0;
  let disposed = false;
  let beforeActionProbe: Promise<void> | undefined;

  const notify = () => { for (const observer of observers) observer(); };
  const requested = (request: Request) => {
    if (!relevantRequests.has(request.resourceType())) return;
    requests.set(request, ++trafficVersion);
    notify();
  };
  const finished = (request: Request) => { if (requests.delete(request)) notify(); };
  const navigated = (frame: Frame) => {
    if (frame === page.mainFrame()) documentVersion++;
    else frameVersions.set(frame, (frameVersions.get(frame) ?? 0) + 1);
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    page.off("request", requested);
    page.off("requestfinished", finished);
    page.off("requestfailed", finished);
    page.off("framenavigated", navigated);
    page.off("close", dispose);
    page.off("crash", dispose);
    requests.clear();
    notify();
  };
  page.on("request", requested);
  page.on("requestfinished", finished);
  page.on("requestfailed", finished);
  page.on("framenavigated", navigated);
  page.on("close", dispose);
  page.on("crash", dispose);

  const report = (state: PlaywrightReadinessWait["state"], status: PlaywrightReadinessWait["status"], timeoutMs: number, started: number, message?: string, scope?: "iframe") =>
    settings.onWait?.({ state, status, timeout_ms: timeoutMs, duration_ms: Date.now() - started,
      timestamp: new Date().toISOString(), ...(message ? { message } : {}), ...(scope ? { scope } : {}) });

  async function waitForDocument(timeoutMs: number) {
    const started = Date.now();
    const seenDocument = documentVersion;
    if (seenDocument === observedDocument) return;
    if (timeoutMs <= 0) {
      report("domcontentloaded", "skipped", 0, started);
      return;
    }
    try {
      await page.waitForLoadState("domcontentloaded", { timeout: timeoutMs });
      observedDocument = seenDocument;
      report("domcontentloaded", "ready", timeoutMs, started);
    } catch {
      report("domcontentloaded", "timed_out", timeoutMs, started, "Automatic page readiness did not settle within its allowance.");
    }
  }

  function hasActiveTraffic(since: number) {
    for (const version of requests.values()) if (version > since) return true;
    return false;
  }

  function quietNetwork(timeoutMs: number, since: number) {
    return new Promise<boolean>(resolve => {
      let quiet: ReturnType<typeof setTimeout> | undefined;
      const finish = (settled: boolean) => {
        clearTimeout(timer);
        clearTimeout(quiet);
        observers.delete(check);
        resolve(settled);
      };
      const check = () => {
        clearTimeout(quiet);
        if (disposed) finish(false);
        else if (!hasActiveTraffic(since)) quiet = setTimeout(() => finish(true), ACTIVE_NETWORK_QUIET_MS);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      observers.add(check);
      check();
    });
  }

  async function waitForApplicationRequests(timeoutMs: number) {
    if (disposed || timeoutMs <= 0 || !hasActiveTraffic(observedTraffic)) return;
    const started = Date.now();
    // Only fresh document, fetch and XHR requests count. An asset or a
    // connection already given its allowance cannot gate the next action.
    const settled = await quietNetwork(timeoutMs, observedTraffic);
    observedTraffic = trafficVersion;
    report("application_requests", settled ? "ready" : "timed_out", timeoutMs, started,
      settled ? undefined : "Application requests did not settle within their allowance. The instruction continued.");
  }

  async function waitForApplicationShell(timeoutMs: number, target: Page | Frame = page) {
    const started = Date.now();
    const scope = target === page ? undefined : "iframe";
    try {
      // This uses an application-provided readiness signal. A missing marker
      // returns immediately, and a permanently busy page still gets its action.
      await target.locator(busyApplication).first().waitFor({ state: "detached", timeout: timeoutMs });
      if (Date.now() - started >= ACTIVE_NETWORK_QUIET_MS) report("application_busy", "ready", timeoutMs, started, undefined, scope);
    } catch {
      report("application_busy", "timed_out", timeoutMs, started, "The application reported that it was still loading. The instruction continued.", scope);
    }
  }

  async function afterNavigation(timeoutMsRemaining = Number.POSITIVE_INFINITY) {
    if (disposed || page.isClosed()) return;
    const deadline = Date.now() + timeoutMsRemaining;
    await waitForDocument(Math.min(settings.domTimeoutMs, deadline - Date.now()));
    await waitForApplicationRequests(Math.min(settings.networkTimeoutMs, deadline - Date.now()));
  }

  async function beforeAction(timeoutMs?: number) {
    if (disposed || page.isClosed()) return;
    const budget = timeoutMs && timeoutMs > 0 ? Math.min(MAX_ACTION_PROBE_MS, Math.floor(timeoutMs / 4)) : MAX_ACTION_PROBE_MS;
    if (budget <= 0) return;
    if (beforeActionProbe) return beforeActionProbe;
    const domEnabled = settings.domTimeoutMs > 0;
    if (!domEnabled && !(settings.networkTimeoutMs > 0 && hasActiveTraffic(observedTraffic))) return;

    const probe = (async () => {
      const deadline = Date.now() + budget;
      if (domEnabled) await waitForDocument(Math.min(settings.domTimeoutMs, budget));
      const remaining = deadline - Date.now();
      if (disposed || remaining <= 0) return;
      const networkBudget = Math.min(settings.networkTimeoutMs, remaining);
      const domBudget = Math.min(settings.domTimeoutMs, remaining);
      const tasks = [];
      if (domBudget > 0) tasks.push(waitForApplicationShell(domBudget));
      tasks.push(waitForApplicationRequests(networkBudget));
      await Promise.all(tasks);
    })();
    beforeActionProbe = probe;
    try { await probe; }
    finally { if (beforeActionProbe === probe) beforeActionProbe = undefined; }
  }

  async function beforeFrameAction(frame: Frame, timeoutMs: number) {
    const budget = Math.min(settings.domTimeoutMs, MAX_ACTION_PROBE_MS, Math.floor(timeoutMs / 4));
    if (budget <= 0 || disposed || frame.isDetached()) return;
    const started = Date.now(), version = frameVersions.get(frame) ?? 0;
    if (observedFrames.get(frame) !== version) {
      try {
        await frame.waitForLoadState("domcontentloaded", { timeout: budget });
        observedFrames.set(frame, version);
        report("domcontentloaded", "ready", budget, started, undefined, "iframe");
      } catch {
        report("domcontentloaded", "timed_out", budget, started, "Embedded document readiness did not settle within its allowance.", "iframe");
      }
    }
    const remaining = budget - (Date.now() - started);
    if (remaining > 0 && !disposed && !frame.isDetached()) await waitForApplicationShell(remaining, frame);
  }

  return { beforeAction, beforeFrameAction, afterNavigation, dispose };
}
