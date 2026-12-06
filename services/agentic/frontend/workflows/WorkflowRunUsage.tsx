import { useQuery } from "@tanstack/react-query";
import { agenticApi, type WorkflowModelUsage, type WorkflowModelUsageRow } from "../api.client";
import "./WorkflowRunUsage.css";

export const compactTokens = (value: number) => value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)}M` : value >= 10_000 ? `${Math.round(value / 1000)}k` : value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value);
const seconds = (ms: number) => ms >= 60_000 ? `${Math.floor(ms / 60_000)}m ${Math.round(ms % 60_000 / 1000)}s` : `${Math.max(1, Math.round(ms / 1000))}s`;

/** Calls and tokens for the whole run, then per step. Counts come from the model call records, not from node output. */
export function WorkflowUsageTable({ usage, names }: { usage: WorkflowModelUsage; names: Record<string, string> }) {
  const { total } = usage;
  if (!total.calls) return null;
  const cached = total.prompt_tokens ? Math.round(100 * total.cached_tokens / total.prompt_tokens) : 0;
  return <details className="studio-run-usage">
    <summary><strong>Model usage</strong> · {total.calls} {total.calls === 1 ? "call" : "calls"} · {compactTokens(total.total_tokens)} tokens{cached > 0 ? ` · ${cached}% of input cached` : ""}{total.failures ? ` · ${total.failures} failed` : ""}</summary>
    <table aria-label="Model usage by step">
      <thead><tr><th scope="col">Step</th><th scope="col">Calls</th><th scope="col">Input</th><th scope="col">Output</th><th scope="col">Total</th><th scope="col">Model time</th></tr></thead>
      <tbody>{usage.nodes.map(node => <tr key={node.node_id}>
        <th scope="row">{names[node.node_id] || node.node_id}{node.failures > 0 && <small>{node.failures} failed</small>}</th>
        <td>{node.calls}</td><td>{compactTokens(node.prompt_tokens)}{node.cached_tokens > 0 && <small>{compactTokens(node.cached_tokens)} cached</small>}</td>
        <td>{compactTokens(node.completion_tokens)}</td><td><strong>{compactTokens(node.total_tokens)}</strong></td><td>{seconds(node.duration_ms)}</td>
      </tr>)}</tbody>
      <tfoot><tr><th scope="row">Whole workflow</th><td>{total.calls}</td><td>{compactTokens(total.prompt_tokens)}</td><td>{compactTokens(total.completion_tokens)}</td><td><strong>{compactTokens(total.total_tokens)}</strong></td><td>{seconds(total.duration_ms)}</td></tr></tfoot>
    </table>
    <p className="studio-caption">Taken from the retained model call records ({usage.retention_days} days). A provider that does not report usage counts as zero.</p>
  </details>;
}

export function WorkflowRunUsage({ runId, active, names }: { runId: string; active: boolean; names: Record<string, string> }) {
  const query = useQuery({ queryKey: ["workflow-model-usage", runId, active], queryFn: ({ signal }) => agenticApi.agenticWorkflows.modelUsage(runId, signal), retry: false, refetchInterval: active ? 5000 : false });
  return query.data ? <WorkflowUsageTable usage={query.data} names={names} /> : null;
}

/** Usage for one run, shared by the metrics strip, the step list, the node inspector and the by-step table. */
export function useRunModelUsage(runId: string, active: boolean) {
  const query = useQuery({ queryKey: ["workflow-model-usage", runId, active], queryFn: ({ signal }) => agenticApi.agenticWorkflows.modelUsage(runId, signal), retry: false, refetchInterval: active ? 5000 : false });
  const byNode = new Map<string, WorkflowModelUsageRow>((query.data?.nodes || []).map(node => [node.node_id, node]));
  return { usage: query.data, forNode: (nodeId: string) => byNode.get(nodeId) };
}
