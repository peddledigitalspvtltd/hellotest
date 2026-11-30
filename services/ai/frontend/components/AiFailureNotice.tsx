import type { AgenticProcessingSnapshot } from "@hellotest/ai/agent-experience";
import { useEffect, useMemo, useState } from "react";
import { resolveAiFailurePresentation } from "../../shared/generationFailure.mjs";

export type AiGenerationFailure = { code?: string; message?: string; retry_after_seconds?: number; retry_at?: string | null; stage_id?: string; support_reference?: string;
  validation_issues?: Array<{ path: string; message: string }> };

export const getAiFailureProcessing = (value: unknown) => value && typeof value === "object" ? (value as { processing?: AgenticProcessingSnapshot }).processing : undefined;

export function useAiFailureCooldown(source: unknown) {
  const deadline = useMemo(() => Date.now() + resolveAiFailurePresentation(source).remainingSeconds * 1000, [source]);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { setNow(Date.now()); const interval = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(interval); }, [deadline]);
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

export function AiFailureNotice({ failure, error, onRetry, canViewModelCalls = false }: { failure?: AiGenerationFailure | null; error?: unknown; onRetry?: () => void; canViewModelCalls?: boolean }) {
  const original = failure || error;
  const source = (original && typeof original === "object" && "failure" in original ? (original as { failure?: AiGenerationFailure }).failure : null) || original;
  const details = source as AiGenerationFailure | undefined;
  const remaining = useAiFailureCooldown(source);
  if (!source) return null;
  const presentation = resolveAiFailurePresentation(source);
  const hasFieldIssues = Boolean(details?.validation_issues?.length);
  return <div className="inline-message error-message" role="alert" data-error-code={presentation.code}>
    <strong>{hasFieldIssues ? "Generated content needs attention" : presentation.title}</strong>
    <p>{hasFieldIssues ? "Review the affected fields and their evidence before retrying." : presentation.action}</p>
    {details?.stage_id ? <small>Stopped during: {details.stage_id}</small> : null}
    {presentation.message ? <p>{presentation.message}</p> : null}
    {details?.validation_issues?.length ? <ul aria-label="Fields that need attention">{details.validation_issues.map(({ path, message }, index) => (
      <li key={`${path}-${index}`}><strong>{path.replace(/_/g, " ").replace(/\./g, " › ")}</strong> · {message}</li>
    ))}</ul> : null}
    {details?.support_reference ? <small>Support reference: {details.support_reference}</small> : null}
    {canViewModelCalls && details?.support_reference ? <p><a href={`/ops-telemetry?monitoring=ai&request_id=${encodeURIComponent(details.support_reference)}`} target="_blank" rel="noreferrer">View model calls</a></p> : null}
    {remaining ? <p role="status">Retry available in {remaining}s.</p> : null}
    {onRetry ? <button disabled={remaining > 0} onClick={onRetry} type="button">{remaining ? `Retry in ${remaining}s` : "Try again"}</button> : null}
  </div>;
}
