const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const context = require('../src/utils/llmTraceContext');
function load(file, overrides = {}) {
  const local = createRequire(file), module = { exports: {} };
  new Function('require','module','exports',fs.readFileSync(file,'utf8'))(id => overrides[id] || local(id), module,module.exports);
  return module.exports;
}
function fixture(runtime,overrides={}) {
  const writes = [];
  const capture = load(require.resolve('../src/utils/llmTraceCapture'), { '../obsDb': { pool: { query: async query => { writes.push(query); return {rows:[]}; } } } });
  const client = load(require.resolve('../src/utils/llmHttpClient'), { './llmTraceCapture': capture, ...(runtime?{'./aiFeatureRuntime':runtime}:{}),...overrides });
  return { writes, capture, client };
}
test('deferred native validation still records truncated or empty HTTP200 completions as invalid without replaying', async t => {
  for (const [finish_reason, content, expected] of [['length', '', 'AI_OUTPUT_TRUNCATED'], ['stop', '', 'AI_EMPTY_RESPONSE']]) {
    const f = fixture({ apply: async (init, options) => ({ init, options }), validateResponse: async () => {} }, { '@hellotest/mcp/backend/gateway': { enrichChatRequest: async init => init } });
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => { calls++; return Response.json({ choices: [{ finish_reason, message: { content } }], usage: { prompt_tokens: 100, completion_tokens: 768, total_tokens: 868 } }); });
    await context.run({ project_id: 'project', actor_id: 'author' }, async () => {
      const response = await f.client.fetchLlmWithRetry('https://deferred-trace.test/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'fixture', messages: [{ role: 'user', content: 'PRIVATE_PLANNING_CONTEXT' }] }) }, { operation: 'knowledge.assistant.plan-intent', validateResponse: false, maxAttempts: 1 });
      assert.equal(response.status, 200, 'Native MODEL_* decoding/fallback remains the caller boundary');
    });
    assert.equal(calls, 1);
    const saved = f.writes.at(-1).values;
    assert.equal(saved[1], 'invalid'); assert.equal(saved[3], 200); assert.equal(saved[9], expected);
    assert.equal(saved[6].completion_tokens, 768);
    t.mock.restoreAll();
  }
});
test('synchronous authoring profiles and confirmed stages survive persisted provider trace capture', async () => {
  for (const authoring_profile of ['story-create', 'story-complete', 'case-authoring', 'case-design', 'grooming', 'defect']) {
    const f = fixture(), events = [];
    await context.run({ project_id: 'project', actor_id: 'author', authoring_profile, authoring_stage: 'specialist', authoring_schema_version: 1,
      on_llm_trace: record => events.push(record) }, async () => {
      const trace = await f.capture.begin({ url: 'https://llm.test', init: { body: '{"messages":[{"role":"user","content":"PRIVATE_AUTHORING_CONTEXT"}]}' }, options: {} });
      await f.capture.finish(trace, { response: Response.json({ choices: [{ message: { content: 'Reviewed output' } }] }) });
    });
    for (const metadata of [f.writes[0].values[17], f.writes[1].values[8], ...events]) {
      assert.equal(metadata.authoring_profile, authoring_profile);
      assert.equal(metadata.authoring_stage, 'specialist');
      assert.equal(metadata.authoring_schema_version, 1);
      assert.doesNotMatch(JSON.stringify(metadata), /PRIVATE_AUTHORING_CONTEXT/);
    }
  }
});
test('trace sanitizer redacts secrets and hidden reasoning and bounds payloads without losing JSON structure', () => {
  const f = fixture();
  const result = f.capture.sanitize({ api_key: 'secret', prompt: 'Bearer abcdefghijklmnop', choices:[{message:{reasoning_content:'hidden', content:'Observed result'}}], tool:'{"password":"secret"}', huge:'x'.repeat(150000) });
  const text = JSON.stringify(result.payload);
  assert.doesNotMatch(text, /secret|hidden|abcdefghijklmnop/); assert.match(text,/Observed result/);
  assert.ok(result.truncated); assert.ok(result.redacted); assert.ok(text.length < 97000);
});

test('captured request and draft JSON preserve declared product values while redacting same-digit private fields', () => {
  const f = fixture();
  const draft = { title: 'Search 9000017248', parameter_values: { product_code: '9000017248' },
    steps: [{ action: 'Type 9000017248', expected_result: 'Model 9000017248 appears' }],
    customer_phone: '9000017248', password_confirmation: '9000017248', phone: '9876543210' };
  const result = f.capture.sanitize({ messages: [{ role: 'user', content: JSON.stringify(draft) }] });
  const captured = JSON.parse(result.payload.messages[0].content);
  assert.equal(captured.parameter_values.product_code, '9000017248');
  assert.equal(captured.title, 'Search 9000017248');
  assert.equal(captured.steps[0].action, 'Type 9000017248');
  assert.doesNotMatch(captured.customer_phone + captured.password_confirmation + captured.phone, /9000017248|9876543210/);
});

test('retained calls identify the configuration actually used before and after a prompt publication',async()=>{
 const f=fixture();
 const configurations=[{configuration_source:'legacy_override',configuration_version:0,configuration_hash:'a'.repeat(64)},
  {configuration_source:'published',configuration_version:1,configuration_hash:'b'.repeat(64)}];
 await context.run({project_id:'project',actor_id:'actor'},async()=>{
  for(const traceContext of configurations){
   const trace=await f.capture.begin({url:'https://llm.test',init:{body:JSON.stringify({model:'fixture',messages:[{role:'user',content:'PRIVATE_STORY'}]})},options:{traceContext}});
   await f.capture.finish(trace,{response:Response.json({choices:[{message:{content:'Draft'}}]})});
  }
 });
 for(const [index,expected] of configurations.entries())for(const metadata of [f.writes[index*2].values[17],f.writes[index*2+1].values[8]]){
  for(const [key,value] of Object.entries(expected))assert.equal(metadata[key],value);
  assert.doesNotMatch(JSON.stringify(metadata),/PRIVATE_STORY|messages/);
 }
});

test('deadline expiry before fetch is captured as nondispatched even when trace logging consumes the budget',async t=>{
 for(const expireAt of ['context','trace']){
  let now=1_000_000,fetches=0;const events=[];
  t.mock.method(Date,'now',()=>now);
  t.mock.method(globalThis,'fetch',async()=>{fetches++;assert.fail('an expired model request must not reach fetch');});
  const f=fixture({apply:async(init,options)=>({init,options})},{'@hellotest/mcp/backend/gateway':{enrichChatRequest:async init=>{if(expireAt==='context')now+=1001;return init;}}});
  await context.run({project_id:'p',session_id:'activity',on_llm_trace:record=>{events.push(record);if(expireAt==='trace'&&record.status==='running')now+=1001;}},async()=>{
   await assert.rejects(f.client.fetchLlmWithRetry('https://llm.test/chat/completions',{method:'POST',body:JSON.stringify({model:'fixture',messages:[{role:'user',content:'Review'}]})},{timeoutMs:1000}),{code:'DEADLINE_EXCEEDED'});
  });
  assert.equal(fetches,0);assert.equal(f.writes.length,2);assert.equal(f.writes[1].values[9],'DEADLINE_EXCEEDED');assert.equal(f.writes[1].values[8].request_stage,'provider_preflight');assert.deepEqual(events.map(event=>event.status),['running','failed']);assert.ok(events.every(event=>!event.dispatched));
  t.mock.restoreAll();
 }
});

test('provider dispatch notification occurs only when the transport actually calls fetch',async t=>{
 const events=[];let fetches=0;
 const f=fixture({apply:async(init,options)=>({init,options}),validateResponse:async()=>{}});
 t.mock.method(globalThis,'fetch',async()=>{fetches++;return Response.json({choices:[{message:{content:'Response'}}]});});
 await context.run({project_id:'p',on_llm_trace:record=>events.push(record)},async()=>{
  const response=await f.client.fetchLlmWithRetry('https://trace-dispatch.test/chat/completions',{method:'POST',body:JSON.stringify({model:'fixture',messages:[{role:'user',content:'Review'}]})},{mcpContextHandled:{evidence_count:0},validateResponse:false,maxAttempts:1});assert.equal(response.status,200);
 });
 assert.equal(fetches,1);assert.deepEqual(events.map(event=>[event.stage,event.status,event.dispatched]),[['provider_preflight','running',false],['provider_dispatch','running',true],['provider_dispatch','succeeded',true]]);assert.equal(f.writes[1].values[8].request_stage,'provider_dispatch');
});

test('trace redacts URL credentials, query signatures and key/value headers, including encoded tool bodies',()=>{
 const f=fixture();const result=f.capture.sanitize({url:'https://app.test/live?session=safe&token=PRIVATE_TOKEN&x-amz-signature=PRIVATE_SIGNATURE',viewer:'https://runner.test/live?run_id=safe&view_token=PRIVATE_VIEW_GRANT',view_token:'PRIVATE_VIEW_FIELD',headers:[{key:'X-API-Key',value:'PRIVATE_KEY'},{name:'Cookie',value:'PRIVATE_COOKIE'},{key:'Accept',value:'application/json'}],tool:JSON.stringify({token:'PRIVATE_BODY',view_token:'PRIVATE_VIEW_TOOL',url:'https://app.test?access_token=PRIVATE_ACCESS'})});
 const text=JSON.stringify(result.payload);assert.doesNotMatch(text,/PRIVATE_/);assert.match(text,/session=safe/);assert.match(text,/application\/json/);assert.equal(result.redacted,true);
});

test('activity trace notifications correlate the actual request and response without copying payloads',async()=>{
 const f=fixture(),events=[];
 await context.run({project_id:'p',actor_id:'u',session_id:'activity',completion_attempt:2,on_llm_trace:record=>events.push(record)},async()=>{
  const trace=await f.capture.begin({url:'https://llm.test',init:{body:JSON.stringify({model:'configured',messages:[{role:'user',content:'PRIVATE_TASK_BODY'}]})},options:{featureKey:'ai.agentic.automation-engineer'}});
  await f.capture.finish(trace,{response:Response.json({choices:[{message:{content:'PRIVATE_RESPONSE_BODY'}}]})});
  assert.equal(f.writes[0].values[7],'activity');assert.equal(events.length,2);assert.equal(events[0].trace_id,trace.id);assert.equal(events[1].call_id,trace.id);
  assert.deepEqual(events.map(event=>event.status),['running','succeeded']);assert.ok(events.every(event=>event.dispatched&&event.completion_attempt===2));assert.doesNotMatch(JSON.stringify(events),/PRIVATE_|messages|choices/);
 });
});

test('generation correlation retains only bounded identity and shared case-attempt metadata',async()=>{
 const f=fixture();
 await context.run({project_id:'p',actor_id:'u',session_id:'activity',test_case_id:'case-a',completion_attempt:2,generation_scope:'case_attempt',generation_section_ids:['section-a','section-a','section-b']},async()=>{
  const trace=await f.capture.begin({url:'https://llm.test',init:{body:JSON.stringify({model:'fixture',messages:[{role:'user',content:'PRIVATE_PROMPT'}]})},options:{}});
  const capture=f.writes[0].values[17];assert.equal(capture.test_case_id,'case-a');assert.equal(capture.completion_attempt,2);assert.equal(capture.generation_scope,'case_attempt');assert.deepEqual(capture.generation_section_ids,['section-a','section-b']);assert.equal(capture.generation_section_count,2);assert.doesNotMatch(JSON.stringify(capture),/PRIVATE_PROMPT|messages/);
  await f.capture.finish(trace,{response:Response.json({choices:[{message:{content:'Saved'}}]})});assert.deepEqual(f.writes[1].values[8].generation_section_ids,['section-a','section-b']);
 });
});

test('sequential model calls retain their section and local retry without exposing prompt data',async()=>{
 const f=fixture();
 await context.run({project_id:'p',actor_id:'u',session_id:'activity',test_case_id:'case-a',completion_attempt:4,section_attempt:2,generation_scope:'section_attempt',generation_section_ids:['section-b']},async()=>{
  const trace=await f.capture.begin({url:'https://llm.test',init:{body:JSON.stringify({model:'fixture',messages:[{role:'user',content:'PRIVATE_STEP_DATA'}]})},options:{}});
  const capture=f.writes[0].values[17];assert.equal(capture.generation_scope,'section_attempt');assert.equal(capture.section_attempt,2);assert.equal(capture.completion_attempt,4);assert.deepEqual(capture.generation_section_ids,['section-b']);assert.doesNotMatch(JSON.stringify(capture),/PRIVATE_STEP_DATA|messages/);
  await f.capture.finish(trace,{response:Response.json({choices:[{message:{content:'Saved'}}]})});
 });
});

for(const generation_scope of ['upstream_browser_actor','upstream_source','upstream_instruction_mapping','upstream_api_source'])test(`${generation_scope} retains the exact host case/section identity in persisted captures and activity notifications`,async()=>{
 const f=fixture(),events=[];
 await context.run({project_id:'project',actor_id:'actor',session_id:'native-build',test_case_id:'case',generation_scope,generation_section_ids:['section-14','section-14'],section_attempt:2,on_llm_trace:record=>events.push(record)},async()=>{
  const trace=await f.capture.begin({url:'https://llm.test',init:{body:JSON.stringify({model:'configured',messages:[{role:'user',content:'PRIVATE_NATIVE_OBSERVATION'}]})},options:{}});
  await f.capture.finish(trace,{response:Response.json({choices:[{message:{content:'PRIVATE_NATIVE_SOURCE'}}]})});
 });
 for(const metadata of [f.writes[0].values[17],f.writes[1].values[8],...events]){
  assert.equal(metadata.test_case_id,'case');assert.equal(metadata.generation_scope,generation_scope);assert.deepEqual(metadata.generation_section_ids,['section-14']);assert.equal(metadata.generation_section_count,1);assert.equal(metadata.section_attempt,2);
  assert.doesNotMatch(JSON.stringify(metadata),/PRIVATE_NATIVE_|messages|choices/);
 }
});

test('a native workflow draft retains its model phase and section inside the authorized trace',async()=>{
 const f=fixture(),events=[];
 const scope={project_id:'project',actor_id:'actor',run_id:'sprint-run',node_id:'automation-engineer',
  workflow_case_draft_id:'case-draft-14',generation_scope:'upstream_source',generation_section_ids:['section-14'],
  on_llm_trace:record=>events.push(record)};
 await context.run(scope,async()=>{
  const trace=await f.capture.begin({url:'https://llm.test',init:{body:'{"messages":[{"role":"user","content":"PRIVATE_DRAFT_STEPS"}]}'},options:{}});
  await f.capture.finish(trace,{response:Response.json({choices:[{message:{content:'Saved'}}]})});
 });
 assert.deepEqual(f.writes[0].values.slice(5,7),['sprint-run','automation-engineer']);
 for(const capture of [f.writes[0].values[17],f.writes[1].values[8]]){
  assert.equal(capture.workflow_case_draft_id,'case-draft-14');
  assert.equal(capture.test_case_id,undefined);
  assert.equal(capture.generation_scope,'upstream_source');
  assert.deepEqual(capture.generation_section_ids,['section-14']);
  assert.doesNotMatch(JSON.stringify(capture),/PRIVATE_DRAFT_STEPS|messages/);
 }
 assert.equal(events.length,2);
 assert.ok(events.every(event=>event.workflow_case_draft_id===undefined));
});

test('incomplete workflow scope and model payload fields cannot authorize draft trace correlation',async()=>{
 const valid={project_id:'project',actor_id:'actor',run_id:'sprint-run',node_id:'automation-engineer',
  workflow_case_draft_id:'case-draft-14',generation_scope:'upstream_source',generation_section_ids:['section-14']};
 for(const missing of ['project_id','actor_id','run_id','node_id','workflow_case_draft_id']){
  const f=fixture();
  await context.run({...valid,[missing]:undefined},()=>f.capture.begin({
   url:'https://llm.test',init:{body:JSON.stringify(valid)},options:{}
  }));
  const capture=f.writes[0].values[17];
  assert.equal(capture.workflow_case_draft_id,undefined);
  assert.equal(capture.generation_scope,undefined);
  assert.equal(capture.generation_section_ids,undefined);
 }
});

test('native trace correlation remains bounded and cannot be supplied by model payload text or an unscoped section',async()=>{
 for(const scoped of [{generation_scope:'upstream_source'},{test_case_id:'case',generation_scope:'invented_source_scope'},{test_case_id:'x'.repeat(201),generation_scope:'upstream_source'}]){
  const f=fixture();
  await context.run({project_id:'project',...scoped,generation_section_ids:['unscoped-section']},async()=>{
   await f.capture.begin({url:'https://llm.test',init:{body:JSON.stringify({generation_scope:'upstream_source',test_case_id:'spoofed-case',generation_section_ids:['spoofed-section'],messages:[{role:'user',content:'Generation scope upstream_source section spoofed-section'}]})},options:{}});
  });
  const metadata=f.writes[0].values[17];assert.equal(metadata.generation_scope,undefined);assert.equal(metadata.generation_section_ids,undefined);
 }
 const f=fixture(),ids=Array.from({length:501},(_,index)=>`section-${index}`);
 await context.run({project_id:'project',test_case_id:'case',generation_scope:'upstream_source',generation_section_ids:[...ids,'x'.repeat(201),null,'section-0'],section_attempt:4},()=>f.capture.begin({url:'https://llm.test',init:{body:'{}'},options:{}}));
 const metadata=f.writes[0].values[17];assert.deepEqual(metadata.generation_section_ids,ids.slice(0,500));assert.equal(metadata.generation_section_count,501);assert.equal(metadata.generation_section_ids_truncated,true);assert.equal(metadata.section_attempt,undefined);
});

test('manual flow planning keeps its own trace scope without attributing it to a generated section',async()=>{
 const f=fixture();
 await context.run({project_id:'p',actor_id:'u',session_id:'activity',test_case_id:'case-a',completion_attempt:1,generation_scope:'flow_plan',generation_section_ids:[]},async()=>{
  const trace=await f.capture.begin({url:'https://llm.test',init:{body:JSON.stringify({model:'fixture',messages:[{role:'user',content:'PRIVATE_FLOW_BRIEF'}]})},options:{}});
  const capture=f.writes[0].values[17];assert.equal(capture.generation_scope,'flow_plan');assert.deepEqual(capture.generation_section_ids,[]);assert.equal(capture.generation_section_count,0);assert.doesNotMatch(JSON.stringify(capture),/PRIVATE_FLOW_BRIEF|messages/);
  await f.capture.finish(trace,{response:Response.json({choices:[{message:{content:'Draft flow'}}]})});
 });
});

test('outcome review and metadata completion retain distinct persisted and activity scopes without copying task bodies',async()=>{
 for(const generation_scope of ['section_semantic_review','case_metadata']){
  const f=fixture(),events=[];
  const sectionIds=generation_scope==='section_semantic_review'?['section-b']:[];
  await context.run({project_id:'p',actor_id:'u',session_id:'activity',test_case_id:'case-a',completion_attempt:4,section_attempt:2,generation_scope,generation_section_ids:sectionIds,on_llm_trace:record=>events.push(record)},async()=>{
   const trace=await f.capture.begin({url:'https://llm.test',init:{body:JSON.stringify({model:'fixture',messages:[{role:'user',content:'PRIVATE_REVIEW_REQUIREMENTS'}]})},options:{}});
   await f.capture.finish(trace,{response:Response.json({choices:[{message:{content:'PRIVATE_REVIEW_RESPONSE'}}]})});
   for(const capture of [f.writes[0].values[17],f.writes[1].values[8]]){
    assert.equal(capture.generation_scope,generation_scope);assert.deepEqual(capture.generation_section_ids,sectionIds);
    assert.equal(capture.generation_section_count,sectionIds.length);
    assert.equal(capture.section_attempt,generation_scope==='section_semantic_review'?2:undefined);
   }
   assert.equal(events.length,2);
   assert.ok(events.every(event=>event.generation_scope===generation_scope&&event.completion_attempt===4&&event.test_case_id==='case-a'));
   assert.deepEqual(events[0].generation_section_ids,sectionIds);
   assert.doesNotMatch(JSON.stringify(events),/PRIVATE_|messages|choices/);
  });
 }
});

test('missing configured instructions are traced as non-dispatched failures and never sent or retried',async t=>{
 const failure=Object.assign(new Error('Missing template'),{code:'AI_INSTRUCTION_MISSING',nonRetryable:true});
 const f=fixture({apply:async()=>{throw failure;}}),events=[];
 t.mock.method(globalThis,'fetch',async()=>{assert.fail('configuration errors must not dispatch a provider request');});
 await context.run({project_id:'p',session_id:'activity',on_llm_trace:record=>events.push(record)},async()=>{
  await assert.rejects(f.client.fetchLlmWithRetry('https://llm.test',{method:'POST',body:'{}'},{featureKey:'ai.agentic.automation-engineer'}),error=>error===failure);
 });
 assert.equal(f.writes.length,2);assert.equal(f.writes[1].values[9],'AI_INSTRUCTION_MISSING');assert.deepEqual(events.map(event=>event.status),['running','failed']);assert.ok(events.every(event=>event.stage==='configuration_preflight'&&!event.dispatched));
});

test('a failed activity event sink cannot discard the provider response or central trace',async()=>{
 const f=fixture();await context.run({project_id:'p',on_llm_trace:async()=>{throw new Error('event sink unavailable');}},async()=>{
  const trace=await f.capture.begin({url:'https://llm.test',init:{body:'{}'},options:{}});
  const response=Response.json({choices:[{message:{content:'Saved model response'}}]});await f.capture.finish(trace,{response});assert.match(await response.text(),/Saved model response/);assert.equal(f.writes.length,2);
 });
});
test('concurrent call scopes remain isolated and integration selection supplies background project identity', async () => {
  const integration = {};
  context.bindIntegration(integration, {projectId:'background',userId:'worker-user',usageKey:'story.generate'});
  assert.equal(context.current(integration).project_id,'background');
  const results = await Promise.all(['a','b'].map(project => context.run({project_id:project,run_id:`run-${project}`}, async () => { await new Promise(resolve => setTimeout(resolve,project==='a'?8:1)); return context.current(); })));
  assert.deepEqual(results.map(row=>row.project_id),['a','b']); assert.deepEqual(results.map(row=>row.run_id),['run-a','run-b']);
  assert.equal(context.current().run_id,undefined);
});
test('capture preserves the readable provider response, usage and workflow node correlation', async () => {
  const f=fixture();
  await context.run({project_id:'p',actor_id:'u',run_id:'r',node_id:'n'}, async()=>{
    const trace=await f.capture.begin({url:'https://user:password@model.example.test/v1?key=secret',init:{body:JSON.stringify({model:'requested',messages:[{role:'user',content:'Review'}]})},options:{operation:'agent.review'}});
    const response=new Response(JSON.stringify({model:'effective',usage:{total_tokens:12},choices:[{message:{content:'Review result'}}]}));
    await f.capture.finish(trace,{response});
    assert.equal((await response.json()).model,'effective'); assert.equal(response.headers.get('x-hellotest-llm-trace-id'),trace.id);
    assert.equal(f.writes[0].values[5],'r');assert.equal(f.writes[0].values[6],'n');assert.equal(f.writes[0].values[12],'https://model.example.test');
    assert.equal(f.writes[1].values[1],'succeeded');assert.deepEqual(f.writes[1].values[6],{total_tokens:12});
  });
});
test('invalid and missing responses retain explicit failures, not fabricated usage', async()=>{
  const f=fixture();
  await context.run({project_id:'p'},async()=>{
    const trace=await f.capture.begin({url:'https://llm.test',init:{body:'{}'},options:{}});
    await f.capture.finish(trace,{error:Object.assign(new Error('credential detail must not be stored'),{code:'TIMEOUT'})});
    assert.equal(f.writes[1].values[1],'failed');assert.equal(f.writes[1].values[6],null);assert.equal(f.writes[1].values[9],'TIMEOUT');
    assert.doesNotMatch(JSON.stringify(f.writes),/credential detail/);
  });
});

test('failure traces retain only a whitelisted nested transport code without raw diagnostics or request credentials',async()=>{
  for(const [code,expected] of [['ECONNRESET','ECONNRESET'],['EAI_AGAIN','EAI_AGAIN'],['https://private.test/?token=PRIVATE_NETWORK',undefined]]){
    const f=fixture();
    await context.run({project_id:'p'},async()=>{
      const trace=await f.capture.begin({url:'https://llm.test',init:{body:'{}'},options:{}});
      const cause=Object.assign(new Error('PRIVATE_DIAGNOSTIC password=PRIVATE_CREDENTIAL'),{code,address:'PRIVATE_HOST'});
      const error=Object.assign(new Error('PRIVATE_OUTER_MESSAGE'),{code:'DEPENDENCY_NETWORK_ERROR',cause:new TypeError('fetch failed',{cause})});
      await f.capture.finish(trace,{error,attempts:3});
      assert.equal(f.writes[1].values[8].transport_error_code,expected);
      assert.equal(f.writes[1].values[10],3);
      assert.doesNotMatch(JSON.stringify(f.writes),/PRIVATE_|private\.test|address|fetch failed/);
    });
  }
});

test('provider token counts and cached subset reach trace and activity without double counting or payload copies',async()=>{
 for(const details of [{prompt_tokens:100,completion_tokens:7,prompt_tokens_details:{cached_tokens:40}},{input_tokens:100,output_tokens:7,input_tokens_details:{cached_tokens:40}}]){
  const f=fixture(),events=[];
  await context.run({project_id:'p',on_llm_trace:record=>events.push(record)},async()=>{
   const trace=await f.capture.begin({url:'https://llm.test',init:{body:'{}'},options:{}});
   const response=Response.json({usage:details,choices:[{message:{content:'PRIVATE_RESPONSE_BODY'}}]});
   await f.capture.finish(trace,{response});
   const usage=f.writes[1].values[6];assert.equal(usage.total_tokens,107);assert.equal(usage.cached_input_tokens,40);
   assert.deepEqual(events.at(-1).usage,usage);assert.doesNotMatch(JSON.stringify(events),/PRIVATE_RESPONSE_BODY|choices/);
   assert.equal((await response.json()).choices[0].message.content,'PRIVATE_RESPONSE_BODY');
  });
 }
});

test('missing or invalid reported cache usage never becomes a token estimate',async()=>{
 for(const invalid of [-1,1.5,101,'40',Number.MAX_SAFE_INTEGER+1]){
  const f=fixture();await context.run({project_id:'p'},async()=>{
   const trace=await f.capture.begin({url:'https://llm.test',init:{body:'{}'},options:{}});
   await f.capture.finish(trace,{response:Response.json({usage:{prompt_tokens:100,completion_tokens:7,prompt_tokens_details:{cached_tokens:invalid}}})});
   assert.deepEqual(f.writes[1].values[6],{prompt_tokens:100,completion_tokens:7,total_tokens:107});
  });
 }
 const f=fixture(),events=[];await context.run({project_id:'p',on_llm_trace:record=>events.push(record)},async()=>{
  const trace=await f.capture.begin({url:'https://llm.test',init:{body:'{}'},options:{}});
  await f.capture.finish(trace,{response:Response.json({usage:{prompt_tokens_details:{cached_tokens:40},cache_read_input_tokens:40}})});
  assert.equal(f.writes[1].values[6],null);assert.equal(events.at(-1).usage,null);
 });
});

test('instance-scoped calls reach the model with a context gap and never invent a project scope',async t=>{
 const f=fixture({apply:async(init,options)=>({init,options}),validateResponse:async()=>{}});
 let calls=0;t.mock.method(globalThis,'fetch',async(_url,init)=>{calls++;assert.match(init.body,/missing evidence as a gap/);assert.equal(JSON.parse(init.body).messages.at(-1).content,'Review');return Response.json({choices:[{finish_reason:'stop',message:{content:'Review needs source evidence.'}}]});});
 await context.run({actor_id:'instance-admin',project_id:null},async()=>{
  const response=await f.client.fetchLlmWithRetry('https://provider-fixture.invalid/chat/completions',{method:'POST',body:JSON.stringify({model:'fixture',messages:[{role:'user',content:'Review'}]})},{operation:'unmapped.preflight-fixture',mcpContextPolicy:{mode:'mcp',required:true},maxAttempts:1,validateResponse:false});
  assert.equal(response.status,200);assert.equal(calls,1);assert.equal(f.writes.length,2);assert.equal(f.writes[0].values[1],null);assert.equal(f.writes[0].values[2],'instance-admin');assert.equal(f.writes[0].values[17].scope,'instance');assert.equal(f.writes[0].values[17].mcp_context,'scope_missing');assert.equal(f.writes[1].values[1],'succeeded');
 });
});

test('an explicit empty proposal reports missing evidence without a paid artifact-fill correction',async t=>{
 const definition=require('../../shared/aiFeatureCatalog.json').find(item=>item.id==='ai.test_case.design');
 const f=fixture({apply:async(init,options)=>({init,options,profile:{...definition,config:definition.defaults}}),validateResponse:async()=>{}});
 let calls=0;
 t.mock.method(globalThis,'fetch',async()=>{calls++;return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({testCases:[],gaps:['No acceptance outcome is supplied.']})}}]});});
 await assert.rejects(f.client.fetchLlmWithRetry('https://empty-evidence.invalid/chat/completions',{method:'POST',body:JSON.stringify({model:'fixture',messages:[{role:'user',content:'Use only the supplied evidence.'}]})},{maxAttempts:1}),{code:'AI_NATIVE_CONTRACT_INVALID',empty_artifact_collection:true});
 assert.equal(calls,1);
});

test('an unrelated Sprint success result gets one native correction within the existing call budget', async t => {
  const definition = require('../../shared/aiFeatureCatalog.json').find(item => item.id === 'ai.test_case.design');
  const { createSprintCaseJourney } = require('../../../manual/backend/services/sprintCaseJourney');
  const journey = createSprintCaseJourney({ ref: 'R1', title: 'Approve invoice',
    acceptance_criteria: ['The invoice status is Approved.'], gherkin_scenarios: [] }, 1, 'structured');
  const f = fixture({ apply: async (init, options) => ({ init, options, profile: { ...definition, config: definition.defaults } }), validateResponse: async () => {} });
  const good = { title: 'Approve invoice', description: 'Approve the submitted invoice.', priority: 2, test_case_type: 'functional',
    requirement_refs: ['R1'], parameter_values: {}, story_outcome: { evidence_ref: 'AC1', source_excerpt: 'invoice status is Approved' },
    steps: [{ action: 'Approve the invoice', expected_result: 'The invoice status is Approved.' }] };
  const unrelated = { ...good, steps: [{ action: 'Open Setup', expected_result: 'The operation succeeds.' }] };
  let calls = 0, dispatches = 0;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    calls++;
    if (calls > 1) assert.match(init.body, /finish_with_an_observable_outcome_using_the_cited_business_terms/);
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ testCases: [calls === 1 ? unrelated : good] }) } }] });
  });
  const result = await f.client.fetchLlmWithRetry('https://story-case-fixture.invalid/chat/completions', {
    method: 'POST', body: JSON.stringify({ model: 'fixture', messages: [{ role: 'user', content: 'Draft the selected invoice Story and return JSON.' }] })
  }, { maxAttempts: 1, bufferedProposal: true, validateNativeArtifact: journey.validate, beforeDispatch: () => {
    assert.ok(++dispatches <= 2);
  } });
  assert.deepEqual(JSON.parse((await result.json()).choices[0].message.content), { testCases: [good] });
  assert.equal(calls, 2);
  assert.equal(dispatches, 2);
});
