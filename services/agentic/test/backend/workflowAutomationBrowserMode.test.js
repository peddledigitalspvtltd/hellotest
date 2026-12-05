const test = require('node:test');
const assert = require('node:assert/strict');
const tasks = require('../../backend/workflows/artifactTasks');
const { resolveAutomationDraftSteps } = require('@hellotest/platform/backend/src/utils/automationCaseType');
const permissions = require('@hellotest/platform/backend/services/permission.service');
const flags = require('@hellotest/platform/backend/services/featureFlag.service');
const apps = require('@hellotest/platform/backend/public/applicationAccess');
const stories = require('@hellotest/manual/backend/services/requirement.service');
const builder = require('@hellotest/automation/build');
const journal = require('../../backend/workflows/operationJournal');
const { failureInfo, withNode } = require('../../backend/workflows/runtimeEvents');

const story = { id: 'story', project_id: 'project', iteration_id: 'sprint', title: 'Search the catalog',
  description: 'Search the published catalog and inspect the requested item.', acceptance_criteria: ['The requested item is displayed.'] };
const step = (action, step_type) => ({ action, expected_result: 'The documented result is displayed.', ...(step_type ? { step_type } : {}) });
const variants = [
  { name: 'authored manual browser steps', steps: [step('Open https://catalog.example/', 'manual'), step('Search for the requested product', 'manual')], browser: true },
  { name: 'browser steps without a saved runtime', steps: [step('Open the product page')], browser: true },
  { name: 'explicit browser steps', steps: [step('Open the product page', 'web')], browser: true },
  { name: 'inferred HTTP steps', steps: [step('GET https://catalog.example/products/one', 'manual')], browser: false },
  { name: 'explicit HTTP steps', steps: [step('GET https://catalog.example/products/one', 'api')], browser: false },
  { name: 'mixed HTTP and manual browser steps', steps: [step('GET https://catalog.example/products/one', 'api'), step('Open the product page', 'manual')], browser: true },
  { name: 'native Android steps', automation_case_type: 'android', steps: [step('Launch the catalog application', 'android')], browser: false },
  { name: 'browser Gherkin', authoring_mode: 'gherkin', gherkin_document: 'Feature: Search\nScenario: Find a product\nGiven I open https://catalog.example/\nWhen I enter the product code\nThen the matching product is visible', steps: [], browser: true },
  { name: 'API Gherkin with a non-browser fixture', authoring_mode: 'gherkin', gherkin_document: 'Feature: Catalog API\nBackground: Existing product\nGiven an existing product record is available\nScenario: Read product\nWhen I GET https://catalog.example/products/one\nThen status equals 200', steps: [], browser: false },
];

for (const path of ['case-loop', 'legacy-story-packet']) {
  test(`${path} honors saved browser mode using the native runtime, with effect receipts for inferred browser actions`, async t => {
    t.mock.method(permissions, 'hasPermission', async () => true);
    t.mock.method(flags, 'areEnabled', async () => true);
    t.mock.method(apps, 'getAppType', async () => ({ id: 'app', project_id: 'project', kind: 'web' }));
    t.mock.method(stories, 'getRequirement', async () => story);
    const calls = [], effects = [];
    t.mock.method(builder, 'previewAutomationDraft', async input => {
      calls.push(input);
      const platform = resolveAutomationDraftSteps(input.draft, input.draft.steps, { appTypeKind: input.app_type_kind });
      return { steps: platform.steps, validation: { status: 'passed' }, verification_status: 'unverified' };
    });
    t.mock.method(journal, 'invoke', async (input, dispatch) => { effects.push(input); return dispatch(); });

    for (const variant of variants) {
      for (const mode of ['perform_steps', 'read_only', 'offline']) {
        await t.test(`${variant.name}: ${mode}`, async () => {
          calls.length = 0; effects.length = 0;
          const draft = { client_id: 'case', title: variant.name, description: 'Exercise the documented catalog behavior.',
            authoring_mode: 'structured', requirement_ids: [story.id], parameter_values: {}, ...variant };
          delete draft.name; delete draft.browser;
          const packet = { story_id: story.id, story_revision: tasks.revision(story), cases: [draft],
            case_assurance: [{ case_fingerprint: tasks.fingerprint(draft), verification: { status: 'passed' },
              assurance_review: { summary: 'The selected case is ready for a code-generation assessment.' } }] };
          const run = { id: 'run', project_id: 'project', app_type_id: 'app', input_payload: { sprint_id: 'sprint' },
            ...(path === 'case-loop' ? { loop_owner: 'each-test-case', iteration_index: 0,
              iteration_path: ['each-story', 0, 'each-test-case', 0] } : {}) };
          const node = { id: 'automation', data: { kind: 'artifactTask', artifactTask: 'automation-engineer',
            automationBrowserMode: mode, automationStartUrl: 'https://catalog.example/' } };
          const result = await tasks.execute({ run, node, sources: [], user: { id: 'actor' }, signal: new AbortController().signal,
            onProgress: async () => {}, context: { input: [packet], ...(path === 'case-loop' ? { item: draft } : {}) } });
          assert.equal(calls.length, 1, 'The complete case is generated exactly once.');
          assert.equal(calls[0].presentation, 'artifact');
          const interactive = mode === 'perform_steps' && variant.browser;
          assert.equal(calls[0].allow_browser_actions, interactive);
          assert.equal(calls[0].inspect_browser, variant.browser && mode !== 'offline', 'Only web-containing cases request browser inspection.');
          assert.equal(calls[0].retry_browser_startup, variant.browser && mode !== 'offline');
          assert.equal(effects.length, Number(interactive), 'Every permitted browser mutation is covered by the operation journal.');
          if (interactive) {
            assert.equal(effects[0].input.story_id, story.id);
            assert.equal(effects[0].input.case_fingerprint, tasks.fingerprint(draft));
            assert.deepEqual(effects[0].run.iteration_path.slice(-3), ['automation', story.id, 0]);
          }
          assert.equal(result.__workflow_result.output.verification.status, 'passed');
        });
      }
    }
  });
}

test('the API Automation Agent builds native requests with no browser target or effect journal', async t => {
  const fixture = progressFixture(t, [step('GET https://catalog.example/products/one', 'api')]);
  Object.assign(fixture.node.data, { automationRuntime: 'api', automationBrowserMode: 'perform_steps', automationVerificationMode: 'verify' });
  delete fixture.node.data.automationStartUrl;
  const build = t.mock.method(builder, 'previewAutomationDraft', async input => ({
    steps: resolveAutomationDraftSteps(input.draft, input.draft.steps).steps,
    validation: { status: 'passed' }
  }));
  const effects = t.mock.method(journal, 'invoke', async (_input, dispatch) => dispatch());
  const result = await tasks.execute({ run: fixture.run, node: fixture.node, sources: [], user: { id: 'actor' },
    onProgress: async () => {}, context: { input: [fixture.packet], item: fixture.draft } });
  assert.equal(build.mock.callCount(), 1);
  const input = build.mock.calls[0].arguments[0];
  assert.equal(input.draft.automation_start_url, undefined);
  assert.equal(input.inspect_browser, false);
  assert.equal(input.allow_browser_actions, false);
  assert.equal(input.verification_mode, 'generate_only');
  assert.equal(effects.mock.callCount(), 0);
  assert.equal(result.__workflow_result.output.data[0].automation[0].steps[0].step_type, 'api');
});

test('explicit Automation Agents report incompatible authored steps as a case input gap before dispatch', async t => {
  for (const [runtime, steps] of [['api', [step('Click Search', 'web')]], ['web', [step('GET https://catalog.example/products/one', 'api')]]]) {
    await t.test(runtime, async t => {
      const fixture = progressFixture(t, steps);
      fixture.node.data.automationRuntime = runtime;
      fixture.node.data.automationBrowserMode = 'perform_steps';
      const build = t.mock.method(builder, 'previewAutomationDraft', async () => assert.fail('Incompatible case dispatched'));
      const result = await tasks.execute({ run: fixture.run, node: fixture.node, sources: [], user: { id: 'actor' },
        onProgress: async () => {}, context: { input: [fixture.packet], item: fixture.draft } });
      const [row] = result.__workflow_result.output.data;
      assert.equal(row.automation_input_required[0].code, 'AUTOMATION_NODE_RUNTIME_MISMATCH');
      assert.equal(row.automation[0], null);
      assert.equal(build.mock.callCount(), 0);
    });
  }
});

test('case-scoped native source failure retains exact Story/case attribution and its uncertain operation receipt', async t => {
  const fixture = progressFixture(t, [step('Click the search field and verify focus.', 'web')]);
  const first = { ...fixture.draft, client_id: 'case-first' }, selected = { ...fixture.draft, client_id: 'case-second' };
  fixture.packet.cases = [first, selected];
  fixture.packet.case_assurance = [first, selected].map(draft => ({ case_fingerprint: tasks.fingerprint(draft), verification: { status: 'passed' }, assurance_review: { summary: 'Ready.' } }));
  fixture.run.iteration_index = 1;fixture.run.iteration_path = ['each-story', 0, 'each-test-case', 1];
  fixture.node.data.automationBrowserMode = 'perform_steps';
  const failure = Object.assign(new Error('PRIVATE_NATIVE_SOURCE'), { code: 'AUTOMATION_UPSTREAM_SOURCE_INVALID', statusCode: 422,
    publicMessage: 'Automation section 5 failed executable source validation.', section_order: 5,
    operation_id: 'op-source-validation', outcome_unknown: true, nonRetryable: true, retryable: false });
  const dispatch=t.mock.method(builder,'previewAutomationDraft',async()=>{throw failure;});
  const receipt=t.mock.method(journal,'invoke',async(_input,send)=>send());
  await assert.rejects(tasks.execute({ run: fixture.run, node: fixture.node, sources: [], user: { id: 'actor' }, signal: new AbortController().signal,
    onProgress: async()=>{}, context:{ input:[fixture.packet],item:selected } }), error => {
      assert.equal(error,failure,'Attribution does not replace the native error or receipt.');
      assert.equal(error.effect_dispatched,true);assert.equal(error.operation_id,'op-source-validation');assert.equal(error.outcome_unknown,true);
      assert.equal(Object.getOwnPropertyDescriptor(error,'workflow_artifact').enumerable,false);
      const publicFailure=failureInfo(withNode(error,fixture.run,fixture.node));
      assert.deepEqual(publicFailure.artifact,{artifact_task:'automation-engineer',story_id:'story',case_index:1,case_client_id:'case-second'});
      assert.deepEqual(publicFailure.origin.iteration_path,['each-story',0,'each-test-case',1]);
      assert.equal(publicFailure.category,'outcome_unknown');assert.equal(publicFailure.failure_category,'validation');
      assert.equal(publicFailure.reconciliation_required,true);assert.equal(publicFailure.retryable,false);
      assert.doesNotMatch(JSON.stringify(publicFailure),/PRIVATE_NATIVE_SOURCE/);
      return true;
    });
  assert.equal(dispatch.mock.callCount(),1);assert.equal(receipt.mock.callCount(),1);
});

test('known source failures after acknowledged browser actions return a journaled case result without an uncertain outcome',async t=>{
  const fixture=progressFixture(t,[step('Click Search','web')]);
  fixture.node.data.automationBrowserMode='perform_steps';
  t.mock.method(builder,'previewAutomationDraft',async()=>{
    throw Object.assign(new Error('PRIVATE_SOURCE'),{code:'AUTOMATION_UPSTREAM_SOURCE_INVALID',statusCode:422,section_order:1,effect_dispatched:true,outcome_unknown:false});
  });
  const journaled=t.mock.method(journal,'invoke',async(_input,dispatch)=>dispatch());
  const result=await tasks.execute({run:fixture.run,node:fixture.node,sources:[],user:{id:'actor'},signal:new AbortController().signal,
    onProgress:async()=>{},context:{input:[fixture.packet],item:fixture.draft}});
  const [failure]=result.__workflow_result.output.data[0].automation_failures;
  assert.equal(journaled.mock.callCount(),1);
  assert.equal(failure.code,'AUTOMATION_UPSTREAM_SOURCE_INVALID');
  assert.equal(failure.retryable,false);
  assert.equal(failure.reconciliation_required,undefined);
  assert.equal(failure.section_order,1);
  assert.match(failure.resolution.retry,/checking prior actions/);
  assert.doesNotMatch(JSON.stringify(failure),/PRIVATE_SOURCE/);
});

test('a bounded Build recovery failure stays on its exact acknowledged case and permits a sibling build', async t => {
  const fixture = progressFixture(t, [step('Click Search', 'web')]);
  fixture.node.data.automationBrowserMode = 'perform_steps';
  const sibling = { ...fixture.draft, client_id: 'sibling', title: 'Search independently' };
  fixture.packet.cases = [fixture.draft, sibling];
  fixture.packet.case_assurance = fixture.packet.cases.map(draft => ({
    case_fingerprint: tasks.fingerprint(draft), verification: { status: 'passed' }, assurance_review: { summary: 'Ready.' }
  }));
  const models = t.mock.method(builder, 'previewAutomationDraft', async input => {
    if (input.draft.client_id === fixture.draft.client_id) throw Object.assign(new Error('PRIVATE_BROWSER_RESULT'), {
      code:'AUTOMATION_UPSTREAM_MODEL_PROPOSAL_STALLED', statusCode:422, section_order:1, effect_dispatched:true, outcome_unknown:false,
      completed_sections:0, total_sections:1,
      validation_feedback:[{step_id:'verify-search-result',code:'AUTOMATION_UPSTREAM_BLOCKER_EVIDENCE_INVALID',message:'PRIVATE_MODEL_PROPOSAL'}]
    });
    return { steps: resolveAutomationDraftSteps(input.draft, input.draft.steps).steps, validation: { status: 'passed' } };
  });
  const receipts = t.mock.method(journal, 'invoke', async (input, dispatch) => ({
    ...await dispatch(), operation_receipt: { id: `effect-${input.run.iteration_path.at(-1)}`, state: 'response_received' }
  }));
  const runCase = (draft, index) => tasks.execute({
    run: { ...fixture.run, iteration_index: index, iteration_path: ['each-story', 0, 'each-test-case', index] },
    node: fixture.node, user: { id: 'actor' }, signal: new AbortController().signal,
    onProgress: async () => {}, context: { input: [fixture.packet], item: draft }
  });
  const first = (await runCase(fixture.draft, 0)).__workflow_result.output;
  const [failure] = first.data[0].automation_failures;
  assert.equal(first.verification.status, 'needs_input');
  assert.equal(failure.client_id, fixture.draft.client_id);
  assert.equal(failure.code, 'AUTOMATION_UPSTREAM_MODEL_PROPOSAL_STALLED');
  assert.equal(failure.operation_id, 'effect-0');
  assert.equal(failure.section_order, 1);
  assert.equal(failure.completed_sections, 0);
  assert.equal(failure.total_sections, 1);
  assert.equal(failure.retryable, false);
  assert.equal(failure.validation_feedback[0].code,'AUTOMATION_UPSTREAM_BLOCKER_EVIDENCE_INVALID');
  assert.match(failure.validation_feedback[0].message,/Check the result directly/);
  assert.doesNotMatch(JSON.stringify(first),/PRIVATE_BROWSER_RESULT|PRIVATE_MODEL_PROPOSAL/);
  const second = (await runCase(sibling, 1)).__workflow_result.output;
  assert.equal(second.verification.status, 'passed');
  assert.equal(second.data[0].automation[0].client_id, sibling.client_id);
  assert.equal(models.mock.callCount(), 2);
  assert.equal(receipts.mock.callCount(), 2);
});

test('a provider outage after an acknowledged browser action stops the Sprint and keeps the original operation receipt',async t=>{
  const fixture=progressFixture(t,[step('Click Search','web')]);
  fixture.node.data.automationBrowserMode='perform_steps';
  const build=t.mock.method(builder,'previewAutomationDraft',async()=>{
    throw Object.assign(new Error('PRIVATE_PROVIDER_BODY'),{code:'LLM_PROVIDER_UNAVAILABLE',statusCode:503,effect_dispatched:true,outcome_unknown:false});
  });
  const receipt=t.mock.method(journal,'invoke',async(_input,dispatch)=>{
    const terminal=await dispatch();
    assert.equal(terminal.systemic_failure,true);
    assert.equal(terminal.case_failure.retryable,false);
    return {...terminal,operation_receipt:{id:'known-case-effect',state:'response_received'}};
  });
  await assert.rejects(tasks.execute({run:fixture.run,node:fixture.node,sources:[],user:{id:'actor'},signal:new AbortController().signal,
    onProgress:async()=>{},context:{input:[fixture.packet],item:fixture.draft}}),error=>{
    assert.equal(error.systemic_failure,true);
    const diagnostic=failureInfo(error);
    assert.equal(diagnostic.code,'LLM_PROVIDER_UNAVAILABLE');
    assert.equal(diagnostic.operation_id,'known-case-effect');
    assert.equal(diagnostic.reconciliation_required,undefined);
    assert.equal(diagnostic.retryable,false);
    assert.doesNotMatch(JSON.stringify(diagnostic),/PRIVATE_PROVIDER_BODY/);
    return true;
  });
  assert.equal(receipt.mock.callCount(),1);
  assert.equal(build.mock.callCount(),1);
});

test('provider request-size and response-contract errors stay isolated to the current Sprint case',async t=>{
  const {createLlmProviderError}=require('@hellotest/platform/backend/src/utils/upstreamLlmError');
  for(const [code,createError] of [
    ['LLM_RATE_LIMIT_REQUEST_TOO_LARGE',()=>createLlmProviderError({status:429,detail:'This request is too large for the provider token limit'})],
    ['LLM_CONTEXT_LIMIT',()=>Object.assign(new Error('PRIVATE_PROVIDER_REQUEST'),{code:'AI_REQUEST_REJECTED',provider_failure_code:'LLM_CONTEXT_LIMIT',statusCode:502})],
    ['AI_MANAGED_SCHEMA_INVALID',()=>Object.assign(new Error('PRIVATE_MODEL_RESPONSE'),{code:'AI_MANAGED_SCHEMA_INVALID',statusCode:502})]
  ])for(const dispatched of [false,true])await t.test(`${code} after browser dispatch ${dispatched}`,async t=>{
    const fixture=progressFixture(t,[step('Click Search','web')]);
    fixture.node.data.automationBrowserMode='perform_steps';
    const error=Object.assign(createError(),{effect_dispatched:dispatched,outcome_unknown:false});
    const build=t.mock.method(builder,'previewAutomationDraft',async()=>{throw error;});
    t.mock.method(builder,'isPreviewFailureBeforeBrowserEffect',failure=>failure===error&&!dispatched);
    t.mock.method(journal,'invoke',async(_input,dispatch)=>{
      const terminal=await dispatch();
      assert.equal(terminal.systemic_failure,undefined);
      return {...terminal,operation_receipt:{id:'confirmed-case-effect',state:'response_received'}};
    });
    const result=await tasks.execute({run:fixture.run,node:fixture.node,sources:[],user:{id:'actor'},signal:new AbortController().signal,
      onProgress:async()=>{},context:{input:[fixture.packet],item:fixture.draft}});
    const [failure]=result.__workflow_result.output.data[0].automation_failures;
    assert.equal(failure.code,code);
    assert.equal(failure.retryable,false);
    assert.equal(failure.operation_id,dispatched?'confirmed-case-effect':undefined);
    assert.doesNotMatch(JSON.stringify(failure),/PRIVATE_/);
    assert.equal(build.mock.callCount(),1);
  });
});

test('the Sprint node puts saved intent and guardrails in the managed LLM request and keeps pinned case goals in task data',async t=>{
  const fixture=progressFixture(t,[{...step('Click Search','web'),expected_result:'The named title appears under Results'}]);
  fixture.node.data={...fixture.node.data,automationBrowserMode:'perform_steps',task:'Find the exact catalog title',
    instructions:'Use the existing Results section.',guardrails:'Stay in the configured catalog.',reviewCriteria:'Compare the exact title.'};
  t.mock.method(journal,'invoke',async(_input,dispatch)=>dispatch());
  const trace=require('@hellotest/platform/backend/src/utils/llmTraceContext');
  const llm=require('@hellotest/platform/backend/src/utils/aiFeatureRuntime');
  const expected=fixture.draft.steps[0].expected_result;
  t.mock.method(builder,'previewAutomationDraft',async input=>{
    const task=JSON.parse(input.additional_context);
    assert.equal(task.selected_story.ref,'requirement:story');
    assert.equal(task.selected_story.story_revision,tasks.revision(story));
    assert.equal(input.draft.steps[0].expected_result,expected);
    const data=JSON.stringify({current_section:input.draft.steps[0],workflow:task});
    const managed=await trace.run({generation_scope:'upstream_browser_actor',automation_browser_loop:true,automation_case_generation:true},
      ()=>llm.apply({body:JSON.stringify({model:'fixture',messages:[{role:'user',content:data}]})},{featureKey:tasks.taskUsageKey('automation-engineer')}));
    const [system,actorInput]=JSON.parse(managed.init.body).messages;
    for(const intent of ['Find the exact catalog title','Use the existing Results section.','Stay in the configured catalog.','Compare the exact title.']) assert.ok(system.content.includes(intent));
    assert.equal(JSON.parse(actorInput.content).current_section.expected_result,expected);
    return {steps:resolveAutomationDraftSteps(input.draft,input.draft.steps).steps,validation:{status:'passed'},verification_status:'unverified'};
  });
  const configuration=require('../../backend/workflows/nodeAiConfiguration');
  const result=await configuration.runNode(fixture.node,{revision:'saved-workflow-revision'},()=>tasks.execute({run:fixture.run,node:fixture.node,
    sources:[],user:{id:'actor'},signal:new AbortController().signal,onProgress:async()=>{},context:{input:[fixture.packet],item:fixture.draft}}));
  assert.equal(result.__workflow_result.output.data[0].automation[0].verification_status,'unverified');
});

test('a saved manual Test Case drives the native workflow builder directly, with exact lineage and an optional isolated verification receipt',async t=>{
  t.mock.method(permissions,'hasPermission',async()=>true);
  t.mock.method(flags,'areEnabled',async()=>true);
  const saved={id:'manual-case',display_id:'TC-10',title:'Search catalog',description:'Find the named fixture',revision:3,
    automated:'no',app_type_id:'app',app_type_kind:'web',authoring_mode:'structured',
    parameter_values:{'t.term':'book','t.catalog_filter':'filter-{{randomString:8}}'}};
  t.mock.method(require('@hellotest/testing/backend/services/testCase.service'),'getTestCase',async()=>saved);
  t.mock.method(require('@hellotest/testing/backend/services/testCaseScope.service'),'resolveTestCaseProjectIds',async()=>['project']);
  t.mock.method(require('@hellotest/testing/backend/services/testEnvironment.service'),'getTestEnvironment',async()=>({id:'test',project_id:'project',app_type_id:'app',base_url:'https://catalog.example/'}));
  const authored=[{id:'saved-step',step_order:1,step_type:'manual',action:'Search for @t.term with @t.catalog_filter',expected_result:'The matching title is visible'}];
  t.mock.method(require('@hellotest/testing/backend/services/testStep.service'),'getTestSteps',async()=>authored);
  t.mock.method(journal,'invoke',async(_input,dispatch)=>dispatch());
  const verifiedBuild=async ({draft,verification_mode,verification_driver})=>{
    const native = resolveAutomationDraftSteps(draft,draft.steps).steps;
    const steps = native.map(section=>({...section,automation_code:"await expect(page.getByText('book')).toBeVisible();"}));
    const sampledValues = {'t.term':'book','t.catalog_filter':'filter-sample01'};
    return {steps,parameter_values:sampledValues,draft:{parameter_values:sampledValues},validation:{status:'passed'},verification_status:'verified',
      verification:{status:'passed',verification_id:'verify-1',mode:verification_mode,execution_driver:verification_driver,
        phase:'complete',execution_status:'passed',browser:'chromium',assertion_count:1,
        source_fingerprint:builder.draftVerificationFingerprint(steps)},
      executable:{filename:'automation.spec.ts',language:'typescript',framework:'playwright',code:'fixture source'}};
  };
  const build=t.mock.method(builder,'previewAutomationDraft',verifiedBuild);
  const options={run:{id:'run',project_id:'project',app_type_id:'app',input_payload:{manual_test_case_id:'manual-case'}},
    node:{id:'build',data:{kind:'artifactTask',artifactTask:'automation-engineer',automationRuntime:'web',automationSource:'manual_case',automationBrowserMode:'perform_steps',
      automationVerificationMode:'verify_cli',testEnvironmentId:'test'}},user:{id:'actor'},signal:new AbortController().signal,onProgress:async()=>{},context:{input:{}}};
  const result=await tasks.execute(options);
  const row=result.__workflow_result.output.data;
  assert.equal(row.manual_case.id,'manual-case');
  assert.equal(row.manual_case.revision,3);
  assert.deepEqual(row.test_data.parameter_sources,{'t.term':{source:'case'},'t.catalog_filter':{source:'case_template'}});
  assert.deepEqual(row.automation.parameter_values,saved.parameter_values);
  assert.deepEqual(row.automation.draft.parameter_values,saved.parameter_values);
  assert.equal(row.automation.verification.verification_id,'verify-1');
  assert.equal(row.automation.execution_evidence.verification,'passed');
  assert.equal(build.mock.callCount(),1);
  const input=build.mock.calls[0].arguments[0];
  assert.deepEqual(input.draft.manual_test_case_ids,['manual-case']);
  assert.equal(input.draft.steps[0].expected_result,authored[0].expected_result);
  assert.equal(input.presentation,'artifact');
  assert.equal(input.verification_mode,'verify');
  assert.equal(input.verification_driver,'playwright_test_cli');
  assert.equal(input.allow_browser_actions,true);
  options.node.data.automationVerificationMode = 'verify_repair';
  const recovered = (await tasks.execute(options)).__workflow_result.output;
  const recoveryInput = build.mock.calls[1].arguments[0];
  assert.equal(recoveryInput.verification_mode, 'verify_repair');
  assert.equal(recoveryInput.verification_driver, 'native');
  assert.equal(recovered.data.automation.execution_evidence.verification, 'passed');
  t.mock.method(builder,'previewAutomationDraft',async input=>{
    const result=await verifiedBuild(input);
    result.steps[0].automation_code="await expect(page.getByText('different')).toBeVisible();";
    return result;
  });
  const changedSource=(await tasks.execute(options)).__workflow_result.output;
  assert.equal(changedSource.verification.status,'needs_input');
  assert.equal(changedSource.data.automation.verification_status,'unverified');
  assert.equal(changedSource.data.automation.execution_evidence.verification,'receipt_mismatch');
  t.mock.method(builder,'previewAutomationDraft',verifiedBuild);
  options.node.data.automationVerificationMode = 'generate_only';
  const unsolicitedReceipt=(await tasks.execute(options)).__workflow_result.output;
  assert.equal(unsolicitedReceipt.verification.status,'needs_input');
  assert.equal(unsolicitedReceipt.data.automation.verification_status,'unverified');
  assert.equal(unsolicitedReceipt.data.automation.execution_evidence.verification,'receipt_mismatch');
  options.node.data.automationVerificationMode = 'verify_repair';
  t.mock.method(builder,'previewAutomationDraft',async({draft})=>({steps:resolveAutomationDraftSteps(draft,draft.steps).steps,validation:{status:'passed'},
    verification_status:'verified',verification:{status:'passed'}}));
  const missingReceipt=(await tasks.execute(options)).__workflow_result.output;
  assert.equal(missingReceipt.verification.status,'needs_input');
  assert.equal(missingReceipt.data.automation.verification_status,'unverified');
  assert.equal(missingReceipt.data.automation.execution_evidence.verification,'receipt_missing');
  t.mock.method(builder,'previewAutomationDraft',async({draft})=>({steps:resolveAutomationDraftSteps(draft,draft.steps).steps.map(section=>({...section,expected_result:'A different outcome'})),
    validation:{status:'passed'},verification_status:'unverified'}));
  const changedIntent=(await tasks.execute(options)).__workflow_result.output;
  assert.equal(changedIntent.data.automation_failure.code,'AUTOMATION_BUILD_INCOMPLETE');
  assert.equal(changedIntent.data.automation,undefined);
  t.mock.method(builder,'previewAutomationDraft',async input=>{
    const result=await verifiedBuild(input);
    result.steps[0].step_type='api';
    return result;
  });
  const changedRuntime=(await tasks.execute(options)).__workflow_result.output;
  assert.equal(changedRuntime.data.automation_failure.code,'AUTOMATION_BUILD_INCOMPLETE');
  assert.equal(changedRuntime.data.automation,undefined);
  t.mock.method(journal,'invoke',async(_input,dispatch)=>({...await dispatch(),operation_receipt:{id:'op-known'}}));
  t.mock.method(builder,'previewAutomationDraft',async()=>{
    throw Object.assign(new Error('This step needs fixture state.'),{code:'AUTOMATION_DEPENDENCY_MISSING',statusCode:422,
      effect_dispatched:true,outcome_unknown:false,blocked_steps:[{step_id:'saved-step',required_context:['A test product']}]});
  });
  const blocked=(await tasks.execute(options)).__workflow_result.output;
  assert.equal(blocked.verification.status,'needs_input');
  assert.equal(blocked.data.automation_input_required.operation_id,'op-known');
  assert.equal(blocked.data.automation_input_required.review_prior_actions,true);
  assert.deepEqual(blocked.data.automation_input_required.required_context,['A test product']);
  t.mock.method(builder,'previewAutomationDraft',async({draft})=>({steps:draft.steps,validation:{status:'passed'},verification:{outcome_unknown:true,verification_id:'verify-uncertain'}}));
  await assert.rejects(tasks.execute(options), error=>error.code==='AUTOMATION_VERIFICATION_OUTCOME_UNKNOWN'
    && failureInfo(error).reconciliation_required===true && failureInfo(error).verification_id==='verify-uncertain');
});

test('a saved intent-only case uses the requested or unambiguous runtime and accepts only its host-planned sections',async t=>{
  t.mock.method(permissions,'hasPermission',async()=>true);
  t.mock.method(flags,'areEnabled',async()=>true);
  const saved={id:'brief',title:'Confirm catalog entry',description:'Open the catalog at https://catalog.example/ and confirm the selected title appears.',revision:4,
    automated:'no',app_type_id:'app',app_type_kind:'web',authoring_mode:'structured',parameter_values:{}};
  t.mock.method(require('@hellotest/testing/backend/services/testCase.service'),'getTestCase',async()=>saved);
  t.mock.method(require('@hellotest/testing/backend/services/testCaseScope.service'),'resolveTestCaseProjectIds',async()=>['project']);
  t.mock.method(require('@hellotest/testing/backend/services/testStep.service'),'getTestSteps',async()=>[]);
  let changed=false;
  const built=t.mock.method(builder,'previewAutomationDraft',async input=>{
    const type=input.draft.automation_case_type;
    const planned={id:'planned-1',step_order:1,step_type:type,action:'Inspect the selected catalog entry',expected_result:'The selected title appears'};
    await input.onProgress({phase:'automation.agent.flow.planned',details:{flow_source:'agent_brief',
      steps:[{...planned,step_id:planned.id}]}});
    await input.onProgress({phase:'automation.agent.section.started',details:{step_id:planned.id}});
    const section=changed?{...planned,expected_result:'A different title appears'}:planned;
    return {flow_source:'agent_brief',steps:[section],validation:{status:'passed'},verification_status:'unverified'};
  });
  const progress=[];
  const args={run:{id:'run',project_id:'project',app_type_id:'app',input_payload:{manual_test_case_id:'brief'}},
    node:{id:'build',data:{kind:'artifactTask',artifactTask:'automation-engineer',automationRuntime:'auto',automationSource:'manual_case'}},
    user:{id:'actor'},signal:new AbortController().signal,onProgress:async event=>progress.push(event),context:{input:{}}};
  const first=(await tasks.execute(args)).__workflow_result.output;
  assert.equal(first.data.manual_case.revision,4);
  assert.equal(first.data.automation.steps[0].step_type,'web');
  assert.equal(first.data.automation.verification_status,'unverified');
  assert.equal(progress.find(event=>event.automation_progress.active_phase==='automation.agent.section.started').automation_progress.total_sections,1);
  const input=built.mock.calls[0].arguments[0];
  assert.equal(input.inspect_browser,true);assert.equal(input.allow_browser_actions,false);
  assert.equal(input.draft.automation_start_url,'https://catalog.example/');
  assert.equal(input.draft.description,saved.description);assert.deepEqual(input.draft.steps,[]);
  assert.equal(input.additional_context,undefined,'Use the saved intent as the planning brief, not the node defaults');
  changed=true;
  const altered=(await tasks.execute(args)).__workflow_result.output;
  assert.equal(altered.data.automation,undefined);
  assert.equal(altered.data.automation_failure.code,'AUTOMATION_BUILD_INCOMPLETE');
  changed=false;
  saved.app_type_kind='unified';
  await assert.rejects(tasks.execute(args),{code:'AUTOMATION_CASE_STEPS_INVALID'});
  args.node.data.automationRuntime='api';
  const api=(await tasks.execute(args)).__workflow_result.output;
  assert.equal(api.data.automation.steps[0].step_type,'api');
  assert.equal(api.data.manual_case.source_fingerprint,first.data.manual_case.source_fingerprint);
  assert.equal(built.mock.calls.at(-1).arguments[0].inspect_browser,false);
  saved.authoring_mode='gherkin';
  await assert.rejects(tasks.execute(args),{code:'AUTOMATION_CASE_STEPS_INVALID'});
  saved.authoring_mode='structured';saved.description='';
  await assert.rejects(tasks.execute(args),{code:'AUTOMATION_CASE_STEPS_INVALID'});
  assert.equal(built.mock.callCount(),3);
});

test('offline API and mixed builds of saved manual cases retain requested inputs and keep provider outages systemic',async t=>{
  t.mock.method(permissions,'hasPermission',async()=>true);
  t.mock.method(flags,'areEnabled',async()=>true);
  t.mock.method(require('@hellotest/testing/backend/services/testCase.service'),'getTestCase',async()=>({
    id:'manual-case',title:'Check catalog',revision:3,automated:'no',app_type_id:'app',app_type_kind:'web',
    authoring_mode:'structured',test_data_set_ids:['catalog-data']
  }));
  t.mock.method(require('@hellotest/testing/backend/services/testCaseScope.service'),'resolveTestCaseProjectIds',async()=>['project']);
  t.mock.method(require('@hellotest/testing/backend/services/testDataSet.service'),'getTestDataSet',async id=>({
    id,project_id:'project',app_type_id:'app',mode:'table',rows:[{itemId:'fixture-catalog-item'}]
  }));
  const apiStep={...step('Read the catalog item','api'),id:'api-step',step_order:1,
    api_request:{method:'GET',url:'https://catalog.example/products/@t.itemId'}};
  for (const runtime of ['api','auto']) await t.test(runtime,async t=>{
    const authored=runtime==='api' ? [apiStep] : [apiStep,{...step('Open the matching catalog product','web'),id:'web-step',step_order:2}];
    t.mock.method(require('@hellotest/testing/backend/services/testStep.service'),'getTestSteps',async()=>authored);
    const options={run:{id:'run',project_id:'project',app_type_id:'app',input_payload:{manual_test_case_id:'manual-case'}},
      node:{id:'build',data:{kind:'artifactTask',artifactTask:'automation-engineer',automationRuntime:runtime,automationSource:'manual_case',automationBrowserMode:'offline'}},
      user:{id:'actor'},signal:new AbortController().signal,onProgress:async()=>{},context:{input:{}}};
    const build=t.mock.method(builder,'previewAutomationDraft',async input=>{
      assert.deepEqual(input.draft.test_data_set_ids,['catalog-data']);
      assert.equal(input.test_data_set_id,'catalog-data');
      assert.equal(input.draft.steps[0].api_request.url,'https://catalog.example/products/@r.itemid');
      assert.doesNotMatch(JSON.stringify(input.draft), /fixture-catalog-item/);
      assert.equal(input.inspect_browser,false);
      assert.equal(input.allow_browser_actions,false);
      assert.equal(input.verification_mode,'generate_only');
      throw Object.assign(new Error('Missing dataset value.'),{statusCode:422,code:'AUTOMATION_DEPENDENCY_MISSING',
        blocked_steps:[{step_id:'api-step',reason:'The request needs an item ID.',required_parameters:['@t.itemId']}]});
    });
    const blocked=(await tasks.execute(options)).__workflow_result.output;
    assert.equal(blocked.data.manual_case.id,'manual-case');
    assert.equal(blocked.verification.status,'needs_input');
    assert.deepEqual(blocked.data.automation_input_required.required_parameters,['@t.itemId']);
    assert.equal(blocked.data.automation_input_required.blocked_steps[0].reason,'The request needs an item ID.');
    assert.equal(build.mock.callCount(),1);
    t.mock.method(builder,'previewAutomationDraft',async()=>{
      throw Object.assign(new Error('Provider unavailable.'),{statusCode:503,code:'LLM_PROVIDER_UNAVAILABLE'});
    });
    await assert.rejects(tasks.execute(options),{code:'LLM_PROVIDER_UNAVAILABLE'});
  });
});

test('manual workflow retains achievable sections and the exact input gap for an incomplete runtime dataset', async t => {
  t.mock.method(permissions, 'hasPermission', async () => true);
  t.mock.method(flags, 'areEnabled', async () => true);
  t.mock.method(require('@hellotest/testing/backend/services/testCase.service'), 'getTestCase', async () => ({
    id: 'manual-case', title: 'Review catalog rows', revision: 1, automated: 'no', app_type_id: 'app', app_type_kind: 'web',
    authoring_mode: 'structured', test_data_set_ids: ['selected']
  }));
  t.mock.method(require('@hellotest/testing/backend/services/testCaseScope.service'), 'resolveTestCaseProjectIds', async () => ['project']);
  t.mock.method(require('@hellotest/testing/backend/services/testStep.service'), 'getTestSteps', async () => [
    { ...step('Open the catalog', 'web'), id: 'open', step_order: 1 },
    { ...step('Search for @r.product', 'web'), id: 'search', step_order: 2 }
  ]);
  t.mock.method(require('@hellotest/testing/backend/services/testDataSet.service'), 'getTestDataSet', async id => ({
    id, project_id: 'project', app_type_id: 'app', mode: 'table', rows: [{ product: 'fixture value' }, { region: 'Other' }]
  }));
  const build = t.mock.method(builder, 'previewAutomationDraft', async input => {
    assert.equal(input.allow_browser_actions, false);
    const [open, search] = input.draft.steps;
    return { completion_status:'partial', completed_step_ids:[open.id], completed_sections:1, total_sections:2,
      steps:[{...open,automation_code:'await page.getByRole("heading", {name: "Catalog"}).waitFor();'}, {...search,automation_code:null}],
      validation:{status:'partial'}, blocked_steps:[{step_id:search.id,reason:'The selected dataset does not supply the product.',required_parameters:['@r.product']}],
      executable:{code:'MUST_NOT_EXPORT_PARTIAL'}, verification_status:'unverified' };
  });
  const result = await tasks.execute({
    run: { id: 'run', project_id: 'project', app_type_id: 'app', input_payload: { manual_test_case_id: 'manual-case' } },
    node: { id: 'build', data: { kind: 'artifactTask', artifactTask: 'automation-engineer', automationRuntime: 'web',
      automationSource: 'manual_case', automationBrowserMode: 'offline' } },
    user: { id: 'actor' }, onProgress: async () => {}, context: { input: {} }
  });
  const output = result.__workflow_result.output;
  assert.equal(build.mock.callCount(), 1);
  assert.equal(output.verification.status, 'needs_input');
  assert.equal(output.outcome, 'automation_partial');
  assert.deepEqual(output.data.automation.required_inputs.required_parameters, ['@r.product']);
  assert.deepEqual(output.data.automation.completed_step_ids, ['open']);
  assert.deepEqual(output.data.automation.pending_step_ids, ['search']);
  assert.equal(output.data.automation.executable,null);
  assert.deepEqual(output.data.test_data.missing_parameter_details, [{ parameter: 'r.product', reason: 'dataset_binding_missing', step_orders: [2] }]);
  assert.doesNotMatch(JSON.stringify(output), /fixture value|MUST_NOT_EXPORT_PARTIAL/);
});

test('manual workflow Build can use a selected node dataset without changing the source case or replacing environment inputs', async t => {
  let allowDataView = true, dataSetApp = 'app';
  t.mock.method(permissions, 'hasPermission', async (_actor, code) => code !== 'data.view' || allowDataView);
  t.mock.method(flags, 'areEnabled', async () => true);
  const saved = { id:'manual-case', title:'Create a project', revision:1, automated:'no', app_type_id:'app', app_type_kind:'web',
    authoring_mode:'structured', parameter_values:{ project_name:'[Required: Test Data]', description:'' } };
  t.mock.method(require('@hellotest/testing/backend/services/testCase.service'), 'getTestCase', async () => saved);
  t.mock.method(require('@hellotest/testing/backend/services/testCaseScope.service'), 'resolveTestCaseProjectIds', async () => ['project']);
  t.mock.method(require('@hellotest/testing/backend/services/testStep.service'), 'getTestSteps', async () => [
    { ...step('Sign in using @r.username and @r.password', 'web'), id:'sign-in', step_order:1 },
    { ...step('Enter @t.project_name and leave @t.description blank', 'web'), id:'create', step_order:2 }
  ]);
  const environmentRevision = '2026-12-04T00:00:00.000Z';
  const dataRevision = '2026-12-04T00:01:00.000Z';
  t.mock.method(require('@hellotest/testing/backend/services/testEnvironment.service'), 'getTestEnvironment', async id => ({
    id, project_id:'project', app_type_id:'app', base_url:'https://projects.example/', updated_at:environmentRevision,
    variables:[{ key:'username', value:'ENVIRONMENT_USER' }, { key:'password', is_secret:true, has_stored_value:true }] }));
  const dataSet = t.mock.method(require('@hellotest/testing/backend/services/testDataSet.service'), 'getTestDataSet', async id => ({
    id, project_id:'project', app_type_id:dataSetApp, mode:'table', updated_at:dataRevision,
    rows:[{ 't.project_name':'ROW_PROJECT_TEMPLATE-{{randomString:12}}', 't.description':'ROW_DESCRIPTION', username:'ROW_USER', password:'ROW_PASSWORD' }] }));
  const build = t.mock.method(builder, 'previewAutomationDraft', async input => {
    assert.equal(input.test_data_set_id, 'node-set');
    assert.equal(input.expected_test_data_set_revision, dataRevision);
    assert.equal(input.expected_test_environment_revision, environmentRevision);
    assert.deepEqual(input.draft.test_data_set_ids, ['node-set']);
    assert.deepEqual([...input.draft.test_data_options.environment_parameter_names].sort(), ['r.password','r.username']);
    assert.equal(input.draft.parameter_values.description, '');
    assert.doesNotMatch(JSON.stringify(input.draft), /ROW_PROJECT_TEMPLATE|ROW_DESCRIPTION|ROW_USER|ROW_PASSWORD|ENVIRONMENT_USER/);
    return { steps:resolveAutomationDraftSteps(input.draft,input.draft.steps).steps, validation:{status:'passed'} };
  });
  const options = {
    run:{ id:'run', project_id:'project', app_type_id:'app', input_payload:{manual_test_case_id:'manual-case'} },
    node:{ id:'build', data:{ kind:'artifactTask', artifactTask:'automation-engineer', automationSource:'manual_case',
      automationBrowserMode:'offline', testEnvironmentId:'linked-env', testDataSource:'dataset', testDataSetId:'node-set' } },
    user:{id:'actor'}, context:{input:{}}, onProgress:async()=>{}
  };
  const result = (await tasks.execute(options)).__workflow_result.output;
  assert.equal(result.verification.status, 'passed');
  assert.equal(result.data.test_data.dataset_selection, 'workflow_node');
  assert.equal(result.data.test_data.parameter_sources['t.project_name'].source, 'test_data_set');
  assert.equal(result.data.test_data.parameter_sources['t.description'].source, 'case');
  assert.equal(result.data.test_data.parameter_sources['r.username'].source, 'test_environment');
  assert.equal(result.data.test_data.parameter_sources['r.password'].source, 'test_environment');
  assert.equal(saved.test_data_set_ids, undefined);
  assert.deepEqual(saved.parameter_values, {project_name:'[Required: Test Data]',description:''});
  saved.test_data_set_ids = ['other-set'];
  await assert.rejects(tasks.execute(options), { code:'TEST_DATA_SOURCE_CONFLICT' });
  assert.equal(dataSet.mock.callCount(), 1, 'A conflicting case link does not load either data set');
  delete saved.test_data_set_ids;
  dataSetApp = 'other-app';
  await assert.rejects(tasks.execute(options), { statusCode:403 });
  allowDataView = false;
  await assert.rejects(tasks.execute(options), { statusCode:403 });
  assert.equal(dataSet.mock.callCount(), 2, 'A permission failure precedes reading the dataset');
  assert.equal(build.mock.callCount(), 1);
});

test('Sprint case loops retain native API drafting progress without publishing pending requests or verification', async t => {
  const fixture = progressFixture(t, [step('GET https://catalog.example/products/one', 'api'), step('Resolve the current inventory endpoint', 'api')]);
  const events = [];
  t.mock.method(builder,'previewAutomationDraft',async input=>{
    const [lookup,inventory] = input.draft.steps;
    return {completion_status:'partial',validation:{status:'partial'},completed_step_ids:[lookup.id],completed_sections:1,total_sections:2,
      steps:[{...lookup, api_request:{method:'GET',url:'https://catalog.example/products/one',validations:[{kind:'status',expected:'200'}]}},
        {...inventory,api_request:{method:'GET',url:'https://catalog.example/invented'},automation_code:null}],
      verification_status:'verified',verification:{status:'passed',verification_id:'unrelated'},executable:{code:'UNVALIDATED_EXPORT'},
      blocked_steps:[{step_id:inventory.id,reason:'Inventory endpoint needs product evidence.'}]};
  });
  const returned = await tasks.execute({run:fixture.run,node:fixture.node,user:{id:'actor'},context:{input:[fixture.packet],item:fixture.draft},onProgress:async event=>events.push(event)});
  const {output,context} = returned.__workflow_result;
  const partial = output.data[0].automation[0];
  assert.equal(output.verification.status,'needs_input');
  assert.equal(output.outcome,'automation_partial');
  assert.equal(partial.verification_status,'unverified');
  assert.equal(partial.steps[0].api_request.url,'https://catalog.example/products/one');
  assert.equal(partial.steps[1].api_request == null,true);
  assert.equal(events.at(-1).completed_items[0].automation_progress.partial,1);
  assert.equal(context.data[0].automation_by_case.case.completion_status,'partial');
  assert.doesNotMatch(JSON.stringify(output), /UNVALIDATED_EXPORT|unrelated|invented/);
});

test('manual automation prepares authored synthetic data only on dispatch and reuses the same input evidence', async t => {
  t.mock.method(permissions, 'hasPermission', async () => true);
  t.mock.method(flags, 'areEnabled', async () => true);
  const saved = { id: 'manual-case', title: 'Create a customer', revision: 1, automated: 'no', app_type_id: 'app',
    app_type_kind: 'web', authoring_mode: 'structured', automation_start_url: 'https://catalog.example/',
    parameter_values: { 't.email': '{{aiData:customer email}}', 't.department': 'Operations', 't.nickname': '',
      't.unused': '{{aiData:unreferenced value}}' } };
  const authored = [{ ...step('Enter @t.email and @t.department and @t.nickname', 'web'), id: 'contact', step_order: 1 }];
  t.mock.method(require('@hellotest/testing/backend/services/testCase.service'), 'getTestCase', async () => saved);
  t.mock.method(require('@hellotest/testing/backend/services/testCaseScope.service'), 'resolveTestCaseProjectIds', async () => ['project']);
  t.mock.method(require('@hellotest/testing/backend/services/testStep.service'), 'getTestSteps', async () => authored);
  const model = t.mock.method(require('@hellotest/ai/services/aiTestDataGeneration'), 'preview',
    async () => ({ suggestions: [{ value: 'customer-17@example.test' }] }));
  let recorded;
  const operation = { id: 'op-contact', state: 'response_received' };
  t.mock.method(journal, 'invoke', async (_input, dispatch) => {
    if (recorded) return { ...recorded, operation_receipt: { ...operation, reused: true } };
    recorded = await dispatch();
    return { ...recorded, operation_receipt: operation };
  });
  const build = t.mock.method(builder, 'previewAutomationDraft', async ({ draft }) => ({
    steps: draft.steps, validation: { status: 'passed' }
  }));
  const run = { id: 'run', project_id: 'project', app_type_id: 'app', input_payload: { manual_test_case_id: saved.id, integration_id: 'trigger-model' } };
  const node = { id: 'build', data: { kind: 'artifactTask', artifactTask: 'automation-engineer', automationRuntime: 'web',
    automationSource: 'manual_case', automationBrowserMode: 'perform_steps', llmIntegrationId: 'selected-model' } };
  const user = { id: 'actor' };
  t.mock.method(builder, 'preflightAutomationBrowser', async () => {});
  const preflight = require('../../backend/workflows/nodes/shared/automationBrowserPreflight');
  await preflight({ workflow: run, node, user, payload: run.input_payload, hasInput: true });
  assert.equal(model.mock.callCount(), 0);

  const options = { run, node, user, onProgress: async () => {}, context: { input: {} } };
  const first = (await tasks.execute(options)).__workflow_result.output.data;
  const second = (await tasks.execute(options)).__workflow_result.output.data;
  assert.equal(model.mock.callCount(), 1);
  assert.match(model.mock.calls[0].arguments[0].prompt, /test-data intent: "customer email"/);
  assert.equal(model.mock.calls[0].arguments[0].integrationId, 'selected-model');
  assert.equal(build.mock.callCount(), 1);
  assert.deepEqual(build.mock.calls[0].arguments[0].draft.parameter_values, {
    't.email': 'customer-17@example.test', 't.department': 'Operations', 't.nickname': ''
  });
  assert.deepEqual(first.automation.parameter_values, build.mock.calls[0].arguments[0].draft.parameter_values);
  assert.deepEqual(first.test_data.parameter_sources['t.email'], { source: 'llm', authored_intent: true });
  assert.deepEqual(first.test_data, second.test_data);
  assert.equal(second.automation.operation_receipt.reused, true);

  saved.test_data_set_ids = ['selected'];
  authored[0].action += ' and @t.region';
  let matchingColumn = false;
  t.mock.method(require('@hellotest/testing/backend/services/testDataSet.service'), 'getTestDataSet', async id => ({
    id, project_id: 'project', app_type_id: 'app', mode: 'table', updated_at: '2026-11-30T00:00:00Z',
    rows: [{ region: 'Selected fixture region', ...(matchingColumn ? { email: 'fixture@example.test' } : {}) }]
  }));
  recorded = undefined;
  options.run = { ...run, id: 'dataset-run' };
  const hybrid = (await tasks.execute(options)).__workflow_result.output.data;
  assert.equal(model.mock.callCount(), 2);
  assert.equal(build.mock.callCount(), 2);
  const hybridBuild = build.mock.calls[1].arguments[0];
  assert.equal(hybridBuild.test_data_set_id, 'selected');
  assert.match(hybridBuild.draft.steps[0].action, /@r\.region/);
  assert.equal(hybridBuild.draft.parameter_values['t.email'], 'customer-17@example.test');
  assert.equal(hybrid.test_data.parameter_sources['t.region'].source, 'test_data_set');
  assert.deepEqual(hybrid.test_data.parameter_sources['t.email'], { source: 'llm', authored_intent: true });
  assert.doesNotMatch(JSON.stringify(hybrid), /aiData|Selected fixture region/);

  matchingColumn = true;
  options.run = { ...run, id: 'overlapping-dataset-run' };
  const conflict = (await tasks.execute(options)).__workflow_result.output.data;
  assert.equal(model.mock.callCount(), 2);
  assert.equal(build.mock.callCount(), 2);
  assert.deepEqual(conflict.test_data.missing_parameter_details,
    [{ parameter: 't.email', reason: 'dataset_ai_intent_conflict', step_orders: [1] }]);
  assert.match(conflict.automation_input_required.blocked_steps[0].reason, /column conflicts/);
  assert.doesNotMatch(JSON.stringify(conflict), /aiData|fixture@example/);
});

test('a saved manual case with linked hooks keeps its setup group and limits authoring to read-only evidence', async t => {
  t.mock.method(permissions, 'hasPermission', async () => true);
  t.mock.method(flags, 'areEnabled', async () => true);
  const hooks = [{ id: 'before', phase: 'pre', scope: 'test', target_kind: 'test', target_id: 'setup-case' }];
  const saved = { id: 'manual-case', title: 'Review the catalog', revision: 1, automated: 'no', app_type_id: 'app',
    app_type_kind: 'web', authoring_mode: 'structured', execution_hooks: hooks };
  t.mock.method(require('@hellotest/testing/backend/services/testCase.service'), 'getTestCase', async () => saved);
  t.mock.method(require('@hellotest/testing/backend/services/testCaseScope.service'), 'resolveTestCaseProjectIds', async () => ['project']);
  t.mock.method(require('@hellotest/testing/backend/services/testStep.service'), 'getTestSteps', async () => [{
    ...step('Open the catalog', 'web'), id: 'setup', step_order: 1, group_id: 'setup-group', group_name: 'Preconditions',
    group_kind: 'reusable', reusable_group_id: 'shared-setup'
  }]);
  t.mock.method(require('@hellotest/testing/backend/services/testEnvironment.service'), 'getTestEnvironment', async () => ({
    id: 'test', project_id: 'project', app_type_id: 'app', base_url: 'https://catalog.example/'
  }));
  const effects = t.mock.method(journal, 'invoke', async (_input, dispatch) => dispatch());
  const build = t.mock.method(builder, 'previewAutomationDraft', async ({ draft }) => ({
    draft: { ...draft }, steps: draft.steps, validation: { status: 'passed' }, live_validation: { status: 'not_run' }
  }));
  const output = (await tasks.execute({
    run: { id: 'run', project_id: 'project', app_type_id: 'app', input_payload: { manual_test_case_id: saved.id } },
    node: { id: 'build', data: { kind: 'artifactTask', artifactTask: 'automation-engineer', automationRuntime: 'web',
      automationSource: 'manual_case', automationBrowserMode: 'perform_steps', automationVerificationMode: 'verify_cli', testEnvironmentId: 'test' } },
    user: { id: 'actor' }, onProgress: async () => {}, context: { input: {} }
  })).__workflow_result.output;

  const input = build.mock.calls[0].arguments[0];
  assert.equal(input.inspect_browser, true);
  assert.equal(input.allow_browser_actions, false);
  assert.equal(input.verification_mode, 'generate_only');
  assert.equal(effects.mock.callCount(), 0);
  assert.deepEqual(input.draft.execution_hooks, hooks);
  assert.equal(input.draft.steps[0].group_id, 'setup-group');
  assert.equal(input.draft.steps[0].group_kind, 'local');
  assert.equal(input.draft.steps[0].reusable_group_id, undefined);
  assert.equal(output.verification.status, 'needs_input');
  assert.equal(output.data.automation.execution_evidence.verification, 'unsupported');
  assert.match(output.data.automation.execution_evidence.limitation, /Before\/After/);
  assert.doesNotMatch(JSON.stringify(output), /setup-case/);
});

function progressFixture(t, steps) {
  t.mock.method(permissions, 'hasPermission', async () => true);
  t.mock.method(flags, 'areEnabled', async () => true);
  t.mock.method(apps, 'getAppType', async () => ({ id: 'app', project_id: 'project', kind: 'web' }));
  t.mock.method(stories, 'getRequirement', async () => story);
  const draft = { client_id: 'case', title: 'Search the catalog', description: 'Exercise the published catalog.',
    authoring_mode: 'structured', requirement_ids: [story.id], parameter_values: {}, steps };
  const packet = { story_id: story.id, story_revision: tasks.revision(story), cases: [draft],
    case_assurance: [{ case_fingerprint: tasks.fingerprint(draft), verification: { status: 'passed' }, assurance_review: { summary: 'Ready.' } }] };
  return { draft, packet, run: { id: 'run', project_id: 'project', app_type_id: 'app', input_payload: { sprint_id: 'sprint' },
    loop_owner: 'each-test-case', iteration_index: 0, iteration_path: ['each-story', 0, 'each-test-case', 0] },
  node: { id: 'automation', data: { kind: 'artifactTask', artifactTask: 'automation-engineer', automationBrowserMode: 'read_only', automationStartUrl: 'https://catalog.example/' } } };
}

test('Sprint v9 links the exact assessed case, prepared data and protected environment to the interactive Build', async t => {
  const fixture = progressFixture(t, [
    step('Open /sign-in', 'web'), step('Fill Username with @t.username', 'web'), step('Fill Password with @r.password', 'web'),
    step('Fill Search with @t.item', 'web')
  ]);
  fixture.run.workflow_snapshot = { settings: { template_id: 'sprint-automator', template_version: 9 } };
  fixture.draft.parameter_values.username = '[Required: Test Data]';
  fixture.packet.case_assurance[0].case_fingerprint = tasks.fingerprint(fixture.draft);
  fixture.packet.test_data_by_case = { case: { source: 'synthetic', status: 'ready', parameter_values: { 't.item': 'Notebook' },
    parameter_sources: { 't.username': { source: 'test_environment' }, 'r.password': { source: 'test_environment' }, 't.item': { source: 'synthetic' } } } };
  Object.assign(fixture.node.data, { testEnvironmentId: 'linked-qa', automationBrowserMode: 'perform_steps', automationStartUrl: 'https://fallback.example/' });
  t.mock.method(require('@hellotest/testing/backend/services/testEnvironment.service'), 'getTestEnvironment', async () => ({
    id: 'linked-qa', project_id: 'project', app_type_id: 'app', base_url: 'https://catalog.example/',
    updated_at: '2026-04-01T00:00:00Z',
    variables: [{ key: 'username', value: 'protected-fixture-user' }, { key: 'password', is_secret: true, has_stored_value: true }]
  }));
  t.mock.method(journal, 'invoke', async ({input}, dispatch) => {
    assert.equal(input.test_environment_id, 'linked-qa');
    assert.equal(input.test_environment_revision, '2026-04-01T00:00:00Z');
    return dispatch();
  });
  const build = t.mock.method(builder, 'previewAutomationDraft', async input => {
    assert.equal(input.allow_browser_actions, true);
    assert.equal(input.test_environment_id, 'linked-qa');
    assert.equal(input.draft.automation_start_url, 'https://catalog.example/');
    assert.match(input.draft.steps[1].action, /@r\.username/);
    assert.equal(input.draft.parameter_values['t.item'], 'Notebook');
    assert.deepEqual(input.draft.test_data_options.environment_parameter_names, ['r.password', 'r.username']);
    assert.deepEqual(input.sprint_case_input, { case_client_id: 'case', data_source: 'synthetic', parameter_sources:[
      {reference:'@r.username', source:'linked_environment'}, {reference:'@r.password', source:'linked_environment'},
      {reference:'@t.item', source:'prepared_case_data'}
    ] });
    assert.doesNotMatch(JSON.stringify(input), /protected-fixture-user|fallback\.example/);
    return { steps: input.draft.steps, validation: { status: 'passed' }, verification_status: 'unverified' };
  });
  const result = await tasks.execute({ run:fixture.run, node:fixture.node, user:{id:'actor'}, signal:new AbortController().signal,
    context:{input:[fixture.packet],item:fixture.draft},onProgress:async()=>{} });
  assert.equal(build.mock.callCount(), 1);
  assert.equal(result.__workflow_result.output.data[0].automation[0].test_environment_id, 'linked-qa');
  assert.doesNotMatch(JSON.stringify(result), /protected-fixture-user/);
});

test('a mixed-runtime draft surfaces unsupported verification at the build node and workflow output', async t => {
  const fixture = progressFixture(t, [step('Open the catalog', 'web'), step('GET https://catalog.example/products/one', 'api')]);
  Object.assign(fixture.node.data, { automationBrowserMode: 'perform_steps', testEnvironmentId: 'qa', automationVerificationMode: 'verify_cli' });
  t.mock.method(require('@hellotest/testing/backend/services/testEnvironment.service'), 'getTestEnvironment', async () => ({
    id: 'qa', project_id: 'project', app_type_id: 'app', base_url: 'https://catalog.example/'
  }));
  t.mock.method(journal, 'invoke', async (_input, dispatch) => dispatch());
  t.mock.method(builder, 'previewAutomationDraft', async input => {
    assert.equal(input.verification_mode, 'generate_only');
    return { steps: resolveAutomationDraftSteps(input.draft, input.draft.steps).steps,
      validation: { status: 'passed' }, verification_status: 'unverified' };
  });
  const returned = await tasks.execute({ run: fixture.run, node: fixture.node, sources: [], user: { id: 'actor' },
    signal: new AbortController().signal, onProgress: async () => {}, context: { input: [fixture.packet], item: fixture.draft } });
  const { output } = returned.__workflow_result;
  assert.equal(output.verification.status, 'needs_input');
  assert.equal(output.data[0].automation[0].execution_evidence.verification, 'unsupported');
  const publish = { id: 'publish', data: { kind: 'output' } };
  const source = { node_id: fixture.node.id, status: 'completed', output };
  const result = await require('../../backend/workflows/nodes/output').execute({ node: publish, sources: [source], run: {
    ...fixture.run, workflow_snapshot: { nodes: [fixture.node, publish], edges: [{ source: fixture.node.id, target: publish.id }] },
    node_results: [source]
  } });
  assert.deepEqual(result.automation_counts, { verified: 0, unverified: 1, failed: 0, needs_input: 0 });
  assert.equal(result.automation_execution_review_count, 1);
});

test('case draft checkpoints retain live-validation blockers through private-value projection without claiming execution', async t => {
  const fixture = progressFixture(t, [step('Open the catalog', 'manual')]);
  fixture.draft.parameter_values = { 'r.session_token': 'PRIVATE_SESSION_TOKEN' };
  fixture.draft.test_data_options = { private_parameter_names: ['r.session_token'] };
  fixture.packet.case_assurance[0].case_fingerprint = tasks.fingerprint(fixture.draft);
  t.mock.method(builder, 'previewAutomationDraft', async input => ({
    steps: resolveAutomationDraftSteps(input.draft, input.draft.steps).steps,
    validation: { status: 'passed' }, verification_status: 'unverified',
    live_validation: { status: 'blocked', reason: 'The application returned HTTP 503 for PRIVATE_SESSION_TOKEN.', stopped_at_step_id: 'draft-step-1', stopped_at_step_order: 1 }
  }));
  const returned = await tasks.execute({ run: fixture.run, node: fixture.node, sources: [], user: { id: 'actor' }, signal: new AbortController().signal,
    onProgress: async () => {}, context: { input: [fixture.packet], item: fixture.draft } });
  const publicDraft = returned.__workflow_result.output.data[0].automation[0];
  const checkpointDraft = returned.__workflow_result.context.data[0].automation_by_case[fixture.draft.client_id];
  assert.deepEqual(checkpointDraft.live_validation, publicDraft.live_validation);
  assert.equal(publicDraft.live_validation.status, 'blocked');
  assert.equal(publicDraft.live_validation.stopped_at_step_order, 1);
  assert.match(publicDraft.live_validation.reason, /HTTP 503/);
  assert.doesNotMatch(JSON.stringify(publicDraft), /PRIVATE_SESSION_TOKEN/);
  assert.equal(publicDraft.verification_status, 'unverified');
  assert.deepEqual(returned.__workflow_result.output.data[0].automation_progress, { completed: 1, failed: 0, needs_input: 0, processed: 1, total: 1 });
});

test('24-section case progress uses native section counts and retains its normalized active step across sparse tool events', async t => {
  const fixture = progressFixture(t, Array.from({ length: 24 }, (_, i) => ({ id: `section-${i + 1}`, step_order: 100 + i, ...step(`Inspect catalog item ${i + 1}`, 'manual') })));
  const progress = [];
  t.mock.method(builder, 'previewAutomationDraft', async input => {
    await input.onProgress({ phase: 'automation.agent.section.started', percent: 12.4, details: { active_step_id: 'section-8' } });
    await input.onProgress({ phase: 'automation.agent.section.completed', details: { step_id: 'section-8', completed_sections: 8, total_sections: 24 } });
    await input.onProgress({ phase: 'automation.agent.upstream.tool', details: { active_step_id: 'section-9' } });
    await input.onProgress({ phase: 'automation.agent.upstream.tool', details: {} });
    await input.onProgress({ phase: 'automation.agent.upstream.tool', details: { active_step_id: 'unknown-section', step_order: 24 } });
    await input.onProgress({ phase: 'automation.agent.section.completed', details: { completed_sections: 2, total_sections: 999 } });
    await input.onProgress({ phase: 'automation.agent.section.completed', details: { completed_sections: 999, total_sections: 999 } });
    return { steps: resolveAutomationDraftSteps(input.draft, input.draft.steps).steps, validation: { status: 'passed' }, verification_status: 'unverified' };
  });
  await tasks.execute({ run: fixture.run, node: fixture.node, sources: [], user: { id: 'actor' }, signal: new AbortController().signal,
    onProgress: async event => progress.push(event), context: { input: [fixture.packet], item: fixture.draft } });
  assert.equal(progress[0].automation_progress.active_step_order, 1, 'Saved non-sequential order is normalized exactly as the native builder normalizes it.');
  assert.equal(progress[1].percent, 12, 'Explicit progress is available before native completion counts arrive.');
  assert.deepEqual(progress.slice(2, 7).map(event => event.percent), [33, 33, 33, 33, 33]);
  assert.deepEqual(progress.slice(3, 7).map(event => event.automation_progress.active_step_order), [9, 9, 9, 9], 'Sparse events and unknown IDs cannot erase or invent a step.');
  assert.equal(progress[6].automation_progress.completed_sections, 8, 'Late older section events cannot move progress backwards.');
  assert.equal(progress[7].percent, 99, 'The preview cannot finish the case solely through a section event.');
  assert.equal(progress[7].automation_progress.completed_sections, 24);
  assert.equal(progress[7].automation_progress.total_sections, 24, 'The authored native plan bounds all reported counts.');
  assert.ok(progress.slice(0, -1).every(event => event.automation_progress.processed === 0));
  assert.equal(progress.at(-1).percent, 100);
  assert.equal(progress.at(-1).completed_items[0].automation_progress.processed, 1);
});

test('workflow progress distinguishes API generation, section retries and verification without publishing unconfirmed success', () => {
  const {createBuildProgress} = require('../../backend/workflows/automationBuildProgress');
  const project = createBuildProgress([{id:'request',step_order:1,step_type:'api'},{id:'browser',step_order:2,step_type:'web'}],
    message => message.replaceAll('PRIVATE_FIXTURE', '[protected]'));
  const emit = (phase, details, message) => project({phase:`automation.agent.${phase}`,details,message}).automation_progress;
  emit('section.started',{step_id:'browser'},'Generate browser actions');
  const api = emit('section.started',{step_id:'request'},'Generate the reviewed API request');
  assert.equal(api.active_step_order,1);
  assert.equal(api.active_runtime,'api');
  const retry = emit('model.transport.retry',{request_body:'DO_NOT_PROJECT'},'Retry PRIVATE_FIXTURE');
  assert.equal(retry.stage,'retrying');
  assert.equal(retry.active_step_order,1);
  assert.equal(retry.active_message,'Retry [protected]');
  for(let i=0;i<10;i++) emit('model.transport.retry',{},`Attempt ${i}`);
  const verification = emit('verification',{verification:{status:'passed',private_payload:'DO_NOT_PROJECT'}},'Verified');
  assert.equal(verification.stage,'verification');
  assert.equal(verification.active_step_order,undefined);
  assert.equal(verification.active_runtime,undefined);
  assert.match(verification.active_message,/Checking the execution receipt/);
  assert.equal(verification.recent_activity.length,6);
  assert.doesNotMatch(JSON.stringify([retry,verification]),/PRIVATE_FIXTURE|DO_NOT_PROJECT/);
});

test('the Sprint Build Agent retains only eligible synthetic aliases across its Library draft handoff', async t => {
  const fixture = progressFixture(t,[step('Enter a sample label and save it', 'web')]);
  fixture.draft.parameter_values = {'r.synthetic_name':'Reviewed fixture name'};
  fixture.draft.test_data_options = {private_parameter_names:['r.synthetic_note']};
  fixture.packet.case_assurance[0].case_fingerprint=tasks.fingerprint(fixture.draft);
  const accepted = 'QA Record A1B2C3D4E5';
  const mock = t.mock.method(builder,'previewAutomationDraft',async input => ({
    steps: input.draft.steps, validation: {status:'passed'}, verification_status:'unverified',
    draft: input.draft, parameter_values: {'r.synthetic_label':accepted,'r.synthetic_name':'QA Sample',
      'r.synthetic_note':'Sample note for functional testing','r.synthetic_email':'fake@live.example','r.untrusted':'model-written'},
    synthetic_test_data: ['r.synthetic_label','r.synthetic_name','r.synthetic_note','r.synthetic_email','r.untrusted']
      .map(parameter=>({parameter,source:'safe_synthetic_alias'}))
  }));
  const result = await tasks.execute({run:fixture.run,node:fixture.node,user:{id:'actor'},signal:new AbortController().signal,
    onProgress:async()=>{},context:{input:[fixture.packet],item:fixture.draft}});
  const { output, context } = result.__workflow_result;
  const automation = output.data[0].automation[0];
  const savedCandidate = context.data[0].automation_by_case[fixture.draft.client_id];
  const expected = {'r.synthetic_name':'Reviewed fixture name','r.synthetic_label':accepted};
  assert.deepEqual(automation.parameter_values,expected);
  assert.deepEqual(automation.draft.parameter_values,expected);
  assert.deepEqual(automation.parameter_bindings.parameter_values,expected);
  assert.deepEqual(savedCandidate.parameter_values,expected);
  assert.deepEqual(automation.synthetic_test_data,[{parameter:'r.synthetic_label',source:'safe_synthetic_alias'}]);
  assert.equal(mock.mock.callCount(),1);
});

for (const path of ['case-loop', 'legacy-story-packet']) {
  test(`${path} preview failure never claims that incomplete automation source was saved to Plan`, async t => {
    const fixture = progressFixture(t, [step('Open the catalog', 'manual')]);
    const progress = [];
    t.mock.method(builder, 'previewAutomationDraft', async input => {
      await input.onProgress({ phase: 'automation.agent.browser.failed', message: 'Section 2 could not finish. Previously saved sections remain in Plan.',
        details: { saved_sections: 1, active_step_id: 'unknown-section' } });
      throw Object.assign(new Error('Native browser transport disconnected.'), { code: 'ECONNRESET' });
    });
    await assert.rejects(tasks.execute({ run: path === 'case-loop' ? fixture.run : { ...fixture.run, loop_owner: undefined, iteration_path: undefined },
      node: fixture.node, sources: [], user: { id: 'actor' }, signal: new AbortController().signal, onProgress: async event => progress.push(event),
      context: { input: [fixture.packet], ...(path === 'case-loop' ? { item: fixture.draft } : {}) } }), { code: 'ECONNRESET' });
    const failure = progress.flatMap(event => [event.automation_progress, ...(event.completed_items || []).map(item => item.automation_progress)])
      .find(event => event?.active_phase === 'automation.agent.browser.failed');
    assert.ok(failure);
    assert.doesNotMatch(failure.active_message, /saved sections|remain in Plan/i);
    assert.match(failure.active_message, /manual case and test data are unchanged/);
  });
}

test('legacy Sprint progress projects each completed Story once and keeps later checkpointed cases on an interrupted retry', async () => {
  const { createAutomationCheckpointReporter } = require('../../backend/workflows/automationBuildProgress');
  const later = { case_index: 1, steps: ['saved'] };
  const saved = { schema_version: 1, input_fingerprint: 'reviewed', stories: [{ story_id: 'first', story_revision: 'r1',
    automation: [null, later], automation_input_required: [], automation_failures: [{ case_index: 0 }] }] };
  const progress = [], results = [], projected = [];
  const options = { builderContract: 'builder', inputFingerprint: 'reviewed', saved, storyCount: 2, results,
    projectStory: packet => { projected.push(packet.story_id); return { story_id: packet.story_id }; },
    onProgress: async event => progress.push(event) };
  const reporter = createAutomationCheckpointReporter({ ...options, showProgress: true });
  const first = { story_id: 'first', story_revision: 'r1', automation: [{ case_index: 0 }], automation_input_required: [], automation_failures: [] };
  assert.equal(reporter.previous('first', 'r1').automation[1], later);
  assert.equal(reporter.previous('first', 'stale'), undefined);
  await reporter.completed(first, 0, 0, 2);
  assert.deepEqual(progress[0].automation_checkpoint.stories[0].automation, [first.automation[0], later]);
  assert.deepEqual(progress[0].automation_checkpoint.stories[0].automation_failures, []);
  assert.equal(progress[0].percent, 25);
  first.automation.push(later);
  await reporter.completed(first, 0, 1, 2);
  results.push(first);
  const second = { story_id: 'second', story_revision: 'r2', automation: [], automation_input_required: [], automation_failures: [] };
  for (const percent of [25, 50, 75]) {
    await reporter.building({ packet: second, storyIndex: 1, caseIndex: 0, totalCases: 1, buildProgress: { percent, automation_progress: { active_step_order: 1 } } });
  }
  assert.deepEqual(projected, ['first', 'first', 'first', 'second', 'second', 'second']);
  assert.deepEqual(progress.at(-1).completed_items.map(item => item.story_id), ['first', 'second']);
  assert.equal(progress.at(-1).automation_checkpoint, progress[1].automation_checkpoint);

  const finalOnly = createAutomationCheckpointReporter({ ...options, showProgress: false,
    projectStory: () => assert.fail('Final-only progress cannot project public Story drafts') });
  await finalOnly.completed(first, 0, 1, 2);
  assert.deepEqual(Object.keys(progress.at(-1)), ['automation_checkpoint']);
  assert.deepEqual(progress.at(-1).automation_checkpoint, progress[1].automation_checkpoint);
});

test('automation hydrates Story attachments only for admitted cases and once per legacy Story packet', async t => {
  const fixture = progressFixture(t, [step('Open the catalog', 'manual')]);
  const run = { ...fixture.run, workflow_snapshot: { settings: { template_id: 'spec-to-script' } } };
  const generate = t.mock.method(builder, 'previewAutomationDraft', async input => ({
    steps: resolveAutomationDraftSteps(input.draft, input.draft.steps).steps,
    validation: { status: 'passed' }, verification_status: 'unverified'
  }));
  const attachments = t.mock.method(require('@hellotest/ai/services/storyAttachmentContext'), 'readStoryAttachments', async () => [{ id: 'fixture-contract' }]);
  const evidence = t.mock.method(require('../../backend/workflows/workflowSourceEvidence'), 'loadSourceEvidence', async () => null);
  const blocked = { ...fixture.draft, steps: [step('Fill product with @t.productKey', 'manual')] };
  const assessment = draft => ({ ...fixture.packet.case_assurance[0], case_fingerprint: tasks.fingerprint(draft) });
  const args = { node: fixture.node, user: { id: 'actor' }, signal: new AbortController().signal, onProgress: async () => {} };
  const result = await tasks.execute({ ...args, run, context: { input: [{ ...fixture.packet, cases: [blocked], case_assurance: [{...assessment(blocked), verification:{status:'needs_input'}}] }], item: blocked } });
  assert.equal(result.__workflow_result.output.verification.status, 'needs_input');
  assert.equal(attachments.mock.callCount(), 0);
  assert.equal(evidence.mock.callCount(), 0);
  assert.equal(generate.mock.callCount(), 0);

  const cases = [blocked, { ...fixture.draft, client_id: 'second-case' }];
  await tasks.execute({ ...args, run: { ...run, loop_owner: undefined, iteration_path: undefined },
    context: { input: [{ ...fixture.packet, cases, case_assurance: cases.map(assessment) }] } });
  assert.equal(attachments.mock.callCount(), 1);
  assert.equal(evidence.mock.callCount(), 1);
  assert.equal(generate.mock.callCount(), 2);
  for (const call of generate.mock.calls) assert.deepEqual(call.arguments[0].supporting_evidence.story_attachments, [{ id: 'fixture-contract' }]);
});
