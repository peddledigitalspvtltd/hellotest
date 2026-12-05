const test=require('node:test');
const assert=require('node:assert/strict');
const {connectUpstreamPlaywright,trustedBrowserContextEvidence}=require("../../backend/lib/upstream/automationUpstreamMcpClient");
const tools=[{name:'browser_fill_form',description:'Fill native form fields',annotations:{readOnlyHint:false},inputSchema:{type:'object',properties:{fields:{type:'array',items:{type:'object',properties:{ref:{type:'string'},value:{type:'string'}}}}},required:['fields'],additionalProperties:false}}];
const nativeResult={content:[{type:'text',text:'### Result\nFilled the form\n### Ran Playwright code\n```js\nawait page.getByRole(\'textbox\', { name: \'Name\' }).fill(\'Ada\');\n```'},{type:'image',mimeType:'image/png',data:'aW1hZ2U='}],isError:false,_meta:{native:'untouched'}};
const integration={base_url:'https://engine.test/',config:{shared_secret:'upstream-testengine-fixture-secret'}};
const initialized=rpc=>({protocolVersion:'2025-03-26',capabilities:{tools:{listChanged:true}},serverInfo:{name:'api',version:'native'},_meta:{hellotest:{provider:'playwright_mcp_upstream',upstream_package:'@playwright/mcp',upstream_version:'0.0.84',assertion_timeout_ms:rpc.params._meta.hellotest.assertion_timeout_ms??10000,navigation_timeout_ms:rpc.params._meta.hellotest.navigation_timeout_ms??30000}}});
function engine(t,{reject,initial=initialized,toolResult=nativeResult,preview,contextReceipt,catalog=tools}={}){
  const calls=[];
  const transport=async(endpoint,init)=>{
    const rpc=init.body?JSON.parse(init.body):null;
    calls.push({endpoint,init,rpc});
    if(init.method==='DELETE')return new Response(null,{status:204});
    const rejected=await reject?.(rpc,init);if(rejected)return rejected;
    if(rpc.method==='notifications/initialized')return new Response(null,{status:202});
    const lifecycle=typeof contextReceipt==='function'?contextReceipt(rpc):contextReceipt;
    return Response.json({jsonrpc:'2.0',id:rpc.id,result:rpc.method==='initialize'?initial(rpc):rpc.method==='tools/list'?(typeof catalog==='function'?catalog(rpc.params):{tools:catalog}):typeof toolResult==='function'?toolResult(rpc):toolResult,...(preview||lifecycle?{_meta:{hellotest:{...(preview?{browser_preview:preview}:{}),...(lifecycle?{browser_context:lifecycle}:{})}}}:{})},{headers:{'mcp-session-id':'native-session','set-cookie':'OTHER=hidden; Path=/, HELLOTEST_ENGINE=worker-1; HttpOnly; Path=/'}});
  };
  t.mock.method(globalThis,'fetch',transport);
  return {calls,transport};
}

const freshContext={schema:'hellotest.browser-context.v1',owned:true,context_mode:'fresh_isolated',initial_storage_empty:true,storage_state_loaded:false,created_before_navigation:true};

test('native discovery retains every tool in paginated catalogs and refuses duplicate contracts or a repeating cursor',async t=>{
  const snapshot={name:'browser_snapshot',inputSchema:{type:'object'}};
  const ready=engine(t,{catalog:params=>params?{tools:[snapshot]}:{tools,nextCursor:'page-2'}});
  const browser=await connectUpstreamPlaywright({integration,startUrl:'https://application.test/'});
  assert.deepEqual(browser.tools,[...tools,snapshot]);
  assert.deepEqual(ready.calls.filter(call=>call.rpc?.method==='tools/list').map(call=>call.rpc.params),[undefined,{cursor:'page-2'}]);
  await browser.close();
  for(const catalog of [params=>params?{tools}:{tools,nextCursor:'page-2'},()=>({tools:[],nextCursor:'repeated'})]){
    const fixture=engine(t,{catalog});
    await assert.rejects(connectUpstreamPlaywright({integration,startUrl:'https://application.test/'}),{code:'AUTOMATION_UPSTREAM_MCP_UNSUPPORTED'});
    assert.equal(fixture.calls.at(-1).init.method,'DELETE');
    assert.equal(fixture.calls.some(call=>call.rpc?.method==='tools/call'),false);
  }
});

test('workflow preview retries a transient native handshake once before any application or model work',async t=>{
  const {connectPreviewBrowser}=require('../../backend/lib/upstream/automationPreviewBrowser');
  let initializations=0,checks=0;
  const f=engine(t,{reject:rpc=>rpc.method==='initialize'&&++initializations===1?new Response(null,{status:503}):null});
  const events=[];
  const browser=await connectPreviewBrowser({integration,startUrl:'https://application.test/'},{retryStartup:true,
    onProgress:async event=>events.push(event),beforeConnect:async()=>{checks++;}});
  assert.equal(initializations,2);
  assert.equal(checks,2);
  assert.equal(events[0]?.phase,'automation.agent.browser.startup_retry');
  assert.equal(f.calls.some(call=>call.rpc?.method==='tools/call'),false);
  await browser.close();
});

test('gateway recovery waits across health checks without replaying any browser action', async t => {
  const {connectPreviewBrowser}=require('../../backend/lib/upstream/automationPreviewBrowser');
  let initializations=0;
  const fixture=engine(t,{reject:rpc=>rpc.method==='initialize'&&++initializations<4?new Response(null,{status:503}):null});
  const waits=[],events=[];
  const browser=await connectPreviewBrowser({integration,startUrl:'https://application.test/'},{retryStartup:true,
    onProgress:async event=>events.push(event),beforeConnect:async()=>{},waitForRetry:async ms=>waits.push(ms)});
  assert.equal(initializations,4);
  assert.deepEqual(waits,[400,3000,8000]);
  assert.deepEqual(events.map(event=>event.details.browser_startup_attempt),[2,3,4]);
  assert.equal(fixture.calls.some(call=>call.rpc?.method==='tools/call'),false);
  await browser.close();
});

test('workflow preview skips reconnect on authorization and cancellation',async t=>{
  const {connectPreviewBrowser}=require('../../backend/lib/upstream/automationPreviewBrowser');
  const auth=engine(t,{reject:()=>new Response(null,{status:401})});
  const beforeConnect=async()=>{};
  await assert.rejects(connectPreviewBrowser({integration,startUrl:'https://application.test/'},{retryStartup:true,beforeConnect,
    onProgress:async()=>assert.fail('A denied handshake may not be retried.')}),{code:'AUTOMATION_BROWSER_ENGINE_AUTHENTICATION_FAILED'});
  assert.equal(auth.calls.length,1);
  const ctl=new AbortController(),busy=engine(t,{reject:()=>new Response(null,{status:503})});
  await assert.rejects(connectPreviewBrowser({integration,startUrl:'https://application.test/',signal:ctl.signal},{retryStartup:true,beforeConnect,
    onProgress:async()=>ctl.abort()}),{name:'AbortError'});
  assert.equal(busy.calls.length,1);
});

test('private Start URLs are reported as policy rejections before any browser or model work', async t => {
  const { connectPreviewBrowser } = require('../../backend/lib/upstream/automationPreviewBrowser');
  for (const status of [200, 400]) await t.test(`HTTP ${status}`, async t => {
    const fixture = engine(t, { reject: rpc => Response.json({ jsonrpc: '2.0', id: rpc.id, error: {
      code: -32602,
      message: status === 200 ? 'This address is private to the Test Engine. Use a connected local session, or ask an administrator to allow this exact hostname.' : 'Internal worker detail',
      ...(status === 400 ? { data: { entry_code: 'INSPECTION_PRIVATE_TARGET' } } : {})
    } }, { status }) });
    await assert.rejects(connectPreviewBrowser({ integration, startUrl: 'http://localhost:8080/login' }, {
      retryStartup: true, requireInspectionTools: true, beforeConnect: async () => {}, onProgress: async () => assert.fail('Private targets cannot be retried.')
    }), error => {
      assert.equal(error.code, 'AUTOMATION_BROWSER_PRIVATE_TARGET');
      assert.equal(error.failure_stage, 'browser_startup');
      assert.equal(error.effect_dispatched, false);
      assert.equal(error.browser_http_status, status);
      assert.doesNotMatch(error.message, /Internal worker detail/);
      return true;
    });
    assert.deepEqual(fixture.calls.map(call => call.rpc?.method), ['initialize']);
  });
});

test('valid native initialization rejections stay distinct from invalid protocol replies', async t => {
  const { connectPreviewBrowser } = require('../../backend/lib/upstream/automationPreviewBrowser');
  for (const [status, rpcCode, entryCode, hostCode] of [
    [503, -32000, 'PLAYWRIGHT_INITIALIZATION_FAILED', 'AUTOMATION_BROWSER_RUNTIME_INITIALIZATION_FAILED'],
    [400, -32602, 'PLAYWRIGHT_INITIALIZATION_INPUT_INVALID', 'AUTOMATION_BROWSER_STARTUP_INPUT_INVALID']
  ]) await t.test(entryCode, async t => {
    const fixture = engine(t, { reject: rpc => Response.json({jsonrpc:'2.0', id:rpc.id,
      error:{code:rpcCode, message:'PRIVATE_WORKER_DETAIL', data:{entry_code:entryCode}}}, {status}) });
    await assert.rejects(connectPreviewBrowser({integration,startUrl:'https://application.test'},{retryStartup:true,
      requireInspectionTools:true,beforeConnect:async()=>{},onProgress:async()=>assert.fail('A classified runtime rejection may not be replayed.')
    }), error => {
      assert.equal(error.code,hostCode);
      assert.equal(error.browser_http_status,status);
      assert.equal(error.failure_stage,'browser_startup');
      assert.equal(error.outcome_unknown,false);
      assert.doesNotMatch(error.message,/PRIVATE_WORKER_DETAIL/);
      return true;
    });
    assert.deepEqual(fixture.calls.map(call=>call.rpc?.method),['initialize']);
  });
});

test('preflight and authoring require the same inspection capabilities and release incompatible sessions', async t => {
  const { connectPreviewBrowser } = require('../../backend/lib/upstream/automationPreviewBrowser');
  const fixture = engine(t);
  await assert.rejects(connectPreviewBrowser({ integration, startUrl: 'https://application.test' }, {
    retryStartup: true, requireInspectionTools: true, beforeConnect: async () => {}, onProgress: async () => assert.fail('Incompatible catalogs cannot be retried.')
  }), { code: 'AUTOMATION_UPSTREAM_MCP_UNSUPPORTED', failure_stage: 'browser_startup', effect_dispatched: false });
  assert.deepEqual(fixture.calls.map(call => call.rpc?.method || call.init.method), ['initialize', 'notifications/initialized', 'tools/list', 'DELETE']);
});

test('trusted initial context evidence is accepted only from completed host tool responses and is not forgeable through browser/tool properties',async t=>{
  engine(t,{contextReceipt:freshContext});
  const browser=await connectUpstreamPlaywright({integration,startUrl:'https://application.test/'});
  assert.equal(trustedBrowserContextEvidence(browser),undefined,'Lazy initialize metadata cannot claim that context creation already occurred.');
  assert.deepEqual(await browser.call('browser_fill_form',{}),nativeResult,'Native tool content stays unchanged.');
  assert.deepEqual(trustedBrowserContextEvidence(browser),{...freshContext,source:'authenticated_native_transport'});
  assert.equal(trustedBrowserContextEvidence({...browser}),undefined);
  assert.equal(trustedBrowserContextEvidence({provider:{browser_context:freshContext}}),undefined);
  await browser.close();assert.equal(trustedBrowserContextEvidence(browser),undefined);
});

test('unknown, attached, preauthenticated or nonempty lifecycle claims never grant a fresh-context receipt',async t=>{
  for(const receipt of [{...freshContext,schema:'external'},{...freshContext,owned:false},{...freshContext,context_mode:'preauthenticated'},
    {...freshContext,initial_storage_empty:false},{...freshContext,storage_state_loaded:true},{...freshContext,created_before_navigation:false}])await t.test(JSON.stringify(receipt),async t=>{
    engine(t,{contextReceipt:receipt});const browser=await connectUpstreamPlaywright({integration,startUrl:'https://application.test/'});
    await browser.call('browser_fill_form',{});assert.equal(trustedBrowserContextEvidence(browser),undefined);await browser.close();
  });
  engine(t,{toolResult:{...nativeResult,_meta:{hellotest:{browser_context:freshContext}}}});
  const browser=await connectUpstreamPlaywright({integration,startUrl:'https://application.test/'});
  await browser.call('browser_fill_form',{});assert.equal(trustedBrowserContextEvidence(browser),undefined,'Native page/tool metadata cannot impersonate host transport provenance.');await browser.close();
});

test('a measured initial fresh fixture plus native guest UI grounds the first section without new tabs, but never satisfies a later reset',async t=>{
  const {buildWithUpstreamPlaywright}=require("../../backend/lib/upstream/automationUpstreamEngineer");
  const {inspectExecutablePlan}=require('../../backend/services/automationReadiness.service');
  const startUrl='https://application.test/',goto=`await page.goto(${JSON.stringify(startUrl)});`;
  const guest='await expect(page.getByRole("link",{name:"Hello, sign in",exact:true})).toBeVisible();';
  const native=code=>({content:[{type:'text',text:`### Ran Playwright code\n\x60\x60\x60js\n${code}\n\x60\x60\x60\n### Snapshot\n- link "Hello, sign in" [ref=e1]`}],isError:false});
  const catalog=[{name:'browser_navigate',inputSchema:{type:'object',properties:{url:{type:'string'}},required:['url']}},
    {name:'browser_verify_element_visible',inputSchema:{type:'object',properties:{role:{type:'string'},accessibleName:{type:'string'}},required:['role','accessibleName']}},
    {name:'browser_snapshot',inputSchema:{type:'object',properties:{}}},
    {name:'browser_tabs',inputSchema:{type:'object',properties:{action:{type:'string'}}}}];
  for(const laterReset of [false,true])await t.test(laterReset?'later reset remains unsupported':'initial fixture is proven',async t=>{
    const f=engine(t,{catalog,contextReceipt:freshContext,toolResult:rpc=>native(rpc.params.name==='browser_navigate'?goto:rpc.params.name==='browser_verify_element_visible'?guest:'')});
    const browser=await connectUpstreamPlaywright({integration,startUrl}),saved=[];let firstTurns=0,sourceCalls=0;
    const initial={id:'initial',step_order:1,step_type:'web',action:'Open a fresh private guest session.',expected_result:'A fresh session starts without prior Amazon sign-in.'};
    const steps=[initial,...(laterReset?[{id:'reset',step_order:2,step_type:'web',action:'Open another private context after the preceding work.',expected_result:'A second fresh session starts.'}]:[])];
    const pending=buildWithUpstreamPlaywright({steps,startUrl,browser,interactive:true,validate:inspectExecutablePlan,onSection:async update=>saved.push(update),complete:async request=>{
      const packet=JSON.parse(request.prompt);
      if(request.phase==='upstream_browser_actor'){
        assert.match(packet.browser_context_contract,/INITIAL/);assert.match(packet.browser_context_contract,/does not prove current guest/);
        assert.equal(packet.context.browser_context.initial_storage_empty,true);
        if(packet.current_section.id==='reset'){
          assert.equal(packet.context.browser_context.applies_to_current_section_setup,false);
          return {blocked_reason:'A later new private context cannot be created by these tools; the initial receipt does not establish a later reset.'};
        }
        assert.equal(packet.context.browser_context.applies_to_current_section_setup,true);
        if(++firstTurns===1)return {tool:{name:'browser_verify_element_visible',arguments:{role:'link',accessibleName:'Hello, sign in'}}};
        assert.equal(packet.latest_observation.tool,'browser_verify_element_visible');return {done:true};
      }
      sourceCalls++;
      if(request.step.id==='reset'){assert.equal(packet.authoring_only,true);return {input_required:{reason:'The runtime cannot create a later private context.',required_context:['Supported later-context fixture'],required_parameters:[]}};}
      assert.equal(packet.task_context.browser_context.applies_to_current_section_setup,true);
      assert.match(packet.task,/never assert cookies remain empty after loading/);
      return {automation_code:goto+'\n'+guest};
    }});
    if(laterReset)await assert.rejects(pending,error=>error.code==='AUTOMATION_DEPENDENCY_MISSING'&&error.saved_sections===1);
    else{const result=await pending;assert.equal(result.browser_evidence.context_lifecycle.initial_storage_empty,true);}
    assert.equal(saved.length,1);assert.equal(firstTurns,2);assert.equal(sourceCalls,laterReset?2:1);
    assert.equal(f.calls.filter(call=>call.rpc?.method==='tools/call'&&call.rpc.params.name==='browser_tabs').length,0);
    assert.match(saved[0].automation_code,/Hello, sign in/);assert.doesNotMatch(saved[0].automation_code,/expect\(true\)|newContext|clearCookies/);
  });
});

test('upstream client keeps exact native tool schemas and results, protected initialization, session affinity and cleanup',async t=>{
  const f=engine(t),secrets={password:'PRIVATE-wire-only-value'};
  const browser=await connectUpstreamPlaywright({integration,startUrl:'https://application.test/login',buildId:'build:reviewed',secrets});
  assert.deepEqual(browser.tools,tools);
  const args={fields:[{ref:'native-ref',value:'password'}]};
  assert.deepEqual(await browser.call('browser_fill_form',args),nativeResult);
  await browser.close();await browser.close();
  assert.deepEqual(f.calls.map(call=>call.rpc?.method||call.init.method),['initialize','notifications/initialized','tools/list','tools/call','DELETE']);
  for(const call of f.calls){
    assert.equal(call.endpoint,'https://engine.test/api/v1/automation/playwright-mcp');assert.equal(call.init.redirect,'error');
    assert.equal(call.init.headers['x-hellotest-testengine-secret'],integration.config.shared_secret);
  }
  for(const call of f.calls.slice(1)){assert.equal(call.init.headers['mcp-session-id'],'native-session');assert.equal(call.init.headers.cookie,'HELLOTEST_ENGINE=worker-1');}
  assert.deepEqual(f.calls[0].rpc.params._meta.hellotest,{start_url:'https://application.test/login',build_id:'build:reviewed',secrets});
  assert.deepEqual(f.calls[3].rpc.params,{name:'browser_fill_form',arguments:args});
  assert.doesNotMatch(JSON.stringify(browser),/PRIVATE-wire-only-value/);
  await assert.rejects(browser.call('browser_fill_form',args),{code:'AUTOMATION_UPSTREAM_MCP_CLOSED'});
});

test('case UI preview is explicitly opted in, isolated from the native model result and sanitized before its protected callback',async t=>{
  const image=Buffer.from([255,216,255,1,2,3]).toString('base64');
  const preview={tool:'browser_fill_form',url:'https://application.test/login?token=hidden',observed_at:'2026-11-09T12:00:00.000Z',
    content:[{type:'image',mimeType:'image/jpeg',data:image}],untrusted_field:'not forwarded'};
  const f=engine(t,{preview}),received=[];
  const browser=await connectUpstreamPlaywright({integration,startUrl:'https://application.test/',capturePreview:true,onPreview:value=>received.push(value)});
  assert.equal(f.calls[0].rpc.params._meta.hellotest.capture_preview,true);
  assert.deepEqual(await browser.call('browser_fill_form',{}),nativeResult,'model tool content is untouched');
  assert.deepEqual(received,[{tool:preview.tool,url:'https://application.test/login',observed_at:preview.observed_at,content:preview.content}]);
  await browser.close();
  const disabled=[];
  const headless=await connectUpstreamPlaywright({integration,startUrl:'https://application.test/',onPreview:value=>disabled.push(value)});
  await headless.call('browser_fill_form',{});await headless.close();
  assert.equal(disabled.length,0,'workflow/default browser never opts into UI pixels');
  assert.equal(f.calls.filter(call=>call.rpc?.method==='initialize').at(-1).rpc.params._meta.hellotest.capture_preview,undefined);
});

test('invalid, mismatched and error-result UI previews never reach the case callback',async t=>{
  for(const kind of ['invalid-image','wrong-tool','native-error'])await t.test(kind,async t=>{
    const preview={tool:kind==='wrong-tool'?'browser_type':'browser_fill_form',content:[{type:'image',mimeType:'image/jpeg',data:kind==='invalid-image'?'aW52YWxpZA==':Buffer.from([255,216,255,1]).toString('base64')}]};
    engine(t,{preview,...(kind==='native-error'?{toolResult:{...nativeResult,isError:true}}:{})});
    let count=0;
    const browser=await connectUpstreamPlaywright({integration,startUrl:'https://application.test/',capturePreview:true,onPreview:()=>count++});
    await browser.call('browser_fill_form',{});await browser.close();
    assert.equal(count,0);
  });
});

test('optional UI callback failure preserves confirmed native results while revoked authority still stops the call without replay',async t=>{
  const preview={tool:'browser_fill_form',content:[{type:'image',mimeType:'image/jpeg',data:Buffer.from([255,216,255,1]).toString('base64')}]};
  for(const kind of ['optional-store','permission','abort','lease'])await t.test(kind,async t=>{
    const f=engine(t,{preview}),diagnostics=require("../../backend/lib/build/automationProgressDiagnostics");
    const report=t.mock.method(diagnostics,'reportDiagnosticFailure',()=>{});
    const error=kind==='permission'?Object.assign(new Error('Access revoked'),{statusCode:403}):kind==='abort'?Object.assign(new Error('Cancelled'),{name:'AbortError'}):kind==='lease'?Object.assign(new Error('Lease lost'),{code:'BATCH_LEASE_LOST'}):new Error('Optional UI unavailable');
    const browser=await connectUpstreamPlaywright({integration,startUrl:'https://application.test/',capturePreview:true,onPreview:()=>{throw error;}});
    if(kind==='optional-store'){
      assert.deepEqual(await browser.call('browser_fill_form',{}),nativeResult);
      assert.equal(report.mock.callCount(),1);
    }else await assert.rejects(browser.call('browser_fill_form',{}),candidate=>candidate===error);
    await browser.close();
    assert.equal(f.calls.filter(call=>call.rpc?.method==='tools/call').length,1);
  });
});

test('upstream provider and timeout acknowledgement reject old or incompatible bridges before tool dispatch',async t=>{
  for(const kind of ['legacy','wrong-package','timeout'])await t.test(kind,async t=>{
    const f=engine(t,{initial:rpc=>{const result=initialized(rpc);if(kind==='legacy')delete result._meta;else if(kind==='wrong-package')result._meta.hellotest.upstream_package='custom';else result._meta.hellotest.navigation_timeout_ms=30000;return result;}});
    await assert.rejects(connectUpstreamPlaywright({integration:{...integration,config:{...integration.config,navigation_timeout_ms:90000}},startUrl:'https://application.test/'}),{code:'AUTOMATION_UPSTREAM_MCP_UNSUPPORTED',nonRetryable:true});
    assert.deepEqual(f.calls.map(call=>call.rpc?.method||call.init.method),['initialize','DELETE']);
  });
});

test('upstream HTTP authentication failures do not decode or expose the engine response',async t=>{
  const f=engine(t,{reject:rpc=>rpc.method==='initialize'?new Response('<html>PRIVATE rejected credentials</html>',{status:401}):null});
  await assert.rejects(connectUpstreamPlaywright({integration,startUrl:'https://application.test/'}),error=>{
    assert.equal(error.code,'AUTOMATION_BROWSER_ENGINE_AUTHENTICATION_FAILED');assert.equal(error.statusCode,401);assert.equal(error.retry_safe,false);assert.doesNotMatch(error.message,/PRIVATE|html/);return true;
  });
  assert.equal(f.calls.length,1);
});

test('native tool errors remain exact results while invalid RPC, oversized bodies and lost acknowledgements never replay tools',async t=>{
  for(const kind of ['native-error','wrong-id','rpc-error','oversized','network'])await t.test(kind,async t=>{
    const errorResult={...nativeResult,isError:true};
    const f=engine(t,{toolResult:errorResult,reject:rpc=>{
      if(rpc.method!=='tools/call')return null;
      if(kind==='wrong-id')return Response.json({jsonrpc:'2.0',id:'other',result:nativeResult});
      if(kind==='rpc-error')return Response.json({jsonrpc:'2.0',id:rpc.id,error:{code:-32602,message:'PRIVATE invalid arguments'}});
      if(kind==='oversized')return new Response('ignored',{headers:{'content-length':String(2*1024*1024+1)}});
      if(kind==='network')throw Object.assign(new Error('PRIVATE broken host'),{code:'ECONNRESET'});
      return null;
    }});
    const browser=await connectUpstreamPlaywright({integration,startUrl:'https://application.test/'});
    try{
      if(kind==='native-error')assert.deepEqual(await browser.call('browser_fill_form',{}),errorResult);
      else await assert.rejects(browser.call('browser_fill_form',{}),error=>{assert.doesNotMatch(error.message,/PRIVATE/);assert.ok(error.code);return true;});
    }finally{await browser.close();}
    assert.equal(f.calls.filter(call=>call.rpc?.method==='tools/call').length,1);
    assert.equal(f.calls.filter(call=>call.rpc?.method==='initialize').length,1);
  });
});

test('cancellation, elapsed build deadlines and bounded transport timeouts cannot dispatch replacement actions',async t=>{
  const controller=new AbortController();let dispatched;
  const started=new Promise(resolve=>{dispatched=resolve;});
  const f=engine(t,{reject:async(rpc,init)=>{
    if(rpc.method!=='tools/call')return null;
    dispatched();return new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true}));
  }});
  const browser=await connectUpstreamPlaywright({integration,startUrl:'https://application.test/',signal:controller.signal});
  const pending=browser.call('browser_fill_form',{});await started;controller.abort();
  await assert.rejects(pending,{name:'AbortError'});await browser.close();
  assert.equal(f.calls.filter(call=>call.rpc?.method==='tools/call').length,1);
  const g=engine(t);
  const active=await connectUpstreamPlaywright({integration,startUrl:'https://application.test/'});
  await assert.rejects(active.call('browser_fill_form',{}, {deadlineMs:Date.now()-1}),{code:'AUTOMATION_BUILD_DEADLINE'});
  assert.equal(g.calls.filter(call=>call.rpc?.method==='tools/call').length,0);await active.close();
  const timed=engine(t,{reject:async(rpc,init)=>rpc.method==='tools/call'?new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true})):null});
  const bounded=await connectUpstreamPlaywright({integration,startUrl:'https://application.test/'});
  const keepAlive=setTimeout(()=>{},100);
  try{await assert.rejects(bounded.call('browser_fill_form',{}, {deadlineMs:Date.now()+5}),{code:'BROWSER_TRANSPORT_TIMEOUT',nonRetryable:true,retry_safe:false});}
  finally{clearTimeout(keepAlive);await bounded.close();}
  assert.equal(timed.calls.filter(call=>call.rpc?.method==='tools/call').length,1);
});

test('browser transport failures preserve actual HTTP versus absent or interrupted response without exposing causes or replaying tools',async t=>{
  const {failureInfo}=require('../../../agentic/backend/workflows/runtimeEvents');
  for(const kind of ['http503','network','unknown-network','partial-response','protocol'])await t.test(kind,async t=>{
    const privateError=new TypeError('fetch failed https://private-host.test/?token=PRIVATE_TOKEN',{cause:Object.assign(new Error('PRIVATE_SOCKET_DETAILS'),{code:kind==='unknown-network'?'PRIVATE_UNRECOGNIZED_CODE':'ECONNRESET'})});
    const f=engine(t,{reject:rpc=>{
      if(rpc.method!=='tools/call')return null;
      if(kind==='http503')return new Response('PRIVATE_GATEWAY_BODY',{status:503});
      if(kind==='protocol')return new Response('PRIVATE_INVALID_JSON',{status:200});
      if(kind==='partial-response')return new Response(new ReadableStream({start(controller){controller.error(privateError);}}));
      throw privateError;
    }});
    const browser=await connectUpstreamPlaywright({integration,startUrl:'https://application.test/'});
    try{await assert.rejects(browser.call('browser_fill_form',{}),error=>{
      assert.equal(error.nonRetryable,true);assert.equal(error.retry_safe,false);
      assert.equal(error.upstreamStatusCode,kind==='http503'?503:undefined);
      assert.equal(error.statusCode,kind==='protocol'?502:503);
      assert.equal(error.transport_error_code,['network','partial-response'].includes(kind)?'ECONNRESET':undefined);
      const view=failureInfo(Object.assign(error,{outcome_unknown:true,operation_id:'op-browser-failure'}));
      assert.equal(view.category,'outcome_unknown');assert.equal(view.retryable,false);assert.equal(view.reconciliation_required,true);
      assert.match(view.message,/browser connection|incompatible browser response/);
      const details=JSON.stringify(view.validation_errors);
      assert.match(details,kind==='http503'?/returned HTTP 503/:kind==='protocol'?/invalid MCP response.*HTTP 200/:kind==='partial-response'?/HTTP 200 response was interrupted/:/No HTTP response was received/);
      assert.doesNotMatch(JSON.stringify({error,view}),/PRIVATE|private-host|https:\/\/|Plan sections/);
      return true;
    });}finally{await browser.close();}
    assert.equal(f.calls.filter(call=>call.rpc?.method==='tools/call').length,1);
  });
});

test('transport deadlines honor configured native navigation/assertion bounds and paired transport uses the same provider',async t=>{
  const realTimeout=AbortSignal.timeout,deadlines=[];
  t.mock.method(AbortSignal,'timeout',ms=>{deadlines.push(ms);return realTimeout(ms);});
  const f=engine(t),bridge={bridgeId:'scoped',projectId:'project',userId:'actor'};
  const service=require('../../backend/services/pairedBrowserBridge.service');
  const create=t.mock.method(service,'createTransport',async(scope,options)=>{assert.equal(scope,bridge);assert.deepEqual(options,{provider:'playwright_mcp_upstream',assertionTimeoutMs:120000,navigationTimeoutMs:90000});return f.transport;});
  const browser=await connectUpstreamPlaywright({integration:{paired_browser_bridge:bridge,config:{assertion_timeout_ms:120000,navigation_timeout_ms:90000}},startUrl:'https://application.test/'});
  await browser.call('browser_fill_form',{});await browser.close();
  assert.equal(create.mock.callCount(),1);assert.ok(deadlines.includes(140000));assert.equal(deadlines.at(-1),5000);
  for(const call of f.calls){assert.equal(call.endpoint,'paired-upstream-playwright-mcp');assert.equal(Object.hasOwn(call.init.headers,'x-hellotest-testengine-secret'),false);}
});
