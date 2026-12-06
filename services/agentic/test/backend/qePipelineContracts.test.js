const test = require('node:test');
const assert = require('node:assert/strict');
const invest = require('../../backend/workflows/qe/invest');
const { comprehendContract, routeKey } = require('../../backend/workflows/qe/contract');
const { normalizeBusinessRules, CATEGORIES } = require('../../backend/workflows/qe/businessRules');
const { normalizeReuse, normalizeScenarioDesign } = require('../../backend/workflows/qe/scenarios');
const security = require('../../backend/workflows/qe/security');
const plan = require('../../backend/workflows/qe/plan');

const scores = (value = 90) => Object.fromEntries(['I', 'N', 'V', 'E', 'S', 'T'].map(id => [id, { score: value, rationale: `${id} is clear.` }]));
const assessment = (overrides = {}) => ({ acceptance_criteria: [{ text: 'Creating an order returns a success response', testable: true }, { text: 'An invalid order is rejected with an error', testable: true }],
  api_hints: { endpoint: 'POST /v1/orders' }, ambiguities: [], invest: scores(), ...overrides });

// ── INVEST ────────────────────────────────────────────────────────────────────────────────────────────────────────────
test('INVEST: the weighted overall, pass threshold and bands are computed by the host, not the model', () => {
  const result = invest.normalizeAssessment({ ...assessment(), invest: { ...scores(100), V: { score: 60, rationale: 'Value is implied.' }, E: { score: 80, rationale: 'Mostly clear.' } } });
  // 100*.15 + 100*.15 + 60*.20 + 80*.20 + 100*.15 + 100*.15 = 15+15+12+16+15+15 = 88
  assert.equal(result.invest.overall, 88);
  assert.equal(result.invest.verdict, 'PASS');
  assert.deepEqual(result.invest.dimensions.map(item => [item.id, item.verdict]), [['I', 'PASS'], ['N', 'PASS'], ['V', 'FAIL'], ['E', 'PASS'], ['S', 'PASS'], ['T', 'PASS']]);
  assert.equal(result.status, 'passed');
  assert.equal(invest.cellClass(95), 'score-high'); assert.equal(invest.cellClass(80), 'score-mid'); assert.equal(invest.cellClass(60), 'score-low');
});

test('INVEST: a score the rubric does not allow is lowered and the adjustment is recorded', () => {
  const vague = invest.normalizeAssessment(assessment({ acceptance_criteria: [{ text: 'It should work', testable: false }, { text: 'Orders can be created via the API', testable: true }], ambiguities: [{ severity: 'WARNING', message: 'AC1 is not testable' }] }));
  const byId = Object.fromEntries(vague.invest.dimensions.map(item => [item.id, item.score]));
  assert.equal(byId.T, 75, 'one vague criterion caps Testable at 75');
  assert.equal(byId.E, 75, 'an open warning caps Estimable at 75');
  assert.deepEqual(vague.invest.adjustments.map(item => [item.dimension, item.proposed, item.applied]).sort(), [['E', 90, 75], ['T', 90, 75]]);
  const wide = invest.normalizeAssessment(assessment({ acceptance_criteria: Array.from({ length: 6 }, (_, index) => ({ text: `Criterion ${index + 1} has an outcome`, testable: true })) }));
  assert.equal(wide.invest.dimensions.find(item => item.id === 'S').score, 50, 'six criteria cap Small at 50');
});

test('INVEST: a story without acceptance criteria is blocked and a malformed review is rejected', () => {
  const blocked = invest.normalizeAssessment({ ...assessment(), acceptance_criteria: [] }, { storyHasCriteria: false });
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.invest.dimensions.find(item => item.id === 'T').score, 0);
  assert.match(blocked.ambiguities.at(-1).message, /no acceptance criteria/);
  assert.throws(() => invest.normalizeAssessment({ ...assessment(), acceptance_criteria: [] }), { code: 'QE_INTAKE_INVALID' });
  assert.throws(() => invest.normalizeAssessment({ ...assessment(), invest: { ...scores(), T: { score: 101, rationale: 'x' } } }), /0 to 100/);
  assert.throws(() => invest.normalizeAssessment({ ...assessment(), invest: { ...scores(), N: { score: 80, rationale: '' } } }), /rationale/);
  assert.throws(() => invest.normalizeAssessment({ ...assessment(), ambiguities: [{ severity: 'LOUD', message: 'x' }] }), /severity/);
});

test('INVEST report: one story reads like the legacy dashboard; a Sprint adds one row and block per story; values are escaped', () => {
  const one = invest.normalizeAssessment(assessment());
  const story = (id, title) => ({ story_id: id, display_id: id, title, dimensions: one.invest.dimensions, overall: one.invest.overall, verdict: one.invest.verdict, adjustments: [] });
  const single = invest.renderInvestReport({ stories: [story('PLC-103', 'Create <orders> & more')], sprint: 'Sprint 7', priority: 'High', generatedAt: '2026-12-06' });
  for (const marker of ['<title>INVEST Dashboard — PLC-103</title>', 'INVEST Heatmap — Story × Dimensions', 'Dimension Breakdown', 'Overall INVEST Score — PASS', 'class="story-id">PLC-103', 'Sprint: Sprint 7', 'Priority: High', 'Generated: 2026-12-06']) {
    assert.ok(single.includes(marker), marker);
  }
  assert.ok(single.includes('Create &lt;orders&gt; &amp; more'));
  assert.doesNotMatch(single, /\{\{|<orders>|https?:\/\/|cdn/i, 'self-contained: no placeholders, no external assets');
  assert.ok(single.indexOf('class="badges"') < single.indexOf('class="overall-banner') && single.indexOf('class="overall-banner') < single.indexOf('id="heatmap"') && single.indexOf('id="heatmap"') < single.indexOf('id="cards-0"'), 'legacy order: badges, banner, heatmap, cards');
  const sprint = invest.renderInvestReport({ stories: [story('A-1', 'One'), story('A-2', 'Two')], sprint: 'S', label: 'Sprint 7' });
  assert.equal((sprint.match(/class="story-id"/g) || []).length, 2);
  assert.equal((sprint.match(/class="story-block"/g) || []).length, 2);
  assert.throws(() => invest.renderInvestReport({ stories: [] }));
});

// ── contract ──────────────────────────────────────────────────────────────────────────────────────────────────────────
test('contract: evidence is merged per operation, ranked, and every unconfirmed value becomes an ambiguity', () => {
  const contract = comprehendContract({
    storyContracts: { sources: [{ attachment_id: 'a1', source_format: 'openapi', status: 'available', operations: [{ method: 'POST', endpoint: 'https://api.test/v1/orders', header_names: ['Idempotency-Key'], observed_status_codes: [], documented_status_examples_or_checks: [201], auth_type: 'bearer' }] },
      { attachment_id: 'a2', source_format: 'har', status: 'available', operations: [{ method: 'POST', endpoint: '/v1/orders', observed_status_codes: [200] }, { method: 'GET', endpoint: '/v1/orders/{id}', observed_status_codes: [200] }] },
      { attachment_id: 'a3', source_format: 'postman', status: 'route_unresolved' }] },
    repositoryApi: { attachment: { id: 'run-1' }, candidates: [{ method: 'DELETE', path: '/v1/orders/:orderId', expected_status: 204, required_parameters: [{ name: 'orderId', location: 'path' }], requires_authentication: true, evidence: { path: 'OrderController.java', line: 42 } }] },
    hint: 'POST /v1/orders' });
  assert.deepEqual(contract.endpoints.map(item => `${item.method} ${item.path}`), ['DELETE /v1/orders/:orderId', 'GET /v1/orders/{id}', 'POST /v1/orders']);
  const post = contract.endpoints.find(item => item.method === 'POST');
  assert.equal(post.evidence_class, 'CONFIRMED_FROM_SPEC');
  assert.equal(post.confidence, 'confirmed');
  assert.deepEqual(post.status_codes.map(item => item.status), [200, 201]);
  assert.equal(contract.endpoints.find(item => item.method === 'DELETE').evidence_class, 'SOURCE_DERIVED');
  assert.equal(contract.story_endpoint.matched, post.id);
  const areas = contract.ambiguities.map(item => `${item.area}: ${item.detail}`).join('\n');
  assert.match(areas, /POST \/v1\/orders: Sources disagree on the success status: 200 vs 201/);
  assert.match(areas, /DELETE .*Only repository source evidences this operation/);
  assert.match(areas, /DELETE .*requires authentication but the scheme is not evidenced/);
  assert.ok(contract.ambiguities.every(item => /^AMB-C\d{3}$/.test(item.id)));
  assert.match(contract.coverage_gaps.join(' '), /postman source a3 could not be used \(route unresolved\)/);
  assert.equal(routeKey('get', '/v1/orders/:orderId/'), routeKey('GET', 'https://x.test/v1/orders/{id}'));
});

test('contract: a story endpoint that no source evidences is an ambiguity, and no evidence at all is a coverage gap rather than a guess', () => {
  const unmatched = comprehendContract({ storyContracts: { sources: [{ attachment_id: 'a', source_format: 'curl', status: 'available', operations: [{ method: 'GET', endpoint: '/v1/items' }] }] }, hint: 'POST /v1/orders' });
  assert.equal(unmatched.story_endpoint.matched, null);
  assert.match(unmatched.ambiguities.map(item => item.detail).join(' '), /story names this endpoint but no attached source/);
  assert.equal(unmatched.endpoints[0].confidence, 'pending', 'a cURL request with no response establishes nothing about the response');
  const none = comprehendContract({});
  assert.deepEqual(none.endpoints, []);
  assert.match(none.coverage_gaps[0], /No API contract evidence is available/);
  assert.equal(none.summary.has_evidence, false);
});

// ── business rules ─────────────────────────────────────────────────────────────────────────────────────────────────────
const refs = new Set(['AC1', 'AC2', 'EP-001', 'TC-9']);
const goodRules = () => ({
  rules: [{ id: 'BR-JIRA-001', source: 'JIRA', statement: 'An order can be created', testable: true, evidence: ['AC1'] }, { id: 'BR-CODE-001', source: 'CODE', statement: 'A missing customer is rejected', testable: true, evidence: ['EP-001'] }],
  obligations: [{ id: 'OBL-FIELD-001', category: 'FIELD', condition: 'customer is missing', expected: 'The order is rejected', http_status: 400, error_code: 'CUSTOMER_REQUIRED', confirmed: true, evidence: ['BR-CODE-001'] },
    { id: 'OBL-ERR-001', category: 'ERR', condition: 'validation error', expected: 'An error body is returned', http_status: 400, confirmed: true, evidence: ['AC2'] }],
  ambiguities: [{ id: 'AMB-001', area: 'idempotency', unknown: 'Whether replaying a key returns the first response', required_confirmation: 'Ask the API owner' }],
  risk_areas: [{ risk: 'Async processing', severity: 'INFO', impact: 'Not observable from the API' }],
  category_status: CATEGORIES.filter(category => !['FIELD', 'ERR'].includes(category)).map(category => ({ category, status: 'not_applicable', reason: `The story has no ${category.toLowerCase()} behaviour.` }))
});

test('business rules: a complete review is normalised, with every category covered or explained', () => {
  const result = normalizeBusinessRules(goodRules(), { allowedRefs: refs });
  assert.deepEqual(result.summary, { rules: 2, obligations: 2, ambiguities: 1, categories_covered: 2 });
  assert.deepEqual(result.category_status.filter(item => item.status === 'covered').map(item => item.category), ['FIELD', 'ERR']);
  assert.equal(result.category_status.find(item => item.category === 'IDEMP').status, 'not_applicable');
});

test('business rules: every contract violation is reported together so one repair can fix them', () => {
  const bad = goodRules();
  bad.rules[0].id = 'BR-ARCH-001';
  bad.obligations[0].confirmed = false;
  bad.obligations[1].evidence = ['AMB-C001', 'NOPE-1'];
  bad.category_status = bad.category_status.filter(item => item.category !== 'DEL');
  bad.obligations.push({ ...bad.obligations[1], id: 'OBL-ERR-002', evidence: ['AC1'], expected: 'See SCN-001' });
  assert.throws(() => normalizeBusinessRules(bad, { allowedRefs: refs, blockedRefs: new Set(['AMB-C001']) }), error => {
    assert.equal(error.code, 'QE_RULES_INVALID');
    const all = error.validation_errors.join('\n');
    for (const expected of [/must use an id like BR-JIRA-001 matching its source/, /OBL-FIELD-001 is not confirmed/, /rests on AMB-C001, an unresolved ambiguity/, /NOPE-1.*neither supplied evidence/, /Category DEL .* has no obligation/, /Scenario identifiers \(SCN-\)/]) assert.match(all, expected);
    return true;
  });
  const silent = goodRules();
  silent.category_status.find(item => item.category === 'COLL').reason = '';
  assert.throws(() => normalizeBusinessRules(silent, { allowedRefs: refs }), /Category COLL/);
  assert.throws(() => normalizeBusinessRules({ ...goodRules(), rules: [] }, { allowedRefs: refs }), /at least one rule/);
});

// ── reuse and scenarios ────────────────────────────────────────────────────────────────────────────────────────────────
test('reuse: coverage is only claimed for Library cases that exist and subjects that were supplied', () => {
  const ids = { libraryCaseIds: new Set(['TC-9']), obligationIds: new Set(['OBL-FIELD-001']), criterionIds: new Set(['AC1']) };
  const ok = normalizeReuse({ coverage: [{ covers: 'OBL-FIELD-001', test_case_id: 'TC-9', coverage: 'partial', missing_variant: 'null customer', reason: 'Checks only the empty customer' }],
    feature_decision: { decision: 'extend', test_case_ids: ['TC-9'], reason: 'Same order creation concern' }, payload_suitability: [{ test_case_id: 'TC-9', decision: 'reuse_with_variant', reason: 'Valid base' }], gaps: [] }, ids);
  assert.equal(ok.feature_decision.decision, 'EXTEND');
  assert.equal(ok.summary.partial, 1);
  assert.throws(() => normalizeReuse({ coverage: [{ covers: 'OBL-NOPE-001', test_case_id: 'TC-404', coverage: 'full' }], feature_decision: { decision: 'EXTEND', test_case_ids: [], reason: '' }, payload_suitability: [], gaps: [] }, ids), error => {
    const all = error.validation_errors.join('\n');
    assert.match(all, /TC-404, which is not in the project's Library evidence/);
    assert.match(all, /OBL-NOPE-001, which is not an acceptance criterion or obligation/);
    assert.match(all, /EXTEND needs the Test Cases it extends/);
    assert.match(all, /feature_decision needs a reason/);
    return true;
  });
});

const designContext = () => ({ knownRefs: new Set(['AC1', 'AC2', 'BR-JIRA-001', 'OBL-FIELD-001', 'OBL-IDEMP-001', 'AMB-001', 'EP-001']), obligations: [{ id: 'OBL-FIELD-001' }, { id: 'OBL-IDEMP-001' }], ambiguityIds: new Set(['AMB-001']), libraryCaseIds: new Set(['TC-9']) });
const scenario = (overrides = {}) => ({ id: 'SCN-001', description: 'Create an order without a customer', type: 'Validation', sources: ['OBL-FIELD-001'], expected: 'Rejected', http_status: 400, error_code: null, confidence: 'Confirmed',
  data_feasibility: 'Confirmed', self_seedability: [], environment: 'environment-independent', setup_summary: 'None', existing_coverage: [], tag_hint: '@AC1', ...overrides });
const journey = () => scenario({ id: 'SCN-002', type: 'Journey', description: 'Create, read and delete an order', sources: ['AC1', 'AC2'], data_feasibility: 'Missing Setup Flow', http_status: 200,
  self_seedability: [{ state: 'A customer exists', api_reachable: true, how: 'POST /v1/customers then POST /v1/orders' }],
  journey_steps: [{ operation: 'POST /v1/orders', action: 'Create', captures: ['id'] }, { operation: 'GET /v1/orders/{id}', action: 'Read', captures: [] }, { operation: 'DELETE /v1/orders/{id}', action: 'Delete', captures: [] }] });
const goodDesign = () => ({ scenarios: [scenario(), journey()],
  obligation_coverage: [{ obligation: 'OBL-FIELD-001', status: 'covered', reference: 'SCN-001' }, { obligation: 'OBL-IDEMP-001', status: 'ambiguous', reference: 'AMB-001' }],
  pending_confirmation: [{ ambiguity: 'AMB-001', area: 'idempotency', required_confirmation: 'Ask the API owner', automation_impact: 'limit' }], data_feasibility_gaps: [], skipped_obligations: [] });

test('scenario design: a complete plan with a Journey, a disposition for every obligation and honest feasibility is accepted', () => {
  const result = normalizeScenarioDesign(goodDesign(), designContext());
  assert.deepEqual(result.summary, { scenarios: 2, journeys: 1, obligations: 2, pending: 0, blocked_by_data: 0 });
  assert.deepEqual(result.obligation_coverage.map(item => item.status), ['covered', 'ambiguous']);
});

test('scenario design: the legacy gates are enforced on the host', () => {
  const failing = (mutate, pattern, context = designContext()) => {
    const design = goodDesign();
    mutate(design);
    assert.throws(() => normalizeScenarioDesign(design, context), error => { assert.equal(error.code, 'QE_SCENARIOS_INVALID'); assert.match(error.validation_errors.join('\n'), pattern); return true; });
  };
  failing(design => { design.scenarios = [design.scenarios[0]]; }, /At least one Journey scenario is required/);
  failing(design => { design.scenarios[1].journey_steps.pop(); }, /needs at least three steps/);
  failing(design => { design.scenarios[1].journey_steps.forEach(step => { step.operation = 'POST /v1/orders'; }); }, /at least two operations/);
  failing(design => { design.obligation_coverage.pop(); }, /Obligation OBL-IDEMP-001 has no disposition/);
  failing(design => { design.obligation_coverage[0].reference = 'SCN-002'; }, /marked covered by SCN-002, which does not cite it/);
  failing(design => { design.scenarios[0].confidence = 'Pending Confirmation'; }, /pending confirmation, so it must not state an HTTP status/);
  failing(design => { design.scenarios[0].data_feasibility = 'Missing Seed Data'; design.scenarios[0].self_seedability = [{ state: 'Parent exists', api_reachable: true, how: 'POST /v1/parents' }]; }, /the API can create, so it is Missing Setup Flow, not Missing Seed Data/);
  failing(design => { design.scenarios[0].data_feasibility = 'Missing Seed Data'; }, /without a self-seedability analysis/);
  failing(design => { design.scenarios[1].data_feasibility = 'Missing Setup Flow'; design.scenarios[1].self_seedability = []; }, /names no API call sequence/);
  failing(design => { design.obligation_coverage[1] = { obligation: 'OBL-IDEMP-001', status: 'skipped', reference: null }; }, /skipped without a specific reason/);
  failing(design => { design.scenarios[0].sources = ['AC99']; }, /AC99, which is not in the supplied evidence/);
  failing(design => { design.scenarios[0].existing_coverage = ['TC-404']; }, /TC-404, which is not in the project's Library evidence/);
  const waived = goodDesign();
  waived.scenarios = [waived.scenarios[0]];
  waived.obligation_coverage[0].reference = 'SCN-001';
  waived.journey_waiver = 'Every acceptance criterion is a single-operation contract on one endpoint.';
  assert.equal(normalizeScenarioDesign(waived, designContext()).journey_waiver.length > 20, true);
  const seed = goodDesign();
  seed.scenarios[0].data_feasibility = 'Missing Seed Data';
  seed.scenarios[0].self_seedability = [{ state: 'A message in PROCESSED state', api_reachable: false, how: 'The scheduler controls this state and has no API' }];
  assert.equal(normalizeScenarioDesign(seed, designContext()).summary.blocked_by_data, 1, 'genuine missing seed data is accepted when no state is API-reachable');
});

// ── security ───────────────────────────────────────────────────────────────────────────────────────────────────────────
test('security: literal credentials and personal data fail the gate; run references, placeholders and reserved domains pass', () => {
  const clean = security.scanCase({ draft: { title: 'Pay by card', description: 'Pays an order', steps: [{ action: 'Enter @t.email and sign in with @r.password', expected_result: 'The order is paid' }],
    parameter_values: { 't.email': 'qa-AbC123@example.invalid', 't.card': '4000000000000000', 't.token': '${AUTH_TOKEN}', 't.note': '{{randomString:8}}', 't.phone': '+440000000000', 't.dob': '1900-01-01' } },
    automation: { steps: [{ api_request: { url: 'https://app.test/v1/orders', headers: [{ key: 'Authorization', value: 'Bearer @r.token' }], auth: { type: 'bearer' }, body: '{"customer":"@t.customer"}' } }] } });
  assert.equal(clean.gate_status, 'PASSED');
  assert.equal(clean.publication, 'allowed');
  const dirty = security.scanCase({ draft: { title: 'Pay', description: 'x', steps: [{ action: 'Call with Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456', expected_result: 'ok' }],
    parameter_values: { 't.password': 'Sup3rS3cret!', 't.card': '4012888888881881', 't.ssn': '123-45-6789', 't.contact_email': 'jane.doe@gmail.com' } },
    automation: { steps: [{ api_request: { headers: [{ key: 'X-Api-Key', value: 'abcd1234efgh5678' }], url: 'postgres://app:hunter2@db.internal:5432/orders' } }] } });
  assert.equal(dirty.gate_status, 'FAILED');
  assert.equal(dirty.publication, 'withheld');
  const categories = dirty.findings.map(item => item.category).sort();
  for (const category of ['Bearer token', 'Literal credential', 'Payment card number', 'National ID (SSN)', 'Email address', 'Database connection string']) assert.ok(categories.includes(category), category);
  assert.ok(dirty.findings.every(item => item.severity === 'BLOCKER'));
  const serialized = JSON.stringify(dirty);
  for (const secret of ['Sup3rS3cret!', '4012888888881881', '123-45-6789', 'jane.doe@gmail.com', 'hunter2', 'abcd1234efgh5678', 'abcdefghijklmnopqrstuvwxyz123456']) assert.ok(!serialized.includes(secret), `the raw value ${secret} never appears in a finding`);
  assert.ok(dirty.findings.every(item => /^(?:SEC|PII)-\d{3}$/.test(item.id) && item.location && item.required_replacement));
});

test('security: values that cannot be classified pass with warnings for a person to confirm, and repeats are one finding', () => {
  const warned = security.scanCase({ draft: { title: 't', description: 'd', steps: [{ action: 'a', expected_result: 'b' }],
    parameter_values: { 't.first_name': 'Jordan', 't.last_name': 'Jordan', 't.address': '10 Downing Street', 't.card': '4242424242424242', 't.note': 'hello' } } });
  assert.equal(warned.gate_status, 'PASSED_WITH_WARNINGS');
  assert.equal(warned.requires_sign_off, true);
  assert.equal(warned.publication, 'review_required');
  assert.ok(warned.findings.every(item => item.severity === 'WARNING' && item.class === 'REVIEW_REQUIRED'));
  const repeated = security.scanDocuments([{ file: 'f', type: 'case', content: 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456\nAuthorization: Bearer abcdefghijklmnopqrstuvwxyz123456' }, { file: 'g', type: 'case', content: 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456' }]);
  assert.equal(repeated.summary.blockers, 3, 'different lines or files are separate findings to fix');
  const same = security.scanDocuments([{ file: 'f', type: 'x', content: { a: 'Bearer abcdefghijklmnopqrstuvwxyz123456 and Bearer abcdefghijklmnopqrstuvwxyz123456' } }]);
  assert.equal(same.summary.blockers, 1, 'one field repeating one literal is one finding');
  assert.equal(security.scanDocuments([{ file: 'f', type: 'x', content: { a: 'x' } }]).gate_status, 'PASSED');
});

// ── plan ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
test('plan: automation candidate and readiness are derived from the scenario, and traceability is checked on the host', () => {
  const design = normalizeScenarioDesign({ ...goodDesign(), scenarios: [scenario(), journey(), scenario({ id: 'SCN-003', description: 'Replay an idempotency key', type: 'Idempotency', sources: ['OBL-IDEMP-001'], confidence: 'Pending Confirmation', http_status: null, data_feasibility: 'Pending Evidence' })],
    obligation_coverage: [{ obligation: 'OBL-FIELD-001', status: 'covered', reference: 'SCN-001' }, { obligation: 'OBL-IDEMP-001', status: 'covered', reference: 'SCN-003' }], pending_confirmation: [] }, designContext());
  const evidence = plan.scenarioPlanEvidence(design);
  assert.deepEqual(evidence.scenarios.map(item => [item.id, item.automation_candidate, item.automation_readiness]), [['SCN-001', 'Yes', 'Ready'], ['SCN-002', 'Yes', 'Limited'], ['SCN-003', 'No', 'Pending Evidence']]);
  assert.match(evidence.instruction, /Begin each Test Case description with the exact line "Scenario: SCN-001"/);
  assert.ok(Buffer.byteLength(JSON.stringify(evidence)) < 24 * 1024);
  assert.equal(plan.withScenarioPlan({ story_attachments: [] }, {}).scenario_plan, undefined);
  assert.equal(plan.withScenarioPlan({ story_attachments: [] }, { scenario_design: design }).scenario_plan.scenarios.length, 3);
  const trace = plan.scenarioTraceability([{ title: 'Missing customer', description: '<p>Scenario: SCN-001</p>', client_id: 'c1' }, { title: 'Full journey', description: 'Scenario: SCN-002, SCN-009', client_id: 'c2' }], design);
  assert.deepEqual(trace.rows.map(row => [row.scenario, row.status]), [['SCN-001', 'covered'], ['SCN-002', 'covered'], ['SCN-003', 'not_generated']]);
  assert.deepEqual(trace.unknown_references, [{ case_index: 1, scenario: 'SCN-009' }]);
  assert.deepEqual(trace.summary, { scenarios: 3, covered: 2, not_generated: 1, journeys_covered: 1, journeys: 1 });
  const crowded = plan.scenarioPlanEvidence({ scenarios: Array.from({ length: 120 }, (_, index) => ({ ...scenario({ id: `SCN-${String(index + 1).padStart(3, '0')}`, description: 'x'.repeat(400) }) })), pending_confirmation: [] });
  assert.ok(Buffer.byteLength(JSON.stringify(crowded.scenarios)) <= 22 * 1024, 'a large plan is shortened to its evidence budget');
  assert.ok(crowded.omitted_scenarios.length > 0 && crowded.scenarios.length + crowded.omitted_scenarios.length === 120, 'what the generator is not shown is stated');
});

test('publication gate: a failed gate withholds the case with findings, warnings publish and are recorded, a clean case publishes', () => {
  const packet = { story_id: 's1', test_data_by_case: { c2: { parameter_values: { 't.password': 'Sup3rS3cret!' } } } };
  const clean = security.publicationGate({ packet, draft: { client_id: 'c1', title: 'Clean', description: 'd', steps: [{ action: 'a', expected_result: 'b' }], parameter_values: {} }, caseIndex: 0, kind: 'manual' });
  assert.deepEqual(clean, { publish: true });
  const leaking = security.publicationGate({ packet, draft: { client_id: 'c2', title: 'Leaks through its test data', description: 'd', steps: [{ action: 'a', expected_result: 'b' }], parameter_values: {} }, caseIndex: 1, kind: 'automation' });
  assert.equal(leaking.publish, false);
  assert.deepEqual([leaking.withheld.story_id, leaking.withheld.client_id, leaking.withheld.kind, leaking.withheld.blockers], ['s1', 'c2', 'automation', 1]);
  assert.deepEqual(Object.keys(leaking.withheld.findings[0]).sort(), ['category', 'file', 'id', 'location', 'required_replacement']);
  assert.doesNotMatch(JSON.stringify(leaking), /Sup3rS3cret/);
  const warned = security.publicationGate({ packet, draft: { client_id: 'c3', title: 'Named', description: 'd', steps: [{ action: 'a', expected_result: 'b' }], parameter_values: { 't.first_name': 'Jordan' } }, caseIndex: 2, kind: 'manual' });
  assert.equal(warned.publish, true);
  assert.deepEqual([warned.warning.client_id, warned.warning.warnings], ['c3', 1]);
});
