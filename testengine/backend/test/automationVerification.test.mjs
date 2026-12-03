import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import Fastify from 'fastify';
import {parse} from 'acorn';
import {compileRecordedProgram as compile, recordedRoleNameParameter} from '../dist/lib/automationVerificationProgram.js';
import {validateAutomationVerificationRequest,registerAutomationVerification} from '../dist/lib/automationVerification.js';
const require=createRequire(import.meta.url),{compileRecordedProgram:hostCompile}=require("../../../services/automation/backend/lib/browser/automationRecordedProgram.js");
const op=(name,args)=>({name,arguments:args});
const operations=[op('browser_fill',{locator:'#name',value:'@r.name'}),op('browser_assert',{assertion:'field_valid',locator:'#name'}),op('browser_assert',{assertion:'value',locator:'#name',value:'@r.name'})];
const input=()=>({schema_version:1,verification_id:randomUUID(),lease_token:randomUUID(),start_url:'https://fixture.test/form',parameters:{'r.name':''},sections:[{step_id:'one',automation_code:compile(operations).source,operations:structuredClone(operations)}],replay_policy:{mode:'authorized_run',allow_mutations:true}});

test('engine and host compile the identical closed program, including validation predicates and parameter binding',()=>{
 const cases=[operations,[op('browser_navigate',{url:'https://fixture.test/form'}),op('browser_assert',{assertion:'title_normalized',value:'Form'})],...['@t.base_url','@s.[base URL]','params["r.url"]'].map(url=>[op('browser_navigate',{url}),op('browser_assert',{assertion:'title',value:'Form'})]),...['visible','hidden','enabled','disabled','checked','unchecked','valid','invalid','field_valid','editable'].map(assertion=>[op('browser_assert',{assertion,locator:'getByLabel("Name")'})]),...['value','text_content','text_content_contains','text','text_contains','count'].map(assertion=>[op('browser_assert',{assertion,locator:'#result',value:assertion==='count'?'0':'@r.name'})])];
 const syntax=value=>Array.isArray(value)?value.map(syntax):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).filter(([key])=>!['start','end','raw'].includes(key)).map(([key,item])=>[key,syntax(item)])):value;
 for(const rows of cases){const a=compile(rows),b=hostCompile(rows);assert.equal(Boolean(a),Boolean(b));if(a)assert.deepEqual(syntax(parse(a.source,{ecmaVersion:'latest',allowAwaitOutsideFunction:true})),syntax(parse(b.source,{ecmaVersion:'latest',allowAwaitOutsideFunction:true})));}
});

test('framed source, independent renderer and verification preserve exact path identity and reject tampering atomically',()=>{
 const frames=[['#outer'],['iframe[name="outer"]','#inner'],['#one','#two','#three']];
 for(const frame of frames){
  const rows=[op('browser_fill',{frame,locator:'#name',value:'@r.name'}),op('browser_assert',{frame,assertion:'editable',locator:'#name'}),op('browser_assert',{frame,assertion:'input_type',locator:'#name',value:'text'}),op('browser_assert',{frame,assertion:'value',locator:'#name',value:'@r.name'})];
  for(const layout of ['compact','inline']){
   const host=hostCompile(rows,{layout}),engine=compile(rows,{layout});assert.equal(engine.source,host.source);
   const request=input();request.sections[0]={step_id:'one',automation_code:host.source,operations:structuredClone(rows)};
   assert.deepEqual(validateAutomationVerificationRequest(request).sections[0].operations,rows);
   request.sections[0].operations[0].arguments.frame=['#sibling'];
   assert.throws(()=>validateAutomationVerificationRequest(request),{code:'AUTOMATION_VERIFICATION_CONTRACT_INVALID'});
  }
 }
 for(const frame of [[],['#a','#b','#c','#d'],[''],[null],'#frame'])assert.equal(compile([op('browser_assert',{assertion:'visible',frame,locator:'#name'})]),null);
 for(const assertion of ['url','url_contains','title','title_normalized'])assert.equal(compile([op('browser_assert',{assertion,frame:['#frame'],value:'https://fixture.test/'})]),null);
});

test('scoped accessible locators preserve the exact captured ancestor in both compilers', () => {
 const locator = 'page.locator("form[name=\\"billing\\"]").getByLabel("Email", {exact:true});';
 const rows = [op('browser_fill', { locator, frame: ['#profile'], value: '@r.name' }),
  op('browser_assert', { locator, frame: ['#profile'], assertion: 'value', value: '@r.name' })];
 const { source } = compile(rows);
 assert.equal(source, hostCompile(rows).source);
 const request = input();
 request.sections[0] = { step_id: 'one', automation_code: source, operations: rows };
 assert.doesNotThrow(() => validateAutomationVerificationRequest(request));
 request.sections[0].automation_code = source.replace('billing', 'shipping');
 assert.throws(() => validateAutomationVerificationRequest(request), { code: 'AUTOMATION_VERIFICATION_CONTRACT_INVALID' });
});

test('frozen navigation references validate their current URL and origin before any browser is opened',()=>{
 const request=input();request.parameters['t.base_url']='https://fixture.test/changed';request.sections[0].operations.unshift(op('browser_navigate',{url:'@t.base_url'}));request.sections[0].automation_code=compile(request.sections[0].operations).source;
 assert.equal(validateAutomationVerificationRequest(request).sections[0].operations[0].arguments.url,'@t.base_url');
 for(const value of [undefined,'','file:///private','https://elsewhere.test/changed','https://user:password@fixture.test/changed']){
  const bad=structuredClone(request);if(value===undefined)delete bad.parameters['t.base_url'];else bad.parameters['t.base_url']=value;
  assert.throws(()=>validateAutomationVerificationRequest(bad));
 }
});

test('closed verification accepts an exact frozen role name while preserving its original source and frame', () => {
 const locator = 'getByRole("heading", {name: params["r.heading"], exact: true})';
 assert.deepEqual(recordedRoleNameParameter(locator), {role:'heading',key:'r.heading'});
 assert.deepEqual(recordedRoleNameParameter('page.getByRole("link", {exact: true, name: params["s.link label"]})'), {role:'link',key:'s.link label'});
 const rows = [op('browser_assert', {assertion:'visible',locator,frame:['#inner']})];
 const rendered = compile(rows).source;
 assert.equal(rendered, 'await expect(page.frameLocator("#inner").getByRole("heading", { name: params["r.heading"], exact: true })).toBeVisible();');
 assert.equal(hostCompile(rows).source, rendered);
 const original = 'await expect(page.frameLocator("#inner").getByRole("heading", {exact: true, name: params["r.heading"]})).toBeVisible();';
 const request = input(); request.parameters['r.heading'] = 'Reviewed heading';
 request.sections[0] = {step_id:'one',automation_code:original,operations:rows};
 assert.equal(validateAutomationVerificationRequest(request).sections[0].automation_code, original);
 for (const value of [undefined, '', '   ', 'a'.repeat(2_001)]) {
  const bad = structuredClone(request);
  if(value === undefined) delete bad.parameters['r.heading']; else bad.parameters['r.heading'] = value;
  assert.throws(() => validateAutomationVerificationRequest(bad), {code:'AUTOMATION_VERIFICATION_CONTRACT_INVALID'});
 }
 for (const invalidLocator of [locator+'.first()', locator+'.nth(0)', locator+';', locator.replace('exact: true','exact: false'),
  locator.replace(', exact: true',''), locator.replace('exact: true','exact: true, includeHidden: true'), locator.replace('name: params','["name"]: params'),
  locator.replace('params["r.heading"]','params["r.heading"] + " suffix"'), locator.replace('params["r.heading"]','params[key]'),
  locator.replace('params["r.heading"]','params["heading"]'), locator.replace('params["r.heading"]','params?.["r.heading"]'),
  locator.replace('params["r.heading"]','lookup("r.heading")'), locator.replace('"heading",','params["r.role"],'),
  locator.replace('"heading"','`heading`'), locator.replace('"r.heading"','`r.heading`')]) {
  assert.equal(recordedRoleNameParameter(invalidLocator), null, invalidLocator);
  const invalidOperations = [op('browser_assert', {assertion:'visible',locator:invalidLocator})];
  assert.equal(compile(invalidOperations), null, invalidLocator);
  assert.equal(hostCompile(invalidOperations), null, invalidLocator);
 }
 const changed = structuredClone(request); changed.sections[0].automation_code = original.replace('r.heading','r.name');
 assert.throws(() => validateAutomationVerificationRequest(changed), {code:'AUTOMATION_VERIFICATION_CONTRACT_INVALID'});
});
test('shared readers and locators match the independently packaged compiler and both shipped source layouts verify exactly',()=>{
 const rows=['#name','#email'].flatMap(locator=>[op('browser_fill',{locator,value:'@r.name'}),op('browser_assert',{assertion:'value',locator,value:'@r.name'}),op('browser_assert',{assertion:'field_valid',locator})]);
 const syntax=value=>Array.isArray(value)?value.map(syntax):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).filter(([key])=>!['start','end','raw'].includes(key)).map(([key,item])=>[key,syntax(item)])):value;
 for(const layout of ['compact','inline']){
  const engine=compile(rows,{layout}),host=hostCompile(rows,{layout});
  assert.deepEqual(syntax(parse(engine.source,{ecmaVersion:'latest',allowAwaitOutsideFunction:true})),syntax(parse(host.source,{ecmaVersion:'latest',allowAwaitOutsideFunction:true})));
  const request=input();request.sections[0]={step_id:'one',automation_code:engine.source,operations:rows};
  assert.doesNotThrow(()=>validateAutomationVerificationRequest(request));
 }
 const compact=compile(rows).source;
 assert.equal(compact.split('function readFieldValidationState').length-1,1);
 for(const source of [compact.replace('return true;','return false;'),compact.replace('evaluate(readFieldValidity)','evaluate(()=>true)'),compact+'\nawait object1.click();']){
  const request=input();request.sections[0]={step_id:'one',automation_code:source,operations:rows};
  assert.throws(()=>validateAutomationVerificationRequest(request),{code:'AUTOMATION_VERIFICATION_CONTRACT_INVALID'});
 }
});
test('atomic contract validation accepts empty frozen data and sections without an initial navigate',()=>{
 const request=input(),result=validateAutomationVerificationRequest(request);assert.deepEqual(result,request);assert.notEqual(result,request);
 for(const mutate of [row=>row.sections[0].automation_code+=';process.exit()',row=>delete row.parameters['r.name'],row=>row.sections[0].operations[0].arguments.value='tampered',row=>row.replay_policy.mode='model_authorized',row=>row.start_url='file:///tmp/private',row=>row.parameters['r.name']=42]){
  const invalid=input();mutate(invalid);assert.throws(()=>validateAutomationVerificationRequest(invalid),{code:'AUTOMATION_VERIFICATION_CONTRACT_INVALID'});
 }
});
test('planner and worker accept equivalent native locator defaults and reject changed matching', () => {
 const { prepareVerificationSections } = require('../../../services/automation/backend/lib/verification/automationVerificationSections.js');
 const source = [
  'await page.getByRole("button", { name: "Save" }).click();',
  'await expect(page.getByRole("status")).toHaveText("Saved");'
 ].join('\n');
 const { sections: [prepared] } = prepareVerificationSections([
  { id: 'one', step_type: 'web', automation_code: source, expected_result: 'Saved status appears' }
 ], {});
 const request = input();
 request.sections[0] = {
  step_id: prepared.step_id, operations: prepared.operations, automation_code: prepared.automation_code
 };
 assert.doesNotThrow(() => validateAutomationVerificationRequest(request));
 for (const changed of [
  source.replace('name: "Save"', 'name: "Save", exact: true'),
  source.replace('name: "Save"', 'name: "Save", includeHidden: true'),
  source.replace('name: "Save"', 'name: "Save", name: "Save"')
 ]) {
  request.sections[0].automation_code = changed;
  assert.throws(() => validateAutomationVerificationRequest(request), { code: 'AUTOMATION_VERIFICATION_CONTRACT_INVALID' });
 }
});
test('verification endpoint enforces host authentication and closed contract before launching',async t=>{
 let launches=0;const app=Fastify();await registerAutomationVerification(app,async(request,reply)=>{if(request.headers.authorization!=='host')return reply.code(401).send({code:'UNAUTHORIZED'});},{launchBrowser:async()=>{launches++;throw Error('unexpected launch');}});t.after(()=>app.close());
 assert.equal((await app.inject({method:'POST',url:'/api/v1/automation/verify',payload:input()})).statusCode,401);
 const invalid=input();invalid.sections[0].automation_code+=';process.exit()';assert.equal((await app.inject({method:'POST',url:'/api/v1/automation/verify',headers:{authorization:'host'},payload:invalid})).statusCode,400);assert.equal(launches,0);
});
