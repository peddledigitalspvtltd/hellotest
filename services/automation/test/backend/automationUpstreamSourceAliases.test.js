const test=require('node:test');
const assert=require('node:assert/strict');
const {preserveNativeActions}=require("../../backend/lib/upstream/automationUpstreamEngineer");
const {assertRelativeLocatorFilters}=require("../../backend/lib/upstream/automationUpstreamSourceAliases");

test('a generated row filter must not search for its known container inside the row',()=>{
 const setup=`const dialog=page.getByRole("dialog",{name:"New workspace",exact:true});
const heading=dialog.getByRole("heading",{name:"Applications",exact:true});
const applications=heading.locator("..");`;
 const wrong='applications.getByText(params["t.application"],{exact:true})';
 const right='page.getByText(params["t.application"],{exact:true})';
 for(const target of [
  inner=>`applications.locator(".application-row",{has:${inner},hasText:"Web"})`,
  inner=>`applications.locator("*",{has:${inner},hasText:"Web"})`,
  inner=>`applications.locator(".application-row").filter({hasNot:${inner}})`
 ]){
  assert.throws(()=>assertRelativeLocatorFilters(`${setup}\nawait expect(${target(wrong)}).toBeVisible();`),
   {code:'AUTOMATION_UPSTREAM_RELATIVE_LOCATOR_REQUIRED'});
  assert.doesNotThrow(()=>assertRelativeLocatorFilters(`${setup}\nawait expect(${target(right)}).toBeVisible();`));
 }
 assert.doesNotThrow(()=>assertRelativeLocatorFilters(`
const frame=page.frameLocator("#member");
const row=frame.locator(".member-row",{has:frame.getByText("Member",{exact:true})});
await expect(row).toBeVisible();
`));
});
const {auditAuthoredInputWrites}=require("../../backend/lib/upstream/automationUpstreamInputWrites");
const {restoreSectionLocatorAliases}=require('../../backend/lib/upstream/automationUpstreamSourceAliases');
const {generateUpstreamSectionSource}=require('../../backend/lib/upstream/automationUpstreamSectionSource');
const {prepareVerificationSections}=require('../../backend/lib/verification/automationVerificationSections');
const {inspectExecutablePlan}=require('../../backend/services/automationReadiness.service');

const bindings={parameterValues:{'r.message':'Hello','r.label':'Message','s.message':'Other'},secretBindings:{},parameterExpressions:true};
const fill='await page.frameLocator("#editor").getByLabel("Message",{exact:true}).fill(params["r.message"]);';
const click='await page.frameLocator("#editor").getByRole("button",{name:"Save",exact:true}).click();';
const aliased='const frame=page.frameLocator("#editor");\nconst message=params["r.message"];\nconst field=frame.getByLabel("Message",{exact:true});\nawait field.fill(message);\nconst save=frame.getByRole("button",{name:"Save",exact:true});\nawait save.click();';
const step={action:'Type @r.message into the field labelled @r.label',expected_result:'The message is retained.'};

test('immutable earlier scalar, page, frame and locator aliases preserve native targets, scoped data and action order',()=>{
 assert.doesNotThrow(()=>preserveNativeActions(aliased,[fill,click].join('\n'),bindings,true));
 assert.doesNotThrow(()=>preserveNativeActions([fill,click].join('\n'),aliased,bindings,true));
 assert.doesNotThrow(()=>preserveNativeActions('const app=page; const field=app.getByLabel("Name"); const text="Hello"; await field.fill(text);','await page.getByLabel("Name").fill("Hello");',{parameterValues:{},secretBindings:{}},true));
 assert.doesNotThrow(()=>preserveNativeActions('const name="Save"; const target=page.getByRole("button",{name}); await target.click();','await page.getByRole("button",{name:"Save"}).click();',{parameterValues:{},secretBindings:{}},true));
 assert.doesNotThrow(()=>preserveNativeActions('const target=page.getByRole("button",{name:/Save/i}); await target.click();','await page.getByRole("button",{name:/Save/i}).click();',{parameterValues:{},secretBindings:{}},true));
 assert.deepEqual(auditAuthoredInputWrites({step,source:aliased}).missing_parameter_references,[]);
});

test('aliases cannot change values, parameter scope, frame ownership, count, order or execution ownership',()=>{
 const original=[fill,click].join('\n');
 for(const source of [
  aliased.replace('params["r.message"]','params["s.message"]'),
  aliased.replace('params["r.message"]','"Different"'),
  aliased.replace('#editor','#other'),
  aliased.replace('await save.click();','await save.click(); await save.click();'),
  aliased.replace('await field.fill(message);',''),
  `const frame=page.frameLocator("#editor"); const message=params["r.message"]; const field=frame.getByLabel("Message",{exact:true}); const save=frame.getByRole("button",{name:"Save",exact:true}); await save.click(); await field.fill(message);`,
  aliased.replace('await field.fill(message);','if(false) await field.fill(message);'),
  aliased.replace('await field.fill(message);','field.fill(message);'),
  aliased.replace('await field.fill(message);','await Promise.all([field.fill(message)]);'),
  aliased.replace('await save.click();','await save.click(); await save["click"]();')
 ])assert.throws(()=>preserveNativeActions(source,original,bindings,true),{code:'AUTOMATION_UPSTREAM_SOURCE_CHANGED'},source);
});

test('mutable, escaped, shadowed or not-yet-initialized aliases cannot establish native equivalence',()=>{
 const original='await page.getByLabel("Message").fill(params["r.message"]);';
 for(const source of [
  'let field=page.getByLabel("Message"); await field.fill(params["r.message"]);',
  'const field=page.getByLabel("Message"); field.fill=other; await field.fill(params["r.message"]);',
  'const field=page.getByLabel("Message"); rewrite(field); await field.fill(params["r.message"]);',
  'const field=page.getByLabel("Message"); let escaped=field; rewrite(escaped); await field.fill(params["r.message"]);',
  'const field=page.getByLabel("Message"); const escaped=field; rewrite(escaped); await field.fill(params["r.message"]);',
  'const message=params["r.message"]; rewriteParameters(); await page.getByLabel("Message").fill(message);',
  'const message=params["r.message"]; const helper=unknown; helper.count(); await page.getByLabel("Message").fill(message);',
  'const message=params["r.message"]; await (rewriteParameters(),page.getByLabel("Message").fill(message));',
  'const field=page.getByLabel("Message"); { const field=page.getByLabel("Other"); await field.fill(params["r.message"]); }',
  'await field.fill(params["r.message"]); const field=page.getByLabel("Message");',
  'params["r.message"]="Changed"; const message=params["r.message"]; await page.getByLabel("Message").fill(message);',
  'const message=params["r.message"]; ({value:params["r.message"]}=changed); await page.getByLabel("Message").fill(message);',
  'const message=params["r.message"]; let external=params; external["r.message"]="Changed"; await page.getByLabel("Message").fill(message);',
  'const message=params["r.message"]; const external=params; external["r.message"]="Changed"; await page.getByLabel("Message").fill(message);',
  'const page=other; const field=page.getByLabel("Message"); await field.fill(params["r.message"]);',
  'const options={exact:true}; const field=page.getByLabel("Message",options); options.exact=false; await field.fill(params["r.message"]);'
 ])assert.throws(()=>preserveNativeActions(source,original,bindings,true),{code:'AUTOMATION_UPSTREAM_SOURCE_CHANGED'},source);
 const switchTab='await web.switchTab({index:1,url:"https://app.test/other"});';
 assert.throws(()=>preserveNativeActions(`const field=page.getByLabel("Message"); ${switchTab} await field.fill(params["r.message"]);`,`${switchTab} ${original}`,bindings,true),{code:'AUTOMATION_UPSTREAM_SOURCE_CHANGED'});
});

test('an explicit authoring suffix preserves every confirmed action as an exact prefix; ordinary source stays exact',()=>{
 const original=[fill,click].join('\n'),planned='await page.getByRole("button",{name:"Next",exact:true}).click();';
 assert.throws(()=>preserveNativeActions(`${aliased}\n${planned}`,original,bindings,true),{code:'AUTOMATION_UPSTREAM_SOURCE_CHANGED'});
 assert.doesNotThrow(()=>preserveNativeActions(`${aliased}\n${planned}`,original,bindings,true,{allowPlannedSuffix:true}));
 for(const source of [`${planned}\n${aliased}`,aliased.replace('await field.fill(message);',`await field.fill(message); ${planned}`),aliased.replace('params["r.message"]','params["s.message"]'),fill,`${click}\n${fill}\n${planned}`]){
  assert.throws(()=>preserveNativeActions(source,original,bindings,true,{allowPlannedSuffix:true}),{code:'AUTOMATION_UPSTREAM_SOURCE_CHANGED'},source);
 }
 assert.doesNotThrow(()=>preserveNativeActions(planned,'',bindings,true,{allowPlannedSuffix:true}));
});

test('a native section redeclares the known immutable locator without copying an earlier click',async()=>{
 const alias='const createProjectDialog = page.getByRole("dialog", { name: "Create Project", exact: true });';
 const previous=`await page.getByRole("button", {name:"Create New Project",exact:true}).click();\n${alias}\nawait expect(createProjectDialog).toBeVisible();`;
 const field='createProjectDialog.getByLabel("Message",{exact:true})';
 const source=`await ${field}.fill(params["r.message"]);\nawait expect(${field}).toHaveValue(params["r.message"]);`;
 const emitted=`await page.getByRole("dialog", {name:"Create Project",exact:true}).getByLabel("Message",{exact:true}).fill(params["r.message"]);`;
 const events=[];
 const draft=await generateUpstreamSectionSource({
  step:{id:'details',step_order:6,action:'Fill the Message field with @r.message',expected_result:'The Message field retains @r.message.'},
  completed:[{automation_code:previous}], emitted, sourceContext:{}, sourceBindings:bindings,validate:inspectExecutablePlan,
  privateScope:{assertSource() {},references:{},availability:{}},
  complete:async ({phase,prompt})=>{
   events.push(phase);
   assert.equal(phase,'upstream_source');
   assert.match(JSON.parse(prompt).section_binding_contract,/fresh JavaScript body/);
   return {automation_code:source};
  }
 });
 assert.deepEqual(events,['upstream_source']);
 assert.equal(draft.automation_code,`// @hellotest-parameter-bindings expressions-v1\n${alias}\n${source}`);
 assert.doesNotMatch(draft.automation_code,/Create New Project|\.click\(/);
 const replay=section=>prepareVerificationSections([{...section,id:section.step.id,expected_result:section.step.expected_result}],{
  resolve:(_method,args)=>({...args,value:bindings.parameterValues['r.message']})
 });
 assert.throws(()=>replay({...draft,automation_code:source}),{code:'AUTOMATION_VERIFICATION_UNSUPPORTED'});
 assert.deepEqual(replay(draft).sections[0].operations.map(operation=>operation.name),['browser_fill','browser_assert']);
});

test('an earlier lookup, ref, tab handle or mutable alias cannot acquire section-local execution authority',()=>{
 const source='await expect(previous).toBeVisible();';
 const error={code:'AUTOMATION_UPSTREAM_SECTION_BINDING_REQUIRED'};
 for(const prior of [
  'const previous=await page.getByLabel("Name").textContent();',
  'const previous=page.getByLabel(params["r.private_name"]);',
  'const previous=page.locator("aria-ref=e7");',
  'const previous=page.getByRole("dialog").first();',
  'let previous=page.getByRole("dialog");',
  'const previous=page.getByRole("dialog"); previous.count=sideEffect;',
  'const previous=page.getByRole("dialog"); await web.switchTab({index:1,url:"https://app.test/settings"});'
 ]) assert.throws(()=>restoreSectionLocatorAliases(source,[prior]),error,prior);
 const previous='const previous=page.getByRole("dialog");';
 const switchTab='await web.switchTab({index:1,url:"https://app.test/settings"});';
 assert.throws(()=>restoreSectionLocatorAliases(source,[previous,'const previous="stale";']),error);
 assert.throws(()=>restoreSectionLocatorAliases(source,[previous,switchTab]),error);
 assert.throws(()=>restoreSectionLocatorAliases(`${switchTab}\n${source}`,[previous]),error);
 assert.throws(()=>restoreSectionLocatorAliases(`const page=getOtherPage();\n${source}`,[previous]),error);
 assert.throws(()=>restoreSectionLocatorAliases(`previous=getOtherLocator();\n${source}`,[previous]),error);
 assert.throws(()=>restoreSectionLocatorAliases(`{const previous=page.getByRole("dialog"); await expect(previous).toBeVisible();}\n${source}`),error);
 assert.match(restoreSectionLocatorAliases(source,[`${switchTab}\n${previous}`]),/^const previous = page\.getByRole\("dialog"\);/);
 const local='const previous=page.getByRole("dialog"); await expect(previous).toBeVisible();';
 assert.equal(restoreSectionLocatorAliases(local,['const previous=page.getByRole("listbox");']),local);
});
