import { probePairedRecordingAgent } from "@hellotest/automation/frontend/lib/localAgentPairing";
import type { RecorderSessionResponse } from "@hellotest/platform/frontend/src/types";

type PairedRecording = RecorderSessionResponse & { paired_recording_id: string; inspector_agent_token: string; engine_base_url: string };
const recordings = new Map<string, PairedRecording>();
const stopped = new Map<string, RecorderSessionResponse>();
type PrepareResponse = RecorderSessionResponse & { paired_session_payload: Record<string, unknown>; paired_recording_id: string };
type PairedStartRejection = Error & { status?: number; code?: string };
const terminalCapture = (value: RecorderSessionResponse | null, id: string) => value?.id === id
  && value.purpose === 'automation-recording' && Array.isArray(value.actions)
  && (value.status === 'stopped' || value.status === 'failed');

async function agentJson<T>(agent: { publicBaseUrl: string; token: string }, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${agent.publicBaseUrl}${path}`, { method: body === undefined ? "GET" : "POST", cache: "no-store", credentials: "omit", headers: { "Content-Type": "application/json", "X-HelloTest-Agent-Token": agent.token }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(60000) });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(new Error(result?.message || "The paired browser recorder could not complete this action. Check Local agent setup and retry."), { status: response.status, code: result?.code });
  return result as T;
}

export async function startPairedRecording(prepare: () => Promise<PrepareResponse>, releaseRejected?: (prepared: PrepareResponse) => Promise<unknown>): Promise<RecorderSessionResponse> {
  let agent: Awaited<ReturnType<typeof probePairedRecordingAgent>>;
  try { agent = await probePairedRecordingAgent(); } catch (error) {
    throw Object.assign(error instanceof Error ? error : new Error('The paired browser is unavailable.'), { status: 422 });
  }
  const prepared = await prepare();
  let session: RecorderSessionResponse;
  try {
    session = await agentJson<RecorderSessionResponse>(agent, "/api/v1/recorder/sessions", prepared.paired_session_payload);
    if (!session?.id || session.purpose !== 'automation-recording' || session.status !== 'running') throw new Error('The paired recorder returned an invalid start receipt.');
  } catch (error) {
    const rejection = error as PairedStartRejection;
    const rejected = [400, 401, 403, 422, 429].includes(rejection.status || 0)
      || ['RECORDER_START_FAILED', 'RECORDER_BROWSER_UNAVAILABLE', 'RECORDER_DISPLAY_UNAVAILABLE'].includes(rejection.code || '');
    if (rejected) {
      try {
        if (!releaseRejected) throw new Error('Reservation release is unavailable.');
        await releaseRejected(prepared);
      } catch {
        throw Object.assign(new Error('The paired browser rejected the start, but HelloTest could not confirm release of its reservation. Review the recording activity before trying again.'), { status: 409 });
      }
      throw Object.assign(rejection, { status: 422 });
    }
    throw Object.assign(new Error('HelloTest could not confirm that the paired browser started. Check the local recorder and its saved activity before trying again.'), { status: 409 });
  }
  const connected: PairedRecording = { ...session, recorder_mode: "local", purpose: "automation-recording", paired_recording_id: prepared.paired_recording_id, transaction_id: prepared.transaction_id, engine_base_url: agent.publicBaseUrl, inspector_agent_token: agent.token, status_url: `${agent.publicBaseUrl}/api/v1/recorder/sessions/${encodeURIComponent(session.id)}`, live_view_url: session.live_view_path ? `${agent.publicBaseUrl}${session.live_view_path}` : session.live_view_url };
  recordings.set(session.id, connected);
  return connected;
}

export async function finishPairedRecording<T>(sessionId: string, save: (capture: { paired_recording_id: string; captured_session: RecorderSessionResponse }) => Promise<T>, { discard = false } = {}) {
  const session = recordings.get(sessionId);
  if (!session) throw new Error("This paired recording is unavailable in this browser tab. Return to the tab where you started it before saving.");
  let capture = stopped.get(sessionId);
  if (!capture) {
    const candidate = await agentJson<RecorderSessionResponse>({ publicBaseUrl: session.engine_base_url, token: session.inspector_agent_token }, `/api/v1/recorder/sessions/${encodeURIComponent(sessionId)}/stop`, {});
    if (!terminalCapture(candidate, sessionId)) throw new Error('The paired browser has not confirmed the complete capture. Try saving this recording again.');
    capture = candidate;
    stopped.set(sessionId, capture);
  }
  if (!discard && capture.status === 'failed') throw new Error('The paired browser failed to finish recording. Discard this recording and start a new one.');
  const result = await save({ paired_recording_id: session.paired_recording_id, captured_session: capture });
  recordings.delete(sessionId); stopped.delete(sessionId);
  return result;
}

export function isPairedRecording(sessionId: string) { return recordings.has(sessionId); }
