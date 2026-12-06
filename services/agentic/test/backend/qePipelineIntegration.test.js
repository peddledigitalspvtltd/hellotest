const test = require('node:test');
const assert = require('node:assert/strict');
const native = require('../../backend/workflows/artifactTasks');
const model = require('../../backend/workflows/qe/model');
const library = require('../../backend/workflows/qe/library');
const registry = require('../../backend/agents/agentRegistry.service');
const apiEvidence = require('../../backend/workflows/storyApiContractEvidence');
const sourceEvidence = require('../../backend/workflows/workflowSourceEvidence');
const { buildQeReport } = require('../../backend/workflows/qe/report');
const requirements = require('@hellotest/manual/backend/services/requirement.service');
const design = require('@hellotest/manual/backend/services/requirementDesign.service');
const permissions = require('@hellotest/platform/backend/services/permission.service');
const flags = require('@hellotest/platform/backend/services/featureFlag.service');
const apps = require('@hellotest/platform/backend/public/applicationAccess');
const attachmentContext = require('@hellotest/ai/services/storyAttachmentContext');

const user = { id: 'fixture-user' };
const story = { id: 'story-1', display_id: 'PLC-103', title: 'Create orders', description: 'A shopper creates an order via POST /v1/orders and receives a confirmation.', revision: 1, iteration_id: 'sprint-7', project_id: 'project',
  acceptance_criteria: ['Creating an order returns a success response', 'An order without a customer is rejected with an error'], gherkin_scenarios: [] };
const workflow = {
  settings: { template_id: 'spec-to-script', template_version: 2, source_evidence_nodes: { objects: 'repository-objects', curator: 'repository-curator', api: 'repository-api' } },
  nodes: ['story-intake', 'contract-comprehension', 'business-rule-discovery', 'existing-test-reuse', 'scenario-design', 'story-assurance', 'test-case-generation'].map(task => ({ id: task, data: { kind: 'artifactTask', artifactTask: task } })),
  edges: []
};
const run = { id: 'run-1', project_id: 'project', app_type_id: 'app', status: 'running', input_payload: { sprint_id: 'sprint-7' }, workflow_snapshot: workflow, node_results: [], workflow_name: 'SpecToScript' };

const replies = {
  'story-intake': { acceptance_criteria: [{ text: 'Creating an order returns a success response', testable: true }, { text: 'An order without a customer is rejected with an error', testable: true }],
    api_hints: { endpoint: 'POST /v1/orders' }, ambiguities: [], invest: Object.fromEntries(['I', 'N', 'V', 'E', 'S', 'T'].map(id => [id, { score: 92, rationale: `${id} is clear.` }])) },
  'business-rule-discovery': { rules: [{ id: 'BR-JIRA-001', source: 'JIRA', statement: 'An order needs a customer', testable: true, evidence: ['AC2'] }],
    obligations: [{ id: 'OBL-FIELD-001', category: 'FIELD', condition: 'customer is missing', expected: 'The order is rejected', http_status: 400, confirmed: true, evidence: ['BR-JIRA-001'] },
      { id: 'OBL-ERR-001', category: 'ERR', condition: 'validation failure', expected: 'An error body', http_status: 400, confirmed: true, evidence: ['AC2'] }],
    ambiguities: [{ id: 'AMB-001', area: 'idempotency', unknown: 'Whether a replayed key returns the first response', required_confirmation: 'Ask the API owner' }], risk_areas: [],
    category_status: ['ENUM', 'REL', 'IDEMP', 'DUP', 'COLL', 'DEL', 'ISO'].map(category => ({ category, status: 'not_applicable', reason: `The story has no ${category} behaviour.` })) },
  'existing-test-reuse': { coverage: [{ covers: 'OBL-FIELD-001', test_case_id: 'tc-1', coverage: 'partial', missing_variant: 'null customer', reason: 'Checks only the empty customer' }],
    feature_decision: { decision: 'EXTEND', test_case_ids: ['tc-1'], reason: 'Same order creation concern' }, payload_suitability: [{ test_case_id: 'tc-1', decision: 'REUSE_WITH_VARIANT', reason: 'Valid base' }], gaps: [] },
  'scenario-design': { scenarios: [
    { id: 'SCN-001', description: 'Create an order without a customer', type: 'Validation', sources: ['OBL-FIELD-001', 'OBL-ERR-001'], expected: 'Rejected', http_status: 400, confidence: 'Confirmed', data_feasibility: 'Confirmed', self_seedability: [], environment: 'environment-independent', setup_summary: 'none', existing_coverage: ['tc-1'], tag_hint: '@AC2' },
    { id: 'SCN-002', description: 'Create, read and delete an order', type: 'Journey', sources: ['AC1'], expected: 'Created and readable', http_status: 200, confidence: 'Confirmed', data_feasibility: 'Missing Setup Flow',
      self_seedability: [{ state: 'A customer exists', api_reachable: true, how: 'POST /v1/customers first' }], environment: 'environment-independent', setup_summary: 'one customer', existing_coverage: [], tag_hint: '@journey',
      journey_steps: [{ operation: 'POST /v1/customers', action: 'Create customer', captures: ['customerId'] }, { operation: 'POST /v1/orders', action: 'Create order', captures: ['orderId'] }, { operation: 'GET /v1/orders/{id}', action: 'Read order', captures: [] }] },
    { id: 'SCN-003', description: 'Replay an idempotency key', type: 'Idempotency', sources: ['AMB-001'], expected: '', http_status: null, confidence: 'Pending Confirmation', data_feasibility: 'Pending Evidence', self_seedability: [], environment: 'environment-independent', setup_summary: '', existing_coverage: [], tag_hint: null }],
  obligation_coverage: [{ obligation: 'OBL-FIELD-001', status: 'covered', reference: 'SCN-001' }, { obligation: 'OBL-ERR-001', status: 'covered', reference: 'SCN-001' }],
  pending_confirmation: [{ ambiguity: 'AMB-001', area: 'idempotency', required_confirmation: 'Does a replay return the first response?', automation_impact: 'limit' }], data_feasibility_gaps: [], skipped_obligations: [] }
};

function setup(t) {
  const modelCalls = [];
  t.mock.method(permissions, 'hasPermission', async () => true);
  t.mock.method(flags, 'areEnabled', async () => true);
  t.mock.method(requirements, 'getRequirement', async () => story);
  t.mock.method(apps, 'getAppType', async () => ({ id: 'app', project_id: 'project', type: 'api' }));
  t.mock.method(registry, 'resolveModel', async () => ({ id: 'model', model: 'fixture' }));
  t.mock.method(library, 'loadLibraryCases', async () => [{ id: 'tc-1', display_id: 'TC-1', title: 'Create order with an empty customer', status: 'draft', relation: 'linked_to_story', automated: false, description: '', steps: [], parameter_names: [] }]);
  t.mock.method(apiEvidence, 'loadStoryApiContracts', async () => ({ sources: [{ attachment_id: 'a1', source_format: 'openapi', status: 'available', operations: [{ method: 'POST', endpoint: '/v1/orders', documented_status_examples_or_checks: [201], auth_type: 'bearer' }] }] }));
  t.mock.method(sourceEvidence, 'loadSourceEvidence', async () => undefined);
  t.mock.method(attachmentContext, 'readStoryAttachments', async () => []);
  t.mock.method(model, 'generateContract', async input => { modelCalls.push(input); return { result: input.validate(replies[input.task]), model_calls: 1, repaired: false, effective_model: 'fixture' }; });
  return modelCalls;
}
const execute = async (task, packet, extra = {}) => native.execute({ run: { ...run, ...extra.run }, node: { id: task, data: { kind: 'artifactTask', artifactTask: task, ...extra.data } }, user, signal: undefined,
  onProgress: async () => {}, onEvent: async () => {}, context: { input: [packet], ...extra.context }, agentPresentation: undefined });
const contextOf = result => result.__workflow_result.context.data[0];
const outputOf = result => result.__workflow_result.output;

test('a Story travels the whole QE chain through the real task executor, then drives case generation and the report', async t => {
  const modelCalls = setup(t);
  let packet = { story_id: story.id };
  const recorded = [];
  for (const task of ['story-intake', 'contract-comprehension', 'business-rule-discovery', 'existing-test-reuse', 'scenario-design']) {
    const result = await execute(task, packet);
    packet = contextOf(result);
    recorded.push({ node_id: task, node_type: 'artifactTask', status: 'completed', output: outputOf(result), execution_context: result.__workflow_result.context });
    assert.equal(packet.story_id, story.id, task);
    assert.equal(outputOf(result).artifact_task, task);
  }
  assert.deepEqual(modelCalls.map(call => call.task), ['story-intake', 'business-rule-discovery', 'existing-test-reuse', 'scenario-design']);
  assert.equal(packet.story_intake.invest.overall, 92);
  assert.equal(packet.api_contract.story_endpoint.matched, 'EP-001');
  assert.equal(packet.business_rules.summary.obligations, 2);
  assert.equal(packet.scenario_design.summary.journeys, 1);
  // Every model request carries the node's editable guidance and its host contract.
  assert.ok(modelCalls.every(call => /Task:\nTo|Task:\n/.test(call.guidance) && /Instructions:/.test(call.guidance) && /Guardrails:/.test(call.guidance)));

  // Case generation reads the scenario plan and the host reports which scenarios the cases cover.
  const planned = [];
  const cases = [
    { client_id: 'c1', title: 'Order without a customer is rejected', description: 'Scenario: SCN-001\nCreate an order without a customer.', priority: 2, test_case_type: 'functional', requirement_ids: [story.id], authoring_mode: 'structured', steps: [{ action: 'POST /v1/orders without a customer', expected_result: 'HTTP 400' }] },
    { client_id: 'c2', title: 'Create, read and delete an order', description: 'Scenario: SCN-002', priority: 1, test_case_type: 'functional', requirement_ids: [story.id], authoring_mode: 'structured', steps: [{ action: 'Create a customer then an order', expected_result: 'Both succeed' }] }];
  t.mock.method(design, 'previewRequirementsTestCases', async input => { planned.push(input); return { cases, integration: { id: 'model' } }; });
  const assessed = { ...packet, story_assurance: { story_id: story.id, story_revision: packet.story_revision, verification: { status: 'passed' }, assurance_review: { summary: 'Testable.' } } };
  const generation = await execute('test-case-generation', assessed, { data: { maxCasesPerStory: 10 } });
  const generated = contextOf(generation);
  assert.equal(generated.scenario_design.summary.scenarios, 3, 'the QE results survive into the generated packet');
  assert.equal(planned.length, 1);
  const plan = planned[0].supporting_evidence.scenario_plan;
  assert.deepEqual(plan.scenarios.map(item => [item.id, item.automation_candidate, item.automation_readiness]), [['SCN-001', 'Yes', 'Ready'], ['SCN-002', 'Yes', 'Limited'], ['SCN-003', 'No', 'Pending Evidence']]);
  assert.match(plan.instruction, /Scenario: SCN-001/);
  const trace = generated.test_case_generation.traceability;
  assert.deepEqual(trace.rows.map(row => [row.scenario, row.status]), [['SCN-001', 'covered'], ['SCN-002', 'covered'], ['SCN-003', 'not_generated']]);
  assert.deepEqual(trace.summary, { scenarios: 3, covered: 2, not_generated: 1, journeys_covered: 1, journeys: 1 });
  recorded.push({ node_id: 'test-case-generation', node_type: 'artifactTask', status: 'completed', output: outputOf(generation), execution_context: generation.__workflow_result.context });

  // The report is a projection of exactly what the nodes recorded.
  const report = buildQeReport({ ...run, node_results: recorded, workflow_snapshot: workflow });
  assert.equal(report.totals.stories, 1);
  assert.deepEqual([report.totals.average_invest, report.totals.obligations, report.totals.scenarios, report.totals.journeys, report.totals.scenarios_covered, report.totals.scenarios_not_generated], [92, 2, 3, 1, 2, 1]);
  assert.match(report.invest.html, /INVEST Dashboard — PLC-103/);
  assert.equal(report.automation_plan.open_actions.length, 1);
  assert.equal(report.automation_plan.open_actions[0].ambiguity, 'AMB-001');
  assert.equal(report.stories[0].case_count, 2);
});

test('an invalid model answer for one agent leaves the chain honest: the failure is recorded, nothing downstream runs on it', async t => {
  setup(t);
  t.mock.method(model, 'generateContract', async input => ({ result: input.validate(input.task === 'story-intake' ? replies['story-intake'] : { rules: [] }), model_calls: 2, repaired: true, effective_model: 'fixture' }));
  let packet = contextOf(await execute('story-intake', { story_id: story.id }));
  packet = contextOf(await execute('contract-comprehension', packet));
  const rules = await execute('business-rule-discovery', packet);
  assert.equal(contextOf(rules).business_rules.failure.code, 'QE_RULES_INVALID');
  assert.equal(outputOf(rules).verification.status, 'needs_input');
  // The failed stage is not fed forward: the next agents record that they were skipped and make no model call.
  const calls = [];
  t.mock.method(model, 'generateContract', async input => { calls.push(input.task); throw new Error('a skipped stage must not call the model'); });
  const reuse = await execute('existing-test-reuse', contextOf(rules));
  assert.equal(contextOf(reuse).existing_test_reuse.failure.code, 'QE_UPSTREAM_INCOMPLETE');
  assert.match(contextOf(reuse).existing_test_reuse.failure.message, /Business Rule Discovery did not complete/);
  const scenarios = await execute('scenario-design', contextOf(reuse));
  assert.equal(contextOf(scenarios).scenario_design.failure.code, 'QE_UPSTREAM_INCOMPLETE');
  assert.equal(outputOf(scenarios).verification.status, 'needs_input');
  assert.deepEqual(calls, []);
});

test('a Story with no acceptance criteria is blocked at intake and nothing downstream is attempted on it', async t => {
  setup(t);
  t.mock.method(requirements, 'getRequirement', async () => ({ ...story, description: '', acceptance_criteria: [] }));
  t.mock.method(model, 'generateContract', async input => ({ result: input.validate({ acceptance_criteria: [], api_hints: {}, ambiguities: [], invest: Object.fromEntries(['I', 'N', 'V', 'E', 'S', 'T'].map(id => [id, { score: 50, rationale: 'Nothing to assess.' }])) }), model_calls: 1, repaired: false }));
  const intake = await execute('story-intake', { story_id: story.id });
  assert.equal(contextOf(intake).story_intake.status, 'blocked');
  assert.equal(contextOf(intake).story_intake.invest.dimensions.find(item => item.id === 'T').score, 0);
  t.mock.method(model, 'generateContract', async () => { throw new Error('a blocked Story must not reach the model again'); });
  const rules = await execute('business-rule-discovery', contextOf(intake));
  assert.match(contextOf(rules).business_rules.failure.message, /Story has no acceptance criteria/);
});
