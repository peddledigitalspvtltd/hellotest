import type { AiProcessingSnapshot } from "@hellotest/platform/frontend/src/types";

export type CasePreviewJob<T> = {
  id: string;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  result_payload?: T;
  processing?: AiProcessingSnapshot;
  last_error?: string | null;
  error_code?: string | null;
  failure?: { code?: string; stage_id?: string; message?: string; support_reference?: string } | null;
};

const temporary = (error: unknown) => {
  const status = (error as { status?: number } | null)?.status;
  return typeof status === "number" ? [408, 425, 429, 500, 502, 503, 504].includes(status)
    : error instanceof TypeError || (error instanceof Error && /network|timeout|timed out|failed to fetch|unable to reach/i.test(error.message));
};

const wait = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  const onAbort = () => {
    clearTimeout(timer);
    reject(signal.reason);
  };
  const timer = setTimeout(() => {
    signal.removeEventListener("abort", onAbort);
    resolve();
  }, ms);
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });
});

export async function waitForCasePreview<T>(send: () => Promise<CasePreviewJob<T>>, load: () => Promise<CasePreviewJob<T>>, {
  signal, onProgress, resume = false, delay = wait
}: {
  signal: AbortSignal;
  onProgress?: (job: CasePreviewJob<T>) => void;
  resume?: boolean;
  delay?: typeof wait;
}): Promise<T> {
  let tryAdmission = !resume;
  let acknowledged = false;
  let consecutiveFailures = 0;
  const deadline = Date.now() + 15 * 60_000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    let next: CasePreviewJob<T>;
    const admitting = tryAdmission;
    try {
      if (tryAdmission) {
        tryAdmission = false;
        next = await send();
      } else {
        next = await load();
      }
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (!admitting && !acknowledged && (error as { status?: number } | null)?.status === 404) tryAdmission = true;
      else if (!temporary(error)) throw error;
      if (++consecutiveFailures >= 7) break;
      await delay(Math.min(8000, 1000 * 2 ** (consecutiveFailures - 1)), signal);
      continue;
    }
    acknowledged = true;
    consecutiveFailures = 0;
    onProgress?.(next);
    if (next.status === "completed" && next.result_payload) return next.result_payload;
    if (!["queued", "running"].includes(next.status)) {
      throw Object.assign(new Error(next.last_error || next.failure?.message || "The Case proposal could not be prepared."), {
        requestId: next.id,
        code: next.error_code || next.failure?.code,
        failure: next.failure,
        processing: next.processing
      });
    }
    await delay(1800, signal);
  }
  throw Object.assign(new Error("The server has not confirmed the Case proposal yet. Reconnect to the saved request to check its result."), { code: "AI_CASE_PREVIEW_RECONNECT" });
}
