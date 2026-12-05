const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { fetchLlmWithRetry } = require('@hellotest/platform/backend/src/utils/llmHttpClient');
const { resetServiceResilienceState } = require('@hellotest/platform/backend/src/utils/resilientHttpClient');
const traces = require('@hellotest/platform/backend/src/utils/llmTraceContext');
const configuration = require('@hellotest/platform/backend/services/aiConfiguration.service');
const { retryLlmCapacity } = require('@hellotest/platform/backend/src/utils/llmCapacityRetry');
const { retryActorJsonOutput } = require("../../backend/lib/build/automationJsonOutputRetry");
const { browserActorRequestPolicy } = require("../../backend/lib/browser/automationActorModelPolicy");
const { createLlmProviderError } = require('@hellotest/platform/backend/src/utils/upstreamLlmError');
const { getCompletionContent } = require('@hellotest/platform/backend/src/utils/llmResponse');
const { aiInstructionBlock } = require('@hellotest/platform/backend/src/utils/aiInstructionBlocks');
const { buildWithUpstreamPlaywright } = require("../../backend/lib/upstream/automationUpstreamEngineer");
const { inspectExecutablePlan } = require('../../backend/services/automationReadiness.service');
const source = fs.readFileSync(require.resolve('../../backend/services/aiAutomationBuilder.service'), 'utf8');
const modelSource = fs.readFileSync(require.resolve("../../backend/lib/build/automationModelClient"), 'utf8');
const fetchDeclaration = modelSource.slice(modelSource.indexOf('const fetchWithTimeout ='), modelSource.indexOf('const resolveLlmIntegration ='));
const requestDeclaration = modelSource.slice(modelSource.indexOf('const requestChatCompletion ='), modelSource.indexOf('module.exports ='));
const integration = {base_url: 'https://model.fixture/v1', model: 'provider-model', api_key: 'fixture-key'};
const featureKey = 'ai.agentic.automation-engineer';
const tools = [
  {name: 'browser_navigate', inputSchema: {type: 'object', required: ['url'], properties: {url: {type: 'string'}}, additionalProperties: false}},
  {name: 'browser_click', inputSchema: {type: 'object', required: ['ref'], properties: {ref: {type: 'string'}}, additionalProperties: false}},
  {name: 'browser_snapshot', inputSchema: {type: 'object', properties: {}, additionalProperties: false}}
];
const accepted = (content = {done: true}, extra = {}) => new Response(JSON.stringify({choices: [{finish_reason: 'stop',
  message: {content: JSON.stringify(content)}, ...extra}]}), {headers: {'content-type': 'application/json'}});
const connectionReset = extra => Object.assign(new Error('Fixture connection reset before receiving response headers'), {code: 'ECONNRESET', ...extra});
const browserCompletionFactory = ports => {
  const body = fs.readFileSync(require.resolve('../../backend/services/builder/programGeneration'), 'utf8');
  const declaration = body.slice(body.indexOf('function browserModelCompletion'), body.indexOf('async function generateWebProgram'));
  return new Function('require','ports',declaration+'\nreturn browserModelCompletion;')(require,ports);
};

function setup(t, fetch) {
  resetServiceResilienceState();
  t.mock.method(globalThis, 'fetch', fetch);
  t.mock.method(Math, 'random', () => 0);
  t.mock.method(console, 'warn', () => {});
  t.mock.method(configuration, 'resolve', async id => {
    const item = configuration.catalog.find(item => item.id === id);
    return {...item, config: item.defaults, published_version: 0, fingerprint: configuration.hash(item.defaults)};
  });
  t.mock.method(require('@hellotest/platform/backend/services/metricGovernance.service'), 'resolveForFeature', async () => ({instruction: '', metrics: []}));
  t.mock.method(require('@hellotest/integration/backend/services/aiLlmSelection.service'), 'recordSuccessfulLlmIntegration', async () => {});
  // The existing resilience delay is unref'ed; retain the test process only.
  const keepAlive = setInterval(() => {}, 1000); t.after(() => {clearInterval(keepAlive); resetServiceResilienceState();});
  const complete = new Function('fetchLlmWithRetry', 'retryActorJsonOutput', 'retryLlmCapacity', 'createLlmProviderError',
    'getCompletionContent', 'LLM_TIMEOUT_MS', 'aiInstructionBlock', 'browserActorRequestPolicy',
    `${fetchDeclaration}\n${requestDeclaration}\nreturn requestChatCompletion;`)(fetchLlmWithRetry, retryActorJsonOutput, retryLlmCapacity,
    createLlmProviderError, getCompletionContent, 5000, aiInstructionBlock, browserActorRequestPolicy);
  return (options = {}) => traces.run({automation_browser_loop: true, automation_case_generation: true,
    generation_scope: options.upstreamPhase || 'section_attempt', mcp_context_depth: 1, mcp_context: 'retrieved'},
  () => complete({integration, featureKey, prompt: 'Return JSON for this frozen authored section.', timeoutMs: 5000, ...options}));
}

test('real buffered model HTTP pipeline recovers two resets into one validated native function response and dispatches each browser action once', async t => {
  const startUrl = 'https://app.test/start', goto = `await page.goto(${JSON.stringify(startUrl)});`;
  const click = 'await page.getByRole("button", {name:"Save",exact:true}).click();';
  const assertion = 'await expect(page.getByRole("status")).toHaveText("Saved");';
  const requests = [], browserCalls = []; let actorResponses = 0, accessChecks = 0;
  const complete = setup(t, async (_url, init) => {
    requests.push({body: init.body, signal: init.signal});
    if (requests.length <= 2) throw connectionReset();
    const payload = JSON.parse(init.body), prompt = payload.messages.filter(message => message.role === 'user').at(-1).content;
    if (payload.tools) {
      if (++actorResponses === 1) return accepted(null, {finish_reason: 'tool_calls', message: {content: null,
        tool_calls: [{id: 'native-save', type: 'function', function: {name: 'browser_click', arguments: '{"ref":"e16"}'}}]}});
      return accepted({done: true});
    }
    const packet = JSON.parse(prompt.startsWith('{') ? prompt : prompt.slice(prompt.indexOf('{"task":')));
    if (packet.task.startsWith('Save this section')) return accepted({automation_code: [goto, click, assertion].join('\n')});
    return accepted({schema: 'hellotest.playwrightInstructionMapping.v1', steps: packet.steps.map(step => ({step_id: step.step_id,
      source_sha256: step.source_sha256, instructions: step.operations.map(op => ({operation_id: op.operation_id, kind: op.kind,
        depth: op.depth, label: op.kind === 'assertion' ? 'Verify saved status' : 'Perform native action', args: []}))}))});
  });
  const result = await buildWithUpstreamPlaywright({steps: [{id: 'save', step_order: 1, step_type: 'web', action: 'Save the form', expected_result: 'Saved status appears'}],
    startUrl, interactive: true, validate: inspectExecutablePlan,
    browser: {tools, call: async (name, args) => {browserCalls.push({name, args}); return {content: [{type: 'text',
      text: `### Ran Playwright code\n\x60\x60\x60js\n${name === 'browser_navigate' ? goto : click}\n\x60\x60\x60\nCurrent page`} ]};}, close: async () => {}},
    complete: ({phase, prompt, nativeTools}) => complete({upstreamPhase: phase, prompt, browserActor: phase === 'upstream_browser_actor',
      nativeTools, beforeDispatch: async () => {accessChecks++;}})});
  assert.equal(requests.length, 5); assert.equal(requests[0].body, requests[1].body); assert.equal(requests[1].body, requests[2].body);
  assert.deepEqual(browserCalls.map(call => call.name), ['browser_navigate', 'browser_click']);
  assert.equal(result.updates[0].automation_code, '// @hellotest-parameter-bindings expressions-v1\n' + [goto, click, assertion].join('\n'));
  assert.ok(accessChecks >= requests.length, 'actual shared transport attempts recheck current authorization');
});

test('only trusted upstream buffered phases enable at most three transport attempts', async t => {
  let calls = 0;
  const complete = setup(t, async () => {if (++calls % 3 !== 0) throw connectionReset(); return accepted();});
  for (const upstreamPhase of ['upstream_browser_actor', 'upstream_source', 'upstream_instruction_mapping', 'upstream_api_source']) {
    assert.equal(await complete({upstreamPhase, maxAttempts: 4}), '{"done":true}');
  }
  assert.equal(calls, 12);
});

test('legacy/default calls, unsupported phases and verification repair keep their single transport attempt', async t => {
  let calls = 0; const complete = setup(t, async () => {calls++; throw connectionReset();});
  for (const options of [{}, {browserActor: true, nativeTools: tools}, {upstreamPhase: 'section_attempt'},
    {upstreamPhase: 'verification_repair', maxAttempts: 1}, {upstreamPhase: 'upstream_source', maxAttempts: 1}]) {
    await assert.rejects(complete(options), {code: 'DEPENDENCY_NETWORK_ERROR'});
  }
  assert.equal(calls, 5);
});

test('upstream transport retry never makes a fourth attempt or ignores no-replay generation/error markers', async t => {
  let calls = 0, error = connectionReset();
  const complete = setup(t, async () => {calls++; throw error;});
  await assert.rejects(complete({upstreamPhase: 'upstream_source'}), {code: 'DEPENDENCY_NETWORK_ERROR'});
  assert.equal(calls, 3);
  for (const marker of [{nonRetryable: true}, {generation_received: true}, {retryable: false}]) {
    resetServiceResilienceState(); calls = 0; error = connectionReset(marker);
    await assert.rejects(complete({upstreamPhase: 'upstream_source'}), value => value.retryable === false && value.nonRetryable === true);
    assert.equal(calls, 1);
  }
});

test('explicit and configured lower transport budgets remain authoritative for buffered proposals', async t => {
  let calls=0;const complete=setup(t,async()=>{calls++;throw connectionReset();});
  const previous=process.env.LLM_MAX_ATTEMPTS;
  t.after(()=>{if(previous===undefined)delete process.env.LLM_MAX_ATTEMPTS;else process.env.LLM_MAX_ATTEMPTS=previous;});
  for(const limit of [1,2]){
    resetServiceResilienceState();calls=0;
    await assert.rejects(complete({upstreamPhase:'upstream_source',maxAttempts:limit}),{code:'DEPENDENCY_NETWORK_ERROR'});
    assert.equal(calls,limit);
    resetServiceResilienceState();calls=0;process.env.LLM_MAX_ATTEMPTS=String(limit);
    await assert.rejects(complete({upstreamPhase:'upstream_source'}),{code:'DEPENDENCY_NETWORK_ERROR'});
    assert.equal(calls,limit);
  }
});

test('bounded proposal retries retain exponential jitter and log only reviewed transport codes',async t=>{
  const events=[];let calls=0;
  const complete=setup(t,async()=>{calls++;throw Object.assign(connectionReset(),{message:'PRIVATE_PROVIDER_MESSAGE token=PRIVATE_CREDENTIAL'});});
  t.mock.method(Math,'random',()=>0.5);
  t.mock.method(console,'warn',event=>events.push(JSON.parse(event)));
  await assert.rejects(complete({upstreamPhase:'upstream_source',maxAttempts:4}),{code:'DEPENDENCY_NETWORK_ERROR'});
  assert.equal(calls,3);
  const retries=events.filter(event=>event.event==='dependency.request_retry');
  assert.deepEqual(retries.map(event=>event.delay_ms),[100,200]);
  assert.deepEqual(retries.map(event=>event.transport_error_code),['ECONNRESET','ECONNRESET']);
  assert.doesNotMatch(JSON.stringify(events),/PRIVATE_|token=/);
});

test('the production browser completion reports safe per-section provider retries before returning its proposal',async t=>{
 let attempts=0;
 const actual=setup(t,async()=>{
  if(++attempts===1)throw Object.assign(connectionReset(),{message:'PRIVATE_PROVIDER_MESSAGE https://private.fixture/?token=SECRET'});
  if(attempts===2)return new Response('PRIVATE_PROVIDER_MESSAGE',{status:503});
  return accepted({done:true});
 });
 const factory=browserCompletionFactory({requestChatCompletion:actual});
 const progress=[];
 const complete=factory({integration,featureKey,resolver:{redactUpstream:value=>value},assertAccess:async()=>{},onProgress:async event=>progress.push(event)});
 assert.deepEqual(JSON.parse(await complete({phase:'upstream_source',step:{id:'section-2'},prompt:'Return the corrected section source.'})),{done:true});
 assert.equal(attempts,3);
 assert.deepEqual(progress.map(event=>[event.phase,event.details.active_step_id,event.details.model_phase,event.details.attempt,event.details.http_status]),[
  ['automation.agent.model.transport.retry','section-2','upstream_source',2,undefined],
  ['automation.agent.model.transport.retry','section-2','upstream_source',3,503]
 ]);
 assert.doesNotMatch(JSON.stringify(progress),/PRIVATE_PROVIDER_MESSAGE|private\.fixture|SECRET/);
});

test('accepted truncated, refused, malformed and partially received generations are terminal without transport regeneration', async t => {
  let calls = 0, response;
  const complete = setup(t, async () => {calls++; return response();});
  for (const [factory, code] of [
    [() => accepted({}, {finish_reason: 'length'}), 'AI_OUTPUT_TRUNCATED'],
    [() => accepted({}, {message: {refusal: 'Declined'}}), 'AI_PROVIDER_REFUSAL'],
    [() => accepted({}, {message: {content: 'not JSON'}}), 'AI_INVALID_JSON'],
    [() => new Response(new ReadableStream({start(controller) {controller.enqueue(new TextEncoder().encode('{"choices":['));
      controller.error(connectionReset());}}), {status: 200}), 'DEPENDENCY_NETWORK_ERROR']
  ]) {
    resetServiceResilienceState(); calls = 0; response = factory;
    await assert.rejects(complete({upstreamPhase: 'upstream_source'}), value => value.code === code && value.generation_received === true);
    assert.equal(calls, 1);
  }
});

test('authorization failures and cancellation cannot dispatch a retry, including revocation between transport attempts', async t => {
  let calls = 0, mode = '401', checks = 0;
  const complete = setup(t, async () => {
    calls++;
    if (mode === '401') return new Response('{"error":"invalid credentials"}', {status: 401});
    throw connectionReset();
  });
  await assert.rejects(complete({upstreamPhase: 'upstream_browser_actor'}), {code: 'LLM_AUTHENTICATION_FAILED'});
  assert.equal(calls, 1);
  mode = 'reset'; calls = 0; const denied = Object.assign(new Error('Current permission revoked'), {statusCode: 403});
  await assert.rejects(complete({upstreamPhase: 'upstream_source', beforeDispatch: async () => {if (++checks === 3) throw denied;}}), value => value === denied);
  assert.equal(calls, 1); assert.equal(checks, 3, 'preflight, first actual fetch and blocked second fetch each check permission');
  const controller = new AbortController(), cancelled = new Error('Cancelled by owner'); calls = 0;
  await assert.rejects(complete({upstreamPhase: 'upstream_source', signal: controller.signal,
    beforeDispatch: async () => {controller.abort(cancelled);}}));
  assert.equal(calls, 0);
});

test('transport attempts share the original total deadline instead of starting another model budget', async t => {
  let calls = 0, now = 1000;
  const complete = setup(t, async () => {calls++; now += 6000; throw connectionReset();});
  t.mock.method(Date, 'now', () => now);
  await assert.rejects(complete({upstreamPhase: 'upstream_source', timeoutMs: 5000}));
  assert.equal(calls, 1, 'an expired total deadline prevents another dispatch');
});

test('a timeout retry keeps the confirmed browser action and requests another proposal within the same budget', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
  const startUrl = 'https://app.test/start';
  const goto = `await page.goto(${JSON.stringify(startUrl)});`;
  const click = 'await page.getByRole("button", {name:"Browse",exact:true}).click();';
  const assertion = 'await expect(page.getByRole("heading", {name:"Catalog",exact:true})).toBeVisible();';
  let actorCalls = 0, firstDispatch;
  const started = new Promise(resolve => { firstDispatch = resolve; });
  const events = [], browserCalls = [];
  const complete = setup(t, async (_url, init) => {
    if (!JSON.parse(init.body).tools) return accepted({automation_code:[goto,click,assertion].join('\n')});
    if (++actorCalls === 1) return accepted(null,{finish_reason:'tool_calls',message:{content:null,tool_calls:[
      {type:'function',function:{name:'browser_click',arguments:'{"ref":"e16"}'}}
    ]}});
    if (actorCalls === 2) {
      firstDispatch();
      return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), {once:true}));
    }
    return accepted();
  });
  const result = buildWithUpstreamPlaywright({startUrl,interactive:true,validate:inspectExecutablePlan,
    steps:[{id:'browse',step_order:1,step_type:'web',action:'Open the available catalog',expected_result:'Catalog is available to browse.'}],
    browser:{tools,call:async name=>{
      browserCalls.push(name);
      const [code,snapshot] = name==='browser_navigate' ? [goto,'- button "Browse" [ref=e16]'] : [click,'- heading "Catalog" [ref=e17]'];
      return {content:[{type:'text',text:`### Ran Playwright code\n\x60\x60\x60js\n${code}\n\x60\x60\x60\n### Snapshot\n${snapshot}`}]};
    },close:async()=>{}},
    complete:({phase,prompt,nativeTools})=>complete({upstreamPhase:phase,prompt,nativeTools,
      browserActor:phase==='upstream_browser_actor',timeoutMs:6000,onTransportEvent:event=>events.push(event)})
  });
  await started;
  assert.deepEqual(browserCalls,['browser_navigate','browser_click']);
  t.mock.timers.tick(3999);
  assert.equal(actorCalls,2);
  t.mock.timers.tick(1);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(1);
  const built = await result;
  assert.equal(actorCalls,3);
  assert.deepEqual(browserCalls,['browser_navigate','browser_click']);
  assert.equal(built.updates[0].automation_code,'// @hellotest-parameter-bindings expressions-v1\n'+[goto,click,assertion].join('\n'));
  assert.ok(events.some(event=>event.event==='dependency.request_retry'&&event.error_type==='DEPENDENCY_TIMEOUT'));
});

test('a timeout after accepted model headers never regenerates the provider response', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
  let calls = 0, acceptedHeaders;
  const started = new Promise(resolve => { acceptedHeaders = resolve; });
  const complete = setup(t, async (_url, init) => {
    calls++;
    const body = new ReadableStream({start(controller){
      init.signal.addEventListener('abort', () => controller.error(init.signal.reason), {once:true});
      acceptedHeaders();
    }});
    return new Response(body, {status:200});
  });
  const failed = assert.rejects(complete({upstreamPhase:'upstream_source', timeoutMs:6000}),
    value=>value.code==='DEPENDENCY_TIMEOUT'&&value.generation_received===true);
  await started;
  t.mock.timers.tick(4000);
  await failed;
  assert.equal(calls, 1);
});

test('browser completion respects both its configured proposal limit and the remaining case deadline', async t => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const requests = [];
  const factory = browserCompletionFactory({
    LLM_TIMEOUT_MS:60_000, requestChatCompletion: async request=>{requests.push(request);return '{}';}
  });
  const complete = factory({integration,featureKey,resolver:{redactUpstream:value=>value},assertAccess:async()=>{now+=500;}});
  await complete({phase:'upstream_browser_actor',timeoutMs:300_000,prompt:'Current authored section'});
  await complete({phase:'upstream_source',timeoutMs:20_000,prompt:'Save current section'});
  await complete({phase:'verification_repair',timeoutMs:300_000,prompt:'Review the failed locator'});
  assert.deepEqual(requests.map(request=>[request.timeoutMs,request.maxAttempts]),[[59_500,undefined],[19_500,undefined],[29_500,1]]);
  await assert.rejects(complete({phase:'upstream_browser_actor',timeoutMs:400,prompt:'Current authored section'}),
    {code:'DEADLINE_EXCEEDED',dependency:'llm-provider'});
  assert.equal(requests.length,3);
});

test('the browser actor HTTP request keeps a stable host prefix while current evidence and intents change', async t => {
  const requests = [];
  const actual = setup(t, async (_url, init) => {
    requests.push(JSON.parse(init.body));
    return accepted();
  });
  const complete = browserCompletionFactory({requestChatCompletion:actual})({
    integration, featureKey, resolver:{redactUpstream:value=>value}, assertAccess:async()=>{}
  });
  for (const [id, title] of [['first','Create Member'],['next','Open Profile']]) {
    const prompt = JSON.stringify({
      role:'Follow the current authored section',
      runtime_contract:'Confirm actual browser evidence before finishing',
      completion:'Return a tool call or terminal JSON',
      current_section:{id,action:title,expected_result:`${title} appears`},
      available_tools:tools.map(tool=>tool.name),
      latest_observation:{role:`untrusted page label ${title}`},
      host_feedback:{message:`possible current selector for ${title}`}
    });
    await complete({phase:'upstream_browser_actor',step:{id},prompt,nativeTools:tools,timeoutMs:5000});
  }
  const contract = request => request.messages.find(message=>message.role==='system'&&message.content.includes('Host browser decision contract'));
  assert.deepEqual(contract(requests[0]),contract(requests[1]));
  assert.match(contract(requests[0]).content,/Confirm actual browser evidence/);
  assert.doesNotMatch(contract(requests[0]).content,/Create Member|Open Profile|untrusted page label|possible current selector/);
  for (const [index, title] of ['Create Member','Open Profile'].entries()) {
    const {messages,tools:publishedTools} = requests[index];
    const content = JSON.parse(messages.at(-1).content);
    assert.equal(content.current_section.action,title);
    assert.equal(content.latest_observation.role,`untrusted page label ${title}`);
    assert.equal(content.host_feedback.message,`possible current selector for ${title}`);
    assert.equal(content.role,undefined);
    assert.equal(content.available_tools,undefined);
    assert.deepEqual(publishedTools.map(tool=>tool.function.name),tools.map(tool=>tool.name));
  }
});

test('the actual configured source HTTP request fits 96KB after twenty native calls without losing the Story, guidance or iframe facts',async t=>{
 const startUrl='https://app.test/product',goto=`await page.goto(${JSON.stringify(startUrl)});`;
 const nativeAssertion='await expect(page.getByText("Product information")).toBeVisible();';
 const authored={id:'product',step_order:1,step_type:'web',action:'Inspect the product information',expected_result:'Model Number equals @r.product_code.'};
 const finalSource=[goto,'await expect(page.frameLocator("#product").getByRole("cell",{name:params["r.product_code"],exact:true})).toHaveText(params["r.product_code"]);'].join('\n');
 const selectedStory={ref:'requirement:product',content:{title:'Exact product model',description:'The required Model Number is 9000017248.',acceptance_criteria:['Preserve the exact model oracle.']}};
 const brief=JSON.stringify({workflow_scope:{story_id:'product'},selected_story:selectedStory,supplied_context:'Retain the exact model expectation. PRIVATE_BINDING',
  content_provenance:{scope_owner:'workflow_runtime'},story_assurance:{summary:'Repeated model analysis. '.repeat(1000)}});
 const nativeSnapshot='### Snapshot\n- document [ref=e1]:\n'+Array.from({length:2000},(_,index)=>`  - link "Unrelated catalog recommendation ${index} ${'商品説明'.repeat(5)}" [ref=e${index+2}]`).join('\n')+
  '\n  - iframe "Product information" [ref=f1e1]:\n    - table "Product details" [ref=f1e2]:\n      - row "Model Number 9000017248" [ref=f1e3]:\n        - cell "9000017248" [ref=f1e4]';
 const native=(code,text)=>({content:[{type:'text',text:`### Ran Playwright code\n\x60\x60\x60js\n${code}\n\x60\x60\x60\n${text}`} ]});
 const nativeTools=[tools[0],{name:'browser_verify_text_visible',inputSchema:{type:'object',properties:{text:{type:'string'}},required:['text'],additionalProperties:false}}];
 const browserCalls=[],requests=[];let actorTurns=0,sourcePayload;
 const complete=setup(t,async(_url,init)=>{
  const payload=JSON.parse(init.body);requests.push(payload);
  require('@hellotest/platform/backend/src/utils/llmRequestPolicy').assertInputBudget(payload);
  const packet=JSON.parse(payload.messages.filter(message=>message.role==='user').at(-1).content);
  if(payload.tools){
   actorTurns++;
   assert.equal(packet.planner_budget.section_tool_calls.used,actorTurns);
   assert.equal(packet.planner_budget.section_tool_calls.remaining,20-actorTurns);
   assert.equal(packet.planner_budget.max_tools_per_batch,Math.min(6,20-actorTurns));
   if(actorTurns===20)return accepted({done:true});
   return accepted(null,{finish_reason:'tool_calls',message:{content:null,tool_calls:[{id:`verify-${actorTurns}`,type:'function',function:{name:'browser_verify_text_visible',arguments:JSON.stringify({text:`Product information ${actorTurns}`})}}]}});
  }
  sourcePayload=payload;
  assert.deepEqual(JSON.parse(packet.brief).selected_story,selectedStory);
  assert.match(JSON.parse(packet.brief).supplied_context,/Retain the exact model expectation/);
  assert.doesNotMatch(packet.brief,/PRIVATE_BINDING/);
  assert.match(JSON.stringify(packet.current_page_snapshot),/iframe.*Product information/);
  assert.match(JSON.stringify(packet.current_page_snapshot),/Model Number 9000017248/);
  assert.ok(packet.observations.every(item=>!Object.hasOwn(item,'code')));
  assert.ok(packet.observations.filter(item=>item.tool==='browser_verify_text_visible').every(item=>!item.result.content));
  assert.equal(packet.native_emitted_code.split(nativeAssertion).length-1,19);
  assert.doesNotMatch(JSON.stringify(packet.current_page_snapshot),/Ran Playwright code/);
  return accepted({automation_code:finalSource});
 });
 const built=await buildWithUpstreamPlaywright({steps:[authored],startUrl,brief,interactive:true,validate:inspectExecutablePlan,
  parameterBindings:{parameterValues:{'r.product_code':'9000017248'}},redact:value=>value.replaceAll('PRIVATE_BINDING','[configured private binding]'),
  browser:{tools:nativeTools,call:async name=>{browserCalls.push(name);return name==='browser_navigate'?native(goto,nativeSnapshot):native(nativeAssertion,'### Result\nDone\n'+ 'Repeated successful verifier detail. '.repeat(120));},close:async()=>{}},
  complete:({phase,prompt,nativeTools:catalog})=>complete({upstreamPhase:phase,prompt,browserActor:phase==='upstream_browser_actor',nativeTools:catalog})});
 assert.equal(built.updates.length,1);assert.equal(browserCalls.length,20);assert.equal(actorTurns,20);assert.equal(requests.length,21);
 assert.ok(Buffer.byteLength(JSON.stringify(sourcePayload))<96000,'Measure the actual configured HTTP request, including trusted instructions and JSON escaping.');
});
