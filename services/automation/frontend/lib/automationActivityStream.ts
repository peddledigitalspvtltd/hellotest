import type { WorkspaceTransaction, WorkspaceTransactionEvent } from '@hellotest/platform/frontend/src/types';
import { API_BASE_URL, readRequestSession, request, toQueryString } from '@hellotest/platform/frontend/src/lib/httpClient';
import { resolveServiceBase } from '@hellotest/platform/frontend/src/platform/lib/serviceEndpoints';

export type AutomationActivity = WorkspaceTransaction & { events?: WorkspaceTransactionEvent[]; events_next_offset?: number; events_has_more?: boolean; events_total?: number };
const ACTIVE_STATUS = new Set(['queued', 'running', 'pending']);
const MAX_FRAME_LENGTH = 4 * 1024 * 1024;
export const automationActivityIsActive = (activity: AutomationActivity) => ACTIVE_STATUS.has(activity.status);
export const getAutomationActivity = (id: string, signal?: AbortSignal, after = 0) => request<AutomationActivity>(`/test-cases/automation/jobs/${encodeURIComponent(id)}${toQueryString({ events_offset: after })}`, { signal, cache: 'no-store' });

export function automationActivityCursor(page: AutomationActivity, id: string, after: number, frameCursor?: number) {
  const size = page?.events?.length ?? 0;
  const next = page?.events_next_offset ?? after + size;
  if (page?.id !== id || !Array.isArray(page.events) || page.events.some(event => typeof event?.id !== 'string' || !event.id)
    || !Number.isSafeInteger(next) || next > 1000000 || next !== after + size || (page.events_has_more && !size)
    || (frameCursor !== undefined && frameCursor !== next)) throw new Error('Invalid automation activity page or cursor.');
  return next;
}

/** Credentials, routing and session replacement use the platform client policy.
 * The cursor represents durable append-only activity rows, not model output. */
export async function streamAutomationBuildActivity(id: string, onActivity: (activity: AutomationActivity) => void, signal: AbortSignal, after = 0): Promise<{ cursor: number; complete: boolean }> {
  const path = `/test-cases/automation/jobs/${encodeURIComponent(id)}/events`, session = readRequestSession();
  const timeout = new AbortController(), connection = AbortSignal.any([signal, timeout.signal]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const resetWatchdog = () => {
    clearTimeout(timer);
    timer = setTimeout(() => timeout.abort(new DOMException('The activity connection stopped responding.', 'TimeoutError')), 30_000);
  };
  const active = () => {
    connection.throwIfAborted();
    if (readRequestSession().revision !== session.revision) throw new DOMException('The session changed.', 'AbortError');
  };
  resetWatchdog();
  try {
    active();
    const response = await fetch(`${resolveServiceBase(path, API_BASE_URL)}${path}${toQueryString({ after })}`, {
      headers: { Accept: 'text/event-stream', ...(session.token ? { Authorization: `Bearer ${session.token}` } : {}), 'Last-Event-ID': String(after) }, signal: connection, cache: 'no-store'
    });
    if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
      await response.body?.cancel();
      throw Object.assign(new Error('The activity stream is unavailable.'), { statusCode: response.status });
    }
    return await readAutomationActivityStream({ id, after, onActivity, active, connection, resetWatchdog, body: response.body });
  } finally { clearTimeout(timer); }
}

async function readAutomationActivityStream({ id, after, onActivity, active, connection, resetWatchdog, body }: {
  id: string; after: number; onActivity: (activity: AutomationActivity) => void; active: () => void; connection: AbortSignal;
  resetWatchdog: () => void; body: ReadableStream<Uint8Array>;
}) {
  const reader = body.getReader(), decoder = new TextDecoder();
  let buffer = '', name = '', data: string[] = [], frameId = '', cursor = after, dataLength = 0, complete = false, reconnect = false;
  let terminal = false;
  const dispatch = () => {
    if (name === 'complete') {
      if (!terminal) throw new Error('The activity stream ended before delivering a finished snapshot.');
      complete = true;
    }
    if (name === 'unavailable') {
      const status = Number(JSON.parse(data.join('\n') || '{}')?.status);
      if ([401, 403, 404].includes(status)) throw Object.assign(new Error('Automation activity is no longer available.'), { statusCode: status });
      reconnect = true;
    }
    if (name === 'reconnect') reconnect = true;
    if (name === 'activity' && data.length) {
      const snapshot = JSON.parse(data.join('\n')) as AutomationActivity;
      if (!/^\d{1,7}$/.test(frameId)) throw new Error('Invalid automation activity frame cursor.');
      const next = automationActivityCursor(snapshot, id, cursor, Number(frameId));
      active(); onActivity(snapshot); cursor = next;
      terminal = !automationActivityIsActive(snapshot) && !snapshot.events_has_more;
    }
    name = ''; data = []; frameId = ''; dataLength = 0;
  };
  const abort = () => { void reader.cancel().catch(() => undefined); };
  connection.addEventListener('abort', abort, { once: true });
  try {
    while (!complete && !reconnect) {
      active(); const chunk = await reader.read(); active();
      if (chunk.done) break;
      resetWatchdog();
      buffer += decoder.decode(chunk.value, { stream: true });
      for (let at = buffer.indexOf('\n'); at >= 0 && !complete && !reconnect; at = buffer.indexOf('\n')) {
        if (at + dataLength > MAX_FRAME_LENGTH) throw new Error('The activity frame exceeds its supported size.');
        const line = buffer.slice(0, at).replace(/\r$/, ''); buffer = buffer.slice(at + 1);
        if (!line) dispatch();
        else if (line.startsWith('event:')) name = line.slice(6).trim();
        else if (line.startsWith('id:')) frameId = line.slice(3).trim();
        else if (line.startsWith('data:')) { const value = line.slice(5).replace(/^ /, ''); data.push(value); dataLength += value.length + 1; }
      }
      if (!complete && !reconnect && buffer.length + dataLength > MAX_FRAME_LENGTH) throw new Error('The activity frame exceeds its supported size.');
    }
    return { cursor, complete };
  } finally { connection.removeEventListener('abort', abort); await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}

export function mergeAutomationActivity(previous: AutomationActivity | null, next: AutomationActivity): AutomationActivity {
  if (previous?.id !== next.id) return { ...next, events: (next.events || []).slice(-2000) };
  const nextOffset = next.events_next_offset ?? (next.events || []).length;
  const previousOffset = previous.events_next_offset ?? (previous.events || []).length;
  if (nextOffset < previousOffset) return previous;
  const terminalBefore = !automationActivityIsActive(previous) && automationActivityIsActive(next);
  const olderSnapshot = next.updated_at && previous.updated_at && Date.parse(next.updated_at) < Date.parse(previous.updated_at);
  if (nextOffset === previousOffset && (terminalBefore || olderSnapshot)) return previous;
  const events = new Map((previous.events || []).map(event => [event.id, event]));
  for (const event of next.events || []) events.set(event.id, event);
  return { ...(terminalBefore || olderSnapshot ? previous : next), events_next_offset: nextOffset, events_has_more: next.events_has_more, events: [...events.values()].slice(-2000) };
}
