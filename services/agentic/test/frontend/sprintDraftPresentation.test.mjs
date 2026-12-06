import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../../platform/frontend/package.json', import.meta.url));
const ts = require('typescript'), React = require('react');
function load(path, modules = {}) {
  const exports = {};
  new Function('exports', 'require', ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }
  }).outputText)(exports, name => modules[name] || require(name));
  return exports;
}
const results = load('../../frontend/workflows/sprintDraftResults.ts');
const dataView = { WorkflowDataView: ({ value }) => React.createElement('pre', null, JSON.stringify(value)) };
const failureDetails = load('../../frontend/workflows/WorkflowFailureDetails.tsx', { './WorkflowDataView': dataView });
const automationSections = load('../../frontend/workflows/WorkflowAutomationSections.tsx', {
  './sprintDraftResults': results,
  './WorkflowCodeView': { WorkflowCodeView: ({ code }) => React.createElement('pre', null, code) },
  './WorkflowDataView': dataView,
});
const testData = load('../../frontend/workflows/WorkflowTestDataResult.tsx', {
  './sprintDraftResults': results,
  './WorkflowDataView': dataView,
});
const sprintOutcome = load('../../frontend/workflows/WorkflowSprintOutcome.tsx', {
  './sprintDraftResults': results,
  './WorkflowSprintOutcome.css': {},
});
const sprintStage = load('../../frontend/workflows/WorkflowSprintStageResult.tsx', {
  './WorkflowSprintStageResult.css': {},
  './WorkflowFailureDetails': failureDetails,
});
const automationEvidence = load('../../frontend/workflows/WorkflowAutomationEvidence.tsx', { './sprintDraftResults': results });
const automationResult = load('../../frontend/workflows/WorkflowAutomationResult.tsx', {
  './sprintDraftResults': results,
  '@hellotest/platform/frontend/src/platform/hooks/useCapabilityAccess': { useCapabilityAccess: () => ({ can: () => true }) },
  '../api.client': { agenticApi: {} },
  './WorkflowFailureDetails': failureDetails,
  './WorkflowAutomationSections': automationSections,
  './WorkflowTestDataResult': testData,
  './WorkflowAutomationEvidence': automationEvidence,
});
const { WorkflowAutomationResult, WorkflowSprintAutomationResult } = automationResult;
const { WorkflowSprintDrafts } = load('../../frontend/workflows/WorkflowSprintDrafts.tsx', {
  './sprintDraftResults': results,
  '@hellotest/platform/frontend/src/platform/hooks/useCapabilityAccess': { useCapabilityAccess: () => ({ can: () => true }) },
  '@hellotest/ai/frontend/components/ArtifactAssuranceWorkspace': { ArtifactAssuranceWorkspace: () => null },
  '../api.client': { agenticApi: {} },
  './WorkflowLibraryReviewActions': { WorkflowLibraryReviewActions: () => null },
  './WorkflowFailureDetails': failureDetails,
  './WorkflowDataView': dataView,
  './WorkflowAutomationSections': automationSections,
  './WorkflowTestDataResult': testData,
  './WorkflowSprintOutcome': sprintOutcome,
  './WorkflowSprintStageResult': sprintStage,
  './WorkflowAutomationEvidence': automationEvidence,
});
const { renderToStaticMarkup } = require('react-dom/server');

test('direct workflow results distinguish isolated verification and show the input a case needs', () => {
  const renderResult = output => renderToStaticMarkup(React.createElement(WorkflowAutomationResult, {
    projectId: 'project', runId: 'workflow-run', nodeId: 'build', canAccept: true,
    value: { manual_case: { id: 'case', title: 'Check catalog' }, ...output }
  }));
  const verified = renderResult({ automation: { validation: { status: 'passed' }, verification_status: 'verified',
    verification: { status: 'passed', verification_id: 'check-1', execution_driver: 'playwright_test_cli', completed_operations: 5, assertion_count: 2 } } });
  assert.match(verified, /Verified in an isolated browser check/);
  assert.match(verified, /Verification receipt check-1/);
  assert.match(verified, /Playwright Test CLI/);
  assert.match(verified, /Assertions checked<\/dt><dd>2/);
  assert.match(verified, /Save automation draft/);
  const hooks = renderResult({ automation: { validation: { status: 'passed' }, execution_evidence: { grounding: 'not_established', verification: 'unsupported',
    limitation: 'Run the saved automation case in a Test Run to execute its linked Before/After cases with the main sections.' } } });
  assert.match(hooks, /Verification requires a Test Run/);
  assert.match(hooks, /execute its linked Before\/After cases with the main sections/);
  const saved = renderResult({ saved_automation_case_id: 'saved-automation', automation: { validation: { status: 'passed' } } });
  assert.match(saved, /Saved for review/);
  assert.match(saved, /Verify the Library case in a Test Run/);
  assert.match(saved, /href="\/automation\?case=saved-automation"/);
  assert.doesNotMatch(saved, /Save automation draft/);
  const blocked = renderResult({ test_data: { source: 'dataset', status: 'needs_input', parameter_sources: { email: { source: 'case_ai_template' } },
    missing_parameter_details: [{ parameter: 'email', reason: 'dataset_ai_intent_conflict', step_orders: [1] }] },
  automation_input_required: { message: 'Provide missing test inputs.',
    required_context: ['A test product'], required_parameters: ['@t.itemId'],
    blocked_steps: [{ step_order: 2, reason: 'The request needs an item ID.', required_parameters: ['@t.itemId'] }], review_prior_actions: true } });
  assert.match(blocked, /The request needs an item ID/);
  assert.match(blocked, /Sections that need input"><li><strong>Section 2/);
  assert.match(blocked, /A test product/);
  assert.match(blocked, /@t.itemId/);
  assert.match(blocked, /Authored AI data request/);
  assert.match(blocked, /Choose the authored AI value or the matching Test Data Set column/);
  assert.match(blocked, /Reconcile the application state before rerunning/);
  assert.doesNotMatch(blocked, /Save automation draft/);
});

test('automation results require reconciliation for an unknown browser outcome and link only confirmed Library saves', () => {
  const questionableReceipt = { verification_status: 'verified', verification: { status: 'passed', verification_id: 'unknown-receipt', outcome_unknown: true } };
  const markup = renderToStaticMarkup(React.createElement(WorkflowSprintAutomationResult, {
    projectId: 'project',
    value: [{ story: {title: 'Browse catalog'}, automation: [{ ...questionableReceipt, title: 'Add product to cart', client_id: 'cart' }],
      test_data: { cart: { status: 'ready', source: 'dataset', parameter_sources: { itemId: { source: 'test_data_set' } } } } },
    {title: 'Load product', automation_input_required: [{case_index: 0, message: 'The product needs a fixture.', required_parameters: ['@t.productId'] }]}],
    publication: { mode: 'automatic', status: 'partial', receipts: [
      { id: 'saved-cart', kind: 'automation', saved: true, title: 'Check cart count' },
      { id: 'unconfirmed-save', kind: 'automation', saved: false },
      { id: 'manual-case', kind: 'manual', saved: true },
    ] },
  }));
  assert.match(markup, /Generated, unverified · Browser action outcome needs review/);
  assert.match(markup, /Reconcile the application state before rerunning/);
  assert.match(markup, /aria-label="Prepared inputs"/);
  assert.match(markup, /<code>itemId<\/code>[\s\S]*Selected Test Data Set/);
  assert.match(markup, /Required parameters"><li><code>@t.productId/);
  assert.match(markup, /1 automation draft saved for review/);
  assert.match(markup, /href="\/automation\?case=saved-cart"/);
  assert.doesNotMatch(markup, /unknown-receipt|unconfirmed-save|manual-case/);
});

test('a completed draft with blocked live validation explains the blocker without claiming generation or execution passed', () => {
  const row = { story_id: 'story', story_revision: 'r' }, draft = { client_id: 'case', title: 'Check the fixed product price' };
  const automation = { client_id: draft.client_id, case_index: 0, validation: { status: 'passed' }, verification_status: 'unverified',
    live_validation: { status: 'blocked', reason: 'The application returned HTTP 503 during search.', stopped_at_step_order: 2 },
    steps: [{ action: 'Read the requested product', automation_instructions: {
      instructions: [{ operation_id: 'assert-1', label: 'Price equals 353', args: [] }]
    } }] };
  const run = { id: 'run', project_id: 'project', status: 'completed', node_results: [
    { node_id: 'generate', node_type: 'artifactTask', status: 'completed', output: { data: [{ ...row, cases: [draft] }] } },
    { node_id: 'build', node_type: 'artifactTask', status: 'completed', output: { data: [{ ...row, case_index: 0, client_id: draft.client_id, automation: [automation] }] } }
  ] };
  const drafts = results.collectSprintDrafts(run);
  const packet = drafts[0].packet;
  assert.deepEqual(packet.automation_progress, { completed: 1, failed: 0, needs_input: 0, processed: 1, total: 1 });
  assert.deepEqual(packet.automation[0].live_validation, automation.live_validation);
  const markup = renderToStaticMarkup(React.createElement(WorkflowSprintDrafts, { run, drafts }));
  assert.match(markup, /Draft · Live validation blocked/);
  assert.match(markup, /Draft generated · Live validation blocked.*unverified/);
  assert.match(markup, /application returned HTTP 503/);
  assert.match(markup, /Live validation stopped at section 2/);
  assert.match(markup, /A Test Engine run is required to establish its result/);
  assert.match(markup, /Price equals 353/);
  assert.doesNotMatch(markup, /Automation generation failed|Execution passed|Test passed/);
});

test('Sprint and direct proposals show validated sections and blockers without whole-case export or acceptance', () => {
  const row = {story_id:'story',story_revision:'revision'}, draft = {client_id:'case',title:'Read a product and its inventory'};
  const automation = {client_id:draft.client_id,case_index:0,completion_status:'partial',completed_step_ids:['product'],completed_sections:1,total_sections:2,
    validation:{status:'partial'},verification_status:'unverified',executable:{code:'INCOMPLETE_EXPORT'},
    steps:[{id:'product',step_order:1,step_type:'api',action:'Read the product',expected_result:'HTTP 200',api_request:{method:'GET',url:'/products/one',validations:[{kind:'status',expected:'200'}]}},
      {id:'inventory',step_order:2,step_type:'api',action:'Check inventory',expected_result:'Stock is available',api_request:{method:'GET',url:'/unvalidated'}}],
    blocked_steps:[{step_id:'inventory',reason:'Supply a reviewed inventory route.',required_parameters:['@t.inventory_route']}]};
  const run = {id:'run',project_id:'project',status:'needs_review',node_results:[
    {node_id:'generate',node_type:'artifactTask',status:'completed',output:{data:[{...row,cases:[draft]}]}},
    {node_id:'build',node_type:'artifactTask',status:'completed',output:{data:[{...row,case_index:0,client_id:draft.client_id,automation:[automation]}]}}
  ]};
  const drafts = results.collectSprintDrafts(run);
  assert.deepEqual(drafts[0].packet.automation_progress,{completed:0,partial:1,failed:0,needs_input:0,processed:1,total:1});
  assert.equal(drafts[0].automationTargets[0],undefined);
  const views = [React.createElement(WorkflowSprintDrafts,{run,drafts}),React.createElement(WorkflowAutomationResult,{
    projectId:'project',runId:'run',nodeId:'build',canAccept:true,value:{manual_case:{id:'case',title:draft.title},automation}
  })];
  for (const view of views) {
    const markup = renderToStaticMarkup(view);
    for (const label of ['Partial automation','1 of 2 sections generated','/products/one','Blocked here','reviewed inventory route','@t.inventory_route']) assert.ok(markup.includes(label),label);
    assert.doesNotMatch(markup,/INCOMPLETE_EXPORT|\/unvalidated|Save automation draft|Accept automation into Library|Verified in an isolated browser check/);
  }
});

test('script-only Build views render executable Web or native API artifacts without a prepared-data or agent evidence panel', () => {
  const web = renderToStaticMarkup(React.createElement(WorkflowAutomationResult,{
    projectId:'project',runId:'run',nodeId:'build',canAccept:true,scriptOnly:true,
    value:{manual_case:{id:'web',title:'Open the catalog'},test_data:{status:'ready',source:'manual_case'},automation:{
      validation:{status:'passed'},verification_status:'unverified',executable:{filename:'catalog.spec.ts',code:'VERIFIED_OUTPUT_SOURCE'},
      browser_checks:[{step_id:'open',expected_result_evidence:'native_check_observed'}],execution_evidence:{grounding:'observed',verification:'not_requested'}
    }}
  }));
  assert.match(web,/VERIFIED_OUTPUT_SOURCE/);
  assert.match(web,/Save automation draft/);
  assert.doesNotMatch(web,/Test data|Automation execution evidence|Browser check observed/);
  const api = renderToStaticMarkup(React.createElement(WorkflowSprintAutomationResult,{
    projectId:'project',scriptOnly:true,value:[{title:'Read invoice',test_data:{status:'ready',source:'dataset'},automation:[{
      steps:[{id:'api',step_order:1,step_type:'api',action:'Read invoice',api_request:{method:'GET',url:'/invoices/one',
        validations:[{kind:'status',expected:'200'}],captures:[{path:'$.id',parameter:'r.invoice_id'}]}}]
    }]}]
  }));
  assert.match(api,/Native API request/);
  assert.match(api,/\/invoices\/one/);
  assert.match(api,/@r.invoice_id/);
  assert.doesNotMatch(api,/Test data|Automation execution evidence/);
});

test('script-only Build views show the failed section and its bounded correction details', () => {
  const markup = renderToStaticMarkup(React.createElement(WorkflowSprintAutomationResult,{
    projectId:'project',scriptOnly:true,value:[{title:'Create a project',test_data:{status:'ready',source:'dataset'},automation_failures:[{
      case_index:0,code:'AUTOMATION_UPSTREAM_EXPECTED_OUTCOME_INCOMPLETE',message:'The final check is missing.',
      section_order:3,completed_sections:2,total_sections:4,
      validation_feedback:[{step_id:'verify',message:'Assert the exact project confirmation.'}]
    }]}]
  }));
  assert.match(markup,/Automation section<\/dt><dd>3/);
  assert.match(markup,/Completed automation sections<\/dt><dd>2 of 4/);
  assert.match(markup,/Assert the exact project confirmation/);
  assert.doesNotMatch(markup,/Test data|Automation execution evidence/);
});

test('automation artifacts render mapped web instructions and source, or native API requests without diagnostics', () => {
  const renderArtifact = draft => renderToStaticMarkup(React.createElement(automationSections.WorkflowAutomationSections, { draft }));
  const web = renderArtifact({
    executable: { code: 'playwright testcase' }, browser_evidence: { screenshot: 'SCREENSHOT_MARKER' },
    steps: [{ step_order: 1, step_type: 'web', action: 'Sign in with the test account', automation_instructions: {
      instructions: [{ operation_id: 'action', label: 'Fill username', args: ['@r.username'] }]
    }, evidence: 'STEP_DEBUG_MARKER' }]
  });
  assert.match(web, /HelloTest instructions/);
  assert.match(web, /Fill username/);
  assert.match(web, /@r.username/);
  assert.match(web, /playwright testcase/);
  assert.doesNotMatch(web, /SCREENSHOT_MARKER|STEP_DEBUG_MARKER/);
  const api = renderArtifact({ executable: { framework: 'playwright', filename: 'catalog.spec.ts', code: 'EXECUTABLE_API_SOURCE' }, steps: [{ step_order: 1, runtime: 'api',
    api_request: { method: 'GET', url: 'https://catalog.example/items', validations: [{ kind: 'status', expected: '200' }] } }] });
  assert.match(api, /GET https:\/\/catalog.example\/items/);
  assert.match(api, /validations.*200/);
  assert.match(api, /EXECUTABLE_API_SOURCE/);
  assert.doesNotMatch(api, /HelloTest instructions/);
});

test('the Test Case description reads as a labelled brief, and prepared inputs as one table with plain-language sources', () => {
  const { describeCase } = load('../../frontend/workflows/WorkflowSprintStageResult.tsx', { './WorkflowSprintStageResult.css': {}, './WorkflowFailureDetails': failureDetails });
  assert.deepEqual(describeCase('- Objective: Validate valid dates. - Scope: Primary journey for Story R1. - Actor: Delivery lead (authorization assumed).'),
    [{ label: 'Objective', text: 'Validate valid dates.' }, { label: 'Scope', text: 'Primary journey for Story R1.' }, { label: 'Actor', text: 'Delivery lead (authorization assumed).' }]);
  assert.deepEqual(describeCase('A plain description with no labels.'), [{ label: '', text: 'A plain description with no labels.' }]);
  assert.deepEqual(describeCase(''), []);
  const markup = renderToStaticMarkup(React.createElement(testData.WorkflowTestDataDetails, { data: { status: 'ready', source: 'synthetic',
    parameter_values: { 't.start_date': '2026-12-23', 't.end_date': '2027-01-06' },
    parameter_sources: { 't.start_date': { source: 'llm' }, 't.end_date': { source: 'deterministic_fallback' } }, parameter_step_orders: { 't.start_date': [4], 't.end_date': [4, 6] },
    deterministic_fallbacks: [{ parameter: 't.end_date', reason: 'AI generation did not provide an accepted sample. Used a deterministic synthetic value.' }] } }));
  assert.match(markup, /<table class="studio-sprint-inputs" aria-label="Prepared inputs">/);
  assert.match(markup, /<code>t\.start_date<\/code><small>Step 4<\/small>[\s\S]*<code>2026-12-23<\/code>[\s\S]*Generated sample/);
  assert.match(markup, /Fallback sample<small>The generated value did not pass the field checks, so a realistic fallback was used\.<\/small>/);
  assert.doesNotMatch(markup, /Deterministic sample|AI generation did not provide|Prepared parameter values/);
});

test('model usage reads as one summary line with a per-step table that totals the whole workflow', () => {
  const api = { agenticApi: { agenticWorkflows: {} } };
  const { WorkflowUsageTable, compactTokens } = load('../../frontend/workflows/WorkflowRunUsage.tsx', { '@tanstack/react-query': { useQuery: () => ({}) }, '../api.client': api, './WorkflowRunUsage.css': {} });
  assert.deepEqual([999, 1500, 12_400, 2_300_000].map(compactTokens), ['999', '1.5k', '12k', '2.3M']);
  const row = (calls, prompt, completion, cached, ms, failures = 0) => ({ calls, failures, prompt_tokens: prompt, completion_tokens: completion, cached_tokens: cached, total_tokens: prompt + completion, duration_ms: ms });
  const markup = renderToStaticMarkup(React.createElement(WorkflowUsageTable, { names: { 'story-assurance': 'AI Story Assurance', 'automation-engineer': 'Automation Build Agent' },
    usage: { retention_days: 14, total: row(8, 48_346, 14_000, 12_000, 120_000, 1), nodes: [{ node_id: 'story-assurance', ...row(1, 2962, 2424, 0, 21_063) }, { node_id: 'automation-engineer', ...row(2, 14_081, 1103, 12_000, 14_448, 1) }] } }));
  assert.match(markup, /<strong>Model usage<\/strong> · 8 calls · 62k tokens · 25% of input cached · 1 failed/);
  assert.match(markup, /AI Story Assurance[\s\S]*Automation Build Agent<small>1 failed<\/small>/);
  assert.match(markup, /Whole workflow<\/th><td>8<\/td>/);
  assert.equal(renderToStaticMarkup(React.createElement(WorkflowUsageTable, { names: {}, usage: { retention_days: 14, nodes: [], total: row(0, 0, 0, 0, 0) } })), '', 'nothing to show without model calls');
});

test('a node shows its status, elapsed time, attempts, model tokens and output size in one line', () => {
  const usageModule = load('../../frontend/workflows/WorkflowRunUsage.tsx', { '@tanstack/react-query': { useQuery: () => ({}) }, '../api.client': { agenticApi: {} }, './WorkflowRunUsage.css': {} });
  const { WorkflowNodeStatusStrip } = load('../../frontend/workflows/WorkflowNodeStatusStrip.tsx', { './WorkflowRunUsage': usageModule, './WorkflowNodeStatusStrip.css': {} });
  const markup = renderToStaticMarkup(React.createElement(WorkflowNodeStatusStrip, { result: { status: 'needs_review', duration_ms: 17_887, attempts: 2, output_size_bytes: 52_000 },
    usage: { calls: 2, failures: 0, prompt_tokens: 14_081, completion_tokens: 1103, cached_tokens: 0, total_tokens: 15_184, duration_ms: 14_448 } }));
  assert.match(markup, /data-status="needs_review"/);
  assert.match(markup, /Needs review/);
  assert.match(markup, /<strong>18s<\/strong>elapsed/);
  assert.match(markup, /<strong>2<\/strong>attempts/);
  assert.match(markup, /<strong>15k<\/strong>tokens · 2 calls/);
  assert.match(markup, /title="14,081 input · 1,103 output"/);
  assert.match(markup, /<strong>51 KB<\/strong>output/);
  assert.equal(renderToStaticMarkup(React.createElement(WorkflowNodeStatusStrip, { result: undefined })), '');
  assert.doesNotMatch(renderToStaticMarkup(React.createElement(WorkflowNodeStatusStrip, { result: { status: 'completed', duration_ms: 900 } })), /tokens|attempts/, 'nothing is shown for facts that do not exist');
});
