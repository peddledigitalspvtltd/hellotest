const test = require('node:test');
const assert = require('node:assert/strict');
const tasks = require('../../../agentic/backend/workflows/artifactTasks');
const permission = require('../services/permission.service');
const flags = require('../services/featureFlag.service');
const stories = require('../../../manual/backend/services/requirement.service');
const design = require('../../../manual/backend/services/requirementDesign.service');
const assurance = require('../../../ai/backend/services/artifactAssurance.service');
const nativeReviewArtifact = assurance.reviewArtifact;
const automation = require('../../../automation/backend/services/aiAutomationBuilder.service');
const story = { id: 'story-a', project_id: 'project', iteration_id: 'sprint', revision: 2, title: 'Read invoice', description: 'Read a saved invoice.', acceptance_criteria: ['The response status equals 200 and amount equals the saved invoice.'] };
const draft = () => ({ client_id: 'draft-1', title: 'Read the saved invoice', description: 'Read invoice one and compare its saved amount.', priority: 2, test_case_type: 'functional', authoring_mode: 'structured', requirement_ids: [story.id], parameter_values: {}, steps: [{action:'GET https://invoices.example/invoices/one',expected_result:'Response status equals 200 and amount equals 10',step_type:'api'}] });
const ready = () => ({status:'ready',summary:'The reviewed fixture and expected behavior supply the automation inputs.',evidence_refs:[`requirement:${story.id}`],missing_context:[]});
const review = summary => ({ assurance_review: { summary, dimensions: [], insights: [], limitations: [], automation_readiness:ready() }, verification: {status:'passed'}, generation_mode:'hybrid' });
function setup(t) {
  t.mock.method(permission, 'hasPermission', async () => true);
  t.mock.method(flags, 'areEnabled', async () => true);
  t.mock.method(stories, 'getRequirement', async () => structuredClone(story));
  t.mock.method(require('../public/applicationAccess'), 'getAppType', async () => ({id:'app',project_id:'project',type:'api'}));
}
const run = () => ({id:'workflow-run',project_id:'project',app_type_id:'app',input_payload:{sprint_id:'sprint',integration_id:'trigger-model',generation_instructions:'Trigger case objective'}});
const packet = () => ({story_id:story.id,story_revision:tasks.revision(story)});
const execute = async (task, input, {controller=new AbortController(),data={},onProgress=async()=>{}}={}) => (await tasks.execute({run:run(),node:{id:task,data:{artifactTask:task,...data}},user:{id:'actor'},sources:[],signal:controller.signal,onProgress,context:{input}})).__workflow_result.context;

test('default case assurance guidance assigns only the selected case to each model invocation',()=>{
 const defaults=require('../../../agentic/shared/workflowNativeTasks.json')['test-case-assurance'];
 assert.match(defaults.task,/single Test Case supplied in this model invocation/);
 assert.match(defaults.instructions,/one complete assessment object for only the supplied case/);
 assert.match(defaults.instructions,/workflow runtime owns iteration/);
 assert.match(defaults.instructions,/do not return a case collection or a results wrapper/);
});

test('case assurance exposes its exact case collection to the nested Test Case loop',()=>{
 const cases=[draft()];
 const row=tasks._internals.taskResult('test-case-assurance',{story_id:story.id,story_revision:'revision-1',story,cases,case_assurance:[]});
 assert.deepEqual(row.cases,cases);
});

test('case-scoped Automation Engineer reports incomplete assurance as input and does not generate or fail the case',async t=>{
 setup(t);
 const current=draft();
 const source={...packet(),story,cases:[current],case_assurance:[{client_id:current.client_id,case_fingerprint:tasks.fingerprint(current),verification:{status:'needs_input'},failure:{code:'AI_OUTPUT_SCHEMA_VIOLATION',message:'Review the incomplete Test Case assessment.'}}]};
 const build=t.mock.method(automation,'previewAutomationDraft',async()=>{throw new Error('Incomplete assurance must not dispatch an automation model call.');});
 const caseRun={...run(),loop_owner:'each-test-case',iteration_index:0,loop_item:current,iteration_path:['each-story',0,'each-test-case',0]};
 const result=await tasks.execute({run:caseRun,node:{id:'automation',data:{artifactTask:'automation-engineer'}},user:{id:'actor'},sources:[],signal:new AbortController().signal,context:{input:[source],item:current},onProgress:async()=>{}});
 const output=result.__workflow_result.output;
 assert.equal(output.outcome,'automation_input_required');
 assert.equal(output.verification.status,'needs_input');
 assert.equal(output.data[0].automation[0],null);
 assert.equal(output.data[0].automation_failures.length,0);
 assert.equal(output.data[0].automation_input_required[0].code,'AI_OUTPUT_SCHEMA_VIOLATION');
 assert.equal(build.mock.callCount(),0);
});

test('connected Sprint drafts from the pinned Story when advisory assurance times out', async t => {
  setup(t);
  const pipeline = { ...run(), workflow_snapshot: { settings: { template_id: 'sprint-automator', template_version: 8 } } };
  const timeout = Object.assign(new Error('Provider response was unavailable'), {
    code: 'LLM_TIMEOUT', statusCode: 504, upstreamStatusCode: 504, effect_dispatched: false
  });
  let readAttempts = 0;
  const storyReads = t.mock.method(stories, 'getRequirement', async () => {
    if (++readAttempts === 1) throw Object.assign(new Error('Temporary database connection shortage'), { code: '53300' });
    return structuredClone(story);
  });
  const assuranceCall = t.mock.method(assurance, 'reviewArtifact', async () => { throw timeout; });
  const generated = t.mock.method(design, 'previewRequirementsTestCases', async ({ requirements, additional_context }) => {
    assert.deepEqual(requirements, [story]);
    assert.match(additional_context, /one complete journey per case/);
    assert.match(additional_context, /parameter_values with the exact placeholder/);
    assert.match(additional_context, /\[Required: Test Data\]/);
    assert.match(additional_context, /"story_assurance_status":"needs_input"/);
    return { cases: [draft()] };
  });
  const invoke = (task, input, selected = pipeline) => tasks.execute({ run: selected, node: { id: task, data: { artifactTask: task } },
    user: { id: 'actor' }, signal: new AbortController().signal, onProgress: async () => {}, context: { input } });
  const reviewed = (await invoke('story-assurance', [packet()])).__workflow_result;
  assert.equal(storyReads.mock.callCount(), 2);
  assert.equal(assuranceCall.mock.callCount(), 1);
  assert.equal(reviewed.output.verification.status, 'needs_input');
  assert.equal(reviewed.context.data[0].story_assurance.advisory, true);
  assert.equal(reviewed.context.data[0].story_assurance.failure.code, 'LLM_TIMEOUT');
  const designed = (await invoke('test-case-generation', reviewed.context.data)).__workflow_result;
  assert.equal(generated.mock.callCount(), 1);
  assert.equal(designed.output.verification.status, 'passed');
  assert.equal(designed.context.data[0].cases[0].client_id, 'draft-1');
  assert.match(designed.context.data[0].test_case_generation.verification.limitations.at(-1), /Story assurance needs review/);
  await assert.rejects(invoke('story-assurance', [packet()], run()), { code: 'LLM_TIMEOUT' });
});

test('connected Sprint still prepares case data when Case Assurance times out and reserves Build for assessed cases', async t => {
  setup(t);
  const current = { ...draft(), steps: [{ ...draft().steps[0], action: 'Write @t.invoice_label', expected_result: 'The invoice label is saved.' }] };
  const scoped = { ...run(), loop_owner: 'each-test-case', iteration_index: 0,
    workflow_snapshot: { settings: { template_id: 'sprint-automator', template_version: 8 } } };
  t.mock.method(assurance, 'reviewArtifact', async () => { throw Object.assign(new Error('Provider response was unavailable'), {
    code: 'LLM_TIMEOUT', statusCode: 504, upstreamStatusCode: 504, effect_dispatched: false
  }); });
  const generateData = t.mock.method(require('../../../ai/backend/services/aiTestDataGeneration.service'), 'preview', async () => ({ suggestions: [{ value: 'Invoice for QA' }] }));
  const build = t.mock.method(automation, 'previewAutomationDraft', async () => { throw new Error('Build must wait for the assessment.'); });
  const invoke = async (task, input) => (await tasks.execute({ run: scoped, node: { id: task, data: { artifactTask: task } },
    user: { id: 'actor' }, signal: new AbortController().signal, onProgress: async () => {}, context: { input, item: current } })).__workflow_result;
  const assessed = await invoke('test-case-assurance', [{ ...packet(), story, cases: [current] }]);
  assert.equal(assessed.output.verification.status, 'needs_input');
  assert.equal(assessed.context.data[0].case_assurance_failures[0].code, 'LLM_TIMEOUT');
  const prepared = await invoke('test-data-generator', assessed.context.data);
  assert.equal(generateData.mock.callCount(), 1);
  assert.equal(prepared.output.data[0].test_data.parameter_values['t.invoice_label'], 'Invoice for QA');
  const result = await invoke('automation-engineer', prepared.context.data);
  assert.equal(result.output.data[0].automation_input_required[0].code, 'LLM_TIMEOUT');
  assert.equal(result.context.data[0].test_data_by_case[current.client_id].status, 'ready');
  assert.equal(build.mock.callCount(), 0);
});

test('connected Sprint reports selected dataset gaps and model failure for individual cases before finishing later siblings', async t => {
  setup(t);
  const cases = [draft(), ...[2, 3, 4].map(index => ({ ...draft(), client_id: `draft-${index}` }))];
  const source = { ...packet(), story, cases, case_assurance: cases.map(item => ({ ...review('Assessed'), case_fingerprint: tasks.fingerprint(item) })),
    test_data_by_case: { 'draft-1': { status: 'needs_input', source: 'dataset', test_data_set_id: 'selected-data', missing_parameters: ['t.invoice_id'],
      missing_parameter_details: [{ parameter: 't.invoice_id', reason: 'dataset_binding_missing', step_orders: [1] }] } } };
  const invoked = [];
  const build = t.mock.method(automation, 'previewAutomationDraft', async input => {
    const clientId = input.draft.client_id;
    invoked.push(clientId);
    if (clientId === 'draft-2') throw Object.assign(new Error('Provider response was unavailable'), {
      code: 'LLM_TIMEOUT', statusCode: 504, upstreamStatusCode: 504, effect_dispatched: false
    });
    if (clientId === 'draft-3') throw Object.assign(new Error('The authored expected outcome was omitted.'), {
      code: 'AUTOMATION_UPSTREAM_EXPECTED_OUTCOME_INCOMPLETE', statusCode: 422
    });
    return { steps: input.draft.steps, validation: { status: 'passed' }, verification_status: 'unverified' };
  });
  const scoped = { ...run(), loop_owner: 'each-test-case', workflow_snapshot: { settings: { template_id: 'sprint-automator', template_version: 8 } } };
  const node = { id: 'automation-engineer', data: { artifactTask: 'automation-engineer' } };
  const results = [];
  for (const [iteration_index, item] of cases.entries()) {
    results.push((await tasks.execute({ run: { ...scoped, iteration_index }, node, user: { id: 'actor' }, signal: new AbortController().signal,
      context: { input: [source], item }, onProgress: async () => {} })).__workflow_result.output.data[0]);
  }
  assert.equal(build.mock.callCount(), 3);
  assert.deepEqual(invoked, ['draft-2', 'draft-3', 'draft-4']);
  assert.equal(results[0].automation_input_required[0].code, 'AUTOMATION_DEPENDENCY_MISSING');
  assert.deepEqual(results[0].automation_input_required[0].required_parameters, ['@t.invoice_id']);
  assert.equal(results[1].automation_failures[0].code, 'LLM_TIMEOUT');
  assert.equal(results[2].automation_failures[0].code, 'AUTOMATION_UPSTREAM_EXPECTED_OUTCOME_INCOMPLETE');
  assert.equal(results[3].automation[0].client_id, 'draft-4');

  const liveCase = { ...cases[0], steps: [{ action: 'Sign in using @r.admin_password', expected_result: 'The dashboard appears.', step_type: 'web' }] };
  const prepared = { status: 'needs_input', source: 'synthetic', missing_parameters: ['r.admin_password'] };
  const livePacket = { ...source, cases: [liveCase], case_assurance: [{ ...review('Assessed'), case_fingerprint: tasks.fingerprint(liveCase) }],
    test_data_by_case: { [liveCase.client_id]: prepared } };
  const interactive = await tasks.execute({ run: { ...scoped, iteration_index: 0 },
    node: { ...node, data: { ...node.data, automationBrowserMode: 'perform_steps' } }, user: { id: 'actor' },
    signal: new AbortController().signal, context: { item: liveCase, input: [livePacket] },
    onProgress: async () => {} });
  assert.equal(interactive.__workflow_result.output.data[0].automation_input_required[0].code, 'AUTOMATION_DEPENDENCY_MISSING');
  assert.equal(build.mock.callCount(), 3, 'Known missing test data blocks the interactive attempt before dispatch.');
});

test('case-scoped Automation Engineer uses protected environment bindings and preserves execution defaults', async t => {
 setup(t);
 t.mock.method(require('../public/applicationAccess'), 'getAppType', async () => ({ id: 'app', project_id: 'project', type: 'api' }));
 t.mock.method(require('../../../testing/backend/services/testEnvironment.service'), 'getTestEnvironment', async id => ({ id, project_id: 'project', app_type_id: 'app',
   base_url: 'https://invoices.example/', variables: [{ key: 'username', value: 'selected-user' }, { key: 'password', value: '', is_secret: true, has_stored_value: true }] }));
 const current = { ...draft(), parameter_values: { 't.username': '[missing: username]', 't.password': '[missing: password]' },
   steps: [{ action: 'POST https://invoices.example/session with @t.username and @t.password', expected_result: 'The response status equals 200', step_type: 'api' }] };
 const source = { ...packet(), story, cases: [current], case_assurance: [{ ...review('Assessed'), case_fingerprint: tasks.fingerprint(current) }] };
 const built = [];
 t.mock.method(automation, 'previewAutomationDraft', async input => { built.push(input); return { steps: input.draft.steps, validation: { status: 'passed' }, verification_status: 'unverified' }; });
 const result = await tasks.execute({ run: { ...run(), loop_owner: 'each-test-case', iteration_index: 0 },
   node: { id: 'automation', data: { artifactTask: 'automation-engineer', testEnvironmentId: 'selected-environment', automationBrowserMode: 'offline' } },
   user: { id: 'actor' }, sources: [], signal: new AbortController().signal, context: { input: [source], item: current }, onProgress: async () => {} });
 assert.equal(built.length, 1);
 assert.equal(built[0].app_type_kind, 'api');
 assert.equal(built[0].test_environment_id, 'selected-environment');
 assert.equal(built[0].draft.parameter_values['t.password'], undefined);
 assert.equal(built[0].draft.parameter_values['t.username'], undefined);
 assert.match(built[0].draft.steps[0].action, /@r.username and @r.password/);
 assert.equal(JSON.stringify(result).includes('selected-user'), false);
 const saved = result.__workflow_result.context.data[0].automation_by_case[current.client_id];
 assert.equal(saved.test_data_options.test_environment_id, 'selected-environment');
 assert.ok(saved.test_data_options.private_parameter_names.includes('r.password'));
});

test('a truncated model result stays attached to its case while later Sprint cases still build', async t => {
 setup(t);
 const cases = [draft(), { ...draft(), client_id: 'draft-2', title: 'Read another saved invoice' }];
 const source = { ...packet(), cases, case_assurance: cases.map(item => ({ ...review('Assessed'), case_fingerprint: tasks.fingerprint(item) })) };
 let calls = 0;
 t.mock.method(automation, 'previewAutomationDraft', async input => {
   if (++calls === 1) throw Object.assign(new Error('The model reached its output limit.'), { statusCode: 502, code: 'AI_OUTPUT_TRUNCATED' });
   return { steps: input.draft.steps, validation: { status: 'passed' }, verification_status: 'unverified' };
 });
 const result = await execute('automation-engineer', [source]);
 assert.equal(calls, 2);
 assert.equal(result.verification.status, 'needs_input');
 assert.equal(result.data[0].automation[0], null);
 assert.equal(result.data[0].automation_failures[0].code, 'AI_OUTPUT_TRUNCATED');
 assert.equal(result.data[0].automation[1].client_id, 'draft-2');
});

test('per-case assurance requests include only the current draft and its selected Story context',async t=>{
 setup(t);
 const cases=[{...draft(),client_id:'case-one-only',title:'CASE_ONE_ONLY',description:'DESCRIPTION_ONE_ONLY'},
  {...draft(),client_id:'case-two-only',title:'CASE_TWO_ONLY',description:'DESCRIPTION_TWO_ONLY'}];
 const seen=[];
 t.mock.method(assurance,'reviewArtifact',async input=>{
  const index=cases.findIndex(item=>item.client_id===input.savedArtifact.client_id),other=cases[1-index];seen.push(index);
  assert.ok(index>=0);const serialized=JSON.stringify(input);
  assert.ok(serialized.includes(cases[index].title));
  for(const forbidden of [other.title,other.description,other.client_id,'STALE_SIBLING_ASSURANCE'])assert.ok(!serialized.includes(forbidden),forbidden);
  const context=JSON.parse(input.additionalContext);assert.equal(context.workflow_scope.story_id,story.id);
  assert.equal(context.cases,undefined);assert.equal(context.case_assurance,undefined);assert.equal(context.selected_story.content,undefined);
  assert.deepEqual(input.linkedEvidence,[{...story,kind:'requirement'}]);
  return review('Current case assessment');
 });
 const source={...packet(),cases,story_assurance:{...review('Pinned Story findings'),story_id:story.id},case_assurance:[review('STALE_SIBLING_ASSURANCE')]};
 const result=await execute('test-case-assurance',[source]);assert.deepEqual(seen,[0,1]);
 assert.deepEqual(result.data[0].case_assurance.map(item=>item.client_id),cases.map(item=>item.client_id));
});

test('case assurance uses executable Gherkin input evidence and can review an unexpanded outline', async t => {
  setup(t);
  const node = { id: 'test-case-assurance', data: { kind: 'artifactTask', artifactTask: 'test-case-assurance' } };
  const build = { id: 'automation', data: { kind: 'artifactTask', artifactTask: 'automation-engineer', testEnvironmentId: 'test-env' } };
  const workflow_snapshot = { settings: { template_id: 'sprint-automator' }, nodes: [node, build], edges: [{ source: node.id, target: build.id }] };
  t.mock.method(require('../../../testing/backend/services/testEnvironment.service'), 'getTestEnvironment', async () => ({
    project_id: 'project', app_type_id: 'app', variables: [{ key: 'existing account', value: 'PRIVATE_ACCOUNT' }]
  }));
  const check = t.mock.method(assurance, 'reviewArtifact', async () => review('Reviewed the authored Case'));
  const background = [
    'Feature: Read an invoice',
    '  Background:',
    '    Given I open https://fixture.example.test/',
  ];
  const gherkinDraft = { ...draft(), authoring_mode: 'gherkin', steps: [], gherkin_document: [...background,
    '  Scenario: Read the saved invoice',
    '    When I sign in as @r.[existing account]',
    '    Then the saved amount is displayed',
  ].join('\n') };
  const invalidOutline = { ...gherkinDraft, client_id: 'outline-without-examples', gherkin_document: [...background,
    '  Scenario Outline: Read the saved invoice',
    '    When I sign in as @r.[existing account] and open <invoice>',
    '    Then the saved amount is displayed',
  ].join('\n') };
  const source = { ...packet(), cases: [gherkinDraft, invalidOutline] };
  const result = await tasks.execute({ run: { ...run(), workflow_snapshot, loop_owner: 'each-test-case', iteration_index: 0 },
    user: { id: 'actor' }, node, sources: [], signal: new AbortController().signal,
    context: { input: [source], item: gherkinDraft }, onProgress: async () => {} });
  assert.equal(result.__workflow_result.output.verification.status, 'passed');
  await tasks.execute({ run: { ...run(), workflow_snapshot }, user: { id: 'actor' }, node, sources: [],
    signal: new AbortController().signal, context: { input: [{ ...source, cases: [invalidOutline] }] }, onProgress: async () => {} });
  const evidence = check.mock.calls.map(call => call.arguments[0].automationInputEvidence);
  assert.deepEqual(evidence, [
    { environment: 'available', web_start_url: 'configured', configured_environment_parameters: ['r.existing account'] },
    { environment: 'available', web_start_url: 'not_configured', configured_environment_parameters: ['r.existing account'] },
  ]);
});

test('native task chain preserves per-Story findings, guidance, exact scope and node model override', async t => {
  setup(t);
  const generated=[],reviewed=[],built=[];
  t.mock.method(assurance,'reviewArtifact',async input=>{reviewed.push(input);return review(input.artifactType==='story'?'Review only story-a':'Review only draft-1');});
  t.mock.method(design,'previewRequirementsTestCases',async input=>{generated.push(input);return{cases:[draft()]};});
  t.mock.method(automation,'previewAutomationDraft',async input=>{built.push(input);return{steps:input.draft.steps,validation:{status:'passed'},verification_status:'unverified'};});
  const stale={...packet(),cases:[draft()],case_assurance:[review('Old case review')],automation:[{summary:'Old automation'}]};
  const first=await execute('story-assurance',[stale]);
  assert.equal(first.data[0].cases,undefined);
  assert.equal(first.data[0].case_assurance,undefined);
  assert.equal(first.data[0].automation,undefined);
  const second=await execute('test-case-generation',first.data,{data:{prompt:'Node coverage objective',contextInstructions:'Invoice domain context',llmIntegrationId:'node-model'}});
  const third=await execute('test-case-assurance',second.data,{data:{contextInstructions:'Review assertion precision'}});
  const fourth=await execute('automation-engineer',third.data,{data:{prompt:'Preserve exact amount assertion',contextInstructions:'Use the declared invoice origin'}});
  assert.equal(generated[0].integration_id,'node-model');
  assert.deepEqual(generated[0].evidence_scope,{sprint_id:'sprint',story_id:'story-a'});
  assert.deepEqual(generated[0].requirements,[story]);
  const generationScope=JSON.parse(generated[0].additional_context.split('[HELLOTEST_SMART_CONTEXT_START]\n')[1].split('\n[HELLOTEST_SMART_CONTEXT_END]')[0]);
  assert.equal(generationScope.selected_story.content,undefined);assert.equal(generationScope.selected_story.content_source,'native_artifact_input');
  assert.match(generated[0].additional_context,/Trigger case objective[\s\S]*Node coverage objective[\s\S]*Invoice domain context[\s\S]*Review only story-a/);
  assert.match(reviewed[1].additionalContext,/Review assertion precision[\s\S]*Review only story-a/);
  assert.equal(reviewed[1].assessAutomationReadiness,true);
  assert.deepEqual(reviewed[1].linkedEvidence,[{...story,kind:'requirement'}]);assert.equal(JSON.parse(reviewed[1].additionalContext).selected_story.content,undefined);
  assert.match(built[0].additional_context,/Preserve exact amount assertion[\s\S]*Use the declared invoice origin[\s\S]*Review only draft-1/);
  assert.match(built[0].additional_context,/selected_story/);
  assert.ok(built[0].additional_context.includes(story.title));
  assert.ok(built[0].additional_context.includes(story.description));
  assert.ok(built[0].additional_context.includes(story.acceptance_criteria[0]));
  assert.equal(fourth.data[0].automation[0].verification_status,'unverified');
  assert.equal(fourth.data[0].story_assurance.story_revision,tasks.revision(story));
  assert.equal(fourth.requires_human_review,true);
});

test('every native task passes saved task, instructions and guardrails to its actual model entry point', async t => {
  setup(t);
  const guidance={task:'Assess the selected invoice intent',instructions:'Prefer explicit amount boundaries',guardrails:'Report unsupported tax behavior as an evidence gap',prompt:'Retired prompt must not override saved instructions'};
  const reviews=[],generations=[],builds=[];
  t.mock.method(assurance,'reviewArtifact',async input=>{reviews.push(input);return review('Grounded invoice assessment');});
  t.mock.method(design,'previewRequirementsTestCases',async input=>{generations.push(input);return {cases:[draft()]};});
  t.mock.method(automation,'previewAutomationDraft',async input=>{builds.push(input);return {steps:input.draft.steps,validation:{status:'passed'},verification_status:'unverified'};});
  const first=await execute('story-assurance',[packet()],{data:guidance});
  const second=await execute('test-case-generation',first.data,{data:guidance});
  const third=await execute('test-case-assurance',second.data,{data:guidance});
  await execute('automation-engineer',third.data,{data:guidance});
  for (const text of [...reviews.map(input=>input.promptGuidance),generations[0].additional_context,builds[0].additional_context]) {
    assert.match(text,/Task:\nAssess the selected invoice intent/);
    assert.match(text,/Instructions:\nPrefer explicit amount boundaries/);
    assert.match(text,/Guardrails:\nReport unsupported tax behavior as an evidence gap/);
    assert.doesNotMatch(text,/Retired prompt/);
  }
  assert.equal(builds[0].inspect_browser,false,'Native API generation does not request a browser inspection.');
});

test('Sprint Generator passes its evidence policy, case cap, and explicit coverage guidance to case design', async t => {
  setup(t);
  const profile = require('../../../agentic/shared/workflowNativeTasks.json')['test-case-generation'];
  const executionConfiguration = require('../src/utils/aiExecutionConfiguration');
  const { runNode } = require('../../../agentic/backend/workflows/nodeAiConfiguration');
  const requests = [];
  t.mock.method(assurance, 'reviewArtifact', async () => review('Documented invoice behavior'));
  t.mock.method(design, 'previewRequirementsTestCases', async input => {
    requests.push({ ...input, policy: executionConfiguration.current().config.prompt });
    return { cases: [draft()] };
  });
  const reviewed = await execute('story-assurance', [packet()]);
  for (const [maxCasesPerStory, generationInstructions] of [[1, ''], [3, 'Cover the documented access denial first.']]) {
    const data = { kind: 'artifactTask', artifactTask: 'test-case-generation', ...profile.sprintCoverage,
      guardrails: profile.guardrails, maxCasesPerStory, generationInstructions };
    const generated = await runNode({ id: 'test-case-generation', data }, { revision: 7 },
      () => execute('test-case-generation', reviewed.data, { data }));
    assert.equal(generated.data[0].test_case_generation.verification.status, 'passed');
  }
  assert.deepEqual(requests.map(request => request.max_cases), [1, 3]);
  assert.match(requests[0].policy, /case limit of one, cover the primary documented successful journey/);
  assert.match(requests[1].policy, /rejection, validation boundaries and permission or access outcomes/);
  assert.match(requests[1].additional_context, /^Cover the documented access denial first\./);
  assert.doesNotMatch(requests[1].additional_context, /Trigger case objective|Default to positive end-to-end coverage/);
});

test('a configured automation node supplies its guidance once while retaining complete Story context',async t=>{
 setup(t);t.mock.method(assurance,'reviewArtifact',async()=>review('Grounded invoice assessment'));
 t.mock.method(design,'previewRequirementsTestCases',async()=>({cases:[draft()]}));
 const first=await execute('story-assurance',[packet()]),second=await execute('test-case-generation',first.data),third=await execute('test-case-assurance',second.data);
 const data={kind:'artifactTask',artifactTask:'automation-engineer',task:'Configured automation task',instructions:'UNIQUE_NODE_AUTOMATION_GUIDANCE',guardrails:'UNIQUE_NODE_AUTOMATION_GUARDRAIL',contextInstructions:'Use the supplied invoice rules.'};
 t.mock.method(automation,'previewAutomationDraft',async input=>{
  const scope=require('../src/utils/aiExecutionConfiguration').current();assert.match(scope.config.prompt,/UNIQUE_NODE_AUTOMATION_GUIDANCE/);assert.equal(scope.config.guardrails,'UNIQUE_NODE_AUTOMATION_GUARDRAIL');
  assert.doesNotMatch(input.additional_context,/UNIQUE_NODE_AUTOMATION_GUIDANCE|UNIQUE_NODE_AUTOMATION_GUARDRAIL/);
  assert.ok(input.additional_context.includes(story.title));assert.ok(input.additional_context.includes(story.description));assert.ok(input.additional_context.includes(story.acceptance_criteria[0]));
  return {steps:input.draft.steps,validation:{status:'passed'},verification_status:'unverified'};
 });
 await require('../../../agentic/backend/workflows/nodeAiConfiguration').runNode({id:'configured-automation',data},{revision:1},()=>execute('automation-engineer',third.data,{data}));
 assert.equal(automation.previewAutomationDraft.mock.callCount(),1);
});

test('case assurance returns its exact cases for the nested loop while retaining pinned lineage internally', async t => {
  setup(t);
  t.mock.method(assurance,'reviewArtifact',async()=>review('Review invoice draft'));
  const item=draft(),upstream={...packet(),story_assurance:{...review('Story review'),story_id:story.id},cases:[item],test_case_generation:{cases:[item],verification:{status:'passed'}}};
  const result=await tasks.execute({run:run(),node:{data:{artifactTask:'test-case-assurance'}},user:{id:'actor'},signal:new AbortController().signal,onProgress:async()=>{},context:{input:[upstream]}});
  const {output,context}=result.__workflow_result;
  assert.deepEqual(output.data[0].cases,[item]);assert.equal(output.data[0].story_assurance,undefined);
  assert.equal(output.data[0].story.title,story.title);
  assert.equal(output.data[0].case_assurance[0].client_id,item.client_id);assert.equal(output.data[0].case_assurance[0].case_index,0);
  assert.deepEqual(context.data[0].cases,[item]);assert.equal(context.data[0].case_assurance[0].case_fingerprint,tasks.fingerprint(item));
});

test('artifact contract failures stay attached to their Story or case while systemic provider failure remains attributed and private',async t=>{
 setup(t);
 const first=draft(),second={...draft(),client_id:'draft-2',title:'PRIVATE_CASE_TITLE'};
 const source={...packet(),story_assurance:{...review('Story review'),story_id:story.id},cases:[first,second],
  case_assurance:[first,second].map(item=>({...review('Case review'),case_fingerprint:tasks.fingerprint(item)}))};
 let failing='story-assurance';
 const failure=()=>Object.assign(new Error('PRIVATE_REVIEW_CANDIDATE'),{code:'AI_OUTPUT_SCHEMA_VIOLATION',statusCode:502});
 t.mock.method(assurance,'reviewArtifact',async input=>{
  if(failing==='story-assurance'&&input.artifactType==='story'||failing==='test-case-assurance'&&input.savedArtifact.client_id==='draft-2')throw failure();
  return review('Reviewed case');
 });
 t.mock.method(design,'previewRequirementsTestCases',async()=>{throw failure();});
 t.mock.method(automation,'previewAutomationDraft',async input=>{
  if(input.draft.client_id==='draft-2')throw Object.assign(new Error('PRIVATE_PROVIDER_BODY'),{code:'LLM_PROVIDER_UNAVAILABLE',statusCode:503});
  return {steps:input.draft.steps,validation:{status:'passed'},verification_status:'unverified'};
 });
 failing='story-assurance';
 const storyResult=await execute('story-assurance',[source]);
 assert.equal(storyResult.data[0].story_assurance.verification.status,'needs_input');
 assert.equal(storyResult.data[0].story_assurance.failure.code,'AI_OUTPUT_SCHEMA_VIOLATION');
 failing='test-case-generation';
 const generationResult=await execute('test-case-generation',[source]);
 assert.equal(generationResult.data[0].test_case_generation.verification.status,'needs_input');
 assert.deepEqual(generationResult.data[0].cases,[]);
 failing='test-case-assurance';
 const assuranceResult=await execute('test-case-assurance',[source]);
 assert.equal(assuranceResult.data[0].case_assurance[1].verification.status,'needs_input');
 assert.equal(assuranceResult.data[0].case_assurance_failures[0].client_id,'draft-2');
 failing='automation-engineer';
 await assert.rejects(execute('automation-engineer',[source]),error=>{
  const diagnostic=require('../../../agentic/backend/workflows/runtimeEvents').failureInfo(error);
  assert.deepEqual(diagnostic.artifact,{artifact_task:'automation-engineer',story_id:story.id,case_index:1,case_client_id:'draft-2'});
  assert.doesNotMatch(JSON.stringify(diagnostic),/PRIVATE/);
  return true;
 });
});

test('native stages bind the exact Story scope and supplied evidence without generic gateway retrieval or scope leakage', async t => {
  setup(t);
  const trace=require('../src/utils/llmTraceContext'),gateway=require('../../../mcp/backend/gateway');
  const observed=[];
  const inspect=async stage=>{
    const current=trace.current();observed.push({stage,...current});
    assert.equal(current.project_id,'project');assert.equal(current.app_type_id,'app');assert.equal(current.actor_id,'actor');
    assert.equal(current.mcp_context_depth,1);assert.equal(current.mcp_context,'supplied_native_evidence');
    assert.deepEqual(current.evidence_scope,{sprint_id:'sprint',story_id:story.id});
    assert.equal(current.native_evidence.story_revision,tasks.revision(story));
    const request={body:JSON.stringify({messages:[{role:'user',content:'Exact supplied Story and case evidence'}]})};
    const options={mcpContextPolicy:{mode:'mcp',required:true}};
    assert.equal(await gateway.enrichChatRequest(request,options),request,'No broad enrichment or intent planning can alter the scoped request');
    assert.equal(options.mcpContextStatus,'supplied_native_evidence');
  };
  t.mock.method(assurance,'reviewArtifact',async input=>{await inspect(input.artifactType);return review('Exact scoped review');});
  t.mock.method(design,'previewRequirementsTestCases',async input=>{await inspect('generation');assert.deepEqual(input.evidence_scope,{sprint_id:'sprint',story_id:story.id});return {cases:[draft()]};});
  t.mock.method(automation,'previewAutomationDraft',async input=>{await inspect('automation');return {steps:input.draft.steps,validation:{status:'passed'},verification_status:'unverified'};});
  await trace.run({run_id:'parent-run',node_id:'parent-node',evidence_scope:{story_id:'wrong-previous-story'}},async()=>{
    const first=await execute('story-assurance',[packet()]);
    const second=await execute('test-case-generation',first.data);
    const third=await execute('test-case-assurance',second.data);
    await execute('automation-engineer',third.data);
    assert.deepEqual(trace.current().evidence_scope,{story_id:'wrong-previous-story'},'Per-Story context cannot leak into its parent or next stage');
  });
  assert.equal(observed.length,4);assert.ok(observed.every(item=>item.run_id==='parent-run'&&item.node_id==='parent-node'));
});

test('native stages reject forged success, wrong Story cases, duplicate packets and incomplete automation', async t => {
  setup(t);
  let reviewed={verification:{status:'passed'}};
  t.mock.method(assurance,'reviewArtifact',async()=>reviewed);
  const incompleteReview=await execute('story-assurance',[packet()]);
  assert.equal(incompleteReview.data[0].story_assurance.verification.status,'needs_input');
  assert.equal(incompleteReview.data[0].story_assurance.failure.code,'NATIVE_ARTIFACT_REVIEW_INCOMPLETE');
  reviewed=review('Grounded review');
  await assert.rejects(execute('story-assurance',[packet(),packet()]),/duplicate Story/);
  const initial=await execute('story-assurance',[packet()]);
  t.mock.method(design,'previewRequirementsTestCases',async()=>({cases:[{...draft(),requirement_ids:['other-story']}]}));
  const invalidDraft=await execute('test-case-generation',initial.data);
  assert.equal(invalidDraft.data[0].test_case_generation.verification.status,'needs_input');
  assert.equal(invalidDraft.data[0].test_case_generation.failure.code,'TEST_CASE_DRAFT_INVALID');
  assert.deepEqual(invalidDraft.data[0].cases,[]);
  const assessed={...packet(),cases:[draft()],case_assurance:[{...review('Assessed'),case_fingerprint:tasks.fingerprint(draft())}]};
  t.mock.method(automation,'previewAutomationDraft',async()=>({steps:[],validation:{status:'passed'}}));
  const incomplete=await execute('automation-engineer',[assessed]);
  assert.equal(incomplete.verification.status,'needs_input');
  assert.equal(incomplete.data[0].automation[0],null);
  assert.match(incomplete.data[0].automation_failures[0].message,/complete validated draft/);
});

test('native task cancellation cannot publish a late provider result and empty Sprint does not claim model verification', async t => {
  setup(t);
  const controller=new AbortController(),progress=[];
  t.mock.method(assurance,'reviewArtifact',async()=>{controller.abort();return review('Late result');});
  await assert.rejects(execute('story-assurance',[packet()],{controller,onProgress:async value=>progress.push(value)}),{statusCode:499});
  assert.ok(progress.every(item=>!item.completed_items.length));
  const empty=await execute('story-assurance',[]);
  assert.equal(empty.outcome,'no_stories');
  assert.equal(empty.verification.status,'not_required');
  assert.deepEqual(empty.data,[]);
});

test('native workflow assurance fails when no real model is configured', async t => {
  setup(t);
  t.mock.method(assurance,'reviewArtifact',nativeReviewArtifact);
  t.mock.method(require('../../../integration/backend/services/aiLlmSelection.service'),'resolveLlmIntegrationForUsage',async()=>null);
  await assert.rejects(execute('story-assurance',[packet()]),{code:'AI_MODEL_REQUIRED',statusCode:422});
});

test('known missing automation inputs preserve assessed manual drafts and bounded sanitized per-case gaps', async t => {
  setup(t);
  const first=draft(), second={...draft(),client_id:'draft-2',title:'Read another saved invoice'};
  const assessed={...packet(),cases:[first,second],case_assurance:[first,second].map(item=>({...review('Assessed case'),case_fingerprint:tasks.fingerprint(item)})),automation_input_required:[{message:'Stale blocker'}]};
  const failure=Object.assign(new Error('PRIVATE_PROVIDER_BODY must not be exposed'),{code:'AUTOMATION_DEPENDENCY_MISSING',statusCode:422,stack:'PRIVATE_STACK',blocked_steps:[{step_id:'draft-step-1',reason:'Supply the authorized fixture. Bearer fixture-private-token',required_context:['Authentication endpoint and HTTP method','password=fixture-secret'],required_parameters:['@r.api_token'],provider_body:'PRIVATE_PROVIDER_BODY'}]});
  t.mock.method(automation,'previewAutomationDraft',async input=>{if(input.draft.client_id==='draft-1')throw failure;return{steps:input.draft.steps,validation:{status:'passed'},verification_status:'unverified'};});
  const output=await execute('automation-engineer',[assessed]);
  assert.equal(output.verification.status,'needs_input');
  assert.equal(output.outcome,'automation_input_required');
  assert.equal(output.input_required_count,1);
  assert.equal(output.data[0].automation[0],null);
  assert.equal(output.data[0].automation[1].verification_status,'unverified');
  assert.deepEqual(output.data[0].cases,assessed.cases);
  assert.deepEqual(output.data[0].case_assurance,assessed.case_assurance);
  const gap=output.data[0].automation_input_required[0];
  assert.equal(gap.case_index,0);assert.equal(gap.client_id,first.client_id);assert.equal(gap.case_fingerprint,tasks.fingerprint(first));
  assert.deepEqual(gap.required_parameters,['@r.api_token']);
  assert.match(gap.blocked_steps[0].reason,/authorized fixture/);
  assert.doesNotMatch(JSON.stringify(output),/fixture-private-token|fixture-secret|PRIVATE_PROVIDER_BODY|PRIVATE_STACK|Stale blocker/);
});

test('explicit missing markers stay unresolved while the agent drafts available steps and enforces assessed lineage', async t => {
  setup(t);
  const item={...draft(),parameter_values:{Endpoint:'[Missing: PRIVATE_ENDPOINT_DETAILS]',fixture:'  [required: PRIVATE_FIXTURE_CONTRACT]  ','@R.Auth':'[Missing: PRIVATE_AUTH_DETAILS]'}};
  const assessed={...packet(),cases:[item],case_assurance:[{...review('Assessed case'),case_fingerprint:tasks.fingerprint(item)}]};
  const build=t.mock.method(automation,'previewAutomationDraft',async input=>{
    assert.deepEqual(input.draft.parameter_values,{});
    assert.doesNotMatch(JSON.stringify(input.draft),/PRIVATE_/);
    return {steps:input.draft.steps,validation:{status:'passed'},verification_status:'unverified'};
  });
  const output=await execute('automation-engineer',[assessed]);
  assert.equal(build.mock.callCount(),1);
  assert.equal(output.verification.status,'needs_input');
  assert.equal(output.data[0].automation[0].verification_status,'unverified');
  assert.deepEqual(output.data[0].cases,assessed.cases);
  assert.deepEqual(output.data[0].case_assurance,assessed.case_assurance);
  const gap=output.data[0].automation[0].required_inputs;
  assert.equal(output.data[0].automation[0].case_fingerprint,tasks.fingerprint(item));
  assert.deepEqual(gap.required_parameters,['@r.auth','@t.endpoint','@t.fixture']);
  assert.doesNotMatch(JSON.stringify(gap),/PRIVATE_/,'only parameter names, not placeholder descriptors or input values, are exposed in the gap');
  const changed=structuredClone(assessed);changed.cases[0].description='Changed after assessment';
  const stale=await execute('automation-engineer',[changed]);
  assert.equal(stale.verification.status,'needs_input');
  assert.equal(stale.data[0].automation_input_required[0].code,'TEST_CASE_ASSURANCE_STALE');
  assert.equal(build.mock.callCount(),1,'unresolved inputs cannot bypass assessed case lineage');
});

test('concrete values, intentional empty inputs, JSON and embedded marker text continue to native automation', async t => {
  setup(t);
  const item={...draft(),parameter_values:{endpoint:'https://invoices.example/invoices/one',empty:'',blank:' ',json_object:'{"description":"[Missing: literal note]"}',json_array:'["[Required: literal note]"]',embedded:'Keep [Missing: sample] as literal test data',bracket_literal:'[Not missing: a real value]'}};
  const assessed={...packet(),cases:[item],case_assurance:[{...review('Assessed case'),case_fingerprint:tasks.fingerprint(item)}]};
  const build=t.mock.method(automation,'previewAutomationDraft',async input=>({steps:input.draft.steps,validation:{status:'passed'},verification_status:'unverified'}));
  const output=await execute('automation-engineer',[assessed]);
  assert.equal(build.mock.callCount(),1);
  assert.deepEqual(build.mock.calls[0].arguments[0].draft.parameter_values,item.parameter_values);
  assert.equal(output.verification.status,'passed');
  assert.deepEqual(output.data[0].automation_input_required,[]);
  assert.equal(output.data[0].automation[0].verification_status,'unverified');
});

test('native reference grammar blocks self references and cycles while deferring unresolved static bindings', async t => {
  setup(t);
  const cases=[
    {...draft(),client_id:'self',parameter_values:{Order_ID:'@t.order_id','@T.[Line Item ID]':'params["t.[Line Item ID]"]'}},
    {...draft(),client_id:'cycle',parameter_values:{one:'@t.two',two:'params["t.three"]',three:'@one'}},
    {...draft(),client_id:'missing-target',parameter_values:{primary:'@t.absent'}},
    {...draft(),client_id:'missing-authored',steps:[{action:'Read @t.[Customer ID] using @s.region and capture @r.future_id',expected_result:'The saved amount is returned',step_type:'api'}]}
  ];
  const assessed={...packet(),cases,case_assurance:cases.map(item=>({...review('Assessed case'),case_fingerprint:tasks.fingerprint(item)}))};
  const build=t.mock.method(automation,'previewAutomationDraft',async input=>{
    assert.deepEqual(input.draft.parameter_values,{},'dangling aliases cannot become concrete browser or API data');
    return {steps:input.draft.steps,validation:{status:'passed'},verification_status:'unverified'};
  });
  const output=await execute('automation-engineer',[assessed]);
  assert.equal(build.mock.callCount(),2);
  assert.equal(output.verification.status,'needs_input');
  assert.deepEqual(output.data[0].automation.slice(0,2),[null,null]);
  assert.deepEqual(output.data[0].automation_input_required.map(item=>item.required_parameters),[
    ['@t.[line item id]','@t.order_id'],['@t.one','@t.three','@t.two']
  ]);
  assert.deepEqual(output.data[0].automation.slice(2).map(item=>item.required_inputs.required_parameters),[
    ['@t.absent','@t.primary'],['@s.region','@t.[customer id]']
  ]);
  assert.ok(output.data[0].automation_input_required.every((gap,index)=>gap.case_fingerprint===tasks.fingerprint(cases[index])));
  assert.doesNotMatch(JSON.stringify(output.data[0].automation_input_required),/params\[/,'gap messages include names rather than configured reference expressions');
});

test('finite aliases preserve native literal values, normalized key precedence and future run captures', async t => {
  setup(t);
  const item={...draft(),parameter_values:{first:'@t.second',second:'@t.third',third:'concrete-fixture-id',legacy:'@third','@T.[Full Name]':'params["t.third"]',empty:'',empty_alias:'@t.empty',future:'@r.later_capture','@T.ID':'@t.id','t.id':'concrete-id'},steps:[{action:'Read @t.first and capture @r.future_id',expected_result:'The invoice is returned',step_type:'api'}]};
  const assessed={...packet(),cases:[item],case_assurance:[{...review('Assessed case'),case_fingerprint:tasks.fingerprint(item)}]};
  const build=t.mock.method(automation,'previewAutomationDraft',async input=>({steps:input.draft.steps,validation:{status:'passed'},verification_status:'unverified'}));
  const output=await execute('automation-engineer',[assessed]);
  assert.equal(build.mock.callCount(),1);
  assert.deepEqual(build.mock.calls[0].arguments[0].draft.parameter_values,item.parameter_values);
  assert.equal(output.verification.status,'passed');
  const resolver=require("../../../automation/backend/lib/parameters/automationBrowserParameters").createBrowserParameterResolver({caseValues:item.parameter_values,materialize:false});
  assert.equal(resolver.projectText('Use @t.first'),'Use @t.second','workflow preflight must not introduce recursive runtime substitution');
});

test('workflow input preflight recognizes explicitly scoped outputs only after their API step', () => {
  const api = {id:'api',step_type:'api',action:'GET /invoice and capture @t.invoice',expected_result:'HTTP 200',
    api_request:{method:'GET',url:'/invoice',captures:[{path:'$.id',parameter:'@t.invoice'}]}};
  const web = {id:'web',step_type:'web',action:'Enter @t.invoice',expected_result:'Invoice is displayed'};
  const source = {...draft(),parameter_values:{},steps:[api,web]};
  assert.equal(tasks.draftParameterInputGap(source,[api,web],'story',0),null);
  assert.deepEqual(tasks.draftParameterInputGap(source,[web,api],'story',0).required_parameters,['@t.invoice']);
});

test('require-ready policy preserves the explicit evidence-grounded upstream readiness gate', async t => {
  setup(t);
  const item=draft(), assessed={...packet(),cases:[item],case_assurance:[{...review('Assessed case'),case_fingerprint:tasks.fingerprint(item)}]};
  const build=t.mock.method(automation,'previewAutomationDraft',async input=>({steps:input.draft.steps,validation:{status:'passed'},verification_status:'unverified'}));
  const missing={kind:'api_contract',reason:'Supply the reviewed invoice endpoint and response contract.',evidence_refs:['draft:test-case:fixture'],step_refs:['step:1']};
  for(const readiness of [undefined,{status:'unknown',summary:'No readiness conclusion was available.',evidence_refs:[],missing_context:[]},{status:'not_applicable',summary:'Manual review only.',evidence_refs:[],missing_context:[]},{status:'needs_input',summary:'The API contract is absent.',evidence_refs:[],missing_context:[missing]},{status:'ready'}]) {
    assessed.case_assurance[0].assurance_review.automation_readiness=readiness;
    const output=await execute('automation-engineer',[assessed],{data:{readinessPolicy:'require-ready'}});
    assert.equal(output.verification.status,'needs_input');
    assert.deepEqual(output.data[0].automation,[null]);
    assert.deepEqual(output.data[0].cases,[item]);
    if(readiness?.status==='needs_input') {
      const blocker=output.data[0].automation_input_required[0].blocked_steps[0];
      assert.equal(blocker.step_id,'step:1');assert.match(blocker.reason,/reviewed invoice endpoint/);assert.deepEqual(blocker.required_context,['api_contract']);
    }
  }
  assert.equal(build.mock.callCount(),0);
  assessed.case_assurance[0].assurance_review.automation_readiness=ready();
  const output=await execute('automation-engineer',[assessed],{data:{readinessPolicy:'require-ready'}});
  assert.equal(output.verification.status,'passed');assert.equal(build.mock.callCount(),1);
  assessed.cases[0]={...item,title:'Changed after review'};
  const stale=await execute('automation-engineer',[assessed]);
  assert.equal(stale.verification.status,'needs_input');
  assert.equal(stale.data[0].automation_input_required[0].code,'TEST_CASE_ASSURANCE_STALE');
  assert.equal(build.mock.callCount(),1);
});

test('verify-inputs lets the successor assess uncertain upstream findings against exact pinned source while retaining real dependency failures', async t => {
  setup(t);
  const item=draft(),assessed={...packet(),cases:[item],case_assurance:[{...review('Uncertain upstream'),case_fingerprint:tasks.fingerprint(item)}]};
  assessed.case_assurance[0].assurance_review.automation_readiness={status:'unknown',summary:'The endpoint might be missing.',evidence_refs:[`requirement:${story.id}`],missing_context:[]};
  let blocked=false;
  const build=t.mock.method(automation,'previewAutomationDraft',async input=>{
    assert.match(input.additional_context,/"readiness_policy":"verify-inputs"/);
    assert.match(input.additional_context,/"status":"unknown"/);
    const evidence=JSON.parse(input.additional_context.split('\n\n').at(-1)).selected_story;
    assert.equal(evidence.ref,`requirement:${story.id}`);assert.equal(evidence.story_revision,tasks.revision(story));
    assert.equal(evidence.content.title,story.title);assert.equal(evidence.content.description,story.description);
    assert.deepEqual(evidence.content.acceptance_criteria,story.acceptance_criteria);
    if(blocked)throw Object.assign(new Error('A genuine fixture contract is absent'),{statusCode:422,code:'AUTOMATION_DEPENDENCY_MISSING',blocked_steps:[{step_id:'draft-step-1',reason:'Supply the invoice fixture contract.',required_context:['Invoice fixture contract'],required_parameters:[]}]});
    return {steps:input.draft.steps,validation:{status:'passed'},verification_status:'unverified'};
  });
  const generated=await execute('automation-engineer',[assessed]);
  assert.equal(build.mock.callCount(),1);assert.equal(generated.verification.status,'passed');assert.equal(generated.readiness_policy,'verify-inputs');
  assert.equal(generated.data[0].case_assurance[0].assurance_review.automation_readiness.status,'unknown','The successor does not rewrite upstream model findings into ready');
  blocked=true;const missing=await execute('automation-engineer',[assessed]);
  assert.equal(build.mock.callCount(),2);assert.equal(missing.verification.status,'needs_input');assert.equal(missing.data[0].automation[0],null);
  assert.match(missing.data[0].automation_input_required[0].blocked_steps[0].reason,/invoice fixture contract/);
  await assert.rejects(execute('automation-engineer',[assessed],{data:{readinessPolicy:'always-ready'}}),/Choose verify-inputs or require-ready/);
});

test('declared native input errors become gaps and per-case incomplete builds are retained; provider, access and cancellation still stop', async t => {
  setup(t);
  const item=draft(), assessed={...packet(),cases:[item],case_assurance:[{...review('Assessed'),case_fingerprint:tasks.fingerprint(item)}]};
  let failure;
  t.mock.method(automation,'previewAutomationDraft',async()=>{throw failure;});
  for(const code of ['AUTOMATION_START_URL_REQUIRED','AUTOMATION_START_URL_INVALID']) {
    failure=Object.assign(new Error('Untrusted error detail'),{code,statusCode:400});
    const output=await execute('automation-engineer',[assessed]);
    assert.equal(output.verification.status,'needs_input');
    assert.equal(output.data[0].automation_input_required[0].code,code);
    assert.doesNotMatch(JSON.stringify(output),/Untrusted error detail/);
  }
  failure=Object.assign(new Error('A case needs another assertion'),{code:'AUTOMATION_BUILD_INCOMPLETE',statusCode:422,publicMessage:'Complete the requested assertion.'});
  const incomplete=await execute('automation-engineer',[assessed]);
  assert.equal(incomplete.data[0].automation_failures[0].code,'AUTOMATION_BUILD_INCOMPLETE');
  assert.match(incomplete.data[0].automation_failures[0].message,/requested assertion/);
  for(const [code,statusCode] of [['AI_MODEL_REQUIRED',422],['MODEL_UNAVAILABLE',503],['AUTOMATION_DEPENDENCY_MISSING',403],['AUTOMATION_DEPENDENCY_MISSING',499],['AUTOMATION_DEPENDENCY_MISSING',503]]) {
    failure=Object.assign(new Error('Must propagate'),{code,statusCode});
    await assert.rejects(execute('automation-engineer',[assessed]),error=>error===failure);
  }
  assert.throws(()=>tasks.checkInput({...run(),input_payload:{...run().input_payload,automation_start_url:'https://user:password@example.test'}}),{code:'AUTOMATION_START_URL_INVALID'});
  assert.doesNotThrow(()=>tasks.checkInput(run()),'API-only workflows do not require a browser Start URL');
});

test('workflow runtime retains the output for native automation input gaps while only assessed manual drafts can be accepted', async t => {

  setup(t);
  const runtime=require('../../../agentic/backend/services/agenticWorkflowExecution.service');
  const rows=new Map();
  t.mock.method(require('../../../agentic/backend/agents/agentRegistry.service'),'resolveModel',async()=>({id:'model'}));
  t.mock.method(runtime._internals.store,'get',async id=>structuredClone(rows.get(id)||null));
  t.mock.method(runtime._internals.store,'insert',async row=>{rows.set(row.id,structuredClone(row));return{id:row.id};});
  t.mock.method(runtime._internals.store,'save',async(id,status,nodes,output)=>{const old=rows.get(id);if(old?.status!=='running')return null;rows.set(id,structuredClone({...old,status,node_results:nodes,output_payload:output}));return{id};});
  t.mock.method(assurance,'reviewArtifact',async()=>review('Assessed native artifact'));
  t.mock.method(design,'previewRequirementsTestCases',async()=>({cases:[{...draft(),parameter_values:{endpoint:'@t.endpoint'}}]}));
  const build=t.mock.method(automation,'previewAutomationDraft',async()=>{throw new Error('Known missing inputs must not dispatch an automation model call');});
  const node=(id,kind,data={})=>({id,type:'agenticStep',data:{label:id,kind,...data}});
  const nodes=[node('request','trigger'),node('each','loop',{loopAction:'storyPackets',loopSourceKey:'input.items',loopMaxIterations:100}),...['story-assurance','test-case-generation','test-case-assurance','automation-engineer'].map(task=>node(task,'artifactTask',{artifactTask:task})),node('finish','output')];
  const workflow={id:'native-input-workflow',project_id:'project',app_type_id:'app',name:'Native input review',trigger_kind:'manual',status:'draft',nodes,edges:nodes.slice(1).map((item,index)=>({source:nodes[index].id,target:item.id}))};
  const started=await runtime.start(workflow,{request_id:'native-input-review',input_payload:{sprint_id:'sprint',items:[{story_id:story.id}]}},{id:'actor'});
  await runtime._internals.active.get(started.id)?.promise;
  const saved=rows.get(started.id);
  assert.equal(saved.status,'needs_review');
  assert.equal(build.mock.callCount(),0);
  const result=saved.node_results.find(item=>item.node_id==='automation-engineer');
  assert.equal(result.status,'completed');assert.equal(result.output.verification.status,'needs_input');
  assert.equal(saved.node_results.find(item=>item.node_id==='finish').status,'completed');
  assert.equal(saved.output_payload.results.length,1);
  const db=require('../src/db'),writes=[];
  t.mock.method(db,'transaction',operation=>async()=>operation());
  t.mock.method(db,'prepare',()=>({get:async()=>null,run:async()=>{}}));
  const app={inject:async input=>{writes.push(input);return{statusCode:201,json:()=>({id:'saved-manual'})};}};
  const req={user:{id:'actor'},body:{node_id:'automation-engineer',story_index:0,case_index:0,kind:'manual'}};
  const accept=require('../../../agentic/backend/workflows/acceptDraft').accept;
  const receipt=await accept(app,req,saved);
  assert.equal(receipt.id,'saved-manual');assert.equal(writes.length,1);
  await assert.rejects(accept(app,{...req,body:{...req.body,kind:'automation'}},saved),{statusCode:409});
  const unassessed=structuredClone(saved);unassessed.node_results.find(item=>item.node_id==='automation-engineer').execution_context.data[0].case_assurance[0].verification.status='needs_input';
  await assert.rejects(accept(app,req,unassessed),{statusCode:409});
  assert.equal(writes.length,1);
});
