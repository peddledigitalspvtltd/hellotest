const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {deterministicSectionInstructions,generateUpstreamSectionSource,mapGeneratedSectionInstructions}=require("../../backend/lib/upstream/automationUpstreamSectionSource");
const {inspectExecutablePlan}=require('../../backend/services/automationReadiness.service');
const {validSavedInstructionMapping,prepareSteps,RESPONSE_SCHEMA}=require("../../backend/lib/build/automationInstructionMapping");
const step={id:'entry',step_order:1,step_type:'web',action:'Enter the configured name and verify the result',expected_result:'The authored input state is retained.'};

test('complete native display mapping preserves exact arguments, waits, negation, soft semantics and source provenance without a model call',async()=>{
 const source='// @hellotest-parameter-bindings expressions-v1\nconst field=page.frameLocator("#frame").getByRole("textbox",{name:"Name",exact:true});\nawait field.fill(params["r.name"],{timeout:3210});\nawait expect.soft(field,"Input state").not.toHaveValue("wrong",{timeout:1234});\nawait field.waitFor({state:"visible",timeout:4567});\nawait web.switchTab({index:1,url:"https://fixture.test/product"});';
 let calls=0,guards=0;
 const result=await mapGeneratedSectionInstructions({step,source,guard:async()=>{guards++;},complete:async()=>{calls++;throw new Error('No provider needed for this complete native source.');}});
 const mapping=result.automation_instructions;
 assert.equal(calls,0);assert.equal(guards,1);assert.ok(validSavedInstructionMapping(mapping,{source,stepId:step.id}));
 assert.equal(mapping.instructions.length,5);
 assert.deepEqual(mapping.instructions[1].args,['iframe #frame → Name textbox','@r.name','timeout 3210 ms']);
 assert.match(mapping.instructions[2].label,/soft/);assert.match(mapping.instructions[2].label,/not/);
 assert.deepEqual(mapping.instructions[2].args,['iframe #frame → Name textbox','wrong','timeout 1234 ms','message Input state']);
 assert.deepEqual(mapping.instructions[3].args,['iframe #frame → Name textbox','state visible, timeout 4567 ms']);
 assert.deepEqual(mapping.instructions[4].args,['tab index 1, url https://fixture.test/product']);
 for(const operation of mapping.operations)assert.equal(operation.source_sha256,createHash('sha256').update(source.slice(operation.start,operation.end)).digest('hex'));
 assert.doesNotMatch(JSON.stringify(mapping.instructions),/await |getByRole\(|params\[/);
 assert.equal(validSavedInstructionMapping(mapping,{source:source.replace('1234','4321'),stepId:step.id}),null,'An edited timeout invalidates the old display mapping.');
});

test('unsupported callbacks, control flow, dynamic methods and arguments use the complete existing model mapping instead of a partial fast path',async()=>{
 for(const source of [
  'if (params["r.enabled"]) { await page.locator("button").click(); }',
  'await expect.poll(()=>page.title()).toBe("Ready");',
  'await page.locator("button")[params["r.method"]]();',
  'await page.locator("button").click(options());',
  'const title=await page.title(); await expect(title).toBe("Ready");',
  `await page.locator("${'x'.repeat(2100)}").click();`
 ]){
  assert.equal(deterministicSectionInstructions(step,source),null,source.slice(0,120));
  let calls=0;
  const result=await mapGeneratedSectionInstructions({step,source,complete:async request=>{
   calls++;const packet=JSON.parse(request.prompt.slice(request.prompt.indexOf('{"task":')));
   assert.equal(packet.steps[0].automation_code,source);
   return {schema:RESPONSE_SCHEMA,steps:packet.steps.map(entry=>({step_id:entry.step_id,source_sha256:entry.source_sha256,instructions:entry.operations.map(operation=>({operation_id:operation.operation_id,kind:operation.kind,depth:operation.depth,label:'Review complete native operation',args:[]}))}))};
  }});
  assert.equal(calls,1);assert.ok(validSavedInstructionMapping(result.automation_instructions,{source,stepId:step.id}));
  assert.equal(result.automation_instructions.instructions.length,prepareSteps([{...step,automation_code:source}])[0].operations.length);
 }
});

test('the deterministic path retains cancellation and access guards before returning display metadata',async()=>{
 const source='await expect(page.locator("input")).toBeFocused();';
 const controller=new AbortController();let calls=0;controller.abort();
 await assert.rejects(mapGeneratedSectionInstructions({step,source,signal:controller.signal,complete:async()=>{calls++;}}),{name:'AbortError'});
 await assert.rejects(mapGeneratedSectionInstructions({step,source,guard:async()=>{throw Object.assign(new Error('Access revoked'),{statusCode:403});},complete:async()=>{calls++;}}),{statusCode:403});
 assert.equal(calls,0);
});

test('keyboard, navigation and recorded waits retain their exact operations without display model calls', async () => {
 const source=['await page.keyboard.press("Tab");','await page.keyboard.insertText(params["r.search"]);','await page.goBack({waitUntil:"commit"});',
  'await web.waitForRecordedReadiness();','await web.waitForRecordedTarget(page.getByRole("button",{name:"Open",exact:true}),"visible-enabled");',
  'await web.waitForCurrentTabClosed();'].join('\n');
 const result=await mapGeneratedSectionInstructions({step,source,complete:async()=>assert.fail('Native actions should not need a display mapper')});
 const mapping=result.automation_instructions;
 assert.ok(validSavedInstructionMapping(mapping,{source,stepId:step.id}));
 assert.deepEqual(mapping.instructions.map(item=>item.label),['Press key','Insert text using keyboard','Go back','Wait for recorded page readiness','Wait for recorded target readiness','Wait for popup to close']);
 assert.deepEqual(mapping.instructions[1].args,['@r.search']);
});

test('preview source cannot reorder or replace explicit named and scoped manual actions', async () => {
 const source='await page.getByRole("button",{name:"Open",exact:true}).click();\nawait page.getByRole("dialog",{name:"Shipping",exact:true}).getByRole("button",{name:"Confirm",exact:true}).dblclick();';
 const authored={...step,action:'Click the "Open" button. Double click "Confirm" button in "Shipping" dialog.',expected_result:''};
 let attempts=0;
 const update=await generateUpstreamSectionSource({step:authored,emitted:'',interactive:false,sourceContext:{},
  sourceBindings:{parameterValues:{},secretBindings:{}},privateScope:{assertSource(){},references:{},availability:{}},validate:inspectExecutablePlan,
  complete:async request=>{
   assert.equal(request.phase,'upstream_source');
   const packet=JSON.parse(request.prompt);
   if(++attempts===1){assert.deepEqual(packet.authored_actions.map(action=>action.target),['Open','Confirm']);return {automation_code:source.split('\n').reverse().join('\n')};}
   assert.match(packet.feedback,/action-2.*Confirm.*Shipping/);
   return {automation_code:source};
  }});
 assert.equal(attempts,2);
 assert.match(update.automation_code,/\.dblclick\(/);
});

test('an unavailable display mapper preserves each validated source operation as custom code without another generation',async()=>{
 const source='if (params["r.enabled"]) { await page.locator("button").click(); }';
 for(const code of ['LLM_QUOTA_EXCEEDED','AI_OUTPUT_TRUNCATED']){
  let calls=0;
  const result=await mapGeneratedSectionInstructions({step,source,complete:async()=>{calls++;throw Object.assign(new Error('Display mapping unavailable'),{code});}});
  assert.equal(calls,1);
  assert.equal(result.instruction_mapping_warning.error_code,code);
  assert.equal(result.instruction_mapping_warning.display_mode,'custom_source');
  assert.ok(validSavedInstructionMapping(result.automation_instructions,{source,stepId:step.id}));
  assert.equal(result.automation_instructions.instructions.length,prepareSteps([{...step,automation_code:source}])[0].operations.length);
  assert.ok(result.automation_instructions.instructions.every(row=>row.label==='Run custom code'));
 }
});

test('upstream rebuild retries source but retains the saved expected value without repeating the confirmed action', async () => {
 const action = 'await page.getByRole("button",{name:"Submit"}).click();';
 const check = 'await expect(page.getByRole("status")).toHaveText("Saved");';
 const incumbent = { ...step, action:'Submit the form', expected_result:'Saved is shown', automation_code:`${action}\n${check}` };
 const prompts = [];
 const update = await generateUpstreamSectionSource({
  step:incumbent, emitted:action, sourceContext:{}, sourceBindings:{ parameterValues:{}, secretBindings:{} },
  privateScope:{assertSource(){},references:{},availability:{}}, validate:inspectExecutablePlan,
  complete:async ({ phase, prompt }) => {
   assert.equal(phase,'upstream_source');
   prompts.push(JSON.parse(prompt));
   return { automation_code:`${action}\n${prompts.length === 1 ? check.replace('"Saved"','"Failed"') : check}` };
  }
 });
 assert.equal(prompts.length,2);
 assert.match(prompts[0].retained_assertions[0], /Saved/);
 assert.match(prompts[1].feedback,/removed or weakened/);
 assert.match(update.automation_code,/toHaveText\("Saved"\)/);
 assert.equal(update.automation_code.match(/\.click\(\)/g).length,1);
});

test('source recovery freezes the observed form writes and rejects a mutation in the assertion suffix', async () => {
 const fills = [
  'await page.getByRole("textbox",{name:"Name",exact:true}).fill(params["r.name"]);',
  'await page.getByRole("textbox",{name:"URL",exact:true}).fill(params["r.url"]);'
 ].join('\n');
 const check = 'const status = page.getByRole("status");\nawait expect(status).toHaveText("Ready");';
 const authored = {...step,action:'Set Name to @r.name and URL to @r.url.',expected_result:'The status shows Ready.'};
 const prompts = [], corrections = [];
 const update = await generateUpstreamSectionSource({
  step:authored,emitted:fills,lockedNativeActions:fills,authoringOnly:true,sourceContext:{},
  sourceBindings:{parameterValues:{'r.name':'Journey','r.url':'https://fixture.test/'},secretBindings:{}},
  privateScope:{assertSource(){},references:{},availability:{}},validate:inspectExecutablePlan,
  onProgress:async event=>{if(event.phase==='automation.agent.source.correction')corrections.push(event.details.error_code);},
  complete:async ({phase,prompt})=>{
   assert.equal(phase,'upstream_source');
   const packet=JSON.parse(prompt);
   prompts.push(packet);
   if(prompts.length===1)return {automation_code:`${fills.replace('name:"URL"','name:"Other"')}\n${check}`};
   assert.match(packet.response_contract,/assertions_code/);
   assert.match(packet.task,/only the executable Playwright assertions/);
   assert.equal(packet.native_emitted_code,fills);
   if(prompts.length===2)return {assertions_code:`await page.reload();\n${check}`};
   return {assertions_code:check};
  }
 });
 assert.equal(prompts.length,3);
 assert.deepEqual(corrections,['AUTOMATION_UPSTREAM_SOURCE_CHANGED','AUTOMATION_UPSTREAM_SOURCE_RESPONSE_INVALID']);
 assert.ok(update.automation_code.endsWith(`${fills}\n${check}`));
});
