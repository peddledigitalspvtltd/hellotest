import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import {createRequire} from 'node:module';
import {runAutomationVerification,registerAutomationVerification} from '../../dist/lib/automationVerification.js';
import {compileRecordedProgram} from '../../dist/lib/automationVerificationProgram.js';
const require=createRequire(import.meta.url),{runVerificationPipeline}=require("../../../../services/automation/backend/lib/verification/automationVerificationPipeline.js");
const op=(name,args)=>({name,arguments:args});
const section=operations=>({step_id:'one',action:'Enter the full name',expected_result:'Full name is entered without errors',operations,automation_code:compileRecordedProgram(operations).source});
const request=(start_url,sections,parameters={})=>({schema_version:1,verification_id:randomUUID(),lease_token:randomUUID(),start_url,sections:sections.map(({action,expected_result,...row})=>row),parameters,replay_policy:{mode:'authorized_run',allow_mutations:true},timeout_ms:15000});
async function fixture(t,register=false){
 const before=process.env.RECORDER_ALLOWED_PRIVATE_HOSTS;process.env.RECORDER_ALLOWED_PRIVATE_HOSTS='127.0.0.1';
 const directory=await mkdtemp(path.join(tmpdir(),'qaira-verifier-'));const app=Fastify();let submissions=0;
 const createdNames=new Set();
 app.get('/form',async(_req,reply)=>reply.type('text/html').send('<!doctype html><title>Name form</title><label>Full name<input id="name" required></label><label>Literal<input id="literal"></label><button id="review" onclick="document.getElementById(\'status\').textContent=\'Review ready\'">Review</button><button id="submit" onclick="fetch(\'/submit\',{method:\'POST\'})">Save</button><p id="status">Ready</p>'));
 app.get('/role-form',async(_req,reply)=>reply.type('text/html').send('<!doctype html><title>Role form</title><h1>@r.decoy</h1><h2>Other @r.decoy heading</h2><label>Full name<input id="name" required></label>'));
 app.get('/create-form',async(_req,reply)=>reply.type('text/html').send(`<!doctype html><title>Create a named record</title>
  <label>Name<input id="name" required></label><button id="create">Create</button><p id="result">Ready</p>
  <script>document.querySelector('#create').onclick = async () => {
    const name = document.querySelector('#name').value;
    const response = await fetch('/create-record', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name })
    });
    document.querySelector('#result').textContent = response.ok ? 'Created ' + name : 'Duplicate name';
  };</script>`));
 app.get('/native-verification-form',async(_req,reply)=>reply.type('text/html').send(`<!doctype html><title>Fixture form</title>
  <div role="dialog" aria-label="Project details">
   <section aria-label="Application details">
    <label>Workspace<input id="workspace" oninput="document.querySelector('#app-label').textContent = this.value"></label><label>Project type<select><option value="private">Private workspace</option></select></label>
    <div class="editor" role="textbox" aria-label="Description" contenteditable></div>
    <div class="summary" hidden>Web</div><div class="summary">Web</div>
    <div class="app-row"><span id="app-label"></span><span>Web platform</span></div>
    <button aria-label="Select platform type for application 12: Web" aria-pressed="true">Platform</button>
    <button id="create">Create</button>
   </section>
  </div>
  <h2 id="confirmed" hidden></h2>
  <script>document.querySelector('#create').onclick = async () => {
    await fetch('/submit', { method: 'POST' });
    const title = document.querySelector('#confirmed');
    title.textContent = 'Workspace: ' + document.querySelector('#workspace').value;
    title.hidden = false;
    history.pushState({}, '', location.pathname + '?view=roles&page=1&roleId=42#done');
  };</script>`));
 app.post('/create-record',async ({body},reply)=>{
  const {name}=body;
  if(createdNames.has(name))return reply.code(409).send({created:false});
  createdNames.add(name);
  return reply.code(201).send({created:true});
 });
 app.get('/slow-form',async(_req,reply)=>reply.type('text/html').send(`<!doctype html><title>Slow form</title>
  <p role="status" id="placeholder">Loading</p><p role="status" id="result">Ready</p>
  <script>setTimeout(() => {
    const submit = document.createElement('button');
    submit.textContent = 'Save';
    submit.onclick = () => {
      fetch('/submit', { method: 'POST' });
      setTimeout(() => {
        document.getElementById('placeholder').remove();
        document.getElementById('result').textContent = 'Saved';
      }, 350);
    };
    document.body.append(submit);
  }, 3600);</script>`));
 app.post('/submit',async()=>{submissions++;return {ok:true};});if(register)await registerAutomationVerification(app,async()=>{},{artifactRoot:directory});const base=await app.listen({host:'127.0.0.1',port:0});
 t.after(async()=>{await app.close();await rm(directory,{recursive:true,force:true});if(before===undefined)delete process.env.RECORDER_ALLOWED_PRIVATE_HOSTS;else process.env.RECORDER_ALLOWED_PRIVATE_HOSTS=before;});
 return {url:base+'/form',roleUrl:base+'/role-form',createUrl:base+'/create-form',slowUrl:base+'/slow-form',nativeUrl:base+'/native-verification-form',directory,app,createdNames,submissions:()=>submissions};
}
test('fresh Chromium runs exact saved sections with fixed, empty and literal inputs', {timeout:60000},async t=>{
 const f=await fixture(t),rows=[section([op('browser_fill',{locator:'#name',value:'@r.name'}),op('browser_assert',{assertion:'value',locator:'#name',value:'@r.name'}),op('browser_assert',{assertion:'field_valid',locator:'#name'}),op('browser_fill',{locator:'#literal',value:'Contact @not_a_binding'}),op('browser_assert',{assertion:'value',locator:'#literal',value:'Contact @not_a_binding'})])];
 const result=await runAutomationVerification(request(f.url,rows,{'r.name':'Fixed name'}),{artifactRoot:f.directory});assert.equal(result.status,'passed',JSON.stringify(result));assert.equal(result.completed_interactions,2);assert.equal(result.assertion_count,3);assert.equal(f.submissions(),0);
 const empty=[section([op('browser_fill',{locator:'#name',value:'@r.name'}),op('browser_assert',{assertion:'value',locator:'#name',value:'@r.name'})])];assert.equal((await runAutomationVerification(request(f.url,empty,{'r.name':''}),{artifactRoot:f.directory})).status,'passed');
});
test('fresh Sprint dataset values let the same creation source pass twice in Chromium', {timeout:60000}, async t=>{
 const {createBrowserParameterResolver}=require('../../../../services/automation/backend/lib/parameters/automationBrowserParameters');
 const {prepareVerificationSections}=require('../../../../services/automation/backend/lib/verification/automationVerificationSections');
 const f=await fixture(t);
 const operations=[
  op('browser_fill',{locator:'#name',value:'@t.name'}),
  op('browser_click',{locator:'#create'}),
  op('browser_assert',{assertion:'text',locator:'#result',value:'Created @t.name'})
 ];
 const steps=[{id:'create',step_type:'web',automation_code:compileRecordedProgram(operations).source,expected_result:'The configured name is created'}];
 const authoring=createBrowserParameterResolver({
  dataSet:{mode:'table',rows:[{'t.name':'QA Record {{randomString:18}}'}]},privateParameterNames:['t.name']
 });
 const first=prepareVerificationSections(steps,authoring);
 const second=prepareVerificationSections(steps,authoring.forFreshDataSetVerification());
 assert.notEqual(first.parameters['t.name'],second.parameters['t.name']);
 assert.deepEqual(first.sections,second.sections);
 for(const prepared of [first,second]){
  const sections=prepared.sections.map(({step_id,automation_code,operations})=>({step_id,automation_code,operations}));
  const result=await runAutomationVerification(request(f.createUrl,sections,prepared.parameters),{artifactRoot:f.directory});
  assert.equal(result.status,'passed',JSON.stringify(result));
  assert.equal(result.assertion_count,1);
 }
 assert.deepEqual([...f.createdNames],[first.parameters['t.name'],second.parameters['t.name']]);
});
test('Sprint replay preserves scoped aliases, selected labels, rich text, visible text and committed routes', {timeout:60000}, async t=>{
 const {createBrowserParameterResolver}=require('../../../../services/automation/backend/lib/parameters/automationBrowserParameters');
 const {prepareVerificationSections}=require('../../../../services/automation/backend/lib/verification/automationVerificationSections');
 const f=await fixture(t);
 const source=String.raw`// @hellotest-parameter-bindings expressions-v1
 const fields = page.getByRole('dialog', {name:'Project details', exact:true}).getByRole('region', {name:'Application details', exact:true});
 await fields.getByRole('textbox', {name:'Workspace', exact:true}).fill(params['t.name']);
 await fields.getByRole('textbox', {name:'Description', exact:true}).fill(params['t.description']);
 await expect(fields.getByRole('combobox', {name:'Project type', exact:true}).locator('option:checked')).toHaveText('Private workspace');
 await expect(fields.getByRole('textbox', {name:'Description', exact:true})).toHaveText(params['t.description']);
 await expect(fields.getByText('Web', {exact:true}).filter({visible:true})).toBeVisible();
 const platform = fields.getByRole('button', {name:/^Select platform type for application \d+: /});
 await expect(platform).toHaveCount(1);
 await expect(platform).toHaveAttribute('aria-pressed', 'true');
 const app = fields.locator('.app-row', {has: page.getByText(params['t.name'], {exact:true}), hasText:'Web platform'});
 await expect(app.getByText(params['t.name'], {exact:true}).filter({hasText:params['t.name']})).toBeVisible();
 await fields.getByRole('button', {name:'Create', exact:true}).waitFor({state:'visible'});
 await fields.getByRole('button', {name:'Create', exact:true}).click();
 await page.waitForURL(/\/native-verification-form\?view=roles.*roleId=.*/, {waitUntil:'commit'});
 await expect(page.getByRole('heading', {name:'Workspace: '+params['t.name'], exact:true, level:2})).toBeVisible();`;
 const dataSet={mode:'key_value',rows:[{key:'t.name',value:'QA @r.decoy',is_secret:false},{key:'t.description',value:'A fixture description',is_secret:false}]};
 const resolver=createBrowserParameterResolver({dataSet,privateParameterNames:['t.name','t.description']});
 assert.equal(Object.hasOwn(resolver.publicParameterValues,'t.name'),false);
 const saved=[{id:'native',step_type:'web',automation_code:source,expected_result:'The named private workspace is created'}];
 const prepared=prepareVerificationSections(saved,resolver);
 const actual=await runVerificationPipeline({mode:'verify',sections:prepared.sections,parameters:prepared.parameters,startUrl:f.nativeUrl,
  run:input=>runAutomationVerification(input,{artifactRoot:f.directory})});
 assert.equal(actual.status,'passed',JSON.stringify(actual));
 assert.equal(actual.completed_operations,12);
 assert.equal(actual.assertion_count,7);
 assert.equal(f.submissions(),1);
 assert.equal(prepared.sections[0].automation_code,source);
 const unreachable = source.replace("has: page.getByText(params['t.name']", "has: fields.getByText(params['t.name']");
 const wrong = prepareVerificationSections([{...saved[0],automation_code:unreachable}],resolver);
 const failure = await runVerificationPipeline({mode:'verify',sections:wrong.sections,parameters:wrong.parameters,startUrl:f.nativeUrl,
  run:input=>runAutomationVerification({...input,assertion_timeout_ms:500},{artifactRoot:f.directory})});
 assert.equal(failure.status,'failed');
 assert.equal(failure.failure.code,'AUTOMATION_VERIFICATION_ASSERTION_FAILED');
 assert.equal(f.submissions(),1,'The unreachable inner scope cannot proceed to submission');
});
test('fresh Chromium treats a frozen exact role name as literal while resolving other operation bindings', {timeout:90000}, async t => {
 const f = await fixture(t);
 const rows = [section([
  op('browser_assert', {assertion:'visible',locator:'getByRole("heading", {name: params["r.heading"], exact: true})'}),
  op('browser_fill', {locator:'getByRole("textbox", {name: params["r.field"], exact: true})',value:'@r.name'}),
  op('browser_assert', {assertion:'value',locator:'#name',value:'@r.name'})
 ])];
 const parameters = {'r.heading':'@r.decoy','r.decoy':'Wrong alternate','r.field':'Full name','r.name':'Frozen input'};
 const result = await runAutomationVerification({...request(f.roleUrl, rows, parameters),timeout_ms:45000}, {artifactRoot:f.directory});
 assert.equal(result.status, 'passed', JSON.stringify(result));
 assert.equal(result.assertion_count, 2);
 assert.equal(result.completed_interactions, 1);
 assert.equal(f.submissions(), 0);
});
test('isolated verification waits for a late control and a unique postcondition before a single submission receipt', {timeout:60000},async t=>{
 const f=await fixture(t),rows=[section([
  op('browser_click',{locator:'getByRole("button", {name:"Save", exact:true})'}),
  op('browser_assert',{assertion:'text',locator:'getByRole("status")',value:'Saved'})
 ])];
 const result=await runAutomationVerification({...request(f.slowUrl,rows),assertion_timeout_ms:2500},{artifactRoot:f.directory});
 assert.equal(result.status,'passed',JSON.stringify(result));
 assert.equal(result.completed_interactions,1);
 assert.equal(result.assertion_count,1);
 assert.equal(f.submissions(),1);
});
test('real click lookup repair saves only after the unchanged independent business assertion passes', {timeout:60000},async t=>{
 const f=await fixture(t),rows=[{...section([op('browser_click',{locator:'#old-review'}),op('browser_assert',{assertion:'text',locator:'#status',value:'Review ready'})]),action:'Open the review',expected_result:'The review result reads Review ready'}];let calls=0,diagnoses=0,writes=0;
 const originalAssertion=JSON.stringify(rows[0].operations[1]);
 const result=await runVerificationPipeline({mode:'verify_repair',sections:rows,parameters:{'r.name':'One frozen value'},startUrl:f.url,run:async input=>{calls++;assert.equal(JSON.stringify(input.sections[0].operations[1]),originalAssertion);return runAutomationVerification(input,{artifactRoot:f.directory});},diagnose:async({snapshot,failure})=>{diagnoses++;assert.equal(failure.code,'AUTOMATION_VERIFICATION_LOCATOR_UNRESOLVED');const button=snapshot.elements.find(row=>row.attributes?.id==='review');assert.equal(button.locators_validated,true);assert.ok(button.locator_candidates.includes('#review'));return {step_id:'one',operation_index:1,locator:'#review'};},commitRepair:async({before,after})=>{assert.equal(calls,2);assert.equal(JSON.stringify(before[0].operations[1]),originalAssertion);assert.equal(JSON.stringify(after[0].operations[1]),originalAssertion);writes++;}});
 assert.equal(result.status,'passed',JSON.stringify(result));assert.equal(diagnoses,1);assert.equal(writes,1);assert.equal(f.submissions(),0);
});
test('real unrelated-field repair cannot change a shared original value oracle or save its failing rerun', {timeout:60000},async t=>{
 const f=await fixture(t),rows=[section([op('browser_fill',{locator:'#old-name',value:'@r.name'}),op('browser_assert',{assertion:'value',locator:'#old-name',value:'@r.name'})])],original=JSON.stringify(rows),originalAssertion=JSON.stringify(rows[0].operations[1]);let calls=0,diagnoses=0,writes=0;
 const result=await runVerificationPipeline({mode:'verify_repair',sections:rows,parameters:{'r.name':'One frozen value'},startUrl:f.url,run:async input=>{
  calls++;assert.equal(input.parameters['r.name'],'One frozen value');assert.equal(JSON.stringify(input.sections[0].operations[1]),originalAssertion);
  if(calls===2)assert.equal(input.sections[0].operations[0].arguments.locator,'#literal');
  const receipt=await runAutomationVerification(input,{artifactRoot:f.directory});
  if(calls===2){assert.equal(receipt.status,'failed');assert.equal(receipt.completed_interactions,1);assert.equal(receipt.assertion_count,0);assert.equal(receipt.failure.operation_index,2);assert.equal(receipt.failure.operation_kind,'browser_assert');assert.equal(receipt.failure.code,'AUTOMATION_VERIFICATION_LOCATOR_UNRESOLVED');}
  return receipt;
 },diagnose:async({snapshot})=>{diagnoses++;assert.ok(snapshot.elements.find(row=>row.attributes?.id==='literal')?.locator_candidates.includes('#literal'));return{step_id:'one',operation_index:1,locator:'#literal'};},commitRepair:async()=>{writes++;}});
 assert.equal(result.status,'failed');assert.equal(calls,2);assert.equal(diagnoses,1);assert.equal(writes,0);assert.equal(JSON.stringify(rows),original);assert.equal(f.submissions(),0);
});
test('assertion failure after submission stops without another run or model repair', {timeout:60000},async t=>{
 const f=await fixture(t),rows=[section([op('browser_click',{locator:'#submit'}),op('browser_assert',{assertion:'text_content',locator:'#status',value:'Saved'})])];let calls=0;
 const result=await runVerificationPipeline({mode:'verify_repair',sections:rows,parameters:{},startUrl:f.url,run:async input=>{calls++;return runAutomationVerification(input,{artifactRoot:f.directory});},diagnose:()=>assert.fail('oracle repair'),commitRepair:()=>assert.fail('source changed')});assert.equal(calls,1);assert.notEqual(result.status,'passed');assert.equal(f.submissions(),1);
});
test('same immutable endpoint request returns a cached receipt without executing its submission twice', {timeout:60000},async t=>{
 const f=await fixture(t,true);
 const input=request(f.url,[section([op('browser_click',{locator:'#submit'}),op('browser_assert',{assertion:'visible',locator:'#status'})])]);const first=await f.app.inject({method:'POST',url:'/api/v1/automation/verify',payload:input});assert.equal(first.statusCode,200);assert.equal(first.json().status,'passed');
 const second=await f.app.inject({method:'POST',url:'/api/v1/automation/verify',payload:input});assert.deepEqual(second.json(),first.json());assert.equal(f.submissions(),1);
 const conflict=structuredClone(input);conflict.lease_token=randomUUID();assert.equal((await f.app.inject({method:'POST',url:'/api/v1/automation/verify',payload:conflict})).statusCode,409);
});
