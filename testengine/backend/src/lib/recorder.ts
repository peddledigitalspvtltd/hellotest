import { repositoryFrameLocator, resolveRepositoryLocator, splitRepositoryFrameLocator } from "./repositoryLocator.js";
import { createPlaywrightCodeBindings } from "./playwrightBindings.js";
import { countCapturedLocatorMatches, normalizeCapturedCodegenLocator, validateInspectionLocatorCandidates } from "./inspectionLocatorCandidates.js";
import { recorderLocatorCandidateScript, type CapturedLocatorCandidate } from "./recorderLocatorCandidates.js";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { clearTimeout as clearEvidenceTimeout, setTimeout as setEvidenceTimeout } from "node:timers";
import { chromium, type BrowserContext, type Frame, type Locator, type Page, type Request } from "playwright";
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from "fastify";
import { constantTimeSecretMatches, extractTestEngineSecrets, resolveTestEngineSharedSecret } from "./testEngineSecurity.js";
import { assertRemoteInspectionUrl, InspectionTargetError } from "./inspectionSecurity.js";
import { createInspectionProxy } from "./inspectionProxy.js";

type RecorderAction = {
  index: number;
  type:
    | "click"
    | "dblclick"
    | "rightclick"
    | "fill"
    | "change"
    | "upload"
    | "select"
    | "check"
    | "uncheck"
    | "submit"
    | "navigation"
    | "press"
    | "tab"
    | "scroll"
    | "drag"
    | "drop";
  locator?: string | null;
  locator_alternatives?: string[];
  locator_verification?: "capture-dom" | "playwright";
  locator_origin?: "playwright-codegen";
  text?: string | null;
  value?: string | null;
  private_input?: boolean;
  url?: string | null;
  page_id?: string | null;
  opener_page_id?: string | null;
  page_title?: string | null;
  frame_scope?: "main" | "child";
  frame_url?: string | null;
  frame_path?: string[];
  unverified_target?: boolean;
  click_count?: number | null;
  remote_input_id?: string | null;
  keyboard_activation_id?: string | null;
  x?: number | null;
  y?: number | null;
  source?: "page-recorder" | "remote-control" | "browser";
  timestamp: string;
};

type RecorderNetworkEntry = {
  index: number;
  method: string;
  url: string;
  status: number | null;
  resource_type: string;
  request_body: string | null;
  response_body_sample: string | null;
  content_type: string | null;
  page_id?: string | null;
  page_title?: string | null;
  timestamp: string;
};

type RecorderSession = {
  id: string;
  purpose: "automation-recording" | "repository-inspect" | null;
  status: "running" | "stopped" | "failed";
  paused: boolean;
  started_at: string;
  stopped_at: string | null;
  start_url: string | null;
  user_data_dir: string;
  live_token: string;
  remote_inspection?: boolean;
  inspection_proxy?: Awaited<ReturnType<typeof createInspectionProxy>> | null;
  display_mode: "browser-live-view" | "local-browser-with-live-view";
  active_page_id?: string | null;
  last_activity_at: string;
  context: BrowserContext;
  actions: RecorderAction[];
  network: RecorderNetworkEntry[];
  error: string | null;
  capture: {
    actions: boolean;
    network: boolean;
    duplicate_typing_suppression: boolean;
    injection: string;
    extension_ready: boolean;
    remote_control: boolean;
    screenshot_stream: boolean;
    screencast_stream: boolean;
  };
};

type RecorderElementRect = { x: number; y: number; width: number; height: number };

type RecorderInspectElement = {
  selection_token?: string;
  friendly_name: string;
  html_tag: string;
  role: string;
  locator: string;
  locator_kind: string;
  dom_structure: string;
  ancestor_dom: string | null;
  locator_candidates: CapturedLocatorCandidate[];
  text: string | null;
  rect?: RecorderElementRect | null;
  ancestor_rect?: RecorderElementRect | null;
};

type RecorderInspectSelectionResult = {
  element: RecorderInspectElement;
  element_screenshot_url: string | null;
  ancestor_screenshot_url: string | null;
};

type RecorderInspectResult = {
  captured_at: string;
  page_id: string | null;
  repository_page_scope?: "popup";
  repository_page_url?: string;
  observed_route_sha256?: string;
  page_title: string | null;
  page_url: string | null;
  screen_dom: string | null;
  accessibility_tree: string | null;
  screen_fingerprint: string | null;
  screen_screenshot_url: string | null;
  element_screenshot_url: string | null;
  ancestor_screenshot_url: string | null;
  element: RecorderInspectElement;
  selections?: RecorderInspectSelectionResult[];
};

type RecorderLocatorValidation = {
  locator: string;
  name: string | null;
  match_count: number;
  is_unique: boolean;
  validation_status: "unique" | "missing" | "ambiguous" | "invalid";
  warning: string | null;
  dom_structure: string | null;
  ancestor_dom: string | null;
  element_screenshot_url: string | null;
  error: string | null;
};

const sessions = new Map<string, RecorderSession>();
let inspectionSessionsStarting = 0;
const inspectResults = new Map<string, RecorderInspectResult>();
const REPOSITORY_HIGHLIGHT_DURATION_MS = 3_000;
const REPOSITORY_VALIDATION_FIELD_LIMIT = 80;
const RECORDER_ACTION_TYPES = new Set<RecorderAction["type"]>([
  "click",
  "dblclick",
  "rightclick",
  "fill",
  "change",
  "upload",
  "select",
  "check",
  "uncheck",
  "submit",
  "navigation",
  "press",
  "tab",
  "scroll",
  "drag",
  "drop"
]);
const MAX_ACTIONS = Math.max(200, Number.parseInt(process.env.RECORDER_MAX_ACTIONS || "1000", 10));
const MAX_NETWORK = Math.max(200, Number.parseInt(process.env.RECORDER_MAX_NETWORK || "1000", 10));
const BODY_SAMPLE_LIMIT = Math.max(2000, Number.parseInt(process.env.RECORDER_BODY_SAMPLE_LIMIT || "12000", 10));
const REMOTE_TEXT_LIMIT = Math.max(1, Number.parseInt(process.env.RECORDER_REMOTE_TEXT_LIMIT || "500", 10));
const VIEWPORT_WIDTH = Math.max(640, Number.parseInt(process.env.RECORDER_VIEWPORT_WIDTH || "1365", 10));
const VIEWPORT_HEIGHT = Math.max(480, Number.parseInt(process.env.RECORDER_VIEWPORT_HEIGHT || "768", 10));
const SCREENCAST_QUALITY = Math.max(20, Math.min(85, Number.parseInt(process.env.RECORDER_SCREENCAST_QUALITY || "45", 10)));
const SCREENCAST_EVERY_NTH_FRAME = Math.max(1, Math.min(6, Number.parseInt(process.env.RECORDER_SCREENCAST_EVERY_NTH_FRAME || "1", 10)));
const RECORDER_ORPHAN_TTL_MS = Math.max(60_000, Number.parseInt(process.env.RECORDER_ORPHAN_TTL_MS || String(3 * 60_000), 10));
const RECORDER_CLEANUP_INTERVAL_MS = Math.max(15_000, Number.parseInt(process.env.RECORDER_CLEANUP_INTERVAL_MS || "30000", 10));
const recorderPageIds = new WeakMap<Page, string>();
const recorderActionFrames = new WeakMap<RecorderAction, Frame>();
const recorderActionTokens = new WeakMap<RecorderAction, string>();
const recorderCaptureIdentities = new WeakMap<RecorderAction, string>();
const pendingRecorderEvidence = new WeakMap<RecorderSession, Set<Promise<unknown>>>();
const recorderAttachedPages = new WeakSet<Page>();

const LIVE_VIEW_HTML_CACHE_SECONDS = 0;

const normalizeText = (value: unknown): string | null => {
  if (typeof value !== "string") {
    return null;
  }

  const normalized = value.trim();
  return normalized || null;
};

const normalizeUrl = (value: unknown): string | null => {
  const normalized = normalizeText(value);

  if (!normalized) {
    return null;
  }

  try {
    return new URL(normalized).toString();
  } catch {
    return null;
  }
};

const normalizePositiveNumber = (value: unknown): number | null => {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : null;
};

const resolveHeadlessMode = () => process.env.RECORDER_HEADLESS !== "false";

const buildLiveViewPath = (session: Pick<RecorderSession, "id" | "live_token">) =>
  `/api/v1/recorder/sessions/${encodeURIComponent(session.id)}/live?token=${encodeURIComponent(session.live_token)}`;

const buildBrowserUnavailableResponse = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error || "Unable to start recorder session");
  const lowerMessage = message.toLowerCase();

  if (lowerMessage.includes("executable doesn't exist") || lowerMessage.includes("please run the following command")) {
    return {
      code: "RECORDER_BROWSER_UNAVAILABLE",
      message: "The Test Engine could not find its managed Chromium browser. Run the Playwright Test Engine container or install the Playwright browsers on the engine host; HelloTest frontend users do not need Chrome or Playwright locally.",
      detail: message
    };
  }

  if (lowerMessage.includes("headed browser") || lowerMessage.includes("xserver") || lowerMessage.includes("display")) {
    return {
      code: "RECORDER_DISPLAY_UNAVAILABLE",
      message: "The Test Engine cannot open a physical browser window on this host. Keep RECORDER_HEADLESS enabled and use the HelloTest live recorder view from the frontend.",
      detail: message
    };
  }

  return {
    code: "RECORDER_START_FAILED",
    message,
    detail: message
  };
};

const clip = (value: unknown, limit = BODY_SAMPLE_LIMIT): string | null => {
  const normalized = normalizeText(typeof value === "string" ? value : value === undefined || value === null ? "" : String(value));

  if (!normalized) {
    return null;
  }

  return normalized.length > limit ? `${normalized.slice(0, limit)}...` : normalized;
};

const clipRawText = (value: unknown, limit: number): string => {
  if (value === undefined || value === null) {
    return "";
  }

  const text = typeof value === "string" ? value : String(value);
  return text.length > limit ? text.slice(0, limit) : text;
};

const sanitizeHeaders = (headers: Record<string, string>): Record<string, string> => {
  const sanitized: Record<string, string> = {};

  Object.entries(headers || {}).forEach(([key, value]) => {
    const normalizedKey = key.toLowerCase();
    sanitized[key] = ["authorization", "cookie", "set-cookie", "x-api-key"].includes(normalizedKey) ? "[redacted]" : value;
  });

  return sanitized;
};

const isUsefulNetworkRequest = (request: Request) => {
  const resourceType = request.resourceType();

  if (resourceType === "fetch" || resourceType === "xhr") {
    return true;
  }

  try {
    const parsed = new URL(request.url());
    return /\/api(\/|$)/i.test(parsed.pathname);
  } catch {
    return false;
  }
};

const pushBounded = <T>(items: T[], item: T, max: number) => {
  items.push(item);

  if (items.length > max) {
    items.splice(0, items.length - max);
  }
};

const touchSession = (session: RecorderSession) => {
  session.last_activity_at = new Date().toISOString();
};

export const pushRecorderAction = (
  session: RecorderSession,
  action: Omit<RecorderAction, "index" | "timestamp"> & Partial<Pick<RecorderAction, "index" | "timestamp">>,
  frame?: Frame,
  captureIdentity?: string
): RecorderAction | null => {
  if (session.paused) {
    return null;
  }

  const actionType = String(action.type || "").toLowerCase();
  const actionLocator = normalizeText(action.locator);
  const actionPageId = normalizeText(action.page_id);
  const actionTimestamp = action.timestamp || new Date().toISOString();

  if ((actionType === "fill" || actionType === "change" || actionType === "upload" || actionType === "select" || actionType === "check" || actionType === "uncheck") && (actionLocator || captureIdentity)) {
    // Collapse a typing burst only while it remains the latest action. Crossing a
    // click/navigation boundary changes the recorded workflow and loses evidence.
    const candidate = session.actions.at(-1);
    const recentEditableAction = candidate && (() => {
      const candidateType = String(candidate.type || "").toLowerCase();
      const candidateTime = Date.parse(candidate.timestamp || "");
      const nextTime = Date.parse(actionTimestamp);

      return (candidateType === "fill" || candidateType === "change" || candidateType === "upload" || candidateType === "select" || candidateType === "check" || candidateType === "uncheck")
        && (captureIdentity ? recorderCaptureIdentities.get(candidate) === captureIdentity : candidate.locator === actionLocator)
        && candidate.page_id === actionPageId
        && candidate.frame_scope === action.frame_scope && recorderActionFrames.get(candidate) === frame
        && Number.isFinite(candidateTime) && Number.isFinite(nextTime) && nextTime >= candidateTime && nextTime - candidateTime <= 12_000;
    })() ? candidate : null;

    if (recentEditableAction) {
      recentEditableAction.type = action.type;
      recentEditableAction.locator = actionLocator;
      recentEditableAction.text = action.text ?? recentEditableAction.text;
      recentEditableAction.value = action.value ?? recentEditableAction.value;
      if (action.private_input) recentEditableAction.private_input = true;
      recentEditableAction.url = action.url ?? recentEditableAction.url;
      recentEditableAction.page_id = action.page_id ?? recentEditableAction.page_id;
      recentEditableAction.page_title = action.page_title ?? recentEditableAction.page_title;
      recentEditableAction.timestamp = actionTimestamp;
      return recentEditableAction;
    }
  }

  const entry: RecorderAction = {
    index: (session.actions.at(-1)?.index || 0) + 1,
    type: action.type,
    locator: action.locator ?? null,
    text: action.text ?? null,
    value: action.value ?? null,
    ...(action.private_input ? { private_input: true } : {}),
    url: action.url ?? null,
    page_id: action.page_id ?? null,
    page_title: action.page_title ?? null,
    ...(action.opener_page_id ? { opener_page_id: action.opener_page_id } : {}),
    frame_scope: action.frame_scope,
    frame_url: action.frame_url ?? null,
    ...(action.frame_path ? { frame_path: action.frame_path } : {}),
    ...(action.unverified_target ? { unverified_target: true } : {}),
    click_count: action.click_count ?? null,
    remote_input_id: action.remote_input_id ?? null,
    keyboard_activation_id: action.keyboard_activation_id ?? null,
    x: action.x ?? null,
    y: action.y ?? null,
    source: action.source,
    timestamp: actionTimestamp
  };

  if (frame) recorderActionFrames.set(entry, frame);
  if (captureIdentity) recorderCaptureIdentities.set(entry, captureIdentity);
  pushBounded(session.actions, entry, MAX_ACTIONS);
  return entry;
};

const getRecorderPageId = (page: Page | null | undefined) => {
  if (!page) {
    return null;
  }

  let pageId = recorderPageIds.get(page);

  if (!pageId) {
    pageId = `tab-${randomUUID().slice(0, 8)}`;
    recorderPageIds.set(page, pageId);
  }

  return pageId;
};

const resolvePageTitle = async (page: Page | null | undefined) => {
  if (!page || page.isClosed()) {
    return null;
  }

  return normalizeText(await page.title().catch(() => ""));
};

const resolveRequestPage = (request: Request) => {
  try {
    return request.frame().page();
  } catch {
    return null;
  }
};

const serializeSession = (session: RecorderSession, options: { includeLiveViewPath?: boolean } = {}) => ({
  id: session.id,
  purpose: session.purpose,
  status: session.status,
  paused: session.paused,
  started_at: session.started_at,
  stopped_at: session.stopped_at,
  last_activity_at: session.last_activity_at,
  start_url: session.start_url,
  display_mode: session.display_mode,
  live_view_path: options.includeLiveViewPath ? buildLiveViewPath(session) : null,
  action_count: session.actions.length,
  network_count: session.network.length,
  actions: session.actions,
  network: session.network,
  capture: session.capture,
  error: session.error
});

export const recorderInitScript = `
(() => {
  if (window.__hellotestRecorderDocument === document) return;
  window.__hellotestRecorderDocument = document;

  ${recorderLocatorCandidateScript}
  const originalEventElement = event => event.composedPath?.().find(node => node?.nodeType === Node.ELEMENT_NODE) || event.target;
  const clickControl = "button,a[href],input,select,textarea,label,summary,[contenteditable=true],[role=button],[role=link],[role=option],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=combobox],[role=switch],[role=checkbox],[role=radio],[role=tab],[role=slider],[aria-haspopup]";
  const clickableTarget = (element) => {
    let contract;
    for (let current = element; current?.nodeType === Node.ELEMENT_NODE; current = composedParent(current)) {
      if (current.matches?.(clickControl)) return current;
      if (!contract && testAttributes.some(attribute => current.hasAttribute?.(attribute))) contract = current;
    }
    return contract || element;
  };
  window.__hellotestRecorderLocatorFor = locatorFor;
  window.__hellotestRecorderClickableTargetFor = clickableTarget;
  window.__hellotestRecorderVisibleTextFor = visibleText;
  window.__hellotestRecorderLocatorCandidates = collectLocatorCandidates;
  window.__hellotestRecorderQueryRoots = queryRoots;
  window.__hellotestRecorderFrameOwnerCandidates = frameOwnerCandidates;
  const pendingEmissions = new Set();
  const actionTargets = new Map();
  const captureIdentities = new WeakMap();
  // The same Frame can survive a document navigation. A new document's first
  // click must never occupy a previous document's pending proof token.
  const actionTargetEpoch = window.crypto?.randomUUID?.() || Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
  let actionTargetSequence = 0;
  let captureIdentitySequence = 0;
  window.__hellotestRecorderActionTarget = token => actionTargets.get(token);
  const emit = (event, target) => {
    if (typeof window.__hellotestRecorderEmit === "function") {
      const candidates = target ? collectLocatorCandidates(target).slice(0, 12) : [];
      const token = candidates.length && actionTargets.size < 120 ? actionTargetEpoch + ":" + (++actionTargetSequence) : null;
      if (target?.nodeType === Node.ELEMENT_NODE && !captureIdentities.has(target)) captureIdentities.set(target, actionTargetEpoch + ":" + (++captureIdentitySequence));
      if (token) actionTargets.set(token, target);
      const pending = window.__hellotestRecorderEmit({
        ...event,
        ...(target ? { locator: candidates[0]?.locator || null } : {}),
        ...(target && target.nodeType === Node.ELEMENT_NODE && !["body", "html", "canvas"].includes(tagOf(target)) ? { semantic_target: true } : {}),
        ...(candidates.length ? { locator_candidates: candidates.map(({ locator, strategy }) => ({ locator, strategy })) } : {}),
        ...(token ? { target_token: token } : {}),
        ...(captureIdentities.has(target) ? { capture_identity: captureIdentities.get(target) } : {}),
        source: "page-recorder",
        remote_input_id: window.__hellotestRecorderRemoteInputId || null,
        url: window.location.href,
        timestamp: new Date().toISOString()
      }).catch(() => {});
      pendingEmissions.add(pending);
      pending.finally(() => {
        pendingEmissions.delete(pending);
        if (token) actionTargets.delete(token);
      });
    }
  };
  const inputTimers = new Map();
  let scrollTimer = null;
  let keyboardActivation = null;
  let keyboardActivationTimer = null;
  let keyboardActivationSequence = 0;
  const keyboardActivationKeys = new Map();
  let pendingScroll = null;
  let scrollGesture = null;
  const isDocumentScroll = target => !!target && (target === document || target === document.documentElement || target === document.body);
  const flushScroll = () => {
    if (scrollTimer) clearTimeout(scrollTimer);
    scrollTimer = null;
    if (!pendingScroll) return;
    const { target, viewport, x, y } = pendingScroll;
    pendingScroll = null;
    emit({ type: "scroll", locator: viewport ? "viewport" : null, text: "Scroll",
      value: JSON.stringify({ x, y, target: viewport ? "viewport" : "element" }) }, viewport ? null : target);
  };
  const endScrollGesture = () => { flushScroll(); scrollGesture = null; };
  const lastInputValues = new WeakMap();
  const controlLabel = (target) => attr(target, "name") || attr(target, "placeholder") || attr(target, "aria-label") || visibleText(target);
  const selectedOptions = (target) => Array.from(target.selectedOptions || []).map((option) => ({
    value: String(option.value || ""),
    label: clean(option.label || option.textContent || option.value || "")
  }));
  const describeSelectValue = (target) => {
    const selected = selectedOptions(target);
    if (target.multiple) {
      return {
        value: JSON.stringify(selected.map((option) => option.value)),
        text: selected.map((option) => option.label || option.value).filter(Boolean).join(", ") || controlLabel(target)
      };
    }
    const first = selected[0];
    return {
      value: first ? first.value : String(target.value || ""),
      text: first ? first.label || first.value : controlLabel(target)
    };
  };
  const recordableInput = target => {
    const tag = String(target?.tagName || "").toLowerCase();
    const type = String(target?.type || "").toLowerCase();
    return tag === "select" || tag === "textarea" || tag === "input" && !["button", "hidden", "image", "reset", "submit"].includes(type);
  };
  const recordInput = (target, type) => {
    if (!recordableInput(target)) return;
    const tag = String(target.tagName || "").toLowerCase();
    const inputType = String(target.type || "").toLowerCase();
    if (inputType === "file") {
      const fileNames = Array.from(target.files || []).map((file) => file && file.name ? file.name : "").filter(Boolean).join(", ");
      const previous = lastInputValues.get(target);
      if (previous === fileNames) return;
      lastInputValues.set(target, fileNames);
      emit({
        type: "upload",
        text: controlLabel(target) || fileNames || "File upload",
        value: fileNames
      }, target);
      return;
    }
    if (tag === "select") {
      const selected = describeSelectValue(target);
      const previous = lastInputValues.get(target);
      if (previous === selected.value) return;
      lastInputValues.set(target, selected.value);
      emit({
        type: "select",
        text: selected.text || controlLabel(target),
        value: selected.value
      }, target);
      return;
    }
    if (inputType === "checkbox" || inputType === "radio") {
      const checked = Boolean(target.checked);
      const value = checked ? "true" : "false";
      const previous = lastInputValues.get(target);
      if (previous === value) return;
      lastInputValues.set(target, value);
      emit({
        type: checked ? "check" : "uncheck",
        text: controlLabel(target),
        value
      }, target);
      return;
    }
    const value = String(target.value || "");
    const previous = lastInputValues.get(target);
    if (previous === value) return;
    lastInputValues.set(target, value);
    const autocomplete = attr(target, "autocomplete").toLowerCase().split(/\\s+/);
    const privateInput = inputType === "password" || autocomplete.some(token => ["current-password", "new-password", "one-time-code"].includes(token));
    emit({
      type,
      text: controlLabel(target),
      value,
      ...(privateInput ? { private_input: true } : {})
    }, target);
  };

  const flushInputs = () => {
    endScrollGesture();
    for (const [target, timer] of inputTimers) {
      clearTimeout(timer);
      recordInput(target, "fill");
    }
    inputTimers.clear();
  };
  window.__hellotestRecorderFlush = async () => {
    flushInputs();
    if (keyboardActivationTimer) clearTimeout(keyboardActivationTimer);
    keyboardActivationTimer = null;
    keyboardActivation = null;
    keyboardActivationKeys.clear();
    await Promise.all([...pendingEmissions]);
  };

  document.addEventListener("click", (event) => {
    flushInputs();
    const target = clickableTarget(originalEventElement(event));
    emit({
      type: "click",
      text: visibleText(target),
      click_count: event.detail,
      x: event.clientX,
      y: event.clientY,
      keyboard_activation_id: event.detail === 0 ? keyboardActivation : null
    }, target);
  }, true);

  document.addEventListener("dblclick", (event) => {
    const target = clickableTarget(originalEventElement(event));
    emit({ type: "dblclick", text: visibleText(target), click_count: event.detail }, target);
  }, true);

  document.addEventListener("contextmenu", (event) => {
    const target = clickableTarget(originalEventElement(event));
    emit({ type: "rightclick", text: visibleText(target) }, target);
  }, true);

  document.addEventListener("input", (event) => {
    observeInteractionRoots(event);
    const target = originalEventElement(event);
    if (!recordableInput(target)) return;
    const existing = inputTimers.get(target);
    if (existing) clearTimeout(existing);
    inputTimers.set(target, setTimeout(() => { inputTimers.delete(target); recordInput(target, "fill"); }, 800));
  }, true);

  const change = (event) => {
    const target = originalEventElement(event);
    const timer = inputTimers.get(target);
    if (timer) clearTimeout(timer);
    inputTimers.delete(target);
    recordInput(target, "change");
  };
  document.addEventListener("change", change, true);

  document.addEventListener("blur", (event) => {
    const target = originalEventElement(event);
    const existing = inputTimers.get(target);
    if (!existing) return;
    clearTimeout(existing);
    inputTimers.delete(target);
    recordInput(target, "change");
  }, true);

  document.addEventListener("keydown", (event) => {
    if (event.isTrusted) endScrollGesture();
    const key = event.key === " " ? "Space" : String(event.key || "");
    const scrollKey = ["PageUp", "PageDown", "Home", "End"].includes(key);
    if (scrollKey ? !event.isTrusted : !["Enter", "Space", "Tab", "Escape", "Backspace", "Delete", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(key)) return;
    const target = originalEventElement(event);
    const tag = String(target?.tagName || "").toLowerCase();
    const inputType = String(target?.type || "").toLowerCase();
    if (key === "Space" && (target?.isContentEditable || tag === "textarea" || tag === "input" && !["button", "submit", "reset", "checkbox", "radio"].includes(inputType))) return;
    flushInputs();
    if (["Enter", "Space"].includes(key)) {
      if (keyboardActivationTimer) clearTimeout(keyboardActivationTimer);
      keyboardActivation = String(Date.now()) + ":" + String(++keyboardActivationSequence);
      keyboardActivationKeys.set(key, keyboardActivation);
      keyboardActivationTimer = setTimeout(() => { keyboardActivation = null; keyboardActivationTimer = null; }, 0);
    }
    const keyChord = scrollKey ? [event.ctrlKey && "Control", event.altKey && "Alt", event.shiftKey && "Shift", event.metaKey && "Meta", key].filter(Boolean).join("+") : key;
    emit({
      type: key === "Tab" ? "tab" : "press",
      text: keyChord,
      value: keyChord,
      keyboard_activation_id: keyboardActivation
    }, target);
  }, true);

  document.addEventListener("keyup", (event) => {
    const key = event.key === " " ? "Space" : String(event.key || "");
    const activation = keyboardActivationKeys.get(key);
    if (!activation) return;
    keyboardActivationKeys.delete(key);
    keyboardActivation = activation;
    if (keyboardActivationTimer) clearTimeout(keyboardActivationTimer);
    keyboardActivationTimer = setTimeout(() => { keyboardActivation = null; keyboardActivationTimer = null; }, 0);
  }, true);

  document.addEventListener("dragstart", (event) => {
    const target = originalEventElement(event);
    emit({ type: "drag", text: visibleText(target) }, target);
  }, true);

  document.addEventListener("drop", (event) => {
    const target = originalEventElement(event);
    emit({ type: "drop", text: visibleText(target) }, target);
  }, true);

  const scroll = (event) => {
    const target = originalEventElement(event);
    const viewport = isDocumentScroll(target);
    // Browsers also emit trusted scroll events for app transitions, focus and
    // scroll restoration. Record positions only for a matching user gesture.
    if (!event.isTrusted || !scrollGesture || scrollGesture.until < Date.now()
      || !scrollGesture.targets.has(viewport ? document : target)) return;
    scrollGesture.until = Date.now() + 500;
    if (pendingScroll && pendingScroll.target !== target) flushScroll();
    pendingScroll = { target, viewport, x: viewport ? window.scrollX || 0 : target.scrollLeft || 0,
      y: viewport ? window.scrollY || 0 : target.scrollTop || 0 };
    if (scrollTimer) clearTimeout(scrollTimer);
    scrollTimer = setTimeout(flushScroll, 150);
  };
  document.addEventListener("scroll", scroll, true);

  const submit = (event) => {
    flushInputs();
    const target = originalEventElement(event);
    emit({ type: "submit", text: visibleText(target) }, target);
  };
  document.addEventListener("submit", submit, true);

  // Change, scroll and submit may stay within a shadow root. Observe roots on
  // the user's interaction path without patching the application's DOM APIs.
  const observedRoots = new WeakSet();
  const handledLocalEvents = new WeakSet();
  const locally = listener => event => {
    if (event.composed || handledLocalEvents.has(event)) return;
    handledLocalEvents.add(event);
    listener(event);
  };
  const observeInteractionRoots = event => {
    for (const root of event.composedPath?.() || []) {
      if (!root?.host || !root.addEventListener || observedRoots.has(root)) continue;
      observedRoots.add(root);
      root.addEventListener("change", locally(change), true);
      root.addEventListener("scroll", locally(scroll), true);
      root.addEventListener("submit", locally(submit), true);
    }
  };
  const beginScrollGesture = event => {
    observeInteractionRoots(event);
    if (!event.isTrusted || event.ctrlKey || event.metaKey) return;
    const targets = new Set((event.composedPath?.() || [event.target, document]).map(target => isDocumentScroll(target) ? document : target));
    scrollGesture = { targets, until: Date.now() + 500 };
  };
  document.addEventListener("pointerdown", event => {
    observeInteractionRoots(event);
    if (!event.isTrusted) return;
    endScrollGesture();
    if (event.button !== 0 || event.pointerType !== "mouse") return;
    const target = originalEventElement(event);
    if (isDocumentScroll(target)) {
      const root = document.documentElement;
      if (event.clientX >= root.clientWidth || event.clientY >= root.clientHeight) beginScrollGesture(event);
    } else if (target?.getBoundingClientRect) {
      const rect = target.getBoundingClientRect();
      if (event.clientX >= rect.left + target.clientLeft + target.clientWidth && target.scrollHeight > target.clientHeight
        || event.clientY >= rect.top + target.clientTop + target.clientHeight && target.scrollWidth > target.clientWidth) beginScrollGesture(event);
    }
  }, { capture: true, passive: true });
  document.addEventListener("focusin", observeInteractionRoots, { capture: true, passive: true });
  for (const event of ["wheel", "touchmove"]) document.addEventListener(event, beginScrollGesture, { capture: true, passive: true });

  if (window.__hellotestRecorderPopstate) window.removeEventListener("popstate", window.__hellotestRecorderPopstate);
  window.__hellotestRecorderPopstate = () => emit({ type: "navigation", locator: "location", text: document.title });
  window.addEventListener("popstate", window.__hellotestRecorderPopstate);
})();
`;

const recorderExtensionContentScript = `
(() => {
  if (document.documentElement?.dataset.hellotestRecorderExtension === "loaded") return;
  if (document.documentElement) {
    document.documentElement.dataset.hellotestRecorderExtension = "loaded";
  }
  const script = document.createElement("script");
  script.src = chrome.runtime.getURL("page-recorder.js");
  script.async = false;
  (document.documentElement || document.head || document.body).appendChild(script);
  script.remove();
})();
`;

const createRecorderExtension = async (userDataDir: string) => {
  const extensionDir = path.join(userDataDir, "hellotest-recorder-extension");
  await mkdir(extensionDir, { recursive: true });
  await writeFile(
    path.join(extensionDir, "manifest.json"),
    JSON.stringify(
      {
        manifest_version: 3,
        name: "HelloTest Recorder",
        version: "1.0.0",
        description: "Captures browser actions and API calls for HelloTest automation authoring sessions.",
        content_scripts: [
          {
            matches: ["<all_urls>"],
            js: ["content.js"],
            run_at: "document_start",
            all_frames: true
          }
        ],
        web_accessible_resources: [
          {
            resources: ["page-recorder.js"],
            matches: ["<all_urls>"]
          }
        ]
      },
      null,
      2
    )
  );
  await writeFile(path.join(extensionDir, "content.js"), recorderExtensionContentScript);
  await writeFile(path.join(extensionDir, "page-recorder.js"), recorderInitScript);
  return extensionDir;
};

const RECORDER_EVIDENCE_TIMEOUT_MS = 1_200;
const recorderOrigin = (value: string) => {
  try {
    const parsed = new URL(value);
    return ["http:", "https:"].includes(parsed.protocol) ? parsed.origin : null;
  } catch { return null; }
};

async function boundedRecorderEvidence<T>(task: Promise<T>, timeoutMs = RECORDER_EVIDENCE_TIMEOUT_MS): Promise<T | undefined> {
  let cancelTimeout: (() => void) | undefined;
  try {
    return await Promise.race([task, new Promise<undefined>(resolve => {
      const timer = setEvidenceTimeout(resolve, timeoutMs);
      cancelTimeout = () => clearEvidenceTimeout(timer);
    })]);
  } catch {
    return undefined;
  } finally { cancelTimeout?.(); }
}

const trackRecorderEvidence = <T>(session: RecorderSession, task: Promise<T>) => {
  const pending = pendingRecorderEvidence.get(session) || new Set();
  pendingRecorderEvidence.set(session, pending);
  pending.add(task);
  void task.then(() => pending.delete(task), () => pending.delete(task));
  return task;
};

async function captureRecorderFramePath(frame: Frame, pageOrigin: string | null): Promise<string[] | undefined> {
  if (!pageOrigin) return;
  const owners: Array<{ frame: Frame; parent: Frame }> = [];
  for (let current = frame, parent = current.parentFrame(); parent; current = parent, parent = current.parentFrame()) {
    if (owners.length >= 3 || recorderOrigin(current.url()) !== pageOrigin || recorderOrigin(parent.url()) !== pageOrigin) return;
    owners.unshift({ frame: current, parent });
  }
  if (!owners.length) return;

  const selectors = await Promise.all(owners.map(async ({ frame: child, parent }) => {
    // A sandboxed frame can have an opaque security origin even with a same-origin URL.
    if (await child.evaluate(() => self.origin) !== pageOrigin) return;
    const owner = await child.frameElement();
    try {
      const candidates = await owner.evaluate(element => {
        const recorderWindow = window as typeof window & { __hellotestRecorderFrameOwnerCandidates?: (owner: Element) => string[] };
        return element instanceof Element ? recorderWindow.__hellotestRecorderFrameOwnerCandidates?.(element) || [] : [];
      });
      const matched = await Promise.all(candidates.filter(candidate => candidate.length <= 500).slice(0, 10).map(async candidate => {
        try {
          return await parent.locator(candidate).evaluateAll((elements, selected) => elements.length === 1 && elements[0] === selected, owner)
            ? candidate : undefined;
        } catch { return undefined; }
      }));
      return matched.find(Boolean);
    } finally { await owner.dispose().catch(() => undefined); }
  }));
  return selectors.every((selector): selector is string => Boolean(selector)) ? selectors : undefined;
}

const isDurableRecorderAlternative = (selector: string) => (
  /^(?:getByRole|getByLabel|getByPlaceholder|getByTestId|getByText|getByAltText|getByTitle)\(/.test(selector)
  || /^locator\(.+\)\.getBy(?:Role|Label)\(/.test(selector)
  // A scope anchor alone offers no evidence about a bare-tag descendant.
  || /#|\[(?:data-test(?:-?id)?|data-qa|data-cy|data-pw|name|aria-label|aria-description|href|autocomplete)=|:text-is\(/.test(selector)
    && !/[\s>]\s*[a-z][\w-]*$/i.test(selector)
) && !/:nth-(?:child|of-type|match)\(|^xpath=|\.(?:first|last|nth)\(/.test(selector);

const codegenPriority = (strength: "contract" | "semantic" | "text", existingStrategy?: string) => {
  if (strength === "contract") return true;
  if (strength === "text") return !existingStrategy || ["optimized CSS", "full CSS path", "relative XPath", "full XPath", "css", "dynamic id"].includes(existingStrategy);
  return !existingStrategy || !/^(?:stable id|data-\w[\w-]*|name attribute|scoped CSS|scoped Playwright|record-scoped CSS)/i.test(existingStrategy);
};

async function validateRecorderActionLocator(frame: Frame, token: string, candidates: Array<{ locator: string; strategy?: string }>) {
  const selection = { kind: "recording", token } as const;
  const verified = await Promise.all(candidates.map(async candidate => {
    try {
      const count = await countCapturedLocatorMatches(frame, candidate.locator, selection);
      return count === null ? null : count === 1;
    } catch { return null; }
  }));
  const matched = candidates.filter((_candidate, index) => verified[index] === true);
  if (matched.length) {
    const locators = matched.map(candidate => candidate.locator);
    const native = await boundedRecorderEvidence(normalizeCapturedCodegenLocator(frame, locators[0], selection), 300);
    if (native) {
      if (codegenPriority(native.strength, matched[0].strategy)) locators.unshift(native.locator);
      else locators.push(native.locator);
    }
    return { locators: [...new Set(locators)], codegenLocator: native?.locator };
  }
  // A target that disappears during the very action just captured can no
  // longer be compared. Retain its synchronous DOM evidence in that case.
  return verified.includes(false) ? null : undefined;
}

const installRecorderDocument = (frame: Frame) => boundedRecorderEvidence(frame.evaluate(recorderInitScript).catch(() => undefined));

const attachPageCapture = (session: RecorderSession, page: Page, logger: FastifyBaseLogger) => {
  if (recorderAttachedPages.has(page)) {
    return;
  }

  recorderAttachedPages.add(page);
  const pageId = getRecorderPageId(page);
  // A same-origin popup can reuse its initial Window while replacing the
  // about:blank Document. Reinstall the per-document listeners on commit.
  for (const frame of page.frames()) void installRecorderDocument(frame);

  const opened = pushRecorderAction(session, {
    type: "tab",
    locator: "browser.tab",
    text: "Tab opened",
    value: null,
    url: page.url(),
    page_id: pageId,
    page_title: null,
    source: "browser"
  });
  if (opened) void trackRecorderEvidence(session, boundedRecorderEvidence(Promise.all([page.opener(), resolvePageTitle(page)])).then(evidence => {
    if (!evidence) return;
    const [opener, title] = evidence;
    if (opener && opener.context() === session.context) opened.opener_page_id = getRecorderPageId(opener);
    opened.page_title = title;
  }));

  page.on("close", () => {
    if (session.status !== "running") return;
    pushRecorderAction(session, {
      type: "tab",
      locator: "browser.tab",
      text: "Tab closed",
      value: null,
      url: page.url(),
      page_id: pageId,
      page_title: null,
      source: "browser"
    });
    if (session.active_page_id === pageId) {
      const remaining = session.context.pages().filter(candidate => !candidate.isClosed());
      const opener = remaining.find(candidate => getRecorderPageId(candidate) === opened?.opener_page_id);
      session.active_page_id = getRecorderPageId(opener || remaining.at(-1));
    }
  });

  page.on("framenavigated", (frame) => {
    void installRecorderDocument(frame);
    if (frame !== page.mainFrame()) {
      return;
    }

    const url = frame.url();
    const navigation = pushRecorderAction(session, {
      type: "navigation",
      locator: "location",
      text: url,
      value: null,
      url,
      page_id: pageId,
      page_title: null,
      source: "browser"
    });
    if (navigation) void trackRecorderEvidence(session, boundedRecorderEvidence(resolvePageTitle(page)).then(title => { navigation.page_title = title || null; }));
  });

  page.on("requestfinished", (request) => {
    if (session.paused || !isUsefulNetworkRequest(request)) {
      return;
    }

    void (async () => {
      try {
        const response = await request.response();
        const requestPage = resolveRequestPage(request);
        const headers = sanitizeHeaders(await response?.allHeaders().catch(() => ({})) || {});
        const contentType = headers["content-type"] || headers["Content-Type"] || null;
        const canReadBody = typeof contentType === "string" && /(json|text|xml|html|x-www-form-urlencoded)/i.test(contentType);
        const responseText = canReadBody ? await response?.text().catch(() => null) : null;

        if (session.paused) {
          return;
        }

        pushBounded(session.network, {
          index: session.network.length + 1,
          method: request.method(),
          url: request.url(),
          status: response?.status() ?? null,
          resource_type: request.resourceType(),
          request_body: clip(request.postData()),
          response_body_sample: clip(responseText),
          content_type: contentType,
          page_id: getRecorderPageId(requestPage),
          page_title: await resolvePageTitle(requestPage),
          timestamp: new Date().toISOString()
        }, MAX_NETWORK);
      } catch (error) {
        logger.warn({ error, sessionId: session.id }, "Unable to record network request");
      }
    })();
  });

  page.on("requestfailed", (request) => {
    if (session.paused || !isUsefulNetworkRequest(request)) {
      return;
    }

    void (async () => {
      const requestPage = resolveRequestPage(request);

      if (session.paused) {
        return;
      }

      pushBounded(session.network, {
        index: session.network.length + 1,
        method: request.method(),
        url: request.url(),
        status: null,
        resource_type: request.resourceType(),
        request_body: clip(request.postData()),
        response_body_sample: request.failure()?.errorText || "request failed",
        content_type: null,
        page_id: getRecorderPageId(requestPage),
        page_title: await resolvePageTitle(requestPage),
        timestamp: new Date().toISOString()
      }, MAX_NETWORK);
    })();
  });
};

const resolveActivePage = async (session: RecorderSession) => {
  const pages = session.context.pages().filter((candidate) => !candidate.isClosed());
  const page = pages.find((candidate) => getRecorderPageId(candidate) === session.active_page_id) || pages.at(-1);
  return page || session.context.newPage();
};

const resolveRecorderPage = async (session: RecorderSession, pageId?: string | null) => {
  const pages = session.context.pages().filter((candidate) => !candidate.isClosed());

  if (pageId) {
    const match = pages.find((page) => getRecorderPageId(page) === pageId);
    if (match) {
      return match;
    }
    throw new Error("The selected browser tab is no longer open. Refresh the tab list.");
  }

  return resolveActivePage(session);
};

const serializeRecorderPage = async (page: Page) => ({
  id: getRecorderPageId(page),
  title: await resolvePageTitle(page),
  url: page.url()
});

const installInspectDocument = async (frame: Frame, generation: string) => {
  await frame.evaluate((sessionGeneration) => {
    const inspectWindow = window as typeof window & {
      __hellotestInspectGeneration?: string;
      __hellotestInspectCleanup?: () => void;
      __hellotestInspectResult?: unknown;
      __hellotestInspectSelections?: unknown[];
      __hellotestInspectTargets?: Map<string, Element>;
      __hellotestRecorderVisibleTextFor?: (element: Element | null) => string | null;
      __hellotestRecorderLocatorCandidates?: (element: Element, includeAmbiguous?: boolean) => CapturedLocatorCandidate[];
      __hellotestRecorderQueryRoots?: (start: Document | Element) => ParentNode[];
    };

    if (inspectWindow.__hellotestInspectGeneration === sessionGeneration) return;
    inspectWindow.__hellotestInspectCleanup?.();
    inspectWindow.__hellotestInspectGeneration = sessionGeneration;
    inspectWindow.__hellotestInspectResult = null;
    inspectWindow.__hellotestInspectSelections = [];
    inspectWindow.__hellotestInspectTargets = new Map();

    const clean = (value: unknown) => String(value || "").replace(/\s+/g, " ").trim();
    const friendlyName = (element: Element) => {
      const text = clean(
        element.getAttribute("aria-label")
        || element.getAttribute("placeholder")
        || element.getAttribute("name")
        || element.getAttribute("id")
        || element.getAttribute("data-testid")
        || inspectWindow.__hellotestRecorderVisibleTextFor?.(element)
        || element.tagName.toLowerCase()
      );
      return text
        .replace(/^text=/i, "")
        .replace(/[^A-Za-z0-9]+/g, " ")
        .trim()
        .split(" ")
        .filter(Boolean)
        .map((part, index) => index ? part.charAt(0).toUpperCase() + part.slice(1) : part.charAt(0).toLowerCase() + part.slice(1))
        .join("") || "element";
    };
    const restoreInspectStyle = (target: HTMLElement) => {
      const isRepositoryHighlighted = target.dataset.hellotestRepositoryHighlight === "true";
      const isInspectSelected = target.dataset.hellotestInspectSelection === "true";
      if (isRepositoryHighlighted || isInspectSelected) {
        target.style.outline = "1px solid #2f6df6";
        target.style.outlineOffset = "1px";
        target.style.borderRadius = "1px";
        target.style.boxShadow = "none";
      } else {
        target.style.outline = target.dataset.hellotestInspectPreviousOutline || target.dataset.hellotestPreviousOutline || "";
        target.style.outlineOffset = target.dataset.hellotestInspectPreviousOutlineOffset || "";
        target.style.borderRadius = target.dataset.hellotestInspectPreviousBorderRadius || "";
        target.style.boxShadow = target.dataset.hellotestInspectPreviousBoxShadow || target.dataset.hellotestPreviousBoxShadow || "";
      }
      delete target.dataset.hellotestInspectPreviousOutline;
      delete target.dataset.hellotestInspectPreviousOutlineOffset;
      delete target.dataset.hellotestInspectPreviousBorderRadius;
      delete target.dataset.hellotestInspectPreviousBoxShadow;
      delete target.dataset.hellotestPreviousOutline;
      delete target.dataset.hellotestPreviousBoxShadow;
    };
    const matchingHighlights = (selector: string) => (inspectWindow.__hellotestRecorderQueryRoots?.(document) || [document])
      .flatMap(root => Array.from(root.querySelectorAll(selector)));
    const clearHoverHighlight = () => {
      matchingHighlights("[data-hellotest-inspect-highlight='true']").forEach((node) => {
        const target = node as HTMLElement;
        delete target.dataset.hellotestInspectHighlight;
        restoreInspectStyle(target);
      });
    };
    const clearSelectionHighlight = () => {
      matchingHighlights("[data-hellotest-inspect-selection='true']").forEach((node) => {
        const target = node as HTMLElement;
        delete target.dataset.hellotestInspectSelection;
        restoreInspectStyle(target);
      });
    };
    clearSelectionHighlight();
    let hoverFrame = 0;
    let lastHoveredElement: Element | null = null;
    const highlight = (element: Element, selection = false) => {
      if (!(element instanceof HTMLElement)) return;
      clearHoverHighlight();
      if (element.dataset.hellotestRepositoryHighlight !== "true" && element.dataset.hellotestInspectSelection !== "true") {
        element.dataset.hellotestInspectPreviousOutline = element.style.outline || "";
        element.dataset.hellotestInspectPreviousOutlineOffset = element.style.outlineOffset || "";
        element.dataset.hellotestInspectPreviousBorderRadius = element.style.borderRadius || "";
        element.dataset.hellotestInspectPreviousBoxShadow = element.style.boxShadow || "";
      }
      if (selection) {
        clearSelectionHighlight();
        element.dataset.hellotestInspectSelection = "true";
      } else {
        element.dataset.hellotestInspectHighlight = "true";
      }
      const highlightToken = `${Date.now()}-${Math.random()}`;
      element.dataset.hellotestInspectHighlightToken = highlightToken;
      element.style.outline = "1px solid #2f6df6";
      element.style.outlineOffset = "1px";
      element.style.borderRadius = "1px";
      element.style.boxShadow = "none";
      if (selection) {
        window.setTimeout(() => {
          if (element.dataset.hellotestInspectHighlightToken !== highlightToken) return;
          delete element.dataset.hellotestInspectSelection;
          delete element.dataset.hellotestInspectHighlightToken;
          restoreInspectStyle(element);
        }, 1_000);
      }
    };
    const queueSelection = (selection: unknown, locator: string) => {
      const current = Array.isArray(inspectWindow.__hellotestInspectSelections)
        ? inspectWindow.__hellotestInspectSelections
        : [];
      inspectWindow.__hellotestInspectSelections = [
        ...current.filter((item) => !item || typeof item !== "object" || (item as { locator?: unknown }).locator !== locator),
        selection
      ].slice(-80);
      inspectWindow.__hellotestInspectResult = selection;
    };
    const candidateElement = (target: EventTarget | null, path: EventTarget[]) => {
      const elements = path.filter((item): item is Element => item instanceof Element);
      return elements.find(element => element.matches("input,button,select,textarea,a,[role],label,[data-testid],[data-test],[data-qa],[data-cy]"))
        || elements[0] || (target instanceof Element ? target : null);
    };
    const hoverHandler = (event: MouseEvent) => {
      if (hoverFrame) return;
      const element = candidateElement(event.target, event.composedPath());
      hoverFrame = window.requestAnimationFrame(() => {
        hoverFrame = 0;
        if (element && element !== lastHoveredElement) {
          lastHoveredElement = element;
          highlight(element);
        }
      });
    };
    const handler = (event: MouseEvent) => {
      const element = candidateElement(event.target, event.composedPath());
      if (!element) return;
      event.preventDefault();
      event.stopPropagation();
      const tag = element.tagName.toLowerCase();
      const role = clean(element.getAttribute("role") || element.getAttribute("type") || tag);
      const candidates = inspectWindow.__hellotestRecorderLocatorCandidates?.(element, true) || [];
      if (!candidates.length) return;
      const locator = candidates[0].locator;
      const ancestor = element.closest("form,[role=dialog],section,fieldset,main,article") || element.parentElement;
      const rect = element.getBoundingClientRect();
      const ancestorRect = ancestor?.getBoundingClientRect();
      const selectionToken = `${Date.now()}-${Math.random()}`;
      inspectWindow.__hellotestInspectTargets?.set(selectionToken, element);
      if ((inspectWindow.__hellotestInspectTargets?.size || 0) > 80) inspectWindow.__hellotestInspectTargets?.delete(inspectWindow.__hellotestInspectTargets.keys().next().value!);
      const domStructure = element.outerHTML.slice(0, 12_000);
      const ancestorDom = ancestor?.outerHTML.slice(0, 30_000) || null;
      const selection = {
        selection_token: selectionToken,
        friendly_name: friendlyName(element),
        html_tag: tag,
        role,
        locator,
        locator_kind: candidates[0].strategy,
        locator_candidates: candidates,
        dom_structure: domStructure,
        ancestor_dom: ancestorDom,
        text: inspectWindow.__hellotestRecorderVisibleTextFor?.(element) || clean(element.textContent).slice(0, 200),
        rect: { x: rect.x + window.scrollX, y: rect.y + window.scrollY, width: rect.width, height: rect.height },
        ancestor_rect: ancestorRect ? { x: ancestorRect.x + window.scrollX, y: ancestorRect.y + window.scrollY, width: ancestorRect.width, height: ancestorRect.height } : null
      };
      queueSelection(selection, locator);
      lastHoveredElement = null;
      highlight(element, true);
    };

    document.addEventListener("mousemove", hoverHandler, true);
    document.addEventListener("click", handler, true);
    inspectWindow.__hellotestInspectCleanup = () => {
      document.removeEventListener("mousemove", hoverHandler, true);
      document.removeEventListener("click", handler, true);
      if (hoverFrame) window.cancelAnimationFrame(hoverFrame);
      lastHoveredElement = null;
      clearHoverHighlight();
    };
  }, generation);
};

const repositoryInspectModes = new WeakMap<Page, { generation: string; origin: string | null; frames: Set<Frame>; navigate: (frame: Frame) => void }>();

const cleanupInspectDocument = (frame: Frame, generation?: string) => frame.evaluate((requestedGeneration) => {
  const inspectWindow = window as typeof window & { __hellotestInspectGeneration?: string; __hellotestInspectCleanup?: () => void };
  if (requestedGeneration && inspectWindow.__hellotestInspectGeneration !== requestedGeneration) return;
  inspectWindow.__hellotestInspectCleanup?.();
}, generation).catch(() => undefined);

const stopInspectMode = async (page: Page) => {
  const mode = repositoryInspectModes.get(page);
  if (!mode) return;
  repositoryInspectModes.delete(page);
  page.off("framenavigated", mode.navigate);
  const liveFrames = page.frames();
  await Promise.all([...mode.frames].filter(frame => liveFrames.includes(frame)
    && (frame === page.mainFrame() || recorderOrigin(frame.url()) === mode.origin))
    .map(frame => cleanupInspectDocument(frame, mode.generation)));
};

const installInspectMode = async (page: Page) => {
  await stopInspectMode(page);
  const generation = randomUUID();
  const origin = recorderOrigin(page.url());
  const frames = new Set<Frame>();
  const install = async (frame: Frame) => {
    if (frame !== page.mainFrame() && !await boundedRecorderEvidence(captureRecorderFramePath(frame, origin))) return;
    if (repositoryInspectModes.get(page)?.generation !== generation || recorderOrigin(page.url()) !== origin) return;
    await installRecorderDocument(frame);
    if (repositoryInspectModes.get(page)?.generation !== generation) return;
    frames.add(frame);
    await installInspectDocument(frame, generation);
    if (repositoryInspectModes.get(page)?.generation !== generation) await cleanupInspectDocument(frame, generation);
  };
  const navigate = (frame: Frame) => { void install(frame).catch(() => undefined); };
  repositoryInspectModes.set(page, { generation, origin, frames, navigate });
  page.on("framenavigated", navigate);
  try {
    const main = page.mainFrame();
    await install(main);
    await Promise.all(page.frames().filter(frame => frame !== main).map(frame => install(frame).catch(() => undefined)));
  } catch (error) {
    await stopInspectMode(page);
    throw error;
  }
};

const resolveInspectionRepositoryLocator = (page: Page, expression: string) => {
  if (!splitRepositoryFrameLocator(expression)) return resolveRepositoryLocator(page, expression);
  const bindings = createPlaywrightCodeBindings(page, {resolveLocator: value => value, resolveUrl: value => value,
    interpolate: value => value, assertionTimeout: 1_200, actionTimeout: 1_200});
  return bindings.resolveScopedRepository(expression);
};

const captureRepositoryViewportClip = async (page: Page, rect: RecorderElementRect | null) => {
  if (!rect) return null;
  try {
    const viewport = page.viewportSize() || await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    const x = Math.max(0, rect.x), y = Math.max(0, rect.y);
    const width = Math.min(viewport.width, rect.x + rect.width) - x;
    const height = Math.min(viewport.height, rect.y + rect.height) - y;
    if (width < 1 || height < 1) return null;
    return await page.screenshot({ type: "jpeg", quality: SCREENCAST_QUALITY, clip: { x, y, width, height }, caret: "initial", timeout: 2_000 });
  } catch { return null; }
};

const captureRepositoryElementScreenshot = async (page: Page, target: Locator) => {
  try {
    // IntersectionObserver clips against nested scroll containers and iframe
    // viewports. Locator.screenshot() scrolls the inspected application.
    const visibleRect = await target.evaluate(element => new Promise<RecorderElementRect | null>(resolve => {
      const observer = new IntersectionObserver(([entry]) => {
        observer.disconnect();
        clearTimeout(timer);
        if (!entry?.isIntersecting) { resolve(null); return; }
        const { intersectionRect: clip, boundingClientRect: bounds } = entry;
        resolve({ x: clip.left - bounds.left, y: clip.top - bounds.top, width: clip.width, height: clip.height });
      });
      const timer = setTimeout(() => { observer.disconnect(); resolve(null); }, 250);
      observer.observe(element);
    }), undefined, { timeout: 1_200 });
    if (!visibleRect) return null;
    const bounds = await target.boundingBox({ timeout: 1_200 });
    return bounds ? captureRepositoryViewportClip(page, { ...visibleRect, x: bounds.x + visibleRect.x, y: bounds.y + visibleRect.y }) : null;
  } catch { return null; }
};

const captureValidatedRepositoryLocator = async (
  page: Page,
  field: { locator: string; name?: string | null }
): Promise<RecorderLocatorValidation> => {
  const locatorText = normalizeText(field.locator) || "";
  const base = {
    locator: locatorText,
    name: normalizeText(field.name),
    match_count: 0,
    is_unique: false,
    dom_structure: null,
    ancestor_dom: null,
    element_screenshot_url: null,
    error: null
  };

  try {
    const locator = resolveInspectionRepositoryLocator(page, locatorText);
    const matchCount = await locator.count();
    if (matchCount !== 1) {
      return {
        ...base,
        match_count: matchCount,
        validation_status: matchCount === 0 ? "missing" : "ambiguous",
        warning: matchCount === 0
          ? "Locator no longer matches this screen."
          : `Locator matches ${matchCount} elements; choose a more specific locator.`
      };
    }

    const target = locator;
    const evidence = await target.evaluate((element) => {
      const ancestor = element.closest("form,[role=dialog],section,fieldset,main,article") || element.parentElement;
      const cleanClone = (source: Element | null, limit: number) => {
        if (!source) return null;
        const clone = source.cloneNode(true) as HTMLElement;
        const controls = [clone, ...clone.querySelectorAll("input,textarea,select,option")];
        controls.forEach((node) => {
          node.removeAttribute("value");
          node.removeAttribute("selected");
          if (node instanceof HTMLTextAreaElement) node.textContent = "";
        });
        clone.querySelectorAll("[data-hellotest-inspect-highlight='true'],[data-hellotest-inspect-selection='true'],[data-hellotest-repository-highlight='true']").forEach((node) => {
          const highlighted = node as HTMLElement;
          highlighted.style.outline = "";
          highlighted.style.outlineOffset = "";
          highlighted.style.borderRadius = "";
          highlighted.style.boxShadow = "";
          Object.keys(highlighted.dataset).filter((key) => key.startsWith("hellotest")).forEach((key) => delete highlighted.dataset[key]);
        });
        return clone.outerHTML.slice(0, limit);
      };
      return {
        dom_structure: cleanClone(element, 12_000),
        ancestor_dom: cleanClone(ancestor, 30_000)
      };
    });
    const screenshot = await captureRepositoryElementScreenshot(page, target);

    return {
      ...base,
      ...evidence,
      match_count: 1,
      is_unique: true,
      validation_status: "unique",
      warning: null,
      element_screenshot_url: screenshot ? `data:image/jpeg;base64,${screenshot.toString("base64")}` : null
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to evaluate locator";
    return {
      ...base,
      validation_status: "invalid",
      warning: "Locator syntax could not be evaluated on the selected screen.",
      error: message.slice(0, 500)
    };
  }
};

const highlightRepositoryElement = async (page: Page, expression: string, label?: string | null, retainExisting = false, scrollIntoView = !retainExisting) => {
  const locator = resolveInspectionRepositoryLocator(page, expression);
  const count = await locator.count();
  if (!count) return { found: false, locator: expression, match_count: 0 };
  if (count !== 1) throw new Error(`Locator matches ${count} elements. Refine and validate a unique locator before highlighting.`);
  if (!await locator.isVisible()) return { found: false, locator: expression, match_count: 1, visible: false, message: 'The locator matches one element, but it is hidden. Make the field visible before highlighting.' };
  if (!retainExisting) await clearRepositoryHighlights(page);
  if (scrollIntoView) await locator.scrollIntoViewIfNeeded({ timeout: 1_200 }).catch(() => undefined);
  return locator.evaluate((element, input) => {
    if (!(element instanceof HTMLElement || element instanceof SVGElement)) return { found: false, locator: input.locator };
    const document = element.ownerDocument;
    const window = document.defaultView!;
    const previous = {
      outline: element.dataset.hellotestRepositoryPreviousOutline ?? element.style.outline,
      offset: element.dataset.hellotestRepositoryPreviousOutlineOffset ?? element.style.outlineOffset,
      radius: element.dataset.hellotestRepositoryPreviousBorderRadius ?? element.style.borderRadius,
      shadow: element.dataset.hellotestRepositoryPreviousBoxShadow ?? element.style.boxShadow
    };
    element.dataset.hellotestRepositoryPreviousOutline = previous.outline;
    element.dataset.hellotestRepositoryPreviousOutlineOffset = previous.offset;
    element.dataset.hellotestRepositoryPreviousBorderRadius = previous.radius;
    element.dataset.hellotestRepositoryPreviousBoxShadow = previous.shadow;
    element.dataset.hellotestRepositoryHighlight = 'true';
    const token = `${Date.now()}-${Math.random()}`;
    element.dataset.hellotestRepositoryHighlightToken = token;
    element.style.outline = '2px solid #2f6df6';
    element.style.outlineOffset = '2px';
    let badge: HTMLDivElement | undefined;
    if (!input.retainExisting) {
      badge = document.createElement('div');
      badge.id = '__hellotestRepositoryHighlightLabel';
      badge.textContent = input.label || input.locator;
      badge.style.cssText = 'position:fixed;z-index:2147483647;padding:4px 8px;border-radius:4px;background:#2f6df6;color:#fff;font:600 12px system-ui;pointer-events:none';
      const box = element.getBoundingClientRect();
      badge.style.left = `${Math.max(8, box.left)}px`;
      badge.style.top = `${Math.max(8, box.top - 32)}px`;
      document.body.appendChild(badge);
    }
    window.setTimeout(() => {
      if (element.dataset.hellotestRepositoryHighlightToken !== token) return;
      element.style.outline = previous.outline;
      element.style.outlineOffset = previous.offset;
      element.style.borderRadius = previous.radius;
      element.style.boxShadow = previous.shadow;
      for (const key of ['hellotestRepositoryPreviousOutline','hellotestRepositoryPreviousOutlineOffset','hellotestRepositoryPreviousBorderRadius','hellotestRepositoryPreviousBoxShadow','hellotestRepositoryHighlight','hellotestRepositoryHighlightToken']) delete element.dataset[key];
      badge?.remove();
    }, input.durationMs);
    return { found: true, locator: input.locator, tag: element.tagName.toLowerCase(), match_count: 1, duration_ms: input.durationMs };
  }, { locator: expression, label: label || null, retainExisting, durationMs: REPOSITORY_HIGHLIGHT_DURATION_MS }, { timeout: 3000 });
};

const clearRepositoryHighlights = async (page: Page) => {
  const origin = recorderOrigin(page.url());
  await Promise.all(page.frames().map(async frame => {
    if (frame !== page.mainFrame() && !(await boundedRecorderEvidence(captureRecorderFramePath(frame, origin)))) return;
    await frame.evaluate(() => {
      const roots: ParentNode[] = [document];
      for (const root of roots) for (const element of root.querySelectorAll("*")) if (element.shadowRoot) roots.push(element.shadowRoot);
      const highlighted = "[data-hellotest-repository-highlight='true'],[data-hellotest-inspect-selection='true'],[data-hellotest-inspect-highlight='true']";
      roots.flatMap(root => Array.from(root.querySelectorAll(highlighted))).forEach((node) => {
      const element = node as HTMLElement;
      element.style.outline = element.dataset.hellotestRepositoryPreviousOutline || element.dataset.hellotestInspectPreviousOutline || element.dataset.hellotestPreviousOutline || "";
      element.style.outlineOffset = element.dataset.hellotestRepositoryPreviousOutlineOffset || element.dataset.hellotestInspectPreviousOutlineOffset || "";
      element.style.borderRadius = element.dataset.hellotestRepositoryPreviousBorderRadius || element.dataset.hellotestInspectPreviousBorderRadius || "";
      element.style.boxShadow = element.dataset.hellotestRepositoryPreviousBoxShadow || element.dataset.hellotestInspectPreviousBoxShadow || element.dataset.hellotestPreviousBoxShadow || "";
      delete element.dataset.hellotestRepositoryPreviousOutline;
      delete element.dataset.hellotestRepositoryPreviousOutlineOffset;
      delete element.dataset.hellotestRepositoryPreviousBorderRadius;
      delete element.dataset.hellotestRepositoryPreviousBoxShadow;
      delete element.dataset.hellotestRepositoryHighlight;
      delete element.dataset.hellotestRepositoryHighlightToken;
      delete element.dataset.hellotestInspectPreviousOutline;
      delete element.dataset.hellotestInspectPreviousOutlineOffset;
      delete element.dataset.hellotestInspectPreviousBorderRadius;
      delete element.dataset.hellotestInspectPreviousBoxShadow;
      delete element.dataset.hellotestPreviousOutline;
      delete element.dataset.hellotestPreviousBoxShadow;
      delete element.dataset.hellotestInspectSelection;
      delete element.dataset.hellotestInspectHighlight;
      delete element.dataset.hellotestInspectHighlightToken;
      });
      document.getElementById("__hellotestRepositoryHighlightLabel")?.remove();
    }).catch(() => undefined);
  }));
};

const enrichRemoteClickAction = async (
  session: RecorderSession,
  page: Page,
  actionIndex: number,
  x: number,
  y: number,
  logger: FastifyBaseLogger
) => {
  try {
    const target = await page.evaluate(
      ({ x: clientX, y: clientY }) => {
        let element = document.elementFromPoint(clientX, clientY);
        while (element?.shadowRoot) {
          const inner = element.shadowRoot.elementFromPoint(clientX, clientY);
          if (!inner || inner === element) break;
          element = inner;
        }
        const recorderWindow = window as typeof window & {
          __hellotestRecorderLocatorFor?: (element: Element | null) => string | null;
          __hellotestRecorderClickableTargetFor?: (element: Element | null) => Element | null;
          __hellotestRecorderVisibleTextFor?: (element: Element | null) => string | null;
        };
        const target = recorderWindow.__hellotestRecorderClickableTargetFor?.(element) || element;
        const locator =
          typeof recorderWindow.__hellotestRecorderLocatorFor === "function"
            ? recorderWindow.__hellotestRecorderLocatorFor(target)
            : null;
        const text =
          typeof recorderWindow.__hellotestRecorderVisibleTextFor === "function"
            ? recorderWindow.__hellotestRecorderVisibleTextFor(target)
            : String(target?.textContent || "").replace(/\s+/g, " ").trim().slice(0, 120);

        return {
          locator: locator || null,
          text: text || null,
          frameOwner: element?.matches("iframe,frame") === true,
          url: window.location.href,
          title: document.title || null
        };
      },
      { x, y }
    ).catch(() => null);

    if (!target?.locator && !target?.text && !target?.frameOwner) {
      return;
    }

    const action = session.actions.find((item) => item.index === actionIndex);

    if (!action) {
      return;
    }

    if (target.frameOwner) {
      // A top-level hit on the frame owner is not the captured child click.
      action.frame_scope = "child";
      action.unverified_target = true;
      return;
    }
    action.locator = normalizeText(target.locator) || action.locator || null;
    action.text = normalizeText(target.text) || action.text || null;
    action.url = normalizeText(target.url) || action.url || page.url();
    action.page_title = normalizeText(target.title) || action.page_title || null;
  } catch (error) {
    logger.debug({ error, sessionId: session.id, actionIndex }, "Unable to enrich remote recorder click action");
  }
};

const stampRemoteRecorderInput = (page: Page, inputId: string | null) => boundedRecorderEvidence(Promise.all(page.frames().map(frame =>
  frame.evaluate(value => {
    (window as typeof window & { __hellotestRecorderRemoteInputId?: string | null }).__hellotestRecorderRemoteInputId = value;
  }, inputId).catch(() => undefined))));

const readRecorderToken = (request: FastifyRequest) => {
  const query = request.query as { token?: unknown } | null;
  const header = request.headers["x-hellotest-recorder-token"];
  return normalizeText(query?.token)
    || normalizeText(Array.isArray(header) ? header[0] : header)
    || null;
};

const requireRecorderToken = (request: FastifyRequest, session: RecorderSession) =>
  readRecorderToken(request) === session.live_token;

const renderLiveViewHtml = (session: RecorderSession) => {
  const sessionId = JSON.stringify(session.id);
  const inspectMode = session.purpose === "repository-inspect";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>HelloTest Recorder</title>
  <style>
    :root {
      color-scheme: light dark;
      font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: #f7f8f6;
      color: #202421;
    }
    * { box-sizing: border-box; }
    body {
      height: 100vh;
      height: 100dvh;
      overflow: hidden;
      margin: 0;
      display: flex;
      flex-direction: column;
      background: #f7f8f6;
    }
    header,
    .action-panel {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 12px;
      border-bottom: 1px solid #dfe4dc;
      background: #ffffff;
    }
    header {
      flex: 0 0 auto;
      flex-wrap: wrap;
      min-height: 44px;
      gap: 8px 16px;
      padding: 6px 10px;
      position: relative;
      z-index: 10;
    }
    .brand {
      flex: 0 0 auto;
      white-space: nowrap;
    }
    header > .status {
      flex: 0 1 clamp(96px, 20vw, 230px);
      min-width: 0;
      margin-left: auto;
      max-width: 230px;
    }
    .inspect-view header {
      min-height: 38px;
      padding: 3px 8px;
      gap: 6px 10px;
    }
    .inspect-view .commandbar {
      margin-left: auto;
      justify-content: flex-end;
      gap: 4px;
    }
    .inspect-view header > .status {
      order: -1;
      margin-left: 0;
      margin-right: auto;
      max-width: min(220px, 30vw);
    }
    .inspect-view #dimensionText { display: none; }
    .inspect-view button,
    .inspect-view .more-controls > summary {
      min-height: 30px;
      padding: 5px 9px;
      border-radius: 5px;
      font-size: 12px;
      font-weight: 500;
    }
    .inspect-view .action-panel {
      padding: 5px 8px;
    }
    .inspect-view .action-form input {
      min-width: 0;
      padding: 6px 8px;
      border-radius: 5px;
      font-size: 12px;
    }
    .embedded-inspect header,
    .embedded-inspect .action-panel { display: none !important; }
    #statusText {
      overflow: hidden;
      text-overflow: ellipsis;
    }
    strong {
      font-size: 14px;
      line-height: 1.2;
    }
    .meta {
      color: #667066;
      font-size: 12px;
    }
    .commandbar,
    .action-panel {
      flex-wrap: wrap;
    }
    .commandbar {
      display: flex;
      align-items: center;
      position: relative;
      gap: 5px;
      min-width: 0;
    }
    .recorder-tabs {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .recorder-tabs[hidden] { display: none; }
    .recorder-tabs select {
      min-height: 36px;
      inline-size: min(180px, 32vw);
      padding: 4px 8px;
      border: 1px solid #dfe4dc;
      border-radius: 8px;
      color: inherit;
      background: transparent;
      font: inherit;
    }
    #dimensionText {
      margin-left: 2px;
      min-inline-size: 12ch;
      font-variant-numeric: tabular-nums;
    }
    .action-panel[hidden],
    .action-form[hidden] {
      display: none;
    }
    .action-panel {
      flex: 0 0 auto;
      padding-block: 7px;
      background: #fbfcfa;
    }
    .action-form {
      display: flex;
      width: 100%;
      align-items: center;
      gap: 8px;
    }
    input {
      min-width: 180px;
      border: 1px solid #c9d0c6;
      border-radius: 8px;
      padding: 9px 10px;
      font: inherit;
      background: #fff;
      color: inherit;
    }
    #address {
      flex: 1 1 320px;
    }
    #textInput {
      flex: 1 1 220px;
    }
    button {
      border: 0;
      border-radius: 999px;
      font: inherit;
      font-weight: 700;
      color: #fff;
      background: #b55233;
      cursor: pointer;
      min-height: 34px;
      font-size: 12px;
      white-space: nowrap;
      padding: 7px 11px;
    }
    button:focus-visible,
    summary:focus-visible,
    input:focus-visible {
      outline: 2px solid #b55233;
      outline-offset: 2px;
    }
    button.secondary {
      color: #8d3f27;
      background: rgba(181, 82, 51, 0.1);
    }
    button[aria-expanded="true"] {
      box-shadow: 0 0 0 2px rgba(181, 82, 51, 0.18);
    }
    .more-controls {
      position: relative;
    }
    .more-controls > summary {
      display: inline-flex;
      min-height: 36px;
      align-items: center;
      padding: 8px 12px;
      border-radius: 999px;
      list-style: none;
      color: #8d3f27;
      background: rgba(181, 82, 51, 0.1);
      font-size: 13px;
      font-weight: 700;
      cursor: pointer;
    }
    .more-controls > summary::-webkit-details-marker {
      display: none;
    }
    .more-menu {
      position: absolute;
      top: calc(100% + 6px);
      right: 0;
      z-index: 10;
      display: grid;
      width: 190px;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 6px;
      padding: 8px;
      border: 1px solid #dfe4dc;
      border-radius: 10px;
      background: #fff;
      box-shadow: 0 12px 28px rgba(20, 28, 21, 0.18);
    }
    .more-menu button {
      min-width: 0;
      padding-inline: 9px;
    }
    button:disabled {
      cursor: not-allowed;
      opacity: 0.52;
    }
    main {
      flex: 1 1 auto;
      min-width: 0;
      min-height: 0;
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: minmax(0, 1fr);
      background: #1e221f;
    }
    .viewport {
      min-width: 0;
      min-height: 0;
      overflow: hidden;
      overflow-anchor: none;
      display: grid;
      place-items: safe center;
      padding: 4px;
      position: relative;
    }
    .viewport.is-actual-size { overflow: auto; }
    #screen {
      display: block;
      max-width: none;
      border: 0;
      border-radius: 2px;
      background: #fff;
      box-shadow: 0 14px 40px rgba(0, 0, 0, 0.32);
      cursor: pointer;
      user-select: none;
      touch-action: none;
      outline: none;
    }
    #screen:focus {
      border-color: #f4ad55;
      box-shadow: 0 0 0 3px rgba(244, 173, 85, 0.25), 0 14px 40px rgba(0, 0, 0, 0.32);
    }
    .click-marker {
      position: fixed;
      width: 8px;
      height: 8px;
      margin: -4px 0 0 -4px;
      border: 0;
      border-radius: 999px;
      background: #f4ad55;
      pointer-events: none;
      opacity: 0;
      transform: scale(0.75);
      transition: opacity 90ms ease, transform 90ms ease;
      z-index: 5;
    }
    .click-marker.is-visible {
      opacity: 1;
      transform: scale(1);
    }
    .status {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      color: #556056;
      font-size: 12px;
      white-space: nowrap;
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 999px;
      background: #3a9b68;
    }
    .error {
      color: #9a3a2f;
    }
    @media (prefers-color-scheme: dark) {
      :root,
      body {
        background: #171a18;
        color: #f1f3ef;
      }
      header,
      .commandbar,
      .action-panel {
        background: #222622;
        border-color: #343a34;
      }
      input {
        background: #171a18;
        border-color: #414840;
      }
      .meta,
      .status {
        color: #b8c1b6;
      }
      button.secondary {
        color: #f3b39f;
        background: rgba(243, 179, 159, 0.12);
      }
      .action-panel,
      .more-menu {
        background: #222622;
        border-color: #414840;
      }
      .more-controls > summary {
        color: #f3b39f;
        background: rgba(243, 179, 159, 0.12);
      }
    }
    @media (max-width: 720px) {
      .action-panel {
        align-items: stretch;
      }
      input,
      button {
        min-height: 40px;
      }
      #address,
      #textInput {
        flex-basis: 100%;
      }
      .action-form {
        flex-wrap: wrap;
      }
      header {
        gap: 6px 10px;
      }
      .brand strong {
        font-size: 12px;
      }
      header > .status {
        max-width: 125px;
      }
      #dimensionText {
        display: none;
      }
    }
  </style>
</head>
<body class="${inspectMode ? "inspect-view" : "recorder-view"}">
  <header>
    ${inspectMode ? "" : `<div class="brand" title="Session ${session.id.slice(0, 8)} · ${session.display_mode.replace(/-/g, " ")}">
      <strong>HelloTest Live builder</strong>
    </div>`}
    <nav class="commandbar" aria-label="Browser controls">
    ${inspectMode ? "" : `<div class="recorder-tabs" id="recorderTabs" hidden>
      <select aria-label="Browser tab" id="tabPicker"></select>
      <button class="secondary" type="button" id="closeTabButton">Close tab</button>
    </div>`}
    <button id="addressToggle" aria-controls="actionPanel" aria-expanded="false" type="button">Go</button>
    <button id="typeToggle" aria-controls="actionPanel" aria-expanded="false" class="secondary" type="button">Type</button>
    <button class="secondary" data-key="Tab" type="button">Tab</button>
    <button class="secondary" data-key="Enter" type="button">Enter</button>
    <details class="more-controls" id="moreControls">
      <summary>More</summary>
      <div class="more-menu">
        <button class="secondary" data-key="Escape" type="button">Escape</button>
        <button class="secondary" data-key="Backspace" type="button">Backspace</button>
        <button class="secondary" data-key="ArrowUp" type="button">Arrow up</button>
        <button class="secondary" data-key="ArrowDown" type="button">Arrow down</button>
        <button class="secondary" data-key="ArrowLeft" type="button">Arrow left</button>
        <button class="secondary" data-key="ArrowRight" type="button">Arrow right</button>
      </div>
    </details>
    <button id="scaleToggle" class="secondary" aria-label="Show browser at actual size" aria-pressed="false" title="Show at 100% for small text and controls" type="button">100%</button>
    <span class="status" id="dimensionText"></span>
    </nav>
    <span class="status" role="status"><span class="dot" aria-hidden="true"></span><span id="statusText">Connecting</span></span>
  </header>
  <div class="action-panel" id="actionPanel" hidden>
    <form class="action-form" id="addressForm" hidden>
      <input id="address" aria-label="Page URL" autocomplete="off" inputmode="url" placeholder="https://app.example.com" required />
      <button id="goButton" type="submit">Go</button>
      <button class="secondary" data-close-action type="button">Cancel</button>
    </form>
    <form class="action-form" id="textForm" hidden>
      <input id="textInput" aria-label="Text to type" autocomplete="off" placeholder="Text for the focused field" required />
      <button id="typeButton" type="submit">Type</button>
      <button class="secondary" data-close-action type="button">Cancel</button>
    </form>
  </div>
  <main>
    <div class="viewport">
      <canvas id="screen" aria-label="Recorder browser viewport" role="img" tabindex="0"></canvas>
      <span class="click-marker" id="clickMarker"></span>
    </div>
  </main>
  <script>
    const sessionId = ${sessionId};
    const inspectMode = ${JSON.stringify(inspectMode)};
    const token = new URLSearchParams(window.location.search).get("token") || "";
    let selectedPageId = new URLSearchParams(window.location.search).get("page_id") || "";
    const parentFrameId = new URLSearchParams(window.location.search).get("parent_frame") || "";
    const parentOrigin = (() => {
      const value = new URLSearchParams(window.location.search).get("parent_origin") || "";
      try {
        const url = new URL(value);
        return /^https?:$/.test(url.protocol) && url.origin === value ? value : "";
      } catch { return ""; }
    })();
    const embeddedInspect = inspectMode && new URLSearchParams(window.location.search).get("embedded") === "repository-inspect"
      && Boolean(parentOrigin) && Boolean(parentFrameId) && window.parent !== window;
    if (embeddedInspect) document.body.classList.add("embedded-inspect");
    const readyStatus = inspectMode ? "Ready" : "Live";
    const screen = document.getElementById("screen");
    const screenContext = screen.getContext("2d", { alpha: false });
    const viewport = screen.parentElement;
    const scaleToggle = document.getElementById("scaleToggle");
    const clickMarker = document.getElementById("clickMarker");
    const statusText = document.getElementById("statusText");
    const dimensionText = document.getElementById("dimensionText");
    const actionPanel = document.getElementById("actionPanel");
    const addressForm = document.getElementById("addressForm");
    const textForm = document.getElementById("textForm");
    const addressToggle = document.getElementById("addressToggle");
    const typeToggle = document.getElementById("typeToggle");
    const moreControls = document.getElementById("moreControls");
    const address = document.getElementById("address");
    const textInput = document.getElementById("textInput");
    const recorderTabs = document.getElementById("recorderTabs");
    const tabPicker = document.getElementById("tabPicker");
    const closeTabButton = document.getElementById("closeTabButton");
    let stream = null;
    let streamPageId = "";
    let streamReady = false;
    let changingTab = false;
    let refreshingTabs = false;
    let tabEpoch = 0;
    let tabOptions = "";
    let pendingInputs = 0;
    let inputQueue = Promise.resolve();
    let wheelTimer = null;
    let wheelDeltaX = 0;
    let wheelDeltaY = 0;
    let wheelPoint = null;
    let streamGeneration = 0;
    let decodingFrame = false;
    let pendingFrame = null;
    let clickMarkerTimer = null;
    let actualSize = false;
    let lastInputError = "";
    let statusError = "";
    let lastReportedState = "";
    const reportState = () => {
      if (!embeddedInspect) return;
      const state = { type: "hellotest:recorder:state", session_id: sessionId, frame_id: parentFrameId,
        width: screen.width || 0, height: screen.height || 0, actual_size: actualSize,
        pending: pendingInputs, error: lastInputError || statusError || "" };
      const serialized = JSON.stringify(state);
      if (serialized === lastReportedState) return;
      lastReportedState = serialized;
      window.parent.postMessage(state, parentOrigin);
    };

    const resizeScreen = () => {
      if (!screen.width || !screen.height) return;
      const availableWidth = Math.max(1, viewport.clientWidth - 8);
      const availableHeight = Math.max(1, viewport.clientHeight - 8);
      const scale = actualSize ? 1 : Math.min(1, availableWidth / screen.width, availableHeight / screen.height);
      screen.style.width = Math.max(1, Math.floor(screen.width * scale)) + "px";
      screen.style.height = Math.max(1, Math.floor(screen.height * scale)) + "px";
      reportState();
    };

    new ResizeObserver(resizeScreen).observe(viewport);
    const setActualSize = (value) => {
      actualSize = value;
      viewport.classList.toggle("is-actual-size", actualSize);
      scaleToggle.textContent = actualSize ? "Fit" : "100%";
      scaleToggle.setAttribute("aria-pressed", String(actualSize));
      scaleToggle.setAttribute("aria-label", actualSize ? "Fit browser to available space" : "Show browser at actual size");
      scaleToggle.title = actualSize ? "Fit the whole browser in the available space" : "Show at 100% for small text and controls";
      resizeScreen();
      reportState();
    };
    scaleToggle.addEventListener("click", () => setActualSize(!actualSize));

    const sessionPath = "/api/v1/recorder/sessions/" + encodeURIComponent(sessionId);
    const withToken = (path) => path + "?token=" + encodeURIComponent(token)
      + (selectedPageId ? "&page_id=" + encodeURIComponent(selectedPageId) : "");
    const streamUrl = () => withToken(sessionPath + "/stream");
    const inputUrl = () => withToken(sessionPath + "/input");

    const setStatus = (text, isError = false) => {
      if (statusText.textContent !== text) {
        statusText.textContent = text;
        statusText.title = text;
      }
      const error = isError ? text : "";
      if (statusError !== error) {
        statusText.classList.toggle("error", Boolean(error));
        statusError = error;
      }
      reportState();
    };

    const markInputStarted = () => {
      lastInputError = "";
      pendingInputs += 1;
      setStatus("Sending");
    };

    const markInputFinished = () => {
      pendingInputs = Math.max(0, pendingInputs - 1);
      if (!pendingInputs) {
        setStatus(lastInputError || readyStatus, Boolean(lastInputError));
      }
    };

    const send = async (payload) => {
      const viewportInput = payload.type === "click" || payload.type === "scroll";
      if (!token || !inspectMode && (!selectedPageId || changingTab) || (!inspectMode || viewportInput) && !streamReady) {
        lastInputError = token ? "Wait for the selected browser tab to appear" : "Live session unavailable";
        setStatus(lastInputError, true);
        return false;
      }
      if (payload.type !== "scroll" && wheelTimer) flushWheel();
      markInputStarted();
      const url = inputUrl();
      const dispatch = async () => {
        try {
          const response = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-HelloTest-Recorder-Token": token },
            body: JSON.stringify(payload)
          });

          if (!response.ok) {
            const body = await response.json().catch(() => null);
            throw new Error(body?.message || "Recorder input failed");
          }

          markInputFinished();
          return true;
        } catch (error) {
          pendingInputs = Math.max(0, pendingInputs - 1);
          lastInputError = error instanceof Error ? error.message : "Input failed";
          setStatus(lastInputError, true);
          return false;
        }
      };
      inputQueue = inputQueue.then(dispatch);
      return inputQueue;
    };

    const paintNextFrame = () => {
      if (decodingFrame || !pendingFrame || !screenContext) return;
      const { frame, generation } = pendingFrame;
      pendingFrame = null;
      decodingFrame = true;
      const image = new Image();
      const complete = () => {
        decodingFrame = false;
        paintNextFrame();
      };

      image.addEventListener("load", () => {
        if (generation !== streamGeneration) return complete();
        const width = Math.round(frame.metadata?.deviceWidth || image.naturalWidth || image.width || 0);
        const height = Math.round(frame.metadata?.deviceHeight || image.naturalHeight || image.height || 0);

        if (width && height && (screen.width !== width || screen.height !== height)) {
          screen.width = width;
          screen.height = height;
          resizeScreen();
        }

        screenContext.drawImage(image, 0, 0, screen.width || image.width, screen.height || image.height);
        streamReady = true;
        const dimensions = screen.width && screen.height ? screen.width + " x " + screen.height : "";
        if (dimensionText.textContent !== dimensions) dimensionText.textContent = dimensions;
        if (!pendingInputs) {
          setStatus(lastInputError || readyStatus, Boolean(lastInputError));
        } else reportState();
        complete();
      }, { once: true });

      image.addEventListener("error", () => {
        if (generation === streamGeneration) setStatus("Stream frame failed", true);
        complete();
      }, { once: true });

      image.src = "data:image/jpeg;base64," + frame.data;
    };

    const showClickMarker = (clientX, clientY) => {
      if (!clickMarker) return;
      if (clickMarkerTimer) {
        window.clearTimeout(clickMarkerTimer);
      }
      clickMarker.style.left = clientX + "px";
      clickMarker.style.top = clientY + "px";
      clickMarker.classList.add("is-visible");
      clickMarkerTimer = window.setTimeout(() => clickMarker.classList.remove("is-visible"), 180);
    };

    const connectStream = () => {
      stream?.close();
      stream = null;
      streamPageId = selectedPageId;
      streamReady = false;
      pendingFrame = null;
      streamGeneration += 1;
      if (!inspectMode && !selectedPageId) return setStatus("No open browser tabs", true);
      if (!window.EventSource || !token) {
        setStatus("Live stream unavailable", true);
        return;
      }

      const source = stream = new EventSource(streamUrl());

      source.addEventListener("open", () => {
        if (stream === source) setStatus(lastInputError || (streamReady ? readyStatus : "Connecting"), Boolean(lastInputError));
      });

      source.addEventListener("ready", () => {
        if (stream === source) setStatus(lastInputError || (streamReady ? readyStatus : "Connecting"), Boolean(lastInputError));
      });

      source.addEventListener("frame", (event) => {
        if (stream !== source) return;
        try {
          const frame = JSON.parse(event.data);
          if (!frame?.data) return;
          pendingFrame = { frame, generation: streamGeneration };
          paintNextFrame();
        } catch {
          setStatus("Stream frame failed", true);
        }
      });

      source.addEventListener("error", () => {
        if (stream !== source) return;
        streamReady = false;
        pendingFrame = null;
        streamGeneration += 1;
        setStatus("Reconnecting live stream", true);
      });
    };

    const refreshTabs = async () => {
      if (!token || refreshingTabs || changingTab) return;
      refreshingTabs = true;
      const epoch = tabEpoch;
      try {
        const response = await fetch(withToken(sessionPath + "/tabs"), { cache: "no-store", signal: AbortSignal.timeout(3000) });
        if (!response.ok) throw new Error("Browser tabs could not be loaded");
        const inventory = await response.json();
        if (epoch !== tabEpoch) return;
        const tabs = Array.isArray(inventory.tabs) ? inventory.tabs : [];
        if (!tabs.some(item => item.id === selectedPageId)) selectedPageId = inventory.active_page_id || tabs[0]?.id || "";
        const options = tabs.map((item, index) => [String(item.id), item.title || "Tab " + (index + 1)]);
        const signature = JSON.stringify(options);
        if (signature !== tabOptions) {
          tabOptions = signature;
          tabPicker.replaceChildren(...options.map(([value, label]) => new Option(label, value)));
        }
        tabPicker.value = selectedPageId;
        recorderTabs.hidden = tabs.length < 2;
        closeTabButton.disabled = tabs.length < 2;
        if (streamPageId !== selectedPageId || !stream && selectedPageId) {
          lastInputError = "";
          connectStream();
        }
      } catch (error) {
        if (!stream) setStatus(error.message || "Browser tabs could not be loaded", true);
      } finally { refreshingTabs = false; }
    };

    const manageTab = async (command, pageId) => {
      if (!pageId || changingTab || pendingInputs || wheelTimer) {
        tabPicker.value = selectedPageId;
        return;
      }
      changingTab = true;
      tabEpoch += 1;
      tabPicker.disabled = true;
      closeTabButton.disabled = true;
      setStatus(command === "close" ? "Closing tab" : "Switching tab");
      try {
        const response = await fetch(withToken(sessionPath + "/tabs/" + command), {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-HelloTest-Recorder-Token": token },
          body: JSON.stringify({page_id: pageId})
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || "Unable to change the selected tab");
        selectedPageId = result.active_page_id || "";
        lastInputError = "";
        connectStream();
      } catch (error) {
        setStatus(error.message || "Unable to change the selected tab", true);
      } finally {
        changingTab = false;
        tabPicker.disabled = false;
        closeTabButton.disabled = tabPicker.options.length < 2;
        tabPicker.value = selectedPageId;
        void refreshTabs();
      }
    };
    tabPicker?.addEventListener("change", () => void manageTab("activate", tabPicker.value));
    closeTabButton?.addEventListener("click", () => void manageTab("close", selectedPageId));

    const screenClick = (event, button) => {
      if (!screen.width || !screen.height) return;
      event.preventDefault();
      const rect = screen.getBoundingClientRect();
      const x = Math.round((event.clientX - rect.left) * (screen.width / rect.width));
      const y = Math.round((event.clientY - rect.top) * (screen.height / rect.height));
      showClickMarker(event.clientX, event.clientY);
      screen.focus({ preventScroll: true });
      send({ type: "click", x, y, button, click_count: button === "left" && event.detail === 2 ? 2 : 1 });
    };
    screen.addEventListener("click", (event) => screenClick(event, "left"));
    screen.addEventListener("contextmenu", (event) => screenClick(event, "right"));

    screen.addEventListener("keydown", (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      // Shift+Tab leaves the remote canvas so local controls remain reachable.
      if (event.key === "Tab" && event.shiftKey) return;
      if (event.key.length === 1) {
        event.preventDefault();
        send({ type: "type", text: event.key });
        return;
      }
      if (["Enter", "Tab", "Escape", "Backspace", "Delete", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        send({ type: "press", key: event.key });
      }
    });

    const flushWheel = () => {
      if (!wheelTimer) return;
      window.clearTimeout(wheelTimer);
      wheelTimer = null;
      const payload = { type: "scroll", delta_x: wheelDeltaX, delta_y: wheelDeltaY, ...wheelPoint };
      wheelDeltaX = 0;
      wheelDeltaY = 0;
      wheelPoint = null;
      send(payload);
    };

    screen.addEventListener("wheel", (event) => {
      if (event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      if (!streamReady || changingTab) return;
      const rect = screen.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) wheelPoint = {
        x: Math.max(0, Math.round((event.clientX - rect.left) * screen.width / rect.width)),
        y: Math.max(0, Math.round((event.clientY - rect.top) * screen.height / rect.height))
      };
      const linePixels = 16;
      wheelDeltaX += event.deltaX * (event.deltaMode === 1 ? linePixels : event.deltaMode === 2 ? screen.width : 1);
      wheelDeltaY += event.deltaY * (event.deltaMode === 1 ? linePixels : event.deltaMode === 2 ? screen.height : 1);
      if (!wheelTimer) wheelTimer = window.setTimeout(flushWheel, 80);
    }, { passive: false });

    const closeActionPanel = (restoreFocus = false) => {
      const activeToggle = addressToggle.getAttribute("aria-expanded") === "true" ? addressToggle : typeToggle;
      actionPanel.hidden = true;
      addressForm.hidden = true;
      textForm.hidden = true;
      addressToggle.setAttribute("aria-expanded", "false");
      typeToggle.setAttribute("aria-expanded", "false");
      if (restoreFocus) activeToggle.focus();
    };

    const openActionPanel = (action) => {
      const showAddress = action === "address";
      const activeToggle = showAddress ? addressToggle : typeToggle;
      const wasOpen = !actionPanel.hidden && activeToggle.getAttribute("aria-expanded") === "true";
      closeActionPanel();
      moreControls.open = false;
      if (wasOpen) return;
      actionPanel.hidden = false;
      addressForm.hidden = !showAddress;
      textForm.hidden = showAddress;
      activeToggle.setAttribute("aria-expanded", "true");
      window.requestAnimationFrame(() => (showAddress ? address : textInput).focus());
    };

    addressToggle.addEventListener("click", () => openActionPanel("address"));
    typeToggle.addEventListener("click", () => openActionPanel("type"));
    document.querySelectorAll("[data-close-action]").forEach((button) => {
      button.addEventListener("click", () => closeActionPanel(true));
    });

    addressForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const goButton = document.getElementById("goButton");
      if (goButton.disabled || !address.value.trim()) return;
      goButton.disabled = true;
      const succeeded = await send({ type: "goto", url: address.value.trim() });
      goButton.disabled = false;
      if (succeeded) {
        closeActionPanel();
        screen.focus({ preventScroll: true });
      }
    });

    textForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const typeButton = document.getElementById("typeButton");
      if (typeButton.disabled || !textInput.value) return;
      typeButton.disabled = true;
      const succeeded = await send({ type: "type", text: textInput.value });
      typeButton.disabled = false;
      if (succeeded) {
        textInput.value = "";
        closeActionPanel();
        screen.focus({ preventScroll: true });
      }
    });

    [address, textInput].forEach((input) => {
      input.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          closeActionPanel(true);
        }
      });
    });

    document.querySelectorAll("[data-key]").forEach((button) => {
      button.addEventListener("click", () => {
        send({ type: "press", key: button.getAttribute("data-key") });
        moreControls.open = false;
        screen.focus({ preventScroll: true });
      });
    });

    document.addEventListener("pointerdown", (event) => {
      if (moreControls.open && !moreControls.contains(event.target)) {
        moreControls.open = false;
      }
    });

    moreControls.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        moreControls.open = false;
        moreControls.querySelector("summary").focus();
      }
    });

    window.addEventListener("message", async (event) => {
      if (!embeddedInspect || event.source !== window.parent || event.origin !== parentOrigin) return;
      const message = event.data;
      if (!message || message.type !== "hellotest:recorder:command" || message.session_id !== sessionId
        || message.frame_id !== parentFrameId || typeof message.value !== "string") return;
      if (message.command === "scale") {
        if (!["fit", "actual", "toggle"].includes(message.value)) return;
        setActualSize(message.value === "fit" ? false : message.value === "actual" ? true : !actualSize);
        return;
      }
      let payload;
      if (message.command === "navigate" && message.value.trim()) payload = { type: "goto", url: message.value.trim() };
      else if (message.command === "type" && message.value) payload = { type: "type", text: message.value };
      else if (message.command === "key" && ["Enter", "Tab", "Escape", "Backspace", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(message.value)) payload = { type: "press", key: message.value };
      if (payload && await send(payload)) screen.focus({ preventScroll: true });
    });

    reportState();
    if (inspectMode) connectStream();
    else if (token) {
      void refreshTabs();
      const tabPoll = window.setInterval(refreshTabs, 750);
      window.addEventListener("pagehide", () => { window.clearInterval(tabPoll); stream?.close(); }, { once: true });
    } else setStatus("Live session unavailable", true);
  </script>
</body>
</html>`;
};

const stopSession = async (session: RecorderSession) => {
  if (session.status === "running") {
    await boundedRecorderEvidence(Promise.all(session.context.pages().flatMap(page => page.frames()).map(frame => frame.evaluate(async () => {
      const recorderWindow = window as typeof window & { __hellotestRecorderFlush?: () => Promise<void> };
      await recorderWindow.__hellotestRecorderFlush?.();
    }).catch(() => undefined))));
    await boundedRecorderEvidence(Promise.all([...(pendingRecorderEvidence.get(session) || [])]));
    session.status = "stopped";
  }

  session.stopped_at = session.stopped_at || new Date().toISOString();
  await session.context.close().catch(() => undefined);
  await session.inspection_proxy?.close().catch(() => undefined);
  await rm(session.user_data_dir, { recursive: true, force: true }).catch(() => undefined);
};

const stopOrphanedSessions = async (logger: FastifyBaseLogger) => {
  const now = Date.now();

  for (const session of sessions.values()) {
    if (session.status !== "running" || (session.paused && session.purpose !== "repository-inspect")) {
      continue;
    }

    const lastActivity = Date.parse(session.last_activity_at || session.started_at);

    if (Number.isFinite(lastActivity) && now - lastActivity <= RECORDER_ORPHAN_TTL_MS) {
      continue;
    }

    session.error = "Recorder session auto-stopped after more than 3 minutes without live-view or input activity.";
    logger.warn(
      {
        sessionId: session.id,
        started_at: session.started_at,
        last_activity_at: session.last_activity_at,
        orphan_ttl_ms: RECORDER_ORPHAN_TTL_MS
      },
      "Recorder orphan session auto-stopped"
    );
    await stopSession(session);
  }
};

export const registerRecorderRoutes = async (app: FastifyInstance) => {
  const agentToken = normalizeText(process.env.HELLOTEST_INSPECTOR_TOKEN);
  const secret = resolveTestEngineSharedSecret();
  const isPrivileged = (request: FastifyRequest) => Boolean(secret.secret && extractTestEngineSecrets(request).some(value => constantTimeSecretMatches(value, secret.secret!)));
  app.addHook("preHandler", async (request, reply) => {
    const pathname = request.url.split("?")[0];
    if (!pathname.startsWith("/api/v1/recorder/")) return;
    const id = (request.params as { id?: string })?.id;
    const session = id ? sessions.get(id) : undefined;
    const paired = Boolean(agentToken && constantTimeSecretMatches(String(request.headers["x-hellotest-agent-token"] || ""), agentToken));
    const scoped = Boolean(session && requireRecorderToken(request, session));
    const repositoryCreate = pathname === "/api/v1/recorder/sessions" && request.method === "POST"
      && (request.body as { purpose?: string })?.purpose === "repository-inspect";
    if ((agentToken && !paired && !scoped)
      || (!agentToken && (repositoryCreate || session?.purpose === "repository-inspect") && !scoped && !isPrivileged(request))) {
      reply.code(401).send({ code: agentToken ? "INSPECTION_AGENT_UNPAIRED" : "INSPECTION_AUTH_REQUIRED", message: agentToken ? "Pair this local inspection agent from HelloTest before connecting." : "Protected inspection session requires authorization." });
    }
  });
  app.get("/api/v1/recorder/agent/status", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    if (!agentToken) { reply.code(409); return { ready: false, code: "INSPECTION_AGENT_NOT_CONFIGURED", message: "Restart the local agent using the pairing command from Object Repository." }; }
    const ready = await access(chromium.executablePath()).then(() => true, () => false);
    const execution = (app as FastifyInstance & { pairedLocalExecution?: { agent_id: string; execution_protocol_version: number; local_execution: boolean; parameter_expressions_v1?: boolean; recorded_waits_v1?: boolean; recorded_locators_v1?: boolean; recorded_browser_contexts_v1?: boolean; api_response_bindings_v1?: boolean } }).pairedLocalExecution;
    return { ready, service: "hellotest-inspection-agent", protocol_version: 1,
      agent_id: execution?.agent_id || null,
      execution_protocol_version: execution?.execution_protocol_version || null,
      supported_web_engines: execution ? ["playwright"] : [],
      capabilities: { repository_inspection: true, local_execution: Boolean(execution?.local_execution), local_browser_build: Boolean(execution?.local_execution), parameter_expressions_v1: execution?.parameter_expressions_v1 === true,
        recorded_waits_v1: execution?.recorded_waits_v1 === true,
        recorded_locators_v1: execution?.recorded_locators_v1 === true,
        recorded_browser_contexts_v1: execution?.recorded_browser_contexts_v1 === true,
        api_response_bindings_v1: execution?.api_response_bindings_v1 === true,
        playwright_mcp_runtime: (app as FastifyInstance & { playwrightMcpRuntime?: unknown }).playwrightMcpRuntime || null },
      ...(ready ? {} : { message: "Chromium is not installed. Run the setup command again to install Playwright browsers." }) };
  });
  const cleanupTimer = setInterval(() => {
    void stopOrphanedSessions(app.log);
  }, RECORDER_CLEANUP_INTERVAL_MS);

  app.addHook("onClose", async () => {
    clearInterval(cleanupTimer);
    await Promise.all([...sessions.values()].map(stopSession));
  });

  app.get("/api/v1/recorder/sessions", async () => ({
    items: [...sessions.values()].filter(session => session.purpose !== "repository-inspect").map((session) => serializeSession(session))
  }));

  app.get("/api/v1/recorder/sessions/:id", async (request, reply) => {
    const params = request.params as { id: string };
    const session = sessions.get(params.id);

    if (!session) {
      reply.code(404);
      return { message: "Recorder session not found" };
    }

    return serializeSession(session);
  });

  app.get("/api/v1/recorder/sessions/:id/tabs", async (request, reply) => {
    const params = request.params as { id: string };
    const session = sessions.get(params.id);

    if (!session) {
      reply.code(404);
      return { message: "Recorder session not found" };
    }

    const pages = session.context.pages().filter((page) => !page.isClosed());
    const activePage = pages.length ? await resolveActivePage(session) : null;
    const activePageId = getRecorderPageId(activePage);

    return {
      session_id: session.id,
      active_page_id: activePageId,
      tabs: await Promise.all(pages.map(async (page) => ({
        ...await serializeRecorderPage(page),
        active: getRecorderPageId(page) === activePageId
      })))
    };
  });

  app.post("/api/v1/recorder/sessions/:id/tabs/activate", async (request, reply) => {
    const params = request.params as { id: string };
    const body = request.body as { page_id?: string | null } | null;
    const session = sessions.get(params.id);
    if (!session) {
      reply.code(404);
      return { message: "Recorder session not found" };
    }
    if (!requireRecorderToken(request, session)) {
      reply.code(403);
      return { message: "Recorder live view token is invalid or expired" };
    }
    if (session.status !== "running") {
      reply.code(409);
      return { message: "Recorder session is not running" };
    }
    const pageId = normalizeText(body?.page_id);
    if (!pageId) {
      reply.code(400);
      return { message: "page_id is required" };
    }
    try {
      const page = await resolveRecorderPage(session, pageId);
      await Promise.all(page.frames().map(installRecorderDocument));
      await page.bringToFront();
      if (session.purpose !== 'repository-inspect' && session.active_page_id !== pageId) {
        pushRecorderAction(session, { type: 'tab', locator: 'browser.tab', text: 'Tab activated', url: page.url(),
          page_id: pageId, source: 'remote-control' });
      }
      session.active_page_id = getRecorderPageId(page);
      touchSession(session);
      return { session_id: session.id, active_page_id: session.active_page_id, page: await serializeRecorderPage(page) };
    } catch (error) {
      reply.code(409);
      return { message: error instanceof Error ? error.message : "Unable to activate the selected browser tab" };
    }
  });

  app.post('/api/v1/recorder/sessions/:id/tabs/close', async (request, reply) => {
    const session = sessions.get((request.params as { id: string }).id);
    if (!session) return reply.code(404).send({ message: 'Recorder session not found' });
    if (!requireRecorderToken(request, session)) return reply.code(403).send({ message: 'Recorder live view token is invalid or expired' });
    if (session.status !== 'running' || session.purpose === 'repository-inspect') return reply.code(409).send({ message: 'Closing a tab requires a running recording session.' });
    const pageId = normalizeText((request.body as { page_id?: string } | null)?.page_id);
    if (!pageId) return reply.code(400).send({ message: 'page_id is required' });
    if (session.context.pages().filter(page => !page.isClosed()).length <= 1) return reply.code(409).send({ message: 'Keep one browser tab open while recording.' });
    try {
      const page = await resolveRecorderPage(session, pageId);
      const url = page.url();
      await Promise.all([page.waitForEvent('close', { timeout: 5000 }), page.close({ runBeforeUnload: true })]);
      pushRecorderAction(session, { type: 'tab', locator: 'browser.tab', text: 'Tab closed', url, page_id: pageId, source: 'remote-control' });
      touchSession(session);
      return { session_id: session.id, active_page_id: session.active_page_id };
    } catch (error) {
      return reply.code(409).send({ message: error instanceof Error ? error.message : 'Unable to close the selected browser tab' });
    }
  });

  app.post("/api/v1/recorder/sessions/:id/inspect/start", async (request, reply) => {
    const params = request.params as { id: string };
    const body = request.body as { page_id?: string | null } | null;
    const session = sessions.get(params.id);

    if (!session) {
      reply.code(404);
      return { message: "Recorder session not found" };
    }

    if (session.status !== "running") {
      reply.code(409);
      return { message: "Recorder session is not running" };
    }

    try {
      const page = await resolveRecorderPage(session, body?.page_id);
      await page.bringToFront().catch(() => undefined);
      await installInspectMode(page);
      inspectResults.delete(`${session.id}:${getRecorderPageId(page) || ""}`);
      touchSession(session);

      return {
        ok: true,
        page: await serializeRecorderPage(page)
      };
    } catch (error) {
      reply.code(409);
      return {
        message: error instanceof Error ? error.message : "Unable to start inspect mode"
      };
    }
  });

  app.post("/api/v1/recorder/sessions/:id/inspect/stop", async (request, reply) => {
    const params = request.params as { id: string };
    const body = request.body as { page_id?: string | null } | null;
    const session = sessions.get(params.id);

    if (!session) {
      reply.code(404);
      return { message: "Recorder session not found" };
    }

    if (session.status !== "running") {
      reply.code(409);
      return { message: "Recorder session is not running" };
    }

    try {
      const page = await resolveRecorderPage(session, body?.page_id);
      await stopInspectMode(page);
      touchSession(session);
      return { ok: true, page: await serializeRecorderPage(page) };
    } catch (error) {
      reply.code(409);
      return {
        message: error instanceof Error ? error.message : "Unable to stop inspect mode"
      };
    }
  });

  app.post("/api/v1/recorder/sessions/:id/highlight", async (request, reply) => {
    const params = request.params as { id: string };
    const body = request.body as { page_id?: string | null; expected_page_url?: string | null; locator?: string | null; label?: string | null; retain_existing?: boolean; clear_existing?: boolean; scroll_into_view?: boolean } | null;
    const session = sessions.get(params.id);
    const locator = normalizeText(body?.locator);

    if (!session) {
      reply.code(404);
      return { message: "Recorder session not found" };
    }
    if (session.status !== "running") {
      reply.code(409);
      return { message: "Recorder session is not running" };
    }
    if (!locator && body?.clear_existing !== true) {
      reply.code(400);
      return { message: "Locator is required for browser highlighting" };
    }

    try {
      const page = await resolveRecorderPage(session, body?.page_id);
      if (body?.expected_page_url && page.url() !== body.expected_page_url) throw new Error("The captured browser tab has navigated. Return to the captured screen before highlighting.");
      await page.bringToFront().catch(() => undefined);
      if (body?.clear_existing === true) {
        await clearRepositoryHighlights(page);
        touchSession(session);
        return { cleared: true };
      }
      const scrollIntoView = typeof body?.scroll_into_view === "boolean" ? body.scroll_into_view : body?.retain_existing !== true;
      const result = await highlightRepositoryElement(page, locator as string, normalizeText(body?.label), body?.retain_existing === true, scrollIntoView);
      touchSession(session);
      if (!result.found) {
        reply.code(404);
      }
      return result.found ? result : { message: "Field locator was not found on the selected browser tab", ...result };
    } catch (error) {
      reply.code(409);
      return { message: error instanceof Error ? error.message : "Unable to highlight repository field" };
    }
  });

  app.post("/api/v1/recorder/sessions/:id/inspect/validate", async (request, reply) => {
    const params = request.params as { id: string };
    const body = request.body as {
      page_id?: string | null;
      expected_page_url?: string | null;
      fields?: Array<{ locator?: string | null; name?: string | null }>;
    } | null;
    const session = sessions.get(params.id);

    if (!session) {
      reply.code(404);
      return { message: "Recorder session not found" };
    }
    if (session.status !== "running") {
      reply.code(409);
      return { message: "Recorder session is not running" };
    }

    const requestedFields = Array.isArray(body?.fields)
      ? body.fields
          .map((field) => ({ locator: normalizeText(field?.locator), name: normalizeText(field?.name) }))
          .filter((field): field is { locator: string; name: string | null } => Boolean(field.locator))
      : [];
    if (!requestedFields.length) {
      reply.code(400);
      return { message: "Select at least one locator to validate" };
    }
    if (requestedFields.length > REPOSITORY_VALIDATION_FIELD_LIMIT) {
      reply.code(400);
      return { message: `Locator validation is limited to ${REPOSITORY_VALIDATION_FIELD_LIMIT} fields per save` };
    }

    try {
      const page = await resolveRecorderPage(session, body?.page_id);
      if (body?.expected_page_url && page.url() !== body.expected_page_url) throw new Error("The captured browser tab has navigated. Return to the captured screen or inspect its current fields.");
      await page.bringToFront().catch(() => undefined);
      await clearRepositoryHighlights(page).catch(() => undefined);

      const fields = await Promise.all(requestedFields.map((field) => captureValidatedRepositoryLocator(page, field)));
      const [pageTitle, screenDom, accessibilityTree, screenshot] = await Promise.all([
        resolvePageTitle(page),
        page.evaluate(() => {
          const source = document.documentElement;
          if (!source) return "";
          const cloned = source.cloneNode(true) as HTMLElement;
          cloned.querySelectorAll("input,textarea,select,option").forEach((node) => {
            node.removeAttribute("value");
            node.removeAttribute("selected");
            if (node instanceof HTMLTextAreaElement) node.textContent = "";
          });
          cloned.querySelectorAll("[data-hellotest-inspect-highlight='true'],[data-hellotest-inspect-selection='true'],[data-hellotest-repository-highlight='true']").forEach((node) => {
            const target = node as HTMLElement;
            target.style.outline = "";
            target.style.outlineOffset = "";
            target.style.borderRadius = "";
            target.style.boxShadow = "";
            Object.keys(target.dataset).filter((key) => key.startsWith("hellotest")).forEach((key) => delete target.dataset[key]);
          });
          return cloned.outerHTML.slice(0, 100_000);
        }).catch(() => ""),
        page.locator("body").ariaSnapshot({ timeout: 2_000 }).catch(() => ""),
        page.screenshot({
          type: "jpeg",
          quality: SCREENCAST_QUALITY,
          fullPage: false,
          caret: "initial",
          timeout: 5_000
        }).catch(() => null)
      ]);
      const capturedAt = new Date().toISOString();
      const pageUrl = page.url();
      if (body?.expected_page_url && pageUrl !== body.expected_page_url) throw new Error("The captured browser tab changed during validation. Reinspect the current screen.");
      const allUnique = fields.every((field) => field.is_unique);
      touchSession(session);

      return {
        validated_at: capturedAt,
        page_id: getRecorderPageId(page),
        page_title: pageTitle,
        page_url: pageUrl,
        all_unique: allUnique,
        unique_count: fields.filter((field) => field.is_unique).length,
        screen_dom: screenDom || null,
        accessibility_tree: accessibilityTree || null,
        screen_fingerprint: createHash("sha256").update(`${pageUrl}\n${screenDom}`).digest("hex"),
        screen_screenshot_url: screenshot ? `data:image/jpeg;base64,${screenshot.toString("base64")}` : null,
        fields
      };
    } catch (error) {
      reply.code(409);
      return {
        message: error instanceof Error ? error.message : "Unable to validate selected repository locators"
      };
    }
  });

  app.get("/api/v1/recorder/sessions/:id/inspect/result", async (request, reply) => {
    const params = request.params as { id: string };
    const query = request.query as { page_id?: string | null };
    const session = sessions.get(params.id);

    if (!session) {
      reply.code(404);
      return { message: "Recorder session not found" };
    }

    try {
      const page = await resolveRecorderPage(session, query.page_id);
      const pageId = getRecorderPageId(page);
      const cacheKey = `${session.id}:${pageId || ""}`;

      const pageUrl = page.url();
      const pageOrigin = recorderOrigin(pageUrl);
      const captured = (await Promise.all(page.frames().map(async frame => {
        const framePath = frame === page.mainFrame() ? [] : await boundedRecorderEvidence(captureRecorderFramePath(frame, pageOrigin));
        if (!framePath) return [];
        const elements = await frame.evaluate(() => {
          const inspectWindow = window as typeof window & {
            __hellotestInspectResult?: unknown;
            __hellotestInspectSelections?: unknown[];
          };
          const queued = Array.isArray(inspectWindow.__hellotestInspectSelections)
            ? inspectWindow.__hellotestInspectSelections
            : [];
          const latest = inspectWindow.__hellotestInspectResult;
          const selections = queued.length ? queued : latest ? [latest] : [];
          inspectWindow.__hellotestInspectSelections = [];
          inspectWindow.__hellotestInspectResult = null;
          return selections;
        }).catch(() => []) as RecorderInspectElement[];
        return elements.map(element => ({ frame, framePath, element }));
      }))).flat();

      const validElements = captured.filter(({ element }) =>
        element
        && typeof element === "object"
        && typeof element.locator === "string"
        && Boolean(element.locator)
      );

      if (!validElements.length) {
        reply.code(204);
        return "";
      }

      const [pageTitle, screenDom, accessibilityTree, screenshot] = await Promise.all([
        resolvePageTitle(page),
        page.evaluate(() => {
          const source = document.documentElement;
          if (!source) return "";
          const cloned = source.cloneNode(true) as HTMLElement;
          cloned.querySelectorAll("input,textarea,select,option").forEach((node) => {
            node.removeAttribute("value");
            node.removeAttribute("selected");
            if (node instanceof HTMLTextAreaElement) node.textContent = "";
          });
          cloned.querySelectorAll("[data-hellotest-inspect-highlight='true'],[data-hellotest-inspect-selection='true'],[data-hellotest-repository-highlight='true']").forEach((node) => {
            const target = node as HTMLElement;
            target.style.outline = target.dataset.hellotestRepositoryPreviousOutline || target.dataset.hellotestInspectPreviousOutline || target.dataset.hellotestPreviousOutline || "";
            target.style.outlineOffset = target.dataset.hellotestRepositoryPreviousOutlineOffset || target.dataset.hellotestInspectPreviousOutlineOffset || "";
            target.style.borderRadius = target.dataset.hellotestRepositoryPreviousBorderRadius || target.dataset.hellotestInspectPreviousBorderRadius || "";
            target.style.boxShadow = target.dataset.hellotestRepositoryPreviousBoxShadow || target.dataset.hellotestInspectPreviousBoxShadow || target.dataset.hellotestPreviousBoxShadow || "";
            delete target.dataset.hellotestRepositoryPreviousOutline;
            delete target.dataset.hellotestRepositoryPreviousOutlineOffset;
            delete target.dataset.hellotestRepositoryPreviousBorderRadius;
            delete target.dataset.hellotestRepositoryPreviousBoxShadow;
            delete target.dataset.hellotestRepositoryHighlight;
            delete target.dataset.hellotestInspectPreviousOutline;
            delete target.dataset.hellotestInspectPreviousOutlineOffset;
            delete target.dataset.hellotestInspectPreviousBorderRadius;
            delete target.dataset.hellotestInspectPreviousBoxShadow;
            delete target.dataset.hellotestPreviousOutline;
            delete target.dataset.hellotestPreviousBoxShadow;
            delete target.dataset.hellotestInspectHighlight;
            delete target.dataset.hellotestInspectSelection;
          });
          return cloned.outerHTML.slice(0, 100_000);
        }).catch(() => ""),
        page.locator("body").ariaSnapshot({ timeout: 2_000 }).catch(() => ""),
        page.screenshot({
          type: "jpeg",
          quality: SCREENCAST_QUALITY,
          fullPage: true,
          caret: "initial",
          timeout: 5_000
        }).catch(() => null)
      ]);
      const checkedSelections = await Promise.all(validElements.map(async ({ frame, framePath, element }) => {
        const validatedCandidates = await validateInspectionLocatorCandidates(frame, element.locator_candidates || [], element.selection_token);
        const seed = validatedCandidates.find(candidate => candidate.matchCount === 1);
        if (seed && element.selection_token) {
          const native = await boundedRecorderEvidence(normalizeCapturedCodegenLocator(frame, seed.locator, { kind: "inspection", token: element.selection_token }), 300);
          if (native) {
            const existing = validatedCandidates.findIndex(candidate => candidate.locator === native.locator);
            const preferred = codegenPriority(native.strength, seed.strategy);
            const confidenceScore = native.strength === "contract" ? 0.99 : native.strength === "semantic" ? 0.96 : 0.72;
            const warning = native.strength === "text" ? "Visible copy can change with content or localization." : null;
            const codegenCandidate = { locator: native.locator, strategy: "Playwright Codegen", matchCount: 1, confidenceScore, warning,
              recommended: !warning, stabilitySignals: ["Playwright-generated locator", "verified against the selected element"] };
            if (existing !== -1) validatedCandidates.splice(existing, 1);
            validatedCandidates.splice(preferred ? 0 : existing === -1 ? validatedCandidates.length : existing, 0, codegenCandidate);
          }
        }
        const primary = validatedCandidates.find(candidate => candidate.matchCount === 1);
        if (element.selection_token) await frame.evaluate(token => {
          (window as typeof window & { __hellotestInspectTargets?: Map<string, Element> }).__hellotestInspectTargets?.delete(token);
        }, element.selection_token).catch(() => undefined);
        if (!primary) return null;
        element = { ...element, locator: primary.locator, locator_kind: primary.strategy, locator_candidates: validatedCandidates };
        if (framePath.length) {
          const currentPath = await boundedRecorderEvidence(captureRecorderFramePath(frame, pageOrigin));
          if (JSON.stringify(currentPath) !== JSON.stringify(framePath) || page.url() !== pageUrl) return null;
          const scope = (locator: string) => repositoryFrameLocator(framePath, locator);
          element = { ...element, locator: scope(primary.locator), locator_candidates: validatedCandidates.map(candidate => ({ ...candidate, locator: scope(candidate.locator) })) };
        }
        const target = resolveInspectionRepositoryLocator(page, element.locator);
        const [elementScreenshot, ancestorScreenshot] = await Promise.all([
          captureRepositoryElementScreenshot(page, target),
          framePath.length ? null : target.evaluate(selected => {
            const ancestor = selected.closest("form,[role=dialog],section,fieldset,main,article") || selected.parentElement;
            return ancestor?.getBoundingClientRect().toJSON() as RecorderElementRect | undefined;
          }, undefined, { timeout: 1_200 }).then(rect => captureRepositoryViewportClip(page, rect || null)).catch(() => null)
        ]);
        return {
          element,
          element_screenshot_url: elementScreenshot ? `data:image/jpeg;base64,${elementScreenshot.toString("base64")}` : null,
          ancestor_screenshot_url: ancestorScreenshot ? `data:image/jpeg;base64,${ancestorScreenshot.toString("base64")}` : null
        };
      }));
      const selections = checkedSelections.filter((selection): selection is RecorderInspectSelectionResult => selection !== null);
      if (!selections.length) {
        throw new Error("The captured field could not be verified in the current browser. Inspect the field again before saving.");
      }
      const primarySelection = selections.at(-1) as RecorderInspectSelectionResult;
      const popup = await page.opener().catch(() => null);
      if (page.url() !== pageUrl) throw new Error("The selected browser tab navigated during capture. Inspect its current fields.");
      const popupUrl = popup && recorderOrigin(pageUrl) ? new URL(pageUrl) : null;

      const result: RecorderInspectResult = {
        captured_at: new Date().toISOString(),
        page_id: pageId,
        ...(popupUrl ? {
          repository_page_scope: "popup" as const,
          repository_page_url: popupUrl.origin + popupUrl.pathname,
          ...(popupUrl.search || popupUrl.hash ? { observed_route_sha256: createHash("sha256").update(popupUrl.href).digest("hex") } : {})
        } : {}),
        page_title: pageTitle,
        page_url: pageUrl,
        screen_dom: screenDom || null,
        accessibility_tree: accessibilityTree || null,
        screen_fingerprint: createHash("sha256").update(`${pageUrl}\n${screenDom}`).digest("hex"),
        screen_screenshot_url: screenshot ? `data:image/jpeg;base64,${screenshot.toString("base64")}` : null,
        element_screenshot_url: primarySelection.element_screenshot_url,
        ancestor_screenshot_url: primarySelection.ancestor_screenshot_url,
        element: primarySelection.element,
        selections
      };

      inspectResults.set(cacheKey, result);
      touchSession(session);
      return result;
    } catch (error) {
      reply.code(409);
      return {
        message: error instanceof Error ? error.message : "Unable to read inspect result"
      };
    }
  });

  app.get("/api/v1/recorder/sessions/:id/live", async (request, reply) => {
    const params = request.params as { id: string };
    const session = sessions.get(params.id);

    if (!session) {
      reply.code(404);
      return { message: "Recorder session not found" };
    }

    if (!requireRecorderToken(request, session)) {
      reply.code(403);
      return { message: "Recorder live view token is invalid or expired" };
    }

    touchSession(session);
    reply
      .header("Cache-Control", `private, max-age=${LIVE_VIEW_HTML_CACHE_SECONDS}`)
      .type("text/html; charset=utf-8");
    return renderLiveViewHtml(session);
  });

  app.get("/api/v1/recorder/sessions/:id/stream", async (request, reply) => {
    const params = request.params as { id: string };
    const query = request.query as { page_id?: string | null };
    const session = sessions.get(params.id);

    if (!session) {
      reply.code(404);
      return { message: "Recorder session not found" };
    }

    if (!requireRecorderToken(request, session)) {
      reply.code(403);
      return { message: "Recorder live view token is invalid or expired" };
    }

    if (session.status !== "running") {
      reply.code(409);
      return { message: "Recorder session is not running" };
    }

    let client: Awaited<ReturnType<BrowserContext["newCDPSession"]>> | null = null;
    let closed = false;
    let keepAlive: NodeJS.Timeout | null = null;
    let pendingFrame: { data: string; metadata: object } | null = null;
    let waitingForDrain = false;

    const canWrite = () => !closed && !reply.raw.destroyed && !reply.raw.writableEnded;
    const writeEvent = (event: string, payload: unknown) => {
      if (canWrite()) reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    const publishFrame = () => {
      if (!pendingFrame || waitingForDrain || !canWrite()) return;
      if (reply.raw.writableNeedDrain) {
        waitingForDrain = true;
        reply.raw.once("drain", onDrain);
        return;
      }
      const frame = pendingFrame;
      pendingFrame = null;
      writeEvent("frame", frame);
    };
    const onDrain = () => { waitingForDrain = false; publishFrame(); };

    const cleanup = async () => {
      if (closed) {
        return;
      }

      closed = true;
      pendingFrame = null;
      reply.raw.off("drain", onDrain);

      if (keepAlive) {
        clearInterval(keepAlive);
      }

      await client?.send("Page.stopScreencast").catch(() => undefined);
      await client?.detach().catch(() => undefined);
    };

    try {
      const page = await resolveRecorderPage(session, normalizeText(query?.page_id));
      touchSession(session);
      client = await session.context.newCDPSession(page);
      if (reply.raw.destroyed || request.raw.aborted) return await cleanup();

      reply.hijack();
      reply.raw.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no"
      });
      reply.raw.write(": connected\n\n");

      reply.raw.once("close", () => {
        void cleanup();
      });

      keepAlive = setInterval(() => {
        if (canWrite()) {
          touchSession(session);
          if (!reply.raw.writableNeedDrain) reply.raw.write(": keep-alive\n\n");
        }
      }, 15_000);

      client.on("Page.screencastFrame", (event) => {
        const frame = event as {
          data?: string;
          sessionId?: number;
          metadata?: {
            deviceWidth?: number;
            deviceHeight?: number;
            pageScaleFactor?: number;
            offsetTop?: number;
            scrollOffsetX?: number;
            scrollOffsetY?: number;
            timestamp?: number;
          };
        };

        if (!frame.data || frame.sessionId === undefined) {
          return;
        }

        pendingFrame = { data: frame.data, metadata: frame.metadata || {} };
        publishFrame();
        touchSession(session);
        void client?.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => undefined);
      });

      await client.send("Page.startScreencast", {
        format: "jpeg",
        quality: SCREENCAST_QUALITY,
        everyNthFrame: SCREENCAST_EVERY_NTH_FRAME
      });
      writeEvent("ready", {
        format: "jpeg",
        quality: SCREENCAST_QUALITY,
        everyNthFrame: SCREENCAST_EVERY_NTH_FRAME
      });
    } catch (error) {
      if (reply.sent) {
        const message = error instanceof Error ? error.message : "Unable to start recorder stream";
        if (!reply.raw.destroyed && !reply.raw.writableEnded) {
          reply.raw.write(`event: error\n`);
          reply.raw.write(`data: ${JSON.stringify({ message })}\n\n`);
        }
        await cleanup();
        reply.raw.end();
        return;
      }

      await cleanup();
      reply.code(409);
      return {
        message: error instanceof Error ? error.message : "Unable to start recorder stream"
      };
    }
  });

  app.get("/api/v1/recorder/sessions/:id/screenshot", async (request, reply) => {
    const params = request.params as { id: string };
    const query = request.query as { page_id?: string | null };
    const session = sessions.get(params.id);

    if (!session) {
      reply.code(404);
      return { message: "Recorder session not found" };
    }

    if (!requireRecorderToken(request, session)) {
      reply.code(403);
      return { message: "Recorder live view token is invalid or expired" };
    }

    try {
      const page = await resolveRecorderPage(session, normalizeText(query?.page_id));
      touchSession(session);
      const screenshot = await page.screenshot({
        type: "jpeg",
        quality: SCREENCAST_QUALITY,
        fullPage: false,
        caret: "initial",
        timeout: 5_000
      });

      reply
        .header("Cache-Control", "no-store")
        .type("image/jpeg");
      return screenshot;
    } catch (error) {
      reply.code(409);
      return {
        message: error instanceof Error ? error.message : "Unable to capture recorder screenshot"
      };
    }
  });

  app.post("/api/v1/recorder/sessions/:id/input", async (request, reply) => {
    const params = request.params as { id: string };
    const query = request.query as { page_id?: string | null };
    const session = sessions.get(params.id);

    if (!session) {
      reply.code(404);
      return { message: "Recorder session not found" };
    }

    if (!requireRecorderToken(request, session)) {
      reply.code(403);
      return { message: "Recorder live view token is invalid or expired" };
    }

    if (session.status !== "running") {
      reply.code(409);
      return { message: "Recorder session is not running" };
    }

    const body = request.body as {
      type?: string;
      x?: unknown;
      y?: unknown;
      text?: unknown;
      key?: unknown;
      button?: unknown;
      click_count?: unknown;
      url?: unknown;
      delta_x?: unknown;
      delta_y?: unknown;
    } | null;
    const type = normalizeText(body?.type);

    try {
      const page = await resolveRecorderPage(session, normalizeText(query?.page_id));
      touchSession(session);

      if (type === "click") {
        const x = normalizePositiveNumber(body?.x);
        const y = normalizePositiveNumber(body?.y);
        const button = body?.button ?? 'left';
        const clickCount = body?.click_count ?? 1;

        if (x === null || y === null) {
          reply.code(400);
          return { message: "click input requires non-negative x and y coordinates" };
        }
        if (button !== 'left' && button !== 'right' || clickCount !== 1 && (clickCount !== 2 || button !== 'left')) {
          return reply.code(400).send({ message: 'Click input requires a left or right button and a supported click count.' });
        }

        const remoteInputId = randomUUID();
        const action = pushRecorderAction(session, {
          type: button === 'right' ? 'rightclick' : clickCount === 2 ? 'dblclick' : 'click',
          locator: null,
          text: `Click at ${x}, ${y}`,
          value: null,
          url: page.url(),
          page_id: getRecorderPageId(page),
          page_title: null,
          x,
          y,
          click_count: clickCount,
          remote_input_id: remoteInputId,
          source: "remote-control"
        });
        if (action) await enrichRemoteClickAction(session, page, action.index, x, y, app.log);
        await stampRemoteRecorderInput(page, remoteInputId);
        try {
          if (clickCount === 1) {
            await page.mouse.click(x, y, { button });
          } else {
            // The viewer already sent the first click in this pair. Send only
            // the second press and release, with the browser's click count.
            await page.mouse.move(x, y);
            await page.mouse.down({ clickCount });
            await page.mouse.up({ clickCount });
          }
        }
        finally { await stampRemoteRecorderInput(page, null); }
      } else if (type === "type") {
        const text = clipRawText(body?.text, REMOTE_TEXT_LIMIT);

        if (text) {
          await page.keyboard.type(text, { delay: 2 });
        }
      } else if (type === "press") {
        const key = normalizeText(body?.key);

        if (!key) {
          reply.code(400);
          return { message: "press input requires a key" };
        }

        const remoteInputId = randomUUID();
        const inChildFrame = await boundedRecorderEvidence(page.evaluate(() => {
          let active = document.activeElement;
          while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
          return active?.matches('iframe,frame') === true;
        }));
        await stampRemoteRecorderInput(page, remoteInputId);
        try { await page.keyboard.press(key); }
        finally { await stampRemoteRecorderInput(page, null); }
        pushRecorderAction(session, {
          type: "press",
          locator: "keyboard",
          text: key,
          value: null,
          url: page.url(),
          page_id: getRecorderPageId(page),
          page_title: await resolvePageTitle(page),
          ...(inChildFrame ? { frame_scope: "child", unverified_target: true } : {}),
          source: "remote-control",
          remote_input_id: remoteInputId
        });
      } else if (type === "scroll") {
        const deltaX = Number(body?.delta_x) || 0;
        const deltaY = Number(body?.delta_y) || 0;
        const x = normalizePositiveNumber(body?.x);
        const y = normalizePositiveNumber(body?.y);
        if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY) || Math.abs(deltaX) > 100000000 || Math.abs(deltaY) > 100000000
          || (x === null) !== (y === null)) return reply.code(400).send({ message: 'Scroll input requires finite deltas and an optional viewport point.' });
        pushRecorderAction(session, {
          type: "scroll",
          locator: "viewport",
          text: "Scroll",
          value: JSON.stringify({ delta_x: deltaX, delta_y: deltaY }),
          url: page.url(),
          page_id: getRecorderPageId(page),
          page_title: await resolvePageTitle(page),
          source: "remote-control",
          ...(x !== null && y !== null ? { x, y } : {})
        });
        if (x !== null && y !== null) await page.mouse.move(x, y);
        await page.mouse.wheel(deltaX, deltaY);
      } else if (type === "goto") {
        const url = normalizeUrl(body?.url);

        if (!url || !["http:", "https:"].includes(new URL(url).protocol)) {
          reply.code(400);
          return { message: "goto input requires a valid absolute HTTP(S) URL" };
        }
        if (session.remote_inspection) await assertRemoteInspectionUrl(url);

        pushRecorderAction(session, {
          type: "navigation",
          locator: "location",
          text: url,
          value: null,
          url,
          page_id: getRecorderPageId(page),
          page_title: await resolvePageTitle(page),
          source: "remote-control"
        });
        void page.goto(url, {
          waitUntil: "domcontentloaded",
          timeout: 30_000
        }).catch((error) => {
          app.log.warn({ error, sessionId: session.id, url }, "Recorder URL navigation failed");
        });
      } else {
        reply.code(400);
        return { message: "Unsupported recorder input type" };
      }

      return {
        ok: true,
        action_count: session.actions.length,
        network_count: session.network.length
      };
    } catch (error) {
      reply.code(409);
      return {
        message: error instanceof Error ? error.message : "Recorder input failed"
      };
    }
  });

  app.post("/api/v1/recorder/sessions", async (request, reply) => {
    const body = request.body as { start_url?: string | null; reuse_existing?: boolean; purpose?: "automation-recording" | "repository-inspect" | null; recorder_mode?: "local" | "remote"; test_case?: unknown } | null;
    const startUrl = normalizeUrl(body?.start_url);
    const purpose = body?.purpose === "repository-inspect" ? "repository-inspect" : body?.purpose === "automation-recording" ? "automation-recording" : null;
    const remoteInspection = purpose === "repository-inspect" && !agentToken;
    if (body?.start_url && !startUrl) { reply.code(400); return { code: "INSPECTION_URL_INVALID", message: "Enter a valid HTTP(S) URL." }; }
    if (startUrl) {
      try {
        const parsed = new URL(startUrl);
        if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) throw new InspectionTargetError("INSPECTION_URL_INVALID", "Enter an HTTP(S) URL without credentials.");
        if (remoteInspection) await assertRemoteInspectionUrl(startUrl);
      } catch (error) {
        const targetError = error instanceof InspectionTargetError ? error : null;
        app.log.warn({ code: targetError?.code || "INSPECTION_URL_INVALID", target_host: new URL(startUrl).hostname, mode: remoteInspection ? "remote" : "local" }, "Inspection destination could not be opened");
        reply.code(targetError?.statusCode || 400);
        return { code: targetError?.code || "INSPECTION_URL_INVALID", message: error instanceof Error ? error.message : "Invalid inspection URL", retryable: targetError?.retryable || false };
      }
    }
    const reusableSession = purpose !== "repository-inspect" && body?.reuse_existing === true
      ? [...sessions.values()]
        .filter((session) => session.status === "running" && (!purpose || session.purpose === purpose))
        .sort((left, right) => Date.parse(right.last_activity_at) - Date.parse(left.last_activity_at))[0]
      : null;

    if (reusableSession) {
      reusableSession.actions.length = 0;
      reusableSession.network.length = 0;
      reusableSession.paused = false;
      reusableSession.error = null;
      reusableSession.start_url = startUrl || reusableSession.start_url;
      for (const key of inspectResults.keys()) {
        if (key.startsWith(`${reusableSession.id}:`)) {
          inspectResults.delete(key);
        }
      }
      touchSession(reusableSession);

      {
        const page = await resolveActivePage(reusableSession).catch(() => null);
        const currentUrl = page?.url() || "";
        const hasOpenDestination = Boolean(currentUrl && currentUrl !== "about:blank" && !currentUrl.startsWith("chrome://newtab"));
        const entryUrl = hasOpenDestination ? normalizeUrl(currentUrl) : startUrl;
        if (page && entryUrl) pushRecorderAction(reusableSession, { type: "navigation", locator: "location", text: entryUrl, url: entryUrl,
          page_id: getRecorderPageId(page), page_title: null, source: "remote-control" });
        if (page && !hasOpenDestination && startUrl) {
          void page.goto(startUrl, {
            waitUntil: "domcontentloaded",
            timeout: 60_000
          }).catch((error) => {
            app.log.warn({ error, sessionId: reusableSession.id, startUrl }, "Reused recorder start URL navigation failed");
          });
        }
      }

      return {
        ...serializeSession(reusableSession, { includeLiveViewPath: true }),
        reused: true
      };
    }

    if (purpose === "repository-inspect") {
      const limit = Math.max(1, Number.parseInt(process.env.RECORDER_MAX_INSPECTION_SESSIONS || "6", 10) || 6);
      if ([...sessions.values()].filter(session => session.status === "running" && session.purpose === purpose).length + inspectionSessionsStarting >= limit) {
        reply.code(429); return { message: "This Test Engine is at its inspection browser limit. Close an existing browser or try again shortly." };
      }
      inspectionSessionsStarting += 1;
      for (const [id, previous] of sessions) {
        if (previous.purpose === purpose && previous.status !== "running") {
          sessions.delete(id);
          for (const key of inspectResults.keys()) if (key.startsWith(`${id}:`)) inspectResults.delete(key);
        }
      }
    }
    const id = randomUUID();
    const userDataDir = await mkdtemp(path.join(os.tmpdir(), `hellotest-recorder-${id}-`)).catch(error => {
      if (purpose === "repository-inspect") inspectionSessionsStarting -= 1;
      throw error;
    });
    const headless = resolveHeadlessMode();

    let context: BrowserContext | null = null;
    let recorderExtensionDir: string | null = null;
    let inspectionProxy: Awaited<ReturnType<typeof createInspectionProxy>> | null = null;

    try {
      if (!headless && process.env.RECORDER_DISABLE_EXTENSION !== "true") {
        recorderExtensionDir = await createRecorderExtension(userDataDir).catch((error) => {
          app.log.warn({ error, sessionId: id }, "Unable to prepare recorder extension; falling back to init script");
          return null;
        });
      }

      const launchArgs = [
        "--start-maximized",
        "--disable-background-networking",
        "--disable-default-apps"
      ];

      if (recorderExtensionDir) {
        launchArgs.push(`--disable-extensions-except=${recorderExtensionDir}`);
        launchArgs.push(`--load-extension=${recorderExtensionDir}`);
      }

      if (remoteInspection) inspectionProxy = await createInspectionProxy();
      context = await chromium.launchPersistentContext(userDataDir, {
        headless,
        ignoreHTTPSErrors: true,
        viewport: headless ? { width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT } : null,
        args: remoteInspection ? [...launchArgs, "--disable-quic", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"] : launchArgs,
        ...(inspectionProxy ? { proxy: { server: inspectionProxy.server, bypass: "<-loopback>" }, serviceWorkers: "block" as const } : {})
      });

      const capture = {
        actions: true,
        network: true,
        duplicate_typing_suppression: true,
        injection: recorderExtensionDir ? "chrome-extension + playwright-init-script" : "playwright-init-script",
        extension_ready: Boolean(recorderExtensionDir),
        remote_control: true,
        screenshot_stream: false,
        screencast_stream: true
      };

      const session: RecorderSession = {
        id,
        purpose,
        status: "running",
        paused: false,
        started_at: new Date().toISOString(),
        stopped_at: null,
        start_url: startUrl,
        user_data_dir: userDataDir,
        live_token: randomUUID(),
        remote_inspection: remoteInspection,
        inspection_proxy: inspectionProxy,
        display_mode: headless ? "browser-live-view" : "local-browser-with-live-view",
        last_activity_at: new Date().toISOString(),
        context,
        actions: [],
        network: [],
        error: null,
        capture
      };

      await context.exposeBinding("__hellotestRecorderEmit", async (source, event: unknown) => {
        if (!event || typeof event !== "object" || Array.isArray(event)) {
          return;
        }

        const payload = event as Record<string, unknown>;
        const type = normalizeText(payload.type) || "click";
        const normalizedType = RECORDER_ACTION_TYPES.has(type as RecorderAction["type"]) ? type as RecorderAction["type"] : "click";
        const sourcePage = source.page || null;
        const sourceFrame = source.frame;
        const child = sourceFrame && sourcePage && sourceFrame !== sourcePage.mainFrame();
        const pageUrl = sourcePage?.url() || null;
        const locator = normalizeText(payload.locator);
        const captureToken = (value: unknown) => typeof value === "string" && /^[a-z0-9-]{8,64}:[1-9]\d{0,9}$/.test(value) ? value : undefined;
        const token = captureToken(payload.target_token);

        const recorded = pushRecorderAction(session, {
          type: normalizedType,
          locator,
          text: normalizeText(payload.text),
          value: ["fill", "change", "upload", "select", "check", "uncheck", "press", "tab", "scroll"].includes(normalizedType) && typeof payload.value === 'string' ? payload.value : null,
          private_input: ["fill", "change"].includes(normalizedType) && payload.private_input === true,
          url: child ? pageUrl : normalizeText(payload.url) || pageUrl,
          page_id: getRecorderPageId(sourcePage),
          page_title: null,
          frame_scope: child ? "child" : "main",
          frame_url: child ? sourceFrame.url() : null,
          unverified_target: payload.semantic_target === true && !locator,
          click_count: typeof payload.click_count === "number" && Number.isSafeInteger(payload.click_count) ? payload.click_count : null,
          remote_input_id: normalizeText(payload.remote_input_id),
          keyboard_activation_id: normalizeText(payload.keyboard_activation_id),
          x: normalizePositiveNumber(payload.x),
          y: normalizePositiveNumber(payload.y),
          source: normalizeText(payload.source) === "page-recorder" ? "page-recorder" : "browser",
          timestamp: normalizeText(payload.timestamp) || new Date().toISOString()
        }, sourceFrame, captureToken(payload.capture_identity));
        if (!recorded) return;
        if (token) recorderActionTokens.set(recorded, token);
        else recorderActionTokens.delete(recorded);
        delete recorded.locator_alternatives;
        if (locator) recorded.locator_verification = "capture-dom";
        else delete recorded.locator_verification;
        delete recorded.locator_origin;
        const proposed = Array.isArray(payload.locator_candidates) ? payload.locator_candidates.slice(0, 12) : [];
        const candidates = proposed.flatMap((candidate): Array<{ locator: string; strategy?: string }> => typeof candidate?.locator === "string" && candidate.locator.length > 0
          && candidate.locator.length <= 1_000 ? [{ locator: candidate.locator, strategy: typeof candidate.strategy === "string" ? candidate.strategy : undefined }] : []);
        const structural = new Set(proposed.filter(candidate => ["optimized CSS", "full CSS path", "relative XPath", "full XPath", "css"].includes(candidate?.strategy)).map(candidate => candidate.locator));
        const durableLocator = (candidate: string) => !structural.has(candidate) && isDurableRecorderAlternative(candidate);
        const evidence = Promise.all([
          boundedRecorderEvidence(resolvePageTitle(sourcePage)),
          child ? boundedRecorderEvidence(captureRecorderFramePath(sourceFrame, recorderOrigin(pageUrl || ""))) : undefined,
          token && sourceFrame && candidates.length ? boundedRecorderEvidence(validateRecorderActionLocator(sourceFrame, token, candidates)) : undefined
        ]).then(([title, framePath, verifiedLocator]) => {
          recorded.page_title = title || null;
          if (token && recorderActionTokens.get(recorded) !== token) return;
          if (framePath) recorded.frame_path = framePath;
          if (verifiedLocator?.locators.length) {
            const [primary, ...alternatives] = verifiedLocator.locators;
            recorded.locator = primary;
            recorded.locator_verification = "playwright";
            if (primary === verifiedLocator.codegenLocator) recorded.locator_origin = "playwright-codegen";
            delete recorded.unverified_target;
            const durable = alternatives.filter(durableLocator).slice(0, 3);
            if (durable.length) recorded.locator_alternatives = durable;
          }
          if (payload.semantic_target === true && (verifiedLocator === null || verifiedLocator === undefined && locator && !durableLocator(locator))) {
            recorded.locator = null;
            delete recorded.locator_verification;
            recorded.unverified_target = true;
          }
        });
        await trackRecorderEvidence(session, evidence);
      });
      await context.addInitScript(recorderInitScript);
      context.on("page", (page) => attachPageCapture(session, page, app.log));

      const page = context.pages()[0] || await context.newPage();
      attachPageCapture(session, page, app.log);
      session.active_page_id = getRecorderPageId(page);
      sessions.set(id, session);

      if (startUrl) {
        pushRecorderAction(session, { type: "navigation", locator: "location", text: startUrl, url: startUrl,
          page_id: getRecorderPageId(page), page_title: null, source: "remote-control" });
        void page.goto(startUrl, {
          waitUntil: "domcontentloaded",
          timeout: 60_000
        }).catch((error) => {
          app.log.warn({ error, sessionId: id, startUrl }, "Recorder start URL navigation failed");
        });
      }

      reply.code(202);
      return {
        id,
        purpose,
        status: session.status,
        paused: session.paused,
        started_at: session.started_at,
        last_activity_at: session.last_activity_at,
        start_url: startUrl,
        display_mode: session.display_mode,
        live_view_path: buildLiveViewPath(session),
        action_count: session.actions.length,
        network_count: session.network.length,
        capture
      };
    } catch (error) {
      await context?.close().catch(() => undefined);
      await inspectionProxy?.close().catch(() => undefined);
      await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
      const failure = buildBrowserUnavailableResponse(error);
      reply.code(failure.code === "RECORDER_START_FAILED" ? 500 : 503);
      return {
        ...failure,
        recoverable: true
      };
    } finally {
      if (purpose === "repository-inspect") inspectionSessionsStarting -= 1;
    }
  });

  app.post("/api/v1/recorder/sessions/:id/stop", async (request, reply) => {
    const params = request.params as { id: string };
    const session = sessions.get(params.id);

    if (!session) {
      reply.code(404);
      return { message: "Recorder session not found" };
    }

    await stopSession(session);
    return serializeSession(session);
  });

  app.post("/api/v1/recorder/sessions/:id/pause", async (request, reply) => {
    const params = request.params as { id: string };
    const session = sessions.get(params.id);

    if (!session) {
      reply.code(404);
      return { message: "Recorder session not found" };
    }

    if (session.status !== "running") {
      reply.code(409);
      return { message: "Only a running recorder session can be paused" };
    }

    session.paused = true;
    touchSession(session);
    app.log.info({ sessionId: session.id }, "Recorder capture paused");
    return serializeSession(session);
  });

  app.post("/api/v1/recorder/sessions/:id/resume", async (request, reply) => {
    const params = request.params as { id: string };
    const session = sessions.get(params.id);

    if (!session) {
      reply.code(404);
      return { message: "Recorder session not found" };
    }

    if (session.status !== "running") {
      reply.code(409);
      return { message: "Only a running recorder session can be resumed" };
    }

    session.paused = false;
    touchSession(session);
    app.log.info({ sessionId: session.id }, "Recorder capture resumed");
    return serializeSession(session);
  });
};
