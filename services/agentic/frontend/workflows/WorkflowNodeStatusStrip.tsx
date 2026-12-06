import type { WorkflowModelUsageRow } from "../api.client";
import { compactTokens } from "./WorkflowRunUsage";
import "./WorkflowNodeStatusStrip.css";

const duration = (ms: number) => ms >= 60_000 ? `${Math.floor(ms / 60_000)}m ${Math.round(ms % 60_000 / 1000)}s` : ms >= 1000 ? `${(ms / 1000).toFixed(ms >= 10_000 ? 0 : 1)}s` : `${Math.max(1, Math.round(ms))}ms`;
const bytes = (value: number) => value >= 1_048_576 ? `${(value / 1_048_576).toFixed(1)} MB` : value >= 1024 ? `${Math.round(value / 1024)} KB` : `${value} B`;
const statusLabel = (status: string) => status.replace(/_/g, " ").replace(/^./, letter => letter.toUpperCase());

export type NodeRunFacts = { status?: unknown; duration_ms?: unknown; attempts?: unknown; output_size_bytes?: unknown; started_at?: unknown };

/** One line of facts about this node's run, in the same vocabulary as the run's metrics. */
export function WorkflowNodeStatusStrip({ result, usage }: { result?: NodeRunFacts; usage?: WorkflowModelUsageRow }) {
  if (!result || typeof result.status !== "string") return null;
  const ms = Number(result.duration_ms), attempts = Number(result.attempts), size = Number(result.output_size_bytes);
  return <div className="studio-node-status" role="status" aria-label="Node run summary" data-status={result.status}>
    <span className="studio-node-status-pill"><i aria-hidden="true" />{statusLabel(result.status)}</span>
    {Number.isFinite(ms) && ms > 0 && <span><strong>{duration(ms)}</strong>elapsed</span>}
    {attempts > 1 && <span><strong>{attempts}</strong>attempts</span>}
    {usage && usage.calls > 0 && <span title={`${usage.prompt_tokens.toLocaleString()} input · ${usage.completion_tokens.toLocaleString()} output${usage.cached_tokens ? ` · ${usage.cached_tokens.toLocaleString()} cached` : ""}`}>
      <strong>{compactTokens(usage.total_tokens)}</strong>tokens · {usage.calls} {usage.calls === 1 ? "call" : "calls"}{usage.failures > 0 ? ` · ${usage.failures} failed` : ""}</span>}
    {Number.isFinite(size) && size > 0 && <span><strong>{bytes(size)}</strong>output</span>}
  </div>;
}
