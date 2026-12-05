import { useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { IconChevronDown, IconX } from "@tabler/icons-react";
import type { AgenticWorkflowNode } from "@hellotest/platform/frontend/src/types";
import { agenticApi } from "../api.client";
import { SprintRepositorySetup } from "./SprintRepositorySetup";
import { useWorkflowSearch } from './useWorkflowSearch';
import { workflowAutomationSettings } from './workflowAutomationSettings';
import { sprintCaseLimitDefault } from './sprintAutomatorInput';
import "./SprintAutomatorSetup.css";

type Props = {
  projectId: string;
  appTypeId: string;
  input: string;
  onInput: (input: string) => void;
  editable: boolean;
  canRun?: boolean;
  busy: boolean;
  canViewSprints: boolean;
  canViewTestData: boolean;
  repositorySource?: { canViewConnections: boolean };
  onConfigureAutomation?: () => void;
  onConfigureTestData?: () => void;
  runPlan?: { nodes: AgenticWorkflowNode[]; settings: Record<string, unknown> };
};
function configuration(input: string): { value: Record<string, unknown> | null; error: string } {
  try {
    const value: unknown = JSON.parse(input.trim() || "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return { value: null, error: "Workflow input must be a JSON object. Correct the raw input before choosing a Sprint." };
    return { value: value as Record<string, unknown>, error: "" };
  } catch {
    return { value: null, error: "Workflow input contains invalid JSON. Correct the raw input before choosing a Sprint; your text has been preserved." };
  }
}

function enabledSprintTask(nodes: AgenticWorkflowNode[], task: string) {
  return nodes.find(({ data }) => data.kind === "artifactTask" && data.artifactTask === task && !data.disabled)?.data;
}

function automationGuidance(plan: NonNullable<Props["runPlan"]>, input: Record<string, unknown>) {
  const automation = enabledSprintTask(plan.nodes, "automation-engineer");
  if (!automation) return "";
  const { apiOnly, verificationRequested } = workflowAutomationSettings(automation);
  if (apiOnly) return "API cases use the requests and test data supplied by the plan.";
  if (automation.testEnvironmentId) return "The selected Test Environment supplies the application URL and protects available login inputs.";
  if (verificationRequested) return "Select a Test Environment to replay the generated Web test.";
  const startUrl = Object.prototype.hasOwnProperty.call(automation, "automationStartUrl") ? automation.automationStartUrl : input.automation_start_url;
  return typeof startUrl === "string" && startUrl.trim()
    ? "The fallback Start URL is set. Select a Test Environment if the cases need protected inputs."
    : "Choose a Test Environment or enter a fallback Start URL for Web cases.";
}

function SprintTestDataGuidance({ node, projectId, appTypeId, canViewTestData, onConfigure }: {
  node: AgenticWorkflowNode['data']; projectId: string; appTypeId: string; canViewTestData: boolean; onConfigure?: () => void;
}) {
  const usesDataSet = node.testDataSource === 'dataset';
  const dataSetId = usesDataSet ? String(node.testDataSetId || '') : '';
  const selected = useQuery({
    queryKey: ['workflow-test-data-sets', projectId, appTypeId],
    queryFn: ({ signal }) => agenticApi.workflowTestDataSets.list({ project_id: projectId, ...(appTypeId ? { app_type_id: appTypeId } : {}) }, { signal }),
    enabled: Boolean(projectId && canViewTestData && dataSetId), retry: false, staleTime: 30000,
    select: sets => sets.find(set => set.id === dataSetId)?.name ?? null,
  });
  const label = !usesDataSet ? 'Authored and synthetic case data'
    : !dataSetId ? 'Choose a Test Data Set'
    : canViewTestData && selected.data ? selected.data
    : canViewTestData && selected.isSuccess ? 'Selected Test Data Set unavailable' : 'Test Data Set selected';
  return <p><strong>Test data</strong> · {label}{onConfigure && <> <button type="button" onClick={onConfigure}>Configure Test Data Generator</button></>}</p>;
}

function SprintRunPlan({ plan, input }: { plan: NonNullable<Props["runPlan"]>; input: Record<string, unknown> }) {
  const { nodes, settings } = plan;
  const generation = enabledSprintTask(nodes, "test-case-generation");
  const testData = enabledSprintTask(nodes, "test-data-generator");
  const automation = enabledSprintTask(nodes, "automation-engineer");
  const loops = ["each-story", "each-test-case"].map(id => nodes.find(node => node.id === id && node.data.kind === "loop"
    && node.data.loopAction === "workflow" && !node.data.disabled)?.data);
  const continueOnItemFailure = loops.every(loop => loop?.loopItemFailure === "continue");
  const limitValue = generation && Object.prototype.hasOwnProperty.call(generation, "maxCasesPerStory")
    ? generation.maxCasesPerStory : input.max_cases_per_story ?? sprintCaseLimitDefault(settings);
  const limit = typeof limitValue === "number" || typeof limitValue === "string" ? Number(limitValue) : NaN;
  const { apiOnly, browserMode, canVerifyWeb, verificationMode, verificationRequested } = workflowAutomationSettings(automation);
  return (
    <details className="sprint-run-plan">
      <summary>Run plan</summary>
      <dl>
        {generation && <div><dt>Test Cases</dt><dd>{Number.isInteger(limit) && limit >= 1 && limit <= 10
          ? `Up to ${limit} per Story` : "Set a limit of 1–10 per Story in the Test Case Generator"}</dd></div>}
        {testData && <div><dt>Test data</dt><dd>{testData.testDataSource === "dataset"
          ? testData.testDataSetId ? "Map the selected Test Data Set to each case's required inputs." : "Select a Test Data Set on the Test Data Generator."
          : "Fill each case's eligible missing inputs with synthetic values."}</dd></div>}
        {continueOnItemFailure && <div><dt>Iteration</dt><dd>Process all cases in each Story and continue after an individual case or Story failure.</dd></div>}
        {generation && <div><dt>API evidence</dt><dd>Attach an OpenAPI or Postman export, HAR capture, or cURL file to a Story to ground its API cases.</dd></div>}
        {automation && <>
          <div><dt>Browser during build</dt><dd>{apiOnly ? "API-only build" : browserMode === "perform_steps" ? "Run the case's actions in the test application. This can submit forms or create records." : browserMode === "offline" ? "Generate without opening the application" : "Inspect the starting page"}</dd></div>
          <div><dt>Execution evidence</dt><dd>{verificationRequested && !apiOnly
            ? canVerifyWeb ? `Replay supported web cases in fresh Chromium with ${verificationMode === "verify_cli" ? "Playwright Test CLI" : "HelloTest"}`
              : "To replay generated web tests, set Perform the test steps and select a Test Environment on the automation node."
            : "Generated automation remains unverified until a Test Run passes"}</dd></div>
        </>}
        <div><dt>Library</dt><dd>{settings.library_publication_mode === "automatic" ? "Save eligible drafts for review" : "Approve draft acceptance from the run results"}</dd></div>
      </dl>
    </details>
  );
}

/** One searchable scope control; task and connection settings belong to their nodes. */
export function SprintAutomatorSetup(props: Props) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const { query, searchPending } = useWorkflowSearch(search);
  const [active, setActive] = useState(0);
  const [selection, setSelection] = useState({ id: "", label: "" });
  const parsed = configuration(props.input);
  const automationHint = props.runPlan && parsed.value ? automationGuidance(props.runPlan, parsed.value) : "";
  const testData = props.runPlan && parsed.value ? enabledSprintTask(props.runPlan.nodes, 'test-data-generator') : undefined;
  const sprintId = typeof parsed.value?.sprint_id === "string" ? parsed.value.sprint_id : "";
  const disabled = (!props.editable && !props.canRun) || props.busy || !parsed.value || !props.projectId || !props.canViewSprints;
  useEffect(() => { setOpen(false); setSearch(""); setSelection({ id: "", label: "" }); }, [props.projectId]);
  const sprints = useQuery({
    queryKey: ["sprint-automator-sprints", props.projectId, query],
    queryFn: ({ signal }) => agenticApi.evidenceScope.options({ project_id: props.projectId, field: "sprint_id", limit: 10, search: query }, { signal }),
    enabled: Boolean(props.projectId && props.canViewSprints) && !searchPending, retry: false, staleTime: 30000,
  });
  const waiting = sprints.isFetching || searchPending;
  const options = searchPending ? [] : (sprints.data?.items || []).slice(0, 10);
  const selected = selection.id === sprintId ? selection.label : sprints.data?.items?.find(item => item.id === sprintId)?.label || sprintId;
  useEffect(() => {
    const option = sprints.data?.items?.find(item => item.id === sprintId);
    if (option) setSelection({ id: option.id, label: option.label });
  }, [sprintId, sprints.data]);
  useEffect(() => setActive(0), [query]);
  const choose = (value: string, label = "") => {
    if (disabled || !parsed.value) return;
    props.onInput(JSON.stringify({ ...parsed.value, sprint_id: value }, null, 2));
    setSelection({ id: value, label }); setOpen(false); setSearch("");
  };
  const show = () => { if (!disabled) { setSearch(""); setOpen(true); setActive(0); } };
  return <section className="sprint-automator-setup" aria-label="Sprint scope">
    <div className="sprint-scope-label"><strong>Sprint</strong><small>Configure each task in its node.</small></div>
    <div className="sprint-combobox" onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) { setOpen(false); setSearch(""); }
    }}>
      <div className="sprint-combobox-control">
        <input ref={inputRef} role="combobox" aria-label="Sprint" aria-expanded={open} aria-controls={`${id}-options`} aria-autocomplete="list"
          aria-activedescendant={open && options[active] ? `${id}-option-${active}` : undefined}
          value={open ? search : selected} placeholder="Search and select a Sprint" maxLength={255} disabled={disabled}
          onFocus={show} onClick={() => { if (!open) show(); }}
          onChange={event => { setSearch(event.target.value); setOpen(true); setActive(0); }}
          onKeyDown={event => {
            if (event.key === "Escape") { event.preventDefault(); setOpen(false); setSearch(""); }
            if (["ArrowDown", "ArrowUp"].includes(event.key)) {
              event.preventDefault();
              if (!open) show();
              else setActive(index => options.length ? (index + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length : 0);
            }
            if (event.key === "Enter" && open) { event.preventDefault(); const option = options[active]; if (option) choose(option.id, option.label); }
          }} />
        {sprintId && <button type="button" aria-label="Clear Sprint" disabled={disabled} onMouseDown={event => event.preventDefault()} onClick={() => choose("")}><IconX size={14} /></button>}
        <button type="button" aria-label="Choose Sprint" aria-expanded={open} disabled={disabled} onMouseDown={event => event.preventDefault()} onClick={() => { if (open) setOpen(false); else { inputRef.current?.focus(); show(); } }}><IconChevronDown size={15} /></button>
      </div>
      {open && <div className="sprint-combobox-menu">
        <div id={`${id}-options`} role="listbox" aria-label="Available Sprints" aria-busy={waiting}>
          {options.map((option, index) => <div key={option.id} id={`${id}-option-${index}`} role="option" aria-selected={sprintId === option.id}
            className={active === index ? "is-active" : ""} onMouseDown={event => event.preventDefault()} onMouseEnter={() => setActive(index)} onClick={() => choose(option.id, option.label)}>
            <span>{option.label}</span><small>{option.id}</small>
          </div>)}
        </div>
        {waiting ? <p role="status">Searching Sprints…</p> : sprints.isError ? <p role="alert">Sprints could not be loaded. <button type="button" onClick={() => void sprints.refetch()}>Retry</button></p>
          : !options.length ? <p role="status">{query ? "No matching Sprints." : "No Sprints available."}</p>
          : sprints.data?.has_more ? <p>Showing 10 results. Type to narrow the list.</p> : null}
      </div>}
    </div>
    {parsed.error && <p className="sprint-setup-error" role="alert">{parsed.error}</p>}
    {!props.projectId ? <p role="status">Choose a project to load Sprints.</p> : !props.canViewSprints ? <p role="status">Sprint access is required to browse this project's Sprints.</p> : null}
    {props.repositorySource && parsed.value && <SprintRepositorySetup projectId={props.projectId} input={parsed.value} onInput={props.onInput}
      disabled={disabled} canViewConnections={props.repositorySource.canViewConnections} />}
    {(testData || props.onConfigureAutomation && automationHint) && <div className="sprint-task-guidance">
      {testData && <SprintTestDataGuidance node={testData} projectId={props.projectId} appTypeId={props.appTypeId}
        canViewTestData={props.canViewTestData} onConfigure={props.onConfigureTestData} />}
      {props.onConfigureAutomation && automationHint && <p>{automationHint} <button type="button" onClick={props.onConfigureAutomation}>Configure Automation Build Agent</button></p>}
    </div>}
    {parsed.value && props.runPlan && <SprintRunPlan plan={props.runPlan} input={parsed.value} />}
  </section>;
}
