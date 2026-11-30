const test=require('node:test'),assert=require('node:assert/strict');
const {createBrowserParameterResolver}=require("../../backend/lib/parameters/automationBrowserParameters");
const {missingBuildInputs,assertBuildInputs,assertCurrentBuildInputs}=require("../../backend/lib/build/automationBuildInputPreflight");
test('missing authored static inputs are identified before browser/generation work without inventing values',()=>{
 const steps=[{id:'entry',action:'Open signup'},{id:'data',action:'Enter @t.name and @t.email',expected_result:'Name @t.name shown'}];
 const resolver=createBrowserParameterResolver({caseValues:{'t.email':'known@example.test'},steps});
 assert.deepEqual(missingBuildInputs(steps,resolver).map(row=>({id:row.step_id,keys:row.required_parameters})),[{id:'data',keys:['t.name']}]);
 assert.throws(()=>assertBuildInputs(steps,resolver),error=>error.code==='AUTOMATION_DEPENDENCY_MISSING'&&error.active_step_id==='data'&&error.generation_provider_requests===0&&error.browser_actions===0);
});
test('configured empty values remain valid and old generated source or run captures do not create static blockers',()=>{
 const steps=[{id:'input',action:'Enter @t.name',automation_code:'await page.fill("#old","@t.obsolete");'},{id:'capture',action:'Check @r.generated-code'}];
 const resolver=createBrowserParameterResolver({caseValues:{'t.name':''},steps});
 assert.doesNotThrow(()=>assertBuildInputs(steps,resolver));
});
test('a prior authored API capture handoff is excluded from browser-only static input checks',()=>{
 const api={id:'invoice',step_type:'api',action:'Fetch invoice with @t.http_token',api_request:{method:'GET',url:'/invoice',captures:[{path:'$.number',parameter:'t.invoice'}]}};
 const web={id:'input',step_type:'web',action:'Enter @t.invoice'};
 const steps=[api,web];
 const resolver=createBrowserParameterResolver({steps});
 assert.deepEqual(missingBuildInputs(steps,resolver),[]);
 assert.deepEqual(missingBuildInputs([web,api],resolver).map(row=>row.required_parameters),[['t.invoice']]);
});
test('structured interactive setup catches a missing signed-in fixture before dispatch and admits authored sign-in',()=>{
 const fixture={id:'fixture',action:'An authenticated administrator session is active',expected_result:'The Roles catalog is visible',group_kind:'local',group_name:'Preconditions'};
 const resolver=createBrowserParameterResolver({steps:[fixture]});
 assert.throws(()=>assertBuildInputs([fixture],resolver,{requireInteractiveSetup:true}),error=>{
  assert.equal(error.blocked_steps[0].dependency_type,'runtime_fixture');
  assert.equal(error.browser_actions,0);
  assert.equal(error.generation_provider_requests,0);
  return true;
 });
 assert.doesNotThrow(()=>assertBuildInputs([fixture],resolver), 'Inspect-only builds may author unverified source.');
 const login={id:'login',action:'Sign in with @r.account',phase:'precondition'};
 assert.deepEqual(missingBuildInputs([login,fixture],resolver,{requireInteractiveSetup:true}).map(item=>item.required_parameters),[['r.account']]);
 const approved=createBrowserParameterResolver({caseValues:{'r.account':'synthetic@example.test'},steps:[login,fixture]});
 assert.doesNotThrow(()=>assertBuildInputs([login,fixture],approved,{requireInteractiveSetup:true}));
});
test('an active unresolved unscoped input stops before model/browser work instead of permitting invented literals',()=>{
 const resolver=createBrowserParameterResolver({caseValues:{}});
 assert.throws(()=>assertCurrentBuildInputs({stepId:'name',parameterReferences:['r.name']},resolver),error=>{
  assert.equal(error.code,'AUTOMATION_DEPENDENCY_MISSING');
  assert.equal(error.active_step_id,'name');
  assert.deepEqual(error.blocked_steps[0].required_parameters,['r.name']);
  assert.equal(error.current_step_generation_provider_requests,0);
  assert.equal(error.current_step_browser_actions,0);
  assert.match(error.message,/@r\.name/);
  return true;
 });
});
test('future captures do not block the current section and an already bound runtime capture remains usable',()=>{
 const resolver=createBrowserParameterResolver({caseValues:{'r.name':'Configured Name','r.code':'123456'}});
 assert.doesNotThrow(()=>assertCurrentBuildInputs({stepId:'entry',parameterReferences:[]},resolver));
 assert.doesNotThrow(()=>assertCurrentBuildInputs({stepId:'name',parameterReferences:['r.name']},resolver));
 assert.doesNotThrow(()=>assertCurrentBuildInputs({stepId:'verification',parameterReferences:['r.code']},resolver));
 assert.throws(()=>assertCurrentBuildInputs({stepId:'later',parameterReferences:['r.future-capture']},resolver),{code:'AUTOMATION_DEPENDENCY_MISSING'});
});
test('configured empty and private inputs are bindings and diagnostics disclose only missing names',()=>{
 const resolver=createBrowserParameterResolver({caseValues:{'r.name':'','r.password':'configured-private-value'}});
 assert.doesNotThrow(()=>assertCurrentBuildInputs({stepId:'negative',parameterReferences:['r.name','r.password']},resolver));
 assert.throws(()=>assertCurrentBuildInputs({stepId:'missing',parameterReferences:['r.name','r.password','r.email']},resolver),error=>{
  assert.deepEqual(error.blocked_steps[0].required_parameters,['r.email']);
  assert.doesNotMatch(JSON.stringify(error),/configured-private-value/);
  return true;
 });
});
