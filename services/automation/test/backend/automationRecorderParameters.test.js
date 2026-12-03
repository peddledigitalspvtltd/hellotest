const {implementationSource,implementationFunctionSource}=require('../helpers/implementationSource');
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {createBrowserParameterResolver}=require("../../backend/lib/parameters/automationBrowserParameters");
const {bindRecorderParameterCandidates:bind,recorderPromptProjector,projectRecorderActions,safeRecorderStartUrl}=require("../../backend/lib/recording/automationRecorderParameters");

function recorder(){
  const file=path.resolve(__dirname,'../../backend/services/aiAutomationBuilder.service.js');
  const database={prepare:()=>({all:async()=>[],get:async()=>null,run:async()=>({changes:1})})};
  const sandbox={module:{exports:{}},exports:{},process,URL,Buffer,setTimeout,clearTimeout,console,require:id=>{
 if (typeof id === 'string' && id.startsWith('./builder/')) return require('node:module').createRequire(require.resolve('@hellotest/automation/build'))(id);
 if (id.endsWith('/automationAuthoringAdmission.service') || id === '@hellotest/automation/authoring-admission') return {withBuild:async(_scope,reserve)=>reserve(),withRecorder:async(_scope,reserve)=>reserve(),assertNoRecorder:async()=>({state:'idle'})};

    if(id.endsWith('/db')||id.endsWith('/obsDb'))return database;
    if(id==='crypto')return require('node:crypto');
    if(id.endsWith('/testStepAutomation'))return require('../../../platform/backend/src/utils/testStepAutomation');
    if(id.endsWith('/automationBrowserParameters'))return require("../../backend/lib/parameters/automationBrowserParameters");
    if(id.endsWith('/automationRecorderActions'))return require("../../backend/lib/recording/automationRecorderActions");
    if(id.endsWith('/automationRecorderReplayPlan'))return require("../../backend/lib/recording/automationRecorderReplayPlan");
    return {};
  }};
  vm.runInNewContext(fs.readFileSync(file,'utf8')+'\nmodule.exports={buildRecorderStepCandidate,buildRecorderStepCandidates,normalizeCapturedActions,inferRecorderFillValue,recorderParameterHint};',sandbox,{filename:file});
  return sandbox.module.exports;
}
const host=recorder();
const action=(index,type,value,locator='#field')=>({index,type,value,locator});
const source=(id,action)=>({id,step_order:1,action,expected_result:'The form remains correct'});
const prepare=(actions,step,resolver)=>{
  const candidates=actions.map((action,index)=>host.buildRecorderStepCandidate(action,index+1,null));
  return bind({actions,candidates,mappings:step?[{step,candidates}]:[],resolver,rebuildCandidate:(action,order)=>host.buildRecorderStepCandidate(action,order,null)});
};

test('actual recorder candidates use the shared strict compiler without losing exact options or selecting the first match', async () => {
  const { playwrightRepositoryLocatorExpression } = await import('../../shared/automationProgramCompatibility.mjs');
  const model = { byActionIndex: new Map(), locatorExpression: playwrightRepositoryLocatorExpression };
  const candidate = host.buildRecorderStepCandidate(action(1, 'fill', '@r.email', 'getByRole("textbox", {name:"Email",exact:false}).nth(1)'), 1, model);
  assert.match(candidate.automation_code, /page\.getByRole\("textbox", \{ name: "Email", exact: false \}\)\.nth\(1\)/);
  assert.doesNotMatch(candidate.automation_code, /\.first\(\)/);
  assert.doesNotThrow(() => require("../../backend/lib/build/automationGeneratedProgram").normalizeGeneratedProgram(candidate.automation_code));
  assert.throws(() => host.buildRecorderStepCandidate(action(1, 'click', '', 'getByRole("button", {name:"Save",checked:true})'), 1, model), /Unsupported semantic locator/);
});

test('host-recorded fills and selections rebuild from unique original scoped references and remain dynamic after edits',()=>{
  const actions=[action(1,'fill','public@example.test','#email'),action(2,'select','West','#region')];
  const resolver=createBrowserParameterResolver({caseValues:{'t.account.email':'public@example.test'},suiteValues:{region:'West'}});
  const before=JSON.stringify(actions);
  const result=prepare(actions,source('entry','Enter @t.[account.email] and select @s.region'),resolver);
  assert.match(result.candidates[0].automation_code,/fill\("@t\.\[account\.email\]"\)/);
  assert.match(result.candidates[1].automation_code,/selectOption\("@s\.region"\)/);
  assert.doesNotMatch(JSON.stringify(result.candidates),/public@example\.test|selectOption\("West"\)/);
  assert.equal(JSON.stringify(actions),before,'binding cannot alter captured evidence');
  const updated=createBrowserParameterResolver({caseValues:{'t.account.email':'changed@example.test'},suiteValues:{region:'East'}});
  assert.equal(updated.resolve('browser_fill',{value:result.candidates[0].keyword_arguments[1]}).value,'changed@example.test');
  assert.equal(updated.resolve('browser_select_option',{value:result.candidates[1].keyword_arguments[1]}).value,'East');
});

test('matching original private names are preserved without guessing password or saving private literal data',()=>{
  const secret='Local-private-fixture';
  const result=prepare([action(1,'fill',secret,'#password')],source('credential','Fill @r.login_secret'),createBrowserParameterResolver({caseValues:{'r.login_secret':secret}}));
  assert.match(result.candidates[0].automation_code,/@r\.login_secret/);
  assert.doesNotMatch(JSON.stringify(result),/Local-private-fixture|@t\.password/);
  assert.equal(host.recorderParameterHint({value:'@r.login_secret'}),'@r.login_secret');
  assert.equal(host.recorderParameterHint({value:secret}),null,'repository metadata never stores recorded values as parameter hints');
});

test('unrelated equal values cannot supply provenance and ambiguous private inputs receive distinct runtime names',()=>{
  const resolver=createBrowserParameterResolver({caseValues:{'t.unrelated':'Same','t.secret_a':'Private','t.secret_b':'Private'}});
  const publicResult=prepare([action(1,'fill','Same')],source('plain','Enter a literal label'),resolver);
  assert.doesNotMatch(publicResult.candidates[0].automation_code,/@t\.unrelated/);
  const ambiguous = prepare([action(1,'fill','Private','#password')],source('ambiguous','Fill @t.secret_a and @t.secret_b'),resolver);
  assert.deepEqual(ambiguous.requiredPrivateParameterNames, ['r.recorded_secret_1']);
  assert.doesNotMatch(ambiguous.candidates[0].automation_code, /"Private"|t\.secret_[ab]/);
  const newInput = prepare([action(1,'fill','Unknown-private-fixture','#password')],null,resolver);
  assert.match(newInput.candidates[0].automation_code, /fill\("@r\.recorded_secret_1"\)/);
  assert.doesNotMatch(JSON.stringify(newInput), /Unknown-private-fixture/);
});

test('password DOM metadata works under a generic locator and subsequent keyboard input preserves the actual key', async () => {
  const resolver = createBrowserParameterResolver({caseValues:{'r.recorded_secret_7':'Unrelated existing reference'}});
  const captured = host.normalizeCapturedActions([
    { ...action(7,'fill','Credential typed by user','#field'), private_input: true },
    { index:8, type:'press', locator:'#field', text:'Enter' }
  ]);
  assert.equal(captured[0].private_input, true);
  const result = prepare(captured, null, resolver);
  assert.deepEqual(result.requiredPrivateParameterNames, ['r.recorded_secret_7_2']);
  assert.match(result.candidates[1].automation_code, /press\("Enter"\)/);
  assert.doesNotMatch(JSON.stringify(result), /Credential typed by user|Unrelated existing reference/);
  const run = new (Object.getPrototypeOf(async function(){}).constructor)('params','page','web',result.candidates[0].automation_code);
  const values = [], page = { locator: () => ({ fill: async value => values.push(value) }) };
  const states = [], web = { waitForRecordedTarget: async (_target, state) => states.push(state) };
  await assert.rejects(run({},page,web), /Set the private Run Param @r\.recorded_secret_7_2/);
  assert.deepEqual(values, []);
  assert.deepEqual(states, []);
  await run({'r.recorded_secret_7_2':'supplied'},page,web);
  assert.deepEqual(states, ['editable']);
  assert.deepEqual(values, ['@r.recorded_secret_7_2']);
});

test('recording preserves whitespace and explicit blanks instead of inventing missing parameter names',()=>{
  const normalized=host.normalizeCapturedActions([action(1,'fill','  Person  '),action(2,'fill','')]);
  assert.equal(normalized[0].value,'  Person  ');assert.equal(normalized[1].value,'');
  assert.equal(host.inferRecorderFillValue({locator:'#email',value:''}),'');
  assert.equal(host.inferRecorderFillValue({locator:'#password',value:'  exact  '}),'  exact  ');
  const result=prepare([action(1,'fill','','#password')],source('blank','Enter @t.password'),createBrowserParameterResolver({caseValues:{'t.password':''}}));
  assert.match(result.candidates[0].automation_code,/@t\.password/);
  const literal=prepare([action(1,'fill','')],null,createBrowserParameterResolver());
  assert.match(literal.candidates[0].automation_code,/fill\(""\)/);assert.doesNotMatch(literal.candidates[0].automation_code,/@t\.value/);
  const emptyCredential = prepare([{ ...action(1,'fill',''), private_input: true }],null,createBrowserParameterResolver());
  assert.deepEqual(emptyCredential.requiredPrivateParameterNames, []);
  assert.match(emptyCredential.candidates[0].automation_code,/fill\(""\)/);
});

test('recorder model prompts redact configured and unbound private input values without expanding references',()=>{
  const resolver=createBrowserParameterResolver({caseValues:{'r.login_secret':'Configured-private-fixture'}});
  const actions=[action(1,'fill','Unbound-private-fixture','#password'),action(2,'fill','XY','#token')];
  const project=recorderPromptProjector({actions,resolver});
  const result=project(JSON.stringify({actions,description:'Configured-private-fixture',reference:'@r.login_secret',source:'await target.fill("Unbound-private-fixture");'}));
  assert.doesNotMatch(result,/Configured-private-fixture|Unbound-private-fixture|"XY"/);
  assert.match(result,/@r\.login_secret/);assert.match(result,/private recorded input/);
  assert.equal(actions[0].value,'Unbound-private-fixture');
});

test('private recorder alternatives are dropped and safe alternatives stay in executable evidence', () => {
  const resolver = createBrowserParameterResolver({ caseValues: { 'r.login_secret': 'Configured-private-fixture' } });
  const actions = [action(1, 'fill', 'Unbound-private-fixture', '#password'), {
    ...action(2, 'click', '', '#confirm'), locator_alternatives: [
      'getByText("Configured-private-fixture")', 'getByLabel("Unbound-private-fixture")', 'getByTestId("confirmation")'
    ]
  }];
  const projected = projectRecorderActions({ actions, resolver });
  assert.deepEqual(projected.forCompilation[1].locator_alternatives, ['getByTestId("confirmation")']);
  assert.equal(Object.hasOwn(projected.forLearning[1], 'locator_alternatives'), false);
  assert.doesNotMatch(JSON.stringify(projected.forLearning), /Configured-private-fixture|Unbound-private-fixture/);
});

test('explicit saved scoped inputs bind fresh recordings without a copied manual reference',()=>{
  const resolver=createBrowserParameterResolver({caseValues:{'t.name':'Current name','r.password':'Configured-private-fixture'},suiteValues:{region:'East'}});
  const actions=[action(1,'fill','Recorded name','#name'),action(2,'fill','Recorded-private-fixture','#password'),action(3,'select','West','#region')];
  const result=bind({actions,candidates:host.buildRecorderStepCandidates(actions),resolver,
    parameterBindings:[{source_action_index:1,parameter_reference:'@t.name'},{source_action_index:2,parameter_reference:'@r.password'},{source_action_index:3,parameter_reference:'@s.region'}],
    rebuildCandidate:(action,order)=>host.buildRecorderStepCandidate(action,order,null)});
  assert.match(result.candidates[0].automation_code,/@t.name/);assert.match(result.candidates[0].action,/@t.name/);
  assert.match(result.candidates[1].automation_code,/@r.password/);assert.match(result.candidates[2].automation_code,/@s.region/);
  assert.doesNotMatch(JSON.stringify(result),/Recorded-private-fixture|Configured-private-fixture|Recorded name/);
});

test('explicit bindings reject invalid source actions and unknown parameters before code or plan writes',()=>{
  const actions=[action(1,'fill','private','#password')],resolver=createBrowserParameterResolver({caseValues:{password:'configured'}});
  const input={actions,candidates:host.buildRecorderStepCandidates(actions),resolver,rebuildCandidate:(action,order)=>host.buildRecorderStepCandidate(action,order,null)};
  for(const parameterBindings of [[{source_action_index:99,parameter_reference:'@t.password'}],[{source_action_index:1,parameter_reference:'@t.missing'}],[{source_action_index:1,parameter_reference:'password'}],[{source_action_index:1,parameter_reference:'@t.password'},{source_action_index:1,parameter_reference:'@t.password'}]]){
    assert.throws(()=>bind({...input,parameterBindings}),{code:'AUTOMATION_RECORDER_PARAMETER_BINDING_INVALID'});
  }
});

test('a navigation URL containing credentials becomes a symbolic input and its Start URL excludes private values',()=>{
  const actions=[{index:1,type:'navigation',url:'https://fixture.test/login?access_token=recorded-private-token'}];
  const resolver=createBrowserParameterResolver({caseValues:{'r.entry':'https://fixture.test/login?access_token=configured-private-token'}});
  const input={actions,candidates:host.buildRecorderStepCandidates(actions),resolver,rebuildCandidate:(action,order)=>host.buildRecorderStepCandidate(action,order,null)};
  const generated = bind(input);
  assert.match(generated.candidates[0].automation_code, /goto\("@r\.recorded_secret_1"\)/);
  assert.doesNotMatch(JSON.stringify(generated), /recorded-private-token|configured-private-token/);
  assert.equal(safeRecorderStartUrl('https://user:private@fixture.test/login?next=shop&access_token=recorded-private-token#/?token=private'), 'https://fixture.test/login?next=shop');
  const result=bind({...input,parameterBindings:[{source_action_index:1,parameter_reference:'@r.entry'}]});
  assert.match(result.candidates[0].automation_code,/@r.entry/);assert.doesNotMatch(result.candidates[0].automation_code,/recorded-private-token|configured-private-token/);
});

test('private evidence strips captured values and rejects selectors derived from private data', () => {
  const actionValue = 'Synthetic-recorded-credential';
  const resolver = createBrowserParameterResolver();
  const action = { index: 2, type: 'fill', locator: '#safe', value: actionValue, text: actionValue,
    url: 'https://fixture.test/checkout?access_token=' + actionValue, page_title: 'Page ' + actionValue, private_input: true };
  const projected = projectRecorderActions({ actions: [action], resolver });
  assert.doesNotMatch(JSON.stringify(projected.forLearning), /Synthetic-recorded-credential/);
  assert.equal(projected.forCompilation[0].value, actionValue);
  assert.doesNotMatch(projected.forCompilation[0].text, /Synthetic-recorded-credential/);
  assert.throws(() => projectRecorderActions({ actions: [{ ...action, locator: '#'+actionValue }], resolver }), { code: 'AUTOMATION_RECORDER_PRIVATE_LOCATOR' });
});

test('iframe owners and popup identities cannot publish captured private values', () => {
  const resolver = createBrowserParameterResolver();
  const frame = { ...action(2, 'click', '', '#continue'), frame_scope: 'child',
    frame_url: 'https://fixture.test/form/body', frame_path: ['iframe[data-testid="working-frame"]'] };
  const [learned] = projectRecorderActions({ actions: [frame], resolver }).forLearning;
  assert.equal(learned.locator, 'page.frameLocator("iframe[data-testid=\\"working-frame\\"]").locator("#continue")');
  const credential = { ...action(1, 'fill', 'Record-local-fragment', '#password'), private_input: true };
  assert.throws(() => projectRecorderActions({ actions: [
    credential, { ...frame, frame_path: ['iframe[data-testid="Record-local-fragment"]'] }
  ], resolver }), { code: 'AUTOMATION_RECORDER_PRIVATE_LOCATOR' });
  const tab = { ...action(2, 'click', '', '#continue'), replay_tab: { identity: {
    schema: 'hellotest.tab-identity.v1', url: 'https://fixture.test/detail?token=fixture-sensitive-address'
  } } };
  assert.throws(() => projectRecorderActions({ actions: [tab], resolver }), { code: 'AUTOMATION_RECORDER_PRIVATE_TAB' });
  assert.throws(() => projectRecorderActions({ actions: [
    credential, { ...tab, replay_tab: { identity: { url: 'https://fixture.test/detail?q=Record-local-fragment' } } }
  ], resolver }), { code: 'AUTOMATION_RECORDER_PRIVATE_TAB' });
});

test('neutral fields and redirected URLs cannot reintroduce a captured credential', () => {
  const value = 'Synthetic secret with @ marker';
  const actions = [
    { ...action(1, 'fill', value, '#input-one'), private_input: true },
    action(2, 'fill', value, '#repeat'),
    { index: 3, type: 'navigation', url: 'https://fixture.test/confirmation?query=' + encodeURIComponent(value) }
  ];
  const result = prepare(actions, null, createBrowserParameterResolver());
  assert.deepEqual(result.requiredPrivateParameterNames, ['r.recorded_secret_1', 'r.recorded_secret_2', 'r.recorded_secret_3']);
  assert.doesNotMatch(JSON.stringify(result), /Synthetic(?:%20| )secret/);
});

test('browser-selected filenames require an explicit or unique original configured file parameter', () => {
  const actions = [{ ...action(1, 'upload', 'report.csv', '#file'), source: 'page-recorder' }];
  const resolver = createBrowserParameterResolver({ caseValues: { file: '/approved/runner/report.csv' } });
  const input = { actions, candidates: host.buildRecorderStepCandidates(actions), resolver, rebuildCandidate: (action, order) => host.buildRecorderStepCandidate(action, order) };
  assert.throws(() => bind(input), { code: 'AUTOMATION_RECORDER_UPLOAD_BINDING_REQUIRED' });
  const selected = bind({ ...input, parameterBindings: [{ source_action_index: 1, parameter_reference: '@t.file' }] });
  assert.match(selected.candidates[0].automation_code, /setInputFiles\("@t.file"\)/);
  assert.doesNotMatch(selected.candidates[0].automation_code, /report\.csv/);
  const named = createBrowserParameterResolver({ caseValues: { file: 'report.csv' } });
  const original = bind({ ...input, resolver: named, mappings: [{ step: source('upload', 'Upload @t.file'), candidates: input.candidates }] });
  assert.match(original.candidates[0].automation_code, /setInputFiles\("@t.file"\)/);
});

test('input bursts keep earlier submit values and tab boundaries, and explicit early choices follow their final fill',()=>{
  const actions=[action(1,'fill','a','#search'),action(2,'change','apple','#search'),{index:3,type:'click',locator:'#submit'},action(4,'fill','pear','#search'),{...action(5,'fill','orange','#search'),page_id:'other-tab'}];
  const candidates=host.buildRecorderStepCandidates(actions);
  assert.deepEqual(Array.from(candidates,row=>row.source_action_index),[2,3,4,5]);
  const result=bind({actions,candidates,resolver:createBrowserParameterResolver({caseValues:{query:'dynamic search'}}),parameterBindings:[{source_action_index:1,parameter_reference:'@t.query'}],rebuildCandidate:(action,order)=>host.buildRecorderStepCandidate(action,order,null)});
  assert.match(result.candidates[0].automation_code,/@t.query/);
  assert.match(result.candidates[2].automation_code,/pear/);assert.match(result.candidates[3].automation_code,/orange/);
});

test('real recorder finalization resolves selected inputs before mapping and publishes symbolic source without changing case data',async()=>{
  const file=path.resolve(__dirname,'../../backend/services/aiAutomationBuilder.service.js'),sourceText=fs.readFileSync(file,'utf8');
  const body=implementationFunctionSource('builder/recorderImport','finalizeRecorderBuild');
  const testCase={id:'automation',project_id:'project',app_type_id:'web-app',title:'Recorded account',automated:'yes',parameter_values:{'t.email':'public@example.test','r.login_secret':'Private-current-fixture'},test_data_options:{private_parameter_names:['r.login_secret']}};
  const original=structuredClone(testCase),step=source('sign-in','Fill @t.email and @r.login_secret');
  const actions=[action(1,'fill','public@example.test','#email'),action(2,'fill','Private-current-fixture','#password')];
  let artifact,selection,applied,automationStatus='ready',persistedRows=[step];
  const availableValues={...testCase.parameter_values,'t.manual_only':'stale manual default'};
  const resolver=createBrowserParameterResolver({caseValues:availableValues,privateParameterNames:['r.login_secret']});
  const dependencies={
    selectStepsForCase:{all:async()=>persistedRows},selectCaseWithScope:{get:async()=>({...testCase,automation_status:automationStatus})},
    normalizeGeneratedProgram:require("../../backend/lib/build/automationGeneratedProgram").normalizeGeneratedProgram,
    inferAutomationStepType:require('../../../platform/backend/src/utils/testStepAutomation').inferAutomationStepType,
    loadAutomationParameterContext:async()=>({runtime_parameter_values:availableValues,private_parameter_names:['r.login_secret']}),
    require:id=>id.endsWith('automationBrowserParameters')?{loadBrowserParameterResolver:async input=>{selection=input;return resolver;}}:id.endsWith('automationRecorderReadiness')?require("../../backend/lib/recording/automationRecorderReadiness"):id.endsWith('automationRecorderReplayPlan')?require("../../backend/lib/recording/automationRecorderReplayPlan"):require("../../backend/lib/recording/automationRecorderParameters"),
    buildRecorderRepositoryModel:async input=>{assert.equal(input.allowAiNaming,false);assert.doesNotMatch(input.projectPrompt(JSON.stringify({actions:input.capturedActions})),/Private-current-fixture/);return {};},
    buildRecorderStepCandidates:items=>items.map((action,index)=>host.buildRecorderStepCandidate(action,index+1,null)),
    buildRecorderStepCandidate:host.buildRecorderStepCandidate,
    appendEvent:async()=>{},MAX_CAPTURED_ACTIONS:180,
    buildAiRecorderMappings:async()=>{throw new Error('Recorder saves must not wait for a model alignment request');},
    mergeRecorderMappingGroups:value=>value,buildFallbackRecorderMappings:(steps,candidates)=>[{step:steps[0],candidates}],
    applyRecorderSteps:async input=>{applied=input;const result=input.recorderMappings.map(mapping=>({step_id:mapping.step.id,step_order:1,action:mapping.step.action,expected_result:mapping.step.expected_result,step_type:'web',operation:'updated',automation_code:mapping.candidates.map(candidate=>candidate.automation_code).join('\n')}));persistedRows=result.map(row=>({...row,id:row.step_id}));return result;},
    persistLearning:async()=>0,markTestCaseAutomationReady:{run:async()=>{automationStatus='ready';}},normalizeText:value=>value,
    markTestCaseAutomationIncomplete:{run:async()=>{automationStatus='incomplete';}},
    workspaceTransactionService:{createTransactionArtifact:async(_id,input)=>{artifact=input.content;return {id:'artifact'};}},
    createArtifactContent:require("../../backend/lib/build/automationPortableArtifact").createPortableAutomationArtifact,
    listLearningCacheRows:async()=>[],MAX_CACHE_ROWS:40,updateTransaction:async()=>{}
  };
  const finalize=new Function(...Object.keys(dependencies),body+'\nreturn finalizeRecorderBuild;')(...Object.values(dependencies));
  const result=await finalize({testCase,session:{id:'recorder'},createdBy:'author',transactionId:'transaction',capturedActions:actions,capturedNetwork:[],targetStepId:'sign-in',parameterSelection:{test_suite_id:'selected-suite'}});
  assert.equal(selection.test_suite_id,'selected-suite');assert.equal(selection.materialize,false);
  assert.match(applied.recorderMappings[0].candidates[0].automation_code,/@t.email/);assert.match(applied.recorderMappings[0].candidates[1].automation_code,/@r.login_secret/);
  assert.doesNotMatch(artifact,/Private-current-fixture|stale manual default/);assert.match(artifact,/public@example.test/);assert.match(artifact,/@r.login_secret/);
  assert.equal(result.generated_step_count,1);assert.deepEqual(testCase,original,'finishing a recording cannot reset own parameters or their privacy settings');
  assert.equal(result.automation_status,'ready','linked recorded actions can run without an assertion in every section');
  assert.deepEqual(Array.from(result.warnings),[]);
  assert.equal(persistedRows[0].expected_result,step.expected_result,'recording keeps the authored expectation as specification');
  assert.doesNotMatch(persistedRows[0].automation_code,/\bexpect\(/,'recording never manufactures a business assertion');
  dependencies.workspaceTransactionService.createTransactionArtifact=async()=>{throw new Error('Optional artifact store unavailable');};
  const savedWithoutArtifact=await finalize({testCase,session:{id:'recorder'},createdBy:'author',transactionId:'transaction',capturedActions:actions,capturedNetwork:[],targetStepId:'sign-in'});
  assert.equal(savedWithoutArtifact.generated_step_count,1);assert.equal(savedWithoutArtifact.artifact_id,null);
  assert.equal(savedWithoutArtifact.automation_status,'ready');
  assert.equal(savedWithoutArtifact.warnings.length,1);assert.ok(savedWithoutArtifact.warnings.some(warning=>/downloadable source artifact/.test(warning)));
});
