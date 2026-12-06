const test = require('node:test');
const assert = require('node:assert/strict');
const qe = require('../../backend/workflows/qe/tasks');
const model = require('../../backend/workflows/qe/model');
const library = require('../../backend/workflows/qe/library');
const registry = require('../../backend/agents/agentRegistry.service');
const apiEvidence = require('../../backend/workflows/storyApiContractEvidence');
const sourceEvidence = require('../../backend/workflows/workflowSourceEvidence');
const llm = require('@hellotest/platform/backend/src/utils/llmHttpClient');

const story = { id: 'story-1', display_id: 'PLC-103', title: 'Create orders', description: 'A shopper creates an order via the API and receives a confirmation.', sprint: 'Sprint 7', priority: 2,
  acceptance_criteria: ['Creating an order returns a success response', 'An order without a customer is rejected'], gherkin_scenarios: [] };
const snapshot = value => ({ title: value.title, description: value.description, acceptance_criteria: value.acceptance_criteria, specification_content: null, gherkin_scenarios: [], priority: value.priority });
const run = { project_id: 'project', app_type_id: 'app', input_payload: { sprint_id: 'sprint-7' }, workflow_snapshot: { settings: { template_id: 'spec-to-script' } }, iteration_index: 0, loop_owner: 'each-test-case' };
const node = task => ({ id: task, data: { kind: 'artifactTask', artifactTask: task, task: 'Do the task', instructions: 'Follow the contract', guardrails: 'Stay in scope' } });
const progress = [];
const helpers = (extra = {}) => ({
  fail: (message, statusCode = 422) => Object.assign(new Error(message), { statusCode, publicMessage: message }), assertActive: () => {}, loadStory: async () => story, revision: () => 'rev-1',
  access: async (_user, _project, codes) => { helpers.accessed.push(codes); }, taskGuidance: current => `Task: ${current.data.task}`, supportingStoryContext: async () => ({ story_attachments: [{ name: 'spec.md', excerpt: 'Orders need a customer.' }], context_provenance: 'Use relevant files only.' }),
  modelTrace: { run: async (_scope, work) => work() }, storyAiSnapshot: snapshot, withDatabaseConnectionRetry: work => work(), fingerprint: value => JSON.stringify(value).length.toString(), MAX_STORIES: 100,
  taskResult: qe.taskResult, resultOf: qe.resultOf, ...extra });
helpers.accessed = [];

const intakeReply = () => ({ acceptance_criteria: [{ text: 'Creating an order returns a success response', testable: true }, { text: 'An order without a customer is rejected', testable: true }], api_hints: { endpoint: 'POST /v1/orders' }, ambiguities: [],
  invest: Object.fromEntries(['I', 'N', 'V', 'E', 'S', 'T'].map(id => [id, { score: 90, rationale: `${id} is clear.` }])) });
const rulesReply = () => ({ rules: [{ id: 'BR-JIRA-001', source: 'JIRA', statement: 'An order needs a customer', testable: true, evidence: ['AC2'] }],
  obligations: [{ id: 'OBL-FIELD-001', category: 'FIELD', condition: 'customer missing', expected: 'Rejected', http_status: 400, confirmed: true, evidence: ['BR-JIRA-001'] },
    { id: 'OBL-ERR-001', category: 'ERR', condition: 'validation failure', expected: 'Error body', http_status: 400, confirmed: true, evidence: ['AC2'] }],
  ambiguities: [], risk_areas: [], category_status: ['ENUM', 'REL', 'IDEMP', 'DUP', 'COLL', 'DEL', 'ISO'].map(category => ({ category, status: 'not_applicable', reason: `The story has no ${category} behaviour.` })) });
const reuseReply = () => ({ coverage: [{ covers: 'OBL-FIELD-001', test_case_id: 'tc-1', coverage: 'partial', missing_variant: 'null customer', reason: 'Checks the empty customer only' }],
  feature_decision: { decision: 'EXTEND', test_case_ids: ['tc-1'], reason: 'Same concern' }, payload_suitability: [{ test_case_id: 'tc-1', decision: 'REUSE_WITH_VARIANT', reason: 'Valid base' }], gaps: [] });
const scenarioReply = () => ({ scenarios: [
  { id: 'SCN-001', description: 'Create an order without a customer', type: 'Validation', sources: ['OBL-FIELD-001', 'OBL-ERR-001'], expected: 'Rejected', http_status: 400, confidence: 'Confirmed', data_feasibility: 'Confirmed', self_seedability: [], environment: 'environment-independent', setup_summary: 'none', existing_coverage: ['tc-1'], tag_hint: '@AC2' },
  { id: 'SCN-002', description: 'Create and read an order', type: 'Journey', sources: ['AC1'], expected: 'Created and readable', http_status: 200, confidence: 'Confirmed', data_feasibility: 'Missing Setup Flow',
    self_seedability: [{ state: 'A customer exists', api_reachable: true, how: 'POST /v1/customers' }], environment: 'environment-independent', setup_summary: 'one customer', existing_coverage: [], tag_hint: '@journey',
    journey_steps: [{ operation: 'POST /v1/customers', action: 'Create customer', captures: ['customerId'] }, { operation: 'POST /v1/orders', action: 'Create order', captures: ['orderId'] }, { operation: 'GET /v1/orders/{id}', action: 'Read order', captures: [] }] }],
  obligation_coverage: [{ obligation: 'OBL-FIELD-001', status: 'covered', reference: 'SCN-001' }, { obligation: 'OBL-ERR-001', status: 'covered', reference: 'SCN-001' }], pending_confirmation: [], data_feasibility_gaps: [], skipped_obligations: [] });

function stub(t, replies = {}, failure) {
  const calls = [];
  t.mock.method(registry, 'resolveModel', async (...args) => ({ id: 'model', model: 'fixture', args }));
  t.mock.method(library, 'loadLibraryCases', async () => [{ id: 'tc-1', display_id: 'TC-1', title: 'Create order with empty customer', status: 'draft', relation: 'linked_to_story', automated: false, description: '', steps: [], parameter_names: [] }]);
  t.mock.method(apiEvidence, 'loadStoryApiContracts', async () => ({ sources: [{ attachment_id: 'a1', source_format: 'openapi', status: 'available', operations: [{ method: 'POST', endpoint: '/v1/orders', documented_status_examples_or_checks: [201], auth_type: 'bearer' }] }] }));
  t.mock.method(sourceEvidence, 'loadSourceEvidence', async () => ({ api: { attachment: { id: 'repo-run' }, candidates: [{ method: 'GET', path: '/v1/orders/{id}', expected_status: 200, evidence: { path: 'OrderController.java', line: 20 } }] } }));
  t.mock.method(model, 'generateContract', async input => {
    calls.push({ task: input.task, guidance: input.guidance, contract: input.contract, evidence: input.evidence });
    if (failure) throw failure;
    const reply = replies[input.task]?.() ?? { 'story-intake': intakeReply, 'business-rule-discovery': rulesReply, 'existing-test-reuse': reuseReply, 'scenario-design': scenarioReply }[input.task]();
    return { result: input.validate(reply), model_calls: 1, repaired: false, effective_model: 'fixture' };
  });
  return calls;
}
const runStory = async (task, packets, extra) => qe.executeStoryTask({ task, run, node: node(task), user: { id: 'user' }, signal: undefined, onProgress: async event => progress.push(event), context: { input: packets }, helpers: helpers(extra) });
const unwrap = result => result.__workflow_result;

test('the story agents run in order, each extending the revision-pinned packet and invalidating what it replaces', async t => {
  const calls = stub(t);
  let packet = { story_id: 'story-1' };
  for (const task of ['story-intake', 'contract-comprehension', 'business-rule-discovery', 'existing-test-reuse', 'scenario-design']) {
    const { output, context } = unwrap(await runStory(task, [packet]));
    packet = context.data[0];
    assert.equal(packet.story_revision, 'rev-1');
    assert.equal(output.artifact_task, task);
    assert.equal(output.verification.status === 'passed' || output.verification.status === 'needs_input', true);
    assert.equal(output.data[0].story_id, 'story-1');
  }
  assert.deepEqual(calls.map(call => call.task), ['story-intake', 'business-rule-discovery', 'existing-test-reuse', 'scenario-design'], 'the contract agent never calls a model');
  assert.equal(packet.story_intake.invest.overall, 90);
  assert.match(packet.story_intake.report.invest_html, /INVEST Dashboard — PLC-103/);
  assert.equal(packet.api_contract.endpoints.length, 2);
  assert.equal(packet.api_contract.story_endpoint.matched, 'EP-002');
  assert.equal(packet.business_rules.summary.obligations, 2);
  assert.equal(packet.business_rules.ambiguities.some(item => item.origin === 'contract'), true, 'contract ambiguities travel with the rules');
  assert.equal(packet.existing_test_reuse.feature_decision.decision, 'EXTEND');
  assert.equal(packet.scenario_design.summary.journeys, 1);
  assert.match(calls[0].guidance, /Task: Do the task/);
  assert.match(calls[0].contract, /Score each INVEST dimension/);
  assert.equal(calls[0].evidence.attached_files[0].name, 'spec.md');
  // Each agent is handed what the previous one produced, not the raw Story alone.
  assert.deepEqual(calls[1].evidence.acceptance_criteria.map(item => item.id), ['AC1', 'AC2']);
  assert.deepEqual(calls[1].evidence.api_contract.endpoints.map(item => item.id), ['EP-001', 'EP-002']);
  assert.equal(calls[1].evidence.library_cases[0].id, 'tc-1');
  assert.deepEqual(calls[3].evidence.obligations.map(item => item.id), ['OBL-FIELD-001', 'OBL-ERR-001']);
  // Re-running an earlier agent removes everything derived from it.
  const rerun = unwrap(await runStory('business-rule-discovery', [packet])).context.data[0];
  assert.equal(rerun.existing_test_reuse, undefined);
  assert.equal(rerun.scenario_design, undefined);
  assert.ok(rerun.story_intake && rerun.api_contract);
});

test('permissions are checked per agent and a stale or disconnected packet is refused before any model call', async t => {
  const calls = stub(t);
  helpers.accessed.length = 0;
  await runStory('existing-test-reuse', [{ story_id: 'story-1', story_revision: 'rev-1', story_intake: { story_revision: 'rev-1', acceptance_criteria: [] }, business_rules: { story_revision: 'rev-1', obligations: [], ambiguities: [] } }]);
  assert.deepEqual(helpers.accessed.at(-1), ['requirement.view', 'requirement.ai', 'testcase.view']);
  await assert.rejects(runStory('business-rule-discovery', [{ story_id: 'story-1', story_revision: 'old' }]), /revision-pinned output of the preceding QE agent/);
  await assert.rejects(runStory('business-rule-discovery', [{ story_id: 'story-1', story_revision: 'rev-1' }]), /Connect Story Intake/);
  await assert.rejects(runStory('scenario-design', [{ story_id: 'story-1', story_revision: 'rev-1', story_intake: { story_revision: 'rev-1' } }]), /Connect Business Rule Discovery/);
  await assert.rejects(runStory('story-intake', [{ story_id: 'story-1' }, { story_id: 'story-1' }]), /duplicate Story/);
  await assert.rejects(runStory('story-intake', 'not an array'), /Connect For each Story output/);
  const before = calls.length;
  await assert.rejects(runStory('story-intake', [null]), /recorded Story packet/);
  assert.equal(calls.length, before);
});

test('a contract violation after the repair is recorded on that Story, the Sprint continues, and the node asks for review', async t => {
  stub(t, { 'story-intake': () => ({ ...intakeReply(), invest: {} }) });
  const result = unwrap(await runStory('story-intake', [{ story_id: 'story-1' }]));
  const record = result.context.data[0].story_intake;
  assert.equal(record.failure.code, 'QE_INTAKE_INVALID');
  assert.match(record.failure.message, /needs a score/);
  assert.equal(record.verification.status, 'needs_input');
  assert.equal(result.output.verification.status, 'needs_input');
  assert.equal(result.output.outcome, 'partial');
  assert.equal(result.output.data[0].story_intake.failure.code, 'QE_INTAKE_INVALID');
  // An unrelated failure (provider error, cancellation) is not swallowed.
  t.mock.restoreAll();
  stub(t, {}, Object.assign(new Error('provider down'), { code: 'LLM_UNAVAILABLE', statusCode: 503 }));
  await assert.rejects(runStory('story-intake', [{ story_id: 'story-1' }]), /provider down/);
});

test('security governance gates each case: a clean case passes, a leaking case fails and is withheld, warnings need sign-off', async t => {
  const run1 = async (draft, data = {}) => unwrap(await qe.executeCaseTask({ task: 'security-governance', run, node: node('security-governance'), user: { id: 'user' }, onProgress: async () => {},
    context: { item: draft, input: [{ story_id: 'story-1', story_revision: 'rev-1', cases: [draft], ...data }] }, helpers: helpers() }));
  const clean = { client_id: 'c1', title: 'Pay', description: 'd', steps: [{ action: 'Use @t.email', expected_result: 'ok' }], parameter_values: { 't.email': 'qa-1@example.invalid' } };
  const passed = await run1(clean);
  assert.equal(passed.output.data[0].security_scan.gate_status, 'PASSED');
  assert.equal(passed.output.requires_human_review, false);
  assert.equal(passed.context.data[0].security_by_case.c1.publication, 'allowed');
  const leaking = { ...clean, client_id: 'c2', parameter_values: { 't.password': 'Sup3rS3cret!' } };
  const failed = await run1(leaking, { automation_by_case: { c2: { steps: [{ api_request: { headers: [{ key: 'Authorization', value: 'Bearer abcdefghijklmnopqrstuvwxyz123456' }] } }] } } });
  assert.equal(failed.output.data[0].security_scan.gate_status, 'FAILED');
  assert.equal(failed.output.outcome, 'security_gate_failed');
  assert.equal(failed.output.verification.status, 'needs_input');
  assert.match(failed.output.verification.limitations[0], /withheld from the Library/);
  assert.doesNotMatch(JSON.stringify([failed.output, failed.context.data[0].security_by_case]), /Sup3rS3cret|abcdefghijklmnopqrstuvwxyz123456/, 'the report and findings never carry a raw value');
  assert.equal(failed.output.data[0].security_scan.findings.length, 2, 'one finding per problem');
  const warned = await run1({ ...clean, client_id: 'c3', parameter_values: { 't.first_name': 'Jordan' } });
  assert.equal(warned.output.outcome, 'security_review_required');
  assert.equal(warned.output.requires_human_review, true);
  await assert.rejects(qe.executeCaseTask({ task: 'security-governance', run, node: node('security-governance'), user: { id: 'user' }, onProgress: async () => {}, context: { item: { ...clean, client_id: 'other' }, input: [{ story_id: 'story-1', story_revision: 'rev-1', cases: [clean] }] }, helpers: helpers() }), /does not match its revision-pinned Story packet/);
});

test('the model call validates, shows the model its own mistakes once, and stops after one repair', async t => {
  t.mock.restoreAll();
  const bodies = [];
  const answers = [JSON.stringify({ rules: [] }), JSON.stringify(rulesReply())];
  t.mock.method(llm, 'fetchLlmWithRetry', async (_url, init, options) => {
    bodies.push({ body: JSON.parse(init.body), options });
    return Response.json({ model: 'effective', choices: [{ finish_reason: 'stop', message: { content: answers[Math.min(bodies.length - 1, answers.length - 1)] } }] });
  });
  const { normalizeBusinessRules } = require('../../backend/workflows/qe/businessRules');
  const validate = value => normalizeBusinessRules(value, { allowedRefs: new Set(['AC1', 'AC2']) });
  const outcome = await model.generateContract({ integration: { base_url: 'https://llm.test/v1', model: 'fixture', api_key: 'k' }, task: 'business-rule-discovery', guidance: 'Task: rules', contract: 'CONTRACT', evidence: { note: 'token Bearer abcdefghijklmnopqrstuvwxyz123456' }, validate });
  assert.equal(outcome.repaired, true);
  assert.equal(outcome.model_calls, 2);
  assert.equal(outcome.effective_model, 'effective');
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].options.featureKey, 'ai.agentic.workflow');
  assert.equal(bodies[0].options.operation, 'qe.business-rule-discovery');
  assert.equal(bodies[0].options.maxAttempts, 1);
  assert.match(bodies[0].body.messages[0].content, /Task: rules[\s\S]*CONTRACT/);
  assert.match(bodies[0].body.messages[1].content, /<evidence>/);
  assert.doesNotMatch(JSON.stringify(bodies[0].body), /abcdefghijklmnopqrstuvwxyz123456/, 'evidence is sanitised before it leaves');
  const repair = bodies[1].body.messages;
  assert.equal(repair.at(-2).role, 'assistant');
  assert.match(repair.at(-2).content, /"rules"/, 'the model is shown its own previous answer');
  assert.equal(repair.at(-1).role, 'user');
  assert.match(repair.at(-1).content, /Report at least one rule/);
  assert.match(repair.at(-1).content, /Category ENUM/);
  answers.splice(0, answers.length, JSON.stringify({ rules: [] }));
  bodies.length = 0;
  await assert.rejects(model.generateContract({ integration: { base_url: 'https://llm.test/v1', model: 'fixture' }, task: 'business-rule-discovery', guidance: '', contract: '', evidence: {}, validate }), { code: 'QE_RULES_INVALID' });
  assert.equal(bodies.length, 2, 'one generation and one repair, never more');
});
