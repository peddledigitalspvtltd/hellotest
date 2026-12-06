import {useQuery} from "@tanstack/react-query";
import nodeKinds from "../../shared/workflowNodeKinds.json";
import {agenticApi} from "../api.client";
import { WorkflowOperationFields } from "./WorkflowOperationFields";
import { NodeAiSettings, nodeAiDefaults, type NodeAiConfiguration } from './NodeAiConfiguration';
import { WorkflowNodeIcon } from "./WorkflowNodeIcon";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useDialogFocus } from "@hellotest/platform/frontend/src/shared/hooks/useDialogFocus";
import {
  IconX,
  IconArrowsMaximize,
  IconPlayerPlay,
  IconTrash,
} from "@tabler/icons-react";
import type {
  AgenticWorkflowNode,
  AgenticWorkflowNodeData,
  AgenticWorkflowRun,
  AgenticWorkflowFailureDetails,
} from "@hellotest/platform/frontend/src/types";
import { HELLOTEST_AGENT_CATALOG } from "../components/AgenticExperience";
import { REPOSITORY_AGENTS } from "../agents/RepositoryAgents";
import { SmartContextWorkbench } from "@hellotest/ai/frontend/components/SmartContextWorkbench";
import { projectAgentNode, type ProjectAgent } from "../agents/agentDefinitions";
import { WorkflowSkills } from "./WorkflowSkills";
import { specialistDefaults } from "./specialistProfiles";
import { WorkflowDataView } from "./WorkflowDataView";
import { WorkflowNodeModelCalls } from "./WorkflowNodeModelCalls";
import { WorkflowNodeStatusStrip } from "./WorkflowNodeStatusStrip";
import type { WorkflowModelUsageRow } from "../api.client";
import { WorkflowLibraryReviewActions } from "./WorkflowLibraryReviewActions";
import { WorkflowExecutionLog, executionDuration } from "./WorkflowExecutionLog";
import { WorkflowFailureDetails, WorkflowFailureResolution } from './WorkflowFailureDetails';
import { WorkflowAutomationResult, WorkflowSprintAutomationResult } from './WorkflowAutomationResult';
import { AutomationReconciliationNotice } from './WorkflowAutomationEvidence';
import { WorkflowTestDataResult } from './WorkflowTestDataResult';
import { recordedSprintSubject, WorkflowSprintStageResult, type SprintStage } from './WorkflowSprintStageResult';
import { automationBuildProgress } from './sprintDraftResults';
import { EXECUTABLE_NODE_KINDS } from "./WorkflowCanvas";
import { iterationReviewStatus, recordedIterations } from "./workflowRunIterations";
import {
  nodeKindLabels,
  legacyNodeKinds,
  buildNodeDefaults,
  isWorkflowLoop,
  type WorkflowNodeKind,
} from "./workflowGraph";

type MergeInput = { input_index?: number; target_handle?: string; source_handle?: string; node_id?: string; node_name?: string; input_state?: string; item_count?: number };
const mergeInputLabels: Record<string, string> = {
  available: "Available", empty: "Empty", inactive: "Branch not taken", failed: "Failed", blocked: "Blocked by upstream failure",
};

function RecordedSprintOutput({ output }: { output: Record<string, unknown> }) {
  const [opened, setOpened] = useState(false);
  return <details onToggle={event => { if (event.currentTarget.open) setOpened(true); }}>
    <summary>Recorded output JSON</summary>
    {opened && <WorkflowDataView value={output} defaultMode="json" jsonLabel="Node output JSON" copyJsonLabel="Copy output JSON" />}
  </details>;
}

export type WorkflowNodeInspectorProps = {
  node: AgenticWorkflowNode;
  incoming: AgenticWorkflowNode[];
  result?: Record<string, unknown>;
  iterationSelection?: { value: string; onChange: (value: string) => void };
  run?: AgenticWorkflowRun | null;
  workflowInput?: string;
  editable: boolean;
  canRun: boolean;
  busy: boolean;
  expanded: boolean;
  collapsible?: boolean;
  stale?: boolean;
  projectId: string;
  projectAgents?: ProjectAgent[];
  appTypeId: string;
  canKnowledge: boolean;
  providers: Array<{ value: string; label: string; modelLabel: string }>;
  onChange: (patch: Partial<AgenticWorkflowNodeData>) => void;
  onExecute: () => void;
  onDelete: () => void;
  onClose: () => void;
  onExpand: () => void;
  onOpenReview?: (agent: string, session: string) => void;
  onOpenSource?: (agent: string, run: string) => void;
  onOpenSprintResults?: () => void;
  /** Model calls and tokens this node used in the open run. */
  modelUsage?: WorkflowModelUsageRow;
  onTestApi?: () => void;
  testingApi?: boolean;
};
export function WorkflowNodeInspector(props: WorkflowNodeInspectorProps) {
  const { node, result: recordedResult, run, editable, expanded, incoming } = props;
  const repositoryCatalog=useQuery({queryKey:["repository-agent-catalog"],queryFn:({signal})=>agenticApi.repositoryAgents.catalog({signal}),enabled:node.data.kind === "repositoryAgent",staleTime:60000,retry:1});
  const repositoryUnavailable=repositoryCatalog.data?.capabilities?.repository_analysis===false || repositoryCatalog.data?.runtime.available===false;
  const [localIteration, setLocalIteration] = useState("latest");
  const { value: iteration, onChange: selectIteration } = props.iterationSelection ?? { value: localIteration, onChange: setLocalIteration };
  const iterations = recordedIterations(recordedResult);
  const snapshot = iteration === "latest" ? undefined : iterations[Number(iteration)];
  // A skipped batch may omit output, and null is recorded data. Never inherit
  // missing fields from the latest batch while inspecting a prior snapshot.
  const result: Record<string, unknown> | undefined = snapshot ? { node_id: recordedResult?.node_id, node_name: recordedResult?.node_name, node_type: recordedResult?.node_type, ...snapshot } : recordedResult;
  const iterationPath = (value: unknown) => Array.isArray(value) ? value.map(part => {
    if (typeof part === "number") return `batch ${part + 1}`;
    const savedNodes = run?.workflow_snapshot.nodes;
    const saved = (Array.isArray(savedNodes) ? savedNodes as AgenticWorkflowNode[] : []).find(item => item.id === part);
    return String(saved?.data.label || part);
  }).join(" / ") : "";
  useEffect(() => setLocalIteration("latest"), [node.id, run?.id]);
  let triggerInput = run?.input_payload;
  if (!triggerInput && props.workflowInput) {
    try { const parsed: unknown = JSON.parse(props.workflowInput); if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) triggerInput = parsed as Record<string, unknown>; } catch { /* Keep the user's invalid trigger text in its editor. */ }
  }
  const registeredAgent = props.projectAgents?.find(agent => agent.id === node.data.agentId);
  const [tab, setTab] = useState<"parameters" | "input" | "output" | "logs" | "model calls">(
    "parameters",
  );
  const contentRef = useRef<HTMLDivElement>(null);
  const expandButtonRef = useRef<HTMLButtonElement>(null);
  const wasExpanded = useRef(expanded);
  const [advanced, setAdvanced] = useState("");
  const [error, setError] = useState("");
  const root = useDialogFocus<HTMLElement>({
    active: expanded,
    onClose: props.onExpand,
  });
  useEffect(() => {
    // Moving the inspector into its portal replaces the original trigger.
    // Return focus to the newly mounted trigger when the dialog collapses.
    if (wasExpanded.current && !expanded) expandButtonRef.current?.focus();
    wasExpanded.current = expanded;
  }, [expanded]);
  useEffect(() => {
    setTab(run ? "output" : "parameters");
    setError("");
    if (contentRef.current) contentRef.current.scrollTop = 0;
    setAdvanced(JSON.stringify(node.data, null, 2));
  }, [node.id, run?.id]);
  const kind = String(node.data.kind || "agent");
  const nodeDisabled = node.data.disabled === true;
  const bypassDescription = isWorkflowLoop(node) ? "Input continues through Done and skips the loop body."
    : kind === "condition" ? "Input follows True when connected, otherwise False."
    : kind === "dataOperation" && node.data.dataOperation === "switch" ? "Input follows Fallback when connected, otherwise the first connected output."
    : "Connected input passes through this node during execution.";
  const automationAgent = kind === 'artifactTask' && node.data.artifactTask === 'automation-engineer';
  const buildPosition = automationAgent && result?.status === 'running' ? automationBuildProgress(result.progress).detail : '';
  const specialist = ["agent", "llmAgent", "customAI"].includes(kind) || (kind === "loop" && node.data.loopAction === "customAI");
  const canRetry = specialist || (["apiTool", "apiAgent", "webAgent"].includes(kind) && ["GET", "HEAD"].includes(kind === "webAgent" ? "GET" : String(node.data.apiMethod || "GET").trim().toUpperCase()));
  const recordedInput = result && Object.prototype.hasOwnProperty.call(result, "input") ? result.input : result?.input_context;
  const inputContext = recordedInput && typeof recordedInput === "object" && !Array.isArray(recordedInput) ? recordedInput as Record<string, unknown> : undefined;
  const progress = result?.progress as { percent?: number; total_items?: number; current_item?: number } | undefined;
  const output = result?.output as Record<string, unknown> | undefined;
  const failure = result?.error_details as AgenticWorkflowFailureDetails | undefined;
  const titledResult = kind === "output" && typeof output?.title === "string" ? output.title : '';
  const presentedResult = kind === "output" && output && Object.prototype.hasOwnProperty.call(output, "data") && Boolean(titledResult || node.data.resultFields);
  const mergeInputs = kind === "aggregator" && (output?.sources ?? inputContext?.merge_inputs);
  const mergeReceipts = Array.isArray(mergeInputs) ? mergeInputs as MergeInput[] : [];
  const qualityAgentId = kind === 'qualityAgent' && typeof output?.agent_id === 'string' ? output.agent_id : '';
  const qualityRunId = qualityAgentId.startsWith('browser-') && typeof output?.quality_run_id === 'string' ? output.quality_run_id : '';
  const automationCounts = output?.automation_counts as {verified:number;unverified:number;failed:number;needs_input:number;partial?:number} | undefined;
  const sprintCoverage = output?.sprint_coverage as { stories_processed: number; stories_selected: number; stories_with_cases: number;
    cases_generated: number; cases_assessed: number; cases_data_ready: number; cases_data_needing_input: number; cases_build_reached: number } | undefined;
  const executionReviewCount = typeof output?.automation_execution_review_count === 'number' ? output.automation_execution_review_count : 0;
  const batchFailures = Array.isArray(output?.iteration_failures) ? output.iteration_failures : [];
  const template = (run?.workflow_snapshot.settings as {template_id?: string} | undefined)?.template_id;
  const sprintRun = template === 'sprint-automator' || template === 'spec-to-script';
  const sprintStage: SprintStage | undefined = !sprintRun ? undefined
    : kind === 'apiTool' && node.data.apiResource === 'workspaceSprintStories' ? 'sprint-stories'
    : kind === 'artifactTask' && (node.data.artifactTask === 'story-assurance' || node.data.artifactTask === 'test-case-generation' || node.data.artifactTask === 'test-case-assurance')
      ? node.data.artifactTask : undefined;
  const structuredSprintData = sprintRun && kind === 'artifactTask' && node.data.artifactTask === 'test-data-generator' && Array.isArray(output?.data);
  const sprintLoop = sprintRun && isWorkflowLoop(node) && (node.id === 'each-story' || node.id === 'each-test-case');
  const loopItemSingular = node.id === 'each-story' ? 'Story' : 'Test Case';
  const loopItemPlural = node.id === 'each-story' ? 'Stories' : 'Test Cases';
  const sprintTrigger = sprintRun && kind === 'trigger';
  const structuredSprintOutput = output && (sprintStage || structuredSprintData || sprintLoop || sprintTrigger);
  const artifactOutput = automationAgent || kind === 'output' && Boolean(automationCounts)
    && (template === 'manual-test-automation' || template === 'sprint-automator' || template === 'spec-to-script');
  const agentOutput = (nodeKinds.kinds[kind as WorkflowNodeKind] as { agent_output?: string } | undefined)?.agent_output;
  const finalOnly = agentOutput === 'final' || agentOutput === 'loop-review' && node.data.loopAction === 'customAI';
  const caseGenerationRun = Boolean(run) && kind === 'artifactTask' && node.data.artifactTask === 'test-case-generation';
  const availableTabs: (typeof tab)[] = automationAgent && run ? ["parameters", "output", "logs", "model calls"] : artifactOutput ? ["parameters", "output"] : finalOnly && !caseGenerationRun
    ? ["parameters", "input", "output"] : ["parameters", "input", "output", "logs", "model calls"];
  const selectedTab = availableTabs.includes(tab) ? tab : "output";
  const splitData = expanded && !artifactOutput && !["logs", "model calls"].includes(selectedTab) && (!run || editable || selectedTab !== "parameters");
  const field = (name: string, label: string, multiline = false) => (
    <label>
      <span>{label}</span>
      {multiline ? (
        <textarea
          aria-label={label}
          value={String(node.data[name] || "")}
          onChange={(event) => props.onChange({ [name]: event.target.value })}
          rows={4}
        />
      ) : (
        <input
          aria-label={label}
          value={String(node.data[name] || "")}
          onChange={(event) => props.onChange({ [name]: event.target.value })}
        />
      )}
    </label>
  );
  const input = (
    <section className="studio-inspector-pane" aria-label="Node input">
      <h3>Input</h3>
      <p className="studio-caption">
        {incoming.length
          ? `Connected from ${incoming.map((item) => item.data.label || item.id).join(", ")}`
          : "Workflow request"}
      </p>
      <WorkflowDataView
        value={inputContext && Object.prototype.hasOwnProperty.call(inputContext, "input") ? inputContext.input : recordedInput}
        pathPrefix="$input"
        defaultMode={run ? "json" : "readable"}
        jsonLabel="Node input JSON"
        copyJsonLabel="Copy input JSON"
        empty={
          run ? "No input was recorded for this step." : incoming.length
            ? "Execute this step to receive upstream data. Required preceding steps will run first."
            : "The manual trigger receives your workflow input."
        }
      />
      {inputContext && Object.prototype.hasOwnProperty.call(inputContext, "input") && <details><summary>Recorded input context and prompt</summary><WorkflowDataView value={inputContext} defaultMode={run ? "json" : "readable"} jsonLabel="Recorded input context JSON" /></details>}
    </section>
  );
  const outputPane = (
    <section className="studio-inspector-pane" aria-label="Node output">
      <h3>Output</h3>
      {run && node.data.kind === "artifactTask" && node.data.artifactTask === "test-case-generation" && <WorkflowLibraryReviewActions run={run} nodeId={node.id} />}
      {props.stale && (
        <p className="studio-notice">
          The definition has changed. Run again to refresh this result.
        </p>
      )}
      {run && run.execution_mode !== "review" && (
        <p className="studio-notice">
          Preview data. No model or workflow tool was executed.
        </p>
      )}
      {result && (
        <p className="studio-caption" role="status">
          {String(result.status).replace(/_/g, " ")} ·{" "}
          {String(result.attempts || 0)}{" "}
          {Number(result.attempts) === 1 ? "attempt" : "attempts"}
          {result.started_at ? ` · ${executionDuration(result.started_at, result.completed_at)}` : ""}
        </p>
      )}
      {buildPosition && <p role="status">{buildPosition}</p>}
      {result?.error ? <p role="alert" className="studio-notice">{typeof result.error === "string" ? result.error : JSON.stringify(result.error)}</p> : null}
      {artifactOutput ? <WorkflowFailureResolution value={failure?.resolution} /> : <WorkflowFailureDetails value={result?.error_details} />}
      {automationAgent && (failure?.reconciliation_required || failure?.outcome_unknown) && (failure.code === 'AGENT_LIBRARY_PUBLICATION_OUTCOME_UNKNOWN'
        ? <p className="studio-notice" role="status">Check the Test Automation Library for the saved case before rerunning the workflow.</p>
        : <AutomationReconciliationNotice />)}
      {kind === "output" && sprintCoverage && <section aria-label="Sprint coverage">
        <h4>Sprint coverage</h4>
        <p>{sprintCoverage.stories_processed} of {sprintCoverage.stories_selected} Stories processed · {sprintCoverage.stories_with_cases} with Test Cases</p>
        <p>{sprintCoverage.cases_generated} cases generated · {sprintCoverage.cases_assessed} with completed assurance · {sprintCoverage.cases_data_ready} with data ready{sprintCoverage.cases_data_needing_input ? ` · ${sprintCoverage.cases_data_needing_input} need data input` : ""} · {sprintCoverage.cases_build_reached} reached Automation Build</p>
        {props.onOpenSprintResults && <button type="button" className="ghost-button" onClick={props.onOpenSprintResults}>Review per-case results</button>}
      </section>}
      {automationCounts && <p role="status">{automationCounts.verified} verified · {automationCounts.unverified} generated, unverified{automationCounts.partial ? ` · ${automationCounts.partial} partial` : ''} · {automationCounts.failed} failed · {automationCounts.needs_input} need input</p>}
      {executionReviewCount > 0 && <p role="status">{executionReviewCount} generated {executionReviewCount === 1 ? 'draft needs' : 'drafts need'} execution review.</p>}
      {run && automationAgent && output?.data != null && (Array.isArray(output.data)
        ? <WorkflowSprintAutomationResult value={output.data} publication={output.library_publication} projectId={run.project_id} scriptOnly={output.format === 'automation-scripts-v1'} />
        : <WorkflowAutomationResult key={JSON.stringify([run.id,node.id,result?.iteration_path])}
          value={output.data} runId={run.id} nodeId={node.id} projectId={run.project_id}
          iterationPath={Array.isArray(result?.iteration_path) ? result.iteration_path : undefined}
          scriptOnly={output.format === 'automation-scripts-v1'}
          canAccept={result?.status==='completed' && ['completed','needs_review'].includes(run.status)}/>)}
      {sprintStage && <WorkflowSprintStageResult stage={sprintStage} value={output?.data} />}
      {kind === 'artifactTask' && node.data.artifactTask === 'test-data-generator' && <WorkflowTestDataResult value={output?.data} />}
      {sprintTrigger && output && <p>Started the workflow with the selected Sprint.</p>}
      {sprintLoop && (output || progress?.total_items != null) && <p role="status">
        {typeof output?.processed === 'number' ? `${output.processed} ${output.processed === 1 ? loopItemSingular : loopItemPlural} processed`
          : progress?.current_item ? `Processing ${loopItemSingular} ${progress.current_item} of ${progress.total_items}` : `${progress?.total_items} ${progress?.total_items === 1 ? loopItemSingular : loopItemPlural} selected`}
        {typeof output?.total_batches === 'number' && ` · ${output.total_batches} ${output.total_batches === 1 ? 'batch' : 'batches'}`}
      </p>}
      {batchFailures.length > 0 && <section aria-label="Failed loop batches"><h4>Failed loop batches</h4><ol>{batchFailures.map((failure,index)=><li key={index}>
        <strong>{failure.origin?.node_name || failure.failed_node_id} · Batch {Number(failure.batch_index)+1}</strong>
        <p>{failure.message}</p>{artifactOutput ? <WorkflowFailureResolution value={failure.resolution}/> : <WorkflowFailureDetails value={failure}/>}
      </li>)}</ol></section>}
      {mergeReceipts.length > 0 && <section aria-label="Merge inputs">
        <h4>Merge inputs</h4>
        <ol>{mergeReceipts.map((source, index) => <li key={index}>
          <strong>{source.target_handle?.replace(/^input-/, "Input ") || `Input ${source.input_index ?? index + 1}`}</strong>
          {' · '}{source.node_name || props.incoming.find(node => node.id === source.node_id)?.data.label || source.node_id || 'Connected branch'}
          {source.source_handle ? ` (${source.source_handle})` : ""}
          <div>{mergeInputLabels[source.input_state || ""] || "State unavailable"}{source.item_count != null ? ` · ${source.item_count} ${source.item_count === 1 ? 'item' : 'items'}` : ""}</div>
        </li>)}</ol>
      </section>}
      {kind === "condition" && typeof output?.matched === "boolean" && <p role="status">Selected branch <strong>{output.matched ? "True" : "False"}</strong></p>}
      {kind === "errorHandler" && output?.recovery_status === "failure_routed" && <p role="status">Upstream failure recorded and passed to this branch.</p>}
      {titledResult && <h4>{titledResult}</h4>}
      {result?.status === 'running' && !automationAgent && <progress max={100} value={progress?.percent} aria-label="Workflow step progress" />}
      {artifactOutput ? !output && !result?.error && <p>{result?.status === 'running' ? 'Completed automation code appears here when this case finishes.'
        : result?.status === 'skipped' ? String(result.skip_reason || 'This step was not reached.') : 'No automation draft was recorded.'}</p>
        : structuredSprintOutput ? <RecordedSprintOutput key={`${node.id}:${iteration}`} output={output}/>
        : presentedResult ? <>
          <WorkflowDataView key={`${node.id}-result`} value={output.data} jsonLabel="Result data JSON" />
          <details><summary>Execution details</summary><WorkflowDataView value={output} defaultMode="json" jsonLabel="Node output JSON" copyJsonLabel="Copy output JSON" /></details>
        </> : <WorkflowDataView
        key={node.id}
        value={output}
        defaultMode={run && !qualityRunId ? "json" : "readable"}
        jsonLabel="Node output JSON"
        copyJsonLabel="Copy output JSON"
        empty={
          result?.status === "running"
            ? "This step is running. Output appears here when it completes."
            : result?.status === "skipped"
              ? String(result.skip_reason || "This step was not reached.")
              : run ? "No output was recorded for this step." : undefined
        }
      />}
      {output?.session_id && props.onOpenReview ? (
        <button
          type="button"
          className="ghost-button"
          onClick={() =>
            props.onOpenReview?.(
              String(output.specialist_id || node.data.agentId),
              String(output.session_id),
            )
          }
        >
          Open saved review and sources
        </button>
      ) : null}
      {output?.repository_run_id && props.onOpenSource ? (
        <button
          type="button"
          className="ghost-button"
          onClick={() =>
            props.onOpenSource?.(
              String(output.repository_agent_type),
              String(output.repository_run_id),
            )
          }
        >
          Review source analysis
        </button>
      ) : null}
      {qualityRunId && <a className="ghost-button" href={`?${new URLSearchParams({view:'workbench',agent:qualityAgentId,quality_agent:qualityAgentId.slice(8),quality_run:qualityRunId})}`}>Open saved browser review</a>}
    </section>
  );
  const parameters = (
    <section className="studio-inspector-pane">
      <h3 className="studio-parameter-title">
        <WorkflowNodeIcon kind={kind} size={19} />
        Parameters
      </h3>
      {!EXECUTABLE_NODE_KINDS.has(kind) && (
        <p className="studio-notice">
          This node kind is unsupported. Replace it with a registered executable step.
        </p>
      )}
      <fieldset disabled={!editable || props.busy}>
        <button className="studio-node-enable" role="switch" aria-checked={!nodeDisabled} type="button"
          onClick={() => props.onChange({ disabled: nodeDisabled ? undefined : true })}>
          <span aria-hidden="true" />
          Enable node
        </button>
        {nodeDisabled && <p className="studio-caption">{bypassDescription}</p>}
        {field("label", "Node name")}
        <label>
          <span>Step kind</span>
          <select
            aria-label="Step kind"
            value={kind}
            onChange={(event) =>
              props.onChange({
                ...Object.fromEntries(
                  Object.keys(node.data).map((key) => [key, undefined]),
                ),
                ...buildNodeDefaults(event.target.value as WorkflowNodeKind, 0),
                label: node.data.label,
                disabled: node.data.disabled,
              })
            }
          >
            {Object.entries(nodeKindLabels).filter(([value])=>value===kind||!legacyNodeKinds.has(value as WorkflowNodeKind)).map(([value, label]) => (
              <option value={value} key={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {["artifactTask", "qualityAgent"].includes(kind) && <label><span>Model connection</span><select aria-label="Model connection" value={String(node.data.llmIntegrationId || "")} onChange={event => props.onChange({ llmIntegrationId: event.target.value })}><option value="">Use configured project model</option>{props.providers.filter(item => item.value).map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>}
        {specialist && (
          <>
            {kind !== "customAI" && kind !== "loop" && (
              <label>
                <span>Specialist</span>
                <select
                  aria-label="Specialist"
                  value={String(node.data.agentId || "")}
                  onChange={(event) => {
                    const saved = props.projectAgents?.find(agent => agent.id === event.target.value);
                    props.onChange(saved ? projectAgentNode(saved) : { ...specialistDefaults(event.target.value), agentVersion: undefined, agentSnapshot: undefined });
                  }}
                >
                  <option value="">Choose a specialist</option>
                  {String(node.data.agentId || "").startsWith("agent-") && !props.projectAgents?.some(agent => agent.id === node.data.agentId) && <option value={String(node.data.agentId)}>Unavailable project agent · choose another</option>}
                  {(props.projectAgents || []).map(agent => <option value={agent.id} key={agent.id}>{(agent.active_definition || agent.definition).name} · v{agent.active_version}</option>)}
                  {HELLOTEST_AGENT_CATALOG.filter(agent => agent.id !== "automation-engineer" || node.data.agentId === agent.id).map((agent) => (
                    <option value={agent.id} key={agent.id}>
                      {agent.id === "automation-engineer" ? "Automation planning review" : agent.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <p className="studio-caption">LLM required. Model failures stop this step; results include evidence and completion checks.{node.data.agentVersion ? ` This node uses saved agent version ${node.data.agentVersion}. Reselect the agent to adopt its latest active version.` : ""}</p>
            {registeredAgent && registeredAgent.active_version !== node.data.agentVersion && <button type="button" className="ghost-button" onClick={() => props.onChange(projectAgentNode(registeredAgent))}>Use active version {registeredAgent.active_version}</button>}
            {field(
              "prompt",
              kind === "customAI" ? "Your AI task" : kind === "loop" ? "Task for each item" : "Task",
              true,
            )}
            {field("instructions", kind === "loop" ? "Per-item instructions" : "Instructions", true)}
            <WorkflowSkills data={node.data} projectId={props.projectId} appTypeId={props.appTypeId} disabled={!editable || props.busy} onChange={props.onChange} />
            <label>
              <span>Model connection</span>
              <select
                value={String(node.data.llmIntegrationId || "")}
                onChange={(event) =>
                  props.onChange({
                    llmIntegrationId: event.target.value,
                    model:
                      props.providers.find(
                        (item) => item.value === event.target.value,
                      )?.modelLabel || "",
                  })
                }
              >
                {props.providers.map((item) => (
                  <option value={item.value} key={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <details>
              <summary>Grounding and context</summary>
              {field("knowledgeScope", "Evidence scopes")}
              {field("knowledgeQuery", "Retrieval query")}
              {field("contextInstructions", "Additional context", true)}
              {props.canKnowledge && (
                <SmartContextWorkbench
                  projectId={props.projectId}
                  appTypeId={props.appTypeId}
                  initialQuery={String(
                    node.data.knowledgeQuery || node.data.prompt || "",
                  )}
                  disabled={!editable || props.busy}
                  onApply={(selection) =>
                    props.onChange({
                      knowledgeSourceIds: selection.sourceIds,
                      knowledgeQuery: selection.query,
                      knowledgeSourceKinds: selection.sourceKinds,
                    })
                  }
                />
              )}
            </details>
          </>
        )}
        {kind === "repositoryAgent" && (
          <>
            {repositoryUnavailable && <p role="alert">{repositoryCatalog.data?.runtime.detail || "Repository analysis is unavailable on this worker. The saved source-agent selection is preserved."}</p>}
            <label><span>LLM provider</span><select value={String(node.data.llmIntegrationId || "")} onChange={event => props.onChange({ llmIntegrationId: event.target.value })}>{props.providers.map(provider => <option key={provider.value} value={provider.value}>{provider.label}</option>)}</select><small>An active model must review the extracted source findings.</small></label>
            <label>
              <span>Source agent</span>
              <select
                value={String(node.data.repositoryAgentType || "")}
                onChange={(event) =>
                  props.onChange({ repositoryAgentType: event.target.value })
                }
              >
                <option value="">{repositoryUnavailable ? "Repository analysis unavailable" : "Choose a source agent"}</option>
                {repositoryUnavailable && Boolean(node.data.repositoryAgentType) && <option value={String(node.data.repositoryAgentType)}>{String(node.data.repositoryAgentType)} · unavailable</option>}
                {(repositoryUnavailable ? [] : REPOSITORY_AGENTS).map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.name}
                  </option>
                ))}
              </select>
            </label>
            <p className="studio-caption">
              Uses the existing source analysis pipeline: fetch, inspect, derive
              and validate. Set the GitHub URL and optional saved integration in
              Workflow input. Findings remain drafts for human review.
            </p>
          </>
        )}
        {(['agent', 'llmAgent', 'customAI', 'artifactTask', 'repositoryAgent'].includes(kind) || kind === 'loop' && node.data.loopAction === 'customAI') && <NodeAiSettings
          key={node.id} value={node.data.aiConfiguration as NodeAiConfiguration | undefined}
          defaults={nodeAiDefaults({...node.data,agentSnapshot:node.data.agentSnapshot || (registeredAgent && registeredAgent.active_version === node.data.agentVersion ? {definition:registeredAgent.active_definition || registeredAgent.definition} : undefined)})}
          reviewCriteria={String(node.data.reviewCriteria || '')}
          agent={['agent', 'llmAgent', 'customAI'].includes(kind)}
          onChange={aiConfiguration => props.onChange({ aiConfiguration })}
          onReviewCriteriaChange={reviewCriteria => props.onChange({ reviewCriteria })} />}
        <WorkflowOperationFields
          data={node.data}
          projectId={props.projectId}
          appTypeId={props.appTypeId}
          canRun={props.canRun}
          triggerInput={triggerInput}
          onChange={props.onChange}
        />
        {kind === "trigger" && (
          <p className="studio-caption">
            Starts manually with the JSON object in Workflow input. Connect its
            output to your first step.
          </p>
        )}
        {["aggregator", "output"].includes(kind) && (
          <p className="studio-caption">
            Collects every connected review. Results and source analyses remain
            available for inspection; publishing is a separate action.
          </p>
        )}
        {field("summary", "Description", true)}
        <details>
          <summary>Execution settings</summary>
          <label><span>Timeout (ms)</span><input type="number" min={1000} max={kind === "artifactTask" || kind === "loop" && node.data.loopAction === "workflow" ? 3600000 : kind === "qualityAgent" ? 240000 : kind === "repositoryAgent" ? 180000 : kind === "agent" || kind === "customAI" ? 150000 : 70000} step={1000} value={String(node.data.timeoutMs ?? "")} onChange={event => props.onChange({ timeoutMs: event.target.value })} /></label>
          <label>
            <span>On error</span>
            <select
              aria-label="On error"
              value={String(node.data.onError || "stop")}
              onChange={(event) =>
                props.onChange({ onError: event.target.value })
              }
            >
              <option value="stop">Stop workflow</option>
              <option value="errorOutput">Route to error handler</option>
            </select>
          </label>
          {canRetry ? <>
            <label><span>Retries</span><select aria-label="Retries" value={String(node.data.retryCount || "0")} onChange={event => props.onChange({ retryCount: event.target.value })}><option value="0">No automatic retries</option><option value="1">Retry once</option><option value="2">Retry twice</option></select></label>
            <label><span>Retry delay (ms)</span><input type="number" min={0} max={10000} step={100} value={String(node.data.retryDelayMs ?? 500)} onChange={event => props.onChange({ retryDelayMs: event.target.value })} /></label>
            <p className="studio-caption">Only transient failures retry, within this step's timeout. Each retry and its delay appear in the log.</p>
          </> : <p className="studio-caption">This node runs once per execution. Automatic retries are unavailable for operations that may change data.</p>}
          {!canRetry && Number(node.data.retryCount) > 0 && <button type="button" className="ghost-button" onClick={() => props.onChange({ retryCount: "0" })}>Clear unsupported retries</button>}
          <label><span>Logging</span><select aria-label="Logging" value={String(node.data.logLevel || "standard")} onChange={event => props.onChange({ logLevel: event.target.value })}><option value="standard">Standard · events and errors</option><option value="audit">Audit · include sizes and source IDs</option></select></label>
          {field("outputKey", "Output label")}
          <p className="studio-caption">
            Failed steps stop by default. Route errors to a connected Error handler to handle recorded failures.
            Source analysis and MCP calls run once.
          </p>
        </details>
        <details
          onToggle={(event) => {
            if (event.currentTarget.open)
              setAdvanced(JSON.stringify(node.data, null, 2));
          }}
        >
          <summary>Advanced configuration</summary>
          <p className="studio-caption">
            Existing preview and tool settings are preserved here. Readiness
            validates all settings before execution.
          </p>
          <label>
            <span>Node configuration JSON</span>
            <textarea
              rows={10}
              value={advanced}
              onChange={(event) => setAdvanced(event.target.value)}
            />
          </label>
          {editable && (
            <button
              className="ghost-button"
              type="button"
              onClick={() => {
                try {
                  const parsed = JSON.parse(advanced);
                  if (
                    !parsed ||
                    Array.isArray(parsed) ||
                    typeof parsed !== "object"
                  )
                    throw Error("Enter a JSON object.");
                  props.onChange({
                    ...Object.fromEntries(
                      Object.keys(node.data).map((key) => [key, undefined]),
                    ),
                    ...parsed,
                  });
                  setError("");
                } catch (failure) {
                  setError(
                    failure instanceof Error
                      ? failure.message
                      : "Invalid configuration",
                  );
                }
              }}
            >
              Apply configuration
            </button>
          )}
          {error && <p role="alert">{error}</p>}
        </details>
      </fieldset>
      {["apiTool", "apiAgent"].includes(kind) &&
        props.onTestApi &&
        props.canRun && !nodeDisabled && (
          <>
            <p className="studio-caption">
              Testing sends a real HTTP request. Workflow graph previews do not
              call this endpoint. Mapped requests run their preceding steps to resolve input.
            </p>
            <button
              type="button"
              className="ghost-button"
              disabled={props.busy || props.testingApi}
              onClick={props.onTestApi}
            >
              {props.testingApi ? "Testing API…" : "Test API output"}
            </button>
            {node.data.apiTestOutput ? (
              <WorkflowDataView value={String(node.data.apiTestOutput)} />
            ) : null}
          </>
        )}
    </section>
  );
  const inspector = (
    <>
      {expanded && (
        <div
          className="studio-inspector-backdrop"
          aria-hidden="true"
          onClick={props.onExpand}
        />
      )}
      <aside
        ref={root}
        tabIndex={-1}
        className={`studio-inspector ${props.collapsible ? "is-execution-inspector" : ""} ${expanded ? "workflow-studio is-expanded" : ""}`}
        role={expanded ? "dialog" : undefined}
        aria-modal={expanded || undefined}
        aria-label={`Inspect ${node.data.label || node.id}`}
      >
        <header>
          <div>
            <small>{nodeKindLabels[kind as WorkflowNodeKind] || kind}</small>
            <strong>{String(node.data.label || "Node details")}</strong>
          </div>
          <button
            ref={expandButtonRef}
            type="button"
            className="studio-icon-button"
            aria-label={
              expanded ? "Collapse node details" : "Expand node details"
            }
            title={expanded ? "Collapse node details" : "Expand input and output"}
            onClick={props.onExpand}
          >
            <IconArrowsMaximize size={17} />
          </button>
          {(editable || !run || expanded || props.collapsible) && (
            <button
              type="button"
              className="studio-icon-button"
              aria-label={props.collapsible && !expanded ? "Hide node details" : "Close node details"}
              onClick={props.onClose}
            >
              <IconX size={18} />
            </button>
          )}
        </header>
        <WorkflowNodeStatusStrip result={result} usage={props.modelUsage} />
        {iterations.length > 0 && <div className="studio-iteration-selector">
          <label><span>Loop batch result</span><select aria-label="Loop batch result" value={snapshot ? iteration : "latest"} onChange={event => selectIteration(event.target.value)}>
            <option value="latest">Latest recorded result</option>
            {iterations.map((item, index) => {
              const batch = Number.isInteger(item.batch_index) ? Number(item.batch_index) + 1 : index + 1;
              const start = Number(item.input_start_index), count = Number(item.input_item_count);
              const range = Number.isInteger(start) && Number.isInteger(count) && count > 0 ? ` · items ${start + 1}–${start + count}` : "";
              const status = iterationReviewStatus(item) || item.status || "recorded";
              const path = iterationPath(item.iteration_path);
              const subject = sprintRun ? recordedSprintSubject(item) : undefined;
              return <option key={index} value={index}>{`Batch ${batch}${subject ? ` · ${subject}` : ""} · ${String(status).replace(/_/g, " ")}${range}${path ? ` · ${path}` : ""}`}</option>;
            })}
          </select></label>
          <p className="studio-caption">{snapshot ? `${iterationPath(snapshot.iteration_path) || "Recorded batch"}.` : `${iterations.length} recorded batch results. Latest follows the current node result.`}</p>
        </div>}
        <nav aria-label="Node details">
          {availableTabs.map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={selectedTab === item}
              onClick={() => setTab(item)}
            >
              {item === "model calls" ? "Model calls" : item[0].toUpperCase() + item.slice(1)}
              {item === "model calls" && props.modelUsage?.calls ? <small>{props.modelUsage.calls}</small> : null}
              {item === "logs" && Array.isArray(result?.logs) && result.logs.length > 0 ? <small>{result.logs.length}</small> : null}
            </button>
          ))}
        </nav>
        <div
          ref={contentRef}
          className={`studio-inspector-content ${splitData ? run && !editable ? "is-two-pane" : "is-three-pane" : ""}`}
        >
          {splitData ? (
            <>
              {input}
              {(!run || editable) && parameters}
              {outputPane}
            </>
          ) : selectedTab === "input" ? (
            input
          ) : selectedTab === "output" ? (
            outputPane
          ) : selectedTab === "model calls" ? (
            <section className="studio-inspector-pane">{iterations.length > 0 && <p className="studio-caption">Model calls show this node across all recorded batches. Use each call's captured context to identify its iteration.</p>}<WorkflowNodeModelCalls key={`${run?.id}:${node.id}`} projectId={props.projectId} runId={run?.id} nodeId={node.id} live={run?.status === "running" || run?.status === "queued"} /></section>
          ) : selectedTab === "logs" ? (
            <section className="studio-inspector-pane">
              <h3>Execution log</h3>
              <WorkflowExecutionLog logs={result?.logs} />
            </section>
          ) : (
            parameters
          )}
        </div>
        {(editable || props.canRun) && (
          <footer>
            {editable && (
              <button
                type="button"
                className="studio-icon-button"
                disabled={props.busy}
                aria-label="Delete selected node"
                onClick={props.onDelete}
              >
                <IconTrash size={17} />
              </button>
            )}
            {props.canRun && !nodeDisabled && EXECUTABLE_NODE_KINDS.has(kind) && (
              <button
                type="button"
                className="primary-button"
                disabled={props.busy}
                onClick={props.onExecute}
              >
                <IconPlayerPlay size={16} />
                Execute step
              </button>
            )}
            {props.canRun && !nodeDisabled && <small>Preceding steps run first.</small>}
          </footer>
        )}
      </aside>
    </>
  );
  // Expanded execution details must sit outside the execution dialog: its
  // focus manager correctly makes the parent inert while this dialog is open.
  return expanded ? createPortal(inspector, document.body) : inspector;
}
