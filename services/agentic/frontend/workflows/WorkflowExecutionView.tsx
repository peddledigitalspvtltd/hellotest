import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from "react";
import { WorkflowExecutionLog, executionDuration } from "./WorkflowExecutionLog";
import { IconArrowLeft, IconDownload, IconRefresh, IconArrowsMaximize, IconArrowsMinimize, IconLayoutSidebarLeftCollapse, IconLayoutSidebarRightCollapse, IconChevronLeft, IconChevronRight, IconFocusCentered } from "@tabler/icons-react";
import type {
  AgenticWorkflowNode,
  AgenticWorkflowEdge,
  AgenticWorkflowRun,
} from "@hellotest/platform/frontend/src/types";
import { WorkflowResume } from "./WorkflowResume";
import {request} from "@hellotest/platform/frontend/src/lib/httpClient";
import { AgentActivityDisclosure } from "@hellotest/ai/agent-activity";
import { WorkflowReviewSummary } from "../agents/WorkflowReviewSummary";
import { WorkflowCanvas } from "./WorkflowCanvas";
import { WorkflowNodeInspector } from "./WorkflowNodeInspector";
import { decorateFlowEdge } from "./workflowGraph";
import { findReviewIteration } from "./workflowRunIterations";
import { collectSprintDrafts, savedSprintCaseIds } from './sprintDraftResults';
import "./WorkflowStudio.css";

import { WorkflowUsageTable, compactTokens, useRunModelUsage } from "./WorkflowRunUsage";
const WorkflowSprintDrafts = lazy(() => import("./WorkflowSprintDrafts").then(module => ({ default: module.WorkflowSprintDrafts })));

function LiveDuration({ start, end, active }: { start?: string | null; end?: string | null; active: boolean }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => tick(value => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [active, start]);
  return <>{executionDuration(start, end)}</>;
}

export function WorkflowExecutionView({
  run,
  onBack,
  onRetry,
  onResumed,
  canRun,
  canViewTraces = false,
  stopping,
  onStop,
  error,
  onRefresh,
  onOpenReview,
  onOpenSource,
  presentation = "history",
}: {
  run: AgenticWorkflowRun;
  onBack: () => void;
  onRetry?: () => void;
  onResumed?: (run:AgenticWorkflowRun)=>void;
  canRun: boolean;
  canViewTraces?: boolean;
  stopping: boolean;
  onStop: () => void;
  error?: string;
  onRefresh: () => void;
  onOpenReview: (agent: string, session: string) => void;
  onOpenSource: (agent: string, run: string) => void;
  presentation?: "history" | "live";
}) {
  const [tab, setTab] = useState<"steps" | "results" | "summary" | "logs">("steps"),
    [selection, setSelection] = useState<{ nodeId: string; iteration: string }>(),
    [expanded, setExpanded] = useState(false);
  const selectedId = selection?.nodeId;
  const [stepsOpen, setStepsOpen] = useState(() => presentation !== "live" && (typeof window === "undefined" || window.matchMedia("(min-width: 1151px)").matches));
  const [detailsOpen, setDetailsOpen] = useState(() => presentation !== "live" && (typeof window === "undefined" || window.matchMedia("(min-width: 801px)").matches));
  const [following, setFollowing] = useState(presentation === "live");
  const [maximized, setMaximized] = useState(false);
  const stepsId = useId(), detailsId = useId();
  const detailsRef = useRef<HTMLDivElement>(null), detailsToggleRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLElement>(null);
  const [exportNotice, setExportNotice] = useState("");
  // Mount review on demand, then retain its open details and accepted receipts between tabs.
  const [openedResultsRunId, setOpenedResultsRunId] = useState("");
  const openSprintResults = () => { setOpenedResultsRunId(run.id); setTab("results"); };
  const active = ["running", "queued"].includes(run.status);
  const { usage: modelUsage, forNode: usageForNode } = useRunModelUsage(run.id, active);
  useEffect(() => { setSelection(undefined); setExpanded(false); setTab("steps"); setFollowing(presentation === "live"); }, [run.id, presentation]);
  useEffect(() => setExportNotice(""), [run.id]);
  useEffect(() => {
    if (presentation === "live") {
      rootRef.current?.focus({ preventScroll: true });
      rootRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [run.id, presentation]);
  useEffect(() => {
    if (!maximized) return;
    const restore = (event: KeyboardEvent) => { if (event.key === "Escape" && !(event.target as Element)?.closest('[role="dialog"]')) setMaximized(false); };
    window.addEventListener("keydown", restore);
    return () => window.removeEventListener("keydown", restore);
  }, [maximized]);
  useEffect(() => { if (contentRef.current) contentRef.current.scrollTop = 0; }, [tab, run.id]);
  useEffect(() => {
    if (selectedId && detailsOpen && window.matchMedia("(max-width: 800px)").matches) {
      detailsRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [selectedId, detailsOpen, tab]);
  const exportRun = () => {
    const blob = new Blob([JSON.stringify({ exported_at: new Date().toISOString(), run }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = `workflow-run-${run.id.replace(/[^a-zA-Z0-9_-]/g, '')}.json`;
    document.body.append(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setExportNotice('Execution snapshot downloaded.');
  };
  const { nodes, edges, nodeById, resultById, automationNodes } = useMemo(() => {
    const resultById = new Map<string, AgenticWorkflowRun["node_results"][number]>();
    for (const result of run.node_results) {
      if (typeof result.node_id === "string" && !resultById.has(result.node_id)) resultById.set(result.node_id, result);
    }
    const savedNodes = Array.isArray(run.workflow_snapshot.nodes) ? run.workflow_snapshot.nodes as AgenticWorkflowNode[] : [];
    const nodes: AgenticWorkflowNode[] = savedNodes.map(node => ({ ...node, type: "agenticStep", data: { ...node.data, runStatus: String(resultById.get(node.id)?.status || "pending") } }));
    const nodeById = new Map(nodes.map(node => [node.id, node]));
    const automationNodes = new Set(nodes.filter(node => node.data.kind === "artifactTask" && node.data.artifactTask === "automation-engineer").map(node => node.id));
    const savedEdges = Array.isArray(run.workflow_snapshot.edges) ? run.workflow_snapshot.edges as AgenticWorkflowEdge[] : [];
    const edges = savedEdges.map(savedEdge => {
      const edge = decorateFlowEdge(savedEdge);
      const source = nodeById.get(edge.source)?.data.runStatus;
      const target = nodeById.get(edge.target)?.data.runStatus;
      const state = target === "running" && source === "completed" ? "running"
        : source === "completed" && target === "completed" ? "completed"
        : target === "failed" ? "failed"
        : ["skipped", "cancelled", "interrupted"].includes(String(target)) ? "inactive" : "pending";
      return { ...edge, animated: false, className: `studio-execution-edge is-${state}` };
    });
    return { nodes, edges, nodeById, resultById, automationNodes };
  }, [run.workflow_snapshot, run.node_results]);
  const logs = useMemo(() => tab === "logs" ? run.node_results.filter(result => !automationNodes.has(String(result.node_id)))
    .flatMap(result => (Array.isArray(result.logs) ? result.logs : []).map(entry => ({ ...entry as Record<string, unknown>, node_id: result.node_id, node_name: result.node_name })))
    .sort((a, b) => String((a as Record<string, unknown>).at || "").localeCompare(String((b as Record<string, unknown>).at || ""))) : [], [tab, run.node_results, automationNodes]);
  const runningNode = nodes.find(node => node.data.runStatus === "running");
  const followNode = runningNode || (active ? nodes.find(node => ["pending", "queued"].includes(String(node.data.runStatus))) : undefined);
  const inputRequiredNode = run.node_results.find(item => {
    const output = item.output as Record<string, unknown> | undefined;
    return (output?.verification as Record<string, unknown> | undefined)?.status === "needs_input";
  })?.node_id;
  const manualNode = selectedId ? nodeById.get(selectedId) : undefined;
  const reviewIteration = useMemo(() => run.status === "needs_review" && !manualNode
    ? findReviewIteration(nodes, resultById)
    : undefined, [run.status, manualNode, nodes, resultById]);
  const selected =
    manualNode ||
    (reviewIteration ? nodeById.get(reviewIteration.nodeId) : undefined) ||
    nodes.find((node) => ["failed", "interrupted", "cancelled"].includes(String(node.data.runStatus))) ||
    runningNode ||
    (typeof inputRequiredNode === "string" ? nodeById.get(inputRequiredNode) : undefined) ||
    nodes.find((node) => automationNodes.has(node.id) && node.data.automationSource === 'manual_case' && node.data.runStatus === 'completed') ||
    nodes.find((node) => node.data.kind === "output" && node.data.runStatus === "completed") ||
    nodes[0];
  const selectedIteration = manualNode && selection
    ? selection.iteration
    : reviewIteration ? String(reviewIteration.index) : "latest";
  const result = selected ? resultById.get(selected.id) : undefined;
  const selectedIndex = nodes.findIndex(node => node.id === selected?.id);
  const completedCount = run.node_results.filter(item => item.status === "completed").length;
  const { sprintDrafts, hasSprintResults } = useMemo(() => {
    const sprintDrafts = collectSprintDrafts(run);
    return { sprintDrafts, hasSprintResults: sprintDrafts.length > 0 || savedSprintCaseIds(run).length > 0 };
  }, [run]);
  const storyLoop = nodes.some(node => node.id === "each-story" && node.data.kind === "loop" && node.data.loopAction === "workflow")
    ? run.node_results.find(item => item.node_id === "each-story") : undefined;
  const storyProgress = storyLoop?.progress as { current_item?: number; total_items?: number; percent?: number } | undefined;
  const currentStory = storyProgress?.current_item;
  const totalStories = storyProgress?.total_items;
  const processedStories = (storyLoop?.output as { processed?: number } | undefined)?.processed
    ?? (currentStory ? currentStory - 1 : storyProgress?.percent === 100 ? totalStories : undefined);
  const sprintProgress = totalStories == null || processedStories == null ? undefined : {
    total: totalStories,
    processed: processedStories,
    message: active && storyLoop?.status === "running" && currentStory ? `Processing Story ${currentStory} of ${totalStories}`
      : `${processedStories} of ${totalStories} Stories processed`,
  };
  const processedSteps = run.summary_only || !run.node_results.length ? undefined
    : run.node_results.filter(item => ["completed", "failed", "skipped", "cancelled", "interrupted"].includes(String(item.status))).length;
  const selectNode = (id: string) => {
    setSelection({ nodeId: id, iteration: id === selected?.id ? selectedIteration : "latest" });
    setDetailsOpen(true);
    setTab("steps");
    setFollowing(false);
  };
  const hideDetails = () => { setDetailsOpen(false); detailsToggleRef.current?.focus(); };
  const runtime = run.workflow_snapshot.runtime_contract as
    | Record<string, unknown>
    | undefined;
  return (
    <section
      ref={rootRef}
      tabIndex={-1}
      className={`workflow-studio studio-execution${presentation === "live" ? " is-live" : ""}${maximized ? " is-maximized" : ""}`}
      aria-label="Workflow execution"
    >
      <header className="studio-header">
        <button
          type="button"
          className="studio-icon-button"
          aria-label={presentation === "live" ? "Back to workflow editor" : "Back"}
          onClick={onBack}
        >
          <IconArrowLeft size={19} />
        </button>
        <div className="studio-title">
          <span>Agentic Studio / {presentation === "live" ? "Live execution" : "Executions"}</span>
          <h2 title={run.workflow_name}>{run.workflow_name}</h2>
        </div>
        <span className="studio-status" role="status" data-status={run.status}>
          {run.status.replace(/_/g, " ")}
        </span>
        <button type="button" className="studio-icon-button" aria-label="Download execution snapshot" title="Download execution snapshot" onClick={exportRun} disabled={run.summary_only}><IconDownload size={18} /></button>
        <button type="button" className="studio-icon-button studio-execution-resize" aria-label={maximized ? "Restore execution" : "Maximize execution"} title={maximized ? "Restore execution" : "Maximize execution"} onClick={() => setMaximized(value => !value)}>{maximized ? <IconArrowsMinimize size={18} /> : <IconArrowsMaximize size={18} />}</button>
        {onRetry && canRun && !["running", "queued"].includes(run.status) && (
          <button className="ghost-button" type="button" aria-label="Open in editor" title="Open in editor" onClick={onRetry}>
            <IconRefresh size={16} />
            <span>Open in editor</span>
          </button>
        )}
      </header>
      <div className="studio-toolbar">
        <nav aria-label="Execution views">
          <button
            type="button"
            aria-pressed={tab === "steps"}
            onClick={() => setTab("steps")}
          >
            {presentation === "live" ? "Execution canvas" : "Steps & data"}
          </button>
          {hasSprintResults && <button type="button" aria-pressed={tab === "results"} onClick={openSprintResults}>Results</button>}
          <button
            type="button"
            aria-pressed={tab === "summary"}
            onClick={() => setTab("summary")}
          >
            Review summary
          </button>
          <button type="button" aria-pressed={tab === "logs"} onClick={() => setTab("logs")}>Execution log</button>
        </nav>
        <span className="studio-execution-mode">
          {run.execution_mode !== "review"
            ? "Graph preview · simulated data"
            : runtime?.target_node_id
              ? "Partial execution · through selected step"
              : active ? "Live execution" : "Saved execution"}
        </span>
        {canViewTraces && run.execution_mode === "review" && <a className="ghost-button compact" href={`/ops-telemetry?monitoring=ai&run_id=${encodeURIComponent(run.id)}`}>Model calls</a>}
        {canRun && active && (
          <button
            className="ghost-button"
            disabled={stopping}
            type="button"
            onClick={onStop}
          >
            {stopping ? "Stopping…" : "Stop execution"}
          </button>
        )}
      </div>
      <div className="studio-activity-history"><AgentActivityDisclosure key={run.id} projectId={run.project_id} appTypeId={run.app_type_id || undefined} system="workflow" initialSourceRunId={run.id}
        renderDetail={activity => <div><p>Native execution: {activity.source_run_id}</p><button type="button" className="ghost-button" disabled={!onResumed || activity.source_run_id === run.id} onClick={() => {
          void request<AgenticWorkflowRun>(`/agentic-workflow-runs/${encodeURIComponent(activity.source_run_id)}`).then(value => onResumed?.(value)).catch(reason => setExportNotice(reason instanceof Error ? reason.message : "Unable to open this execution."));
        }}>Open execution steps and evidence</button></div>} /></div>
      <div ref={contentRef} className="studio-execution-content" role="region" tabIndex={0} aria-label="Execution content">
      {exportNotice && <p className="studio-export-notice" role="status">{exportNotice}</p>}
      {error && (
        <p className="studio-notice" role="alert">
          {error}{" "}
          <button type="button" onClick={onRefresh}>
            Retry execution details
          </button>
        </p>
      )}
      <details className="studio-execution-context">
      <summary><span>Run details</span><span>{run.status.replace(/_/g, " ")} · {sprintProgress?.message || `${completedCount}/${run.node_results.length} complete`} · <LiveDuration start={run.started_at || run.created_at} end={run.completed_at} active={active} /></span></summary>
      <p className="studio-execution-summary" role="status">
        {String(
          run.output_payload?.summary ||
            (run.summary_only
              ? "Loading saved results…"
              : "Preparing execution…"),
        )}
      </p>
      <div className="studio-run-metrics" aria-label="Execution metrics">
        <span><strong><LiveDuration start={run.started_at || run.created_at} end={run.completed_at} active={active} /></strong>elapsed</span>
        <span><strong>{completedCount}/{run.node_results.length}</strong>{storyLoop ? "latest steps completed" : "completed"}</span>
        <span><strong>{run.node_results.filter(item => item.status === "failed").length}</strong>{storyLoop ? "latest steps failed" : "failed"}</span>
        <span><strong>{run.node_results.filter(item => item.status === "skipped").length}</strong>{storyLoop ? "latest steps skipped" : "skipped"}</span>
        {modelUsage && modelUsage.total.calls > 0 && <span title={`${modelUsage.total.prompt_tokens.toLocaleString()} input · ${modelUsage.total.completion_tokens.toLocaleString()} output`}><strong>{compactTokens(modelUsage.total.total_tokens)}</strong>model tokens</span>}
      </div>
      </details>
      {active && <div className="studio-run-progress">
        <progress aria-label="Recorded execution progress" aria-valuetext={sprintProgress?.message} max={Math.max(1, storyLoop ? totalStories ?? 1 : run.node_results.length)} value={storyLoop ? processedStories : processedSteps} />
        <span>{sprintProgress?.message || (run.status === "queued" ? "Waiting for a worker" : "Execution in progress")}</span>
      </div>}
      {modelUsage && <WorkflowUsageTable usage={modelUsage} names={Object.fromEntries(((run.workflow_snapshot?.nodes ?? []) as Array<{ id: string; data?: { label?: string } }>).map(node => [node.id, node.data?.label || node.id]))} />}
      {hasSprintResults && openedResultsRunId === run.id && <div className="studio-execution-document" hidden={tab !== "results"}>
        <Suspense fallback={<p role="status">Loading Sprint results…</p>}><WorkflowSprintDrafts key={run.id} run={run} drafts={sprintDrafts} /></Suspense>
      </div>}
      {tab === "results" ? null : tab === "logs" ? <div className="studio-run-log"><WorkflowExecutionLog logs={logs} onSelectNode={selectNode} /></div> : tab === "summary" ? (
        <div className="studio-review-summary">
          <WorkflowReviewSummary
            run={run}
            storyProgress={sprintProgress}
            canStop={false}
            stopping={stopping}
            onStop={onStop}
            onOpenReview={onOpenReview}
            onSelectStep={selectNode}
          />
        </div>
      ) : (
        <>
        <div className="studio-execution-layout-tools" role="group" aria-label="Execution layout">
          <button type="button" aria-label={stepsOpen ? "Hide steps" : "Show steps"} aria-expanded={stepsOpen} aria-controls={stepsId} onClick={() => setStepsOpen(value => !value)}><IconLayoutSidebarLeftCollapse size={17} /><span>Steps</span><small>{run.node_results.length}</small></button>
          {presentation === "live" && active ? <button type="button" className="studio-follow-execution" aria-pressed={following} onClick={() => setFollowing(value => !value)}><IconFocusCentered size={16} /><span>{following ? "Following execution" : "Follow execution"}</span></button> : <div className="studio-execution-step-navigation"><button type="button" className="studio-icon-button" aria-label="Previous step" disabled={selectedIndex <= 0} onClick={() => selectNode(nodes[selectedIndex - 1].id)}><IconChevronLeft size={17} /></button><span>{selectedIndex < 0 ? "No recorded steps" : `Step ${selectedIndex + 1} of ${nodes.length}`}</span><button type="button" className="studio-icon-button" aria-label="Next step" disabled={selectedIndex < 0 || selectedIndex >= nodes.length - 1} onClick={() => selectNode(nodes[selectedIndex + 1].id)}><IconChevronRight size={17} /></button></div>}
          <button ref={detailsToggleRef} type="button" aria-label={detailsOpen ? "Hide details" : "Show details"} aria-expanded={detailsOpen} aria-controls={detailsId} disabled={!selected} onClick={() => setDetailsOpen(value => !value)}><IconLayoutSidebarRightCollapse size={17} /><span>Node details</span></button>
        </div>
        <div className={`studio-execution-workspace${stepsOpen ? " steps-open" : ""}${detailsOpen && selected ? " details-open" : ""}`}>
          {stepsOpen && <aside id={stepsId} className="studio-execution-steps" aria-label="Execution steps" tabIndex={0}>
            <header>
              <strong>Execution steps</strong>
              <small>{completedCount}/{run.node_results.length} {storyLoop ? "latest steps completed" : "complete"}</small>
            </header>
            <ol>
              {run.node_results.map((item, index) => (
                <li key={String(item.node_id)}>
                  <button
                    type="button"
                    aria-pressed={selected?.id === item.node_id}
                    onClick={() => selectNode(String(item.node_id))}
                  >
                    <span className="studio-step-number">{index + 1}</span>
                    <span>
                      <strong>{String(item.node_name)}</strong>
                      <small>
                        {String(item.status).replace(/_/g, " ")}
                        {item.started_at ? ` · ${executionDuration(item.started_at, item.completed_at)}` : ""}
                        {Number(item.attempts) > 1
                          ? ` · ${item.attempts} attempts`
                          : ""}
                        {usageForNode(String(item.node_id))?.total_tokens ? ` · ${compactTokens(usageForNode(String(item.node_id))!.total_tokens)} tokens` : ""}
                      </small>
                    </span>
                    <i data-status={String(item.status)} />
                  </button>
                </li>
              ))}
            </ol>
            <p className="studio-caption">
              {run.started_at ? new Date(run.started_at).toLocaleString() : ""}
            </p>
          </aside>}
          <div className="studio-execution-graph">
          <WorkflowCanvas
            focusNodeId={selected?.id}
            followNodeId={following ? followNode?.id : undefined}
            autoFitOnResize={false}
            nodes={nodes.map((node) => ({
              ...node,
              selected: node.id === selected?.id,
            }))}
            edges={edges}
            nodesDraggable={false}
            nodesConnectable={false}
            zoomOnScroll={false}
            preventScrolling={false}
            onNodeClick={(_, node) => selectNode(node.id)}
            onNodeDoubleClick={(_, node) => {
              selectNode(node.id);
              setExpanded(true);
            }}
          />
          <div className="studio-execution-graph-help"><span>Drag to pan · Select a node for its data</span><span className="studio-execution-legend"><i data-status="running" />Running<i data-status="completed" />Complete<i data-status="pending" />Pending</span></div>
          </div>
          {selected && detailsOpen && (
            <div id={detailsId} ref={detailsRef} className="studio-execution-details">
            <WorkflowNodeInspector
              key={run.id}
              node={selected}
              incoming={nodes.filter((node) =>
                edges.some(
                  (edge) =>
                    edge.source === node.id && edge.target === selected.id,
                ),
              )}
              result={result}
              iterationSelection={{
                value: selectedIteration,
                onChange: iteration => {
                  setSelection({ nodeId: selected.id, iteration });
                  setFollowing(false);
                },
              }}
              run={run}
              editable={false}
              canRun={false}
              busy={false}
              expanded={expanded}
              projectId={run.project_id}
              appTypeId={run.app_type_id || ""}
              canKnowledge={false}
              providers={[
                { value: "", label: "Saved connection", modelLabel: "" },
              ]}
              onChange={() => {}}
              onExecute={() => {}}
              onDelete={() => {}}
              onClose={() => expanded ? setExpanded(false) : hideDetails()}
              onExpand={() => setExpanded((value) => !value)}
              collapsible
              onOpenReview={onOpenReview}
              onOpenSource={onOpenSource}
              onOpenSprintResults={hasSprintResults ? openSprintResults : undefined}
              modelUsage={usageForNode(selected.id)}
            />
            {canRun && ["failed","interrupted","cancelled","needs_review"].includes(run.status) && onResumed && (runtime?.orchestrator === "local"
              ? <p className="studio-caption">Checkpoint resume requires the durable Temporal worker. Previously saved results are available in this execution.</p>
              : <WorkflowResume key={`${run.id}:${selected.id}`} run={run} nodeId={selected.id} onResumed={onResumed}/>)}
            </div>
          )}
        </div>
        </>
      )}
      </div>
    </section>
  );
}
