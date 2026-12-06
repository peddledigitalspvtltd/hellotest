const test = require('node:test');
const assert = require('node:assert/strict');
const generator = require('../../backend/workflows/testDataGenerator');
const automationInputs = require('../../backend/workflows/automationNodeInputs');
const dataSets = require('@hellotest/testing/backend/services/testDataSet.service');
const synthetic = require('@hellotest/ai/services/aiTestDataGeneration');

const story = { id: 'story-1', title: 'Create an employee' };
const packet = { story_id: story.id, story_revision: 7 };
const run = (nodes = []) => ({ project_id: 'project-1', app_type_id: 'app-1', input_payload: {}, workflow_snapshot: { nodes } });
const sprintV9 = (nodes = [], edges = []) => ({ ...run(), id: 'sprint-v9-run',
  workflow_snapshot: { nodes, edges, settings: { template_id: 'sprint-automator', template_version: 9 } } });

test('Sprint Case Generation receives only available authorized binding names from its connected nodes', async t => {
  t.mock.method(dataSets, 'getTestDataSet', async id => ({ id, project_id: 'project-1', app_type_id: 'app-1', mode: 'table', rows: [
    { 't.project_name': 'Private example {{randomString:10}}', 'app name': 'Internal private title',
      't.username': 'another identity', 'r.password': 'another secret', 't.partial': 'absent in another row' },
    { 't.project_name': 'Private example {{randomString:10}}', 'app name': 'Another private title',
      't.username': 'another identity', 'r.password': 'another secret' }
  ] }));
  t.mock.method(automationInputs, 'selectedEnvironment', async ({ options }) => ({ id: options.testEnvironmentId, variables: [
    { key: 'username', is_secret: true, has_stored_value: true },
    { key: 'password', is_secret: true, has_stored_value: true },
    { key: 'missing', is_secret: true, has_stored_value: false }
  ] }));
  const caseNode = { id: 'generate', data: { kind: 'artifactTask', artifactTask: 'test-case-generation' } };
  const dataNode = { id: 'data', data: { kind: 'artifactTask', artifactTask: 'test-data-generator', testDataSource: 'dataset', testDataSetId: 'data-1' } };
  const build = { id: 'build', data: { kind: 'artifactTask', artifactTask: 'automation-engineer', testEnvironmentId: 'environment-1' } };
  const outOfPath = { id: 'other', data: { ...dataNode.data, testDataSetId: 'unrelated-data' } };
  const accessCalls = [];
  const scope = sprintV9([caseNode, dataNode, build, outOfPath], [{ source: 'generate', target: 'data' }, { source: 'data', target: 'build' }]);
  const input = await generator.sprintGenerationInputCatalog({ run: scope, node: caseNode, user: { id: 'actor-1' },
    access: async (...args) => accessCalls.push(args) });
  assert.deepEqual(accessCalls, [[{ id: 'actor-1' }, 'project-1', ['data.view']]]);
  assert.deepEqual(input, { testDataSetId: 'data-1', catalog: { runtime_parameters: ['@r.password', '@r.username'],
    dataset_parameters: [{ reference: '@r.[app name]', binding: 'configured' }, { reference: '@t.project_name', binding: 'fresh_sample' }] } });
  assert.doesNotMatch(JSON.stringify(input), /Internal private|randomString|another secret|unrelated-data|partial/);
  await assert.rejects(generator.sprintGenerationInputCatalog({ run: scope, node: caseNode, user: { id: 'actor-1' },
    access: async () => { throw Object.assign(new Error('Denied'), { statusCode: 403 }); } }), { statusCode: 403 });
});

test('dataset mode maps case parameters by name without exposing dataset values', async t => {
  t.mock.method(dataSets, 'getTestDataSet', async id => ({ id, project_id: 'project-1', app_type_id: 'app-1', name: 'HR fixtures', mode: 'table',
    rows: [{ username: 'fictional-user', password: 'private-secret', department: 'Mumbai Engineering Center' }] }));
  const accessCalls = [];
  const draft = { client_id: 'case-1', title: 'Employee onboarding', parameter_values: {}, steps: [
    { action: 'Enter @t.username and @t.password', expected_result: 'The employee workspace is shown.' },
    { action: 'Select @t.department', expected_result: 'The department is selected.' },
  ] };
  const result = await generator.prepareCase({ run: run(), node: { data: { testDataSource: 'dataset', testDataSetId: 'data-1' } },
    user: { id: 'actor-1' }, access: async (...args) => accessCalls.push(args), story, packet, draft, caseIndex: 0, steps: draft.steps });
  assert.deepEqual(accessCalls, [[{ id: 'actor-1' }, 'project-1', ['data.view']]]);
  assert.equal(result.status, 'ready');
  assert.equal(result.test_data_set_id, 'data-1');
  assert.deepEqual(result.private_parameter_names.sort(), ['r.department', 'r.password', 'r.username']);
  assert.deepEqual(result.parameter_values, {});
  assert.deepEqual(result.parameter_bindings, { 't.department': 'r.department', 't.password': 'r.password', 't.username': 'r.username' });
  assert.equal(JSON.stringify(result).includes('private-secret'), false);
  assert.equal(JSON.stringify(result).includes('fictional-user'), false);
  const automationDraft = generator.automationDraftWithData(draft, result);
  assert.deepEqual(automationDraft.test_data_set_ids, ['data-1']);
  assert.equal(automationDraft.parameter_values['t.password'], undefined);
  assert.match(automationDraft.steps[0].action, /@r.username and @r.password/);
  assert.deepEqual(automationDraft.test_data_options.private_parameter_names, result.private_parameter_names);
});

test('synthetic mode uses deterministic safe fallback when the generator is unavailable', async t => {
  const prompts=[];
  t.mock.method(synthetic, 'preview', async input => { prompts.push(input); throw new Error('provider unavailable'); });
  const draft = { client_id: 'case-2', title: 'Add a department', parameter_values: {}, steps: [
    { action: 'Enter @t.department_name', expected_result: 'The department is saved.' },
  ] };
  const result = await generator.prepareCase({ run: run(), node: { data: { testDataSource: 'synthetic' } }, user: { id: 'actor-1' },
    access: async () => {}, story, packet, draft, caseIndex: 0, steps: draft.steps });
  assert.equal(result.status, 'ready');
  assert.equal(result.parameter_sources['t.department_name'].source, 'deterministic_fallback');
  assert.equal(synthetic._internals.isSafeSyntheticValue(result.parameter_values['t.department_name']), true);
  assert.equal(result.deterministic_fallbacks.length, 1);
  assert.match(prompts[0].promptInstruction,/Workspace specialist skill:/);
  assert.match(prompts[0].promptInstruction,/never generate passwords, tokens or secrets/i);
});

test('Sprint synthetic preparation uses authored value formats without copying sensitive values or inventing the test oracle', async t => {
  const model = t.mock.method(synthetic, 'preview', async request => {
    const context = JSON.parse(request.additionalContext);
    const sample = context.input_type === 'email' ? 'four words which fail validation'
      : context.input_type === 'telephone' ? 'unexpected phone format' : 'Stone';
    return { suggestions: [{ value: sample }] };
  });
  const draft = { client_id: 'create-contact', title: 'Register a new customer contact',
    parameter_values: { first_name: 'Reviewed Firstname', nickname: '', password: 'private-secret', 't.last_name': '[Required: Test Data]' },
    steps: [
      { action: 'Enter @t.first_name, @t.last_name and fill @t.nickname', expected_result: 'The name fields are accepted.' },
      { action: 'Enter @t.email and fill @t.phone', expected_result: 'The contact details are accepted.' },
      { action: 'Verify @t.expected_reference', expected_result: 'The generated reference matches the reviewed expected result.' },
      { action: 'Apply @t.password', expected_result: 'The reviewed protected input remains unchanged.' },
    ] };
  const result = await generator.prepareCase({ run: sprintV9(), node: { data: {} }, user: { id: 'actor-1' },
    access: async () => {}, story, draft, steps: draft.steps });
  assert.equal(model.mock.callCount(), 3);
  const prompts = model.mock.calls.map(call => call.arguments[0]);
  const firstRequest = JSON.parse(prompts[0].additionalContext);
  assert.deepEqual(firstRequest.supplied_case_inputs, [
    { parameter: 't.first_name', format: 'words separated by spaces' },
    { parameter: 't.nickname', format: 'intentional blank' },
  ]);
  assert.deepEqual(JSON.parse(prompts[1].additionalContext).earlier_fictional_values, [{ parameter: 't.last_name', value: 'Stone' }]);
  assert.doesNotMatch(JSON.stringify(prompts), /Reviewed Firstname|private-secret/);
  assert.match(result.parameter_values['t.email'], /^[a-z]+\.stone\.\d+@example\.test$/);
  assert.match(result.parameter_values['t.phone'], /^\+1-202-555-01\d{2}$/);
  assert.deepEqual(result.missing_parameter_details, [{ parameter: 't.expected_reference', reason: 'reviewed_expectation_required', step_orders: [3] }]);
  assert.equal(result.parameter_sources['t.email'].source, 'deterministic_fallback');
  assert.equal(result.parameter_sources['t.password'].source, 'case');
  const prepared = generator.automationDraftWithData(draft, result);
  assert.equal(prepared.parameter_values.first_name, 'Reviewed Firstname');
  assert.equal(prepared.parameter_values.nickname, '');
  assert.deepEqual(prepared.steps, draft.steps);
});

test('Sprint dataset mode synthesizes only wholly absent ordinary case inputs and retains other source gaps', async t => {
  t.mock.method(dataSets, 'getTestDataSet', async id => ({ id, project_id: 'project-1', mode: 'table',
    rows: [{ region: 'Mumbai', department: 'Engineering' }, { region: 'Pune' }] }));
  const model = t.mock.method(synthetic, 'preview', async () => ({ suggestions: [{ value: 'Cedar Ridge QA' }] }));
  const access = t.mock.fn(async () => {});
  const draft = { client_id: 'project-case', title: 'Create a new project', parameter_values: { 't.note': '', 't.project_name': '[Required: Test Data]' },
    steps: [
      { action: 'Enter @t.project_name and leave @t.note blank', expected_result: 'The project form accepts the details.' },
      { action: 'Choose @t.region and select @t.department', expected_result: 'The project scope is selected.' },
      { action: 'Verify @t.expected_reference', expected_result: 'The project reference is displayed.' },
      { action: 'Look up the existing project @t.project_id', expected_result: 'The linked project is shown.' }
    ] };
  const input = { run: sprintV9(), node: { data: { testDataSource: 'dataset', testDataSetId: 'shared-data' } },
    user: { id: 'actor-1' }, access, draft, steps: draft.steps };
  const result = await generator.prepareCase(input);
  assert.equal(result.status, 'needs_input');
  assert.equal(result.source, 'dataset');
  assert.deepEqual(result.parameter_values, { 't.project_name': 'Cedar Ridge QA' });
  assert.deepEqual(result.parameter_bindings, { 't.region': 'r.region' });
  assert.deepEqual(result.missing_parameter_details, [
    { parameter: 't.department', reason: 'dataset_binding_missing', step_orders: [2] },
    { parameter: 't.expected_reference', reason: 'reviewed_expectation_required', step_orders: [3] },
    { parameter: 't.project_id', reason: 'reviewed_fixture_required', step_orders: [4] },
  ]);
  assert.equal(model.mock.callCount(), 1);
  assert.deepEqual(access.mock.calls.map(call => call.arguments[2]), [['data.view'], ['data.ai']]);
  assert.doesNotMatch(JSON.stringify(model.mock.calls[0].arguments[0]), /Mumbai|Pune|Engineering/);
  const prepared = generator.automationDraftWithData(draft, result);
  assert.deepEqual(prepared.test_data_set_ids, ['shared-data']);
  assert.equal(prepared.parameter_values['t.note'], '');
  assert.match(prepared.steps[1].action, /@r.region.*@t.department/);
  const v8 = await generator.prepareCase({ ...input, run: { ...input.run, workflow_snapshot: {
    ...input.run.workflow_snapshot, settings: { template_id: 'sprint-automator', template_version: 8 },
  } } });
  assert.equal(v8.parameter_sources['t.project_name'], undefined);
  assert.deepEqual(v8.missing_parameters, ['t.project_name', 't.department', 't.expected_reference', 't.project_id']);
  assert.equal(model.mock.callCount(), 1);
});

test('Sprint dataset mode surfaces missing synthesis permission per input without asking the model', async t => {
  t.mock.method(dataSets, 'getTestDataSet', async id => ({ id, project_id: 'project-1', mode: 'table', rows: [{ region: 'east' }] }));
  const model = t.mock.method(synthetic, 'preview', async () => { throw new Error('A denied action must never dispatch.'); });
  const draft = { title: 'Create a project', steps: [{ action: 'Enter @t.project_name and select @t.region', expected_result: 'The project form is ready.' }] };
  const result = await generator.prepareCase({ run: sprintV9(), node: { data: { testDataSource: 'dataset', testDataSetId: 'shared-data' } },
    user: { id: 'actor-1' }, draft, steps: draft.steps, access: async (_user, _project, keys) => {
      if (keys.includes('data.ai')) throw Object.assign(new Error('Permission required: data.ai'), { statusCode: 403 });
    } });
  assert.equal(model.mock.callCount(), 0);
  assert.deepEqual(result.parameter_bindings, { 't.region': 'r.region' });
  assert.deepEqual(result.missing_parameter_details, [{ parameter: 't.project_name', reason: 'synthetic_permission_required', step_orders: [1] }]);
});

test('Sprint dataset and synthetic modes respect the linked environment role even when dataset credentials overlap', async t => {
  const environment = require('@hellotest/testing/backend/services/testEnvironment.service');
  t.mock.method(environment, 'getTestEnvironment', async id => ({ id, project_id: 'project-1', app_type_id: 'app-1',
    variables: [{ key: 'username', value: 'configured-actor' }, { key: 'password', value: '', is_secret: true, has_stored_value: false }] }));
  t.mock.method(dataSets, 'getTestDataSet', async id => ({ id, project_id: 'project-1', mode: 'table',
    rows: [{ username: 'different-actor', password: 'wrong-secret', region: 'west' }] }));
  const model = t.mock.method(synthetic, 'preview', async () => { throw new Error('Protected inputs are never synthesized.'); });
  const node = { id: 'data', data: { testDataSource: 'dataset', testDataSetId: 'shared-data' } };
  const build = { id: 'build', data: { kind: 'artifactTask', artifactTask: 'automation-engineer', testEnvironmentId: 'qa-env' } };
  const draft = { title: 'Open an authenticated session', steps: [
    { action: 'Sign in with @t.username and @r.password', expected_result: 'The dashboard appears.' },
  ] };
  const input = { run: sprintV9([node, build], [{ source: 'data', target: 'build' }]), user: { id: 'actor-1' },
    access: async () => {}, draft, steps: draft.steps };
  for (const testDataNode of [node, { ...node, data: {} }]) {
    const result = await generator.prepareCase({ ...input, node: testDataNode });
    assert.equal(result.status, 'needs_input');
    assert.deepEqual(result.parameter_sources, { 't.username': { source: 'test_environment' } });
    assert.deepEqual(result.missing_parameter_details, [{ parameter: 'r.password', reason: 'protected_environment_binding_missing', step_orders: [1] }]);
    assert.deepEqual(result.parameter_bindings || {}, {});
    assert.doesNotMatch(JSON.stringify(result), /configured-actor|different-actor|wrong-secret/);
  }
  assert.equal(model.mock.callCount(), 0);
});

test('synthetic generation never invents authentication credentials', async t => {
  let calls = 0;
  t.mock.method(synthetic, 'preview', async () => { calls++; return { suggestions: [{ value: 'invented-password' }] }; });
  const draft = { client_id: 'case-3', title: 'Sign in', parameter_values: {}, steps: [
    { action: 'Enter @t.username and @t.password, then sign in', expected_result: 'The dashboard is displayed.' },
  ] };
  const result = await generator.prepareCase({ run: run(), node: { data: { testDataSource: 'synthetic' } }, user: { id: 'actor-1' },
    access: async () => {}, story, packet, draft, caseIndex: 0, steps: draft.steps });
  assert.equal(calls, 0);
  assert.equal(result.status, 'needs_input');
  assert.deepEqual(result.missing_parameters.sort(), ['t.password', 't.username']);
  assert.equal(JSON.stringify(result).includes('invented-password'), false);
});

test('connected Sprint reports missing runtime fixture bindings for both data sources without inventing values', async t => {
  const fixtureId = 'selected-fixture';
  let attempts = 0;
  const read = t.mock.method(dataSets, 'getTestDataSet', async id => {
    if (++attempts === 1) throw Object.assign(new Error('Temporary database connection shortage'), { code: '53300' });
    return { id, project_id: 'project-1', app_type_id: 'app-1', mode: 'table', rows: [{ admin_email: 'reviewer@example.test' }] };
  });
  const model = t.mock.method(synthetic, 'preview', async () => { throw new Error('Runtime values are never synthesized.'); });
  const draft = { title: 'Sign in with a provisioned user', parameter_values: {}, steps: [
    { action: 'Enter @r.admin_email and @r.admin_password', expected_result: 'The authenticated dashboard is displayed.' }
  ] };
  const pipelineRun = run();
  pipelineRun.workflow_snapshot.settings = { template_id: 'sprint-automator', template_version: 8 };
  const input = { run: pipelineRun, user: { id: 'actor-1' }, access: async () => {}, draft, steps: draft.steps };
  const syntheticResult = await generator.prepareCase({ ...input, node: { data: { testDataSource: 'synthetic' } }, configured: new Set(['r.admin_email']) });
  const datasetResult = await generator.prepareCase({ ...input, node: { data: { testDataSource: 'dataset', testDataSetId: fixtureId } } });
  for (const result of [syntheticResult, datasetResult]) {
    assert.equal(result.status, 'needs_input');
    assert.deepEqual(result.missing_parameter_details, [{ parameter: 'r.admin_password', reason: 'runtime_binding_missing', step_orders: [1] }]);
    assert.deepEqual(result.parameter_values, {});
  }
  assert.equal(read.mock.callCount(), 2);
  assert.equal(model.mock.callCount(), 0);
  assert.deepEqual(syntheticResult.parameter_sources, { 'r.admin_email': { source: 'automation_node' } });
  assert.deepEqual(datasetResult.parameter_bindings, { 'r.admin_email': 'r.admin_email' });
  assert.doesNotMatch(JSON.stringify(datasetResult), /reviewer@example/);
});

test('authored static inputs and runtime generators stay in their original scopes', async t => {
  const model = t.mock.method(synthetic, 'preview', async () => { throw new Error('These authored values must be preserved.'); });
  const draft = { title: 'Create department records', parameter_values: { 't.department': 'Operations', 't.alias': '{{randomString:12}}' },
    steps: [{ action: 'Enter @t.department, @t.alias and @random', expected_result: 'The department is saved.' }] };
  const result = await generator.prepareCase({ run: run(), node: { data: { testDataSource: 'synthetic' } },
    user: { id: 'actor-1' }, access: async () => {}, story, draft, steps: draft.steps });
  assert.equal(result.status, 'ready');
  assert.equal(model.mock.callCount(), 0);
  assert.deepEqual(result.parameter_sources, { 't.department': { source: 'case' }, 't.alias': { source: 'case_template' }, 'r.random': { source: 'case_template' } });
  assert.deepEqual(result.parameter_values, {});
  assert.deepEqual(generator.automationDraftWithData(draft, result).steps, draft.steps);
});

test('an unresolved authored AI data request needs review even when a dataset supplies a value', async t => {
  const raw = '{{aiData:fictional registrant email}}';
  const draft = { title: 'Register a customer', parameter_values: { 't.email': raw }, test_data_set_ids: ['fixture'],
    steps: [{ step_order: 2, action: 'Enter @t.email', expected_result: 'The email is accepted.' }] };
  t.mock.method(dataSets, 'getTestDataSet', async id => ({ id, project_id: 'project-1', app_type_id: 'app-1', mode: 'table', rows: [{ email: 'data@example.test' }] }));
  const result = await generator.prepareCase({ run: run(), node: { data: {} }, user: { id: 'actor-1' }, access: async () => {}, story, draft, steps: draft.steps });
  assert.equal(result.status, 'needs_input');
  assert.deepEqual(result.missing_parameter_details, [{ parameter: 't.email', reason: 'ai_data_generation_required', step_orders: [2] }]);
  assert.deepEqual(result.parameter_bindings, {});
  assert.doesNotMatch(JSON.stringify(result), /registrant email|data@example/);
});

test('an authored AI data utility calls the model once using its intent and preserves supplied Case values', async t => {
  const model = t.mock.method(synthetic, 'preview', async () => ({ suggestions: [{ value: 'customer-17@example.test' }] }));
  const access = t.mock.fn(async () => {});
  const draft = { title: 'Enter customer contact details', parameter_values: { email: '{{aiData:customer email}}', 't.department': 'Operations' },
    steps: [{ action: 'Enter @t.email and @t.department', expected_result: 'The supplied contact details are accepted.' }] };
  const result = await generator.prepareCase({ run: run(), node: { data: {} }, user: { id: 'actor-1' }, access, story, draft, steps: draft.steps });
  assert.equal(result.status, 'ready');
  assert.equal(result.model_calls_attempted, 1);
  assert.equal(model.mock.callCount(), 1);
  assert.match(model.mock.calls[0].arguments[0].prompt, /test-data intent: "customer email"/);
  assert.ok(access.mock.calls.some(call => call.arguments[2].includes('data.ai')));
  assert.equal(result.parameter_sources['t.department'].source, 'case');
  assert.deepEqual(result.parameter_sources['t.email'], { source: 'llm', authored_intent: true });
  const prepared = generator.automationDraftWithData(draft, result);
  assert.deepEqual(prepared.parameter_values, { 't.department': 'Operations', 't.email': 'customer-17@example.test' });
});

test('Automation Engineer takes a unique safe application URL from the pinned Story when no URL was configured', () => {
  assert.equal(automationInputs.storyStartUrl({ description: '<p>Use https://hr.example.test/client/ for this flow.</p>' }),
    'https://hr.example.test/client/');
  assert.equal(automationInputs.storyStartUrl({ description: 'Use https://one.example.test and https://two.example.test.' }), null);
  assert.equal(automationInputs.storyStartUrl({ description: 'Use https://user:password@hr.example.test/' }), null);
  assert.equal(automationInputs.storyStartUrl({ description: 'Use https://hr.example.test/client/?X-Amz-Signature=sample' }), null);
  assert.equal(automationInputs.storyStartUrl({ description: 'Use https://hr.example.test/#/signin?token=sample' }), null);
  assert.equal(automationInputs.storyStartUrl({ acceptance_criteria: ['Open https://hr.example.test/client/', 'The client form is visible.'] }),
    'https://hr.example.test/client/');
  assert.equal(automationInputs.storyStartUrl({ acceptance_criteria: [{ text: 'Open https://hr.example.test/client/' }] }),
    'https://hr.example.test/client/');
  assert.equal(automationInputs.storyStartUrl({ additional_fields: { acceptance_criteria: ['Open https://hr.example.test/client/'] } }),
    'https://hr.example.test/client/');
  assert.equal(automationInputs.storyStartUrl({ acceptance_criteria: ['Open https://one.example.test/', 'Verify https://two.example.test/'] }), null);
});

test('dataset readiness checks every runtime row and does not accept a missing marker as configured data', async t => {
  t.mock.method(dataSets, 'getTestDataSet', async id => ({ id, project_id: 'project-1', name: 'Incomplete fixtures', mode: 'table',
    rows: [{ department: 'Operations' }, { other: 'Missing department column' }] }));
  const draft = { client_id: 'case-incomplete', title: 'Choose a department', parameter_values: { 't.department': '[missing: department fixture]' },
    steps: [{ action: 'Choose @t.department', expected_result: 'The configured department is selected.' }] };
  const result = await generator.prepareCase({ run: run(), node: { data: { testDataSource: 'dataset', testDataSetId: 'data-1' } },
    user: { id: 'actor-1' }, access: async () => {}, story, packet, draft, steps: draft.steps });
  assert.equal(result.status, 'needs_input');
  assert.deepEqual(result.missing_parameters, ['t.department']);
  assert.equal(result.dataset_row_count, 2);
  assert.deepEqual(result.parameter_values, {});
});

test('a linked manual-case dataset supplies only missing references and preserves explicit blank case data', async t => {
  const updatedAt = new Date('2026-11-28T14:30:00.000Z');
  const lookup = t.mock.method(dataSets, 'getTestDataSet', async id => ({ id, project_id: 'project-1', name: 'Regional fixtures', mode: 'table',
    updated_at: updatedAt, rows: [{ 't.alias': 'dataset-default', region: 'east' }, { 't.alias': 'other-default', region: 'west' }] }));
  const model = t.mock.method(synthetic, 'preview', async () => { throw new Error('The linked dataset owns preparation.'); });
  const draft = { client_id: 'linked-case', title: 'Use a blank alias in a configured region', test_data_set_ids: ['manual-set'],
    parameter_values: { alias: '', unrelated: '[missing: unused]', 't.region': '[missing: fixture]' },
    steps: [{ step_order: 3, action: 'Leave @alias blank and choose @t.region', expected_result: 'The alias is optional.' }] };
  const input = { run: run(), node: { data: { testDataSource: 'synthetic' } }, user: { id: 'actor-1' },
    access: async () => {}, story, packet, draft, steps: draft.steps };
  const result = await generator.prepareCase(input);
  assert.equal(model.mock.callCount(), 0);
  assert.equal(result.status, 'ready');
  assert.equal(result.dataset_selection, 'manual_case');
  assert.equal(result.dataset_row_count, 2);
  assert.equal(result.test_data_set_revision, updatedAt.toISOString());
  assert.deepEqual(result.parameter_sources, { 't.alias': { source: 'case' }, 't.region': {
    source: 'test_data_set', test_data_set_id: 'manual-set', parameter_name: 'r.region' } });
  assert.deepEqual(result.parameter_step_orders, { 't.alias': [3], 't.region': [3] });
  const bound = generator.automationDraftWithData(draft, result);
  assert.equal(bound.parameter_values.alias, '');
  assert.deepEqual(bound.test_data_options.parameter_overrides, ['t.alias']);
  assert.equal(bound.steps[0].action, 'Leave @t.alias blank and choose @r.region');
  assert.doesNotMatch(JSON.stringify(result), /dataset-default|other-default|\beast\b|\bwest\b/);
  await assert.rejects(generator.prepareCase({ ...input, node: { data: { testDataSource: 'dataset', testDataSetId: 'other-set' } } }), { code: 'TEST_DATA_SOURCE_CONFLICT' });
  assert.equal(lookup.mock.callCount(), 1);
});

test('dataset columns can differ in formatting while ambiguous matches and unconfigured secrets need input', async t => {
  t.mock.method(dataSets, 'getTestDataSet', async id => ({ id, project_id: 'project-1', mode: 'key_value', rows: [
    { key: 'Department Name', value: 'Support' },
    { key: 'Employee Id', value: 'employee-a' }, { key: 'Employee-Id', value: 'employee-b' },
    { key: 'Password', value: '', is_secret: true, has_stored_value: false },
  ] }));
  const draft = { title: 'Set a department for an employee', steps: [
    { action: 'Sign in with @t.password and choose @t.employee_id', expected_result: 'The employee is selected.' },
    { action: 'Choose @t.department_name', expected_result: 'The department is saved.' },
  ] };
  const result = await generator.prepareCase({ run: run(), node: { data: { testDataSource: 'dataset', testDataSetId: 'data-1' } },
    user: { id: 'actor-1' }, access: async () => {}, story, packet, draft, steps: draft.steps });
  assert.deepEqual(result.missing_parameters, ['t.employee_id', 't.password']);
  assert.deepEqual(result.parameter_bindings, { 't.department_name': 'r.department name' });
  assert.equal(generator.automationDraftWithData(draft, result).steps[1].action, 'Choose @r.[department name]');
});

test('generation uses only referenced case inputs, with bounded and private-value-redacted step context', async t => {
  const model = t.mock.method(synthetic, 'preview', async () => ({ suggestions: [{ value: 'Sample department' }] }));
  const draft = { client_id: 'focused', title: 'Create a department', parameter_values: { 't.opaque': 'sensitive-material', unused: '[missing: ignored]' },
    test_data_options: { private_parameter_names: ['t.opaque'] }, steps: [
      { step_order: 2, action: 'Choose the existing region @t.region', expected_result: 'The region is available.' },
      { step_order: 4, action: 'Enter @department and note sensitive-material', expected_result: 'The new department is visible.' },
      { step_order: 5, action: 'Sign out', expected_result: 'Unrelated logout screen is visible.' },
    ] };
  const result = await generator.prepareCase({ run: run(), node: { data: {} }, user: { id: 'actor-1' },
    access: async () => {}, story, packet, draft, steps: draft.steps });
  assert.equal(model.mock.callCount(), 1);
  const prompt = model.mock.calls[0].arguments[0];
  assert.match(prompt.fieldContext, /4\. Enter @department/);
  assert.doesNotMatch(JSON.stringify(prompt), /sensitive-material|Unrelated logout|Choose the existing region/);
  assert.deepEqual(result.parameter_values, { 't.department': 'Sample department' });
  assert.deepEqual(result.missing_parameter_details, [{ parameter: 't.region', reason: 'reviewed_fixture_required', step_orders: [2] }]);
  assert.equal(generator.automationDraftWithData(draft, result).steps[1].action.includes('@t.department'), true);
});

test('model-free analysis recognizes prior captured parameters and ignores unused declarations', async () => {
  const draft = { title: 'Read the created record', parameter_values: { unused: '[missing: ignored]', name: '' }, steps: [
    { step_order: 1, action: 'Create @t.name', api_request: { method: 'POST', url: 'https://example.test/orders', captures: [{ parameter: 'r.order_id', path: '$.id' }] } },
    { step_order: 2, action: 'Read @order_id in @t.region', expected_result: 'The record is visible.' },
  ] };
  const result = await generator.prepareCase({ run: run(), node: { data: {} }, user: { id: 'actor-1' },
    access: async () => {}, draft, steps: draft.steps, configured: new Set(), authoredIntentMode: 'inspect' });
  assert.equal(result.source, 'manual_case');
  assert.equal(result.referenced_parameter_count, 3);
  assert.equal(result.model_calls_attempted, 0);
  assert.equal(result.parameter_sources['t.name'].source, 'case');
  assert.deepEqual(result.parameter_sources['r.order_id'], { source: 'prior_step_capture', step_order: 1 });
  // An input the case never supplied is generated for the case, not escalated to a reviewer.
  assert.equal(result.missing_parameter_details, undefined);
  assert.deepEqual(result.parameter_sources['t.region'], { source: 'case_ai_template' });
  assert.deepEqual(result.pending_authored_intents, ['t.region']);
});

test('explicit empty inputs are preserved, and a boundary input is generated deliberately rather than escalated', async t => {
  const prompts = [];
  t.mock.method(synthetic, 'preview', async input => { prompts.push(input.prompt); return { suggestions: [{ value: `Boundary ${'x'.repeat(120)}` }] }; });
  const draft = { title: 'Check required inputs', steps: [
    { step_order: 1, action: 'Leave @t.password blank', expected_result: 'The form displays @t.error_message.' },
    { step_order: 2, action: 'Enter @t.display_name', expected_result: 'The length boundary warning appears.' },
  ] };
  const result = await generator.prepareCase({ run: run(), node: { data: {} }, user: { id: 'actor-1' },
    access: async () => {}, story, packet, draft, steps: draft.steps });
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /display_name/);
  assert.match(prompts[0], /deliberately be invalid, duplicate, too long or too short, or sit on the boundary/);
  assert.equal(result.parameter_values['t.password'], '');
  assert.equal(result.parameter_sources['t.password'].source, 'case_instruction');
  assert.match(result.parameter_values['t.display_name'], /^Boundary x+$/);
  // An expected message cannot be invented: the application decides it.
  assert.deepEqual(result.missing_parameter_details, [{ parameter: 't.error_message', reason: 'reviewed_expectation_required', step_orders: [1] }]);
});

test('an authored AI-data request that the model cannot answer falls back to a safe generated value instead of a review', async t => {
  t.mock.method(synthetic, 'preview', async () => { throw Object.assign(new Error('no model'), { code: 'AI_MODEL_REQUIRED' }); });
  const draft = { title: 'Create a role', parameter_values: { 't.role_name': '{{aiData: a short fictional role name}}' }, steps: [
    { step_order: 1, action: 'Enter @t.role_name', expected_result: 'The role is created.' }] };
  const result = await generator.prepareCase({ run: run(), node: { data: {} }, user: { id: 'actor-1' },
    access: async () => {}, story, packet, draft, steps: draft.steps });
  assert.equal(result.status, 'ready');
  assert.equal(typeof result.parameter_values['t.role_name'], 'string');
  assert.ok(result.parameter_values['t.role_name'].length > 0);
  assert.deepEqual(result.parameter_sources['t.role_name'], { source: 'deterministic_fallback', authored_intent: true });
  assert.equal(result.deterministic_fallbacks.length, 1);
});

test('synthetic preparation preserves authored empty values and reports placeholder credentials as missing', async t => {
  const model = t.mock.method(synthetic, 'preview', async () => { throw new Error('Auth and authored empty values must not be generated.'); });
  const draft = { client_id: 'negative-sign-in', title: 'Sign in with an empty username', parameter_values: { 't.username': '', 't.password': '[missing: reviewed password]' },
    steps: [{ action: 'Sign in using @t.username and @t.password', expected_result: 'The username is required.' }] };
  const result = await generator.prepareCase({ run: run(), node: { data: { testDataSource: 'synthetic' } }, user: { id: 'actor-1' },
    access: async () => {}, story, packet, draft, steps: draft.steps });
  assert.equal(model.mock.callCount(), 0);
  assert.equal(result.status, 'needs_input');
  assert.deepEqual(result.missing_parameters, ['t.password']);
  assert.deepEqual(result.parameter_values, {});
});

test('data preparation uses only connected Automation Engineer environment bindings', async t => {
  const environment = require('@hellotest/testing/backend/services/testEnvironment.service');
  t.mock.method(environment, 'getTestEnvironment', async id => { assert.equal(id, 'connected-env'); return { id, project_id: 'project-1', app_type_id: 'app-1',
    variables: [{ key: 'username', value: 'reviewed-user' }, { key: 'password', value: '', is_secret: true, has_stored_value: true }] }; });
  const model = t.mock.method(synthetic, 'preview', async () => { throw new Error('Selected environment credentials must remain protected references.'); });
  const dataNode = { id: 'data', data: { testDataSource: 'synthetic' } };
  const definition = run([{ id: 'unrelated', data: { kind: 'artifactTask', artifactTask: 'automation-engineer', testEnvironmentId: 'unrelated-env' } },
    { id: 'connected', data: { kind: 'artifactTask', artifactTask: 'automation-engineer', testEnvironmentId: 'connected-env' } }]);
  definition.workflow_snapshot.edges = [{ source: 'data', target: 'connected' }, { source: 'connected', target: 'loop', targetHandle: 'continue' }];
  const draft = { client_id: 'login', title: 'Sign in', parameter_values: { 't.username': '[missing: username]', 't.password': '[missing: password]' },
    steps: [{ action: 'Sign in using @t.username and @t.password', expected_result: 'The dashboard is shown.' }] };
  const result = await generator.prepareCase({ run: definition, node: dataNode, user: { id: 'actor-1' }, access: async () => {}, story, packet, draft, steps: draft.steps });
  assert.equal(model.mock.callCount(), 0);
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.parameter_sources['t.password'], { source: 'automation_node' });
  assert.equal(JSON.stringify(result).includes('reviewed-user'), false);
});

test('synthetic preparation shares a bounded model-call budget and labels fallback values', async t => {
  const model = t.mock.method(synthetic, 'preview', async () => ({ suggestions: [{ value: 'Fictional department' }] }));
  const draft = { client_id: 'many-inputs', title: 'Create a department', parameter_values: {},
    steps: [{ action: 'Enter @t.department_a, @t.department_b, @t.department_c and @t.department_d', expected_result: 'The form is saved.' }] };
  const result = await generator.prepareCase({ run: run(), node: { data: { testDataSource: 'synthetic', aiConfiguration: { agent_execution: { max_model_calls: 2 } } } },
    user: { id: 'actor-1' }, access: async () => {}, story, packet, draft, steps: draft.steps });
  assert.equal(model.mock.callCount(), 2);
  assert.equal(result.model_calls_attempted, 2);
  assert.equal(result.deterministic_fallbacks.length, 2);
  assert.ok(result.deterministic_fallbacks.every(item => /budget/.test(item.reason)));
  assert.equal(Object.keys(result.parameter_values).length, 4);
});

test('data preparation avoids repeated provider failures and rejects returned generator directives as synthetic samples', async t => {
  const seen = [];
  t.mock.method(synthetic, 'preview', async ({ fieldContext }) => {
    seen.push(fieldContext);
    if (seen.length === 1) return { suggestions: [{ value: '{{aiData:run another generation}}' }] };
    throw Object.assign(new Error('Provider did not complete the assessment.'), { code: 'AI_ASSESSMENT_FAILED', statusCode: 502 });
  });
  const draft = { title: 'Create departments', steps: [
    { action: 'Enter @t.department_a, @t.department_b and @t.department_c', expected_result: 'The form is saved.' }
  ] };
  const result = await generator.prepareCase({ run: run(), node: { data: {} }, user: { id: 'actor-1' }, access: async () => {}, story, draft, steps: draft.steps });
  assert.equal(result.status, 'ready');
  assert.equal(seen.length, 2);
  assert.equal(result.model_calls_attempted, 2);
  assert.equal(result.deterministic_fallbacks.length, 3);
  assert.match(result.deterministic_fallbacks.at(-1).reason, /unavailable earlier/);
  assert.doesNotMatch(JSON.stringify(result), /run another generation/);
});

test('cancelled or denied data generation cannot become fallback success or dispatch later parameters', async t => {
  const controller = new AbortController();
  const model = t.mock.method(synthetic, 'preview', async input => { assert.equal(input.signal, controller.signal); controller.abort(); return { suggestions: [{ value: 'Late value' }] }; });
  const draft = { client_id: 'cancel', title: 'Create a department', parameter_values: {},
    steps: [{ action: 'Enter @t.department_a and @t.department_b', expected_result: 'The form is saved.' }] };
  const input = { run: run(), node: { data: { testDataSource: 'synthetic' } }, user: { id: 'actor-1' }, access: async () => {}, story, packet, draft, steps: draft.steps };
  await assert.rejects(generator.prepareCase({ ...input, signal: controller.signal }), { statusCode: 499 });
  assert.equal(model.mock.callCount(), 1);
  model.mock.restore();
  t.mock.method(synthetic, 'preview', async () => { throw Object.assign(new Error('Access revoked'), { statusCode: 403 }); });
  await assert.rejects(generator.prepareCase(input), { statusCode: 403 });
});

test('parameter limits reject the complete case instead of silently preparing a prefix', async () => {
  const steps = [{ action: Array.from({ length: 101 }, (_, index) => `@t.field_${index}`).join(' '), expected_result: 'All configured inputs are present.' }];
  assert.throws(() => generator.caseParameterReferences({ parameter_values: {} }, steps), { code: 'TEST_DATA_PARAMETER_LIMIT' });
});

test('selected environment metadata supplies missing matching parameters without copying stored values or legacy credentials', async t => {
  const environment = require('@hellotest/testing/backend/services/testEnvironment.service');
  t.mock.method(environment, 'getTestEnvironment', async id => ({ id, project_id: 'project-1', app_type_id: 'app-1', base_url: 'https://app.example.test/',
    variables: [{ key: 'username', value: 'environment-user' }, { key: 'password', value: '', is_secret: true, has_stored_value: true },
      { key: 'unconfigured_secret', value: '', is_secret: true, has_stored_value: false }] }));
  const inputs = await automationInputs.resolveNodeInputs({ run: run(), node: { data: { testEnvironmentId: 'env', automationCredentialId: 'legacy-credential' } },
    user: { id: 'actor-1' }, access: async () => {} });
  assert.equal(inputs.credentialId, null);
  assert.deepEqual(inputs.environmentParameterNames, ['r.username', 'r.password']);
  const draft = { parameter_values: { username: 'case-user', password: '[missing: protected password]' } };
  const supplied = automationInputs.caseInputs(draft, [{ action: 'Enter @t.username and @t.password', expected_result: 'The dashboard is shown.' }], inputs);
  assert.equal(supplied.draft.parameter_values.username, 'case-user');
  assert.equal(supplied.publicInputs.parameter_values['t.username'], 'case-user');
  assert.equal(supplied.draft.parameter_values.password, undefined);
  assert.match(supplied.draft.steps[0].action, /@t.username and @r.password/);
  assert.equal(supplied.publicInputs.parameter_values['t.password'], undefined);
  assert.deepEqual(supplied.publicInputs.test_environment_parameter_bindings, { 't.password': 'r.password' });
  assert.equal(supplied.draft.test_data_options.test_environment_id, 'env');
  assert.deepEqual(supplied.availableParameterNames, ['r.username', 'r.password']);
  assert.equal(JSON.stringify(supplied.draft).includes('environment-user'), false);
});

test('node test data fills empty case bindings alongside a selected environment', async t => {
  const environment = require('@hellotest/testing/backend/services/testEnvironment.service');
  t.mock.method(environment, 'getTestEnvironment', async id => ({ id, project_id: 'project-1', app_type_id: 'app-1',
    base_url: 'https://app.example.test/', variables: [
      { key: 'region', value: 'environment-region' },
      { key: 'password', value: '', is_secret: true, has_stored_value: true },
    ] }));
  const node = { data: { testEnvironmentId: 'env', automationData: {
    region: 'node-region', department: 'node-department', 'r.region': 'must-not-override-environment', password: '@r.password',
  } } };
  const permissions = [];
  const input = { run: run(), node, user: { id: 'actor-1' }, access: async (_user, _project, keys) => permissions.push(...keys) };
  const resolved = await automationInputs.resolveNodeInputs(input);
  assert.deepEqual(permissions, ['data.view', 'environment.view']);
  assert.deepEqual(resolved.values, { 't.region': 'node-region', 't.department': 'node-department' });
  const supplied = automationInputs.caseInputs({ parameter_values: { region: '[required: test region]', department: '' } }, [
    { action: 'Select @t.region, fill @t.department and enter @t.password', expected_result: 'The form is ready.' },
  ], resolved);
  assert.deepEqual(supplied.publicInputs.parameter_values, { 't.region': 'node-region', 't.department': '' });
  assert.deepEqual(supplied.draft.parameter_values, { 't.region': 'node-region', department: '' });
  assert.match(supplied.draft.steps[0].action, /@r.password/);
  assert.doesNotMatch(JSON.stringify({ draft: supplied.draft, values: supplied.runtimeValues }), /environment-region|must-not-override-environment|node-department/);
  await assert.rejects(automationInputs.resolveNodeInputs({ ...input, access: async (_user, _project, [permission]) => {
    if (permission === 'data.view') throw Object.assign(new Error('Test data is unavailable'), { statusCode: 403 });
  } }), { statusCode: 403 });
});

test('source binding rewrites authored references once while all parameter values remain literal', () => {
  const draft = { parameter_values: { 't.password': '[missing: auth]', 't.note': '@t.password' },
    gherkin_document: 'Feature: Sign in\nScenario: Login\nWhen enter @t.password\nThen the session is ready' };
  const steps = [{ action: 'Fill @t.password, preserve user@t.password and use params["t.password"]', expected_result: 'The session is ready',
    api_request: { body: { password: '@t.password', note: 'literal marker example' } } }];
  const result = automationInputs.bindDraftParameters(draft, steps, { 't.password': 'r.password' });
  assert.equal(result.parameter_values['t.note'], '@t.password');
  assert.equal(result.parameter_values['t.password'], undefined);
  assert.equal(result.steps[0].action, 'Fill @r.password, preserve user@t.password and use params["r.password"]');
  assert.equal(result.steps[0].api_request.body.password, '@r.password');
  assert.match(result.gherkin_document, /enter @r.password/);
  assert.match(draft.gherkin_document, /enter @t.password/);
});

const isoIn = days => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

test('a Sprint case gets a start before its end, both in the future, accepted from the model without a fallback', async t => {
  const asked = [];
  const model = t.mock.method(synthetic, 'preview', async request => {
    const context = JSON.parse(request.additionalContext);
    asked.push(context);
    return { suggestions: [{ value: context.date_rules?.some(rule => /after the start date/.test(rule)) ? isoIn(28) : isoIn(14) }] };
  });
  const draft = { client_id: 'sprint-dates', title: 'Create a Sprint with valid dates',
    parameter_values: { 't.end_date': '[Required: Test Data]', 't.start_date': '[Required: Test Data]' },
    steps: [{ action: 'Enter sprint dates on the form: Start Date = @t.start_date; End Date = @t.end_date.', expected_result: 'The form accepts both dates.' }] };
  const result = await generator.prepareCase({ run: sprintV9(), node: { data: {} }, user: { id: 'actor-1' }, access: async () => {}, story, draft, steps: draft.steps });
  assert.equal(model.mock.callCount(), 2);
  assert.match(asked[0].input_to_fill, /start_date/, 'the start is prepared first even though the case lists the end first');
  assert.ok(asked[1].date_rules.some(rule => rule.includes(result.parameter_values['t.start_date'])), 'the end is asked to follow the actual start');
  assert.equal(asked[0].today, isoIn(0));
  assert.equal(result.parameter_values['t.start_date'], isoIn(14));
  assert.equal(result.parameter_values['t.end_date'], isoIn(28));
  assert.equal(result.deterministic_fallbacks, undefined, 'a well-formed date is accepted, not mistaken for a phone number');
});

test('a refused or impossible date falls back to a coherent pair, never the same past date twice', async t => {
  t.mock.method(synthetic, 'preview', async () => ({ suggestions: [{ value: '2026-02-06' }] }));
  const draft = { client_id: 'sprint-dates-2', title: 'Create a Sprint with valid dates',
    parameter_values: { 't.end_date': '[Required: Test Data]', 't.start_date': '[Required: Test Data]' },
    steps: [{ action: 'Enter sprint dates on the form: Start Date = @t.start_date; End Date = @t.end_date.', expected_result: 'The form accepts both dates.' }] };
  const result = await generator.prepareCase({ run: sprintV9(), node: { data: {} }, user: { id: 'actor-1' }, access: async () => {}, story, draft, steps: draft.steps });
  const start = result.parameter_values['t.start_date'], end = result.parameter_values['t.end_date'];
  assert.ok(start > isoIn(-1), `the start ${start} is not in the past`);
  assert.ok(end > start, `the end ${end} follows the start ${start}`);
  assert.equal(result.status, 'ready');
});

test('a provider refusal of one value does not stop later inputs from asking the model', async t => {
  let calls = 0;
  t.mock.method(synthetic, 'preview', async request => {
    calls += 1;
    if (calls === 1) throw Object.assign(new Error('The model output did not pass synthetic-data safety and count validation.'), { code: 'AI_SAMPLE_REJECTED', statusCode: 422 });
    const context = JSON.parse(request.additionalContext);
    return { suggestions: [{ value: context.input_type === 'city' ? 'Leeds' : 'Northwind Logistics' }] };
  });
  const draft = { client_id: 'place', title: 'Register a supplier', parameter_values: {},
    steps: [{ action: 'Enter @t.city and @t.company_name.', expected_result: 'The supplier is saved.' }] };
  const result = await generator.prepareCase({ run: sprintV9(), node: { data: {} }, user: { id: 'actor-1' }, access: async () => {}, story, draft, steps: draft.steps });
  assert.equal(calls, 2);
  assert.equal(result.parameter_sources['t.city'].source, 'deterministic_fallback');
  assert.equal(result.parameter_sources['t.company_name'].source, 'llm');
  assert.equal(result.parameter_values['t.company_name'], 'Northwind Logistics');
  assert.match(result.parameter_values['t.city'], /^[A-Z][a-z]+$/, 'the fallback is a real place name');
});
