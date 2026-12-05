const test = require('node:test');
const assert = require('node:assert/strict');
const runtime = require('../../backend/services/agenticWorkflowExecution.service');
const tasks = require('../../backend/workflows/artifactTasks');
const registry = require('../../backend/agents/agentRegistry.service');
const permissions = require('@hellotest/platform/backend/services/permission.service');
const flags = require('@hellotest/platform/backend/services/featureFlag.service');
const user = { id: 'readiness-user' };
const graph = () => {
  const nodes = [{ id: 'start', data: { kind: 'trigger' } },
    ...['story-assurance', 'test-case-generation', 'test-case-assurance', 'automation-engineer'].map(task => ({ id: task, data: { kind: 'artifactTask', artifactTask: task, timeoutMs: 1800000 } })),
    { id: 'output', data: { kind: 'output' } }];
  return { id: 'native-workflow', project_id: 'project', app_type_id: 'app', trigger_kind: 'manual', nodes, edges: nodes.slice(1).map((node, index) => ({ source: nodes[index].id, target: node.id })) };
};
test('persisted PostgreSQL workflow timestamps form valid revision-pinned native AI scopes', async () => {
  const configuration = require('../../backend/workflows/nodeAiConfiguration');
  const execution = require('@hellotest/platform/backend/src/utils/aiExecutionConfiguration');
  const node = graph().nodes[1];
  const timestamp = new Date('2026-10-31T12:15:00Z');
  await configuration.runNode(node, { revision: timestamp }, async () => {
    assert.equal(execution.current().revision, timestamp.toISOString());
    assert.equal(execution.current().feature_id, tasks.taskUsageKey('story-assurance'));
  });
  assert.equal(execution.current(), null, 'Node configuration is scoped to its own execution');
});
function allow(t) {
  t.mock.method(permissions, 'hasPermission', async () => true);
  t.mock.method(flags, 'areEnabled', async () => true);
}
function browserAvailable(t) {
  t.mock.method(require('@hellotest/platform/backend/public/applicationAccess'),'getAppType',async()=>({project_id:'project',kind:'web'}));
  return t.mock.method(require('@hellotest/automation/build'),'preflightAutomationBrowser',async()=>({status:'ready'}));
}

test('Sprint intake recovers a transient readiness read and rejects a subsequently empty Sprint', async t => {
  allow(t);
  const { preflightWorkspaceSprintStories, readWorkspaceSprintStories } = require('../../backend/workflows/sprintPipeline');
  const sprints = require('@hellotest/manual/backend/services/requirementIteration.service');
  const catalog = require('@hellotest/manual/backend/services/requirementCatalog.service');
  const stories = require('@hellotest/manual/backend/services/requirement.service');
  t.mock.method(sprints, 'getIterationSummary', async () => ({ id: 'sprint', project_id: 'project' }));
  let countAttempts = 0;
  t.mock.method(catalog, 'count', async () => {
    if (++countAttempts === 1) throw Object.assign(new Error('Temporary PostgreSQL connection interruption.'), { code: '08006' });
    return 1;
  });
  const warnings = [], workflow = graph(), input = { sprint_id: 'sprint' };
  await preflightWorkspaceSprintStories({ workflow, user, payload: input, hasInput: true, warnOnce: message => warnings.push(message) });
  assert.equal(countAttempts, 2);
  assert.match(warnings[0], /contains 1 Story/);
  t.mock.method(stories, 'getRequirementsPage', async () => ({ is_last: true, items: [] }));
  await assert.rejects(readWorkspaceSprintStories({ run: { project_id: 'project', workflow_snapshot: workflow, input_payload: input }, user }),
    { statusCode: 422, message: 'This Sprint has no Stories. Add a Story to the Sprint or select another Sprint.' });
});

test('native readiness resolves the exact feature defaults with trigger and node model precedence', async t => {
  allow(t);
  const calls = [];
  t.mock.method(registry, 'resolveModel', async (...args) => { calls.push(args); return { id: args[2] || args[3] }; });
  const workflow = graph(); workflow.nodes[2].data.llmIntegrationId = 'node-model';
  const report = await runtime.checkReadiness(workflow, '', user, { sprint_id: 'sprint', integration_id: 'trigger-model' });
  assert.equal(report.ready, true);
  assert.deepEqual(calls.map(call => call.slice(2)), [
    ['trigger-model', tasks.taskUsageKey('story-assurance')],
    ['node-model', tasks.taskUsageKey('test-case-generation')],
    ['trigger-model', tasks.taskUsageKey('test-case-assurance')],
    ['trigger-model', tasks.taskUsageKey('automation-engineer')],
  ]);
  calls.length = 0;
  await runtime.checkReadiness(graph(), '', user, { sprint_id: 'sprint' });
  assert.ok(calls.every(call => call[2] === undefined && call[3].startsWith('ai.')));
});

test('Automation Engineer readiness checks its Test Environment against the workflow application', async t => {
  allow(t);
  const browser=browserAvailable(t);
  t.mock.method(registry, 'resolveModel', async () => ({ id: 'model' }));
  const environments = require('@hellotest/testing/backend/services/testEnvironment.service');
  let appTypeId = 'app';
  t.mock.method(environments, 'getTestEnvironment', async id => ({ id, project_id: 'project', app_type_id: appTypeId, base_url: 'https://fixture.example.test/', variables: [] }));
  const workflow = graph(); workflow.nodes.find(item => item.id === 'automation-engineer').data.testEnvironmentId = 'selected-environment';
  assert.equal((await runtime.checkReadiness(workflow, '', user, { sprint_id: 'sprint' })).ready, true);
  assert.equal(browser.mock.callCount(),1);
  assert.equal(browser.mock.calls[0].arguments[0].startUrl,'https://fixture.example.test/');
  appTypeId = 'another-app';
  const report = await runtime.checkReadiness(workflow, '', user, { sprint_id: 'sprint' });
  assert.equal(report.ready, false);
  assert.ok(report.blockers.some(item => item.node_id === 'automation-engineer' && /project and application/.test(item.message)));
  assert.equal(browser.mock.callCount(),1);
});

test('Sprint case assurance learns downstream input availability without receiving configuration values', async t => {
  const { caseAssuranceInputs, resolveCaseNodeInputs } = require('../../backend/workflows/automationNodeInputs');
  const definition = graph();
  const node = definition.nodes.find(item => item.id === 'test-case-assurance');
  const build = definition.nodes.find(item => item.id === 'automation-engineer');
  const run = { project_id: 'project', app_type_id: 'app', input_payload: {}, workflow_snapshot: {
    ...definition, settings: { template_id: 'sprint-automator' }
  } };
  const input = { run, node, user, access: async (_actor, project, codes) => {
    assert.equal(project, 'project');
    assert.deepEqual(codes, ['environment.view']);
  }, story: {}, steps: [{ action: 'Sign in with @t.email and @r.password.' }] };

  build.data.automationStartUrl = 'https://fixture.example.test/';
  assert.deepEqual(await caseAssuranceInputs(input), {
    web_start_url: 'configured', environment: 'not_selected', configured_environment_parameters: []
  });
  build.data.testEnvironmentId = 'env';
  let projectId = 'project';
  let baseUrl = 'https://another.example.test/';
  const environment = t.mock.method(require('@hellotest/testing/backend/services/testEnvironment.service'), 'getTestEnvironment', async () => ({
    project_id: projectId, app_type_id: 'app', base_url: baseUrl,
    variables: [{ key: 'email', value: 'fixture@example.test' }, { key: 'password', is_secret: true, has_stored_value: true },
      { key: 'unrelated', value: 'excluded' }]
  }));
  assert.deepEqual(await caseAssuranceInputs(input), {
    web_start_url: 'configured', environment: 'available', configured_environment_parameters: ['r.password', 't.email']
  });
  build.data.automationStartUrl = 'fixture.example.test';
  assert.deepEqual(await caseAssuranceInputs(input), {
    web_start_url: 'invalid', environment: 'available', configured_environment_parameters: ['r.password', 't.email']
  });
  await assert.rejects(resolveCaseNodeInputs({ ...input, node: build }), { code: 'AUTOMATION_START_URL_INVALID' });
  build.data.automationStartUrl = 'https://fixture.example.test/';
  baseUrl = 'https://fixture.example.test/?token=hidden';
  assert.deepEqual(await caseAssuranceInputs(input), {
    web_start_url: 'invalid', environment: 'available', configured_environment_parameters: ['r.password', 't.email']
  });
  await assert.rejects(resolveCaseNodeInputs({ ...input, node: build }), { code: 'AUTOMATION_START_URL_INVALID' });
  projectId = 'unrelated-project';
  assert.deepEqual(await caseAssuranceInputs(input), { environment: 'unavailable', web_start_url: 'unavailable' });
  definition.edges.find(edge => edge.source === node.id).targetHandle = 'continue';
  assert.equal(await caseAssuranceInputs(input), undefined);
  assert.equal(environment.mock.callCount(), 5);
});

test('Sprint v9 assurance inspects the exact connected data plan without preparing or exposing values', async t => {
  const { caseAssuranceInputs } = require('../../backend/workflows/automationNodeInputs');
  const definition = graph();
  definition.settings = { template_id: 'sprint-automator', template_version: 9 };
  const node = definition.nodes.find(item => item.id === 'test-case-assurance');
  const build = definition.nodes.find(item => item.id === 'automation-engineer');
  const data = { id: 'prepare', data: { kind: 'artifactTask', artifactTask: 'test-data-generator', testDataSource: 'dataset', testDataSetId: 'selected-fixture' } };
  definition.nodes.push(data);
  definition.edges.find(edge => edge.source === node.id).target = data.id;
  definition.edges.push({ source: data.id, target: build.id });
  build.data.testEnvironmentId = 'linked-env';
  const envs = require('@hellotest/testing/backend/services/testEnvironment.service');
  const sets = require('@hellotest/testing/backend/services/testDataSet.service');
  t.mock.method(envs, 'getTestEnvironment', async () => ({ project_id: 'project', app_type_id: 'app', base_url: 'https://fixture.example.test/',
    variables: [{ key: 'username', value: 'PRIVATE_USERNAME' }, { key: 'password', is_secret: true, has_stored_value: true }] }));
  let dataProject = 'project', mayView = true;
  const dataset = t.mock.method(sets, 'getTestDataSet', async id => ({ id, project_id: dataProject, app_type_id: 'app', mode: 'table',
    name: 'PRIVATE_DATASET_NAME', updated_at: '2026-12-04T00:00:00Z', rows: [
      { user_email: 'PRIVATE_EMAIL_PREFIX-{{randomString:12}}@example.invalid', full_name: 'PRIVATE_DISPLAY_NAME',
        password: 'PRIVATE_BAD_PASSWORD', partially_set: 'PRIVATE_PARTIAL_VALUE' },
      { user_email: 'SECOND_PRIVATE_PREFIX-{{randomString:12}}@example.invalid', full_name: 'PRIVATE_SECOND_NAME',
        password: 'PRIVATE_BAD_PASSWORD', partially_set: '[Required: Test Data]' }
    ] }));
  const model = t.mock.method(require('@hellotest/ai/services/aiTestDataGeneration'), 'preview', () => { throw new Error('Assurance must not prepare synthetic values'); });
  const steps = [{ action: 'Sign in with @r.username and @r.password.' },
    { action: 'Enter @t.user_email and enter @t.full_name to create a new user.' },
    { action: 'Look up the existing user @t.existing_user_id.' },
    { action: 'Enter @t.partially_set.' }, { action: 'Type @t.description for the new user.' },
    { action: 'Check that @t.user_email appears in the new User Details.' }];
  const args = { node, user, steps, draft: { title: 'Create a user', parameter_values: { user_email: '[Required: Test Data]' } },
    run: { project_id: 'project', app_type_id: 'app', workflow_snapshot: definition }, access: async (_user, project, codes) => {
      assert.equal(project, 'project');
      if (!mayView && codes.includes('data.view')) throw Object.assign(new Error('Permission required: data.view'), { statusCode: 403 });
    } };
  const available = await caseAssuranceInputs(args);
  assert.deepEqual(available.configured_environment_parameters, ['r.password', 'r.username']);
  assert.equal(available.test_data_plan.source, 'dataset');
  const bindings = Object.fromEntries(available.test_data_plan.bindings.map(item => [item.parameter, item]));
  assert.deepEqual(bindings['t.user_email'], { parameter: 't.user_email', source: 'test_data_set', generator: 'fresh_sample', step_orders: [2, 6] });
  assert.equal(bindings['r.password'].source, 'test_environment');
  assert.equal(bindings['t.full_name'].source, 'test_data_set');
  assert.equal(bindings['t.full_name'].generator, undefined);
  assert.equal(bindings['t.existing_user_id'].missing_reason, 'reviewed_fixture_required');
  assert.equal(bindings['t.partially_set'].missing_reason, 'dataset_binding_missing');
  assert.equal(bindings['t.description'].source, 'pending_synthetic');
  assert.doesNotMatch(JSON.stringify(available), /PRIVATE_|randomString|selected-fixture|2026-12-04/);
  assert.deepEqual(dataset.mock.calls[0].arguments, ['selected-fixture']);
  dataProject = 'foreign-project';
  assert.deepEqual((await caseAssuranceInputs(args)).test_data_plan, { status: 'unavailable' });
  dataProject = 'project'; mayView = false;
  assert.deepEqual((await caseAssuranceInputs(args)).test_data_plan, { status: 'unavailable' });
  assert.equal(dataset.mock.callCount(), 2, 'Denied data permission must prevent reading the dataset');
  assert.equal(model.mock.callCount(), 0);
});

test('API Automation Agent checks environment scope without starting browser or checking browser run permission', async t => {
  allow(t);
  const browser = browserAvailable(t);
  t.mock.method(registry, 'resolveModel', async () => ({ id: 'model' }));
  t.mock.method(permissions, 'hasPermission', async (_user, code) => code !== 'run.create');
  const environment = t.mock.method(require('@hellotest/testing/backend/services/testEnvironment.service'), 'getTestEnvironment', async id => ({
    id, project_id: 'project', app_type_id: 'app', base_url: 'https://api.example.test/', variables: []
  }));
  const workflow = graph();
  Object.assign(workflow.nodes.find(item => item.id === 'automation-engineer').data, { testEnvironmentId: 'env',
    automationRuntime: 'api', automationBrowserMode: 'perform_steps', automationVerificationMode: 'verify' });
  const report = await runtime.checkReadiness(workflow, '', user, { sprint_id: 'sprint' });
  assert.equal(report.ready, true);
  assert.equal(environment.mock.callCount(), 1);
  assert.equal(browser.mock.callCount(), 0);
});

test('invalid native input fails before model resolution and input changes cannot reuse readiness', async t => {
  allow(t);
  const model = t.mock.method(registry, 'resolveModel', async () => ({ id: 'model' }));
  for (const input of [{}, { sprint_id: 'sprint', max_cases_per_story: 11 }, { sprint_id: 'sprint', project_id: 'foreign' }, [], null]) {
    const report = await runtime.checkReadiness(graph(), '', user, input);
    assert.equal(report.ready, false);
    assert.ok(report.blockers.some(item => item.node_id === 'start' && item.message));
  }
  assert.equal(model.mock.callCount(), 0);
  assert.equal((await runtime.checkReadiness(graph(), '', user, { sprint_id: 'sprint', max_cases_per_story: 1 })).ready, true);
});

test('invalid supplied native model selectors stop before model resolution rather than choosing a fallback',async t=>{
  allow(t);
  const model=t.mock.method(registry,'resolveModel',async()=>({id:'model'}));
  for(const integration of [false,true,0,{},[],['model'],null,'',' model','model\n','x'.repeat(256)]){
    const report=await runtime.checkReadiness(graph(),'',user,{sprint_id:'sprint',integration_id:integration});
    assert.equal(report.ready,false,JSON.stringify(integration));
    assert.ok(report.blockers.some(item=>item.node_id==='start'&&/integration_id/.test(item.message)));
  }
  assert.equal(model.mock.callCount(),0);
  assert.equal((await runtime.checkReadiness(graph(),'',user,{sprint_id:'sprint',integration_id:'selected-model'})).ready,true);
  assert.ok(model.mock.calls.every(call=>call.arguments[2]==='selected-model'));
});

test('Sprint API-only workflows use the same strict Sprint ID without requiring app or generation settings',async t=>{
  allow(t);
  const connections=require('../../backend/workflows/connections');
  let resolves=0,calls=0;
  t.mock.method(connections,'resolve',async()=>{resolves++;return{connection:{methods:['GET']},url:new URL('https://example.test/api')};});
  t.mock.method(connections._internals,'authHeaders',()=>({}));
  t.mock.method(connections,'callHttp',async()=>{calls++;return{status:200,data:{items:[],total:0}};});
  const nodes=[{id:'start',data:{kind:'trigger'}},{id:'stories',data:{kind:'apiTool',apiResource:'sprintStories',connectionId:'managed-http',apiMethod:'GET'}},{id:'output',data:{kind:'output'}}];
  const definition={id:'api-only',project_id:'project',nodes,edges:[{source:'start',target:'stories'},{source:'stories',target:'output'}]};
  for(const sprint of [false,1,{},[],['sprint'],' sprint','sprint\n','x'.repeat(256)]){
    const report=await runtime.checkReadiness(definition,'',user,{sprint_id:sprint});
    assert.equal(report.ready,false,JSON.stringify(sprint));assert.ok(report.blockers.some(item=>/sprint_id/.test(item.message)));
    await assert.rejects(require('../../backend/workflows/nodeOperations').execute({run:{project_id:'project',input_payload:{sprint_id:sprint}},node:nodes[1],sources:[],user}),/sprint_id/);
  }
  assert.equal(resolves,0);assert.equal(calls,0);
  assert.equal((await runtime.checkReadiness(definition,'',user,{sprint_id:'sprint',max_cases_per_story:false})).ready,true,'Unrelated generation settings do not affect an API-only read');
  const result=await require('../../backend/workflows/nodeOperations').execute({run:{project_id:'project',input_payload:{sprint_id:'sprint',max_cases_per_story:false}},node:nodes[1],sources:[],user});
  assert.deepEqual(result.data.items,[]);assert.equal(calls,1);
});

test('unconfigured feature model and denied native capability produce specific blockers', async t => {
  allow(t);
  t.mock.method(registry, 'resolveModel', async (_project, _user, _model, usage) => {
    if (usage === tasks.taskUsageKey('test-case-generation')) throw new Error('Configure the Test Case design model.');
    return { id: 'model' };
  });
  let report = await runtime.checkReadiness(graph(), '', user, { sprint_id: 'sprint' });
  assert.equal(report.ready, false);
  assert.ok(report.blockers.some(item => item.node_id === 'test-case-generation' && /design model/.test(item.message)));
  t.mock.method(permissions, 'hasPermission', async (_user, code) => code !== 'automation.build');
  report = await runtime.checkReadiness(graph(), '', user, { sprint_id: 'sprint' });
  assert.ok(report.blockers.some(item => item.node_id === 'automation-engineer' && /automation.build/.test(item.message)));
});

test('automatic publication checks Library write grants before any native task starts', async t => {
  allow(t);
  t.mock.method(registry, 'resolveModel', async () => ({id:'model'}));
  t.mock.method(permissions, 'hasPermission', async (_user, code) => !['testcase.create', 'automation.view'].includes(code));
  const workflow = graph();
  workflow.settings = {template_id:'sprint-automator',library_publication_mode:'automatic'};
  const report = await runtime.checkReadiness(workflow,'',user,{sprint_id:'sprint'});
  assert.equal(report.ready,false);
  assert.ok(report.blockers.some(item=>item.node_id==='test-case-generation'&&/testcase.create/.test(item.message)));
  assert.ok(report.blockers.some(item=>item.node_id==='automation-engineer'&&/testcase.create/.test(item.message)));
  workflow.settings.library_publication_mode='manual';
  assert.equal((await runtime.checkReadiness(workflow,'',user,{sprint_id:'sprint'})).ready,true);
});

test('automatic environment publication checks data metadata permission before generation starts', async t => {
  allow(t);
  browserAvailable(t);
  t.mock.method(registry, 'resolveModel', async () => ({ id: 'model' }));
  t.mock.method(permissions, 'hasPermission', async (_user, code) => code !== 'data.view');
  t.mock.method(require('@hellotest/testing/backend/services/testEnvironment.service'), 'getTestEnvironment', async id => ({ id,
    project_id: 'project', app_type_id: 'app', base_url: 'https://fixture.example.test/', variables: [] }));
  const workflow = graph();
  workflow.settings = { template_id: 'sprint-automator', library_publication_mode: 'automatic' };
  workflow.nodes.find(node => node.id === 'automation-engineer').data.testEnvironmentId = 'environment';
  const report = await runtime.checkReadiness(workflow, '', user, { sprint_id: 'sprint' });
  assert.equal(report.ready, false);
  assert.ok(report.blockers.some(item => item.node_id === 'automation-engineer' && /data.view/.test(item.message)));
  workflow.settings.library_publication_mode = 'manual';
  assert.equal((await runtime.checkReadiness(workflow, '', user, { sprint_id: 'sprint' })).ready, true,
    'Environment inspection remains independently authorized by environment.view; saving its default metadata additionally requires data.view.');
});
