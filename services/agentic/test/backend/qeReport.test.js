const test = require('node:test');
const assert = require('node:assert/strict');
const { buildQeReport } = require('../../backend/workflows/qe/report');
const invest = require('../../backend/workflows/qe/invest');
const { normalizeScenarioDesign } = require('../../backend/workflows/qe/scenarios');
const { scenarioTraceability } = require('../../backend/workflows/qe/plan');
const security = require('../../backend/workflows/qe/security');

const dimensions = overall => ['I', 'N', 'V', 'E', 'S', 'T'].map(id => ({ id, name: id, weight: 0.15, score: overall, verdict: overall >= 75 ? 'PASS' : 'FAIL', rationale: 'r' }));
const intake = (id, overall) => ({ story_id: id, story_revision: 'rev', acceptance_criteria: [{ id: 'AC1', text: 't', testable: true }], invest: { dimensions: dimensions(overall), overall, verdict: overall >= 75 ? 'PASS' : 'FAIL', adjustments: [] },
  story_ref: { story_id: id, display_id: `PLC-${id}`, title: `Story ${id}` }, verification: { status: overall >= 75 ? 'passed' : 'needs_input' } });
const scenario = (id, overrides) => ({ id, description: 'd', type: 'Validation', sources: ['OBL-FIELD-001'], expected: 'e', http_status: 400, error_code: null, confidence: 'Confirmed', data_feasibility: 'Confirmed', self_seedability: [], environment: 'x', setup_summary: '', existing_coverage: [], tag_hint: null, ...overrides });
const design = normalizeScenarioDesign({
  scenarios: [scenario('SCN-001'), scenario('SCN-002', { type: 'Journey', sources: ['AC1'], data_feasibility: 'Missing Setup Flow', self_seedability: [{ state: 'customer', api_reachable: true, how: 'POST /v1/customers' }],
    journey_steps: [{ operation: 'POST /a', action: 'a', captures: [] }, { operation: 'GET /a', action: 'b', captures: [] }, { operation: 'DELETE /a', action: 'c', captures: [] }] })],
  obligation_coverage: [{ obligation: 'OBL-FIELD-001', status: 'covered', reference: 'SCN-001' }, { obligation: 'OBL-IDEMP-001', status: 'ambiguous', reference: 'AMB-001' }],
  pending_confirmation: [{ ambiguity: 'AMB-001', area: 'idempotency', required_confirmation: 'Does a replay return the first response?', automation_impact: 'limit' }], skipped_obligations: [], data_feasibility_gaps: [] },
{ knownRefs: new Set(['AC1', 'OBL-FIELD-001', 'OBL-IDEMP-001', 'AMB-001']), obligations: [{ id: 'OBL-FIELD-001' }, { id: 'OBL-IDEMP-001' }], ambiguityIds: new Set(['AMB-001']) });
const cases = [{ client_id: 'c1', title: 'Missing customer', description: 'Scenario: SCN-001' }, { client_id: 'c2', title: 'Journey', description: 'Scenario: SCN-002' }];
const packet = (id, overall, extra = {}) => ({ story_id: id, story_revision: 'rev', story: { id, title: `Story ${id}`, display_id: `PLC-${id}` }, story_intake: intake(id, overall), ...extra });
const full = packet('1', 88, {
  api_contract: { endpoints: [{ id: 'EP-001' }], verification: { status: 'passed' } },
  business_rules: { rules: [{ id: 'BR-JIRA-001' }], obligations: [{ id: 'OBL-FIELD-001' }, { id: 'OBL-IDEMP-001' }], ambiguities: [{ id: 'AMB-001', area: 'idempotency', unknown: 'Replay behaviour', required_confirmation: 'Ask', origin: 'rules' }], verification: { status: 'needs_input' } },
  existing_test_reuse: { verification: { status: 'passed' } }, scenario_design: { ...design, verification: { status: 'needs_input' } }, story_assurance: { verification: { status: 'passed' }, assurance_review: { summary: 'ok' } },
  cases, test_case_generation: { cases, traceability: scenarioTraceability(cases, design), verification: { status: 'passed' } } });
const node = (id, task, extra = {}) => ({ id, data: { kind: 'artifactTask', artifactTask: task }, ...extra });
const result = (node_id, packets, rows) => ({ node_id, node_type: 'artifactTask', status: 'completed', output: { data: rows || packets }, execution_context: { data: packets } });
const secure = scan => ({ story_id: '1', client_id: scan.client_id, security_scan: scan });
const leak = security.scanCase({ draft: { title: 't', description: 'd', steps: [], parameter_values: { 't.password': 'Sup3rS3cret!' } } });
const clean = security.scanCase({ draft: { title: 't', description: 'd', steps: [], parameter_values: {} } });
const run = {
  id: 'run-1', status: 'completed', workflow_name: 'SpecToScript', created_at: '2026-12-06T10:00:00Z', input_payload: { sprint_id: 'sprint-7' },
  workflow_snapshot: { settings: { template_id: 'spec-to-script', template_version: 2 }, nodes: ['story-intake', 'contract-comprehension', 'business-rule-discovery', 'existing-test-reuse', 'scenario-design', 'story-assurance', 'test-case-generation', 'automation-engineer', 'security-governance'].map(task => node(task, task)) },
  node_results: [
    { node_id: 'story-intake', node_type: 'artifactTask', status: 'completed', iterations: [result('story-intake', [packet('1', 88)]), result('story-intake', [packet('2', 60)])] },
    result('scenario-design', [full]),
    result('test-case-generation', [full]),
    { node_id: 'automation-engineer', node_type: 'artifactTask', status: 'completed', iterations: [
      { status: 'completed', output: { data: [{ story_id: '1', client_id: 'c1', automation: [{ client_id: 'c1', completion_status: 'complete', validation: { status: 'passed' } }] }] } },
      { status: 'completed', output: { data: [{ story_id: '1', client_id: 'c2', automation: [null], automation_failures: [{ message: 'could not complete' }] }] } }] },
    { node_id: 'security-governance', node_type: 'artifactTask', status: 'completed', iterations: [{ status: 'completed', output: { data: [secure({ ...clean, client_id: 'c1' }), secure({ ...leak, client_id: 'c2' })] } }] }
  ]
};

test('the QE report is a projection of the recorded run: INVEST, traceability, automation plan and the security gate', () => {
  const report = buildQeReport(run);
  assert.deepEqual([report.run.id, report.run.sprint_id, report.run.template_version], ['run-1', 'sprint-7', 2]);
  assert.equal(report.totals.stories, 2);
  assert.deepEqual([report.totals.invest_scored, report.totals.invest_passed, report.totals.average_invest], [2, 1, 74]);
  assert.equal(report.invest.stories.length, 2);
  assert.match(report.invest.html, /INVEST Dashboard — SpecToScript/);
  assert.equal((report.invest.html.match(/class="story-id"/g) || []).length, 2, 'one heatmap row per story');
  const story = report.stories.find(item => item.story_id === '1');
  assert.equal(story.status, 'needs_input');
  assert.deepEqual([story.traceability.summary.covered, story.traceability.summary.journeys_covered], [2, 1]);
  assert.deepEqual([report.totals.scenarios, report.totals.journeys, report.totals.obligations, report.totals.ambiguities], [2, 1, 2, 1]);
  assert.deepEqual(story.case_results.map(item => [item.client_id, item.automation_state, item.scenarios]), [['c1', 'runnable', ['SCN-001']], ['c2', 'blocked', ['SCN-002']]]);
  assert.deepEqual(report.totals.automation, { runnable: 1, limited: 0, blocked: 1, not_built: 0 });
  assert.deepEqual(report.totals.security, { gate_status: 'FAILED', failed: 1, warned: 0, passed: 1, scanned: 2 });
  assert.equal(story.case_results[1].security.publication, 'withheld');
  assert.doesNotMatch(JSON.stringify(report), /Sup3rS3cret/, 'the report never carries a raw value');
});

test('every unresolved ambiguity becomes a structured open action naming what is unknown, who confirms it and what it blocks', () => {
  const { open_actions } = buildQeReport(run).automation_plan;
  assert.equal(open_actions.length, 1);
  assert.deepEqual({ ambiguity: open_actions[0].ambiguity, area: open_actions[0].area, question: open_actions[0].question, impact: open_actions[0].automation_impact,
    blocked_obligations: open_actions[0].blocked_obligations, blocked_scenarios: open_actions[0].blocked_scenarios, owner: open_actions[0].owner_role },
  { ambiguity: 'AMB-001', area: 'idempotency', question: 'Does a replay return the first response?', impact: 'limit', blocked_obligations: ['OBL-IDEMP-001'], blocked_scenarios: [], owner: 'Product Owner or Dev' });
});

test('a run with no QE results yields an empty report rather than an error, and a single story reads like the legacy file', () => {
  const empty = buildQeReport({ id: 'r', status: 'running', workflow_snapshot: { settings: { template_id: 'spec-to-script' }, nodes: [] }, node_results: [], input_payload: {} });
  assert.equal(empty.totals.stories, 0);
  assert.equal(empty.invest.html, null);
  assert.equal(empty.totals.security.gate_status, null);
  const one = buildQeReport({ ...run, node_results: [run.node_results[0].iterations && { ...run.node_results[0], iterations: [run.node_results[0].iterations[0]] }] });
  assert.equal(one.invest.stories.length, 1);
  assert.match(one.invest.html, /<title>INVEST Dashboard — PLC-1<\/title>/);
  assert.ok(invest.PASS_THRESHOLD === one.invest.pass_threshold);
});
