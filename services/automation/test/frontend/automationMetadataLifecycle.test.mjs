import { automationOwnerSource, automationWorkspaceSource, findAutomationBinding,findAutomationEffect,automationMutationProperty } from "./helpers/automationWorkspaceSources.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { mapCaseHooksToExecutionHooks, mapExecutionHooksToRunHooks } from "../../../testing/frontend/lib/runHooks.ts";
import { caseParameterSaveOptions } from "../../../platform/frontend/src/shared/lib/parameterPrivacy.ts";
import { resolveAutomationCaseType } from "../../frontend/lib/automationRuntime.ts";
import { applyAutomationStepOptions, parseAutomationStepOptions } from "../../frontend/lib/automationStepOptions.ts";

const transpile = (source) => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
const helpers = {};
new Function("exports", transpile(readFileSync(new URL("../../frontend/lib/automationMetadataDraft.ts", import.meta.url), "utf8")))(helpers);
const page = automationWorkspaceSource();
const {node:metadataEffect,ast:metadataEffectAst}=findAutomationEffect(['activeCase','projectId','selectedCaseId'],'workspaces/case/useAutomationCaseDetailController.tsx');
const effectScript = transpile(`const effect = ${metadataEffect.getText(metadataEffectAst)};`);

function metadataFixture() {
  const state = {};
  const lastAutomationCaseDraftSeedRef = { current: null };
  const setters = Object.fromEntries(["CaseDraft", "TestCaseParameterValues", "SuiteLinkDraftIds", "CaseRequirementIds", "CaseModuleIds", "CaseDataSetId", "AutomationManualLinkDraftIds", "SelectedExecutionDataSetId", "SelectedExecutionConfigurationId", "SelectedExecutionEnvironmentId", "OverrideSharedSteps", "ExecutionHookDraft"].map((key) => [`set${key}`, (value) => { state[key] = typeof value === "function" ? value(state[key]) : value; }]));
  const refresh = (activeCase) => {
    const context = { resolveAutomationCaseType, automatedSteps: [], selectedRuntimeType: "web", mapExecutionHooksToRunHooks, activeCase, selectedCaseId: activeCase?.id || "", projectId: "project", lastAutomationCaseDraftSeedRef, ...setters, ...helpers, normalizeAutomationParameterValues: (value) => value || {}, formatParameterText: (value) => JSON.stringify(value || {}) };
    new Function(...Object.keys(context), `${effectScript}\neffect();`)(...Object.values(context));
  };
  return { state, refresh };
}

test("saved environment defaults seed the existing context selector while preserving an explicit in-progress override", () => {
  const { state, refresh } = metadataFixture();
  const original = { id: "case", title: "Login", test_data_options: { test_environment_id: "qa" } };
  refresh(original); assert.equal(state.SelectedExecutionEnvironmentId, "qa");
  state.SelectedExecutionEnvironmentId = "staging";
  refresh({ ...original, revision: 2 }); assert.equal(state.SelectedExecutionEnvironmentId, "staging");
  refresh({ id: "another", title: "Checkout", test_data_options: { test_environment_id: "preview" } });
  assert.equal(state.SelectedExecutionEnvironmentId, "preview");
  refresh(null); assert.equal(state.SelectedExecutionEnvironmentId, "");
});

test("step-save and AI refetch preserve unsaved metadata while updating pristine fields", () => {
  const { state, refresh } = metadataFixture();
  const original = { id: "case", title: "Original", description: "Old description", revision: 1, priority: 3, status: "active", parameter_values: { "t.user": "saved", "t.locale": "en" }, suite_ids: ["suite"], requirement_ids: ["story"], module_ids: ["module"], test_data_set_ids: ["data"], manual_test_case_ids: ["manual"] };
  refresh(original);
  state.CaseDraft = { ...state.CaseDraft, title: "Unsaved title" };
  state.TestCaseParameterValues = { ...state.TestCaseParameterValues, "t.user": "unsaved" };
  state.CaseRequirementIds = ["new-story"];
  state.CaseModuleIds = ["failed-module-link"];
  state.SuiteLinkDraftIds = ["new-suite"];
  state.CaseDataSetId = "new-data";
  state.AutomationManualLinkDraftIds = ["new-manual"];
  state.SelectedExecutionDataSetId = "run-data";
  state.ExecutionHookDraft = [{id:'pending-hook',hookType:'BEFORE_TEST',itemType:'test',itemId:'setup',name:'Pending setup'}];
  refresh({ ...original, revision: 2, description: "Updated remotely", parameter_values: { "t.user": "saved", "t.locale": "fr" } });
  assert.equal(state.CaseDraft.title, "Unsaved title");
  assert.equal(state.CaseDraft.description, "Updated remotely");
  assert.deepEqual(state.TestCaseParameterValues, { "t.user": "unsaved", "t.locale": "fr" });
  assert.deepEqual(state.CaseRequirementIds, ["new-story"]);
  assert.deepEqual(state.CaseModuleIds, ["failed-module-link"]);
  assert.deepEqual(state.SuiteLinkDraftIds, ["new-suite"]);
  assert.deepEqual(state.AutomationManualLinkDraftIds, ["new-manual"]);
  assert.equal(state.CaseDataSetId, "new-data");
  assert.equal(state.SelectedExecutionDataSetId, "run-data");
  assert.equal(state.ExecutionHookDraft[0].itemId,'setup','A step save must not discard an unsaved setup selection.');
  refresh({ id: "other-case", title: "Another case", revision: 1 });
  assert.equal(state.CaseDraft.title, "Another case");
  assert.deepEqual(state.CaseModuleIds, []);
  assert.deepEqual(state.ExecutionHookDraft, [],'A different case cannot inherit the previously selected case setup.');
});

test("metadata refresh keeps explicit parameter deletions and accepts newly saved defaults", () => {
  assert.deepEqual(helpers.mergeAutomationMetadataFields({ a: "edited" }, { a: "old", removed: "value" }, { a: "remote", removed: "value", new: "default" }), { a: "edited", new: "default" });
});

test("module or suite failure after metadata save returns success and refreshes the case revision for retry", async () => {
  const invalidated = [];
  const warnings = [];
  const context = {
    mapCaseHooksToExecutionHooks, executionHookDraft:[], caseParameterSaveOptions, visiblePrivateNames: new Set(),
    caseParameterOverrideDraftRef: {current: {scope: "project:case", names: new Set()}}, caseParameterPrivacyScope: "project:case",
    privateCaseParameterDraft: {scope:"project:case",names:[]},
    canViewTestData: true, overrideSharedSteps: true, session: {user:{id:"author"}}, hasPermission:()=>true,
    canUseAutomationBuilder: true, canUpdateAutomationCase: true, isAutomationCaseDetailReady: true,
    activeCase: { id: "case", revision: 4, module_ids: [] },
    detailIncompatibleRuntimes: [], caseDraft: { automationCaseType: "web", title: "Saved title", description: "", status: "active", priority: "3", parameterText: "" },
    testCaseParameterValues: {}, suiteLinkDraftIds: ["suite"], caseRequirementIds: [], caseModuleIds: ["module"], caseDataSetId: "", automationManualLinkDraftIds: [],
    selectedParameterSuite: { id: "suite" }, suiteParameterValues: { "s.tenant": "unsaved" }, automationModules: [],
    normalizeAutomationParameterValues: (values) => values, parseParameterText: () => ({}),
    api: { testCases: { update: async () => ({ id: "case", revision: 5 }) }, testCaseModules: { assignCases: async () => { throw new Error("offline"); } }, testSuites: { update: async () => { throw new Error("offline"); } } },
    projectId: "project", automationCaseDetailQueryKey: (...args) => ["test-case-detail", ...args],
    queryClient: { invalidateQueries: async ({ queryKey }) => { invalidated.push(queryKey); } },
    showError: (error) => warnings.push(error.message), showSuccess: () => {}
  };
  const script = transpile(`const mutation = ${automationMutationProperty('updateAutomationCase','mutationFn','workspaces/case/useAutomationCaseDataActions.tsx')}; const onSuccess = ${automationMutationProperty('updateAutomationCase','onSuccess','workspaces/case/useAutomationCaseDataActions.tsx')};`);
  const { mutation, onSuccess } = new Function(...Object.keys(context), `${script}\nreturn { mutation, onSuccess };`)(...Object.values(context));
  const result = await mutation();
  assert.equal(result.response.revision, 5);
  assert.equal(result.followUpFailures.length, 2);
  await onSuccess(result);
  assert.ok(invalidated.some((key) => key[0] === "test-case-detail" && key[2] === "case"));
  assert.ok(invalidated.some((key) => key[0] === "test-case-modules"));
  assert.match(warnings[0], /Case details were saved/);
});


test("revoked case-update access stops an automation metadata write before any API call", async () => {
  const script = transpile(`const mutation = ${automationMutationProperty('updateAutomationCase','mutationFn','workspaces/case/useAutomationCaseDataActions.tsx')};`);
  const mutation = new Function("canUpdateAutomationCase", `${script}\nreturn mutation;`)(false);
  await assert.rejects(mutation(), /Test Case update permissions are required/);
});

test('saved section options only come from a leading metadata comment',()=>{
 assert.equal(parseAutomationStepOptions({automation_code:'await web.fill("Hint", "// @hellotest-options skip");'}).skip,false);
 assert.deepEqual(parseAutomationStepOptions({automation_code:'// @hellotest-options skip optional screenshotOnFailure timeoutMs=45000\r\nawait web.click("Submit");'}),{skip:true,optional:true,screenshotOnFailure:true,timeoutMs:45000});
});

test('shared section options replace only metadata while preserving full program structure',()=>{
 const program='import { test } from "@playwright/test";\n\ntest.beforeEach(async () => { await setup(); });\ntest("flow", async ({ page }) => {\n  await page.goto("/");\n});';
 const updated=applyAutomationStepOptions(`// @hellotest-options optional\n${program}`,{skip:true,optional:false,screenshotOnFailure:true,timeoutMs:60000});
 assert.equal(updated,`// @hellotest-options screenshotOnFailure skip timeoutMs=60000\n${program}`);
 assert.equal(applyAutomationStepOptions(updated,{skip:false,optional:false,screenshotOnFailure:false,timeoutMs:null}),program);
});

test("metadata-only save without Test Data access preserves every saved parameter value and option", async () => {
  const script = transpile(`const mutation = ${automationMutationProperty('updateAutomationCase','mutationFn','workspaces/case/useAutomationCaseDataActions.tsx')};`);
  let saved;
  const context = {
    canUpdateAutomationCase:true, isAutomationCaseDetailReady:true, canViewTestData:false,
    activeCase:{id:"case",revision:1,module_ids:[],parameter_values:{password:"protected",user:"saved"}},
    caseDraft:{automationCaseType:"web",title:"Changed metadata",description:"",status:"active",priority:"3"},
    detailIncompatibleRuntimes:[], selectedParameterSuite:null,
    suiteLinkDraftIds:[], caseRequirementIds:[], caseModuleIds:[], automationManualLinkDraftIds:[], executionHookDraft:[],
    mapCaseHooksToExecutionHooks,
    api:{testCases:{update:async (id,input)=>{saved=input;return {revision:2};}}}
  };
  await new Function(...Object.keys(context), `${script}\nreturn mutation;`)(...Object.values(context))();
  assert.equal(saved.title,"Changed metadata");
  assert.equal(saved.automation_case_type,"web");
  for (const key of ["parameter_values","test_data_options","test_data_set_ids"]) assert.equal(Object.hasOwn(saved,key),false,key+" must be omitted without access");
});

function recorderFixture(flush, dataSettingsChanged = false) {
  const script = transpile(`const mutation = ${automationMutationProperty('startRecorder','mutationFn','workspaces/case/useAutomationCaseRecorderActions.tsx')};`);
  const calls = [];
  const context = {
    input: { dataSettingsChanged },
    canUseRecorder:true, activeCase:{id:"case"}, recorderSession:null, canRecordCurrentPlan:true,
    startUrl:"https://fixture.example.test", automationStartUrlRequired:true,
    reviewedAutomationStartUrl: value=>value,
    flushAutomationBuildParameters: async ids=>{calls.push(["flush",ids]);await flush();},
    rememberAutomationBuildDrafts:()=>calls.push(["remember"]),
    mergedParameterValues:{},visiblePrivateNames:new Set(),
    testCaseParameterValues:{},suiteParameterValues:{},privateCaseParameterDraft:{scope:"",names:[]},caseParameterPrivacyScope:"project:case",caseParameterOverrideDraftRef:{current:{scope:"",names:new Set()}},
    authoring:{syncAuthoringState:async()=>{},beginRecording:()=>"operation",recordingDraftChanged:()=>{},recordingStartRejected:()=>{}},
    recorderOriginRef:{current:null}, projectId:"project", appTypeId:"app", recordingTargetStepId:"step",
    selectedParameterSuiteId:"selected-suite", selectedExecutionEnvironmentId:"env", selectedExecutionConfigurationId:"config", selectedExecutionDataSetId:"data",
    api:{testCases:{startRecorderSession: async (id,input)=>{calls.push(["start",id,input]);return {id:"recorder"};}}}
  };
  return {calls,mutation:new Function(...Object.keys(context), `${script}\nreturn mutation;`)(...Object.values(context))};
}

test("recorder waits for edited case and suite parameters before snapshotting its selected data context", async () => {
  let resolveFlush;
  const fixture=recorderFixture(()=>new Promise(resolve=>{resolveFlush=resolve;}));
  const pending=fixture.mutation({recorder_mode:"local",recorder_target:"web"});
  assert.deepEqual(fixture.calls,[["flush",["case"]]],"recording cannot start with old parameter defaults");
  resolveFlush();await pending;
  assert.deepEqual(fixture.calls.map(call=>call[0]),["flush","remember","start"]);
  const input=fixture.calls.at(-1)[2];
  assert.equal(input.test_suite_id,"selected-suite");assert.equal(input.test_environment_id,"env");assert.equal(input.test_data_set_id,"data");
});

test("recorder never launches or replaces its origin if saving edited parameters fails", async () => {
  const fixture=recorderFixture(async()=>{throw new Error("Parameter revision conflict");});
  await assert.rejects(fixture.mutation({recorder_mode:"local",recorder_target:"web"}),/Parameter revision conflict/);
  assert.deepEqual(fixture.calls,[["flush",["case"]]]);
});

test("recorder waits for saved Case data settings before starting", async () => {
  const fixture = recorderFixture(async () => {}, true);
  await assert.rejects(fixture.mutation({ recorder_mode: "local", recorder_target: "web" }), /Save the Case data settings/);
  assert.deepEqual(fixture.calls, []);
});
