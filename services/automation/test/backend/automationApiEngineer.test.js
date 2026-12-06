const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const utils=require('../../../platform/backend/src/utils/testStepAutomation');
const {requiresAutomationStartUrl}=require('../../../platform/backend/src/utils/automationStartUrl');
const {executeApiRequestStep}=require('../../backend/services/apiRequestExecution.service');
// Pinned @playwright/mcp 0.0.84 read-only snapshot contract. Inspected previews
// advertise real native functions even when the model needs no additional read.
const nativeReadOnlyTools=[{name:'browser_snapshot',description:'Capture accessibility snapshot of the current page, this is better than screenshot',annotations:{readOnlyHint:true},inputSchema:{type:'object',properties:{target:{type:'string'},filename:{type:'string'},depth:{type:'number'},boxes:{type:'boolean'}},additionalProperties:false}},
 {name:'browser_navigate',description:'Open the reviewed initial page',inputSchema:{type:'object',properties:{url:{type:'string'}},required:['url']}}];
const invoiceBrowserEvidence=()=>({content:[{type:'text',text:'### Snapshot\n- heading "Invoice" [ref=e1]'}]});

function loadBuilder({response,providerMessage,dbWrites=[],requests=[],denied=false,browserFixture,browserEntryFixture,upstreamFixture,integrationFixture,environmentFixture,dataSetFixture,resolverInputs=[],mappingResponse=instructionMappingResponse,managedTransport=false}={}){
 const file=path.resolve(__dirname,'../../backend/services/aiAutomationBuilder.service.js');
 const original=require('node:module').createRequire(file),exports={};
 const db={prepare:sql=>({get:async()=>({id:'app',type:'unified'}),all:async()=>[],run:async()=>{dbWrites.push(sql);}})};
 const inject=id=>{
 if (typeof id === 'string' && id.startsWith('./builder/')) return require('node:module').createRequire(require.resolve('@hellotest/automation/build'))(id);
 if (id.endsWith('/automationAuthoringAdmission.service') || id === '@hellotest/automation/authoring-admission') return {withBuild:async(_scope,reserve)=>reserve(),withRecorder:async(_scope,reserve)=>reserve(),assertNoRecorder:async()=>({state:'idle'})};

  if(id.endsWith('/automationModelClient')){const module={exports:{}};new Function('require','module',fs.readFileSync(require.resolve("../../backend/lib/build/automationModelClient"),'utf8'))(specifier=>inject(specifier.startsWith('.')?'./'+path.relative(path.dirname(file),path.resolve(path.dirname(require.resolve("../../backend/lib/build/automationModelClient")),specifier)):specifier),module);return module.exports;}
  if(id.endsWith('/db')||id.endsWith('/obsDb'))return db;
  if(id.endsWith('/testStepAutomation'))return utils;
  if(id.endsWith('/stepParameterResolution'))return original(id);
  if(id.endsWith('/automationActorModelPolicy'))return original(id);
  if(id.endsWith('/llmTraceContext')||id.endsWith('/postgresConnectionRetry'))return original(id);
  if(id.endsWith('/automationCaseType')||id.endsWith('/automationRuntimeSpecialist')||id.endsWith('/automationApiParameterContract')||id.endsWith('/automationApiIntent')||id.endsWith('/automationExpectedResultTemplate')||id.endsWith('/automationJsonOutputRetry'))return original(id);
  if(id.endsWith('/optionalEvidenceAccess.service'))return {getOptionalEvidenceAccess:async(_,__,keys)=>{
    const allowed = !(typeof denied === 'function' ? denied() : denied);
    return Object.fromEntries(keys.map(key => [key, allowed]));
  }};
  if(id.endsWith('/testEnvironment.service')&&environmentFixture)return {getTestEnvironment:async()=>environmentFixture};
  if(id.endsWith('/aiLlmSelection.service'))return {resolveLlmIntegrationForUsage:async()=>({type:"llm",is_active:true,id:'llm',api_key:'fixture-only',model:'fixture',base_url:'https://provider.fixture/v1'})};
  if(id.endsWith('/llmHttpClient'))return managedTransport?original(id):{fetchLlmWithRetry:async(url,init)=>{requests.push(JSON.parse(init.body));const request=requests.at(-1),mapping=mappingResponse(request),output=mapping===undefined?(typeof response==='function'?response(requests.length,request):response):mapping;return {ok:true,json:async()=>({choices:[{message:providerMessage?.(request,output)||{content:JSON.stringify(output)}}]})};}};
  if(id.endsWith('/llmCapacityRetry'))return {retryLlmCapacity:async fn=>fn({timeoutMs:30000})};
  if(id.endsWith('/aiInstructionBlocks'))return {aiInstructionBlock:(feature,key)=>require('../../../platform/shared/aiFeatureCatalog.json').find(row=>row.id===feature)?.defaults.instruction_blocks[key]||''};
  if(id.endsWith('/llmResponse'))return {getCompletionContent:payload=>payload.choices[0].message.content};
  if(id.endsWith('/aiConfiguration.service'))return managedTransport?original(id):{resolve:async()=>({config:{}})};
  if(id.endsWith('/aiFeatureRuntime'))return managedTransport?original(id):{validateValue:async()=>{}};
  if(id.endsWith('/automationBrowserParameters')){const parameters=original(id);return environmentFixture||dataSetFixture?{...parameters,loadBrowserParameterResolver:async input=>{resolverInputs.push(input);return parameters.createBrowserParameterResolver({...input,environment:environmentFixture,dataSet:dataSetFixture});}}:parameters;}
  if(id.endsWith('/automationBrowserAgent')&&browserFixture)return browserFixture;
  if(id.endsWith('/automationBrowserEntry'))return browserEntryFixture || original(id);
  if(id.endsWith('/automationUpstreamMcpClient')&&upstreamFixture)return upstreamFixture;
  if(id.endsWith('/automationPreviewBrowser')){
    const module={exports:{}};
    const filename=require.resolve('../../backend/lib/upstream/automationPreviewBrowser');
    const nativeRequire=require('node:module').createRequire(filename);
    new Function('require','module',fs.readFileSync(filename,'utf8'))(specifier=>
      specifier==='./automationUpstreamMcpClient'&&upstreamFixture?upstreamFixture:nativeRequire(specifier),module);
    return module.exports;
  }
  if(id.endsWith('/automationUpstreamEngineer')||id.endsWith('/automationUpstreamSectionSource')||id.endsWith('/automationBuildPipelineOptions')||id.endsWith('/automationBuildInputPreflight')||id.endsWith('/automationTokenUsage')||id.endsWith('/automationBuildEnvironment')||id.endsWith('/automationReadiness.service'))return original(id);
  if(id.endsWith('/automationDraftVerification')||id.endsWith('/automationSavedBuildVerificationHooks')||id.endsWith('/automationVerificationContract')||id.endsWith('/automationPartialPreview'))return original(id);
  if(id.endsWith('/automationPartialPreview'))return original(id);
  if(id.endsWith('/integration.service'))return {getActiveIntegrationByTypeForProject:async()=>integrationFixture===undefined?{base_url:'http://engine.fixture',config:{}}:integrationFixture};
  if(id.endsWith('/automationAssertionTimeout')||id.endsWith('/automationFlowPlanning'))return original(id);
  if(id.endsWith('/automationGeneratedProgram')||id.endsWith('/automationGenerationGrounding')||id.endsWith('/automationBuildCompletion')||id.endsWith('/automationStartUrl')||id.endsWith('/automationKnowledgeContext')||id.endsWith('/automationPortableArtifact'))return original(id);
  if(id==='crypto')return require('node:crypto');
  return {};
 };
 new Function('require','exports',`${fs.readFileSync(file,'utf8')}\nexports.testNormalize=normalizeLlmBuild;exports.testBuildBrowserIntegration=resolveBuildBrowserIntegration;`)(inject,exports);
 return exports;
}

function instructionMappingResponse(request){
 const content=request.messages.filter(message=>message.role==='user').at(-1).content;
 const start=content.indexOf('{"task":"Map the authoritative');
 if(start<0)return;
 const payload=JSON.parse(content.slice(start));
 return {schema:'hellotest.playwrightInstructionMapping.v1',steps:payload.steps.map(step=>({step_id:step.step_id,source_sha256:step.source_sha256,instructions:step.operations.map(op=>({operation_id:op.operation_id,kind:op.kind,depth:op.depth,label:op.kind==='assertion'?'Verify':'Open URL',args:[]}))}))};
}

function readOnlyUpstreamResponse(request,{source,apiRequest}={}){
 const mapping=instructionMappingResponse(request);
 if(mapping)return mapping;
 const content=request.messages.filter(message=>message.role==='user').at(-1).content;
 const payload=JSON.parse(content.startsWith('{')?content:content.slice(content.indexOf('{"task":')));
 if(payload.task?.startsWith('Generate only this authored API'))return {summary:'Generated the documented API contract',steps:[{step_id:payload.current_section.id,step_type:'api',api_request:apiRequest}]};
 if(payload.task?.startsWith('Save this section'))return {automation_code:source};
 return {done:true};
}

test('build inference identifies explicit API actions and retains Web/native saved sources',()=>{
 for(const action of ['GET /orders','I GET /orders','Send a POST request to @r.base_url/orders','When send an HTTP GET request to https://api.fixture/orders','Call the API endpoint to create an order'])assert.equal(utils.inferAutomationStepType({action,step_type:'web'}),'api',action);
 for(const action of ['Click the API docs link','Open https://api.fixture/orders','Verify API documentation is visible'])assert.equal(utils.inferAutomationStepType({action,step_type:'web'}),'web',action);
 assert.equal(utils.inferAutomationStepType({action:'POST /orders',step_type:'web',automation_code:'await page.click("#post");'}),'web');
 assert.equal(utils.inferAutomationStepType({action:'POST /orders',step_type:'ios'}),'ios');
 assert.equal(utils.inferAutomationStepType({action:'Create an order',step_type:'web'},{appTypeKind:'api'}),'api');
 assert.equal(requiresAutomationStartUrl({steps:[{action:'POST /orders'}]}),false);
 assert.equal(requiresAutomationStartUrl({steps:[{action:'POST /orders'},{action:'Click Checkout'}]}),true);
});

test('paired builds inherit only the selected public assertion policy and remain available without a remote integration',async()=>{
 const scope={bridgeId:'bridge',projectId:'project',caseId:'case',userId:'actor'},selected={base_url:'https://engine.fixture',config:{assertion_timeout_ms:'45000',navigation_timeout_ms:'45000',shared_secret:'PRIVATE_UNUSED_FIXTURE'}};
 const paired=await loadBuilder({integrationFixture:selected}).testBuildBrowserIntegration({project_id:'project'},scope);
 assert.equal(paired.paired_browser_bridge,scope);assert.deepEqual(paired.config,{assertion_timeout_ms:45000,navigation_timeout_ms:45000});assert.equal(paired.base_url,undefined);assert.doesNotMatch(JSON.stringify(paired),/PRIVATE_UNUSED_FIXTURE/);
 const absent=await loadBuilder({integrationFixture:null}).testBuildBrowserIntegration({project_id:'project'},scope);assert.deepEqual(absent.config,{});assert.equal(absent.paired_browser_bridge,scope);
 assert.equal(await loadBuilder({integrationFixture:selected}).testBuildBrowserIntegration({project_id:'project'},null),selected);
});

test('standalone preflight enables one handshake retry by default and rechecks authority on every connection', async () => {
 const input = { projectId:'project', appTypeId:'app', user:{id:'actor'}, startUrl:'https://application.test/' };
 let checks = 0;
 const browserEntryError = require('../../backend/lib/browser/automationBrowserEntry').browserEntryError;
 const builder = loadBuilder({ denied: () => ++checks === 3, browserEntryFixture: {
  browserEntryError, probeBrowserEntry: async ({retryStartup,beforeConnect}) => {
   assert.equal(retryStartup,true);
   await beforeConnect();
   await beforeConnect();
  }
 } });
 await assert.rejects(builder.preflightAutomationBrowser(input), {code:'AUTOMATION_BUILD_ACCESS_REQUIRED',statusCode:403});
 assert.equal(checks,3);
 checks = 0;
 const noRetry = loadBuilder({ denied: () => { checks++; return false; }, browserEntryFixture: {
  browserEntryError, probeBrowserEntry: async ({retryStartup,beforeConnect}) => {
   assert.equal(retryStartup,false);
   await beforeConnect();
  }
 } });
 assert.equal((await noRetry.preflightAutomationBrowser({...input,retryStartup:false})).status,'ready');
 assert.equal(checks,2);
});

test('API requests retain authentication, query, cookies, redirects, schema and operators through normalization',()=>{
 const request={method:'POST',url:'@r.base_url/orders',query_params:[{key:'region',value:'@t.region'}],cookies:[{key:'session',value:'@r.session'}],auth:{type:'bearer',credential_reference:'@r.api_token'},follow_redirects:false,body_mode:'json',body:'{"name":"@t.name"}',validations:[{kind:'status',expected:'201'},{kind:'json_schema',expected:'{"type":"object","required":["id"],"properties":{"id":{"type":"integer"}}}'},{kind:'json_path',target:'$.id',operator:'gt',expected:'0'}],captures:[{path:'$.id',parameter:'@r.order_id'}]};
 const normalized=utils.validateGeneratedApiRequest(request,{expectedResult:'Order created'});
 for(const key of ['query_params','cookies','auth','follow_redirects','captures'])assert.deepEqual(normalized[key],request[key]);
 assert.equal(normalized.validations[1].expected,request.validations[1].expected);assert.equal(normalized.validations[2].operator,'gt');
 assert.throws(()=>utils.validateGeneratedApiRequest({...request,auth:{type:'bearer'}}),/credential_reference/);
 assert.throws(()=>utils.validateGeneratedApiRequest({...request,validations:[]},{expectedResult:'Order created'}),/explicit response assertions/);
 assert.throws(()=>utils.validateGeneratedApiRequest({...request,validations:[]},{expectedResult:'Order created',existingRequest:{method:'POST',url:request.url}}),/explicit response assertions/,'An existing request URL cannot bypass response assertions.');
 assert.throws(()=>utils.validateGeneratedApiRequest({...request,validations:[{kind:'json_schema',expected:'{}'}]}),/nonempty JSON Schema/);
 assert.throws(()=>utils.validateGeneratedApiRequest({...request,query:{region:'east'}}),/discarded/);
});

test('API Build preserves the authored endpoint and execution options while completing response assertions', async () => {
 const url = 'https://api.fixture/orders';
 const authored = {
  method: 'POST', url, body_mode: 'json', body: '{"quantity":2}',
  headers: [{ key: 'Content-Type', value: 'application/json' }],
  query_params: [{ key: 'label', value: 'one' }, { key: 'label', value: 'two' }],
  timeout_ms: 45_000, follow_redirects: false
 };
 const complete = { ...authored, validations: [{ kind: 'status', expected: '201' }] };
 for (const mutation of [
  { url: `${url}/other` }, { body: '{"quantity":3}' }, { timeout_ms: 1000 }, { follow_redirects: true },
  { query_params: [{ key: 'label', value: 'one' }] },
  { headers: [{ key: 'Content-Type', value: 'text/plain' }] }
 ]) {
  assert.throws(() => utils.validateGeneratedApiRequest({ ...complete, ...mutation }, { existingRequest: authored }), /Preserve authored|Preserve the authored/);
 }
 const requests = [];
 const builder = loadBuilder({
  requests,
  response: attempt => ({
   summary: 'Create the configured order',
   steps: [{
    step_id: 'draft-step-1', step_type: 'api',
    api_request: attempt === 1 ? { ...complete, url: `${url}/other` } : complete
   }]
  })
 });
 const result = await builder.previewAutomationDraft({
  project_id: 'project', app_type_id: 'app', user_id: 'actor',
  draft: { title: 'Create an order', steps: [{ step_type: 'api', action: 'Create the order', expected_result: 'HTTP 201', api_request: authored }] }
 });
 assert.equal(requests.length, 2);
 assert.match(JSON.stringify(requests[1]), /Preserve the authored request field url/);
 assert.deepEqual(result.steps[0].api_request, utils.normalizeApiRequest(complete));
 assert.equal(result.side_effects.target_requests, 0);
});

test('API authoring corrects same-origin endpoint drift and missing authored checks before streaming ready', async () => {
 const requests = [], events = [];
 const complete = {method:'GET',url:'https://api.fixture/orders?region=west',
  validations:[{kind:'status',expected:'201'},{kind:'json_path',target:'$.state',expected:'ready'}],
  captures:[{path:'$.id',parameter:'@r.order_id'}]};
 const builder = loadBuilder({requests,response:attempt=>({summary:'Review the documented order',steps:[{
  step_id:'api',step_type:'api',api_request:attempt===1?{...complete,url:'https://api.fixture/archive?region=west'}:
    attempt===2?{...complete,validations:[{kind:'status',expected:'200'}]}:complete
 }]})});
 const result = await builder.previewAutomationDraft({draft:{title:'Review order',steps:[{
  id:'api',step_type:'api',action:'GET /orders?region=west',expected_result:'HTTP 201 and JSON $.state is "ready"; capture $.id as @r.order_id'
 }]},project_id:'project',app_type_id:'app',user_id:'actor',additional_context:'The approved test API is https://api.fixture',onProgress:async event=>events.push(event)});
 assert.equal(requests.length,3);
 assert.match(JSON.stringify(requests[1]),/exact documented endpoint/);
 assert.match(JSON.stringify(requests[2]),/authored HTTP 201/);
 assert.deepEqual(result.steps[0].api_request,utils.normalizeApiRequest(complete));
 assert.equal(events.filter(event=>event.phase==='automation.agent.section.ready').length,1);
 assert.equal(result.verification_status,'unverified');
 assert.equal(result.side_effects.target_requests,0);
});

test('API authoring checks JSONPath and response captures and rejects dependency cycles', () => {
 const {testNormalize}=loadBuilder();
 const producer={id:'create',step_order:1}, consumer={id:'inspect',step_order:2};
 const expected='HTTP 201; JSON $.state equals "ready"; extract $.id into @r.order_id';
 const producerStep={...producer,step_type:'api',action:'POST https://api.fixture/orders',expected_result:expected};
 const consumerStep={...consumer,step_type:'api',action:'GET https://api.fixture/orders/@r.order_id',expected_result:'HTTP 200'};
 const create={method:'POST',url:'https://api.fixture/orders',validations:[{kind:'status',expected:'201'},{kind:'json_path',target:'$.state',expected:'ready'}],captures:[{path:'$.id',parameter:'@r.order_id'}]};
 const inspect={method:'GET',url:'https://api.fixture/orders/@r.order_id',validations:[{kind:'status',expected:'200'}]};
 const candidate=(step,api_request)=>({step_id:step.id,step_type:'api',api_request});
 assert.deepEqual(testNormalize({steps:[candidate(consumer,inspect),candidate(producer,create)]},[producerStep,consumerStep],[],null).updates.map(item=>item.step.id),['create','inspect']);
 assert.throws(()=>testNormalize({steps:[candidate(producer,{...create,validations:[...create.validations.slice(0,1),{kind:'json_path',target:'$.state',expected:'archived'}]})]},[producerStep],[],null),/authored JSONPath eq check/);
 assert.throws(()=>testNormalize({steps:[candidate(producer,{...create,validations:[...create.validations,{kind:'json_path',target:'$.state',expected:'archived'}]})]},[producerStep],[],null),/contradictory JSONPath/);
 assert.throws(()=>testNormalize({steps:[candidate(producer,{...create,url:'https://api.fixture/orders?mode=preview',query_params:[{key:'force',value:'true'}]})]},[{...producerStep,action:'POST /orders?mode=preview'}],[],null),/exact documented endpoint/);
 assert.throws(()=>testNormalize({steps:[candidate(producer,{...create,captures:[{path:'$.other_id',parameter:'@r.order_id'}]})]},[producerStep],[],null),/authored response capture/);
 assert.throws(()=>testNormalize({steps:[candidate(producer,{...create,body_mode:'json',body:'{"id":"@r.order_id"}'})]},[producerStep],[],null),{code:'AUTOMATION_API_CAPTURE_DEPENDENCY_INVALID'});
 assert.throws(()=>testNormalize({steps:[candidate(consumer,inspect),candidate(producer,create)]},[{...consumerStep,step_order:1},{...producerStep,step_order:2}],[],null),{code:'AUTOMATION_API_CAPTURE_DEPENDENCY_INVALID'});
});

test('API intent retains explicit payload shape, negative response checks, scoped status and latency', () => {
 const {testNormalize}=loadBuilder(), step={id:'submit',step_order:1,step_type:'api',
  action:'POST https://api.fixture/orders with JSON body {"account":"@t.account","quantity":0}',
  expected_result:'HTTP @t.expected_status; JSON $.count is at most 0; response header X-Request-ID exists; response body excludes "accepted"; response time is at most 2 seconds'};
 const request={method:'POST',url:'https://api.fixture/orders',body_mode:'json',body:'{"quantity":0,"account":"@t.account"}',validations:[
  {kind:'status',expected:'@t.expected_status'},{kind:'json_path',target:'$.count',operator:'lte',expected:'0'},
  {kind:'header_present',target:'x-request-id'},{kind:'body_not_contains',expected:'accepted'},{kind:'response_time',expected:'2000'}]};
 const normalize=api_request=>testNormalize({steps:[{step_id:step.id,step_type:'api',api_request}]},[step],[],null);
 assert.equal(normalize(request).updates.length,1);
 assert.throws(()=>normalize({...request,body:'{"quantity":1,"account":"@t.account"}'}),/exact authored JSON request body/);
 assert.throws(()=>normalize({...request,query_params:[{key:'skip',value:'true'}]}),/exact documented endpoint/);
 assert.throws(()=>normalize({...request,validations:request.validations.filter(item=>item.kind!=='header_present')}),/response header x-request-id/);
 assert.throws(()=>normalize({...request,validations:request.validations.filter(item=>item.kind!=='response_time')}),/response time check/);
 assert.throws(()=>normalize({...request,validations:request.validations.map(item=>item.kind==='status'?{...item,expected:'200'}:item)}),/authored HTTP @t.expected_status/);
});

test('API drafts preserve an ordered validated prefix and stop before authoring a request with an unavailable input', async () => {
 const requests=[],events=[],writes=[];
 const valid={method:'GET',url:'https://api.fixture/readiness',validations:[{kind:'status',expected:'200'}]};
 const builder=loadBuilder({requests,dbWrites:writes,response:{summary:'Readiness and an account',steps:[{step_id:'ready',step_type:'api',api_request:valid},
  {step_id:'account',step_type:'api',api_request:{method:'GET',url:'https://api.fixture/accounts/guessed',validations:[{kind:'status',expected:'200'}]}},
  {step_id:'audit',step_type:'api',api_request:{method:'GET',url:'https://api.fixture/audit',validations:[{kind:'status',expected:'200'}]}}]}});
 const result=await builder.previewAutomationDraft({draft:{title:'Read an account',automation_case_type:'api',steps:[
  {id:'ready',step_type:'api',action:'GET https://api.fixture/readiness',expected_result:'HTTP 200'},
  {id:'account',step_type:'api',action:'GET https://api.fixture/accounts/@t.account_id',expected_result:'HTTP 200'},
  {id:'audit',step_type:'api',action:'GET https://api.fixture/audit',expected_result:'HTTP 200'}
 ]},project_id:'project',app_type_id:'app',user_id:'actor',presentation:'artifact',onProgress:async event=>events.push(event)});
 assert.equal(result.completion_status,'partial');assert.deepEqual(result.completed_step_ids,['ready']);
 assert.deepEqual(result.pending_step_ids,['account','audit']);assert.deepEqual(result.blocked_steps[0].required_parameters,['t.account_id']);
 assert.deepEqual(result.steps[0].api_request,utils.normalizeApiRequest(valid));
 assert.equal(result.steps[1].api_request,null);assert.equal(result.steps[2].api_request,null);assert.equal(result.executable,undefined);
 assert.equal(requests.length,1);assert.deepEqual(writes,[]);
 assert.ok(events.some(event=>event.phase==='automation.agent.section.ready'&&event.details.step_id==='ready'));
 assert.ok(events.some(event=>event.phase==='automation.agent.dependencies'&&event.details.active_step_id==='account'));
});

test('API authoring retries a payload with invented fixture data and keeps the supplied binding in the matching field', async () => {
 const requests=[];
 const builder=loadBuilder({requests,response:attempt=>({summary:'Create the requested item',steps:[{
  step_id:'item',step_type:'api',api_request:{method:'POST',url:'https://api.fixture/items',body_mode:'json',
   body:attempt===1?'{"name":"@t.name","region":"invented"}':'{"name":"@t.name"}',validations:[{kind:'status',expected:'201'}]}
 }]})});
 const result=await builder.previewAutomationDraft({draft:{title:'Create item',automation_case_type:'api',parameter_values:{name:'Fixture item'},steps:[{
  id:'item',step_type:'api',action:'POST https://api.fixture/items with name @t.name',expected_result:'HTTP 201'
 }]},project_id:'project',app_type_id:'app',user_id:'actor'});
 assert.equal(requests.length,2);assert.match(JSON.stringify(requests[1]),/Do not invent extra body fields or fixture values/);
 assert.equal(result.steps[0].api_request.body,'{"name":"@t.name"}');
});

test('a relative API endpoint binds the unique approved origin and keeps the dynamic path and query intact', async () => {
 const requests=[];
 const builder=loadBuilder({requests,response:{summary:'Read the configured account',steps:[{step_id:'read',step_type:'api',api_request:{
  method:'GET',url:'/accounts/@t.account_id',query_params:[{key:'region',value:'@t.region'}],validations:[{kind:'status',expected:'200'}]
 }}]}});
 const result=await builder.previewAutomationDraft({draft:{title:'Read account',automation_case_type:'api',parameter_values:{account_id:'known-account',region:'east'},steps:[{
  id:'read',step_type:'api',action:'GET /accounts/@t.account_id?region=@t.region',expected_result:'HTTP 200'
 }]},additional_context:'The approved order API origin is https://api.fixture',project_id:'project',app_type_id:'app',user_id:'actor'});
 assert.equal(requests.length,1);
 assert.equal(result.steps[0].api_request.url,'https://api.fixture/accounts/@t.account_id');
 assert.deepEqual(result.steps[0].api_request.query_params,[{key:'region',value:'@t.region'}]);
});

test('a fully documented coarse API brief maps each operation and matching expected result without a planning proposal', async () => {
 const requests=[];
 const builder=loadBuilder({requests,response:{summary:'Create and read the returned order',steps:[
  {step_id:'draft-step-1',step_type:'api',api_request:{method:'POST',url:'/orders',validations:[{kind:'status',expected:'201'}],captures:[{path:'$.id',parameter:'@r.order_id'}]}},
  {step_id:'draft-step-2',step_type:'api',api_request:{method:'GET',url:'/orders/@r.order_id',validations:[{kind:'status',expected:'200'}]}}
 ]}});
 const result=await builder.previewAutomationDraft({draft:{title:'Create and read order',automation_case_type:'api',automation_start_url:'https://api.fixture',description:'POST /orders => HTTP 201; capture $.id as @r.order_id\nGET /orders/@r.order_id => HTTP 200'},project_id:'project',app_type_id:'app',user_id:'actor'});
 assert.deepEqual(result.steps.map(step=>[step.action,step.expected_result]),[['POST /orders','HTTP 201; capture $.id as @r.order_id'],['GET /orders/@r.order_id','HTTP 200']]);
 assert.equal(result.validation.status,'passed');assert.equal(requests.length,1);
 assert.equal(result.steps[1].api_request.url,'/orders/@r.order_id');
});

test('an explicitly API-only case in a Unified application dispatches only the API Engineer without opening a browser',async()=>{
 const requests=[],browserCalls=[];
 const builder=loadBuilder({requests,browserFixture:{connectAutomationBrowser:async()=>{browserCalls.push(true);throw Error('An API-only build must never inspect a browser.');}},response:{summary:'Read saved API health contract',steps:[{step_id:'draft-step-1',step_type:'api',api_request:{method:'GET',url:'https://api.fixture/health',validations:[{kind:'status',expected:'200'},{kind:'json_path',target:'$.ok',expected:'true'}]}}]}});
 const result=await builder.previewAutomationDraft({draft:{title:'API readiness',automation_case_type:'api',steps:[{step_type:'api',action:'GET https://api.fixture/health',expected_result:'HTTP 200 and JSON ok true'}]},project_id:'project',app_type_id:'app',user_id:'actor',inspect_browser:true});
 assert.deepEqual(browserCalls,[]);assert.equal(requests.length,1);
 assert.equal(result.draft.automation_case_type,'api');assert.equal(result.draft.test_data_options.automation_case_type,'api');assert.equal(result.automation_start_url,null);
 assert.match(JSON.stringify(requests[0]),/API Automation Engineer/);assert.doesNotMatch(JSON.stringify(requests[0]),/Web Automation Engineer/);
 assert.match(result.executable.code,/api\.request/);assert.equal(result.verification_status,'unverified');
});

test('selected Test Environment replaces a stale draft URL and keeps only its reference in execution provenance',async()=>{
 const environmentFixture={id:'environment',project_id:'project',app_type_id:'app',base_url:'https://qa.fixture.test/login',variables:[{key:'password',value:'PRIVATE_ENV_FIXTURE',is_secret:true}]};
 const requests=[],builder=loadBuilder({requests,environmentFixture,response:{summary:'Verify the selected environment login',steps:[{step_id:'draft-step-1',step_type:'web',automation_code:'await page.goto("https://qa.fixture.test/login"); await expect(page.getByRole("heading", {name:"Login", exact:true})).toBeVisible();'}]}});
 const result=await builder.previewAutomationDraft({draft:{title:'Login',automation_start_url:'https://stale.fixture.test/login',steps:[{step_type:'web',action:'Open login',expected_result:'Login heading is visible'}]},test_environment_id:'environment',project_id:'project',app_type_id:'app',user_id:'actor'});
 assert.equal(result.automation_start_url,environmentFixture.base_url);
 assert.equal(result.test_environment_id,'environment');assert.deepEqual(result.execution_context,{test_environment_id:'environment'});
 assert.match(JSON.stringify(requests),/qa\.fixture\.test/);assert.doesNotMatch(JSON.stringify({requests,result}),/PRIVATE_ENV_FIXTURE/);
 const moved=loadBuilder({environmentFixture:{...environmentFixture,project_id:'other'},response:{}});
 await assert.rejects(moved.previewAutomationDraft({draft:{steps:[{step_type:'web',action:'Open login',expected_result:'Ready'}]},test_environment_id:'environment',project_id:'project',app_type_id:'app',user_id:'actor'}),error=>error.statusCode===403);
});

test('Sprint browser handoff exposes the exact case and protected environment references to the model',async()=>{
 const username='protected-environment-login',password='protected-environment-password';
 const environmentFixture={id:'environment',project_id:'project',app_type_id:'app',base_url:'https://qa.fixture.test/login',
  updated_at:'2026-04-01T00:00:00Z',variables:[{key:'username',value:username},{key:'password',value:password,is_secret:true}]};
 const requests=[], calls=[];
 const builder=loadBuilder({requests,environmentFixture,upstreamFixture:{
  connectUpstreamPlaywright:async options=>{calls.push(options);return {tools:nativeReadOnlyTools,
   call:async()=>({content:[{type:'text',text:'### Snapshot\n- heading "Login" [ref=e1]\n- textbox "Username" [ref=e2]'}]}), close:async()=>{}};}
 },response:(_,request)=>readOnlyUpstreamResponse(request,{source:'await page.getByLabel("Username").fill(params["r.username"]); await expect(page.getByRole("heading", {name:"Login", exact:true})).toBeVisible();'})});
 const input={draft:{title:'Prepare sign-in',description:'Use the linked sign-in account.',test_data_options:{test_environment_id:'environment',
  private_parameter_names:['r.username','r.password'],environment_parameter_names:['r.username']},
  steps:[{step_type:'web',action:'Fill Username using @r.username',expected_result:'Login heading is visible'}]},
  sprint_case_input:{case_client_id:'exact-case',data_source:'synthetic',parameter_sources:[
   {reference:'@r.username',source:'linked_environment'},{reference:'@r.password',source:'linked_environment'}
  ]},inspect_browser:true,test_environment_id:'environment',expected_test_environment_revision:environmentFixture.updated_at,project_id:'project',app_type_id:'app',user_id:'actor'};
 const result=await builder.previewAutomationDraft(input);
 const actor=JSON.parse(requests[0].messages.at(-1).content);
 assert.deepEqual(actor.context.environment,{id:'environment',base_url:environmentFixture.base_url});
 assert.equal(actor.context.sprint_case.case_client_id,'exact-case');
 assert.deepEqual(actor.context.sprint_case.parameter_bindings,[{reference:'@r.username',source:'linked_environment',available:true,protected:true}]);
 assert.equal(calls[0].startUrl,environmentFixture.base_url);
 assert.doesNotMatch(JSON.stringify({requests,result}),/protected-environment-(?:login|password)/);
 await assert.rejects(builder.previewAutomationDraft({...input,expected_test_environment_revision:'2026-03-31T00:00:00Z'}),{code:'AUTOMATION_ENVIRONMENT_CHANGED'});
 assert.equal(calls.length,1,'A changed environment is rejected before opening another browser.');
});

test('workflow dataset selections reach the scoped resolver without copying protected values into the prompt or source',async()=>{
 const dataSetFixture={id:'selected-data',mode:'key_value',rows:[{key:'email',value:'protected-fixture@example.test',is_secret:true}]},requests=[],resolverInputs=[];
 const builder=loadBuilder({requests,resolverInputs,dataSetFixture,response:{summary:'Fill the selected data value',steps:[{step_id:'draft-step-1',step_type:'web',automation_code:'await page.getByLabel("Email").fill("@r.email"); await expect(page.getByLabel("Email")).toHaveValue("@r.email");'}]}});
 const result=await builder.previewAutomationDraft({draft:{title:'Fill email',automation_start_url:'https://qa.fixture.test/form',test_data_set_ids:['selected-data'],test_data_options:{private_parameter_names:['r.email']},steps:[{step_type:'web',action:'Fill Email using @r.email',expected_result:'Email equals @r.email'}]},test_data_set_id:'selected-data',project_id:'project',app_type_id:'app',user_id:'actor'});
 assert.equal(resolverInputs[0].test_data_set_id,'selected-data');assert.equal(resolverInputs[0].testCase.app_type_id,'app');assert.equal(resolverInputs[0].testCase.project_id,'project');
 assert.equal(result.execution_context.test_data_set_id,'selected-data');assert.ok(result.parameter_bindings.required_external_parameters.includes('r.email'));
 assert.doesNotMatch(JSON.stringify({requests,result}),/protected-fixture@example\.test/);
});

test('incompatible browser work in an API-only case fails before provider, browser or draft writes',async()=>{
 const requests=[],writes=[],browserCalls=[];
 const builder=loadBuilder({requests,dbWrites:writes,browserFixture:{connectAutomationBrowser:async()=>{browserCalls.push(true);}}});
 await assert.rejects(builder.previewAutomationDraft({draft:{title:'Wrong runtime',automation_case_type:'api',steps:[{step_type:'web',action:'Click Save',expected_result:'Saved'}]},project_id:'project',app_type_id:'app',user_id:'actor',inspect_browser:true}),{code:'AUTOMATION_CASE_TYPE_MISMATCH'});
 assert.deepEqual(requests,[]);assert.deepEqual(writes,[]);assert.deepEqual(browserCalls,[]);
});

test('the native saved-case builder cannot accept action-only Web code for a stated expected outcome',()=>{
 const {testNormalize}=loadBuilder();
 const steps=[{id:'save',step_order:1,step_type:'web',action:'Click Save',expected_result:'A Saved confirmation is visible'}];
 assert.throws(()=>testNormalize({steps:[{step_id:'save',step_type:'web',automation_code:'await page.getByRole("button",{name:"Save"}).click();'}]},steps,[],null),{code:'AUTOMATION_EXPECTED_RESULT_ASSERTION_REQUIRED'});
 assert.equal(testNormalize({steps:[{step_id:'save',step_type:'web',automation_code:'await page.getByRole("button",{name:"Save"}).click(); await expect(page.getByText("Saved")).toBeVisible();'}]},steps,[],null).updates.length,1);
});

test('API generation repairs a build-time assertion literal before accepting mutable current test data',async()=>{
 const requests=[];
 const builder=loadBuilder({requests,response:attempt=>({summary:'Create the supplied item',steps:[{step_id:'draft-step-1',step_type:'api',api_request:{method:'POST',url:'@t.base_url/items',body_mode:'json',body:'{"name":"@t.item_name"}',validations:[{kind:'status',expected:'201'},{kind:'json_path',target:'$.name',expected:attempt===1?'Build Fixture current value':'@t.item_name'}]}}]})});
 const result=await builder.previewAutomationDraft({draft:{title:'Create item',automation_case_type:'api',parameter_values:{base_url:'https://api.fixture',item_name:'Build Fixture current value'},steps:[{step_type:'api',action:'POST @t.base_url/items with name @t.item_name',expected_result:'HTTP 201; JSON name equals @t.item_name',api_request:{method:'POST',url:'@t.base_url/items',body_mode:'json',body:'{"name":"@t.item_name"}'}}]},project_id:'project',app_type_id:'app',user_id:'actor'});
 assert.equal(requests.length,2,'A literal matching the current value cannot become a saved mutable assertion.');
 assert.match(JSON.stringify(requests[1]),/@t.item_name in expected-result assertions/);
 const first=requests[0].messages[0].content;
 assert.match(first,/"parameter_bindings"/);assert.match(first,/"expected_result":\s*\[\s*"@t.item_name"/);
 assert.equal(result.steps[0].api_request.validations[1].expected,'@t.item_name');
 assert.equal(result.steps[0].api_request.body,'{"name":"@t.item_name"}');
});

test('the native builder accepts mixed inferred API and Web mappings without changing the authored actions',()=>{
 const {testNormalize}=loadBuilder();
 const steps=[{id:'create',step_order:1,step_type:'web',action:'Send a POST request to https://api.fixture/orders',expected_result:'201 order is created'},{id:'page',step_order:2,step_type:'web',action:'Click the order',expected_result:'Order details shown'}];
 const built=testNormalize({steps:[{step_id:'create',step_type:'api',api_request:{method:'POST',url:'https://api.fixture/orders',validations:[{kind:'status',expected:'201'}]}},{step_id:'page',step_type:'web',automation_code:'await page.locator("#order").click(); await expect(page.locator("#details")).toBeVisible();'}]},steps,[],null);
 assert.deepEqual(built.updates.map(row=>row.step_type),['api','web']);assert.equal(built.updates[0].automation_code,null);assert.equal(built.updates[1].api_request,null);assert.equal(steps[0].step_type,'web');assert.equal(built.updates[0].step.action,steps[0].action);
 assert.throws(()=>testNormalize({steps:[{step_id:'create',step_type:'api',api_request:{method:'DELETE',url:'https://api.fixture/orders',validations:[{kind:'status',expected:'201'}]}}]},[steps[0]],[],null),/Preserve the authored HTTP method POST/);
 assert.throws(()=>testNormalize({steps:[{step_id:'create',step_type:'api',api_request:{method:'POST',url:'https://invented.fixture/orders',validations:[{kind:'status',expected:'201'}]}}]},[steps[0]],[],null,{apiOrigins:new Set(['https://api.fixture'])}),{code:'AUTOMATION_UNGROUNDED_API_TARGET'});
});

test('workflow previews return validated native API drafts without writes or target requests',async()=>{
 const writes=[],requests=[];
 const builder=loadBuilder({dbWrites:writes,requests,response:attempt=>({summary:'Create an order',steps:[{step_id:'draft-step-1',step_type:'api',api_request:{method:'POST',url:'https://api.fixture/orders',auth:{type:'bearer',credential_reference:attempt===1?'@r.api_token':'@t.api_token'},validations:[{kind:'status',expected:'201'}],captures:[{path:'$.id',parameter:'@r.order_id'}]}}]})});
 const result=await builder.previewAutomationDraft({draft:{title:'Create order',parameter_values:{'t.api_token':'never-send-draft-token'},steps:[{action:'POST https://api.fixture/orders',expected_result:'201 Created; capture $.id as @r.order_id'}]},additional_context:'Use @t.api_token; private literal never-send-draft-token',project_id:'project',app_type_id:'app',user_id:'actor'});
 assert.equal(result.steps[0].step_type,'api');assert.equal(result.validation.status,'passed');assert.equal(result.verification_status,'unverified');assert.equal(result.draft.automation_status,'incomplete');assert.deepEqual(result.side_effects,{cases_saved:0,target_requests:0,browser_actions:0});assert.deepEqual(writes,[]);assert.equal(requests.length,2);assert.match(JSON.stringify(requests[0]),/native api_request/);assert.doesNotMatch(JSON.stringify(requests),/never-send-draft-token/);assert.match(JSON.stringify(requests[1]),/unavailable test parameters: @r.api_token/);assert.equal(result.steps[0].api_request.auth.credential_reference,'@t.api_token');
 await assert.rejects(loadBuilder({denied:true}).previewAutomationDraft({draft:{steps:[{action:'POST /orders'}]},project_id:'project',app_type_id:'app',user_id:'actor'}),{statusCode:403});
});

test('preview retries a transient authority read without replaying an automation request', async () => {
 const requests=[];
 let checks=0;
 const builder=loadBuilder({requests,denied:()=>{
  if(++checks===2)throw Object.assign(new Error('Connection terminated due to connection timeout'),{code:'08006'});
  return false;
 },response:{summary:'Read the order',steps:[{step_id:'draft-step-1',step_type:'api',api_request:{method:'GET',url:'https://api.fixture/orders/1',validations:[{kind:'status',expected:'200'}]}}]}});
 const draft={title:'Read an order',steps:[{action:'GET https://api.fixture/orders/1',expected_result:'HTTP 200'}]};
 const result=await builder.previewAutomationDraft({draft,project_id:'project',app_type_id:'app',user_id:'actor'});
 assert.equal(result.validation.status,'passed');
 assert.ok(checks>=3);
 assert.equal(requests.length,1);
 assert.equal(result.side_effects.target_requests,0);
});

test('native API completion corrects conditional auth and validation fields while preserving the complete evidenced response contract',async()=>{
 const requests=[];
 const builder=loadBuilder({requests,response:attempt=>({summary:'Read API readiness',steps:[{step_id:'draft-step-1',step_type:'api',api_request:{method:'GET',url:'https://api.fixture/health/ready',auth:attempt===1?{type:'none',location:null}:{type:'none'},validations:[{kind:'status',expected:'200',...(attempt<3?{operator:'eq'}:{})},{kind:'json_path',target:'$.ok',expected:'true',operator:'eq'},{kind:'json_path',target:'$.probe',expected:'"readiness"',operator:'eq'}]}}]})});
 const result=await builder.previewAutomationDraft({draft:{title:'API readiness',steps:[{action:'GET https://api.fixture/health/ready with no authentication or body',expected_result:'HTTP 200 and JSON ok=true, probe="readiness"'}]},project_id:'project',app_type_id:'app',user_id:'actor'});
 assert.equal(requests.length,3);assert.match(JSON.stringify(requests[1]),/API key location must be header or query/);
 assert.match(JSON.stringify(requests[2]),/Use operators on JSON-path assertions/);
 assert.deepEqual(result.steps[0].api_request.auth,{type:'none'});assert.equal(result.steps[0].api_request.validations.length,3);
 const instructions=JSON.stringify(requests[0]);assert.match(instructions,/for auth.type none emit only/);assert.match(instructions,/Omit operator on status/);
});

test('API Gherkin fixtures require their real setup contract instead of a browser URL or fabricated request',async()=>{
 const requests=[];
 const builder=loadBuilder({requests});
 const result=await builder.previewAutomationDraft({draft:{title:'Read invoice',gherkin_document:'Feature: Invoice\nScenario: Read\nGiven an existing invoice\nWhen I GET /invoices/one\nThen status equals 200',steps:[{action:'an existing invoice',step_type:'manual',gherkin_keyword:'Given',gherkin_role:'scenario'},{action:'I GET /invoices/one',step_type:'manual',expected_result:'status equals 200',gherkin_keyword:'When',gherkin_role:'scenario'}]},project_id:'project',app_type_id:'app',user_id:'actor'});
 assert.equal(result.completion_status,'blocked');assert.match(result.blocked_steps[0].required_context.join(' '),/setup request|seeded fixture/);assert.equal(result.executable,undefined);
 assert.equal(requests.length,0);
});

test('API authoring continues a grounded prefix but does not let HTTP 200 prove an unspecified business outcome', async () => {
 const requests=[],events=[];
 const builder=loadBuilder({requests,response:{summary:'Read an order',steps:[
  {step_id:'health',step_type:'api',api_request:{method:'GET',url:'https://api.fixture/health',validations:[{kind:'status',expected:'200'}]}},
  {step_id:'order',step_type:'api',api_request:{method:'GET',url:'https://api.fixture/orders/one',validations:[{kind:'status',expected:'200'}]}}
 ]}});
 const result=await builder.previewAutomationDraft({draft:{title:'Order details',automation_case_type:'api',steps:[
  {id:'health',step_type:'api',action:'GET https://api.fixture/health',expected_result:'HTTP 200'},
  {id:'order',step_type:'api',action:'GET https://api.fixture/orders/one',expected_result:'HTTP 200 and the order appears in the buyer’s order history'}
 ]},project_id:'project',app_type_id:'app',user_id:'actor',presentation:'artifact',onProgress:async event=>events.push(event)});
 assert.equal(result.completion_status,'partial');
 assert.deepEqual(result.completed_step_ids,['health']);
 assert.equal(result.steps[1].api_request,null);
 assert.equal(result.executable,undefined);
 assert.match(result.blocked_steps[0].required_context[0],/proves the expected behavior/);
 assert.equal(events.filter(event=>event.phase==='automation.agent.section.ready').length,1);
 assert.equal(requests.length,1);
});

test('an offline mixed plan retains its host-validated Web prefix when an API outcome needs documentation', async () => {
 const requests=[];
 const automation_code='await page.goto("https://ui.fixture/checkout"); await expect(page.getByRole("heading", {name:"Checkout"})).toBeVisible();';
 const builder=loadBuilder({requests,response:{summary:'Open checkout and confirm inventory',steps:[
  {step_id:'checkout',step_type:'web',automation_code},
  {step_id:'inventory',step_type:'api',api_request:{method:'GET',url:'https://api.fixture/inventory',validations:[{kind:'status',expected:'200'}]}}
 ]}});
 const result=await builder.previewAutomationDraft({draft:{title:'Mixed checkout',automation_case_type:'unified',automation_start_url:'https://ui.fixture/checkout',steps:[
  {id:'checkout',step_type:'web',action:'Open https://ui.fixture/checkout',expected_result:'Checkout is visible'},
  {id:'inventory',step_type:'api',action:'GET https://api.fixture/inventory',expected_result:'The chosen items are reserved for checkout'}
 ]},project_id:'project',app_type_id:'app',user_id:'actor'});
 assert.equal(result.completion_status,'partial');assert.deepEqual(result.completed_step_ids,['checkout']);
 assert.match(result.steps[0].automation_code,/toBeVisible/);assert.equal(result.steps[1].api_request,null);
 assert.deepEqual(result.pending_step_ids,['inventory']);assert.equal(result.executable,undefined);
 assert.equal(requests.length,1);
});

test('API response blockers preserve explicit alternatives, negatives, absent capture paths and ambiguous operations', async () => {
 for (const [action, expected_result, additional_context, message] of [
  ['GET https://api.fixture/health','HTTP 200 or HTTP 204',undefined,/exact expected HTTP status/],
  ['GET https://api.fixture/health','The API does not return 200',undefined,/exact expected HTTP status/],
  ['GET https://api.fixture/health','status is 2xx',undefined,/exact expected HTTP status/],
  ['GET https://api.fixture/health','HTTP 200 and response matches the documented response contract',undefined,/proves the expected behavior/],
  ['GET https://api.fixture/health','HTTP 200; Capture @r.health_id',undefined,/JSONPath or header/],
  ['Get the current health','HTTP 200','GET https://api.fixture/one => HTTP 200\nGET https://api.fixture/two => HTTP 200',/exact HTTP method and endpoint/],
 ]) {
  const requests=[],builder=loadBuilder({requests});
  const result=await builder.previewAutomationDraft({draft:{title:'Health',automation_case_type:'api',steps:[{id:'check',step_type:'api',action,expected_result}]},
   project_id:'project',app_type_id:'app',user_id:'actor',additional_context});
  assert.equal(result.completion_status,'blocked');assert.deepEqual(result.completed_step_ids,[]);
  assert.match(result.blocked_steps[0].required_context[0],message);
  assert.equal(requests.length,0);
 }
});

test('API authoring retries unrelated response assertions and captures while keeping quoted conjunctions intact', async () => {
 const requests=[];
 const response={method:'GET',url:'https://api.fixture/health',validations:[
  {kind:'status',expected:'200'}, {kind:'json_path',target:'$.note',expected:'ready and waiting'}
 ]};
 const builder=loadBuilder({requests,response:attempt=>({summary:'Read health',steps:[{step_id:'health',step_type:'api',api_request:
   attempt===1 ? {...response,validations:[...response.validations,{kind:'json_path',target:'$.retries',expected:'1'}]}
   : attempt===2 ? {...response,captures:[{path:'$.unknown',parameter:'@r.guessed'}]} : response
 }]})});
 const result=await builder.previewAutomationDraft({draft:{title:'Read health',automation_case_type:'api',steps:[{
  id:'health',step_type:'api',action:'GET https://api.fixture/health',expected_result:'HTTP 200 and JSON $.note equals "ready and waiting"'
 }]},project_id:'project',app_type_id:'app',user_id:'actor'});
 assert.equal(requests.length,3);
 assert.match(JSON.stringify(requests[1]),/Remove unrelated or invented checks/);
 assert.match(JSON.stringify(requests[2]),/Remove inferred outputs/);
 assert.deepEqual(result.steps[0].api_request,utils.normalizeApiRequest(response));
});

test('a single documented operation supplies the complete expected contract for vague manual wording', async () => {
 const requests=[];
 const target='https://api.fixture/health';
 const status={kind:'status',expected:'200'}, note={kind:'json_path',target:'$.note',expected:'ready; waiting'};
 const builder=loadBuilder({requests,response:attempt=>({summary:'Check health',steps:[{step_id:'check',step_type:'api',api_request:{
  method:'GET',url:target,validations:attempt===1?[status]:[status,note]
 }}]})});
 const result=await builder.previewAutomationDraft({draft:{title:'Check health',automation_case_type:'api',steps:[{
  id:'check',step_type:'api',action:'Read the service health',expected_result:'Response matches the documented response contract'
 }]},additional_context:`GET ${target} => HTTP 200; JSON $.note equals "ready; waiting"`,project_id:'project',app_type_id:'app',user_id:'actor'});
 assert.equal(requests.length,2);assert.match(JSON.stringify(requests[1]),/Keep all reviewed response assertions/);
 assert.equal(result.validation.status,'passed');assert.equal(result.verification_status,'unverified');
 assert.deepEqual(result.steps[0].api_request.validations.map(check=>check.expected),['200','ready; waiting']);
});

test('reviewed API intake schema, quoted JSONPath and header checks retain their native contracts', async () => {
 const checks=[{kind:'status',expected:'200'},{kind:'json_schema',expected:'{"type":"object","required":["full name"]}'},
  {kind:'json_path',target:'$["full name"]',expected:'"Fixture Name"'},{kind:'header',target:'x-contract',expected:'v1'}];
 const api_request={method:'GET',url:'https://api.fixture/profile',validations:checks};
 const requests=[],builder=loadBuilder({requests,response:{summary:'Check the reviewed profile contract',steps:[{step_id:'profile',step_type:'api',api_request}]}});
 const result=await builder.previewAutomationDraft({draft:{title:'Read profile',automation_case_type:'api',steps:[{
  id:'profile',step_type:'api',action:'Read a profile',expected_result:'The response status is 200. Verify the documented response JSON Schema. Verify JSONPath $["full name"] using the imported comparison. Verify response header x-contract using the imported comparison.',api_request
 }]},project_id:'project',app_type_id:'app',user_id:'actor'});
 assert.equal(result.validation.status,'passed');assert.equal(requests.length,1);
 assert.deepEqual(result.steps[0].api_request,utils.normalizeApiRequest(api_request));
});

test('offline workflow authors the whole case once, maps Web source separately and emits the shared executable artifact',async()=>{
 const requests=[],writes=[];
 const source='const invoiceTitle = await page.title();\nawait expect(page.getByRole("heading", {name:"Invoice one"})).toBeVisible();';
 const builder=loadBuilder({requests,dbWrites:writes,
  browserFixture:{connectAutomationBrowser:async()=>assert.fail('Offline previews cannot connect the custom browser controller.')},
  upstreamFixture:{connectUpstreamPlaywright:async()=>assert.fail('Offline previews cannot connect Playwright MCP.')},
  response:{summary:'Read then inspect the invoice',steps:[
  {step_id:'draft-step-1',step_type:'api',api_request:{method:'GET',url:'https://api.fixture/invoices/one',validations:[{kind:'status',expected:'200'}]}},
  {step_id:'draft-step-2',step_type:'web',automation_code:source}
 ]}});
 const result=await builder.previewAutomationDraft({draft:{title:'Invoice journey',automation_start_url:'https://api.fixture/invoices/one',parameter_values:{'t.api_token':'private-not-exported'},steps:[
  {action:'GET https://api.fixture/invoices/one',expected_result:'Status equals 200'},
  {action:'Inspect the invoice heading',expected_result:'Invoice one is visible'}
 ]},project_id:'project',app_type_id:'app',user_id:'actor',inspect_browser:false});
 assert.equal(requests.length,2,'Whole-case source authoring is followed by one display-only Web mapping.');
 assert.deepEqual(requests.map(request=>request.model),['fixture','fixture'],'Both stages use the configured model.');
 assert.match(requests[0].messages[0].content,/draft-step-1[\s\S]*draft-step-2/);
 const mappingInput=JSON.parse(requests[1].messages.at(-1).content.slice(requests[1].messages.at(-1).content.indexOf('{"task":')));
 assert.deepEqual(mappingInput.steps.map(step=>step.step_id),['draft-step-2'],'API requests do not enter Playwright display mapping.');
 assert.equal(mappingInput.steps[0].automation_code,result.steps[1].automation_code);
 assert.equal(result.steps[1].automation_code,source);
 assert.equal(result.steps[1].automation_instructions.source_sha256,require('node:crypto').createHash('sha256').update(result.steps[1].automation_code).digest('hex'));
 assert.equal(result.steps[0].automation_instructions,undefined);
 assert.ok(require("../../backend/lib/build/automationInstructionMapping").validSavedInstructionMapping(result.steps[1].automation_instructions,{source:result.steps[1].automation_code,stepId:'draft-step-2'}));
 assert.equal(Object.hasOwn(requests[1],'tools'),false);assert.deepEqual(requests[1].response_format,{type:'json_object'});
 assert.deepEqual(result.browser_evidence,{transport:'not_requested',interaction_mode:'not_configured',observation_count:0});
 assert.deepEqual(result.side_effects,{cases_saved:0,target_requests:0,browser_actions:0});assert.deepEqual(writes,[]);
 assert.equal(result.instructions.length,2);assert.equal(result.instructions[1].expected_result,'Invoice one is visible');
 assert.equal(result.executable.filename,'automation.spec.ts');assert.equal(result.executable.framework,'playwright');
 assert.match(result.executable.code,/from '@playwright\/test'/);assert.match(result.executable.code,/api\.request/);assert.match(result.executable.code,/Invoice one/);
 assert.match(result.executable.code,/QAIRA_DATA_JSON/);assert.doesNotMatch(result.executable.code,/private-not-exported/);
 assert.equal(result.draft.status,'draft');assert.equal(result.verification_status,'unverified');
});

test('protected runtime inputs stay bound in model requests and executable source without entering the returned draft',async()=>{
 const requests=[],password='protected-workflow-login-42!';
 const builder=loadBuilder({requests,response:{summary:'Authenticate the supplied account',steps:[{step_id:'draft-step-1',step_type:'web',automation_code:'await page.getByLabel("Password").fill(params["t.password"]); await expect(page.getByRole("button", {name:"Sign in"})).toBeVisible();'}]}});
 const result=await builder.previewAutomationDraft({draft:{title:'Sign in',automation_start_url:'https://ui.fixture/login',parameter_values:{username:'tester@example.test'},steps:[{action:'Enter @t.password',expected_result:'Sign in action remains visible'}]},runtime_parameter_values:{'t.password':password},project_id:'project',app_type_id:'app',user_id:'actor'});
 assert.doesNotMatch(JSON.stringify([requests,result]),/protected-workflow-login-42!/);
 assert.match(JSON.stringify(requests),/@t.password/);
 assert.match(result.executable.code,/params\["t.password"\]/);
 assert.equal(result.parameter_values['t.username'],'tester@example.test');
 assert.equal(result.draft.parameter_values['t.password'],undefined);
 assert.ok(result.parameter_bindings.required_external_parameters.includes('t.password'));
});

test('offline web drafting recovers a truncated whole-case response with validated individual sections', async () => {
  const requests=[], progress=[];
  const builder=loadBuilder({ requests, response: (attempt, request) => {
    if (attempt===1) throw Object.assign(new Error('Fixture completion limit'), { code:'AI_OUTPUT_TRUNCATED' });
    const text=request.messages.at(-1).content;
    const feedback=JSON.parse(text.slice(text.lastIndexOf('\n\n')+2));
    assert.equal(feedback.required_sections.length, 1);
    const section=feedback.required_sections[0];
    const name=section.step_id==='draft-step-1' ? 'Customers' : 'Customer profile';
    return { summary:'Verify both customer screens', steps:[{ step_id: section.step_id, step_type:'web',
      automation_code:`await expect(page.getByRole("heading", { name: ${JSON.stringify(name)}, exact: true })).toBeVisible();` }] };
  }, upstreamFixture: {connectUpstreamPlaywright: async () => assert.fail('Offline recovery must never open a browser')} });
  const result=await builder.previewAutomationDraft({ project_id:'project', app_type_id:'app', user_id:'actor',
    draft:{ title:'Customer screens', automation_start_url:'https://ui.fixture/customers', steps:[
      { action:'Read the Customers heading', expected_result:'Customers is visible', step_type:'web' },
      { action:'Read the Customer profile heading', expected_result:'Customer profile is visible', step_type:'web' }
    ]}, onProgress: async event => progress.push(event) });
  assert.deepEqual(result.steps.map(section=>section.id), ['draft-step-1','draft-step-2']);
  assert.equal(result.verification_status,'unverified');
  assert.equal(requests.length, 3);
  assert.ok(progress.some(event=>event.phase==='automation.agent.generation.partitioned'));
});

test('private input literals in generated executable source fail explicitly rather than publishing a masked script',async()=>{
 const requests=[];
 const builder=loadBuilder({requests,response:{summary:'Fill password',steps:[{step_id:'draft-step-1',step_type:'web',automation_code:'await page.getByLabel("Password").fill("protected-workflow-login-42!"); await expect(page.getByRole("button", {name:"Sign in"})).toBeVisible();'}]}});
 await assert.rejects(builder.previewAutomationDraft({draft:{title:'Sign in',automation_start_url:'https://ui.fixture/login',steps:[{action:'Enter @t.password',expected_result:'Sign in action remains visible'}]},runtime_parameter_values:{'t.password':'protected-workflow-login-42!'},project_id:'project',app_type_id:'app',user_id:'actor'}),{code:'AUTOMATION_PRIVATE_VALUE_IN_SOURCE'});
 assert.equal(requests.length,1,'Private source fails before a display-mapping request can receive it.');
});

test('workflow browser inspection uses upstream MCP, closes the session and publishes no section drafts',async()=>{
 const calls=[],requests=[];
 const environmentFixture={id:'invoice-qa',name:'Invoice QA',project_id:'project',app_type_id:'app',base_url:'https://ui.fixture/invoice',variables:[
  {key:'authorization',value:'PRIVATE_TEST_AUTHORIZATION'}]};
 const dataSetFixture={id:'invoice-data',name:'Invoice samples',mode:'key_value',rows:[{key:'invoice_number',value:'INV-045'}]};
 const builder=loadBuilder({requests,environmentFixture,dataSetFixture,upstreamFixture:{
  connectUpstreamPlaywright:async options=>{calls.push(['connect',options]);return {tools:nativeReadOnlyTools,call:async(name,args)=>{calls.push([name,args]);return invoiceBrowserEvidence();},close:async()=>{calls.push(['closed']);}};}
 },browserFixture:{connectAutomationBrowser:async()=>assert.fail('Upstream builds cannot connect the custom browser controller.')},response:(_,request)=>readOnlyUpstreamResponse(request,{source:'await expect(page.getByRole("heading", {name:"Invoice"})).toBeVisible();'})});
 const evidence={workflow_sources:{objects:{candidates:[{locator:'[data-testid="invoice-heading"]'}],provenance:'static_repository_evidence_for_review'}}};
 const result=await builder.previewAutomationDraft({draft:{title:'Invoice',description:'Review the supplied invoice',preconditions:['The review account has an existing invoice'],automation_start_url:'https://ui.fixture/invoice',steps:[{action:'Read the Invoice heading for @r.invoice_number',expected_result:'Invoice is visible'}]},supporting_evidence:evidence,test_environment_id:'invoice-qa',test_data_set_id:'invoice-data',project_id:'project',app_type_id:'app',user_id:'actor',inspect_browser:true});
 assert.equal(calls[0][0],'connect');assert.equal(calls[1][0],'browser_navigate');
 assert.equal(calls.at(-1)[0],'closed');assert.equal(requests.length,2);
 assert.deepEqual(requests[0].tools,[{type:'function',function:{name:nativeReadOnlyTools[0].name,description:nativeReadOnlyTools[0].description,parameters:nativeReadOnlyTools[0].inputSchema}}]);
 assert.equal(requests[0].tool_choice,'auto');assert.equal(Object.hasOwn(requests[0],'response_format'),false);
 assert.deepEqual(requests[1].response_format,{type:'json_object'});assert.equal(Object.hasOwn(requests[1],'tools'),false,'Source generation remains a separate configured JSON completion.');
 const actor=JSON.parse(requests[0].messages.at(-1).content),source=JSON.parse(requests[1].messages.at(-1).content);
 assert.deepEqual(actor.context.case,{title:'Invoice',description:'Review the supplied invoice',preconditions:['The review account has an existing invoice']});
 assert.deepEqual(actor.context.environment,{id:'invoice-qa',name:'Invoice QA',base_url:'https://ui.fixture/invoice'});
 assert.deepEqual(actor.context.data_set,{id:'invoice-data',name:'Invoice samples',mode:'table',row_count:1});
 assert.equal(actor.parameters['r.invoice_number'],'INV-045');
 assert.deepEqual(JSON.parse(actor.context.supporting_evidence),evidence);
 assert.deepEqual(source.task_context,actor.context,'Inspected workflow source retains the same case preconditions as its native actor.');
 assert.equal(Object.hasOwn(actor.context.case,'steps'),false);
 assert.equal(result.browser_evidence.transport,'upstream_playwright_mcp');assert.equal(result.browser_evidence.observation_count,1);
 assert.equal(result.browser_evidence.interaction_mode,'read_only');assert.equal(result.build_engine,'upstream-playwright-v1');
 assert.equal(result.side_effects.cases_saved,0);assert.equal(result.side_effects.browser_actions,0);
 assert.equal(result.verification_status,'unverified','Inspection never claims case execution');
 assert.doesNotMatch(JSON.stringify({requests,result}),/PRIVATE_TEST_AUTHORIZATION/);
});

test('an explicit workflow browser build performs native steps and returns one complete mapped artifact without browser presentation',async()=>{
 const calls=[],requests=[],writes=[],progress=[],actors=new Map(),startUrl='https://ui.fixture/employees';let typedValue;
 const originalTools=require('../../../platform/backend/test/fixtures/upstreamPlaywrightMcpTools.v0.0.84.json');
 const native=code=>({content:[{type:'text',text:'### Ran Playwright code\n```js\n'+code+'\n```\n### Snapshot\n- textbox "First Name" [ref=e1]\n- button "Save" [ref=e2]\n- status "Saved"'}]});
 const goto='await page.goto("'+startUrl+'");',fill='await page.getByLabel("First Name").fill(params["r.employee_name"]);',click='await page.getByRole("button",{name:"Save"}).click();';
 const builder=loadBuilder({requests,dbWrites:writes,
  browserFixture:{connectAutomationBrowser:async()=>assert.fail('Workflow builds must use native Playwright MCP.')},
  upstreamFixture:{connectUpstreamPlaywright:async()=>({tools:originalTools,
   capturePreview:async()=>assert.fail('Headless workflow output must not capture a browser presentation.'),
   call:async(name,args)=>{calls.push({name,args});if(name==='browser_navigate')return native(goto);if(name==='browser_type'){typedValue=args.text;return native('await page.getByLabel("First Name").fill('+JSON.stringify(args.text)+');');}if(name==='browser_click')return native(click);assert.fail('Unexpected native tool '+name);},
   close:async()=>calls.push({name:'close'})})},
  response:(_,request)=>{
   const packet=JSON.parse(request.messages.at(-1).content);
   if(request.tools){const id=packet.current_section.id,count=(actors.get(id)||0)+1;actors.set(id,count);return count===1?{tool:id==='draft-step-1'?{name:'browser_type',arguments:{target:'e1',text:'@r.employee_name'}}:{name:'browser_click',arguments:{target:'e2'}}}:{done:true};}
   assert.match(packet.task,/Save this section/);
   return {automation_code:packet.step.id==='draft-step-1'?[goto,fill,'await expect(page.getByLabel("First Name")).toHaveValue(params["r.employee_name"]);'].join('\n'):[click,'await expect(page.getByRole("status")).toHaveText("Saved");'].join('\n')};
  },providerMessage:(request,output)=>request.tools&&output.tool?{tool_calls:[{id:'native-tool-call',type:'function',function:{name:output.tool.name,arguments:JSON.stringify(output.tool.arguments)}}]}:undefined});
 const result=await builder.previewAutomationDraft({draft:{title:'Create employee',automation_start_url:startUrl,parameter_values:{'r.employee_name':'QAIra{{randomString:8}}'},steps:[
  {action:'Enter @r.employee_name in First Name',expected_result:'First Name contains @r.employee_name'},
  {action:'Click Save',expected_result:'Saved confirmation is visible'}]},project_id:'project',app_type_id:'app',user_id:'actor',inspect_browser:true,allow_browser_actions:true,
  presentation:'artifact',onProgress:async event=>progress.push(event.phase)});
 assert.deepEqual(calls.map(call=>call.name),['browser_navigate','browser_type','browser_click','close']);
 assert.match(typedValue,/^QAIra[A-Za-z0-9]{8}$/);assert.equal(result.parameter_values['r.employee_name'],typedValue);
 assert.equal(result.side_effects.browser_actions,2);assert.equal(result.side_effects.cases_saved,0);assert.deepEqual(writes,[]);
 assert.equal(result.steps.length,2);assert.ok(result.steps.every(step=>step.automation_instructions));assert.equal(result.executable.filename,'automation.spec.ts');
 assert.match(result.executable.code,/First Name/);assert.match(result.executable.code,/Saved/);
 assert.equal(result.browser_evidence,undefined);
 assert.deepEqual(progress,['automation.agent.section.started','automation.agent.section.completed','automation.agent.section.started','automation.agent.section.completed']);
 assert.deepEqual(result.instructions[0].automation_instructions,result.steps[0].automation_instructions);
 const mappingCalls=requests.filter(request=>request.messages.at(-1).content.includes('Map the authoritative'));
 assert.equal(mappingCalls.length,0,'Complete native statements receive source-linked deterministic display mappings.');assert.equal(requests.filter(request=>request.tools).length,4);
 assert.equal(result.verification_status,'unverified','Developing the flow does not impersonate a saved-plan Run.');
});

for (const mustRequestLocator of [false, true]) test(`Web preview retains validated earlier work when a later scoped input is missing${mustRequestLocator ? ' and the pending locator is unknown' : ''}`, async () => {
 const startUrl='https://ui.fixture/invoice', calls=[], actorSections=[], progress=[];
 const tools=require('../../../platform/backend/test/fixtures/upstreamPlaywrightMcpTools.v0.0.84.json');
 const open='await page.getByRole("button",{name:"Open invoice",exact:true}).click();';
 const navigation='await page.goto("'+startUrl+'");';
 const native=code=>({content:[{type:'text',text:'### Ran Playwright code\n```js\n'+code+'\n```\n### Snapshot\n- button "Open invoice" [ref=e1]\n- heading "Invoice details"\n- textbox "Account ID" [ref=e2]'}]});
 const builder=loadBuilder({
  upstreamFixture:{connectUpstreamPlaywright:async()=>({
   tools,close:async()=>calls.push('close'),
   call:async name=>{
    calls.push(name);
    if(name==='browser_navigate')return native(navigation);
    assert.equal(name,'browser_click');
    return native(open);
   }
  })},
  response:(_,request)=>{
   const packet=JSON.parse(request.messages.at(-1).content);
   if(request.tools){
    actorSections.push(packet.current_section.id);
    return actorSections.length===1?{tool:{name:'browser_click',arguments:{target:'e1'}}}:{done:true};
   }
   if(packet.step.id==='open')return {automation_code:[navigation,open,'await expect(page.getByRole("heading",{name:"Invoice details",exact:true})).toBeVisible();'].join('\n')};
   assert.equal(packet.authoring_only,true);
   assert.deepEqual(packet.live_validation.required_parameters,['t.account']);
   if(mustRequestLocator)return {input_required:{reason:'Identify the authorized account field in the verification form.',required_context:['Verification form locator'],required_parameters:['t.account']}};
   return {automation_code:'await page.getByLabel("Account ID").fill(params["t.account"]);\nawait expect(page.getByLabel("Account ID")).toHaveValue(params["t.account"]);'};
  }
 });
 const result=await builder.previewAutomationDraft({
  draft:{title:'Review invoice',automation_start_url:startUrl,steps:[
   {id:'open',step_type:'web',action:'Click "Open invoice" button',expected_result:'Invoice details heading is visible'},
   {id:'data',step_type:'web',action:'Fill Account ID with @t.account',expected_result:'Account ID contains @t.account'}
  ]},
  project_id:'project',app_type_id:'app',user_id:'actor',inspect_browser:true,allow_browser_actions:true,
  presentation:'artifact',onProgress:async event=>progress.push(event)
 });
 assert.deepEqual(calls,['browser_navigate','browser_click','close']);
 assert.deepEqual(actorSections,['open','open']);
 assert.ok(progress.some(event=>event.phase==='automation.agent.validation.blocked'));
 assert.equal(result.verification_status,'unverified');
 assert.equal(Object.hasOwn(result.parameter_values,'t.account'),false);
 assert.match(result.steps[0].automation_code,/Open invoice/);
 assert.equal(result.steps[1].expected_result,'Account ID contains @t.account');
 if(mustRequestLocator){
  assert.deepEqual(result.completed_step_ids,['open']);
  assert.equal(result.validation.status,'partial');
  assert.equal(result.steps[1].automation_code,null);
  assert.equal(result.executable,undefined);
  assert.equal(result.blocked_steps[0].step_id,'data');
  assert.ok(progress.some(event=>event.phase==='automation.agent.generation.partial'));
 }else{
  assert.equal(result.live_validation.kind,'missing_input');
  assert.match(result.steps[1].automation_code,/params\["t\.account"\]/);
 }
});

test('an intent-only Web draft plans before browser interaction and freezes its public synthetic sample',async()=>{
 const startUrl='https://ui.fixture/projects/new';
 const nativeTools=require('../../../platform/backend/test/fixtures/upstreamPlaywrightMcpTools.v0.0.84.json');
 const snapshot='- textbox "Project name" [ref=e1]\n- button "Save" [ref=e2]\n- status "Saved"';
 const goto='await page.goto("'+startUrl+'");';
 const fill='await page.getByLabel("Project name").fill(params["r.synthetic_label"]);';
 const save='await page.getByRole("button",{name:"Save",exact:true}).click();';
 const native=code=>({content:[{type:'text',text:'### Ran Playwright code\n```js\n'+code+'\n```\n### Snapshot\n'+snapshot}]});
 const calls=[],writes=[],sections=new Map(),progress=[];
 let entered;
 const builder=loadBuilder({dbWrites:writes,upstreamFixture:{connectUpstreamPlaywright:async()=>({tools:nativeTools,
  close:async()=>calls.push('close'),call:async(name,args)=>{
   calls.push(name);
   if(name==='browser_navigate')return native(goto);
   if(name==='browser_snapshot')return native('');
   if(name==='browser_type'){entered=args.text;return native(`await page.getByLabel("Project name").fill(${JSON.stringify(args.text)});`);}
   assert.equal(name,'browser_click');return native(save);
  }})},response:(_,request)=>{
  const content=request.messages.at(-1).content;
  if(content.includes('"generation_stage":"manual_flow_planning"')){
   assert.match(content,/unsaved draft/);
   assert.deepEqual(calls,['browser_navigate','browser_snapshot']);
   return {flow_steps:[{step_type:'web',action:'Fill Project name with @r.synthetic_label',expected_result:'Project name retains @r.synthetic_label'},
    {step_type:'web',action:'Click "Save" button',expected_result:'Saved confirmation is visible'}]};
  }
  const packet=JSON.parse(content);
  if(request.tools){
   const id=packet.current_section.id,count=(sections.get(id)||0)+1;
   sections.set(id,count);
   if(count===2)return {done:true};
   return {tool:id==='draft-step-1'?{name:'browser_type',arguments:{target:'e1',text:'@r.synthetic_label'}}:{name:'browser_click',arguments:{target:'e2'}}};
  }
  return {automation_code:packet.step.id==='draft-step-1'?[goto,fill,'await expect(page.getByLabel("Project name",{exact:true})).toHaveValue(params["r.synthetic_label"]);'].join('\n')
   :[save,'await expect(page.getByRole("status")).toHaveText("Saved");'].join('\n')};
 },providerMessage:(request,output)=>request.tools&&output.tool?{tool_calls:[{id:'native-tool-call',type:'function',function:{name:output.tool.name,arguments:JSON.stringify(output.tool.arguments)}}]}:undefined});
 const result=await builder.previewAutomationDraft({draft:{title:'Create project',description:'Create a new project and click "Save" button',automation_case_type:'web',automation_start_url:startUrl},
  project_id:'project',app_type_id:'app',user_id:'actor',inspect_browser:true,allow_browser_actions:true,presentation:'artifact',onProgress:async event=>progress.push(event.phase)});
 assert.deepEqual(calls,['browser_navigate','browser_snapshot','browser_type','browser_click','close']);
 assert.equal(result.flow_source,'agent_brief');
 assert.equal(result.parameter_values['r.synthetic_label'],entered);
 assert.match(entered,/^QA Record [A-Za-z0-9]{10}$/);
 assert.deepEqual(result.synthetic_test_data,[{parameter:'r.synthetic_label',source:'safe_synthetic_alias'}]);
 assert.deepEqual(result.steps.map(step=>step.id),['draft-step-1','draft-step-2']);
 assert.deepEqual(progress.slice(0,2),['automation.agent.flow.planning','automation.agent.flow.planned']);
 assert.equal(result.side_effects.cases_saved,0);assert.deepEqual(writes,[]);
});

test('an API intent-only workflow draft plans business actions and executable response dataflow without dispatching', async () => {
 const writes=[], stages=[];
 const root='https://api.fixture';
 const builder=loadBuilder({dbWrites:writes,response:(_,request)=>{
  const content=request.messages.at(-1).content;
  if(content.includes('"generation_stage":"manual_flow_planning"')){
   assert.match(content,/explicitly name the earlier response JSONPath/);
   return {flow_steps:[
    {step_type:'api',action:'POST `/orders` to create an order',expected_result:'The response status is 201. Capture response field `id` as `@r.order_id`.'},
    {step_type:'api',action:'GET `/orders/{@r.order_id}` to read the created order',expected_result:'The response status is 200.'}
   ]};
  }
  return {summary:'Create an order and read it back',steps:[
   {step_id:'draft-step-1',step_type:'api',api_request:{method:'POST',url:'/orders',validations:[{kind:'status',expected:'201'}],captures:[{path:'$.id',parameter:'@r.order_id'}]}},
   {step_id:'draft-step-2',step_type:'api',api_request:{method:'GET',url:'/orders/{@r.order_id}',validations:[{kind:'status',expected:'200'}]}}
  ]};
 }});
 const result=await builder.previewAutomationDraft({draft:{title:'Read a created order',description:`Use the ${root} order API to create an order and fetch it by its identifier.\nPOST /orders\nGET /orders/{@r.order_id}`,automation_case_type:'api',automation_start_url:root},
  project_id:'project',app_type_id:'app',user_id:'actor',presentation:'artifact',onProgress:async event=>stages.push(event.phase)});
 assert.equal(result.flow_source,'agent_brief');
 assert.equal(result.verification_status,'unverified');
 assert.deepEqual(result.steps.map(step=>step.step_type),['api','api']);
 assert.equal(result.steps[0].api_request.captures[0].parameter,'@r.order_id');
 assert.equal(result.steps[1].api_request.url,'/orders/{@r.order_id}');
 assert.match(result.executable.code,/\{request,browserName\}/);
 assert.deepEqual(result.side_effects,{cases_saved:0,target_requests:0,browser_actions:0});
 assert.deepEqual(writes,[]);
 assert.deepEqual(stages.slice(0,2),['automation.agent.flow.planning','automation.agent.flow.planned']);
});

test('workflow draft, instructions and export use the exact locator correction that passed verification', async t => {
 const startUrl = 'https://ui.fixture/records';
 const goto = `await page.goto("${startUrl}");`;
 const click = 'await page.getByRole("button",{name:"Save"}).click();';
 const check = 'await expect(page.getByRole("status")).toHaveText("Saved");';
 const native = code => ({ content: [{ type: 'text', text: '### Ran Playwright code\n```js\n' + code + '\n```\n### Snapshot\n- button "Save" [ref=e1]\n- status "Saved"' }] });
 const verificationRuns = [], writes = [];
 t.mock.method(global, 'fetch', async (url, { body }) => {
  assert.match(url, /engine\.fixture\/api\/v1\/automation\/verify$/);
  const request = JSON.parse(body);
  const [{ step_id, operations }] = request.sections;
  verificationRuns.push(request);
  const receipt = { schema_version: 1, verification_id: request.verification_id, browser: 'chromium', duration_ms: 25 };
  const clickIndex = operations.findIndex(operation => operation.name === 'browser_click');
  if (verificationRuns.length === 1) return Response.json({ ...receipt,
   status: 'failed', verification_status: 'unverified', completed_operations: clickIndex, completed_interactions: 0, assertion_count: 0, replay_safe: true,
   failure: { step_id, operation_index: clickIndex + 1, operation_kind: 'browser_click', code: 'AUTOMATION_VERIFICATION_LOCATOR_UNRESOLVED', action_outcome: 'not_attempted' },
   snapshot: { source: 'playwright', observation_id: 'failed-snapshot', elements: [
    { tag: 'button', accessible_role: 'button', accessible_name: 'Save', displayed: true, disabled: false,
      in_viewport: true, locators_validated: true, locator_candidates: ['#new-save'] }
   ] }
  });
  assert.equal(operations[clickIndex].arguments.locator, '#new-save');
  assert.deepEqual(operations.at(-1), verificationRuns[0].sections[0].operations.at(-1));
  return Response.json({ ...receipt,
   status: 'passed', verification_status: 'verified', completed_operations: operations.length, completed_interactions: 1, assertion_count: 1, replay_safe: false
  });
 });
 let actorCalls = 0;
 const builder = loadBuilder({
  dbWrites: writes,
  environmentFixture: { id: 'qa', project_id: 'project', app_type_id: 'app', base_url: startUrl },
  integrationFixture: { base_url: 'https://engine.fixture', config: { shared_secret: 'fixture-shared-secret' } },
  upstreamFixture: { connectUpstreamPlaywright: async () => ({
   tools: require('../../../platform/backend/test/fixtures/upstreamPlaywrightMcpTools.v0.0.84.json'),
   call: async name => native(name === 'browser_navigate' ? goto : click), close: async () => {}
  }) },
  response: (_, request) => {
   const text = request.messages.at(-1).content;
   const repairPacket = text.slice(text.lastIndexOf('\n\n') + 2);
   if (repairPacket.includes('"current_snapshot"')) {
    const packet = JSON.parse(repairPacket);
    return { step_id: packet.failure.step_id, operation_index: packet.failure.operation_index, locator: packet.current_snapshot.targets[0].ref };
   }
   if (request.tools) return actorCalls++ === 0 ? { click: true } : { done: true };
   return { automation_code: [goto, click, check].join('\n') };
  },
  providerMessage: (_request, output) => output.click ? { tool_calls: [{
   id: 'click', type: 'function', function: { name: 'browser_click', arguments: JSON.stringify({ target: 'e1' }) }
  }] } : undefined
 });
 const result = await builder.previewAutomationDraft({
  project_id: 'project', app_type_id: 'app', user_id: 'actor', test_environment_id: 'qa',
  inspect_browser: true, allow_browser_actions: true, verification_mode: 'verify_repair',
  draft: { title: 'Save a record', steps: [{ action: 'Click Save', expected_result: 'Saved status is visible' }] }
 });
 assert.equal(verificationRuns.length, 2, JSON.stringify({
  verification: result.verification, live_validation: result.live_validation, source: result.steps[0]?.automation_code
 }));
 assert.equal(result.verification_status, 'verified');
 assert.equal(result.verification.repair_count, 1);
 assert.equal(result.verification.source_fingerprint, builder.draftVerificationFingerprint(result.steps));
 assert.equal(result.steps[0].automation_code, verificationRuns[1].sections[0].automation_code);
 assert.match(result.executable.code, /#new-save/);
 assert.match(JSON.stringify(result.instructions), /#new-save/);
 assert.deepEqual(writes, []);
});

test('workflow-owned preview phases use the real managed transport without imposing the final schema on tools, done, source or mapping',async t=>{
 const nodes=require('../../../agentic/backend/workflows/nodeAiConfiguration');
 const trace=require('@hellotest/platform/backend/src/utils/llmTraceContext');
 const capture=require('@hellotest/platform/backend/src/utils/llmTraceCapture');
 t.mock.method(capture,'begin',async()=>null);t.mock.method(capture,'finish',async()=>{});t.mock.method(capture,'dispatch',()=>{});
 for(const minItems of [1,2])await t.test(`final minimum steps ${minItems}`,async t=>{
  const requests=[],scopes=[];let actors=0;
  const source='const invoiceTitle = await page.title();\nawait expect(page.getByRole("heading",{name:"Invoice"})).toBeVisible();';
  t.mock.method(globalThis,'fetch',async(_url,init)=>{
   const request=JSON.parse(init.body);requests.push(request);scopes.push(trace.current());
   let value=instructionMappingResponse(request),message;
   if(request.tools){actors++;message=actors===1?{tool_calls:[{id:'read',type:'function',function:{name:'browser_snapshot',arguments:'{}'}}]}:{content:'{"done":true}'};}
   else if(value===undefined)value={automation_code:source};
   return Response.json({choices:[{finish_reason:message?.tool_calls?'tool_calls':'stop',message:message||{content:JSON.stringify(value)}}]});
  });
  const builder=loadBuilder({managedTransport:true,upstreamFixture:{connectUpstreamPlaywright:async()=>({tools:nativeReadOnlyTools,
   call:async()=>({content:[{type:'text',text:'### Snapshot\n- heading "Invoice" [ref=e1]'}]}),close:async()=>{}})}});
  const invoke=()=>trace.run({run_id:'workflow-run',node_id:'engineer-node'},()=>nodes.runNode({id:'engineer-node',data:{kind:'artifactTask',artifactTask:'automation-engineer',
   aiConfiguration:{context:{mode:'none',required:false,token_budget:1000,max_items:4,focus:''},output_schema:{type:'object',required:['summary','steps'],properties:{summary:{type:'string'},steps:{type:'array',minItems}},additionalProperties:true}}
  }},{revision:'pinned'},()=>builder.previewAutomationDraft({draft:{title:'Invoice',automation_start_url:'https://ui.fixture/invoice',steps:[{action:'Read the Invoice heading',expected_result:'Invoice is visible'}]},
   project_id:'project',app_type_id:'app',user_id:'actor',inspect_browser:true})));
  if(minItems===1){const result=await invoke();assert.equal(result.validation.status,'passed');assert.equal(result.steps.length,1);}
  else await assert.rejects(invoke(),{code:'AI_MANAGED_SCHEMA_INVALID'});
  assert.equal(requests.length,4,'One native tool call, done, source and display mapping reach the configured provider; only the assembled outcome is schema-admitted.');
  assert.ok(scopes.every(scope=>scope.run_id==='workflow-run'&&scope.node_id==='engineer-node'&&scope.automation_browser_loop===true&&scope.automation_case_generation===true&&scope.mcp_context==='supplied_native_evidence'));
  assert.deepEqual(scopes.map(scope=>scope.generation_scope),['upstream_browser_actor','upstream_browser_actor','upstream_source','upstream_instruction_mapping']);
 });
});

test('workflow browser execution options fail before permissions, provider calls or native transport when not explicitly valid',async()=>{
 const calls=[],requests=[],writes=[],builder=loadBuilder({denied:true,requests,dbWrites:writes,upstreamFixture:{connectUpstreamPlaywright:async()=>calls.push('connect')}});
 for(const options of [{allow_browser_actions:true,inspect_browser:false},{allow_browser_actions:'true',inspect_browser:true},{inspect_browser:'true'}]){
  await assert.rejects(builder.previewAutomationDraft({draft:{title:'Inspect employee',automation_start_url:'https://ui.fixture',steps:[{action:'Inspect the page',expected_result:'Page is visible'}]},project_id:'project',app_type_id:'app',user_id:'actor',...options}),
   error=>error.statusCode===400&&error.code==='AUTOMATION_BUILD_OPTIONS_INVALID'&&error.effect_dispatched===false);
 }
 assert.deepEqual(calls,[]);assert.deepEqual(requests,[]);assert.deepEqual(writes,[]);
});

test('MCP inspection failures stop automation without a model fallback and close an opened session on provider failure',async()=>{
 const requests=[],closed=[];
 const draft={title:'Invoice',automation_start_url:'https://ui.fixture/invoice',steps:[{action:'Read Invoice',expected_result:'Invoice visible'}]};
 await assert.rejects(loadBuilder({requests,upstreamFixture:{connectUpstreamPlaywright:async()=>{throw Object.assign(new Error('MCP unavailable'),{code:'MCP_UNAVAILABLE'});}}}).previewAutomationDraft({draft,project_id:'project',app_type_id:'app',user_id:'actor',inspect_browser:true}),{code:'MCP_UNAVAILABLE'});
 assert.equal(requests.length,0);
 await assert.rejects(loadBuilder({requests,upstreamFixture:{connectUpstreamPlaywright:async()=>({tools:nativeReadOnlyTools,call:async()=>({content:[]}),close:async()=>{closed.push('empty entry');}})}}).previewAutomationDraft({draft,project_id:'project',app_type_id:'app',user_id:'actor',inspect_browser:true}),{code:'AUTOMATION_BROWSER_ENTRY_UNAVAILABLE',effect_dispatched:false});
 assert.equal(requests.length,0);
 await assert.rejects(loadBuilder({requests,upstreamFixture:{connectUpstreamPlaywright:async()=>({tools:nativeReadOnlyTools,call:async()=>invoiceBrowserEvidence(),close:async()=>{closed.push('provider failure');}})},response:()=>{throw new Error('provider unavailable');}}).previewAutomationDraft({draft,project_id:'project',app_type_id:'app',user_id:'actor',inspect_browser:true}),/provider unavailable/);
 assert.deepEqual(closed,['empty entry','provider failure']);
});

test('mixed workflow previews use one upstream browser session and native grounded API contracts without the custom browser loop',async()=>{
 const requests=[],writes=[],calls=[];
 const apiRequest={method:'GET',url:'https://api.fixture/invoices/one',validations:[{kind:'status',expected:'200'}]};
 const builder=loadBuilder({requests,dbWrites:writes,
  browserFixture:{connectAutomationBrowser:async()=>assert.fail('Mixed browser flows cannot connect the custom browser controller.'),runAutomationBrowserAgent:async()=>assert.fail('Mixed browser flows cannot use the custom browser loop.')},
  upstreamFixture:{connectUpstreamPlaywright:async()=>{calls.push('connect');return {tools:nativeReadOnlyTools,call:async name=>{calls.push(name);return invoiceBrowserEvidence();},close:async()=>calls.push('close')};}},
  response:(_,request)=>readOnlyUpstreamResponse(request,{apiRequest,source:'await expect(page.getByRole("heading", {name:"Invoice one"})).toBeVisible();'})});
 const result=await builder.previewAutomationDraft({draft:{title:'Read and inspect an invoice',automation_start_url:'https://ui.fixture/invoice',steps:[{step_type:'api',action:'GET https://api.fixture/invoices/one',expected_result:'HTTP 200'},{step_type:'web',action:'Read the Invoice one heading',expected_result:'Invoice one is visible'}]},project_id:'project',app_type_id:'app',user_id:'actor',inspect_browser:true});
 assert.deepEqual(calls,['connect','browser_navigate','close']);assert.deepEqual(writes,[]);
 assert.equal(requests.length,3);assert.match(requests[0].messages[0].content,/API Automation Engineer/);
 assert.deepEqual(result.steps.map(step=>step.step_type),['api','web']);
 assert.equal(result.steps[0].automation_code,null);assert.equal(result.steps[0].api_request.url,apiRequest.url);
 assert.equal(result.steps[0].automation_instructions,undefined);assert.ok(result.steps[1].automation_instructions);
 assert.deepEqual(result.instructions.map(step=>step.runtime),['api','web']);
 assert.equal(result.browser_evidence.transport,'upstream_playwright_mcp');assert.ok(result.validation.checks.includes('native_api_contract'));
 assert.match(result.executable.code,/api\.request/);assert.match(result.executable.code,/Invoice one/);
 assert.equal(result.verification_status,'unverified');assert.equal(result.side_effects.browser_actions,0);
});

test('mixed workflow API retries remain grounded and never turn invalid API output into browser actions',async()=>{
 const requests=[],calls=[];
 const builder=loadBuilder({requests,upstreamFixture:{connectUpstreamPlaywright:async()=>({tools:nativeReadOnlyTools,call:async name=>{calls.push(name);return invoiceBrowserEvidence();},close:async()=>calls.push('close')})},
  browserFixture:{connectAutomationBrowser:async()=>assert.fail('Mixed API validation must stay on the upstream path.')},
  response:(_,request)=>readOnlyUpstreamResponse(request,{apiRequest:{method:'GET',url:'https://invented.fixture/invoices/one',validations:[{kind:'status',expected:'200'}]}})});
 await assert.rejects(builder.previewAutomationDraft({draft:{title:'Invoice',automation_start_url:'https://ui.fixture/invoice',steps:[{step_type:'api',action:'GET https://api.fixture/invoices/one',expected_result:'HTTP 200'},{step_type:'web',action:'Read Invoice',expected_result:'Invoice visible'}]},supporting_evidence:{story_attachments:[{excerpt:'An alternate URL is https://invented.fixture/invoices/one'}]},project_id:'project',app_type_id:'app',user_id:'actor',inspect_browser:true}),{code:'AUTOMATION_UNGROUNDED_API_TARGET'});
 assert.equal(requests.length,3);assert.deepEqual(calls,['browser_navigate','close'],'Only the initial reachability check runs before invalid leading API authoring stops the case.');
});

test('mixed API planning passes earlier capture references to the current section and repairs a dropped binding', async () => {
 const calls=[],requests=[],apiPrompts=[];
 const actionUrl='https://api.fixture/invoices/@r.invoice/audit';
 const first={method:'GET',url:'https://api.fixture/invoices/one',validations:[{kind:'status',expected:'200'}],captures:[{path:'$.id',parameter:'@r.invoice'}]};
 const dependent={method:'GET',url:actionUrl,validations:[{kind:'status',expected:'200'}]};
 const builder=loadBuilder({requests,upstreamFixture:{connectUpstreamPlaywright:async()=>({
  tools:nativeReadOnlyTools,call:async name=>{calls.push(name);return invoiceBrowserEvidence();},close:async()=>calls.push('close')
 })},response:(_,request)=>{
  const content=request.messages.filter(message=>message.role==='user').at(-1).content;
  const prompt=JSON.parse(content.startsWith('{')?content:content.slice(content.indexOf('{"task":')));
  if(prompt.task?.startsWith('Generate only this authored API')){
   apiPrompts.push(prompt);
   const apiRequest=prompt.current_section.id==='capture'?first:
    prompt.feedback?dependent:{...dependent,url:'https://api.fixture/invoices/guessed-id/audit'};
   return readOnlyUpstreamResponse(request,{apiRequest});
  }
  return readOnlyUpstreamResponse(request,{source:'await expect(page.getByRole("heading", {name:"Invoice"})).toBeVisible();'});
 }});
 const result=await builder.previewAutomationDraft({draft:{title:'Audit the captured invoice',automation_start_url:'https://ui.fixture/invoice',steps:[
  {id:'capture',step_type:'api',action:'GET https://api.fixture/invoices/one',expected_result:'HTTP 200',api_request:first},
  {id:'audit',step_type:'api',action:`GET ${actionUrl}`,expected_result:'HTTP 200'},
  {id:'heading',step_type:'web',action:'Read the Invoice heading',expected_result:'Invoice is visible'}
 ]},project_id:'project',app_type_id:'app',user_id:'actor',inspect_browser:true});
 // The first section already carries a complete reviewed contract (endpoint, assertion and capture), so the model is never asked for it.
 assert.deepEqual(apiPrompts.map(prompt=>prompt.current_section.id),['audit','audit']);
 assert.deepEqual(result.steps[0].api_request,utils.normalizeApiRequest(first));
 for(const prompt of apiPrompts){
  assert.deepEqual(prompt.prior_api_captures.references,['@r.invoice']);
  assert.equal(prompt.prior_api_captures.availability,'test_run_only');
  assert.equal(Object.hasOwn(prompt.parameters,'r.invoice'),false);
 }
 assert.match(apiPrompts[1].feedback,/Preserve @r\.invoice/);
 assert.equal(result.steps[1].api_request.url,actionUrl);
 assert.deepEqual(calls,['browser_navigate','close']);
 assert.equal(result.side_effects.browser_actions,0);
});

test('a generated action without its authored expected-result assertion cannot become a validated workflow draft',async()=>{
 const requests=[];
 const builder=loadBuilder({requests,response:attempt=>({summary:'Inspect invoice',steps:[{step_id:'draft-step-1',step_type:'web',automation_code:attempt===1?'await page.getByRole("button", {name:"Invoice"}).click();':'await page.getByRole("button", {name:"Invoice"}).click(); await expect(page.getByRole("heading", {name:"Invoice", exact:true})).toBeVisible();'}]})});
 const result=await builder.previewAutomationDraft({draft:{title:'Invoice',automation_start_url:'https://ui.fixture/invoice',steps:[{action:'Open Invoice',expected_result:'Invoice heading visible'}]},project_id:'project',app_type_id:'app',user_id:'actor'});
 assert.equal(requests.filter(request => !instructionMappingResponse(request)).length,2);assert.match(JSON.stringify(requests[1]),/needs an executable assertion/);
 assert.ok(result.steps[0].automation_instructions,'Corrected complete source is mapped without another provider call.');
 assert.match(result.steps[0].automation_code,/toBeVisible/);assert.equal(result.validation.status,'passed');
});

test('offline Web generation corrects a substituted input while retaining the authorized manual expectation', async () => {
 const requests=[];
 const source=value=>`await page.getByLabel("Account ID").fill(${value}); await expect(page.getByLabel("Account ID")).toHaveValue(params["t.account"]);`;
 const builder=loadBuilder({requests,response:attempt=>({summary:'Review account',steps:[{
  step_id:'draft-step-1',step_type:'web',automation_code:source(attempt===1?'"invented-id"':'params["t.account"]')
 }]})});
 const result=await builder.previewAutomationDraft({
  draft:{title:'Review account',automation_start_url:'https://ui.fixture/invoice',steps:[
   {action:'Fill Account ID with @t.account',expected_result:'Account ID contains @t.account'}
  ]},
  project_id:'project',app_type_id:'app',user_id:'actor'
 });
 assert.equal(requests.length,2);
 assert.match(JSON.stringify(requests[1]),/perform its explicitly authored Fill\/Type\/Enter action with the scoped input parameter/);
 assert.match(result.steps[0].automation_code,/\.fill\(params\["t\.account"\]\)/);
 assert.equal(result.steps[0].expected_result,'Account ID contains @t.account');
 assert.equal(result.verification_status,'unverified');
 assert.equal(result.side_effects.browser_actions,0);
});

test('missing whole-case model content remains an explicit failure instead of a generated fallback summary',async()=>{
 const requests=[];
 const builder=loadBuilder({requests,response:{steps:[{step_id:'draft-step-1',step_type:'api',api_request:{method:'GET',url:'https://api.fixture/invoice',validations:[{kind:'status',expected:'200'}]}}]}});
 await assert.rejects(builder.previewAutomationDraft({draft:{title:'Invoice',steps:[{action:'GET https://api.fixture/invoice',expected_result:'Status equals 200'}]},project_id:'project',app_type_id:'app',user_id:'actor'}),{code:'AUTOMATION_BUILD_INCOMPLETE'});
 assert.ok(requests.length>1&&requests.length<=6);assert.match(JSON.stringify(requests.at(-1)),/nonempty summary/);
});

test('real API execution sends authenticated JSON requests and validates schema, headers and chained captures',async t=>{
 const received=[];
 const server=http.createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;received.push({url:req.url,method:req.method,headers:req.headers,body});res.setHeader('content-type','application/json');res.setHeader('x-contract','orders-v1');res.statusCode=req.method==='POST'?201:200;res.end(JSON.stringify({id:41,state:'created',token:'captured-fixture-token'}));});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const base=`http://127.0.0.1:${server.address().port}`;
 const first=await executeApiRequestStep({parameter_values:{'r.base_url':base,'r.api_token':'fixture-credential','t.name':'Alice'},api_request:{method:'POST',url:'/orders',query_params:[{key:'tenant',value:'east'},{key:'tenant',value:'west'}],cookies:[{key:'session',value:'fixture-session'}],auth:{type:'bearer',credential_reference:'@r.api_token'},body_mode:'json',body:'{"name":"@t.name"}',validations:[{kind:'status',expected:'201'},{kind:'header_present',target:'x-contract'},{kind:'body_not_contains',expected:'failure'},{kind:'json_path',target:'$.id',operator:'gt',expected:'0'},{kind:'json_schema',expected:'{"type":"object","required":["id","state"],"properties":{"id":{"type":"integer"},"state":{"const":"created"}}}'},{kind:'response_time',expected:'5000'}],captures:[{path:'$.token',parameter:'@r.order_token'}]}});
 assert.equal(first.status,'passed');assert.equal(received[0].headers.authorization,'Bearer fixture-credential');assert.equal(received[0].headers.cookie,'session=fixture-session');assert.equal(received[0].body,'{"name":"Alice"}');assert.match(received[0].url,/tenant=east&tenant=west/);assert.equal(first.detail.request.headers.authorization,'[credential reference]');assert.equal(first.captures['@r.order_token'],'captured-fixture-token');
 const second=await executeApiRequestStep({parameter_values:{'r.base_url':base,...first.captures},api_request:{method:'GET',url:'/orders/41',auth:{type:'api_key',credential_reference:'@r.order_token',location:'query',key_name:'access_token'},validations:[{kind:'json_path',target:'$.state',expected:'created'}]}});
 assert.equal(second.status,'passed');assert.match(received[1].url,/access_token=captured-fixture-token/);assert.doesNotMatch(second.detail.request.url,/captured-fixture-token/);
 const failed=await executeApiRequestStep({api_request:{method:'GET',url:`${base}/orders/41`,validations:[{kind:'json_schema',expected:'{"type":"object","required":["id"],"properties":{"id":{"type":"string"}}}'}]}});
 assert.equal(failed.status,'failed');assert.match(failed.note,/JSON Schema/);
 await assert.rejects(executeApiRequestStep({api_request:{method:'GET',url:`${base}/orders`,auth:{type:'bearer',credential_reference:'@r.missing'}}}),/credential_reference/);assert.equal(received.length,3,'missing auth fails before network dispatch');
 const missing=await executeApiRequestStep({api_request:{method:'GET',url:`${base}/orders`,captures:[{path:'$.missing',parameter:'@r.next_id'}]}});
 assert.equal(missing.status,'failed');assert.match(missing.note,/Required response capture/);
});
