import {automationOwnerAst,findAutomationBinding} from "./helpers/automationWorkspaceSources.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import ts from "typescript";

const require = createRequire(new URL("../../../platform/frontend/package.json", import.meta.url));
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const source = file => readFileSync(new URL(file, import.meta.url), "utf8");
const transpile = value => ts.transpileModule(value, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX
} }).outputText;
const load = (file, dependencies = {}) => {
  const exports = {};
  new Function("require", "exports", transpile(source(file)))(name => Object.hasOwn(dependencies, name) ? dependencies[name] : require(name), exports);
  return exports;
};
const monitoring = load("../../frontend/lib/automationActivityMonitoring.ts");
const activityStream = load("../../frontend/lib/automationActivityStream.ts", {
  "@hellotest/platform/frontend/src/lib/httpClient": {},
  "@hellotest/platform/frontend/src/platform/lib/serviceEndpoints": {}
});
const page = automationOwnerAst("workspaces/case/useAutomationCaseBuildActions.tsx");
const find = (node, predicate) => predicate(node) ? node : ts.forEachChild(node, child => find(child, predicate));
const cancelMutation = find(page, node => ts.isVariableDeclaration(node) && node.name.getText(page) === "cancelAutomationBuild");
assert.ok(cancelMutation && ts.isCallExpression(cancelMutation.initializer));
const mutationSource = cancelMutation.initializer.arguments[0].getText(page);
const mutationFixture = (overrides = {}) => {
  const calls = [], invalidated = [], statuses = [], successes = [];
  const context = {
    canUseAutomationBuilder: true, canUseAutomationAi: true, projectId: "project",
    agentBuildTracking: { transactionId: "build", projectId: "project" },
    api: { testCases: { cancelAutomationBuild: async id => { calls.push(id); return { transaction_id: id, status: "cancelled", cancelled: true }; } } },
    queryClient: { invalidateQueries: async options => { invalidated.push(options.queryKey); } },
    authoring:{buildUpdated:(id,status)=>{assert.equal(id,"build");statuses.push(status);}},reviewBuildCancelled:id=>assert.equal(id,"build"),
    showSuccess: value => successes.push(value), showError: () => {}, ...overrides
  };
  const options = new Function(...Object.keys(context), transpile(`return (${mutationSource});`))(...Object.values(context));
  return { options, calls, invalidated, statuses, successes };
};

const activity = (overrides = {}) => ({ id: "build", project_id: "project", app_type_id: "app", action: "automation_generator_run", status: "running", metadata: {}, ...overrides });
function activityFixture({ current = activity(), previous, selectedId = "", denied = [], stoppingActivityId, history = [], withStop = true, caseId = "case" } = {}) {
  let stateIndex = 0;
  const stops = [], refetches = [], workspaces = [], retries = [], reviews = [];
  const Workspace = props => { workspaces.push(props); return React.createElement("div", { "data-workspace-stopped": props.stopped || undefined }, "Saved source and evidence"); };
  const dependencies = {
    "@hellotest/ai/agent-activity": { AgentActivityDisclosure: () => null },
    "../hooks/useAutomationActivityStream": { useAutomationActivityStream: () => ({ state: "polling", connected: false, error: null }) },
    "../lib/automationActivityStream": activityStream,
    "../lib/automationQueryKeys": load("../../frontend/lib/automationQueryKeys.ts"),
    react: { ...React, useEffect: () => {}, useRef: value => ({ current: value }), useState: value => [stateIndex++ === 0 ? selectedId : value, () => {}] },
    "@tanstack/react-query": { useQueryClient: () => ({ setQueryData() {} }), useQuery: options => ({
      data: options.queryKey[0] === "automation-agent-history" ? { items: history, next_cursor: null }
        : options.queryKey[0] === "automation-agent-record" ? previous : current,
      isPending: false, isFetching: false, isError: false,
      refetch: async () => { refetches.push(options.queryKey[0]); }
    }) },
    "@hellotest/testing/frontend/api.client": { testingApi: { testCases: {} } },
    "@hellotest/platform/frontend/src/platform/hooks/useCapabilityAccess": { useCapabilityAccess: () => ({ can: permission => !denied.includes(permission) }) },
    "@hellotest/platform/frontend/src/platform/components/RichTextEditor": { richTextToPlainText: value => value },
    "./AutomationEngineerWorkspace": { AutomationEngineerWorkspace: Workspace },
    "./AutomationSourceProposalReview": { AutomationSourceProposalReview: () => null },
    "./AutomationBuildDownloads": { AutomationBuildDownloads: () => null },
    "../lib/automationActivityMonitoring": monitoring,
    "./AutomationAgentActivity.css": {}
  };
  const { AutomationAgentActivity } = load("../../frontend/components/AutomationAgentActivity.tsx", dependencies);
  const tree = AutomationAgentActivity({ projectId: "project", appTypeId: "app", caseId: caseId || undefined, caseTitle: "Case", onStop: withStop ? id => stops.push(id) : undefined, onRetry: ids => retries.push(ids), onReview: id => reviews.push(id), stoppingActivityId });
  const nodes = [];
  const visit = node => {
    if (!React.isValidElement(node)) return;
    nodes.push(node);
    React.Children.forEach(node.props.children, visit);
  };
  visit(tree);
  const buttons = nodes.filter(node => node.type === "button");
  const button = text => buttons.find(node => React.Children.toArray(node.props.children).join("") === text);
  return { tree, html: renderToStaticMarkup(tree), button, stops, refetches, workspaces, retries, reviews };
}

test("the cancellation API sends only an empty POST body to the encoded transaction route", async () => {
  const api = ts.createSourceFile("api.client.ts", source("../../../testing/frontend/api.client.ts"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const method = find(api, node => ts.isPropertyAssignment(node) && node.name.getText(api) === "cancelAutomationBuild");
  assert.ok(method);
  const calls = [];
  const cancel = new Function("request", transpile(`return (${method.initializer.getText(api)});`))((...args) => { calls.push(args); return Promise.resolve({ cancelled: true }); });
  await cancel("build/with space");
  assert.deepEqual(calls, [["/test-cases/automation/jobs/build%2Fwith%20space/cancel", { method: "POST", body: "{}" }]]);
});

test("Stop build targets only the current queued/running generator and disables during cancellation", () => {
  for (const status of ["queued", "running"]) {
    const fixture = activityFixture({ current: activity({ status }) });
    assert.equal(fixture.button("Stop build").props.disabled, false);
    fixture.button("Stop build").props.onClick();
    assert.deepEqual(fixture.stops, ["build"]);
  }
  const pending = activityFixture({ stoppingActivityId: "build" });
  assert.equal(pending.button("Stopping…").props.disabled, true);
  assert.equal(activityFixture({ stoppingActivityId: "other-build" }).button("Stop build").props.disabled, true);
  assert.equal(activityFixture({ current: activity({ action: "legacy", metadata: { agent_kind: "local-llm" } }) }).button("Stop build"), undefined);
});

test("the real scheduled batch producer metadata exposes Stop before worker execution", () => {
  const producer = ts.createSourceFile("batchProcess.service.js", source("../../../testing/backend/services/batchProcess.service.js"), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const queued = find(producer, node => ts.isObjectLiteralExpression(node) && node.properties.some(property =>
    ts.isPropertyAssignment(property) && property.name.getText(producer) === "action" && property.initializer.getText(producer) === '"batch_case_automation_build"'
  ));
  assert.ok(queued, "The actual AutomationPage batch producer remains covered");
  const action = queued.properties.find(property => property.name?.getText(producer) === "action");
  const metadata = queued.properties.find(property => property.name?.getText(producer) === "metadata");
  const actualProducerFields = new Function("test_case_ids", "selectedCaseCount", "verification_mode", "browser_driver", "verification_driver",
    `return { action: ${action.initializer.getText(producer)}, metadata: ${metadata.initializer.getText(producer)} };`
  )(["case"], 1, "generate_only", "mcp", "native");
  assert.equal(actualProducerFields.metadata.agent_kind, undefined, "Scheduled batch jobs have no worker-added local-llm marker");
  const fixture = activityFixture({ current: activity({ ...actualProducerFields, status: "queued", metadata: {
    ...actualProducerFields.metadata, scheduled_at: "2026-11-07T04:30:00.000Z"
  } }) });
  assert.ok(fixture.button("Stop build"));
  fixture.button("Stop build").props.onClick();
  assert.deepEqual(fixture.stops, ["build"]);
});

test("terminal, historical and unrelated activity never offer Stop build", () => {
  for (const status of ["completed", "failed", "pending", "cancelled"]) assert.equal(activityFixture({ current: activity({ status }) }).button("Stop build"), undefined);
  assert.equal(activityFixture({ selectedId: "older", previous: activity({ id: "older" }) }).button("Stop build"), undefined);
  assert.equal(activityFixture({ current: activity({ action: "another_job" }) }).button("Stop build"), undefined);
  assert.equal(activityFixture({ current: activity({ action: "batch_case_automation_build", metadata: { agent_activity: false, agent_kind: "local-llm" } }) }).button("Stop build"), undefined);
  assert.equal(activityFixture({ withStop: false }).button("Stop build"), undefined);
});

test("build and AI access are required both for the visible control and before its API call", async () => {
  for (const permission of ["automation.build", "automation.ai"]) {
    const fixture = activityFixture({ denied: [permission] });
    assert.equal(fixture.button("Stop build"), undefined);
    assert.match(fixture.html, /permissions are required/);
  }
  for (const access of [{ canUseAutomationBuilder: false }, { canUseAutomationAi: false }]) {
    const fixture = mutationFixture(access);
    await assert.rejects(fixture.options.mutationFn("build"), /automation.build and automation.ai/);
    assert.deepEqual(fixture.calls, []);
  }
});

test("stopped receipts override completed and prior failure labels while preserving source/evidence", () => {
  const retained = {
    cancelled: true, outcome_status: "incomplete", failed: 1, error: "Prior failure", retry_test_case_ids: ["case"],
    step_progress: [{ test_case_id: "case", step_id: "one", instruction_status: "saved", preview_artifact_id: "saved-preview" }],
    verification_by_case: { case: { status: "running", message: "Verifying saved instructions" } },
    workspace_application: { snapshot_artifact_id: "native-evidence" }, build_data_artifacts: { case: "build-data" }
  };
  const before = structuredClone(retained);
  const fixture = activityFixture({ current: activity({ status: "completed", metadata: retained }) });
  assert.match(fixture.html, /data-status="cancelled"/);
  assert.match(fixture.html, /Build stopped\. Saved sections and evidence retained\./);
  assert.match(fixture.html, /Verification stopped/);
  assert.doesNotMatch(fixture.html, /Instructions generated|Partially generated|The build could not finish|Retry 1 unfinished|Verifying saved instructions/);
  assert.equal(fixture.workspaces[0].stopped, true);
  assert.equal(fixture.workspaces[0].working, false);
  assert.equal(fixture.workspaces[0].incomplete, false);
  assert.equal(fixture.workspaces[0].steps[0].preview_artifact_id, "saved-preview");
  assert.equal(fixture.workspaces[0].application.snapshot_artifact_id, "native-evidence");
  assert.deepEqual(retained, before);
});

test("history summaries label cancelled builds Stopped without changing their persisted status", () => {
  const item = activity({ id: "older", status: "completed", cancelled: true });
  const fixture = activityFixture({ history: [item] });
  assert.match(fixture.html, /value="older"[^>]*>[^<]*Stopped<\/option>/);
  assert.equal(item.status, "completed");
});

test("retry offers only cases with a safe restart and leaves committed sections for review", () => {
  const partial = activity({status:"completed",metadata:{outcome_status:"partial",retry_test_case_ids:["case","inspected","safe"],case_outcomes:[
    {test_case_id:"case",status:"incomplete",saved_sections:1,pending_step_ids:["two"],retry_safe:false,
      recovery_action:"review_retained_evidence",code:"AUTOMATION_SECTION_SAVE_FAILED",message:"The next section could not be saved."},
    {test_case_id:"inspected",status:"failed",recovery_action:"inspect_application",outcome_unknown:true},
    {test_case_id:"safe",status:"failed",recovery_action:"retry_build",retry_safe:true}
  ]}});
  const fixture = activityFixture({caseId:null,current:partial});
  assert.match(fixture.html,/1 section saved · 1 pending/);
  assert.match(fixture.html,/Review the saved sections and the failed step/);
  fixture.button("Retry 1 unfinished case").props.onClick();
  assert.deepEqual(fixture.retries,[["safe"]]);
});

test("a manual coverage blocker sends the user to Plan instead of proposing an unchanged retry", () => {
  const failed = activity({status:"failed",metadata:{outcome_status:"incomplete",retry_test_case_ids:["case"],case_outcomes:[
    {test_case_id:"case",status:"failed",failure_stage:"context",code:"AUTOMATION_MANUAL_COVERAGE_INCOMPLETE",message:"The linked manual flow changed."}
  ]}});
  const fixture = activityFixture({current:failed});
  assert.match(fixture.html,/Plan does not cover the linked manual steps/);
  assert.doesNotMatch(fixture.html,/Retry 1 unfinished case/);
  fixture.button("Review Plan").props.onClick();
  assert.deepEqual(fixture.reviews,["case"]);
});

test("a successful scoped stop refreshes activity, history and detail without changing saved drafts", async () => {
  const fixture = mutationFixture();
  const response = await fixture.options.mutationFn("build");
  await fixture.options.onSuccess(response, "build");
  assert.deepEqual(fixture.calls, ["build"]);
  assert.deepEqual(fixture.statuses, ["cancelled"]);
  assert.deepEqual(fixture.invalidated, [["automation-agent-activity"], ["automation-agent-history"], ["automation-agent-record"]]);
  assert.match(fixture.successes[0], /Saved sections and evidence retained/);
});

function activityUpdateFixture(refreshPlan) {
  const {node:handler,ast:handlerAst}=findAutomationBinding("handleAutomationAgentActivity","workspaces/case/useAutomationCaseServices.tsx");
  const { automationSavedPlanReceipt } = load("../../frontend/lib/automationBuildTracking.ts");
  const statuses = [], plans = [];
  const context = {
    projectId: "project", appTypeId: "app", selectedCaseId: "case", agentBuildStatus: "running",
    agentBuildTracking: { transactionId: "build", projectId: "project", caseIds: ["case"] }, latestAgentActivityRef: { current: null },
    authoring:{buildUpdated:()=>{}},reviewBuildActivity:(_tracking,status)=>statuses.push(status),automationSavedPlanReceipt,
    handledAgentActivityRef: { current: new Set() }, refreshingAgentActivityRef: { current: { receipts: new Set(), byCase: new Map() } },
    openGeneratedAutomationPlan: async (...args) => { plans.push(args); await refreshPlan?.(plans.length); }, setAgentPlanRefreshError: () => {}, invalidateAutomationData: () => {},
    currentAutomationSelectionRef: { current: { projectId: "project", selectedCaseId: "case" } }
  };
  const onUpdate = new Function(...Object.keys(context), transpile(`return (${handler.initializer.getText(handlerAst)});`))(...Object.values(context));
  return { onUpdate, statuses, plans };
}

test("a refreshed completed cancellation receipt remains Stopped and loads its retained saved Plan", async () => {
  const { onUpdate, statuses, plans } = activityUpdateFixture();
  const receipt = activity({ status: "completed", metadata: {
    cancelled: true, outcome_status: "cancelled", input_test_case_ids: ["case"], output_test_case_ids: ["case"],
    retry_test_case_ids: ["case"], step_progress: [{ test_case_id: "case", step_id: "saved", instruction_status: "saved", preview_artifact_id: "retained-preview" }]
  } });
  const before = structuredClone(receipt);
  await onUpdate(receipt);
  assert.deepEqual(statuses, ["cancelled"]);
  assert.deepEqual(plans, [["case", "project", ["case"], false]]);
  assert.deepEqual(receipt, before);
});

test("a terminal build refreshes the case after its last running refresh with the same saved sections", async () => {
  let release;
  const runningRefresh = new Promise(resolve => { release = resolve; });
  const { onUpdate, plans } = activityUpdateFixture(count => count === 1 ? runningRefresh : undefined);
  const saved = activity({ metadata: { input_test_case_ids: ["case"], output_test_case_ids: ["case"],
    step_progress: [{ test_case_id: "case", step_id: "saved", instruction_status: "saved", saved_at: "2026-10-17T12:00:00Z" }]
  } });
  const completed = { ...saved, status: "completed" };
  const first = onUpdate(saved);
  await Promise.resolve();
  const last = onUpdate(completed);
  await onUpdate(completed);
  assert.equal(plans.length, 1, "The final fetch waits for the earlier fetch to avoid restoring stale readiness");
  release();
  await Promise.all([first, last]);
  await onUpdate(completed);
  assert.equal(plans.length, 2, "The terminal activity creates exactly one final refresh");
});

test("an already terminal build keeps its outcome and cancellation cannot alter a different active build", async () => {
  const finished = mutationFixture();
  await finished.options.onSuccess({ transaction_id: "build", status: "completed", cancelled: false }, "build");
  assert.deepEqual(finished.statuses, []);
  assert.match(finished.successes[0], /already finished/);
  const switched = mutationFixture({ agentBuildTracking: { transactionId: "new-build", projectId: "project" } });
  await switched.options.onSuccess({ cancelled: true }, "build");
  assert.deepEqual(switched.statuses, []);
});
